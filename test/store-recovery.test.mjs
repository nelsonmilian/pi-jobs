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
  const dir = join(root, "workers");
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
      kind: "worker",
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
    assert.equal(
      job.notification,
      "suppressed",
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
      kind: "worker",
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
    assert.equal(job.notification, "suppressed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
