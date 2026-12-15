import test from "node:test";
import assert from "node:assert/strict";
import {
  jobPhase,
  statusOf,
  transitionNotification,
} from "../src/machine.ts";
import { glyph } from "../src/presentation.ts";

const preparing = { phase: "preparing" };
const running = { phase: "running", startedAt: 1 };
const stopping = { phase: "stopping", reason: "deadline", requestedAt: 1 };
const finalizing = { phase: "finalizing", decision: "succeeded" };
const settled = { phase: "settled", outcome: "succeeded", reportId: "r", settledAt: 1 };

test("job phase comes from the runs, under one rule", () => {
  const cases = [
    [[], "preparing", "no runs is still preparing"],
    [[preparing], "preparing", "a launched run that has not started"],
    [[running], "running", "one running run"],
    [[preparing, running], "running", "a fan-out where one backend started first"],
    [[stopping, running], "stopping", "a deadline stop on one backend"],
    [[finalizing, running], "running", "one backend finished early"],
    [[finalizing, finalizing], "finalizing", "every backend finished"],
    [[finalizing, settled], "finalizing", "one backend settled before the other"],
    [[settled, settled], "settled", "every backend settled"],
    [[finalizing, stopping], "stopping", "a stop arrives during finalization"],
  ];
  for (const [states, expected, what] of cases)
    assert.equal(jobPhase(states), expected, what);
});

test("a settled run set is the only settled job phase", () => {
  assert.notEqual(jobPhase([finalizing, settled]), "settled");
  assert.equal(jobPhase([settled, settled]), "settled");
});

test("every reachable settled status has its own mark", () => {
  for (const outcome of [
    "succeeded",
    "partial",
    "failed",
    "cancelled",
    "timed_out",
    "interrupted",
  ]) {
    const status = statusOf("settled", outcome);
    assert.notEqual(
      glyph({ phase: "settled", status }),
      "·",
      `${status} must not share the unknown-state placeholder`,
    );
  }
});

test("an unsettled job reports running", () => {
  for (const phase of ["preparing", "running", "stopping", "finalizing"])
    assert.equal(statusOf(phase), "running");
  assert.equal(statusOf("settled", "succeeded"), "completed");
  assert.equal(statusOf("settled", "timed_out"), "timeout");
});

test("completion pointer transitions ignore invalid and late events", () => {
  let state = transitionNotification(
    { state: "pending" },
    { type: "send" },
  );
  assert.deepEqual(state, { state: "sending" });
  state = transitionNotification(state, { type: "sent" });
  assert.deepEqual(state, { state: "queued" });
  assert.deepEqual(
    transitionNotification(state, { type: "suppress", reason: "read" }),
    { state: "queued" },
  );
  assert.deepEqual(
    transitionNotification(state, { type: "send" }),
    { state: "queued" },
  );
  assert.deepEqual(
    transitionNotification(
      { state: "pending" },
      { type: "disable", reason: "no_sink" },
    ),
    { state: "disabled", reason: "no_sink" },
  );
});
