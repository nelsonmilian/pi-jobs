import { tmpdir } from "node:os";
import { supervise } from "../process.ts";
import type { AdapterProfile, Backend, BuiltinBackend } from "../types.ts";

export const executable = (backend: BuiltinBackend) =>
  backend === "antigravity" ? "agy" : backend;
const capabilities = (
  backend: BuiltinBackend,
): AdapterProfile["capabilities"] => ({
  progress: "events",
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

export interface ProbeExecutableOptions {
  backend: Backend;
  executable: string;
  helpArgs?: readonly string[];
  requiredFlags: readonly string[];
  capabilities: AdapterProfile["capabilities"];
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export async function probeExecutable(
  options: ProbeExecutableOptions,
): Promise<AdapterProfile> {
  const env = options.env ?? process.env;
  const capture = async (args: readonly string[]) => {
    options.signal?.throwIfAborted();
    let output = "";
    const proc = supervise(
      {
        command: options.executable,
        args: [...args],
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
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const timer = setTimeout(abort, 5000);
    const result = await proc.closed;
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    options.signal?.throwIfAborted();
    if (result.error || result.code !== 0 || !result.cleanupConfirmed)
      throw Error(
        "CLI capability probe failed. Check installation separately.",
      );
    return output + result.stderr;
  };
  const version = await capture(["--version"]);
  const help = await capture(options.helpArgs ?? ["--help"]);
  const missing = options.requiredFlags.filter(
    (flag) => !help.includes(flag),
  );
  if (missing.length)
    throw Object.assign(
      Error(
        `unsupported_cli_version: ${options.backend} does not advertise ${missing.join(", ")}.`,
      ),
      { code: "unsupported_cli_version", missing },
    );
  return {
    backend: options.backend,
    version: version.trim().slice(0, 120),
    executable: options.executable,
    capabilities: options.capabilities,
  };
}

/** Probes run no model turn and never receive task text. Cached by adapter instance. */
export async function probeCLI(
  backend: BuiltinBackend,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<AdapterProfile> {
  const required: Record<BuiltinBackend, string[]> = {
    pi: [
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
    ],
    codex: [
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
    claude: [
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
    grok: [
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
    antigravity: [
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
  };
  return probeExecutable({
    backend,
    executable: executable(backend),
    helpArgs: backend === "codex" ? ["exec", "--help"] : ["--help"],
    requiredFlags: required[backend],
    capabilities: capabilities(backend),
    env,
    ...(signal ? { signal } : {}),
  });
}
