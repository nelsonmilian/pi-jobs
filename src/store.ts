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
import { birthIdentity } from "./workspace.ts";
import type {
  JobSnapshot,
  NotificationState,
  Persistence,
} from "./types.ts";

export function validId(value: string): string {
  const id = value.trim().replace(/^["'`]+|["'`]+$/g, "");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id))
    throw Error("Invalid job id.");
  return id;
}
/**
 * Records written before these fields carried their reason stored them as bare
 * strings. Read them forward instead of refusing them.
 */
export function upgradeNotification(
  value: unknown,
  error?: unknown,
): NotificationState {
  if (value && typeof value === "object" && "state" in value)
    return value as NotificationState;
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
  if (value === "ok" || (value && typeof value === "object" && "failed" in value))
    return value as Persistence;
  return value === "failed" ? { failed: "unknown" } : "ok";
}
/** Bring an old record's access and pointer fields up to the current types. */
const upgradeFields = (record: any) => {
  record.notification = upgradeNotification(
    record.notification,
    record.notificationError,
  );
  delete record.notificationError;
  record.persistence = upgradePersistence(record.persistence);
  return record;
};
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
  directory(kind: "worker" | "advisor") {
    const path = join(this.root, kind === "worker" ? "workers" : "advisors");
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    return path;
  }
  paths(kind: "worker" | "advisor", id: string) {
    const dir = this.directory(kind);
    validId(id);
    return {
      logPath: join(dir, `${id}.log`),
      reportPath: join(dir, `${id}.result.json`),
      metaPath: join(dir, `${id}.meta.json`),
    };
  }
  save(job: JobSnapshot) {
    atomicJson(this.paths(job.kind, job.id).metaPath, job);
  }
  report(job: JobSnapshot) {
    atomicJson(job.reportPath, job);
  }
  append(job: JobSnapshot, text: string) {
    appendFileSync(job.logPath, text + "\n", { mode: 0o600 });
  }
  read(id: string): JobSnapshot | undefined {
    validId(id);
    for (const kind of ["worker", "advisor"] as const) {
      try {
        const meta = JSON.parse(
          readFileSync(this.paths(kind, id).metaPath, "utf8"),
        );
        if (meta.id !== id) continue;
        if (meta.schemaVersion === 2) {
          // Normalize before the recovery checks read these fields.
          upgradeFields(meta);
          meta.backends ??= meta.providers ?? (kind === "worker" ? ["pi"] : []);
          if (meta.phase !== "settled") {
            try {
              const report = JSON.parse(
                readFileSync(this.paths(kind, id).reportPath, "utf8"),
              );
              if (
                report.schemaVersion === 2 &&
                report.id === id &&
                report.epoch === meta.epoch &&
                report.phase === "settled"
              )
                return upgradeFields({
                  ...report,
                  backends:
                    report.backends ?? report.providers ?? meta.backends,
                });
            } catch {
              /* No committed final report yet. */
            }
          }
          const alive = pidAlive(meta.pid),
            birth =
              meta.phase !== "settled" && alive ? birthIdentity(meta.pid) : "";
          if (
            meta.phase !== "settled" &&
            (!alive || (meta.ownerBirth && birth && birth !== meta.ownerBirth))
          ) {
            meta.phase = "settled";
            meta.status = "interrupted";
            meta.outcome = "interrupted";
            // A settled record with no end time hides its elapsed time, and a pointer
            // still pending can never fire now that its owner is gone.
            meta.finishedAt ??= meta.startedAt ?? Date.now();
            if (
              meta.notification.state === "pending" ||
              meta.notification.state === "sending"
            )
              meta.notification = {
                state: "suppressed",
                reason: "owner_gone",
              };
            meta.notes = [
              ...(meta.notes ?? []),
              "Owner process is gone. This is a read-only recovery view; no processes were signalled.",
            ];
          } else if (meta.phase !== "settled" && (!birth || !meta.ownerBirth))
            meta.notes = [
              ...(meta.notes ?? []),
              "Ownership unknown: process birth identity could not be verified.",
            ];
          return upgradeFields(meta);
        }
        // Legacy records remain read-only. Do not infer success from log prose.
        return {
          ...meta,
          kind,
          backends: meta.providers ?? (kind === "worker" ? ["pi"] : []),
          phase:
            meta.status === "running" && pidAlive(meta.pid)
              ? "running"
              : "settled",
          results: [],
          runs: {},
          roots: meta.roots ?? [],
          readResultIds: [],
          notification: { state: "disabled", reason: "legacy" },
          persistence: upgradePersistence(meta.persistence),
          notes: [
            "Legacy metadata; result and usage fields may be unavailable.",
          ],
          ...this.paths(kind, id),
        };
      } catch {
        /* Missing or corrupt historical metadata. */
      }
    }
  }
  list(): JobSnapshot[] {
    const files: Array<{ id: string; mtime: number }> = [];
    for (const kind of ["worker", "advisor"] as const) {
      try {
        const dir = this.directory(kind);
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
    }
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
      fd = openSync(this.paths(job.kind, job.id).logPath, "r");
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
}
