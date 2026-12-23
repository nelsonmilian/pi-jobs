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

export const codexPolicy: BackendPolicy = {
  id: "codex",
  label: "Codex CLI",
  modes: ["research", "workspace"],
  defaultMode: "research",
  workspaceRead: true,
  workspaceWrite: true,
  supportsExtraWriteRoots: true,
  timeouts: { defaultMs: 600000, maxMs: 3600000 },
  auth: "Codex CLI authentication",
  tools:
    "Native web research plus workspace tools with native CLI sandbox/permission controls",
  interface: "exec JSON events",
  model: "Codex CLI model identifier",
  writeGate: builtinWriteGate("codex"),
};

const codexCapabilities: AdapterProfile["capabilities"] = {
  progress: "events",
  cancellation: "terminate-only",
  modelSelection: true,
  effortSelection: true,
  steer: false,
  resume: false,
};

export async function probeCodex(
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  return probeExecutable({
    backend: "codex",
    executable: "codex",
    helpArgs: ["exec", "--help"],
    requiredFlags: [
      "--json",
      "--sandbox",
      "--ephemeral",
      "--add-dir",
      "--disable",
      "--ignore-user-config",
      "--skip-git-repo-check",
      "--color",
      "--model",
      "--config",
    ],
    capabilities: codexCapabilities,
    env,
    ...(signal ? { signal } : {}),
  });
}

export async function prepareCodex(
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
    command: "codex",
    buildArgs: ({ workspace, write, writeRoots }) => {
      const model = checkSelection(spec.model, "model");
      const reasoning = checkSelection(spec.effort, "effort");
      const resume = spec.resume;
      const persist = resume !== undefined || spec.persistSession === true;
      // `codex exec resume` takes no --sandbox/--add-dir/--color: the sandbox and extra roots travel as config.
      return [
        "exec",
        ...(resume !== undefined ? ["resume", resume] : []),
        "--json",
        ...(model ? ["-m", model] : []),
        ...(reasoning
          ? ["-c", `model_reasoning_effort="${reasoning}"`]
          : []),
        ...(resume !== undefined
          ? [
              "-c",
              `sandbox_mode="${write ? "workspace-write" : "read-only"}"`,
              ...(writeRoots.length
                ? [
                    "-c",
                    `sandbox_workspace_write.writable_roots=${JSON.stringify(writeRoots)}`,
                  ]
                : []),
            ]
          : [
              "--sandbox",
              write ? "workspace-write" : "read-only",
              ...writeRoots.flatMap((root) => ["--add-dir", root]),
            ]),
        "--ignore-user-config",
        ...(!workspace ? ["--disable", "shell_tool"] : []),
        "--disable",
        "hooks",
        "--disable",
        "multi_agent",
        "--disable",
        "apps",
        "-c",
        'web_search="live"',
        "-c",
        'approval_policy="never"',
        ...(persist ? [] : ["--ephemeral"]),
        "--skip-git-repo-check",
        ...(resume !== undefined ? [] : ["--color", "never"]),
        "-",
      ];
    },
  });
}

function createCodexProtocol(): DriverProtocol {
  let answer = "";
  return {
    async initialize(ctx) {
      await beginNativeInput(ctx);
    },
    receive(record, ctx) {
      if (record.type === "thread.started") {
        const nativeId =
          typeof record.thread_id === "string" ? record.thread_id : undefined;
        ctx.setMetadata({ nativeId });
        ctx.emit({ type: "accepted", nativeId });
      }
      if (record.type === "item.completed") {
        const item = isRecord(record.item) ? record.item : undefined;
        const itemType =
          typeof item?.type === "string" ? item.type : undefined;
        if (itemType === "agent_message" && typeof item?.text === "string")
          answer = item.text;
        ctx.emit({
          type: "progress",
          category: itemType === "agent_message" ? "text" : "tool",
          text:
            itemType === "agent_message"
              ? answer
              : (itemType ?? "item"),
          ...(itemType === "agent_message"
            ? { delta: answer, replace: true }
            : {
                step: {
                  state: "done" as const,
                  tool: itemType ?? "item",
                },
              }),
          nativeItemId:
            typeof item?.id === "string" ? item.id : undefined,
        });
      }
      if (record.type === "turn.completed")
        ctx.complete(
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
        ctx.complete(
          failed("native_failure", diagnostic(JSON.stringify(record))),
        );
    },
  };
}

export function runCodexProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  return runNativeProtocol(spec, context, prepared, createCodexProtocol());
}

export function createCodexAdapter(
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  return createNativeAdapter({
    backend: "codex",
    env,
    probe: (signal) => probeCodex(env, signal),
    prepare: prepareCodex,
    protocol: () => createCodexProtocol(),
    writeGate: codexPolicy.writeGate,
  });
}

export const codexDefinition: BackendDefinition = {
  policy: codexPolicy,
  createAdapter: createCodexAdapter,
};
