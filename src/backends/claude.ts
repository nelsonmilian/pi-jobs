import { checkSelection, diagnostic } from "../cli-support.ts";
import { builtinWriteGate } from "../adapters/write-gate.ts";
import {
  beginNativeInput,
  type DriverProtocol,
} from "../adapters/driver.ts";
import { probeExecutable } from "../adapters/probe.ts";
import { failed, isRecord, textContent, usage } from "../adapters/shared.ts";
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

export const claudePolicy: BackendPolicy = {
  id: "claude",
  label: "Claude Code CLI",
  modes: ["research", "workspace"],
  defaultMode: "research",
  workspaceRead: true,
  workspaceWrite: true,
  supportsExtraWriteRoots: true,
  timeouts: { defaultMs: 600000, maxMs: 3600000 },
  auth: "Claude Code CLI authentication",
  tools:
    "Native WebSearch and WebFetch plus workspace tools with native CLI sandbox/permission controls",
  interface: "stream-json",
  model: "Claude Code model identifier",
  writeGate: builtinWriteGate("claude"),
};

const claudeCapabilities: AdapterProfile["capabilities"] = {
  progress: "events",
  cancellation: "signal",
  modelSelection: true,
  effortSelection: true,
  steer: false,
  resume: false,
};

export async function probeClaude(
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  return probeExecutable({
    backend: "claude",
    executable: "claude",
    helpArgs: ["--help"],
    requiredFlags: [
      "--output-format",
      "--safe-mode",
      "--strict-mcp-config",
      "--permission-prompts",
      "--settings",
      "--permission-mode",
      "--tools",
      "--allowedTools",
      "--add-dir",
      "--mcp-config",
      "--model",
      "--effort",
      "--no-session-persistence",
      "--verbose",
    ],
    capabilities: claudeCapabilities,
    env,
    ...(signal ? { signal } : {}),
  });
}

export async function prepareClaude(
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
    command: "claude",
    buildArgs: ({ workspace, write, readRoots, writeRoots }) => {
      const model = checkSelection(spec.model, "model");
      const reasoning = checkSelection(spec.effort, "effort");
      const claudeTools = [
        "WebSearch",
        "WebFetch",
        ...(workspace ? ["Read", "Glob", "Grep"] : []),
        ...(write ? ["Bash", "Edit", "Write"] : []),
      ].join(",");
      const fileRules = writeRoots.flatMap((root) =>
        ["Edit", "Write"].map((tool) => `${tool}(/${root}/**)`),
      );
      const readOnlyRoots = readRoots.filter(
        (root) =>
          !writeRoots.some((w) => root === w || root.startsWith(w + "/")),
      );
      return [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "dontAsk",
        "--safe-mode",
        "--tools",
        claudeTools,
        "--allowedTools",
        [
          "WebSearch",
          "WebFetch",
          ...(workspace ? ["Read", "Glob", "Grep"] : []),
          ...fileRules,
        ].join(","),
        "--settings",
        JSON.stringify({
          sandbox: {
            enabled: true,
            failIfUnavailable: true,
            autoAllowBashIfSandboxed: true,
            allowUnsandboxedCommands: false,
            excludedCommands: [],
            filesystem: { allowWrite: writeRoots, denyWrite: readOnlyRoots },
          },
          permissions: {
            deny: readOnlyRoots.flatMap((root) =>
              ["Edit", "Write"].map((tool) => `${tool}(/${root}/**)`),
            ),
          },
        }),
        ...readRoots.flatMap((root) => ["--add-dir", root]),
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        ...(model ? ["--model", model] : []),
        ...(reasoning ? ["--effort", reasoning] : []),
        // A persistent agent's turn keeps its session on disk: resume by id, or persist the first turn's new one.
        ...(spec.resume !== undefined ? ["--resume", spec.resume] : []),
        ...(spec.resume !== undefined || spec.persistSession === true
          ? []
          : ["--no-session-persistence"]),
        "--permission-prompts",
        "none",
      ];
    },
  });
}

function firstLine(text: string): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** A tool call's target, from the first path-like field of its input. */
function toolTarget(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  for (const key of [
    "file_path",
    "path",
    "notebook_path",
    "command",
    "pattern",
    "url",
    "query",
    "description",
    "prompt",
  ]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return firstLine(value);
  }
  return undefined;
}

function createClaudeProtocol(): DriverProtocol {
  const tools = new Map<string, { tool: string; target?: string }>();
  return {
    async initialize(ctx) {
      await beginNativeInput(ctx);
    },
    receive(record, ctx) {
      if (record.type === "system" && record.subtype === "init") {
        const model =
          typeof record.model === "string" ? record.model : undefined;
        const nativeId =
          typeof record.session_id === "string"
            ? record.session_id
            : undefined;
        ctx.setMetadata({ model, nativeId });
        ctx.emit({ type: "accepted", nativeId });
        ctx.emit({ type: "configuration", model, evidence: "reported" });
      }
      if (record.type === "assistant") {
        const message = isRecord(record.message) ? record.message : undefined;
        const content = Array.isArray(message?.content)
          ? message.content
          : [];
        const text = textContent(message?.content);
        if (text)
          ctx.emit({
            type: "progress",
            category: "text",
            text,
            delta: text,
            replace: true,
          });
        for (const block of content) {
          if (!isRecord(block) || block.type !== "tool_use") continue;
          const id = typeof block.id === "string" ? block.id : undefined;
          const tool = typeof block.name === "string" ? block.name : "tool";
          const target = toolTarget(block.input);
          if (id) tools.set(id, { tool, ...(target ? { target } : {}) });
          ctx.emit({
            type: "progress",
            category: "tool",
            text: target ? `${tool} ${target}` : tool,
            step: { state: "active", tool, ...(target ? { target } : {}) },
          });
        }
      }
      if (record.type === "user") {
        const message = isRecord(record.message) ? record.message : undefined;
        const content = Array.isArray(message?.content)
          ? message.content
          : [];
        for (const block of content) {
          if (!isRecord(block) || block.type !== "tool_result") continue;
          const id =
            typeof block.tool_use_id === "string"
              ? block.tool_use_id
              : undefined;
          const entry = id ? tools.get(id) : undefined;
          const state = block.is_error === true ? "error" : "done";
          const tool = entry?.tool ?? "tool";
          const target = entry?.target;
          const detail =
            block.is_error === true && typeof block.content === "string"
              ? firstLine(block.content)
              : undefined;
          ctx.emit({
            type: "progress",
            category: "tool",
            text: `${target ? `${tool} ${target}` : tool} · ${detail ?? state}`,
            step: {
              state,
              tool,
              ...(target ? { target } : {}),
              ...(detail ? { detail } : {}),
            },
          });
        }
      }
      if (record.type === "result")
        ctx.complete(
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
    },
    abort(ctx) {
      ctx.proc.signal("SIGINT");
    },
  };
}

export function runClaudeProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  return runNativeProtocol(spec, context, prepared, createClaudeProtocol());
}

export function createClaudeAdapter(
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  return createNativeAdapter({
    backend: "claude",
    env,
    probe: (signal) => probeClaude(env, signal),
    prepare: prepareClaude,
    protocol: () => createClaudeProtocol(),
    writeGate: claudePolicy.writeGate,
  });
}

export const claudeDefinition: BackendDefinition = {
  policy: claudePolicy,
  createAdapter: createClaudeAdapter,
};
