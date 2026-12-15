import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import type { ProcessPlan } from "../process.ts";
import { command, checkSelection } from "../advisor-support.ts";
import type { RunSpec } from "../types.ts";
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
