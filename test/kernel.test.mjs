import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

async function implementation(name) {
  const module = await import(`../src/${name}.ts`).catch((error) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") return {};
    throw error;
  });
  assert.ok(Object.keys(module).length, `${name} implementation is required`);
  return module;
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-runtime-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

test("a stop cannot overwrite a prior finish and reports cannot settle before finalization", async () => {
  const { transition } = await implementation("machine");
  let state = { phase: "preparing" };
  assert.throws(() =>
    transition(state, { type: "settle", reportId: "r", now: 0 }),
  );
  state = transition(state, { type: "start", now: 1 });
  state = transition(state, { type: "finish", outcome: "succeeded" });
  assert.deepEqual(
    transition(state, { type: "stop", reason: "user", now: 2 }),
    state,
  );
  state = transition(state, {
    type: "settle",
    reportId: "r",
    now: 3,
  });
  assert.equal(state.outcome, "succeeded");
  assert.deepEqual(
    transition(state, { type: "stop", reason: "deadline", now: 4 }),
    state,
  );
});

test("stop wins when it precedes the native result", async () => {
  const { transition } = await implementation("machine");
  let state = transition({ phase: "preparing" }, { type: "start", now: 1 });
  state = transition(state, { type: "stop", reason: "deadline", now: 2 });
  state = transition(state, { type: "finish", outcome: "succeeded" });
  assert.equal(state.decision, "timed_out");
});

test("finalization reconciles cleanup outcomes before settlement", async () => {
  const { transition } = await implementation("machine");
  let state = transition({ phase: "preparing" }, { type: "start", now: 1 });
  state = transition(state, { type: "finish", outcome: "succeeded" });
  state = transition(state, { type: "finalize", outcome: "failed" });
  assert.equal(state.decision, "failed");
  state = transition(state, { type: "settle", reportId: "r", now: 2 });
  assert.equal(state.outcome, "failed");
  assert.throws(() =>
    transition({ phase: "preparing" }, { type: "finalize", outcome: "failed" }),
  );
});

test("supervisor catches missing executables and settles once", async () => {
  const { supervise } = await implementation("process");
  const process = supervise(
    { command: "/does/not/exist", args: [], cwd: tmpdir() },
    {},
  );
  const result = await process.closed;
  assert.equal(result.error.code, "spawn_failed");
  assert.equal(result.cleanupConfirmed, true);
});

test("supervisor decodes split UTF-8 and only splits records at LF", async () => {
  const { supervise } = await implementation("process");
  const lines = [];
  const script = `const b=Buffer.from(JSON.stringify({text:'λ\u2028終'})+'\\n'); process.stdout.write(b.subarray(0,10));setTimeout(()=>process.stdout.write(b.subarray(10)),10);`;
  const process = supervise(
    {
      command: globalThis.process.execPath,
      args: ["-e", script],
      cwd: tmpdir(),
    },
    { line: (line) => lines.push(JSON.parse(line)) },
  );
  assert.equal((await process.closed).code, 0);
  assert.deepEqual(lines, [{ text: "λ\u2028終" }]);
});

test("supervisor kills resistant descendants that retain pipes", async (t) => {
  const { supervise } = await implementation("process");
  const root = await fixture(t),
    pidFile = join(root, "pid");
  const childScript = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000)`;
  const parentScript = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:'inherit'});setTimeout(()=>process.exit(0),150)`;
  const process = supervise(
    {
      command: globalThis.process.execPath,
      args: ["-e", parentScript],
      cwd: root,
      graceMs: 50,
      killMs: 300,
    },
    {},
  );
  const result = await process.closed;
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.equal(result.cleanupConfirmed, true);
  assert.throws(() => globalThis.process.kill(pid, 0));
});

test("workspace leases exclude simultaneous writers through symlink aliases", async (t) => {
  const { acquireLease } = await implementation("workspace");
  const root = await fixture(t),
    workspace = join(root, "workspace"),
    alias = join(root, "alias");
  await mkdir(workspace);
  await symlink(workspace, alias);
  const results = await Promise.allSettled([
    acquireLease(join(root, "locks"), [workspace], "a"),
    acquireLease(join(root, "locks"), [alias], "b"),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(
    results.find((x) => x.status === "rejected").reason.message,
    /workspace_busy/,
  );
  await results.find((x) => x.status === "fulfilled").value.release();
  await (await acquireLease(join(root, "locks"), [workspace], "c")).release();
});

test("workspace observations handle deleted files and filenames containing newlines", async (t) => {
  const { observe, compareObservations } = await implementation("workspace");
  const root = await fixture(t);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  await writeFile(join(root, "deleted"), "before");
  await writeFile(join(root, "odd\nname"), "before");
  git("add", ".");
  git("commit", "-qm", "base");
  await writeFile(join(root, "odd\nname"), "dirty");
  const before = await observe(root);
  await rm(join(root, "deleted"));
  await writeFile(join(root, "odd\nname"), "changed again");
  const result = compareObservations(before, await observe(root));
  assert.ok(result.changed.includes("odd\nname"));
  assert.ok(result.removed.includes("deleted"));
  assert.equal(result.complete, true);
});

test("job returns preparing immediately, excludes writers, and waits through finalization", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t),
    gate = deferred(),
    finalGate = deferred();
  let launched = 0;
  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => {
          launched++;
          await gate.promise;
          return {
            outcome: "succeeded",
            text: "done",
            usage: { costUsd: 0.25, completeness: "final" },
            cleanupConfirmed: true,
          };
        },
      },
    },
    afterObserve: () => finalGate.promise,
  });
  t.after(() => runtime.shutdown());
  const a = runtime.submit({
    task: "test",
    cwd: root,
    write: true,
    notify: "none",
  });
  const b = runtime.submit({
    task: "test",
    cwd: root,
    write: true,
    notify: "none",
  });
  assert.equal(a.phase, "preparing");
  for (let i = 0; i < 80 && launched === 0; i++) await pause(25);
  assert.equal(launched, 1);
  gate.resolve();
  let active;
  for (let i = 0; i < 80 && active === undefined; i++) {
    active = [a, b].find(
      (x) => runtime.snapshot(x.id).phase === "finalizing",
    );
    if (active === undefined) await pause(25);
  }
  assert.ok(active);
  assert.equal((await runtime.wait(active.id, 20)).phase, "finalizing");
  finalGate.resolve();
  const reports = await Promise.all([
    runtime.wait(a.id, 2000),
    runtime.wait(b.id, 2000),
  ]);
  assert.deepEqual(reports.map((x) => x.outcome).sort(), [
    "failed",
    "succeeded",
  ]);
  assert.equal(
    reports.find((x) => x.outcome === "succeeded").results[0].usage.costUsd,
    0.25,
  );
});

test("aborting one waiter preserves other waiters and execution", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t),
    gate = deferred();
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => {
          await gate.promise;
          return {
            outcome: "succeeded",
            text: "done",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  const abort = new AbortController();
  const one = runtime.wait(job.id, 1000, abort.signal),
    two = runtime.wait(job.id, 1000);
  abort.abort();
  assert.notEqual((await one).phase, "settled");
  gate.resolve();
  assert.equal((await two).outcome, "succeeded");
});

test("cancellation during preparation prevents backend launch", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let launches = 0;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => {
          launches++;
          throw Error("must not launch");
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  runtime.stop(job.id);
  assert.equal((await runtime.wait(job.id, 1000)).outcome, "cancelled");
  assert.equal(launches, 0);
});

test("notification receipts are independent of queuing and failed sends", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let sent = 0;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    notify: () => {
      sent++;
    },
    adapters: {
      pi: {
        run: async () => ({
          outcome: "succeeded",
          text: "done",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "test", cwd: root });
  const done = await runtime.wait(job.id, 1000);
  runtime.acknowledge(
    job.id,
    done.results.map((r) => r.id),
  );
  await pause(100);
  assert.equal(sent, 0);
  assert.deepEqual(runtime.snapshot(job.id).notification, {
    state: "suppressed",
    reason: "read",
  });
});

test("native finish wins a later stop while its process is still closing", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t),
    terminal = deferred(),
    closed = deferred();
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, context) => {
          context.emit({ type: "finished", outcome: "succeeded" });
          terminal.resolve();
          await closed.promise;
          return {
            outcome: "succeeded",
            text: "done",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  await terminal.promise;
  runtime.stop(job.id);
  closed.resolve();
  assert.equal((await runtime.wait(job.id, 1000)).outcome, "succeeded");
});

test("provider deadlines are independent and completed results are immutable", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      codex: {
        run: async () => ({
          outcome: "succeeded",
          text: "early answer",
          usage: { completeness: "final" },
          cleanupConfirmed: true,
        }),
      },
      claude: {
        run: async (_spec, context) => {
          await new Promise((resolve) =>
            context.signal.addEventListener("abort", resolve, { once: true }),
          );
          return {
            outcome: "cancelled",
            text: "",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    backends: ["codex", "claude"],
    mode: "research",
    task: "test",
    cwd: root,
    timeoutMs: 150,
    notify: "none",
  });
  await pause(40);
  const partial = runtime.snapshot(job.id);
  assert.equal(partial.results[0].text, "early answer");
  assert.notEqual(partial.phase, "settled");
  const result = await runtime.wait(job.id, 1000);
  assert.equal(result.outcome, "partial");
  assert.equal(
    result.results.find((x) => x.provider === "claude").outcome,
    "timed_out",
  );
  result.results[0].text = "tampered";
  runtime.stop(job.id);
  assert.equal(runtime.snapshot(job.id).results[0].text, "early answer");
});

test("read receipts after a queued pointer never turn queuing into read state", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let sends = 0;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    notify: () => {
      sends++;
    },
    adapters: {
      pi: {
        run: async () => ({
          outcome: "succeeded",
          text: "done",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "test", cwd: root });
  const done = await runtime.wait(job.id, 1000);
  await pause(80);
  runtime.acknowledge(
    job.id,
    done.results.map((x) => x.id),
  );
  runtime.acknowledge(
    job.id,
    done.results.map((x) => x.id),
  );
  assert.deepEqual(runtime.snapshot(job.id).notification, { state: "queued" });
  assert.equal(sends, 1);
});

test("host delivery rejection is visible and is not retried", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let sends = 0;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    notify: () => {
      sends++;
      throw Error("host rejected");
    },
    adapters: {
      pi: {
        run: async () => ({
          outcome: "succeeded",
          text: "done",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "test", cwd: root });
  await runtime.wait(job.id, 1000);
  await pause(120);
  assert.deepEqual(runtime.snapshot(job.id).notification, {
    state: "failed",
    error: "Completion pointer could not be queued: host rejected",
  });
  assert.equal(sends, 1);
});

test("workspace baseline precedes the first edit and unconfirmed cleanup quarantines its lease", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const { acquireLease } = await implementation("workspace");
  const root = await fixture(t);
  const workspace = join(root, "repo");
  await mkdir(workspace);
  const git = (...args) =>
    execFileSync("git", args, { cwd: workspace, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  await writeFile(join(workspace, "file"), "before");
  git("add", ".");
  git("commit", "-qm", "base");
  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => {
          await writeFile(join(workspace, "file"), "after");
          return {
            outcome: "succeeded",
            text: "done",
            usage: { completeness: "unknown" },
            cleanupConfirmed: false,
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: workspace,
    write: true,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 2000);
  assert.ok(done.roots[0].changed.includes("file"));
  assert.equal(done.outcome, "failed");
  assert.equal(done.results[0].error.code, "cleanup_unconfirmed");
  await assert.rejects(
    acquireLease(join(root, "state", "job-locks"), [workspace], "next"),
    /workspace_busy/,
  );
});

test("a malformed lease record fails closed with a clear workspace error", async (t) => {
  const { acquireLease } = await implementation("workspace");
  const root = await fixture(t);
  const dir = join(root, "locks");
  await mkdir(dir);
  await writeFile(join(dir, "broken.json"), JSON.stringify({ id: "broken" }));
  await assert.rejects(
    () => acquireLease(dir, [root], "next"),
    /workspace_busy: unreadable lease requires inspection/,
  );
});

test("a quarantined lease drops its launch flag and a release is final", async (t) => {
  const { acquireLease } = await implementation("workspace");
  const root = await fixture(t);
  const workspace = join(root, "repo");
  const dir = join(root, "locks");
  await mkdir(workspace);
  const lease = await acquireLease(dir, [workspace], "flagged");
  await lease.beginLaunch();
  assert.equal(
    JSON.parse(await readFile(join(dir, "flagged.json"), "utf8")).launching,
    true,
    "launch intent is recorded before spawn",
  );
  lease.quarantine();
  const record = JSON.parse(await readFile(join(dir, "flagged.json"), "utf8"));
  assert.equal(record.quarantined, true);
  assert.equal(
    record.launching,
    undefined,
    "a settled quarantine does not also claim a launch is in flight",
  );
  await lease.release();
  lease.quarantine();
  await assert.rejects(
    () => readFile(join(dir, "flagged.json"), "utf8"),
    /ENOENT/,
    "a released lease is not written back into existence",
  );
});

test("a failed report write still resolves waiters and foreign control is rejected", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "owner",
    adapters: {
      pi: {
        run: async () => ({
          outcome: "succeeded",
          text: "done",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  runtime.store.report = () => {
    throw Error("disk full");
  };
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.phase, "settled");
  assert.deepEqual(done.persistence, { failed: "report" });
  const foreign = new JobRuntime({ root, sessionId: "foreign", adapters: {} });
  assert.equal(foreign.snapshot(job.id).phase, "settled");
  assert.throws(() => foreign.stop(job.id), /not_owned/);
  await foreign.shutdown();
});

test("a throwing progress subscriber cannot strand an admitted job", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => ({
          outcome: "succeeded",
          text: "done",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  const remove = runtime.subscribe(job.id, () => {
    throw Error("view failed");
  });
  const result = await runtime.wait(job.id, 1000);
  remove();
  assert.equal(result.phase, "settled");
});

test("independent processes cannot acquire overlapping multi-root leases", async (t) => {
  const { supervise } = await implementation("process");
  const root = await fixture(t);
  const a = join(root, "a"),
    b = join(root, "b");
  await mkdir(a);
  await mkdir(b);
  const module = new URL("../src/workspace.ts", import.meta.url).href;
  const records = [];
  const start = (id, roots) => {
    const script = `import {acquireLease} from ${JSON.stringify(module)};try{const lease=await acquireLease(${JSON.stringify(join(root, "locks"))},${JSON.stringify(roots)},${JSON.stringify(id)});console.log('acquired');setTimeout(async()=>{await lease.release();},500);}catch(error){console.log(error.message.startsWith('workspace_busy')?'busy':'error');}`;
    return supervise(
      {
        command: process.execPath,
        args: ["--input-type=module", "-e", script],
        cwd: root,
      },
      { line: (line) => records.push(line) },
    );
  };
  const one = start("one", [a, b]),
    two = start("two", [b, a]);
  await Promise.all([one.closed, two.closed]);
  assert.deepEqual(records.sort(), ["acquired", "busy"]);
  const { acquireLease } = await implementation("workspace");
  await (await acquireLease(join(root, "locks"), [a, b], "three")).release();
});

test("malformed and oversized CLI records fail and terminate their processes", async () => {
  const { supervise } = await implementation("process");
  for (const script of [
    "console.log('{broken');setInterval(()=>{},1000)",
    "console.log('x'.repeat(2048));setInterval(()=>{},1000)",
  ]) {
    const proc = supervise(
      {
        command: process.execPath,
        args: ["-e", script],
        cwd: tmpdir(),
        graceMs: 20,
        maxRecordBytes: 1024,
      },
      { line: (line) => JSON.parse(line) },
    );
    const result = await proc.closed;
    assert.equal(result.cleanupConfirmed, true);
    assert.ok(["protocol_error", "output_limit"].includes(result.error.code));
  }
});

test("foreign readers use a committed report when terminal metadata could not be saved", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t),
    gate = deferred();
  const owner = new JobRuntime({
    root,
    sessionId: "owner",
    adapters: {
      pi: {
        run: async () => {
          await gate.promise;
          return {
            outcome: "succeeded",
            text: "done",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => owner.shutdown());
  const job = owner.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  owner.store.save = () => {
    throw Error("metadata unavailable");
  };
  gate.resolve();
  await owner.wait(job.id, 1000);
  const reader = new JobRuntime({ root, sessionId: "reader", adapters: {} });
  assert.equal(reader.snapshot(job.id).outcome, "succeeded");
  assert.equal(reader.snapshot(job.id).results[0].text, "done");
  await reader.shutdown();
});

test("a settled read job leaves the live map but remains available from the store", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => ({
          outcome: "succeeded",
          text: "done",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(runtime.ownedSnapshots().length, 1, "settled unread job stays live");
  runtime.acknowledge(job.id, done.results.map((result) => result.id));
  assert.equal(runtime.ownedSnapshots().length, 0, "read job is pruned");
  assert.equal(runtime.snapshot(job.id).outcome, "succeeded");
  assert.ok(runtime.list().some((entry) => entry.id === job.id));
  assert.equal(runtime.stop(job.id).phase, "settled", "stopping a read job is a no-op");
});

test("dismiss clears a stopped job from the board and marks it read", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async () => ({
          outcome: "cancelled",
          text: "stopped",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
        }),
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "test", cwd: root, notify: "none" });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.status, "cancelled");
  assert.equal(runtime.ownedSnapshots().length, 1, "stopped job stays on the board");
  assert.equal(runtime.dismiss(job.id), job.id);
  assert.equal(runtime.ownedSnapshots().length, 0, "cleared job leaves the board");
  const saved = runtime.snapshot(job.id);
  assert.deepEqual(
    [...saved.readResultIds].sort(),
    done.results.map((result) => result.id).sort(),
  );
  const foreign = new JobRuntime({ root, sessionId: "foreign", adapters: {} });
  t.after(() => foreign.shutdown());
  assert.throws(() => foreign.dismiss(job.id), /not_owned/);
  assert.equal(runtime.prune(job.id).length, 1, "cleared job can be pruned");
});

test("dismiss refuses a job that has not settled", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const gate = deferred();
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, ctx) => {
          await gate.promise;
          return {
            outcome: ctx.signal.aborted ? "cancelled" : "succeeded",
            text: "done",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({ task: "test", cwd: root, notify: "none" });
  assert.throws(() => runtime.dismiss(job.id), /settled/);
  runtime.stop(job.id);
  gate.resolve();
  await runtime.wait(job.id, 1000);
});

test("late adapter events cannot revise a settled snapshot", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  let context;
  const owner = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, ctx) => {
          context = ctx;
          return {
            outcome: "succeeded",
            text: "done",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => owner.shutdown());
  const job = owner.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  const before = await owner.wait(job.id, 1000);
  context.emit({ type: "finished", outcome: "failed" });
  assert.deepEqual(owner.snapshot(job.id), before);
});

test("progress events become run steps, live text and usage samples", async (t) => {
  const { JobRuntime } = await implementation("runtime");
  const root = await fixture(t);
  const gate = deferred();
  const seen = deferred();
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      pi: {
        run: async (_spec, context) => {
          context.emit({
            type: "progress",
            category: "tool",
            text: "read_file /x/web.tsx",
            step: {
              state: "active",
              tool: "read_file",
              target: "/x/web.tsx",
            },
          });
          context.emit({
            type: "progress",
            category: "tool",
            text: "read_file /x/web.tsx · 12 lines",
            step: {
              state: "done",
              tool: "read_file",
              target: "/x/web.tsx",
              detail: "12 lines",
              durationMs: 250,
            },
          });
          context.emit({
            type: "progress",
            category: "text",
            text: "Generating response",
            delta: "Hello ",
          });
          context.emit({
            type: "progress",
            category: "text",
            text: "Generating response",
            delta: "world",
          });
          context.emit({
            type: "usage",
            totals: {
              inputTokens: 100,
              outputTokens: 10,
              completeness: "interim",
            },
          });
          context.emit({
            type: "usage",
            totals: {
              inputTokens: 120,
              outputTokens: 25,
              completeness: "interim",
            },
          });
          context.emit({
            type: "progress",
            category: "status",
            text: "Plan updated",
          });
          context.emit({
            type: "progress",
            category: "tool",
            text: "bash",
            step: { state: "active", tool: "bash" },
          });
          await gate.promise;
          return {
            outcome: "succeeded",
            text: "Hello world",
            usage: { completeness: "final" },
            cleanupConfirmed: true,
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "test",
    cwd: root,
    notify: "none",
  });
  runtime.subscribe(job.id, () => {
    const run = runtime.snapshot(job.id).runs.pi;
    if (run?.usage?.outputTokens === 25) seen.resolve();
  });
  await Promise.race([
    seen.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("no live progress")), 1500),
    ),
  ]);
  const live = runtime.snapshot(job.id).runs.pi;
  assert.equal(live.text, "Hello world");
  assert.equal(live.usage.outputTokens, 25);
  assert.deepEqual(
    live.usageSamples.map((sample) => sample.out),
    [10, 25],
  );
  assert.deepEqual(live.steps, [
    {
      at: live.steps[0].at,
      category: "tool",
      text: "read_file /x/web.tsx · 12 lines",
      state: "done",
      tool: "read_file",
      target: "/x/web.tsx",
      detail: "12 lines",
      durationMs: 250,
    },
    {
      at: live.steps[1].at,
      category: "status",
      text: "Plan updated",
    },
    {
      at: live.steps[2].at,
      category: "tool",
      text: "bash",
      state: "active",
      tool: "bash",
    },
  ]);
  gate.resolve();
  const settled = await runtime.wait(job.id, 1500);
  assert.equal(settled.runs.pi.steps.at(-1).state, "done");
  assert.equal(settled.runs.pi.text, "Hello world");
});
