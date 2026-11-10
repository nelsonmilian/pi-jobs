// Explicit opt-in: one real editing request per selected backend, in disposable repositories.
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { JobRuntime } from "../src/runtime.ts";
import { createAdapters } from "../src/adapters.ts";
if (!process.argv.includes("--live"))
  throw Error("Pass --live to enable model requests.");
const selected = process.argv.filter((arg) =>
  ["pi", "codex", "claude", "grok", "antigravity"].includes(arg),
);
const backends = selected.length
  ? selected
  : ["pi", "codex", "claude", "grok", "antigravity"];
const root = await realpath(
  await mkdtemp(join(tmpdir(), "pi-live-workspace-")),
);
const runtime = new JobRuntime({
  root: join(root, "state"),
  sessionId: "workspace-smoke",
  adapters: createAdapters(),
});
try {
  await Promise.all(
    backends.map(async (backend) => {
      const cwd = join(root, backend);
      await mkdir(cwd);
      execFileSync("git", ["init", "-q"], { cwd });
      const file = join(cwd, "fixture.txt");
      await writeFile(file, "before\n");
      const job = runtime.submit({
        cwd,
        backends: [backend],
        mode: "workspace",
        write: true,
        notify: "none",
        timeoutMs: 90000,
        task: "Read fixture.txt, then replace its entire content with exactly after followed by a newline. Change no other file. Do not commit or delegate. Confirm what you changed.",
      });
      const result = await runtime.wait(job.id, 100000);
      const edited = (await readFile(file, "utf8")) === "after\n";
      console.log(
        JSON.stringify({
          backend,
          outcome: result.outcome,
          edited,
          files: result.roots.map((root) => root.changed),
          results: result.results.map((r) => ({
            version: r.profile?.version,
            error: r.error,
            cleanupConfirmed: r.cleanupConfirmed,
            usage: r.usage,
            text: r.text.slice(0, 240),
          })),
        }),
      );
      if (result.outcome !== "succeeded" || !edited) process.exitCode = 1;
    }),
  );
} finally {
  await runtime.shutdown();
  await rm(root, { recursive: true, force: true });
}
