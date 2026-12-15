import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import type { ProcessPlan } from "../process.ts";
import { command, checkSelection } from "../cli-support.ts";
import { preparePi } from "../backends/pi.ts";
import { isBuiltinBackend, type BuiltinBackend, type RunSpec } from "../types.ts";
import { executable } from "./probe.ts";

export interface Prepared {
  plan: ProcessPlan;
  input: string;
  cleanup: () => Promise<void>;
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
  if (!isBuiltinBackend(spec.backend))
    throw Error("Configured backend adapters own their CLI preparation.");
  const backend: BuiltinBackend = spec.backend;
  if (backend === "pi") return preparePi(spec, env);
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
    if (backend === "grok") {
      Object.assign(childEnv, {
        GROK_DISABLE_AUTOUPDATER: "1",
        GROK_WEB_FETCH: "1",
        GROK_MEMORY: "0",
        GROK_SUBAGENTS: "0",
        GROK_WRITE_FILE: writes ? "1" : "0",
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
    }
    if (backend === "antigravity")
      childEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    const promptFile = join(cwd, "question.txt");
    if (backend === "grok")
      await writeFile(promptFile, spec.prompt, { mode: 0o600, flag: "wx" });
    return {
      plan: {
        command: executable(backend),
        args: [
          ...command(backend, promptFile, {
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
        backend === "antigravity"
          ? JSON.stringify({
              event: "user",
              message: { content: spec.prompt },
            }) + "\n"
          : backend === "grok"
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
