// Explicit opt-in only: this sends a trivial prompt through installed, authenticated CLIs.
import { createAdapter } from "../src/adapters.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
if (!process.argv.includes("--live"))
  throw Error("Pass --live to enable model requests.");
const cancel = process.argv.includes("--cancel");
const selected = process.argv.filter((arg) =>
  ["pi", "codex", "claude", "grok", "antigravity"].includes(arg),
);
const backends = selected.length
  ? selected
  : ["pi", "codex", "claude", "grok", "antigravity"];
const root = await mkdtemp(join(tmpdir(), "pi-live-smoke-"));
try {
  await Promise.all(
    backends.map(async (backend) => {
      const adapter = createAdapter(backend),
        controller = new AbortController();
      let profile;
      try {
        profile = await adapter.probe();
        let cancelTimer;
        const deadline = setTimeout(() => controller.abort("deadline"), 45000);
        if (cancel)
          cancelTimer = setTimeout(() => controller.abort("user"), 1500);
        const events = [];
        try {
          const result = await adapter.run(
            {
              runId: "smoke-" + backend,
              backend,
              cwd: root,
              prompt: cancel
                ? "Count from one to two hundred, writing each number on its own line. Do not use tools."
                : "Reply exactly OK. Do not use tools or read any files.",
              write: false,
              timeoutMs: 45000,
            },
            {
              signal: controller.signal,
              emit: (event) => {
                events.push(event.type);
              },
            },
          );
          console.log(
            JSON.stringify({
              backend,
              version: profile.version,
              mode: cancel ? "cancel" : "result",
              outcome: result.outcome,
              text: result.text.slice(0, 80),
              error: result.error,
              usage: result.usage,
              model: result.model,
              cleanupConfirmed: result.cleanupConfirmed,
              events: [...new Set(events)],
            }),
          );
          if (
            !result.cleanupConfirmed ||
            (!cancel && result.outcome !== "succeeded") ||
            (cancel && result.outcome !== "cancelled")
          )
            process.exitCode = 1;
        } finally {
          clearTimeout(deadline);
          clearTimeout(cancelTimer);
        }
      } catch (error) {
        console.log(JSON.stringify({ backend, error: error.message }));
        process.exitCode = 1;
      }
    }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
