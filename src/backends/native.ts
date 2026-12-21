import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessPlan } from "../process.ts";
import type { Prepared } from "../adapters/prepare.ts";
import type {
  AdapterProfile,
  Backend,
  BackendWriteGate,
  CliAdapter,
  RunContext,
  RunResult,
  RunSpec,
} from "../types.ts";
import { failed } from "../adapters/shared.ts";
import { runCliProtocol } from "../adapters/driver.ts";
import type { DriverProtocol } from "../adapters/driver.ts";
import {
  acceptsUntestedWrite,
  UNTESTED_WRITE_ENV,
} from "../adapters/write-gate.ts";

export interface NativePrepareContext {
  promptFile: string;
  readRoots: string[];
  writeRoots: string[];
  workspace: boolean;
  write: boolean;
}

export interface NativePrepareOptions {
  command: string;
  buildArgs: (context: NativePrepareContext) => string[];
  configureEnv?: (
    env: NodeJS.ProcessEnv,
    context: { workspace: boolean; write: boolean },
  ) => void;
  promptFile?: boolean;
  input?: "prompt" | "empty" | ((spec: RunSpec) => string);
}

export async function prepareNative(
  spec: RunSpec,
  env: NodeJS.ProcessEnv,
  options: NativePrepareOptions,
): Promise<Prepared> {
  if (spec.mode !== "workspace" && (spec as { write?: boolean }).write)
    throw Error(
      "invalid_run_spec: only a workspace run may write; pass mode workspace.",
    );
  const workspaceSpec = spec.mode === "workspace" ? spec : undefined;
  const workspace = !!workspaceSpec;
  const write = workspaceSpec?.write === true;
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "pi-job-")));
  try {
    const runCwd = workspace ? await realpath(spec.cwd) : cwd;
    const readRoots = workspace
      ? [...new Set([runCwd, ...(workspaceSpec.readRoots ?? [])])]
      : [];
    const writeRoots =
      workspace && write ? (workspaceSpec.writeRoots ?? [runCwd]) : [];
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      ...(spec.env ?? {}),
      PWD: runCwd,
      PI_JOBS_ACTIVE: "1",
    };
    for (const key of [
      "DBUS_SESSION_BUS_ADDRESS",
      "XDG_RUNTIME_DIR",
      "SSH_AUTH_SOCK",
      "DOCKER_HOST",
      "CONTAINER_HOST",
    ])
      delete childEnv[key];
    options.configureEnv?.(childEnv, { workspace, write });
    const promptFile = join(cwd, "question.txt");
    if (options.promptFile)
      await writeFile(promptFile, spec.prompt, { mode: 0o600, flag: "wx" });
    const args = options.buildArgs({
      promptFile,
      readRoots,
      writeRoots,
      workspace,
      write,
    });
    const input =
      typeof options.input === "function"
        ? options.input(spec)
        : options.input === "empty"
          ? ""
          : spec.prompt;
    return {
      plan: {
        command: options.command,
        args,
        cwd: runCwd,
        env: childEnv,
        maxOutputBytes: 8 * 1024 * 1024,
      },
      input,
      cleanup: () => rm(cwd, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(cwd, { recursive: true, force: true });
    throw error;
  }
}

export interface NativeAdapterOptions {
  backend: Backend;
  env: NodeJS.ProcessEnv;
  probe: (signal?: AbortSignal) => Promise<AdapterProfile>;
  prepare: (spec: RunSpec, env: NodeJS.ProcessEnv) => Promise<Prepared>;
  protocol: (spec: RunSpec) => DriverProtocol;
  writeGate?: BackendWriteGate | undefined;
}

export function createNativeAdapter(options: NativeAdapterOptions): CliAdapter {
  let profile: AdapterProfile | undefined;
  const probe = async (signal?: AbortSignal) =>
    profile ?? (profile = await options.probe(signal));
  return {
    probe,
    run: async (spec, context) => {
      try {
        const checked = await probe(context.signal);
        context.signal.throwIfAborted();
        const outsideRange =
          spec.mode === "workspace" &&
          spec.write &&
          !(options.writeGate?.supported(checked.version) ?? false);
        if (
          outsideRange &&
          (!options.writeGate || !acceptsUntestedWrite(options.env))
        )
          return failed(
            "unsupported_cli_version",
            options.writeGate
              ? options.writeGate.message(checked.version)
              : `Workspace writes are not validated for ${options.backend}. Provide and validate a policy.writeGate before enabling writes.`,
          );
        const prepared = await options.prepare(spec, options.env);
        const result = await runCliProtocol(
          spec,
          context,
          prepared,
          options.protocol(spec),
        );
        return {
          ...result,
          profile: checked,
          ...(outsideRange
            ? {
                warnings: [
                  ...(result.warnings ?? []),
                  `Write ran on ${options.backend} ${checked.version}, outside the validated range. Allowed by ${UNTESTED_WRITE_ENV}.`,
                ],
              }
            : {}),
        };
      } catch (cause) {
        if (
          (cause as { code?: string } | undefined)?.code ===
          "unsupported_cli_version"
        )
          return failed("unsupported_cli_version", (cause as Error).message);
        return failed(
          "adapter_setup_failed",
          "CLI capability check or native setup failed. Check installation, authentication and native sandbox support separately; no permissive fallback was used.",
        );
      }
    },
  };
}

export function runNativeProtocol(
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
  protocol: DriverProtocol,
): Promise<RunResult> {
  return runCliProtocol(spec, context, prepared, protocol);
}
