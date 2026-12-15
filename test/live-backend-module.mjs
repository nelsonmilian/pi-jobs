// Explicit opt-in proof: load a configured Pi-based module and run one live job.
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBackendRegistry } from "../src/registry.ts";
import { JobRuntime } from "../src/runtime.ts";
if (!process.argv.includes("--live"))
  throw Error("Pass --live to enable a model request.");

const root = await realpath(
  await mkdtemp(join(tmpdir(), "pi-jobs-live-backend-module-")),
);
const agentDir = join(root, "agent");
const cwd = join(root, "workspace");
await mkdir(agentDir);
await mkdir(cwd);
const modulePath = join(root, "pi-proof.mjs");
const api = new URL("../src/backend-api.ts", import.meta.url).href;
await writeFile(
  modulePath,
  `import { piPolicy, createPiAdapter } from ${JSON.stringify(api)};
export default {
  policy: { ...piPolicy, id: "pi-proof", label: "Pi Proof", aliases: [] },
  createAdapter: createPiAdapter,
};`,
);
await writeFile(
  join(agentDir, "jobs-backends.json"),
  JSON.stringify({ schemaVersion: 1, modules: [modulePath] }),
);
const registry = await loadBackendRegistry(agentDir, process.env);
if (registry.errors.length) {
  console.error(registry.errors.join("\n"));
  process.exitCode = 1;
} else {
  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "live-backend-module",
    registry,
    adapters: registry.createAdapters(process.env),
  });
  try {
    const model =
      process.env.PI_JOBS_LIVE_MODEL ??
      "openrouter/deepseek/deepseek-v4.1-flash-1214";
    const job = runtime.submit({
      cwd,
      backends: ["pi-proof"],
      mode: "workspace",
      model,
      notify: "none",
      timeoutMs: 120000,
      task: "Reply exactly OK. Do not use tools or read any files.",
    });
    const result = await runtime.wait(job.id, 130000);
    console.log(
      JSON.stringify(
        {
          backends: result.backends,
          outcome: result.outcome,
          model: result.model,
          results: result.results.map((entry) => ({
            provider: entry.provider,
            outcome: entry.outcome,
            text: entry.text.slice(0, 80),
            error: entry.error,
            usage: entry.usage,
            cleanupConfirmed: entry.cleanupConfirmed,
            version: entry.profile?.version,
          })),
        },
        null,
        2,
      ),
    );
    if (
      result.outcome !== "succeeded" ||
      result.results[0]?.text.trim() !== "OK" ||
      result.results[0]?.cleanupConfirmed !== true
    )
      process.exitCode = 1;
    if (process.argv.includes("--write")) {
      const writeCwd = join(root, "write-workspace");
      await mkdir(writeCwd);
      execFileSync("git", ["init", "-q"], { cwd: writeCwd });
      await writeFile(join(writeCwd, "fixture.txt"), "before\n");
      const writeJob = runtime.submit({
        cwd: writeCwd,
        backends: ["pi-proof"],
        mode: "workspace",
        write: true,
        model,
        notify: "none",
        timeoutMs: 120000,
        task: "Read fixture.txt, then replace its entire content with exactly after followed by a newline. Change no other file. Do not commit or delegate. Confirm what you changed.",
      });
      const writeResult = await runtime.wait(writeJob.id, 130000);
      const edited =
        (await readFile(join(writeCwd, "fixture.txt"), "utf8")) === "after\n";
      console.log(
        JSON.stringify(
          {
            writeProof: true,
            edited,
            outcome: writeResult.outcome,
            roots: writeResult.roots.map((entry) => entry.changed),
            results: writeResult.results.map((entry) => ({
              provider: entry.provider,
              outcome: entry.outcome,
              text: entry.text.slice(0, 160),
              error: entry.error,
              cleanupConfirmed: entry.cleanupConfirmed,
              version: entry.profile?.version,
            })),
          },
          null,
          2,
        ),
      );
      if (
        writeResult.outcome !== "succeeded" ||
        !edited ||
        writeResult.results[0]?.cleanupConfirmed !== true
      )
        process.exitCode = 1;
    }
  } finally {
    await runtime.shutdown();
    await rm(root, { recursive: true, force: true });
  }
}
