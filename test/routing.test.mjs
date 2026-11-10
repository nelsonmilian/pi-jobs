import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobRuntime } from "../src/runtime.ts";
import { prepareCLI } from "../src/adapters.ts";
const success = {
  outcome: "succeeded",
  text: "done",
  usage: { completeness: "unknown" },
  cleanupConfirmed: true,
};
async function fixture(t, adapters) {
  const root = await mkdtemp(join(tmpdir(), "jobs-routing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = new JobRuntime({ root, sessionId: "test", adapters });
  t.after(() => runtime.shutdown());
  return { root, runtime };
}

test("jobs default to Pi and preserve a provider-qualified Pi model", async (t) => {
  let received;
  const { root, runtime } = await fixture(t, {
    pi: {
      run: async (spec) => {
        received = spec;
        return success;
      },
    },
  });
  const job = runtime.submit({
    task: "Inspect the source",
    cwd: root,
    model: "anthropic/example-model",
    notify: "none",
  });
  const result = await runtime.wait(job.id, 1000);
  assert.equal(result.outcome, "succeeded");
  assert.equal(received.backend, "pi");
  assert.equal(received.model, "anthropic/example-model");
  assert.deepEqual(result.backends, ["pi"]);
});

test("one job can use Pi and a native CLI while keeping their execution policies", async (t) => {
  const specs = {};
  const adapters = Object.fromEntries(
    ["pi", "grok"].map((backend) => [
      backend,
      {
        run: async (spec) => {
          specs[backend] = spec;
          return success;
        },
      },
    ]),
  );
  const { root, runtime } = await fixture(t, adapters);
  const job = runtime.submit({
    task: "Review this design",
    cwd: root,
    backends: ["pi", "grok"],
    refs: ["design.md"],
    model: { pi: "xai/example-model", grok: "native-model" },
    notify: "none",
  });
  const result = await runtime.wait(job.id, 1000);
  assert.equal(result.outcome, "succeeded");
  assert.deepEqual(result.backends, ["pi", "grok"]);
  assert.equal(result.results.length, 2);
  assert.match(specs.pi.prompt, /design.md/);
  assert.match(specs.grok.prompt, /design.md/);
  assert.equal(specs.grok.mode, "workspace");
  assert.equal(specs.grok.write, false);
  assert.equal(specs.pi.model, "xai/example-model");
  assert.equal(specs.grok.model, "native-model");
});

test("research jobs reject workspace permissions and references before launch", async (t) => {
  let starts = 0;
  const { root, runtime } = await fixture(t, {
    grok: {
      run: async () => {
        starts++;
        return success;
      },
    },
  });
  assert.throws(
    () =>
      runtime.submit({
        task: "test",
        cwd: root,
        backends: ["grok"],
        mode: "research",
        write: true,
      }),
    /research/,
  );
  assert.throws(
    () =>
      runtime.submit({
        task: "test",
        cwd: root,
        backends: ["grok"],
        mode: "research",
        refs: ["secret.txt"],
      }),
    /research/,
  );
  assert.throws(
    () =>
      runtime.submit({
        task: "test",
        cwd: root,
        backends: ["grok"],
        model: { anthropic: "wrong-key" },
      }),
    /backend/,
  );
  assert.equal(starts, 0);
  assert.equal(runtime.ownedSnapshots().length, 0);
});

test("write jobs require one backend so the lease covers exactly one writer", async (t) => {
  const { root, runtime } = await fixture(t, { pi: {}, codex: {} });
  assert.throws(
    () =>
      runtime.submit({
        task: "test",
        cwd: root,
        backends: ["pi", "codex"],
        write: true,
      }),
    /one backend/,
  );
});

test("native workspace writers receive workspace policy and a lease before launch", async (t) => {
  let received;
  const { root, runtime } = await fixture(t, {
    codex: {
      run: async (spec, ctx) => {
        received = spec;
        assert.equal(typeof ctx.onProcess, "function");
        assert.equal(typeof ctx.beforeSpawn, "function");
        return success;
      },
    },
  });
  const job = runtime.submit({
    task: "Edit this project",
    cwd: root,
    backends: ["codex"],
    write: true,
    notify: "none",
  });
  const result = await runtime.wait(job.id, 1000);
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.mode, "workspace");
  assert.equal(received.mode, "workspace");
  assert.equal(received.write, true);
  assert.equal(received.writeRoots.length, 1);
  assert.match(received.prompt, /may edit files/);
});

test("Pi jobs keep discovery disabled and only load explicitly configured model extensions", async (t) => {
  const spec = {
    backend: "pi",
    runId: "test",
    cwd: tmpdir(),
    prompt: "test",
    write: false,
    timeoutMs: 1000,
  };
  const plain = await prepareCLI(spec, {});
  assert.ok(plain.plan.args.includes("-ne"));
  assert.ok(plain.plan.args.includes("--no-mcp"));
  assert.ok(!plain.plan.args.includes("--extension"));
  const { writeFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "pi-job-extension-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "custom.ts");
  await writeFile(path, "export default function() {}\n");
  const custom = await prepareCLI(spec, {
    PI_JOBS_PI_EXTENSIONS: JSON.stringify([path]),
  });
  assert.ok(custom.plan.args.includes(path));
  await assert.rejects(
    prepareCLI(spec, { PI_JOBS_PI_EXTENSIONS: '["relative.ts"]' }),
    /absolute/,
  );
  await assert.rejects(
    prepareCLI(spec, { PI_JOBS_PI_EXTENSIONS: "{}" }),
    /array/,
  );
});

test("native writer cleanup failure retains its lease and blocks another writer", async (t) => {
  const { root, runtime } = await fixture(t, {
    codex: { run: async () => ({ ...success, cleanupConfirmed: false }) },
  });
  const first = runtime.submit({
    task: "test",
    cwd: root,
    backends: ["codex"],
    write: true,
    notify: "none",
  });
  assert.equal(
    (await runtime.wait(first.id, 1000)).results[0].error.code,
    "cleanup_unconfirmed",
  );
  const second = runtime.submit({
    task: "test",
    cwd: root,
    backends: ["codex"],
    write: true,
    notify: "none",
  });
  assert.equal(
    (await runtime.wait(second.id, 1000)).results[0].error.code,
    "workspace_busy",
  );
});

test("dead owners with unregistered launches or quarantined children cannot be reclaimed automatically", async (t) => {
  const { writeFile, mkdir } = await import("node:fs/promises");
  const { acquireLease } = await import("../src/workspace.ts");
  const root = await mkdtemp(join(tmpdir(), "jobs-lease-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const locks = join(root, "locks");
  await mkdir(locks);
  const { realpath } = await import("node:fs/promises");
  const workspace = await realpath(root);
  for (const flag of ["launching", "quarantined"]) {
    await writeFile(
      join(locks, "old.json"),
      JSON.stringify({
        id: "old",
        roots: [workspace],
        ownerPid: 99999999,
        children: [],
        [flag]: true,
      }),
    );
    await assert.rejects(
      acquireLease(locks, [workspace], "new"),
      /workspace_busy/,
    );
  }
});

test("Grok rejects unsupported additional native write roots before admission", async (t) => {
  const { root, runtime } = await fixture(t, {
    grok: {
      run: async () => {
        throw Error("must not start");
      },
    },
  });
  assert.throws(
    () =>
      runtime.submit({
        cwd: root,
        task: "edit",
        backends: ["grok"],
        write: true,
        writeRoots: ["../other"],
      }),
    /additional writeRoots are unsupported/,
  );
  assert.equal(runtime.ownedSnapshots().length, 0);
});
