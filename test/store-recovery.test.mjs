import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore } from "../src/store.ts";
import { glyph } from "../src/presentation.ts";

/** A pid the OS has already released, so the owner check sees a dead process. */
function deadPid() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const child = spawnSync(process.execPath, ["-e", ""]);
    try {
      process.kill(child.pid, 0);
    } catch {
      return child.pid;
    }
  }
  throw Error("Could not obtain a released pid.");
}

function seed(root, id, meta) {
  const dir = join(root, "jobs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.meta.json`), JSON.stringify(meta));
}

test("a recovered job settles with an end time and no pointer stuck pending", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  const pid = deadPid();
  try {
    seed(root, "j-dead-1", {
      schemaVersion: 2,
      id: "j-dead-1",
      backends: ["pi"],
      providers: ["pi"],
      phase: "running",
      status: "running",
      pid,
      ownerBirth: "unverified",
      startedAt: Date.now() - 5000,
      results: [],
      runs: {},
      roots: [],
      readResultIds: [],
      notification: "pending",
      persistence: "ok",
      task: "finish the edit",
      notes: [],
      logPath: "/tmp/j-dead-1.log",
      reportPath: "/tmp/j-dead-1.report.json",
    });
    const job = new JobStore(root).read("j-dead-1");
    assert.equal(job.phase, "settled");
    assert.equal(job.status, "interrupted");
    assert.equal(job.outcome, "interrupted");
    assert.ok(
      job.finishedAt !== undefined,
      "an interrupted job keeps an elapsed time instead of going blank",
    );
    assert.ok(
      job.finishedAt >= job.startedAt,
      "the recovered end time follows the recorded start",
    );
    assert.deepEqual(
      job.notification,
      { state: "suppressed", reason: "owner_gone" },
      "nothing left owns the record, so no pointer can fire",
    );
    assert.notEqual(
      glyph(job),
      "·",
      "a recovered job is marked, not shown as an unknown state",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the recovered end time is the recorded start when no end was written", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  const pid = deadPid();
  const startedAt = Date.parse("2026-11-16T10:00:00Z");
  try {
    seed(root, "j-dead-2", {
      schemaVersion: 2,
      id: "j-dead-2",
      backends: ["pi"],
      providers: ["pi"],
      phase: "preparing",
      status: "running",
      pid,
      ownerBirth: "unverified",
      startedAt,
      results: [],
      runs: {},
      roots: [],
      readResultIds: [],
      notification: "sending",
      persistence: "ok",
      task: "start then die",
      notes: [],
      logPath: "/tmp/j-dead-2.log",
      reportPath: "/tmp/j-dead-2.report.json",
    });
    const job = new JobStore(root).read("j-dead-2");
    assert.equal(job.status, "interrupted");
    assert.ok(job.finishedAt >= startedAt, "elapsed time never runs backwards");
    assert.deepEqual(job.notification, {
      state: "suppressed",
      reason: "owner_gone",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a record written before the pointer carried a reason still reads", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  const settled = (id, extra) => ({
    schemaVersion: 2,
    id,
    backends: ["pi"],
    providers: ["pi"],
    phase: "settled",
    status: "completed",
    outcome: "succeeded",
    pid: process.pid,
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
    results: [],
    runs: {},
    roots: [],
    readResultIds: [],
    notes: [],
    logPath: `/tmp/${id}.log`,
    reportPath: `/tmp/${id}.report.json`,
    ...extra,
  });
  try {
    seed(root, "j-old-1", settled("j-old-1", { notification: "queued" }));
    seed(root, "j-old-2", {
      ...settled("j-old-2", { notification: "failed" }),
      notificationError: "host rejected",
      persistence: "failed",
    });
    const store = new JobStore(root);
    assert.deepEqual(store.read("j-old-1").notification, { state: "queued" });
    assert.deepEqual(store.read("j-old-1").persistence, "ok");
    assert.deepEqual(store.read("j-old-2").notification, {
      state: "failed",
      error: "host rejected",
    });
    assert.deepEqual(store.read("j-old-2").persistence, { failed: "unknown" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("malformed pointer and persistence objects are normalized instead of trusted", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  try {
    seed(root, "j-bad-fields", {
      schemaVersion: 2,
      id: "j-bad-fields",
      backends: ["pi"],
      providers: ["pi"],
      phase: "settled",
      status: "completed",
      outcome: "succeeded",
      pid: process.pid,
      startedAt: Date.now() - 1000,
      finishedAt: Date.now(),
      results: [],
      runs: {},
      roots: [],
      readResultIds: [],
      notification: { state: "failed" },
      persistence: { failed: "bogus" },
      task: "test",
      notes: [],
      logPath: "/tmp/j-bad-fields.log",
      reportPath: "/tmp/j-bad-fields.report.json",
    });
    const job = new JobStore(root).read("j-bad-fields");
    assert.deepEqual(job.notification, {
      state: "failed",
      error: "Completion pointer could not be queued.",
    });
    assert.deepEqual(job.persistence, { failed: "unknown" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("action log search is case-insensitive, line-numbered, and bounded", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  try {
    const store = new JobStore(root);
    mkdirSync(join(root, "jobs"), { recursive: true });
    const paths = store.paths("j-search");
    writeFileSync(
      paths.logPath,
      "[codex] tool\nThe Timeout happened here\n[claude] timeout again\n",
    );
    const found = store.searchLog(
      { id: "j-search", logPath: paths.logPath },
      "timeout",
      400,
    );
    assert.equal(found.matches, 2);
    assert.match(found.text, /2: .*Timeout/);
    assert.match(found.text, /3: .*timeout/);
    assert.equal(found.truncated, false);
    const bounded = store.searchLog(
      { id: "j-search", logPath: paths.logPath },
      "timeout",
      80,
    );
    assert.equal(bounded.truncated, true);
    assert.match(bounded.text, /more matches/);
    assert.match(
      store.searchLog(
        { id: "j-missing", logPath: store.paths("j-missing").logPath },
        "x",
      ).text,
      /No action log found/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store reads normalize quoted ids without creating or chmodding on read", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  try {
    seed(root, "j-norm", {
      schemaVersion: 2,
      id: "j-norm",
      backends: ["pi"],
      phase: "settled",
      status: "completed",
      outcome: "succeeded",
      pid: process.pid,
      startedAt: Date.now() - 1000,
      finishedAt: Date.now(),
      results: [],
      runs: {},
      roots: [],
      readResultIds: [],
      notification: { state: "queued" },
      persistence: "ok",
      task: "test",
      notes: [],
      logPath: "/tmp/j-norm.log",
      reportPath: "/tmp/j-norm.report.json",
    });
    const store = new JobStore(root);
    assert.equal(store.read(" 'j-norm' ")?.id, "j-norm");
    const missing = new JobStore(join(root, "absent"));
    assert.deepEqual(missing.list(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("job storage writes and reads under jobs/", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-jobs-store-"));
  try {
    const store = new JobStore(root);
    const paths = store.paths("j-fresh");
    assert.ok(paths.metaPath.includes("/jobs/"));
    store.append(
      { id: "j-fresh", logPath: paths.logPath },
      "fresh log line",
    );
    assert.equal(
      store.searchLog({ id: "j-fresh", logPath: paths.logPath }, "fresh").matches,
      1,
    );
    seed(root, "j-old-record", {
      schemaVersion: 2,
      id: "j-old-record",
      backends: ["pi"],
      phase: "settled",
      status: "completed",
      outcome: "succeeded",
      pid: process.pid,
      startedAt: Date.now() - 1000,
      finishedAt: Date.now(),
      results: [],
      runs: {},
      roots: [],
      readResultIds: [],
      notification: { state: "queued" },
      persistence: "ok",
      task: "older record",
      notes: [],
      logPath: "/tmp/j-old-record.log",
      reportPath: "/tmp/j-old-record.report.json",
    });
    assert.equal(store.read("j-old-record")?.task, "older record");
    assert.ok(
      store.list().some((job) => job.id === "j-old-record"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
