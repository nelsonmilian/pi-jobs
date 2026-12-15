import { preparePi } from "../backends/pi.ts";
import { prepareCodex } from "../backends/codex.ts";
import { prepareClaude } from "../backends/claude.ts";
import { prepareGrok } from "../backends/grok.ts";
import { prepareAntigravity } from "../backends/antigravity.ts";
import type { ProcessPlan } from "../process.ts";
import { isBuiltinBackend, type BuiltinBackend, type RunSpec } from "../types.ts";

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
  if (!isBuiltinBackend(spec.backend))
    throw Error("Configured backend adapters own their CLI preparation.");
  const backend: BuiltinBackend = spec.backend;
  switch (backend) {
    case "pi":
      return preparePi(spec, env);
    case "codex":
      return prepareCodex(spec, env);
    case "claude":
      return prepareClaude(spec, env);
    case "grok":
      return prepareGrok(spec, env);
    case "antigravity":
      return prepareAntigravity(spec, env);
  }
}
