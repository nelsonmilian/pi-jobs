import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { supervise } from "./process.ts";
import type { ProcessPlan, SupervisedProcess } from "./process.ts";
import {
  command,
  checkSelection,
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
      "--settings",
    ],
    grok: [
      "--output-format",
      "--prompt-file",
      "--no-subagents",
      "--deny",
      "--sandbox",
    ],
    antigravity: [
      "--input-format",
      "--output-format",
      "--model",
      "--effort",
      "--sandbox",
    ],
  };
  const missing = required[backend].filter((flag) => !help.includes(flag));
  if (missing.length)
    throw Object.assign(
      Error(
        `unsupported_cli_version: ${backend} does not advertise ${missing.join(", ")}.`,
      ),
      { code: "unsupported_cli_version", missing },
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
  // A research run carries no write field, so a JavaScript caller that sets one is
  // refused here instead of being silently downgraded by the backend.
  if (spec.mode !== "workspace" && (spec as { write?: boolean }).write)
    throw Error(
      "invalid_run_spec: only a workspace run may write; pass mode workspace.",
    );
  const workspaceSpec = spec.mode === "workspace" ? spec : undefined;
  const writes = !!workspaceSpec?.write;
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
          writes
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
  const workspace = !!workspaceSpec;
  try {
    const runCwd = workspace ? await realpath(spec.cwd) : cwd;
    const readRoots = workspaceSpec
      ? [...new Set([runCwd, ...(workspaceSpec.readRoots ?? [])])]
      : [];
    const writeRoots =
      workspaceSpec && workspaceSpec.write
        ? (workspaceSpec.writeRoots ?? [runCwd])
        : [];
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
        GROK_WRITE_FILE: writes ? "1" : "0",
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
    return {
      plan: {
        command: executable(spec.backend),
        args: [
          ...command(spec.backend, promptFile, {
            model: spec.model,
            reasoning: spec.effort,
            mode: spec.mode,
            write: writes,
            readRoots,
            writeRoots,
          }),
        ],
        cwd: runCwd,
        env: childEnv,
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

/**
 * Lowest CLI version whose workspace-write behavior was validated by a direct
 * run. Writes are admitted from this floor up to the matching entry in
 * WRITE_VERSION_CAPS, exclusive. A floor rises only after live write
 * validation, recorded through the release checklist.
 */
export const TESTED_WRITE_VERSIONS: Record<Backend, string> = {
  pi: "1.5.0",
  codex: "0.167.0",
  claude: "2.1.319",
  grok: "1.0.70",
  antigravity: "1.4.12",
};

/**
 * First release line that validation has NOT covered, so an untested major line
 * cannot inherit trust. A new major of a 1.x CLI may break the flag contract,
 * hence one major of headroom. Codex ships 0.x, where a minor bump is allowed
 * to break, so its headroom is two minor series instead.
 */
export const WRITE_VERSION_CAPS: Record<Backend, string> = {
  pi: "2.0.0",
  codex: "0.170.0",
  claude: "3.0.0",
  grok: "2.0.0",
  antigravity: "2.0.0",
};

/** Opt-in escape hatch for a build outside the validated range. */
export const UNTESTED_WRITE_ENV = "PI_JOBS_UNTESTED_WRITE";

const parseTriple = (version: string) => {
  const match =
    typeof version === "string" ? version.match(/\d+\.\d+\.\d+/) : undefined;
  return match ? (match[0].split(".").map(Number) as [number, number, number]) : undefined;
};

const compareTriples = (a: number[], b: number[]) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * True from the tested floor up to the cap, exclusive. An unparseable version,
 * or an unknown backend, fails closed.
 */
export const writeVersionSupported = (
  backend: Backend,
  version: string,
): boolean => {
  const found = parseTriple(version);
  const floor = parseTriple(TESTED_WRITE_VERSIONS[backend]);
  const cap = parseTriple(WRITE_VERSION_CAPS[backend]);
  return (
    !!found &&
    !!floor &&
    !!cap &&
    compareTriples(found, floor) >= 0 &&
    compareTriples(found, cap) < 0
  );
};

const writeGateMessage = (backend: Backend, version: string) =>
  `Workspace writes are validated for ${backend} from ${TESTED_WRITE_VERSIONS[backend]} up to ${WRITE_VERSION_CAPS[backend]}, exclusive. Detected: ${version || "an unreadable version string"}. Set ${UNTESTED_WRITE_ENV}=1 to write on this build anyway.`;

const acceptsUntestedWrite = (env: NodeJS.ProcessEnv) =>
  ["1", "true", "yes"].includes((env[UNTESTED_WRITE_ENV] ?? "").toLowerCase());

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
        const outsideRange =
          spec.mode === "workspace" &&
          spec.write &&
          !writeVersionSupported(backend, checked.version);
        if (outsideRange && !acceptsUntestedWrite(env))
          return failed(
            "unsupported_cli_version",
            writeGateMessage(backend, checked.version),
          );
        const prepared = await prepareCLI(spec, env);
        const result = await runProtocol(backend, spec, context, prepared);
        return {
          ...result,
          profile: checked,
          ...(outsideRange
            ? {
                warnings: [
                  ...(result.warnings ?? []),
                  `Write ran on ${backend} ${checked.version}, outside the validated range. Allowed by ${UNTESTED_WRITE_ENV}.`,
                ],
              }
            : {}),
        };
      } catch (cause) {
        // A missing restriction flag is a capability verdict, so keep its reason
        // instead of folding it into a generic setup failure.
        if ((cause as { code?: string } | undefined)?.code === "unsupported_cli_version")
          return failed("unsupported_cli_version", (cause as Error).message);
        return failed(
          "adapter_setup_failed",
          "CLI capability check or native setup failed. Check installation, authentication and native sandbox support separately; no permissive fallback was used.",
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
