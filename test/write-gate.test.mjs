import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdapter, probeCLI } from "../src/adapters.ts";

// A stub CLI on PATH decides these outcomes, so no account and no model turn are
// involved. The stub prints a version no real CLI reports, which proves the
// refusal came from the stub rather than an installed binary.

const quote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;

function stubCli(t, { version, help }) {
  const dir = mkdtempSync(join(tmpdir(), "pi-jobs-stub-"));
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(
    join(dir, "claude"),
    `#!/bin/sh\ncase "$1" in\n  --version) printf '%s\\n' ${quote(version)} ;;\n  *) printf '%s\\n' ${quote(help)} ;;\nesac\n`,
  );
  chmodSync(join(dir, "claude"), 0o755);
  const path = `${dir}:${process.env.PATH}`;
  const previous = process.env.PATH;
  process.env.PATH = path;
  t.after(() => {
    process.env.PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return { PATH: path, HOME: join(dir, "home") };
}

const ALL_CLAUDE_FLAGS =
  "usage: claude --output-format --safe-mode --strict-mcp-config --permission-prompts --settings --permission-mode --tools --allowedTools --add-dir --mcp-config --model --effort --no-session-persistence --verbose";

const spec = {
  runId: "probe-error-test",
  backend: "claude",
  cwd: tmpdir(),
  prompt: "unused by the probe",
  mode: "workspace",
  write: true,
  timeoutMs: 5000,
};
const context = () => {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    emit: () => {},
    stop: () => controller.abort(),
  };
};

test("a CLI missing restriction flags reports the missing flags", async (t) => {
  const env = stubCli(t, {
    version: "9.9.9 (Claude Code)",
    help: "usage: claude --output-format --safe-mode",
  });
  await assert.rejects(
    () => probeCLI("claude", env),
    (error) => {
      assert.equal(error.code, "unsupported_cli_version");
      assert.deepEqual(error.missing, [
        "--strict-mcp-config",
        "--permission-prompts",
        "--settings",
        "--permission-mode",
        "--tools",
        "--allowedTools",
        "--add-dir",
        "--mcp-config",
        "--model",
        "--effort",
        "--no-session-persistence",
        "--verbose",
      ]);
      return true;
    },
  );
});

test("a flag failure is not reported as a generic setup failure", async (t) => {
  const env = stubCli(t, {
    version: "9.9.9 (Claude Code)",
    help: "usage: claude --output-format --safe-mode",
  });
  const run = context();
  t.after(run.stop);
  const result = await createAdapter("claude", env).run(spec, run);
  assert.equal(result.outcome, "failed");
  assert.equal(result.error.code, "unsupported_cli_version");
  assert.match(result.error.message, /--permission-prompts/);
});

test("a version outside the validated range refuses the write and names the escape hatch", async (t) => {
  const env = stubCli(t, {
    version: "9.9.9 (Claude Code)",
    help: ALL_CLAUDE_FLAGS,
  });
  const run = context();
  t.after(run.stop);
  const result = await createAdapter("claude", env).run(spec, run);
  assert.equal(result.error.code, "unsupported_cli_version");
  assert.match(result.error.message, /9\.9\.9/);
  assert.match(result.error.message, /PI_JOBS_UNTESTED_WRITE/);
});

test("the escape hatch admits the out-of-range build", async (t) => {
  const env = stubCli(t, {
    version: "9.9.9 (Claude Code)",
    help: ALL_CLAUDE_FLAGS,
  });
  const run = context();
  t.after(run.stop);
  const result = await createAdapter("claude", {
    ...env,
    PI_JOBS_UNTESTED_WRITE: "1",
  }).run(spec, run);
  // The stub exits without speaking the protocol, so the run still fails. The
  // point is that it failed past the gate rather than at it.
  assert.notEqual(result.error?.code, "unsupported_cli_version");
});
