import type { BuiltinBackend, RunContext, RunResult, RunSpec } from "../types.ts";
import type { Prepared } from "./prepare.ts";
import { runPiProtocol } from "../backends/pi.ts";
import { runCodexProtocol } from "../backends/codex.ts";
import { runClaudeProtocol } from "../backends/claude.ts";
import { runGrokProtocol } from "../backends/grok.ts";
import { runAntigravityProtocol } from "../backends/antigravity.ts";

export async function runProtocol(
  backend: BuiltinBackend,
  spec: RunSpec,
  context: RunContext,
  prepared: Prepared,
): Promise<RunResult> {
  switch (backend) {
    case "pi":
      return runPiProtocol(spec, context, prepared);
    case "codex":
      return runCodexProtocol(spec, context, prepared);
    case "claude":
      return runClaudeProtocol(spec, context, prepared);
    case "grok":
      return runGrokProtocol(spec, context, prepared);
    case "antigravity":
      return runAntigravityProtocol(spec, context, prepared);
  }
}
