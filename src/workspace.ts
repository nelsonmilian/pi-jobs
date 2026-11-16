import type { RootChange } from "./types.ts";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

// Split callers import from leases.ts and process.ts. These re-exports keep the
// original module path loadable, which the lease race test depends on because it
// spawns a subprocess against this exact file.
export { acquireLease, canonicalRoot } from "./leases.ts";
export { birthIdentity } from "./process.ts";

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

