import type {
  ExecutionState,
  JobStatus,
  NotificationState,
  Outcome,
  Phase,
  StopReason,
} from "./types.ts";
type Event =
  | { type: "start"; now: number }
  | { type: "stop"; reason: StopReason; now: number }
  | { type: "finish"; outcome: Outcome }
  | { type: "finalize"; outcome: Outcome }
  | { type: "settle"; reportId: string; now: number };
export const stopOutcome = (reason: StopReason): Outcome =>
  reason === "deadline" || reason === "idle"
    ? "timed_out"
    : reason === "budget"
      ? "failed"
      : "cancelled";
export function transition(
  state: ExecutionState,
  event: Event,
): ExecutionState {
  if (state.phase === "settled") return state;
  switch (event.type) {
    case "start":
      if (state.phase !== "preparing")
        throw Error(`Invalid start from ${state.phase}`);
      return { phase: "running", startedAt: event.now };
    case "stop":
      if (state.phase === "stopping" || state.phase === "finalizing")
        return state;
      return {
        phase: "stopping",
        reason: event.reason,
        requestedAt: event.now,
      };
    case "finish":
      if (state.phase === "finalizing") return state;
      return {
        phase: "finalizing",
        decision:
          state.phase === "stopping"
            ? stopOutcome(state.reason)
            : event.outcome,
      };
    case "finalize":
      if (state.phase !== "finalizing")
        throw Error(`Invalid finalization from ${state.phase}`);
      return state.decision === event.outcome
        ? state
        : { ...state, decision: event.outcome };
    case "settle":
      if (state.phase !== "finalizing")
        throw Error(`Invalid settlement from ${state.phase}`);
      return {
        phase: "settled",
        outcome: state.decision,
        reportId: event.reportId,
        settledAt: event.now,
      };
  }
}
export type NotificationEvent =
  | { type: "suppress"; reason: "read" | "owner_closed" | "owner_gone" }
  | { type: "disable"; reason: "request" | "no_sink" | "legacy" }
  | { type: "send" }
  | { type: "sent" }
  | { type: "fail"; error: string };

/**
 * Completion-pointer lifecycle. Invalid or late events are no-ops, so recovery
 * and shutdown cannot reopen a terminal pointer state.
 */
export function transitionNotification(
  state: NotificationState,
  event: NotificationEvent,
): NotificationState {
  switch (event.type) {
    case "suppress":
      return state.state === "pending" || state.state === "sending"
        ? { state: "suppressed", reason: event.reason }
        : state;
    case "disable":
      return state.state === "pending"
        ? { state: "disabled", reason: event.reason }
        : state;
    case "send":
      return state.state === "pending" ? { state: "sending" } : state;
    case "sent":
      return state.state === "sending" ? { state: "queued" } : state;
    case "fail":
      return state.state === "sending"
        ? { state: "failed", error: event.error }
        : state;
  }
}

export function aggregate(outcomes: Outcome[]): Outcome {
  if (outcomes.length && outcomes.every((x) => x === "succeeded"))
    return "succeeded";
  if (outcomes.some((x) => x === "succeeded")) return "partial";
  if (outcomes.length && outcomes.every((x) => x === "cancelled"))
    return "cancelled";
  if (outcomes.length && outcomes.every((x) => x === "timed_out"))
    return "timed_out";
  return "failed";
}
/**
 * Job phase derived from the states of its runs. Five call sites used to assign
 * `JobSnapshot.phase` by hand, so the record could disagree with the runs it reports.
 *
 * Precedence matches the old hand-written order: a settled run set is final, an
 * all-finalizing set is finalizing, a stopped run stops the job, and any run that
 * has moved past preparing makes the job running.
 */
export function jobPhase(states: ExecutionState[]): Phase {
  if (!states.length) return "preparing";
  const phases = states.map((state) => state.phase);
  if (phases.every((phase) => phase === "settled")) return "settled";
  if (phases.every((phase) => phase === "finalizing" || phase === "settled"))
    return "finalizing";
  if (phases.includes("stopping")) return "stopping";
  if (phases.some((phase) => phase !== "preparing")) return "running";
  return "preparing";
}
export const isOutcome = (value: unknown): value is Outcome =>
  value === "succeeded" ||
  value === "partial" ||
  value === "failed" ||
  value === "cancelled" ||
  value === "timed_out" ||
  value === "interrupted";

export const isPhase = (value: unknown): value is Phase =>
  value === "preparing" ||
  value === "running" ||
  value === "stopping" ||
  value === "finalizing" ||
  value === "settled";

export const isJobStatus = (value: unknown): value is JobStatus =>
  value === "running" ||
  value === "completed" ||
  value === "timeout" ||
  value === "failed" ||
  value === "partial" ||
  value === "cancelled" ||
  value === "interrupted";
export function statusOf(phase: Phase, outcome?: Outcome): JobStatus {
  if (phase !== "settled") return "running";
  return outcome === "succeeded"
    ? "completed"
    : outcome === "timed_out"
      ? "timeout"
      : (outcome ?? "failed");
}
