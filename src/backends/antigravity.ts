import { checkSelection, diagnostic } from "../cli-support.ts";
import { builtinWriteGate } from "../adapters/write-gate.ts";
import {
  beginNativeInput,
  type DriverProtocol,
} from "../adapters/driver.ts";
import { probeExecutable } from "../adapters/probe.ts";
import { failed, isRecord, usage } from "../adapters/shared.ts";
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
  timeouts: { defaultMs: 180000, maxMs: 300000 },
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
      ];
    },
  });
}

function firstLine(text: string): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** A tool step as one line: the tool, its target, and the outcome when the step ends. */
function toolLabel(update: Record<string, unknown> | undefined): string {
  const info = isRecord(update?.tool_info) ? update.tool_info : undefined;
  const name =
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
  return target ? `${name} ${firstLine(target)}` : name;
}

function createAntigravityProtocol(): DriverProtocol {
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
        if (stepType === "tool") {
          const info = isRecord(update?.tool_info)
            ? update.tool_info
            : undefined;
          const error = isRecord(info?.error) ? info.error : undefined;
          const label = toolLabel(update);
          const detail =
            state === "ERROR"
              ? `error: ${firstLine(
                  typeof error?.message === "string" ? error.message : "",
                )}`
              : state === "DONE"
                ? (firstLine(
                    typeof info?.output === "string" ? info.output : "",
                  ) || "done")
                : undefined;
          ctx.emit({
            type: "progress",
            category: "tool",
            text: detail ? `${label} · ${detail}` : label,
          });
          return;
        }
        if (stepType === "agent_response") {
          if (state === "ACTIVE")
            ctx.emit({
              type: "progress",
              category: "text",
              text:
                typeof update?.text_delta === "string"
                  ? update.text_delta
                  : "Generating response",
            });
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
