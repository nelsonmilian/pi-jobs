import { supervise } from "../process.ts";
import type { SupervisedProcess } from "../process.ts";
import { command, diagnostic, redact } from "../cli-support.ts";
import type { Backend, Outcome, RunContext, RunEvent, RunResult, RunSpec, UsageTotals } from "../types.ts";
import { isRecord, failed, usage, textContent } from "./shared.ts";
import type { Prepared } from "./prepare.ts";

export async function runProtocol(
  backend: Backend,
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  let terminal: RunResult | undefined,
    answer = "",
    lastMessage: Record<string, unknown> | undefined,
    statsStarted = false,
    model: string | undefined,
    effort: string | undefined,
    nativeId: string | undefined;
  let proc: SupervisedProcess;
  let serial = 0;
  let messageOrdinal = 0;
  const grokTools = new Map<string, string>();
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
      const known = [...messageUsage.values()].flatMap((value) => {
        const found = value[field];
        return found === undefined ? [] : [found];
      });
      if (known.length)
        totals[field] = known.reduce((sum, value) => sum + value, 0);
    }
    return totals;
  };
  const pending = new Map<
    string,
    {
      resolve: (value: Record<string, unknown>) => void;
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
  const request = (
    type: string,
    extra: Record<string, unknown> = {},
  ) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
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
    const reason =
      typeof lastMessage?.stopReason === "string"
        ? lastMessage.stopReason
        : undefined;
    const text = textContent(lastMessage?.content);
    const outcome: Outcome =
      reason === "aborted"
        ? "cancelled"
        : reason === "stop" && text.trim()
          ? "succeeded"
          : "failed";
    const result: RunResult = {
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
    };
    complete(result);
    try {
      const stats = await request("get_session_stats");
      result.usage = usage(stats.tokens, stats.cost);
      emit({ type: "usage", totals: result.usage });
    } catch {
      result.warnings = [
        "Final session usage unavailable; assistant message usage may be incomplete.",
      ];
      result.usage.completeness = "interim";
    }
    proc.finish();
  };
  const receive = (line: string) => {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed)) throw Error("Invalid protocol object.");
    const record = parsed;
    if (backend === "pi") {
      if (record.type === "response") {
        const id = typeof record.id === "string" ? record.id : undefined;
        const waiter = id ? pending.get(id) : undefined;
        if (!id || !waiter) return;
        clearTimeout(waiter.timer);
        pending.delete(id);
        if (record.success)
          waiter.resolve(isRecord(record.data) ? record.data : {});
        else waiter.reject(Error("CLI command rejected."));
        return;
      }
      const message = isRecord(record.message) ? record.message : undefined;
      if (
        record.type === "message_start" &&
        message?.role === "assistant"
      )
        messageOrdinal++;
      if (record.type === "message_end" && message?.role === "assistant") {
        lastMessage = message;
        if (isRecord(message.usage))
          messageUsage.set(messageOrdinal, usage(message.usage));
      }
      if (record.type === "tool_execution_start")
        emit({
          type: "progress",
          category: "tool",
          text: typeof record.toolName === "string" ? record.toolName : "tool",
        });
      if (record.type === "message_update") {
        const update = isRecord(record.assistantMessageEvent)
          ? record.assistantMessageEvent
          : undefined;
        if (update?.type === "text_delta")
          emit({
            type: "progress",
            category: "text",
            text: typeof update.delta === "string" ? update.delta : "",
          });
      }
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
        nativeId =
          typeof record.thread_id === "string" ? record.thread_id : undefined;
        emit({ type: "accepted", nativeId });
      }
      if (record.type === "item.completed") {
        const item = isRecord(record.item) ? record.item : undefined;
        const itemType =
          typeof item?.type === "string" ? item.type : undefined;
        if (itemType === "agent_message" && typeof item?.text === "string")
          answer = item.text;
        emit({
          type: "progress",
          category: itemType === "agent_message" ? "text" : "tool",
          text:
            itemType === "agent_message"
              ? answer
              : (itemType ?? "item"),
          nativeItemId:
            typeof item?.id === "string" ? item.id : undefined,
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
        model = typeof record.model === "string" ? record.model : undefined;
        nativeId =
          typeof record.session_id === "string"
            ? record.session_id
            : undefined;
        emit({ type: "accepted", nativeId });
        emit({ type: "configuration", model, evidence: "reported" });
      }
      if (record.type === "assistant") {
        const message = isRecord(record.message) ? record.message : undefined;
        emit({
          type: "progress",
          category: "text",
          text: textContent(message?.content),
        });
      }
      if (record.type === "result")
        complete(
          record.is_error !== true &&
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
      if (record.type === "text" || record.type === "thought") {
        if (typeof record.data === "string" && record.data) {
          if (record.type === "text") answer += record.data;
          emit({
            type: "progress",
            category: "text",
            text: record.type === "thought" ? "Thinking" : record.data,
          });
        }
      } else if (record.type === "tool_call") {
        const id =
          typeof record.toolCallId === "string"
            ? record.toolCallId
            : undefined;
        const title =
          typeof record.title === "string" ? record.title : undefined;
        const toolName =
          typeof record.toolName === "string" ? record.toolName : undefined;
        const status =
          typeof record.status === "string" ? record.status : undefined;
        const label =
          title && toolName
            ? `${title} (${toolName})`
            : (title ?? toolName ?? "tool");
        if (id) grokTools.set(id, label);
        emit({
          type: "progress",
          category: "tool",
          text: `${label}${status ? ` · ${status}` : ""}`,
        });
      } else if (record.type === "tool_call_update") {
        const id =
          typeof record.toolCallId === "string"
            ? record.toolCallId
            : undefined;
        const label = (id && grokTools.get(id)) || "tool";
        const status =
          typeof record.status === "string" ? record.status : "updated";
        emit({
          type: "progress",
          category: "tool",
          text: `${label} · ${status}`,
        });
      } else if (record.type === "plan") {
        emit({
          type: "progress",
          category: "status",
          text: "Plan updated",
        });
      } else if (record.type === "max_turns_reached") {
        emit({
          type: "progress",
          category: "status",
          text: "Max turns reached",
        });
      } else if (
        typeof record.type === "string" &&
        record.type.startsWith("auto_compact")
      ) {
        emit({
          type: "progress",
          category: "status",
          text: "Compacting context",
        });
      } else if (record.type === "end") {
        nativeId =
          typeof record.sessionId === "string"
            ? record.sessionId
            : undefined;
        const resultUsage = usage(record.usage, record.total_cost_usd);
        if (record.usage_is_incomplete === true)
          resultUsage.completeness = "interim";
        complete(
          record.stopReason === "end_turn" && answer.trim()
            ? {
                outcome: "succeeded",
                text: answer,
                usage: resultUsage,
                cleanupConfirmed: true,
              }
            : failed("native_failure", diagnostic(JSON.stringify(record))),
        );
      } else if (record.type === "error") {
        complete(failed("native_failure", diagnostic(JSON.stringify(record))));
      }
    } else {
      if (record.event === "init") {
        const init = isRecord(record.init) ? record.init : undefined;
        model =
          typeof init?.model === "string"
            ? init.model
            : typeof record.model === "string"
              ? record.model
              : undefined;
        nativeId =
          typeof init?.session_id === "string"
            ? init.session_id
            : typeof record.session_id === "string"
              ? record.session_id
              : undefined;
        emit({ type: "accepted", nativeId });
      }
      if (record.event === "step_update") {
        const update = isRecord(record.step_update)
          ? record.step_update
          : undefined;
        emit({
          type: "progress",
          category: "text",
          text:
            typeof update?.text_delta === "string"
              ? update.text_delta
              : "step update",
        });
      }
      if (record.event === "result") {
        const result = isRecord(record.result) ? record.result : undefined;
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
    let beginError: unknown;
    const begin = async () => {
      if (proc.pid) await context.onProcess?.(proc.pid);
      context.signal.throwIfAborted();
      if (backend === "pi") {
        const state = await request("get_state");
        const stateModel = isRecord(state.model) ? state.model : undefined;
        model =
          typeof stateModel?.id === "string" ? stateModel.id : undefined;
        effort =
          typeof state.thinkingLevel === "string"
            ? state.thinkingLevel
            : effort;
        nativeId =
          typeof state.sessionId === "string" ? state.sessionId : undefined;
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
          effort: spec.effort,
          evidence: "requested",
        });
      }
    };
    const starting = begin().catch((error) => {
      beginError = error;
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
    else if (!terminal && beginError)
      result = failed(
        "protocol_error",
        "CLI setup, command, or workspace lease registration failed.",
      );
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
