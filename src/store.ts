import {
  appendFileSync,
  closeSync,
  chmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { pidAlive } from "./process.ts";
import { birthIdentity } from "./process.ts";
import {
  isJobStatus,
  isOutcome,
  isPhase,
  transitionNotification,
} from "./machine.ts";
import { isBackend, type JobSnapshot, type NotificationState, type Persistence } from "./types.ts";

export function validId(value: string): string {
  const id = value.trim().replace(/^["'`]+|["'`]+$/g, "");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id))
    throw Error("Invalid job id.");
  return id;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNotificationState = (value: unknown): value is NotificationState => {
  if (!isRecord(value) || typeof value.state !== "string") return false;
  switch (value.state) {
    case "pending":
    case "sending":
    case "queued":
      return true;
    case "disabled":
      return (
        value.reason === "request" ||
        value.reason === "no_sink" ||
        value.reason === "legacy"
      );
    case "suppressed":
      return (
        value.reason === "read" ||
        value.reason === "owner_closed" ||
        value.reason === "owner_gone"
      );
    case "failed":
      return typeof value.error === "string";
    default:
      return false;
  }
};

const isPersistence = (value: unknown): value is Persistence => {
  if (value === "ok") return true;
  return (
    isRecord(value) &&
    (value.failed === "meta" ||
      value.failed === "log" ||
      value.failed === "report" ||
      value.failed === "unknown")
  );
};

/**
 * Records written before these fields carried their reason stored them as bare
 * strings. Read them forward instead of refusing them.
 */
export function upgradeNotification(
  value: unknown,
  error?: unknown,
): NotificationState {
  if (isNotificationState(value)) return value;
  if (isRecord(value) && typeof value.state === "string") {
    switch (value.state) {
      case "failed":
        return {
          state: "failed",
          error:
            typeof value.error === "string" && value.error
              ? value.error
              : typeof error === "string" && error
                ? error
                : "Completion pointer could not be queued.",
        };
      case "disabled":
        return {
          state: "disabled",
          reason:
            value.reason === "request" || value.reason === "no_sink"
              ? value.reason
              : "legacy",
        };
      case "suppressed":
        return {
          state: "suppressed",
          reason:
            value.reason === "owner_closed" || value.reason === "owner_gone"
              ? value.reason
              : "read",
        };
      case "queued":
        return { state: "queued" };
      case "sending":
        return { state: "sending" };
      case "pending":
        return { state: "pending" };
    }
  }
  switch (value) {
    case "failed":
      return {
        state: "failed",
        error:
          typeof error === "string" && error
            ? error
            : "Completion pointer could not be queued.",
      };
    case "disabled":
      return { state: "disabled", reason: "legacy" };
    case "queued":
      return { state: "queued" };
    case "suppressed":
      return { state: "suppressed", reason: "read" };
    case "sending":
      return { state: "sending" };
    default:
      return { state: "pending" };
  }
}
export function upgradePersistence(value: unknown): Persistence {
  if (isPersistence(value)) return value;
  if (isRecord(value) && "failed" in value) {
    return { failed: "unknown" };
  }
  return value === "failed" ? { failed: "unknown" } : "ok";
}
/** Bring an old record's access and pointer fields up to the current types. */
const upgradeFields = (record: Record<string, unknown>) => {
  record.notification = upgradeNotification(
    record.notification,
    record.notificationError,
  );
  delete record.notificationError;
  record.persistence = upgradePersistence(record.persistence);
  return record;
};

const looksLikeSnapshot = (record: Record<string, unknown>): boolean =>
  record.schemaVersion === 2 &&
  typeof record.id === "string" &&
  isPhase(record.phase) &&
  isJobStatus(record.status) &&
  (record.outcome === undefined || isOutcome(record.outcome)) &&
  typeof record.pid === "number" &&
  typeof record.startedAt === "number" &&
  Array.isArray(record.results) &&
  isRecord(record.runs) &&
  Array.isArray(record.roots) &&
  Array.isArray(record.readResultIds) &&
  Array.isArray(record.notes) &&
  typeof record.task === "string" &&
  Array.isArray(record.backends) &&
  record.backends.every(isBackend) &&
  typeof record.logPath === "string" &&
  typeof record.reportPath === "string";

export function atomicJson(path: string, value: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
export class JobStore {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  /** One job directory. The historical `workers/` name keeps existing records readable. */
  directory() {
    const path = join(this.root, "workers");
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    return path;
  }
  paths(id: string) {
    const dir = this.directory();
    validId(id);
    return {
      logPath: join(dir, `${id}.log`),
      reportPath: join(dir, `${id}.result.json`),
      metaPath: join(dir, `${id}.meta.json`),
    };
  }
  save(job: JobSnapshot) {
    atomicJson(this.paths(job.id).metaPath, job);
  }
  report(job: JobSnapshot) {
    atomicJson(job.reportPath, job);
  }
  append(job: JobSnapshot, text: string) {
    appendFileSync(job.logPath, text + "\n", { mode: 0o600 });
  }
  read(id: string): JobSnapshot | undefined {
    validId(id);
    try {
      const paths = this.paths(id);
      const parsed: unknown = JSON.parse(readFileSync(paths.metaPath, "utf8"));
      if (!isRecord(parsed) || parsed.id !== id) return undefined;
      if (parsed.schemaVersion === 2) {
        upgradeFields(parsed);
        const backends = parsed.backends ?? parsed.providers;
        parsed.backends =
          Array.isArray(backends) && backends.every(isBackend)
            ? backends
            : ["pi"];
        parsed.task ??= "";
        if (!looksLikeSnapshot(parsed)) return undefined;
        const record = parsed as unknown as JobSnapshot;
        if (record.phase !== "settled") {
          try {
            const reportRaw: unknown = JSON.parse(
              readFileSync(paths.reportPath, "utf8"),
            );
            if (
              isRecord(reportRaw) &&
              reportRaw.schemaVersion === 2 &&
              reportRaw.id === id &&
              reportRaw.epoch === record.epoch &&
              reportRaw.phase === "settled"
            ) {
              upgradeFields(reportRaw);
              const reportBackends = reportRaw.backends ?? reportRaw.providers;
              reportRaw.backends =
                Array.isArray(reportBackends) &&
                reportBackends.every(isBackend)
                  ? reportBackends
                  : record.backends;
              if (looksLikeSnapshot(reportRaw))
                return reportRaw as unknown as JobSnapshot;
            }
          } catch {
            /* No committed final report yet. */
          }
        }
        const alive = pidAlive(record.pid),
          birth =
            record.phase !== "settled" && alive
              ? birthIdentity(record.pid)
              : "";
        if (
          record.phase !== "settled" &&
          (!alive ||
            (record.ownerBirth && birth && birth !== record.ownerBirth))
        ) {
          record.phase = "settled";
          record.status = "interrupted";
          record.outcome = "interrupted";
          // A settled record with no end time hides its elapsed time, and a pointer
          // still pending can never fire now that its owner is gone.
          record.finishedAt ??= record.startedAt ?? Date.now();
          if (
            record.notification.state === "pending" ||
            record.notification.state === "sending"
          )
            record.notification = transitionNotification(record.notification, {
              type: "suppress",
              reason: "owner_gone",
            });
          record.notes = [
            ...(record.notes ?? []),
            "Owner process is gone. This is a read-only recovery view; no processes were signalled.",
          ];
        } else if (
          record.phase !== "settled" &&
          (!birth || !record.ownerBirth)
        )
          record.notes = [
            ...(record.notes ?? []),
            "Ownership unknown: process birth identity could not be verified.",
          ];
        return record;
      }
      // Legacy records remain read-only. Do not infer success from log prose.
      const backends = parsed.backends ?? parsed.providers;
      return {
        ...parsed,
        backends:
          Array.isArray(backends) && backends.every(isBackend)
            ? backends
            : ["pi"],
        phase:
          parsed.status === "running" &&
          typeof parsed.pid === "number" &&
          pidAlive(parsed.pid)
            ? "running"
            : "settled",
        results: [],
        runs: {},
        roots: Array.isArray(parsed.roots) ? parsed.roots : [],
        readResultIds: [],
        notification: { state: "disabled", reason: "legacy" },
        persistence: upgradePersistence(parsed.persistence),
        notes: [
          "Legacy metadata; result and usage fields may be unavailable.",
        ],
        ...paths,
      } as unknown as JobSnapshot;
    } catch {
      /* Missing or corrupt historical metadata. */
      return undefined;
    }
  }
  list(): JobSnapshot[] {
    const files: Array<{ id: string; mtime: number }> = [];
    try {
      const dir = this.directory();
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".meta.json")) continue;
        try {
          files.push({
            id: name.slice(0, -10),
            mtime: statSync(join(dir, name)).mtimeMs,
          });
        } catch {}
      }
    } catch {}
    return files
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 160)
      .flatMap(({ id }) => {
        try {
          const job = this.read(id);
          return job ? [job] : [];
        } catch {
          return [];
        }
      });
  }
  log(job: JobSnapshot, since = 0, maxBytes = 8000) {
    let fd: number | undefined;
    try {
      fd = openSync(this.paths(job.id).logPath, "r");
      const size = fstatSync(fd).size,
        start = Math.min(size, Math.max(0, since));
      const buffer = Buffer.alloc(
        Math.min(Math.max(0, maxBytes), 60000, size - start),
      );
      const count = readSync(fd, buffer, 0, buffer.length, start);
      return {
        text: buffer.subarray(0, count).toString("utf8"),
        next: start + count,
        size,
      };
    } catch {
      return { text: "", next: since, size: 0 };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  searchLog(job: JobSnapshot, query: string, maxChars = 8000) {
    const needle = query.toLowerCase();
    let fd: number | undefined;
    try {
      fd = openSync(this.paths(job.id).logPath, "r");
      const size = fstatSync(fd).size;
      const cap = 8 * 1024 * 1024;
      const readSize = Math.min(size, cap);
      const buffer = Buffer.alloc(readSize);
      const count = readSize
        ? readSync(fd, buffer, 0, readSize, 0)
        : 0;
      const lines = buffer.subarray(0, count).toString("utf8").split("\n");
      const matches: Array<{ line: number; text: string }> = [];
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index] ?? "";
        const at = line.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const start = Math.max(0, at - 180);
        const end = Math.min(line.length, at + needle.length + 300);
        matches.push({
          line: index + 1,
          text: `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`,
        });
      }
      let text =
        `query ${JSON.stringify(query)} · ${matches.length} match${matches.length === 1 ? "" : "es"}` +
        (size > cap ? " · searched first 8 MiB" : "");
      let included = 0;
      let truncated = size > cap;
      for (const match of matches) {
        const entry = `\n${match.line}: ${match.text}`;
        if (text.length + entry.length > maxChars) {
          truncated = true;
          break;
        }
        text += entry;
        included++;
      }
      if (matches.length > included)
        text += `\n... ${matches.length - included} more matches; raise maxChars or narrow the query.`;
      if (!matches.length)
        text +=
          "\nNo matching lines. The action log records progress items and the final result; full native CLI transcripts are not stored.";
      return { text, matches: matches.length, size, truncated };
    } catch {
      return {
        text: `No action log found for ${job.id}.`,
        matches: 0,
        size: 0,
        truncated: false,
      };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
