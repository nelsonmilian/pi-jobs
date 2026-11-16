import { supervise } from "../process.ts";
import type { SupervisedProcess } from "../process.ts";
import { command, diagnostic, redact } from "../advisor-support.mjs";
import type { Backend, Outcome, RunContext, RunEvent, RunResult, RunSpec, UsageTotals } from "../types.ts";
import { number, failed, usage, textContent } from "./shared.ts";
import type { Prepared } from "./prepare.ts";

export async function runProtocol(
  backend: Backend,
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  let terminal: RunResult | undefined,
    answer = "",
    lastMessage: any,
    statsStarted = false,
    model: string | undefined,
    effort: string | undefined,
    nativeId: string | undefined;
  let proc: SupervisedProcess;
  let serial = 0,
    grokBuffer = "";
  let messageOrdinal = 0;
  // `agent_settled` finalizes without being awaited, because the transport stays open
  // for the stats reply. Keep the promise so the result is read after it finishes.
  let settling: Promise<void> | undefined;
  const messageUsage = new Map<number, UsageTotals>();
  const partialUsage = (): UsageTotals => {
    const totals: UsageTotals = {
      completeness: messageUsage.size ? "interim" : "unknown",
    };
    for (const field of [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "costUsd",
    ] as const) {
      const known = [...messageUsage.values()].flatMap((value) =>
        value[field] === undefined ? [] : [value[field]!],
      );
      if (known.length)
        totals[field] = known.reduce((sum, value) => sum + value, 0);
    }
    return totals;
  };
  const pending = new Map<
    string,
    {
      resolve: (value: any) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const emit = (event: RunEvent) =>
    context.emit(
      event.type === "progress"
        ? {
            ...event,
            text:
              event.category === "text"
                ? "Generating response"
                : redact(event.text, prepared.plan.env ?? process.env),
          }
        : event,
    );
  const complete = (result: RunResult) => {
    if (terminal) return;
    terminal = result;
    emit({ type: "finished", outcome: result.outcome });
    if (backend !== "pi") proc.finish();
  };
  const request = (type: string, extra: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = `${spec.runId}-${++serial}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("RPC response timeout."));
      }, 2000);
      pending.set(id, { resolve, reject, timer });
      void proc
        .write(JSON.stringify({ id, type, ...extra }) + "\n")
        .catch((error) => {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        });
    });
  const piSettled = async () => {
    if (statsStarted) return;
    statsStarted = true;
    const reason = lastMessage?.stopReason;
    const text = textContent(lastMessage?.content);
    const outcome: Outcome =
      reason === "aborted"
        ? "cancelled"
        : reason === "stop" && text.trim()
          ? "succeeded"
          : "failed";
    complete({
      outcome,
      text,
      usage: partialUsage(),
      cleanupConfirmed: true,
      ...(outcome === "failed"
        ? {
            error: {
              code: "native_failure",
              message:
                "Pi settled without a successful final assistant message.",
            },
          }
        : {}),
    });
    try {
      const stats = await request("get_session_stats");
      terminal!.usage = usage(stats.tokens, stats.cost);
      emit({ type: "usage", totals: terminal!.usage });
    } catch {
      terminal!.warnings = [
        "Final session usage unavailable; assistant message usage may be incomplete.",
      ];
      terminal!.usage.completeness = "interim";
    }
    proc.finish();
  };
  const receive = (line: string) => {
    let record: any;
    if (backend === "grok") {
      grokBuffer += line + "\n";
      if (Buffer.byteLength(grokBuffer) > 1024 * 1024)
        throw Error("Grok result exceeds capture limit.");
      try {
        record = JSON.parse(grokBuffer);
      } catch {
        return;
      }
    } else record = JSON.parse(line);
    if (!record || typeof record !== "object" || Array.isArray(record))
      throw Error("Invalid protocol object.");
    if (backend === "pi") {
      if (record.type === "response") {
        const waiter = pending.get(record.id);
        if (!waiter) return;
        clearTimeout(waiter.timer);
        pending.delete(record.id);
        record.success
          ? waiter.resolve(record.data ?? {})
          : waiter.reject(Error("CLI command rejected."));
        return;
      }
      if (
        record.type === "message_start" &&
        record.message?.role === "assistant"
      )
        messageOrdinal++;
      if (
        record.type === "message_end" &&
        record.message?.role === "assistant"
      ) {
        lastMessage = record.message;
        if (record.message.usage)
          messageUsage.set(messageOrdinal, usage(record.message.usage));
      }
      if (record.type === "tool_execution_start")
        emit({
          type: "progress",
          category: "tool",
          text: String(record.toolName ?? "tool"),
        });
      if (
        record.type === "message_update" &&
        record.assistantMessageEvent?.type === "text_delta"
      )
        emit({
          type: "progress",
          category: "text",
          text: String(record.assistantMessageEvent.delta ?? ""),
        });
      if (record.type === "agent_settled")
        settling ??= piSettled().catch(() => {
          complete(failed("protocol_error", "Pi finalization failed."));
          proc.finish();
        });
      return;
    }
    if (terminal) return;
    if (backend === "codex") {
      if (record.type === "thread.started") {
        nativeId = record.thread_id;
        emit({ type: "accepted", nativeId });
      }
      if (record.type === "item.completed") {
        const item = record.item;
        if (item?.type === "agent_message" && typeof item.text === "string")
          answer = item.text;
        emit({
          type: "progress",
          category: item?.type === "agent_message" ? "text" : "tool",
          text:
            item?.type === "agent_message"
              ? answer
              : String(item?.type ?? "item"),
          nativeItemId: item?.id,
        });
      }
      if (record.type === "turn.completed")
        complete(
          answer.trim()
            ? {
                outcome: "succeeded",
                text: answer,
                usage: usage(record.usage),
                cleanupConfirmed: true,
              }
            : failed(
                "missing_final_text",
                "Codex completed without assistant text.",
              ),
        );
      if (record.type === "turn.failed" || record.type === "error")
        complete(failed("native_failure", diagnostic(JSON.stringify(record))));
    } else if (backend === "claude") {
      if (record.type === "system" && record.subtype === "init") {
        model = record.model;
        nativeId = record.session_id;
        emit({ type: "accepted", nativeId });
        emit({ type: "configuration", model, evidence: "reported" });
      }
      if (record.type === "assistant")
        emit({
          type: "progress",
          category: "text",
          text: textContent(record.message?.content),
        });
      if (record.type === "result")
        complete(
          !record.is_error &&
            record.subtype === "success" &&
            typeof record.result === "string" &&
            record.result.trim()
            ? {
                outcome: "succeeded",
                text: record.result,
                usage: usage(record.usage, record.total_cost_usd),
                cleanupConfirmed: true,
              }
            : failed("native_failure", diagnostic(JSON.stringify(record))),
        );
    } else if (backend === "grok") {
      complete(
        record.stopReason === "end_turn" &&
          typeof record.text === "string" &&
          record.text.trim()
          ? {
              outcome: "succeeded",
              text: record.text,
              usage: usage(record.usage),
              cleanupConfirmed: true,
            }
          : failed("native_failure", diagnostic(JSON.stringify(record))),
      );
    } else {
      if (record.event === "init") {
        model = record.init?.model ?? record.model;
        nativeId = record.init?.session_id ?? record.session_id;
        emit({ type: "accepted", nativeId });
      }
      if (record.event === "step_update")
        emit({
          type: "progress",
          category: "text",
          text: String(record.step_update?.text_delta ?? "step update"),
        });
      if (record.event === "result") {
        const result = record.result;
        complete(
          result?.status === "SUCCESS" &&
            !result.error &&
            typeof result.response === "string" &&
            result.response.trim()
            ? {
                outcome: "succeeded",
                text: result.response,
                usage: usage(result.usage),
                cleanupConfirmed: true,
              }
            : failed("native_failure", diagnostic(JSON.stringify(record))),
        );
      }
    }
  };
  const abort = () =>
    void proc.stop(
      backend === "pi"
        ? async () => {
            await request("abort");
            proc.endInput();
          }
        : backend === "claude"
          ? async () => {
              proc.signal("SIGINT");
            }
          : undefined,
    );
  try {
    if (context.signal.aborted)
      return {
        ...failed("cancelled", "Cancelled before launch."),
        outcome: "cancelled",
      };
    await context.beforeSpawn?.();
    context.signal.throwIfAborted();
    proc = supervise(prepared.plan, { line: receive });
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const begin = async () => {
      if (proc.pid) await context.onProcess?.(proc.pid);
      context.signal.throwIfAborted();
      if (backend === "pi") {
        const state = await request("get_state");
        model = state.model?.id;
        effort = state.thinkingLevel ?? effort;
        nativeId = state.sessionId;
        emit({ type: "configuration", model, effort, evidence: "reported" });
        context.signal.throwIfAborted();
        const accepted = await request("prompt", { message: spec.prompt });
        if (accepted.disposition !== "started") {
          complete(
            failed(
              "prompt_not_started",
              "Pi did not start the submitted prompt.",
            ),
          );
          proc.finish();
        } else emit({ type: "accepted", nativeId });
      } else {
        await proc.write(prepared.input);
        proc.endInput();
        emit({
          type: "configuration",
          model: spec.model,
          effort,
          evidence: "requested",
        });
      }
    };
    const starting = begin().catch(() => {
      if (!context.signal.aborted)
        complete(
          failed(
            "protocol_error",
            "CLI setup, command, or workspace lease registration failed.",
          ),
        );
      return proc.stop();
    });
    const closed = await proc.closed;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(Error("CLI transport closed."));
    }
    pending.clear();
    await starting;
    // Reading `terminal` before `piSettled` resolves returns usage without the
    // session totals, or without the warning that says those totals are missing.
    if (settling) await settling;
    let result: RunResult =
      terminal ??
      failed(
        "missing_terminal_result",
        "CLI exited without an authoritative terminal result.",
      );
    if (!terminal && backend === "pi") result.usage = partialUsage();
    if (closed.error) result = failed(closed.error.code, closed.error.message);
    else if (
      terminal?.outcome === "succeeded" &&
      closed.code !== 0 &&
      !closed.signal
    )
      result = failed(
        "cli_exit",
        "CLI exited unsuccessfully after emitting its result.",
      );
    else if (!terminal && closed.code !== 0)
      result = failed("cli_exit", diagnostic(closed.stderr));
    if (
      context.signal.aborted &&
      (!terminal || terminal.outcome !== "succeeded")
    )
      result = { ...result, outcome: "cancelled" };
    result = {
      ...result,
      cleanupConfirmed: closed.cleanupConfirmed,
      model,
      effort,
      nativeId,
      nativeOutcome: terminal?.outcome,
      configuration: {
        requestedModel: spec.model,
        requestedEffort: spec.effort,
        reportedModel: model,
        reportedEffort: effort,
      },
      transport: {
        code: closed.code,
        signal: closed.signal,
        error: closed.error,
      },
    };
    result.text = redact(result.text, prepared.plan.env ?? process.env).slice(
      0,
      60000,
    );
    if (closed.stderr)
      result.warnings = [
        ...(result.warnings ?? []),
        "CLI emitted diagnostics; raw diagnostics withheld.",
      ];
    return result;
  } finally {
    context.signal.removeEventListener("abort", abort);
    // Only private per-run files are removed here. Process ownership stays with the supervisor.
    await prepared.cleanup().catch(() => {});
  }
}
