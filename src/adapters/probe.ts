import { tmpdir } from "node:os";
import { join } from "node:path";
import { supervise } from "../process.ts";
import { command } from "../advisor-support.mjs";
import type { AdapterProfile, Backend } from "../types.ts";
import { failed } from "./shared.ts";

export const executable = (backend: Backend) =>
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

