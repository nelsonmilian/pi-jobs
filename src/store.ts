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
import { isValidBackendId, type JobSnapshot, type NotificationState, type Persistence } from "./types.ts";

export function validId(value: string): string {
  const id = value.trim().replace(/^["'`]+|["'`]+$/g, "");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id))
    throw Error("Invalid job id.");
  return id;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isRunStepValue = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.at === "number" &&
  (value.category === "tool" || value.category === "status") &&
  typeof value.text === "string" &&
  (value.state === undefined ||
    value.state === "active" ||
    value.state === "done" ||
    value.state === "error") &&
  (value.tool === undefined || typeof value.tool === "string") &&
  (value.target === undefined || typeof value.target === "string") &&
  (value.detail === undefined || typeof value.detail === "string") &&
  (value.durationMs === undefined || typeof value.durationMs === "number");
const isUsageSampleValue = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.at === "number" &&
  typeof value.out === "number";
const isRunViewValue = (value: unknown): boolean =>
  isRecord(value) &&
  isPhase(value.phase) &&
  (value.progress === undefined || typeof value.progress === "string") &&
  (value.usage === undefined || isRecord(value.usage)) &&
  (value.steps === undefined ||
    (Array.isArray(value.steps) && value.steps.every(isRunStepValue))) &&
  (value.text === undefined || typeof value.text === "string") &&
  (value.usageSamples === undefined ||
    (Array.isArray(value.usageSamples) &&
      value.usageSamples.every(isUsageSampleValue))) &&
  (value.startedAt === undefined || typeof value.startedAt === "number") &&
  (value.timeoutMs === undefined || typeof value.timeoutMs === "number");
const isRootChangeValue = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.dir === "string" &&
  isStringArray(value.changed) &&
  isStringArray(value.removed) &&
  typeof value.complete === "boolean" &&
  typeof value.attribution === "string" &&
  typeof value.diffStat === "string";
const isResultValue = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.provider === "string" &&
  isOutcome(value.outcome) &&
  typeof value.text === "string" &&
  isRecord(value.usage) &&
  typeof value.cleanupConfirmed === "boolean";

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
  typeof record.sessionId === "string" &&
  typeof record.epoch === "string" &&
  typeof record.pid === "number" &&
  typeof record.ownerBirth === "string" &&
  typeof record.cwd === "string" &&
  typeof record.task === "string" &&
  Array.isArray(record.backends) &&
  record.backends.every(isValidBackendId) &&
  (record.mode === "workspace" || record.mode === "research") &&
  isPhase(record.phase) &&
  isJobStatus(record.status) &&
  (record.outcome === undefined || isOutcome(record.outcome)) &&
  typeof record.startedAt === "number" &&
  (record.finishedAt === undefined || typeof record.finishedAt === "number") &&
  typeof record.revision === "number" &&
  typeof record.writable === "boolean" &&
  typeof record.model === "string" &&
  Array.isArray(record.results) &&
  record.results.every(isResultValue) &&
  isRecord(record.runs) &&
  Object.entries(record.runs).every(
    ([backend, value]) => isValidBackendId(backend) && isRunViewValue(value),
  ) &&
  Array.isArray(record.roots) &&
  record.roots.every(isRootChangeValue) &&
  isStringArray(record.readResultIds) &&
  typeof record.logPath === "string" &&
  typeof record.reportPath === "string" &&
  isStringArray(record.notes) &&
  (record.tags === undefined ||
    (isStringArray(record.tags) && record.tags.length <= 8)) &&
  (record.dependsOn === undefined || isStringArray(record.dependsOn)) &&
  (record.budgetUsd === undefined ||
    (typeof record.budgetUsd === "number" && Number.isFinite(record.budgetUsd))) &&
  (record.maxSteps === undefined ||
    (typeof record.maxSteps === "number" && Number.isInteger(record.maxSteps))) &&
  (record.idleTimeoutMs === undefined ||
    (typeof record.idleTimeoutMs === "number" &&
      Number.isInteger(record.idleTimeoutMs))) &&
  (record.worktree === undefined ||
    (isRecord(record.worktree) &&
      typeof record.worktree.path === "string" &&
      typeof record.worktree.branch === "string" &&
      typeof record.worktree.root === "string")) &&
  (record.fallbacks === undefined ||
    (Array.isArray(record.fallbacks) &&
      record.fallbacks.every(isValidBackendId))) &&
  (record.format === undefined ||
    record.format === "text" ||
    record.format === "json") &&
  (record.resultSchema === undefined || isRecord(record.resultSchema)) &&
  isNotificationState(record.notification) &&
  isPersistence(record.persistence);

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
type JobPaths = {
  logPath: string;
  reportPath: string;
  metaPath: string;
};
export class JobStore {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  directoryPath() {
    return join(this.root, "jobs");
  }
  private ensureDirectory() {
    const path = this.directoryPath();
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    return path;
  }
  private pathsIn(directory: string, id: string): JobPaths {
    const cleanId = validId(id);
    return {
      logPath: join(directory, `${cleanId}.log`),
      reportPath: join(directory, `${cleanId}.result.json`),
      metaPath: join(directory, `${cleanId}.meta.json`),
    };
  }
  paths(id: string): JobPaths {
    return this.pathsIn(this.directoryPath(), id);
  }
  save(job: JobSnapshot) {
    const paths = this.paths(job.id);
    this.ensureDirectory();
    atomicJson(paths.metaPath, job);
  }
  report(job: JobSnapshot) {
    this.ensureDirectory();
    atomicJson(this.paths(job.id).reportPath, job);
  }
  append(job: JobSnapshot, text: string) {
    this.ensureDirectory();
    appendFileSync(job.logPath, text + "\n", { mode: 0o600 });
  }
  read(id: string): JobSnapshot | undefined {
    return this.readPaths(validId(id), this.paths(id));
  }
  private readPaths(
    id: string,
    paths: JobPaths,
  ): JobSnapshot | undefined {
    try {
      const parsed: unknown = JSON.parse(readFileSync(paths.metaPath, "utf8"));
      if (!isRecord(parsed) || parsed.id !== id) return undefined;
      if (parsed.schemaVersion === 2) {
        upgradeFields(parsed);
        const backends = parsed.backends ?? parsed.providers;
        parsed.backends =
          Array.isArray(backends) && backends.every(isValidBackendId)
            ? backends
            : ["pi"];
        parsed.task ??= "";
        parsed.sessionId ??= "";
        parsed.epoch ??= "";
        parsed.ownerBirth ??= "";
        parsed.cwd ??= "";
        parsed.revision ??= 0;
        parsed.writable ??= false;
        parsed.model ??= "default";
        parsed.mode =
          parsed.mode === "research" ? "research" : "workspace";
        parsed.logPath ??= paths.logPath;
        parsed.reportPath ??= paths.reportPath;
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
                reportBackends.every(isValidBackendId)
                  ? reportBackends
                  : record.backends;
              reportRaw.mode =
                reportRaw.mode === "research" ? "research" : "workspace";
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
      const phase =
        parsed.status === "running" &&
        typeof parsed.pid === "number" &&
        pidAlive(parsed.pid)
          ? ("running" as const)
          : ("settled" as const);
      const status = isJobStatus(parsed.status)
        ? parsed.status
        : phase === "running"
          ? "running"
          : "failed";
      const legacyRoots = Array.isArray(parsed.roots)
        ? parsed.roots.flatMap((root) =>
            isRecord(root) &&
            typeof root.dir === "string" &&
            isStringArray(root.changed) &&
            isStringArray(root.removed)
              ? [
                  {
                    dir: root.dir,
                    changed: root.changed,
                    removed: root.removed,
                    complete:
                      typeof root.complete === "boolean"
                        ? root.complete
                        : true,
                    attribution:
                      typeof root.attribution === "string"
                        ? root.attribution
                        : "",
                    diffStat:
                      typeof root.diffStat === "string" ? root.diffStat : "",
                  },
                ]
              : [],
          )
        : [];
      return {
        schemaVersion: 2,
        id,
        sessionId:
          typeof parsed.sessionId === "string" ? parsed.sessionId : "",
        epoch: typeof parsed.epoch === "string" ? parsed.epoch : "",
        pid: typeof parsed.pid === "number" ? parsed.pid : 0,
        ownerBirth:
          typeof parsed.ownerBirth === "string" ? parsed.ownerBirth : "",
        mode: parsed.mode === "research" ? "research" : "workspace",
        cwd: typeof parsed.cwd === "string" ? parsed.cwd : "",
        task: typeof parsed.task === "string" ? parsed.task : "",
        backends:
          Array.isArray(backends) && backends.every(isValidBackendId)
            ? backends
            : ["pi"],
        phase,
        status,
        ...(isOutcome(parsed.outcome) ? { outcome: parsed.outcome } : {}),
        startedAt:
          typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
        ...(typeof parsed.finishedAt === "number"
          ? { finishedAt: parsed.finishedAt }
          : {}),
        revision:
          typeof parsed.revision === "number" ? parsed.revision : 0,
        writable: parsed.writable === true,
        model: typeof parsed.model === "string" ? parsed.model : "default",
        results: [],
        runs: {},
        roots: legacyRoots,
        readResultIds: [],
        notification: { state: "disabled", reason: "legacy" },
        persistence: upgradePersistence(parsed.persistence),
        notes: [
          "Legacy metadata; result and usage fields may be unavailable.",
        ],
        ...paths,
      };
    } catch {
      /* Missing or corrupt historical metadata. */
      return undefined;
    }
  }
  list(): JobSnapshot[] {
    const files: Array<{ id: string; mtime: number }> = [];
    try {
      const dir = this.directoryPath();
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
  /** Deletes a job's stored meta, log and report files. Returns whether any file was removed. */
  remove(id: string): boolean {
    const paths = this.paths(id);
    let removed = false;
    for (const path of [paths.metaPath, paths.reportPath, paths.logPath]) {
      try {
        rmSync(path, { force: true });
        removed = true;
      } catch {}
    }
    return removed;
  }
  log(job: JobSnapshot, since = 0, maxBytes = 8000) {
    let fd: number | undefined;
    try {
      fd = openSync(job.logPath, "r");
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
      fd = openSync(job.logPath, "r");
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
