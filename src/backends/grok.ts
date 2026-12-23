import { dirname, join } from "node:path";
import { checkSelection, diagnostic, grokDisallowedTools } from "../cli-support.ts";
import { builtinWriteGate } from "../adapters/write-gate.ts";
import {
  beginNativeInput,
  type DriverProtocol,
} from "../adapters/driver.ts";
import { probeExecutable } from "../adapters/probe.ts";
import { failed, usage } from "../adapters/shared.ts";
import type { Prepared } from "../adapters/prepare.ts";
import type {
  AdapterProfile,
  BackendDefinition,
  BackendPolicy,
  CliAdapter,
  RunContext,
  RunResult,
  RunSpec,
} from "../types.ts";
import {
  createNativeAdapter,
  prepareNative,
  runNativeProtocol,
} from "./native.ts";

export const grokPolicy: BackendPolicy = {
  id: "grok",
  label: "Grok CLI",
  modes: ["research", "workspace"],
  defaultMode: "research",
  workspaceRead: true,
  workspaceWrite: true,
  supportsExtraWriteRoots: false,
  timeouts: { defaultMs: 600000, maxMs: 3600000 },
  auth: "Grok CLI authentication",
  tools:
    "Native web search, X search and URL fetching plus workspace tools with native CLI sandbox/permission controls",
  interface: "streaming-json events",
  model: "Grok CLI model identifier",
  writeGate: builtinWriteGate("grok"),
  researchPromptHint:
    "For X research use the native X tools (x_keyword_search, x_semantic_search, x_user_search, x_thread_fetch); do not substitute site:x.com web search.",
};

const grokCapabilities: AdapterProfile["capabilities"] = {
  progress: "events",
  cancellation: "terminate-only",
  modelSelection: true,
  effortSelection: true,
  steer: false,
  resume: false,
};

export async function probeGrok(
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  return probeExecutable({
    backend: "grok",
    executable: "grok",
    helpArgs: ["--help"],
    requiredFlags: [
      "--output-format",
      "--prompt-file",
      "--no-subagents",
      "--deny",
      "--allow",
      "--sandbox",
      "--permission-mode",
      "--disallowed-tools",
      "--leader-socket",
      "--max-turns",
      "--model",
      "--reasoning-effort",
    ],
    capabilities: grokCapabilities,
    env,
    ...(signal ? { signal } : {}),
  });
}

export async function prepareGrok(
  spec: RunSpec,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Prepared> {
  if (spec.mode !== "workspace" && (spec as { write?: boolean }).write)
    throw Error(
      "invalid_run_spec: only a workspace run may write; pass mode workspace.",
    );
  checkSelection(spec.model, "model");
  checkSelection(spec.effort, "effort");
  return prepareNative(spec, env, {
    command: "grok",
    promptFile: true,
    input: "empty",
    configureEnv(childEnv, { write }) {
      Object.assign(childEnv, {
        GROK_DISABLE_AUTOUPDATER: "1",
        GROK_WEB_FETCH: "1",
        GROK_MEMORY: "0",
        GROK_SUBAGENTS: "0",
        GROK_WRITE_FILE: write ? "1" : "0",
        GROK_WORKFLOWS: "0",
      });
      for (const source of ["CURSOR", "CLAUDE", "CODEX"])
        for (const kind of [
          "SKILLS",
          "RULES",
          "AGENTS",
          "MCPS",
          "HOOKS",
          "SESSIONS",
        ])
          childEnv[`GROK_${source}_${kind}_ENABLED`] = "0";
      delete childEnv.GROK_LOG_FILE;
      delete childEnv.RUST_LOG;
    },
    buildArgs: ({ promptFile, workspace, write }) => {
      const model = checkSelection(spec.model, "model");
      const reasoning = checkSelection(spec.effort, "effort");
      const modelArgs = model ? ["--model", model] : [];
      const reasoningArgs = reasoning
        ? ["--reasoning-effort", reasoning]
        : [];
      return [
        "--prompt-file",
        promptFile,
        "--output-format",
        "streaming-json",
        "--permission-mode",
        "dontAsk",
        "--sandbox",
        write ? "workspace" : "read-only",
        "--leader-socket",
        join(dirname(promptFile), "leader.sock"),
        "--disallowed-tools",
        grokDisallowedTools(workspace, write),
        ...[
          "MCPTool",
          ...(!workspace ? ["Read", "Grep"] : []),
          ...(!write ? ["Bash", "Edit", "Write"] : []),
        ].flatMap((tool) => ["--deny", tool]),
        ...[
          "WebSearch",
          "WebFetch",
          ...(workspace ? ["Read", "Grep"] : []),
          ...(write ? ["Bash", "Edit", "Write"] : []),
        ].flatMap((tool) => ["--allow", tool]),
        ...modelArgs,
        ...reasoningArgs,
        "--no-subagents",
        "--max-turns",
        workspace ? "40" : "8",
        // A persistent agent's turn continues its session by id (grok keeps sessions on disk by default).
        ...(spec.resume !== undefined ? ["--resume", spec.resume] : []),
      ];
    },
  });
}

function grokState(status: string | undefined): "active" | "done" | "error" {
  if (status === "completed") return "done";
  if (status === "failed" || status === "error") return "error";
  return "active";
}

function createGrokProtocol(): DriverProtocol {
  let answer = "";
  const grokTools = new Map<string, { tool: string; target?: string }>();
  return {
    async initialize(ctx) {
      await beginNativeInput(ctx);
    },
    receive(record, ctx) {
      if (record.type === "text" || record.type === "thought") {
        if (typeof record.data === "string" && record.data) {
          if (record.type === "text") answer += record.data;
          ctx.emit({
            type: "progress",
            category: "text",
            text: record.type === "thought" ? "Thinking" : record.data,
            ...(record.type === "text" ? { delta: record.data } : {}),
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
        const target = title && toolName ? title : undefined;
        const tool = toolName ?? title ?? "tool";
        if (id) grokTools.set(id, { tool, ...(target ? { target } : {}) });
        ctx.emit({
          type: "progress",
          category: "tool",
          text: `${label}${status ? ` · ${status}` : ""}`,
          step: {
            state: grokState(status),
            tool,
            ...(target ? { target } : {}),
            ...(status ? { detail: status } : {}),
          },
        });
      } else if (record.type === "tool_call_update") {
        const id =
          typeof record.toolCallId === "string"
            ? record.toolCallId
            : undefined;
        const entry = id ? grokTools.get(id) : undefined;
        const label =
          entry && entry.target
            ? `${entry.target} (${entry.tool})`
            : (entry?.tool ?? "tool");
        const status =
          typeof record.status === "string" ? record.status : "updated";
        ctx.emit({
          type: "progress",
          category: "tool",
          text: `${label} · ${status}`,
          step: {
            state: grokState(status),
            ...(entry ? { tool: entry.tool } : {}),
            ...(entry?.target ? { target: entry.target } : {}),
            detail: status,
          },
        });
      } else if (record.type === "plan") {
        ctx.emit({
          type: "progress",
          category: "status",
          text: "Plan updated",
        });
      } else if (record.type === "max_turns_reached") {
        ctx.emit({
          type: "progress",
          category: "status",
          text: "Max turns reached",
        });
      } else if (
        typeof record.type === "string" &&
        record.type.startsWith("auto_compact")
      ) {
        ctx.emit({
          type: "progress",
          category: "status",
          text: "Compacting context",
        });
      } else if (record.type === "end") {
        const nativeId =
          typeof record.sessionId === "string"
            ? record.sessionId
            : undefined;
        ctx.setMetadata({ nativeId });
        const resultUsage = usage(record.usage, record.total_cost_usd);
        if (record.usage_is_incomplete === true)
          resultUsage.completeness = "interim";
        ctx.complete(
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
        ctx.complete(
          failed("native_failure", diagnostic(JSON.stringify(record))),
        );
      }
    },
  };
}

export function runGrokProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  return runNativeProtocol(spec, context, prepared, createGrokProtocol());
}

export function createGrokAdapter(
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  return createNativeAdapter({
    backend: "grok",
    env,
    probe: (signal) => probeGrok(env, signal),
    prepare: prepareGrok,
    protocol: () => createGrokProtocol(),
    writeGate: grokPolicy.writeGate,
  });
}

export const grokDefinition: BackendDefinition = {
  policy: grokPolicy,
  createAdapter: createGrokAdapter,
};
