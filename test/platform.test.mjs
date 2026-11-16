import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobRuntime } from "../src/runtime.ts";

// The runtime needs POSIX process groups to own and cancel a launch. Node
// reports the platform through a getter, so each case stubs it and restores
// the descriptor afterwards. node --test runs this file in its own process.

const stubPlatform = (t, value) => {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value, configurable: true });
  t.after(() => Object.defineProperty(process, "platform", original));
};

const adapter = {
  run: async () => ({
    outcome: "succeeded",
    text: "unexpected launch on Windows",
    usage: { completeness: "unknown" },
    cleanupConfirmed: true,
  }),
};

const newRuntime = async (t, root) => {
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: { pi: adapter },
  });
  t.after(() => runtime.shutdown());
  return runtime;
};

const request = (root) => ({
  kind: "worker",
  task: "platform guard",
  cwd: root,
  notify: "none",
});

test("submit refuses win32 before a job exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-jobs-win32-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  stubPlatform(t, "win32");
  const runtime = await newRuntime(t, root);
  assert.throws(
    () => runtime.submit(request(root)),
    /POSIX process groups/,
    "Windows must be refused, not degraded",
  );
  assert.equal(runtime.ownedSnapshots().length, 0, "no job record is created");
});

test("the same request is accepted on a POSIX platform", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-jobs-posix-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await newRuntime(t, root);
  const job = runtime.submit(request(root));
  assert.ok(job.id, "a job is submitted");
  await runtime.shutdown();
});
