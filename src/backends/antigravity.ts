import { checkSelection, diagnostic } from "../cli-support.ts";
import { builtinWriteGate } from "../adapters/write-gate.ts";
import {
  beginNativeInput,
  type DriverContext,
  type DriverProtocol,
} from "../adapters/driver.ts";
import { probeExecutable } from "../adapters/probe.ts";
import { failed, isRecord, number, usage } from "../adapters/shared.ts";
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

const agySettings = JSON.stringify({
  toolPermission: "request-review",
  enableTerminalSandbox: true,
  agentMode: "",
  permissions: {
    allow: ["read_url(*)"],
    deny: [
      "read_file(*)",
      "write_file(*)",
      "command(*)",
      "unsandboxed(*)",
      "mcp(*)",
      "execute_url(*)",
    ],
  },
});

export const antigravityPolicy: BackendPolicy = {
  id: "antigravity",
  label: "Antigravity CLI",
  aliases: ["gemini"],
  modes: ["research", "workspace"],
  defaultMode: "research",
  workspaceRead: true,
  workspaceWrite: true,
  supportsExtraWriteRoots: true,
  timeouts: { defaultMs: 600000, maxMs: 3600000 },
  auth: "Antigravity CLI authentication",
  tools:
    "Native URL reading plus workspace tools with native CLI sandbox/permission controls",
  interface: "stream-json",
  model: "Antigravity CLI model identifier",
  writeGate: builtinWriteGate("antigravity"),
};

const antigravityCapabilities: AdapterProfile["capabilities"] = {
  progress: "events",
  cancellation: "terminate-only",
  modelSelection: true,
  effortSelection: true,
  steer: false,
  resume: false,
};

export async function probeAntigravity(
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  return probeExecutable({
    backend: "antigravity",
    executable: "agy",
    helpArgs: ["--help"],
    requiredFlags: [
      // Keep a job's turn owned by its process: attached to the shared CLI server, a
      // stopped job's turn would keep running there after the process is killed.
      "--no-server",
      "--input-format",
      "--output-format",
      "--model",
      "--effort",
      "--sandbox",
      "--settings",
      "--add-dir",
      "--disable-slash-commands",
    ],
    capabilities: antigravityCapabilities,
    env,
    ...(signal ? { signal } : {}),
  });
}

export async function prepareAntigravity(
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
    command: "agy",
    input: (current) =>
      JSON.stringify({
        event: "user",
        message: { content: current.prompt },
      }) + "\n",
    configureEnv(childEnv) {
      childEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    },
    buildArgs: ({ workspace, write, readRoots, writeRoots }) => {
      const model = checkSelection(spec.model, "model");
      const reasoning = checkSelection(spec.effort, "effort");
      const modelArgs = model ? ["--model", model] : [];
      const readOnlyRoots = readRoots.filter(
        (root) =>
          !writeRoots.some((w) => root === w || root.startsWith(w + "/")),
      );
      return [
        "--no-server",
        "--sandbox",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        workspace
          ? JSON.stringify({
              toolPermission: write ? "proceed-in-sandbox" : "request-review",
              enableTerminalSandbox: true,
              agentMode: "",
              permissions: {
                allow: [
                  "read_url(*)",
                  ...readRoots.map((root) => `read_file(${root})`),
                  ...writeRoots.map((root) => `write_file(${root})`),
                ],
                deny: [
                  ...readOnlyRoots.map((root) => `write_file(${root})`),
                  "unsandboxed(*)",
                  "mcp(*)",
                  "execute_url(*)",
                  ...(!write ? ["write_file(*)", "command(*)"] : []),
                ],
              },
            })
          : agySettings,
        ...readRoots.flatMap((root) => ["--add-dir", root]),
        "--disable-slash-commands",
        ...modelArgs,
        ...(reasoning ? ["--effort", reasoning] : []),
        // A persistent agent's turn continues its conversation by id (agy keeps conversations by default).
        ...(spec.resume !== undefined ? ["--conversation", spec.resume] : []),
      ];
    },
  });
}

function firstLine(text: string): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** A tool step's tool and target, as the timeline shows them. */
function toolTarget(update: Record<string, unknown> | undefined): {
  tool: string;
  target?: string;
} {
  const info = isRecord(update?.tool_info) ? update.tool_info : undefined;
  const tool =
    typeof update?.tool_name === "string"
      ? update.tool_name
      : typeof info?.name === "string"
        ? info.name
        : "tool";
  const params = isRecord(info?.parameters) ? info.parameters : undefined;
  const target =
    typeof params?.Path === "string"
      ? params.Path
      : typeof params?.CommandLine === "string"
        ? params.CommandLine
        : typeof params?.path === "string"
          ? params.path
          : typeof params?.Command === "string"
            ? params.Command
            : undefined;
  return target === undefined ? { tool } : { tool, target: firstLine(target) };
}

function createAntigravityProtocol(): DriverProtocol {
  // Antigravity reports per-step usage; the totals are the sum of each step's last report.
  const stepUsage = new Map<
    number,
    { input: number; output: number; cacheRead: number }
  >();
  let stepsSeen = 0;
  const recordUsage = (
    update: Record<string, unknown> | undefined,
    ctx: DriverContext,
  ) => {
    if (update?.state !== "DONE" || !isRecord(update.usage)) return;
    const raw = update.usage;
    const index =
      typeof update.step_index === "number" ? update.step_index : stepsSeen++;
    stepUsage.set(index, {
      input: number(raw.input_tokens) ?? 0,
      output: number(raw.output_tokens) ?? 0,
      cacheRead: number(raw.cache_read_tokens) ?? 0,
    });
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    for (const entry of stepUsage.values()) {
      inputTokens += entry.input;
      outputTokens += entry.output;
      cacheReadTokens += entry.cacheRead;
    }
    if (inputTokens + outputTokens + cacheReadTokens > 0)
      ctx.emit({
        type: "usage",
        totals: {
          inputTokens,
          outputTokens,
          cacheReadTokens,
          completeness: "interim",
        },
      });
  };
  return {
    async initialize(ctx) {
      await beginNativeInput(ctx);
    },
    receive(record, ctx) {
      if (record.event === "init") {
        const init = isRecord(record.init) ? record.init : undefined;
        const model =
          typeof init?.model === "string"
            ? init.model
            : typeof record.model === "string"
              ? record.model
              : undefined;
        const nativeId =
          typeof init?.session_id === "string"
            ? init.session_id
            : typeof record.session_id === "string"
              ? record.session_id
              : undefined;
        ctx.setMetadata({ model, nativeId });
        ctx.emit({ type: "accepted", nativeId });
      }
      if (record.event === "step_update") {
        const update = isRecord(record.step_update)
          ? record.step_update
          : undefined;
        const stepType =
          typeof update?.step_type === "string" ? update.step_type : undefined;
        const state =
          typeof update?.state === "string" ? update.state : undefined;
        recordUsage(update, ctx);
        if (stepType === "tool") {
          const info = isRecord(update?.tool_info)
            ? update.tool_info
            : undefined;
          const error = isRecord(info?.error) ? info.error : undefined;
          const { tool, target } = toolTarget(update);
          const label = target ? `${tool} ${target}` : tool;
          const durationSeconds = number(update?.duration_seconds);
          const durationMs =
            durationSeconds === undefined
              ? undefined
              : Math.round(durationSeconds * 1000);
          const stepState =
            state === "ERROR" ? "error" : state === "DONE" ? "done" : "active";
          const detail =
            stepState === "error"
              ? `error: ${firstLine(
                  typeof error?.message === "string" ? error.message : "",
                )}`
              : stepState === "done"
                ? firstLine(
                    typeof info?.output === "string" ? info.output : "",
                  ) || "done"
                : undefined;
          ctx.emit({
            type: "progress",
            category: "tool",
            text: detail ? `${label} · ${detail}` : label,
            step: {
              state: stepState,
              tool,
              ...(target === undefined ? {} : { target }),
              ...(detail === undefined ? {} : { detail }),
              ...(durationMs === undefined ? {} : { durationMs }),
            },
          });
          return;
        }
        if (stepType === "agent_response") {
          if (state === "ACTIVE") {
            const delta =
              typeof update?.text_delta === "string"
                ? update.text_delta
                : "";
            ctx.emit({
              type: "progress",
              category: "text",
              text: delta || "Generating response",
              delta,
            });
          }
          return;
        }
        if (stepType && stepType !== "user_input")
          ctx.emit({
            type: "progress",
            category: "status",
            text: `${stepType}${state ? ` · ${state.toLowerCase()}` : ""}`,
          });
      }
      if (record.event === "result") {
        const result = isRecord(record.result) ? record.result : undefined;
        ctx.complete(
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
    },
  };
}

export function runAntigravityProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  return runNativeProtocol(spec, context, prepared, createAntigravityProtocol());
}

export function createAntigravityAdapter(
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  return createNativeAdapter({
    backend: "antigravity",
    env,
    probe: (signal) => probeAntigravity(env, signal),
    prepare: prepareAntigravity,
    protocol: () => createAntigravityProtocol(),
    writeGate: antigravityPolicy.writeGate,
  });
}

export const antigravityDefinition: BackendDefinition = {
  policy: antigravityPolicy,
  createAdapter: createAntigravityAdapter,
};
