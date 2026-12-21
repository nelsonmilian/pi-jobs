import { supervise } from "../process.ts";
import type { SupervisedProcess } from "../process.ts";
import { diagnostic, redact } from "../cli-support.ts";
import type {
  Outcome,
  RunContext,
  RunEvent,
  RunResult,
  RunSpec,
  UsageTotals,
} from "../types.ts";
import { failed, isRecord } from "./shared.ts";
import type { Prepared } from "./prepare.ts";

export interface DriverMetadata {
  model?: string | undefined;
  effort?: string | undefined;
  nativeId?: string | undefined;
}

export interface DriverContext {
  readonly spec: RunSpec;
  readonly context: RunContext;
  readonly prepared: Prepared;
  readonly proc: SupervisedProcess;
  emit(event: RunEvent): void;
  complete(result: RunResult): void;
  request(
    type: string,
    extra?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  setMetadata(metadata: DriverMetadata): void;
}

export async function beginNativeInput(ctx: DriverContext): Promise<void> {
  await ctx.proc.write(ctx.prepared.input);
  ctx.proc.endInput();
  ctx.emit({
    type: "configuration",
    model: ctx.spec.model,
    effort: ctx.spec.effort,
    evidence: "requested",
  });
}

export interface DriverProtocol {
  /** Native backends finish their transport when a terminal result arrives. */
  closeOnComplete?: boolean;
  initialize?(ctx: DriverContext): Promise<void>;
  receive(record: Record<string, unknown>, ctx: DriverContext): void;
  abort?(ctx: DriverContext): Promise<void> | void;
  settle?(ctx: DriverContext): Promise<void>;
  fallbackUsage?(ctx: DriverContext): UsageTotals | undefined;
}

/**
 * Shared process driver. It owns spawn, stdin, cancellation, cleanup and the
 * common result envelope. Backend modules own only native protocol semantics.
 */
export async function runCliProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
  protocol: DriverProtocol,
): Promise<RunResult> {
  let proc: SupervisedProcess | undefined;
  let terminal: RunResult | undefined;
  let beginError: unknown;
  let serial = 0;
  const metadata: DriverMetadata = {};
  const pending = new Map<
    string,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const emit = (event: RunEvent) => {
    if (event.type !== "progress") return context.emit(event);
    const env = prepared.plan.env ?? process.env;
    if (event.category === "text") {
      // The phase stays one line in logs and cards; the redacted text goes on for the live output view.
      const delta = event.delta === undefined ? undefined : redact(event.delta, env);
      return context.emit({
        ...event,
        text: "Generating response",
        ...(delta === undefined ? {} : { delta }),
      });
    }
    const step = event.step
      ? {
          ...event.step,
          ...(event.step.target === undefined
            ? {}
            : { target: redact(event.step.target, env) }),
          ...(event.step.detail === undefined
            ? {}
            : { detail: redact(event.step.detail, env) }),
        }
      : undefined;
    return context.emit({
      ...event,
      text: redact(event.text, env),
      ...(step === undefined ? {} : { step }),
    });
  };
  const driverContext: DriverContext = {
    spec,
    context,
    prepared,
    get proc() {
      if (!proc) throw Error("CLI process has not started.");
      return proc;
    },
    emit,
    complete(result) {
      if (terminal) return;
      terminal = result;
      emit({ type: "finished", outcome: result.outcome });
      if (protocol.closeOnComplete !== false) proc?.finish();
    },
    request(type, extra = {}) {
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = `${spec.runId}-${++serial}`;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error("RPC response timeout."));
        }, 2000);
        pending.set(id, { resolve, reject, timer });
        void driverContext.proc
          .write(JSON.stringify({ id, type, ...extra }) + "\n")
          .catch((error) => {
            clearTimeout(timer);
            pending.delete(id);
            reject(error);
          });
      });
    },
    setMetadata(next) {
      if (next.model !== undefined) metadata.model = next.model;
      if (next.effort !== undefined) metadata.effort = next.effort;
      if (next.nativeId !== undefined) metadata.nativeId = next.nativeId;
    },
  };
  const receive = (line: string) => {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed)) throw Error("Invalid protocol object.");
    if (parsed.type === "response" && typeof parsed.id === "string") {
      const waiter = pending.get(parsed.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        pending.delete(parsed.id);
        if (parsed.success)
          waiter.resolve(isRecord(parsed.data) ? parsed.data : {});
        else waiter.reject(Error("CLI command rejected."));
      }
      return;
    }
    if (terminal && protocol.closeOnComplete !== false) return;
    protocol.receive(parsed, driverContext);
  };
  let abort: (() => void) | undefined;
  try {
    if (context.signal.aborted)
      return {
        ...failed("cancelled", "Cancelled before launch."),
        outcome: "cancelled" as Outcome,
      };
    await context.beforeSpawn?.();
    context.signal.throwIfAborted();
    proc = supervise(prepared.plan, { line: receive });
    const runningProc = proc;
    abort = () =>
      void runningProc.stop(
        protocol.abort
          ? async () => {
              await protocol.abort!(driverContext);
            }
          : undefined,
      );
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const begin = async () => {
      if (runningProc.pid) await context.onProcess?.(runningProc.pid);
      context.signal.throwIfAborted();
      if (protocol.initialize) await protocol.initialize(driverContext);
      else {
        await runningProc.write(prepared.input);
        runningProc.endInput();
      }
    };
    const starting = begin().catch((error) => {
      beginError = error;
      return runningProc.stop();
    });
    const closed = await runningProc.closed;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(Error("CLI transport closed."));
    }
    pending.clear();
    await starting;
    if (protocol.settle) await protocol.settle(driverContext);
    let result: RunResult =
      terminal ??
      failed(
        "missing_terminal_result",
        "CLI exited without an authoritative terminal result.",
      );
    if (!terminal && protocol.fallbackUsage) {
      const fallback = protocol.fallbackUsage(driverContext);
      if (fallback) result.usage = fallback;
    }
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
      model: metadata.model,
      effort: metadata.effort,
      nativeId: metadata.nativeId,
      nativeOutcome: terminal?.outcome,
      configuration: {
        requestedModel: spec.model,
        requestedEffort: spec.effort,
        reportedModel: metadata.model,
        reportedEffort: metadata.effort,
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
    if (abort) context.signal.removeEventListener("abort", abort);
    await prepared.cleanup().catch(() => {});
  }
}
