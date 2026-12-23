import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { checkSelection } from "../cli-support.ts";
import { runCliProtocol } from "../adapters/driver.ts";
import type { DriverContext, DriverProtocol } from "../adapters/driver.ts";
import { probeExecutable } from "../adapters/probe.ts";
import { failed, isRecord, textContent, usage } from "../adapters/shared.ts";
import {
  acceptsUntestedWrite,
  builtinWriteGate,
  UNTESTED_WRITE_ENV,
  writeGateMessage,
  writeVersionSupported,
} from "../adapters/write-gate.ts";
import type { Prepared } from "../adapters/prepare.ts";
import type {
  AdapterProfile,
  BackendDefinition,
  BackendPolicy,
  CliAdapter,
  Outcome,
  RunContext,
  RunResult,
  RunSpec,
  UsageTotals,
} from "../types.ts";

export const PI_REQUIRED_FLAGS = [
  "--mode",
  "--no-session",
  "--no-extensions",
  "--no-context-files",
  "--no-skills",
  "--no-prompt-templates",
  "--no-mcp",
  "--offline",
  "--tools",
  "--thinking",
] as const;

export const piPolicy: BackendPolicy = {
  id: "pi",
  label: "Pi",
  modes: ["workspace"],
  defaultMode: "workspace",
  workspaceRead: true,
  workspaceWrite: true,
  supportsExtraWriteRoots: true,
  timeouts: { defaultMs: 600000, maxMs: 3600000 },
  auth: "Pi provider authentication and configured models",
  tools: "Pi read tools; bash/edit/write only with write:true",
  interface: "RPC",
  model: "provider/model-id or an explicitly configured virtual model",
  writeGate: builtinWriteGate("pi"),
  validateModel: (value: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:@/+*-]{0,159}$/.test(value))
      throw Error("Invalid Pi model pattern.");
  },
};

const piCapabilities: AdapterProfile["capabilities"] = {
  progress: "events",
  cancellation: "protocol",
  modelSelection: true,
  effortSelection: true,
  steer: false,
  resume: false,
};

export async function preparePi(
  spec: RunSpec,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Prepared> {
  if (spec.mode !== "workspace" && (spec as { write?: boolean }).write)
    throw Error(
      "invalid_run_spec: only a workspace run may write; pass mode workspace.",
    );
  const extensions: unknown = JSON.parse(env.PI_JOBS_PI_EXTENSIONS ?? "[]");
  if (!Array.isArray(extensions))
    throw Error("PI_JOBS_PI_EXTENSIONS must be a JSON array.");
  for (const path of extensions)
    if (typeof path !== "string" || !isAbsolute(path) || !existsSync(path))
      throw Error("Pi model extensions must be existing absolute paths.");
  if (
    spec.model &&
    !/^[A-Za-z0-9][A-Za-z0-9._:@/+*-]{0,159}$/.test(spec.model)
  )
    throw Error("Invalid Pi model pattern.");
  const writes = spec.mode === "workspace" && spec.write === true;
  return {
    plan: {
      command: "pi",
      args: [
        "--mode",
        "rpc",
        // A persistent agent's turn keeps its session on disk: resume by id, or persist the first turn's new one.
        ...(spec.resume !== undefined
          ? ["--session-id", spec.resume]
          : spec.persistSession
            ? []
            : ["--no-session"]),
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
      env: { ...env, ...(spec.env ?? {}), PI_JOBS_ACTIVE: "1" },
    },
    input: spec.prompt,
    cleanup: async () => {},
  };
}

export async function probePi(
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  return probeExecutable({
    backend: "pi",
    executable: "pi",
    helpArgs: ["--help"],
    requiredFlags: PI_REQUIRED_FLAGS,
    capabilities: piCapabilities,
    env,
    ...(signal ? { signal } : {}),
  });
}

function createPiProtocol(spec: RunSpec): DriverProtocol {
  let lastMessage: Record<string, unknown> | undefined;
  let statsStarted = false;
  let settling: Promise<void> | undefined;
  let messageOrdinal = 0;
  let driver: DriverContext | undefined;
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
  const settled = async () => {
    if (statsStarted) return;
    statsStarted = true;
    const ctx = driver;
    if (!ctx) throw Error("Pi driver is not attached.");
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
    ctx.complete(result);
    try {
      const stats = await ctx.request("get_session_stats");
      result.usage = usage(stats.tokens, stats.cost);
      ctx.emit({ type: "usage", totals: result.usage });
    } catch {
      result.warnings = [
        "Final session usage unavailable; assistant message usage may be incomplete.",
      ];
      result.usage.completeness = "interim";
    }
    ctx.proc.finish();
  };
  return {
    closeOnComplete: false,
    async initialize(ctx) {
      driver = ctx;
      const state = await ctx.request("get_state");
      const stateModel = isRecord(state.model) ? state.model : undefined;
      const model =
        typeof stateModel?.id === "string" ? stateModel.id : undefined;
      const effort =
        typeof state.thinkingLevel === "string"
          ? state.thinkingLevel
          : undefined;
      const nativeId =
        typeof state.sessionId === "string" ? state.sessionId : undefined;
      ctx.setMetadata({ model, effort, nativeId });
      ctx.emit({ type: "configuration", model, effort, evidence: "reported" });
      ctx.context.signal.throwIfAborted();
      const accepted = await ctx.request("prompt", { message: spec.prompt });
      if (accepted.disposition !== "started") {
        ctx.complete(
          failed("prompt_not_started", "Pi did not start the submitted prompt."),
        );
        ctx.proc.finish();
      } else ctx.emit({ type: "accepted", nativeId });
    },
    receive(record, ctx) {
      driver = ctx;
      const message = isRecord(record.message) ? record.message : undefined;
      if (record.type === "message_start" && message?.role === "assistant")
        messageOrdinal++;
      if (record.type === "message_end" && message?.role === "assistant") {
        lastMessage = message;
        if (isRecord(message.usage)) {
          messageUsage.set(messageOrdinal, usage(message.usage));
          ctx.emit({ type: "usage", totals: partialUsage() });
        }
      }
      if (record.type === "tool_execution_start") {
        const tool =
          typeof record.toolName === "string" ? record.toolName : "tool";
        ctx.emit({
          type: "progress",
          category: "tool",
          text: tool,
          step: { state: "active", tool },
        });
      }
      if (record.type === "tool_execution_end") {
        const tool =
          typeof record.toolName === "string" ? record.toolName : "tool";
        const state = record.isError === true ? "error" : "done";
        ctx.emit({
          type: "progress",
          category: "tool",
          text: `${tool} · ${state}`,
          step: { state, tool },
        });
      }
      if (record.type === "message_update") {
        const update = isRecord(record.assistantMessageEvent)
          ? record.assistantMessageEvent
          : undefined;
        if (update?.type === "text_delta") {
          const delta = typeof update.delta === "string" ? update.delta : "";
          ctx.emit({
            type: "progress",
            category: "text",
            text: delta,
            delta,
          });
        }
      }
      if (record.type === "agent_settled")
        settling ??= settled().catch(() => {
          ctx.complete(failed("protocol_error", "Pi finalization failed."));
          ctx.proc.finish();
        });
    },
    async abort(ctx) {
      await ctx.request("abort");
      ctx.proc.endInput();
    },
    async settle() {
      if (settling) await settling;
    },
    fallbackUsage: () => partialUsage(),
  };
}

export function runPiProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  return runCliProtocol(spec, context, prepared, createPiProtocol(spec));
}

export function createPiAdapter(env: NodeJS.ProcessEnv = process.env): CliAdapter {
  let profile: AdapterProfile | undefined;
  const probe = async (signal?: AbortSignal) =>
    profile ?? (profile = await probePi(env, signal));
  return {
    probe,
    run: async (spec, context) => {
      try {
        const checked = await probe(context.signal);
        context.signal.throwIfAborted();
        const outsideRange =
          spec.mode === "workspace" &&
          spec.write &&
          !writeVersionSupported("pi", checked.version);
        if (outsideRange && !acceptsUntestedWrite(env))
          return failed(
            "unsupported_cli_version",
            writeGateMessage("pi", checked.version),
          );
        const prepared = await preparePi(spec, env);
        const result = await runPiProtocol(spec, context, prepared);
        return {
          ...result,
          profile: checked,
          ...(outsideRange
            ? {
                warnings: [
                  ...(result.warnings ?? []),
                  `Write ran on pi ${checked.version}, outside the validated range. Allowed by ${UNTESTED_WRITE_ENV}.`,
                ],
              }
            : {}),
        };
      } catch (cause) {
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

export const piDefinition: BackendDefinition = {
  policy: piPolicy,
  createAdapter: createPiAdapter,
};
