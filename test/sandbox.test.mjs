import test from "node:test";
import assert from "node:assert/strict";
import { prepareCLI } from "../src/adapters.ts";
import { redact } from "../src/cli-support.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("native backends launch directly with native containment settings and no permissive retry", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "jobs-native-policy-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const backend of ["codex", "claude", "grok", "antigravity"])
    for (const write of [false, true]) {
      const prepared = await prepareCLI({
        backend,
        runId: "native",
        mode: "workspace",
        cwd,
        prompt: "fixture",
        write,
        readRoots: [cwd],
        writeRoots: write ? [cwd] : [],
        timeoutMs: 1000,
      });
      t.after(prepared.cleanup);
      const { command, args } = prepared.plan;
      assert.equal(command, backend === "antigravity" ? "agy" : backend);
      assert.ok(!args.includes("danger-full-access"));
      assert.ok(!args.includes("--dangerously-bypass-approvals-and-sandbox"));
      if (backend === "codex" || backend === "grok")
        assert.equal(
          args[args.indexOf("--sandbox") + 1],
          write
            ? backend === "grok"
              ? "workspace"
              : "workspace-write"
            : "read-only",
        );
      if (backend === "grok") {
        for (const source of ["CURSOR", "CLAUDE", "CODEX"])
          for (const kind of [
            "SKILLS",
            "RULES",
            "AGENTS",
            "MCPS",
            "HOOKS",
            "SESSIONS",
          ])
            assert.equal(
              prepared.plan.env[`GROK_${source}_${kind}_ENABLED`],
              "0",
              `${source} ${kind}`,
            );
      }
      if (backend === "claude") {
        const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
        assert.equal(settings.sandbox.enabled, true);
        assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
        assert.deepEqual(settings.sandbox.excludedCommands, []);
        if (write) {
          assert.ok(
            args[args.indexOf("--allowedTools") + 1].includes("Edit(//"),
          );
          assert.ok(
            !args[args.indexOf("--allowedTools") + 1]
              .split(",")
              .includes("Edit"),
          );
        }
      }
      if (backend === "antigravity") {
        assert.ok(args.includes("--no-server"));
        assert.ok(args.includes("--sandbox"));
        const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
        assert.equal(settings.enableTerminalSandbox, true);
        assert.ok(settings.permissions.deny.includes("unsandboxed(*)"));
        assert.ok(!settings.permissions.allow.includes("command(*)"));
        assert.equal(
          settings.toolPermission,
          write ? "proceed-in-sandbox" : "request-review",
        );
      }
    }
});

test("research keeps native sandboxing and file/command tool restrictions", async (t) => {
  for (const backend of ["codex", "claude", "grok", "antigravity"]) {
    const prepared = await prepareCLI({
      backend,
      runId: "research",
      mode: "research",
      cwd: tmpdir(),
      prompt: "fixture",
      write: false,
      timeoutMs: 1000,
    });
    t.after(prepared.cleanup);
    assert.notEqual(prepared.plan.cwd, tmpdir());
    const args = prepared.plan.args;
    if (backend === "codex" || backend === "grok")
      assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
    if (backend === "claude")
      assert.equal(args[args.indexOf("--tools") + 1], "WebSearch,WebFetch");
    if (backend === "antigravity")
      assert.ok(
        JSON.parse(
          args[args.indexOf("--settings") + 1],
        ).permissions.deny.includes("command(*)"),
      );
  }
});

// Covers the helper only. The adapter call sites that apply it to event text and
// result text are exercised by the live smoke scripts, not by this test.
test("the redaction helper strips env values and token patterns", () => {
  assert.equal(
    redact("my-secret-value Bearer opaque-token sk-abcdefghijklmnop", {
      TEST_API_KEY: "my-secret-value",
    }),
    "[REDACTED] Bearer [REDACTED] [REDACTED]",
  );
});
