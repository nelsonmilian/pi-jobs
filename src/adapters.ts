import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { supervise } from "./process.ts";
import type { ProcessPlan, SupervisedProcess } from "./process.ts";
import {
  command,
  checkSelection,
  sandboxPlan,
  diagnostic,
  redact,
} from "./advisor-support.mjs";
import type {
  AdapterProfile,
  Backend,
  CliAdapter,
  Outcome,
  RunContext,
  RunEvent,
  RunResult,
  RunSpec,
  UsageTotals,
} from "./types.ts";

interface Prepared {
  plan: ProcessPlan;
  input: string;
  cleanup: () => Promise<void>;
}
const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
const failed = (
  code: string,
  message: string,
  cleanupConfirmed = true,
): RunResult => ({
  outcome: "failed",
  text: "",
  usage: { completeness: "unknown" },
  error: { code, message },
  cleanupConfirmed,
});
const usage = (value: any, cost?: unknown): UsageTotals => ({
  inputTokens: number(value?.input_tokens ?? value?.input),
  outputTokens: number(value?.output_tokens ?? value?.output),
  cacheReadTokens: number(
    value?.cached_input_tokens ??
      value?.cache_read_input_tokens ??
      value?.cacheRead,
  ),
  cacheWriteTokens: number(
    value?.cache_creation_input_tokens ?? value?.cacheWrite,
  ),
  costUsd: number(cost ?? value?.cost?.total),
  completeness: value ? "final" : "unknown",
});
const textContent = (value: any) =>
  Array.isArray(value)
    ? value
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
    : "";
const executable = (backend: Backend) =>
  backend === "antigravity" ? "agy" : backend;
const capabilities = (backend: Backend): AdapterProfile["capabilities"] => ({
  progress: backend === "grok" ? "result-only" : "events",
  cancellation:
    backend === "pi"
      ? "protocol"
      : backend === "claude"
        ? "signal"
        : "terminate-only",
  modelSelection: true,
  effortSelection: true,
  steer: false,
  resume: false,
});

/** Probes run no model turn and never receive task text. Cached by adapter instance. */
export async function probeCLI(
  backend: Backend,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  const capture = async (args: string[]) => {
    signal?.throwIfAborted();
    let output = "";
    const proc = supervise(
      {
        command: executable(backend),
        args,
        cwd: tmpdir(),
        env,
        graceMs: 100,
        maxOutputBytes: 512000,
      },
      {
        line: (line) => {
          output += line + "\n";
        },
      },
    );
    const abort = () => void proc.stop();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, 5000);
    const result = await proc.closed;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    signal?.throwIfAborted();
    if (result.error || result.code !== 0 || !result.cleanupConfirmed)
      throw Error(
        "CLI capability probe failed. Check installation separately.",
      );
    return output + result.stderr;
  };
  const version = await capture(["--version"]);
  const help = await capture(
    backend === "codex" ? ["exec", "--help"] : ["--help"],
  );
  const required: Record<Backend, string[]> = {
    pi: [
      "--mode",
      "--no-session",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
    ],
    codex: ["--json", "--sandbox", "--ephemeral"],
    claude: [
      "--output-format",
      "--safe-mode",
      "--strict-mcp-config",
      "--permission-prompts",
    ],
    grok: ["--output-format", "--prompt-file", "--no-subagents", "--deny"],
    antigravity: ["--input-format", "--output-format", "--model", "--effort"],
  };
  if (required[backend].some((flag) => !help.includes(flag)))
    throw Error(
      "unsupported_cli_version: required protocol or restriction flags are unavailable.",
    );
  return {
    backend,
    version: version.trim().slice(0, 120),
    executable: executable(backend),
    capabilities: capabilities(backend),
  };
}

export async function prepareCLI(
  spec: RunSpec,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Prepared> {
  if (spec.backend === "pi") {
    const extensions: unknown = JSON.parse(env.PI_JOBS_PI_EXTENSIONS ?? "[]");
    if (!Array.isArray(extensions))
      throw Error("PI_JOBS_PI_EXTENSIONS must be a JSON array.");
    for (const path of extensions)
      if (typeof path !== "string" || !isAbsolute(path) || !existsSync(path))
        throw Error("Pi model extensions must be existing absolute paths.");
    // Pi model patterns may contain a provider prefix and :thinking suffix.
    if (
      spec.model &&
      !/^[A-Za-z0-9][A-Za-z0-9._:@/+*-]{0,159}$/.test(spec.model)
    )
      throw Error("Invalid worker model pattern.");
    return {
      plan: {
        command: "pi",
        args: [
          "--mode",
          "rpc",
          "--no-session",
          "-ns",
          "-nc",
          "-ne",
          ...extensions.flatMap((path) => ["--extension", path]),
          "-np",
          "--no-mcp",
          "--offline",
          "--tools",
          spec.write
            ? "read,bash,edit,write,grep,find,ls"
            : "read,grep,find,ls",
          ...(spec.model ? ["--model", spec.model] : []),
          ...(spec.effort
            ? ["--thinking", checkSelection(spec.effort, "effort")!]
            : []),
        ],
        cwd: spec.cwd,
        env: { ...env, PI_WORKER_ACTIVE: "1" },
      },
      input: spec.prompt,
      cleanup: async () => {},
    };
  }
  checkSelection(spec.model, "model");
  checkSelection(spec.effort, "effort");
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "pi-job-")));
  const workspace = spec.mode === "workspace";
  try {
    const runCwd = workspace ? await realpath(spec.cwd) : cwd;
    const readRoots = workspace
      ? [...new Set([runCwd, ...(spec.readRoots ?? [])])]
      : [];
    const writeRoots =
      workspace && spec.write ? (spec.writeRoots ?? [runCwd]) : [];
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      PWD: runCwd,
      PI_ADVISOR_ACTIVE: "1",
    };
    for (const key of [
      "DBUS_SESSION_BUS_ADDRESS",
      "XDG_RUNTIME_DIR",
      "SSH_AUTH_SOCK",
      "DOCKER_HOST",
      "CONTAINER_HOST",
    ])
      delete childEnv[key];
    if (spec.backend === "grok") {
      Object.assign(childEnv, {
        GROK_DISABLE_AUTOUPDATER: "1",
        GROK_WEB_FETCH: "1",
        GROK_MEMORY: "0",
        GROK_SUBAGENTS: "0",
        GROK_WRITE_FILE: workspace && spec.write ? "1" : "0",
        GROK_WORKFLOWS: "0",
      });
      for (const source of ["CURSOR", "CLAUDE"])
        for (const kind of ["SKILLS", "RULES", "AGENTS", "MCPS", "HOOKS"])
          childEnv[`GROK_${source}_${kind}_ENABLED`] = "0";
      delete childEnv.GROK_LOG_FILE;
      delete childEnv.RUST_LOG;
    }
    if (spec.backend === "antigravity")
      childEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    const promptFile = join(cwd, "question.txt");
    if (spec.backend === "grok")
      await writeFile(promptFile, spec.prompt, { mode: 0o600, flag: "wx" });
    const sandbox = await sandboxPlan(spec.backend, cwd, childEnv, {
      cwd: runCwd,
      readRoots,
      writeRoots,
    });
    return {
      plan: {
        command: sandbox.runner,
        args: [
          ...sandbox.args,
          executable(spec.backend),
          ...command(spec.backend, promptFile, {
            model: spec.model,
            reasoning: spec.effort,
            mode: spec.mode,
            write: spec.write,
            readRoots,
            writeRoots,
          }),
        ],
        cwd: runCwd,
        env: childEnv,
        statusFd: sandbox.statusFd,
        maxOutputBytes: 8 * 1024 * 1024,
      },
      input:
        spec.backend === "antigravity"
          ? JSON.stringify({
              event: "user",
              message: { content: spec.prompt },
            }) + "\n"
          : spec.backend === "grok"
            ? ""
            : spec.prompt,
      cleanup: () => rm(cwd, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(cwd, { recursive: true, force: true });
    throw error;
  }
}

/** One process, one native turn. Native records stay inside this adapter boundary. */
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
        void piSettled().catch(() => {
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
    if (prepared.plan.statusFd) {
      let events: any[] = [];
      try {
        events = closed.status
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {}
      if (
        !events.some((event) => Number.isInteger(event["child-pid"])) ||
        !events.some((event) => Number.isInteger(event["exit-code"]))
      )
        result = failed(
          "sandbox_error",
          "Filesystem sandbox did not confirm execution; no unsandboxed fallback was used.",
        );
    }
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

export function createAdapter(
  backend: Backend,
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  let profile: AdapterProfile | undefined;
  const probe = async (signal?: AbortSignal) =>
    profile ?? (profile = await probeCLI(backend, env, signal));
  return {
    probe,
    run: async (spec, context) => {
      try {
        const checked = await probe(context.signal);
        context.signal.throwIfAborted();
        if (
          spec.write &&
          checked.version.match(/\d+\.\d+\.\d+/)?.[0] !==
            {
              pi: "1.5.0",
              codex: "0.167.0",
              claude: "2.1.319",
              grok: "1.0.70",
              antigravity: "1.4.12",
            }[backend]
        )
          return failed(
            "unsupported_cli_version",
            "Workspace writes require a tested CLI version. See the jobs README for supported versions.",
          );
        const prepared = await prepareCLI(spec, env);
        return {
          ...(await runProtocol(backend, spec, context, prepared)),
          profile: checked,
        };
      } catch {
        return failed(
          "adapter_setup_failed",
          "CLI capability check or sandbox setup failed. Check installation and authentication separately; no unsandboxed fallback was used.",
        );
      }
    },
  };
}
export const createAdapters = () =>
  Object.fromEntries(
    (["pi", "codex", "claude", "grok", "antigravity"] as const).map(
      (backend) => [backend, createAdapter(backend)],
    ),
  ) as Record<Backend, CliAdapter>;
