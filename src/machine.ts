import type { ExecutionState, Outcome, StopReason } from "./types.ts";
type Event =
  | { type: "start"; now: number }
  | { type: "stop"; reason: StopReason; now: number }
  | { type: "finish"; outcome: Outcome }
  | { type: "settle"; outcome: Outcome; reportId: string; now: number };
export const stopOutcome = (reason: StopReason): Outcome =>
  reason === "deadline" ? "timed_out" : "cancelled";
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
    case "settle":
      if (state.phase !== "finalizing")
        throw Error(`Invalid settlement from ${state.phase}`);
      return {
        phase: "settled",
        outcome: event.outcome,
        reportId: event.reportId,
        settledAt: event.now,
      };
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
export function statusOf(phase: string, outcome?: Outcome): string {
  if (phase !== "settled") return "running";
  return outcome === "succeeded"
    ? "completed"
    : outcome === "timed_out"
      ? "timeout"
      : (outcome ?? "failed");
}
