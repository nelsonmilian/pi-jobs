import { birthIdentity, pidAlive } from "./process.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function canonicalRoot(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  let target = resolve(path);
  while (!existsSync(target)) {
    const parent = dirname(target);
    if (parent === target) break;
    target = parent;
  }
  if (!(await lstat(target)).isDirectory()) target = dirname(target);
  target = await realpath(target);
  try {
    const { stdout } = await exec("git", ["rev-parse", "--show-toplevel"], {
      cwd: target,
      signal,
      timeout: 3000,
    });
    return await realpath(stdout.trim());
  } catch (error) {
    signal?.throwIfAborted();
    return target;
  }
}
const overlaps = (a: string, b: string) => {
  const rel = relative(a, b);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))
  );
};
interface LeaseRecord {
  id: string;
  roots: string[];
  ownerPid: number;
  ownerBirth: string;
  children: Array<{ pid: number; birth: string }>;
  quarantined?: boolean;
  launching?: boolean;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isLeaseRecord = (value: unknown): value is LeaseRecord => {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    !isStringArray(value.roots) ||
    typeof value.ownerPid !== "number" ||
    typeof value.ownerBirth !== "string" ||
    !Array.isArray(value.children)
  )
    return false;
  if (
    !value.children.every(
      (child) =>
        isRecord(child) &&
        typeof child.pid === "number" &&
        typeof child.birth === "string",
    )
  )
    return false;
  if (
    value.quarantined !== undefined &&
    typeof value.quarantined !== "boolean"
  )
    return false;
  if (value.launching !== undefined && typeof value.launching !== "boolean")
    return false;
  return true;
};
export async function acquireLease(
  dir: string,
  paths: string[],
  id: string,
  signal?: AbortSignal,
) {
  const roots = [
    ...new Set(
      await Promise.all(paths.map((path) => canonicalRoot(path, signal))),
    ),
  ].sort();
  signal?.throwIfAborted();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const guard = join(dir, ".acquire");
  const token = randomUUID();
  const until = performance.now() + 1000;
  while (true) {
    signal?.throwIfAborted();
    try {
      mkdirSync(guard, { mode: 0o700 });
      writeFileSync(
        join(guard, "owner"),
        JSON.stringify({
          pid: process.pid,
          birth: birthIdentity(process.pid),
          token,
        }),
      );
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // An incomplete guard is deliberately not stolen. No write task is launched.
      try {
        const owner: unknown = JSON.parse(
          readFileSync(join(guard, "owner"), "utf8"),
        );
        if (!isRecord(owner) || typeof owner.pid !== "number")
          throw Error("Invalid guard owner.");
        if (!pidAlive(owner.pid)) {
          rmSync(guard, { recursive: true, force: true });
          continue;
        }
      } catch {}
      if (performance.now() > until)
        throw Error(
          "workspace_busy: workspace lease acquisition is in progress.",
        );
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  const file = join(dir, `${id}.json`);
  const record: LeaseRecord = {
    id,
    roots,
    ownerPid: process.pid,
    ownerBirth: birthIdentity(process.pid),
    children: [],
  };
  try {
    for (const name of readdirSync(dir).filter((name) =>
      name.endsWith(".json"),
    )) {
      const existingPath = join(dir, name);
      let old: LeaseRecord;
      try {
        const parsed: unknown = JSON.parse(readFileSync(existingPath, "utf8"));
        if (!isLeaseRecord(parsed))
          throw Error("Invalid lease record.");
        old = parsed;
      } catch {
        throw Error("workspace_busy: unreadable lease requires inspection.");
      }
      // A dead owner with no live children and no unresolved launch intent is
      // reclaimable. A quarantined lease is not: cleanup that could not be
      // confirmed means the recorded child set may be incomplete, so an operator
      // clears it by removing the lease file once nothing is writing.
      if (
        !old.launching &&
        !old.quarantined &&
        !pidAlive(old.ownerPid) &&
        old.children.every(
          (child) => !pidAlive(child.pid) && !pidAlive(-child.pid),
        )
      ) {
        rmSync(existingPath);
        continue;
      }
      if (
        roots.some((root) =>
          old.roots.some(
            (other) => overlaps(root, other) || overlaps(other, root),
          ),
        )
      )
        throw Error(`workspace_busy: ${old.id} owns an overlapping workspace.`);
    }
    writeFileSync(file, JSON.stringify(record), { mode: 0o600, flag: "wx" });
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
  let released = false;
  return {
    roots,
    // Persist intent before spawning. A crash before PID registration must fail
    // closed: an unrecorded child may already have received an argv prompt.
    beginLaunch: async () => {
      if (released) throw Error("Workspace lease was released.");
      record.launching = true;
      writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
    },
    recordProcess: async (pid: number) => {
      if (released) throw Error("Workspace lease was released.");
      record.children.push({ pid, birth: birthIdentity(pid) });
      record.launching = false;
      writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
    },
    quarantine: () => {
      if (released) return;
      record.quarantined = true;
      // A settled quarantine must not also claim a launch is still in flight, and
      // a released lease must not be written back into existence.
      delete record.launching;
      writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
    },
    release: async () => {
      if (!released) {
        released = true;
        rmSync(file, { force: true });
      }
    },
  };
}
