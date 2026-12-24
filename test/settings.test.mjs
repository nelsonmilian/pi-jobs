import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

async function implementation(name) {
  return import(`../src/${name}.ts`);
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-jobs-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const success = (text = "done") => ({
  outcome: "succeeded",
  text,
  usage: { completeness: "final" },
  cleanupConfirmed: true,
});

test("budgetUsd stops a running job when live cost reaches the limit", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, context) => {
          context.emit({
            type: "usage",
            totals: { costUsd: 0.25, completeness: "interim" },
          });
          if (!context.signal.aborted)
            await new Promise((resolve) =>
              context.signal.addEventListener("abort", resolve, { once: true }),
            );
          return { ...success("stopped"), outcome: "cancelled" };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "spend",
    cwd: root,
    budgetUsd: 0.1,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.outcome, "failed");
  assert.equal(done.results[0].error.code, "budget_exceeded");
  assert.ok(done.notes.some((line) => line.startsWith("Budget ")));
});

test("maxSteps stops a job when its steps reach the limit", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, context) => {
          context.emit({
            type: "progress",
            category: "tool",
            text: "read a",
            step: { state: "done", tool: "read", target: "a" },
          });
          context.emit({
            type: "progress",
            category: "tool",
            text: "read b",
            step: { state: "done", tool: "read", target: "b" },
          });
          if (!context.signal.aborted)
            await new Promise((resolve) =>
              context.signal.addEventListener("abort", resolve, { once: true }),
            );
          return { ...success("stopped"), outcome: "cancelled" };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "steps",
    cwd: root,
    maxSteps: 2,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.outcome, "failed");
  assert.equal(done.results[0].error.code, "step_limit_exceeded");
});

test("maxSteps counts every step even beyond the visible timeline cap", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, context) => {
          for (let index = 0; index < 46; index++) {
            context.emit({
              type: "progress",
              category: "tool",
              text: `read ${index}`,
              step: { state: "done", tool: "read", target: `f${index}` },
            });
            if (context.signal.aborted) break;
          }
          if (!context.signal.aborted)
            await new Promise((resolve) =>
              context.signal.addEventListener("abort", resolve, { once: true }),
            );
          return { ...success("stopped"), outcome: "cancelled" };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "many steps", cwd: root, maxSteps: 45, notify: "none" });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.outcome, "failed");
  assert.equal(done.results[0].error.code, "step_limit_exceeded");
  assert.equal(done.runs.pi.steps.length, 40);
});

test("idleTimeoutMs stops a stalled run and progress resets the idle clock", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, context) => {
          if (_spec.prompt.includes("stall")) {
            if (!context.signal.aborted)
              await new Promise((resolve) =>
                context.signal.addEventListener("abort", resolve, { once: true }),
              );
            return { ...success("stopped"), outcome: "cancelled" };
          }
          await pause(120);
          context.emit({ type: "progress", category: "status", text: "tick 1" });
          await pause(120);
          context.emit({ type: "progress", category: "status", text: "tick 2" });
          await pause(120);
          return success("kept alive");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const stalled = runtime.submit({
    task: "stall",
    cwd: root,
    idleTimeoutMs: 100,
    notify: "none",
  });
  const stalledDone = await runtime.wait(stalled.id, 1000);
  assert.equal(stalledDone.outcome, "timed_out");
  assert.ok(stalledDone.notes.some((line) => line.includes("without progress")));
  const active = runtime.submit({
    task: "active",
    cwd: root,
    idleTimeoutMs: 180,
    notify: "none",
  });
  const activeDone = await runtime.wait(active.id, 2000);
  assert.equal(activeDone.outcome, "succeeded");
});

test("notify on-failure stays silent on success and notifies on failure", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const sent = [];
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    notify: (job) => {
      sent.push(job.id);
    },
    adapters: {
      pi: {
        run: async (spec) =>
          spec.prompt.includes("fail")
            ? { outcome: "failed", text: "", usage: { completeness: "unknown" }, cleanupConfirmed: true, error: { code: "x", message: "no" } }
            : success("ok"),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const ok = runtime.submit({ task: "ok", cwd: root, notify: "on-failure" });
  await runtime.wait(ok.id, 1000);
  await pause(120);
  assert.equal(sent.length, 0);
  assert.deepEqual(runtime.snapshot(ok.id).notification, {
    state: "disabled",
    reason: "request",
  });
  const failed = runtime.submit({ task: "fail", cwd: root, notify: "on-failure" });
  await runtime.wait(failed.id, 1000);
  await pause(120);
  assert.deepEqual(sent, [failed.id]);
});

test("tags are validated, stored, and env never reaches the job record", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let seenEnv;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (spec) => {
          seenEnv = spec.env;
          return success("ok");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  assert.throws(
    () => runtime.submit({ task: "x", cwd: root, tags: ["bad\ntag"] }),
    /tag/i,
  );
  assert.throws(
    () => runtime.submit({ task: "x", cwd: root, env: { PI_JOBS_ACTIVE: "0" } }),
    /env/i,
  );
  for (const env of [
    { PATH: "/tmp" },
    { NODE_OPTIONS: "--require ./evil.js" },
    { LD_PRELOAD: "/tmp/evil.so" },
    { DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib" },
    { PI_JOBS_PI_EXTENSIONS: "[]" },
  ])
    assert.throws(() => runtime.submit({ task: "x", cwd: root, env }), /env/i);
  const job = runtime.submit({
    task: "env",
    cwd: root,
    tags: ["review", "ui", "review"],
    env: { MY_SECRET_TOKEN: "super-secret-value", MODE: "fast" },
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.deepEqual(done.tags, ["review", "ui"]);
  assert.deepEqual(seenEnv, { MY_SECRET_TOKEN: "super-secret-value", MODE: "fast" });
  const meta = await readFile(done.reportPath, "utf8");
  assert.ok?.(true);
  assert.equal(meta.includes("super-secret-value"), false);
});

test("dependsOn waits for a successful dependency and includes its result", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const prompts = [];
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (spec) => {
          prompts.push(spec.prompt);
          if (spec.prompt.includes('"task":"first"')) {
            await pause(150);
            return success("first answer");
          }
          return success("second answer");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const first = runtime.submit({ task: "first", cwd: root, notify: "none" });
  const second = runtime.submit({
    task: "second",
    cwd: root,
    dependsOn: [first.id],
    notify: "none",
  });
  const done = await runtime.wait(second.id, 2000);
  assert.equal(done.outcome, "succeeded");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /first answer/);
  const failed = runtime.submit({
    task: "bad",
    cwd: root,
    notify: "none",
    backends: ["pi"],
  });
  await runtime.wait(failed.id, 1000);
});

test("a failed dependency stops the dependent job with a clear note", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let starts = 0;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (spec) => {
          starts++;
          if (spec.prompt.includes('"task":"bad"')) {
            return { outcome: "failed", text: "", usage: { completeness: "unknown" }, cleanupConfirmed: true, error: { code: "x", message: "no" } };
          }
          return success("ok");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const bad = runtime.submit({ task: "bad", cwd: root, notify: "none" });
  const dependent = runtime.submit({
    task: "after",
    cwd: root,
    dependsOn: [bad.id],
    notify: "none",
  });
  const done = await runtime.wait(dependent.id, 2000);
  assert.equal(done.outcome, "failed");
  assert.equal(starts, 1);
  assert.ok(done.notes.some((line) => line.includes(`Dependency ${bad.id} settled failed`)));
});

test("worktree runs a write job on a new branch and keeps changes; no-change runs clean up", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const repo = join(root, "repo");
  await mkdir(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  await writeFile(join(repo, "file.txt"), "before");
  git("add", ".");
  git("commit", "-qm", "base");
  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "test",
    adapters: {
      pi: {
        run: async (spec) => {
          if (spec.prompt.includes('"task":"edit"')) {
            await writeFile(join(spec.cwd, "file.txt"), "after");
            return success("edited");
          }
          return success("read only");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "edit",
    cwd: repo,
    write: true,
    worktree: true,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 5000);
  assert.equal(done.outcome, "succeeded");
  assert.ok(done.worktree);
  assert.notEqual(done.worktree.root, done.cwd);
  assert.ok(done.notes.some((line) => line.startsWith("Worktree kept at")));
  assert.equal(await readFile(join(done.worktree.path, "file.txt"), "utf8"), "after");
  assert.equal(await readFile(join(repo, "file.txt"), "utf8"), "before");
  const clean = runtime.submit({
    task: "noop",
    cwd: repo,
    write: true,
    worktree: true,
    notify: "none",
  });
  const cleanDone = await runtime.wait(clean.id, 5000);
  assert.equal(cleanDone.outcome, "succeeded");
  assert.equal(cleanDone.worktree, undefined);
  assert.ok(cleanDone.cwd.endsWith("/repo"));
  assert.ok(cleanDone.notes.some((line) => line.startsWith("Worktree removed")));
});

test("worktree is kept when its changes cannot be verified", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const repo = join(root, "repo");
  await mkdir(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  await writeFile(join(repo, "file.txt"), "before");
  // A file over the 64 MiB fingerprint limit makes the observation incomplete.
  const big = join(repo, "big.bin");
  await writeFile(big, "");
  await truncate(big, 65 * 1024 * 1024);
  git("add", ".");
  git("commit", "-qm", "base");
  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "test",
    adapters: { pi: { run: async () => success("no changes") } },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "noop",
    cwd: repo,
    write: true,
    worktree: true,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 10000);
  assert.equal(done.outcome, "succeeded");
  assert.ok(done.worktree, "worktree kept when observation is incomplete");
  assert.ok(
    done.notes.some((line) => line.includes("could not be verified")),
    done.notes.join("\n"),
  );
  assert.equal(await readFile(join(done.worktree.path, "file.txt"), "utf8"), "before");
});

test("fallbacks run only after primary failures and can complete the job", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const calls = [];
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      codex: {
        run: async () => {
          calls.push("codex");
          return { outcome: "failed", text: "", usage: { completeness: "unknown" }, cleanupConfirmed: true, error: { code: "x", message: "no" } };
        },
      },
      claude: {
        run: async () => {
          calls.push("claude");
          return success("fallback answer");
        },
      },
      pi: {
        run: async () => {
          calls.push("pi");
          return success("primary answer");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "fallback",
    cwd: root,
    backends: ["codex"],
    fallbacks: ["claude"],
    notify: "none",
  });
  const done = await runtime.wait(job.id, 2000);
  assert.equal(done.outcome, "succeeded");
  assert.deepEqual(calls, ["codex", "claude"]);
  assert.ok(done.notes.some((line) => line.includes("Fallback backend claude succeeded")));
  calls.length = 0;
  const primary = runtime.submit({
    task: "primary",
    cwd: root,
    backends: ["pi"],
    fallbacks: ["claude"],
    notify: "none",
  });
  const primaryDone = await runtime.wait(primary.id, 2000);
  assert.equal(primaryDone.outcome, "succeeded");
  assert.deepEqual(calls, ["pi"]);
});

test("a budget stop does not start fallback backends", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const calls = [];
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      codex: {
        run: async (_spec, context) => {
          calls.push("codex");
          context.emit({ type: "usage", totals: { costUsd: 1, completeness: "interim" } });
          if (!context.signal.aborted)
            await new Promise((resolve) =>
              context.signal.addEventListener("abort", resolve, { once: true }),
            );
          return { ...success("stopped"), outcome: "cancelled" };
        },
      },
      claude: {
        run: async () => {
          calls.push("claude");
          return success("fallback");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "budget",
    cwd: root,
    backends: ["codex"],
    fallbacks: ["claude"],
    budgetUsd: 0.5,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.outcome, "failed");
  assert.deepEqual(calls, ["codex"]);
});

test("format json validates resultSchema and records parsed output", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (spec) => {
          if (spec.prompt.includes("good")) return success('```json\n{"answer":42}\n```');
          return success('{"wrong":true}');
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const schema = {
    type: "object",
    required: ["answer"],
    properties: { answer: { type: "integer", minimum: 1 } },
    additionalProperties: false,
  };
  const good = runtime.submit({ task: "good", cwd: root, format: "json", resultSchema: schema, notify: "none" });
  const goodDone = await runtime.wait(good.id, 1000);
  assert.equal(goodDone.outcome, "succeeded");
  assert.deepEqual(goodDone.results[0].json, { answer: 42 });
  assert.match(goodDone.results[0].text, /answer/);
  const bad = runtime.submit({ task: "bad", cwd: root, format: "json", resultSchema: schema, notify: "none" });
  const badDone = await runtime.wait(bad.id, 1000);
  assert.equal(badDone.outcome, "failed");
  assert.equal(badDone.results[0].error.code, "invalid_json_result");
});

test("diff and prune expose workspace changes and remove settled history", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const { changesText } = await implementation("presentation");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => success("ok"),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "diff", cwd: root, notify: "none" });
  const done = await runtime.wait(job.id, 1000);
  assert.match(changesText(done), /changed/);
  assert.throws(() => runtime.prune(job.id), /still held/);
  runtime.acknowledge(job.id, done.results.map((result) => result.id));
  // A settled job whose pointer was already read is pruned from memory.
  await pause(100);
  const removed = runtime.prune(job.id);
  assert.deepEqual(removed, [job.id]);
  await assert.rejects(stat(done.reportPath));
});

test("registry defaults from jobs-backends.json apply when a request omits fields", async (t) => {
  const { BackendRegistry, createDefaultRegistry } = await implementation("registry");
  const { normalizeRequest } = await implementation("backends");
  const registry = createDefaultRegistry();
  registry.applyConfig({
    schemaVersion: 1,
    defaults: {
      backends: ["pi"],
      notify: "on-failure",
      timeoutMs: 1234,
      idleTimeoutMs: 500,
      budgetUsd: 2,
      maxSteps: 7,
      tags: ["default"],
    },
  });
  assert.deepEqual(registry.errors, []);
  const request = normalizeRequest({ task: "x", cwd: "/tmp" }, registry);
  assert.equal(request.notify, "on-failure");
  assert.equal(request.timeoutMs, 1234);
  assert.equal(request.idleTimeoutMs, 500);
  assert.equal(request.budgetUsd, 2);
  assert.equal(request.maxSteps, 7);
  assert.deepEqual(request.tags, ["default"]);
});
