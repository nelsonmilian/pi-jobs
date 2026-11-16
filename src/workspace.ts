import { createHash, randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, join, resolve, relative, sep, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { pidAlive } from "./process.ts";
import type { RootChange } from "./types.ts";
const exec = promisify(execFile);
export function birthIdentity(pid: number): string {
  try {
    if (process.platform === "linux") {
      const s = readFileSync(`/proc/${pid}/stat`, "utf8");
      return (
        s
          .slice(s.lastIndexOf(")") + 1)
          .trim()
          .split(/\s+/)[19] ?? ""
      );
    }
    return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8",
      timeout: 1000,
    }).trim();
  } catch {
    return "";
  }
}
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
        const owner = JSON.parse(readFileSync(join(guard, "owner"), "utf8"));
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
        old = JSON.parse(readFileSync(existingPath, "utf8"));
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
export interface Observation {
  dir: string;
  files: Record<string, { hash: string | null; index: string }>;
  complete: boolean;
  note: string;
  diffStat: string;
}
export async function observe(
  dir: string,
  signal?: AbortSignal,
): Promise<Observation> {
  const result: Observation = {
    dir,
    files: Object.create(null),
    complete: true,
    note: "",
    diffStat: "",
  };
  try {
    const options = {
      cwd: dir,
      signal,
      timeout: 3000,
      maxBuffer: 8 * 1024 * 1024,
    };
    const [{ stdout: tracked }, { stdout: untracked }] = await Promise.all([
      exec("git", ["ls-files", "--stage", "-z"], options),
      exec(
        "git",
        ["ls-files", "--others", "--exclude-standard", "-z"],
        options,
      ),
    ]);
    const paths = new Map<string, string>();
    for (const entry of tracked.split("\0").filter(Boolean)) {
      const tab = entry.indexOf("\t");
      const name = entry.slice(tab + 1);
      paths.set(name, (paths.get(name) ?? "") + entry.slice(0, tab));
    }
    for (const name of untracked.split("\0").filter(Boolean))
      paths.set(name, "untracked");
    // Small batches bound open files and memory while preserving arbitrary filenames.
    const entries = [...paths];
    for (let i = 0; i < entries.length; i += 8) {
      signal?.throwIfAborted();
      await Promise.all(
        entries.slice(i, i + 8).map(async ([name, index]) => {
          try {
            const full = join(dir, name),
              info = await lstat(full);
            if (info.size > 64 * 1024 * 1024) throw Error("large file");
            const data = info.isSymbolicLink()
              ? await readlink(full)
              : info.isFile()
                ? await readFile(full, { signal })
                : "directory";
            result.files[name] = {
              hash: createHash("sha256")
                .update(data)
                .update(String(info.mode))
                .digest("hex"),
              index,
            };
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT")
              result.files[name] = { hash: null, index };
            else {
              result.complete = false;
              result.note = "Some paths could not be fingerprinted.";
            }
          }
        }),
      );
    }
    try {
      result.diffStat = (
        await exec("git", ["diff", "--stat", "HEAD"], options)
      ).stdout.trim();
    } catch {
      result.diffStat = "diff unavailable";
    }
  } catch {
    result.complete = false;
    result.note =
      "Workspace observation unavailable (not a repository, timeout, or read failure).";
  }
  return result;
}
export function compareObservations(
  before: Observation,
  after: Observation,
): RootChange {
  const changed: string[] = [],
    removed: string[] = [];
  for (const name of new Set([
    ...Object.keys(before.files),
    ...Object.keys(after.files),
  ])) {
    const a = before.files[name],
      b = after.files[name];
    if (a?.hash && (!b || b.hash === null)) removed.push(name);
    else if (b?.hash && (a?.hash !== b.hash || a?.index !== b.index))
      changed.push(name);
  }
  return {
    dir: after.dir,
    changed,
    removed,
    complete: before.complete && after.complete,
    attribution:
      after.note ||
      before.note ||
      "Workspace content and index compared before and after; external edits may also contribute.",
    diffStat: after.diffStat,
  };
}
