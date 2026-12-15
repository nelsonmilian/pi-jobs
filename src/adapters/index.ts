import type { BuiltinBackend, CliAdapter } from "../types.ts";
import { createPiAdapter } from "../backends/pi.ts";
import { createCodexAdapter } from "../backends/codex.ts";
import { createClaudeAdapter } from "../backends/claude.ts";
import { createGrokAdapter } from "../backends/grok.ts";
import { createAntigravityAdapter } from "../backends/antigravity.ts";

export function createBuiltinAdapter(
  backend: BuiltinBackend,
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  switch (backend) {
    case "pi":
      return createPiAdapter(env);
    case "codex":
      return createCodexAdapter(env);
    case "claude":
      return createClaudeAdapter(env);
    case "grok":
      return createGrokAdapter(env);
    case "antigravity":
      return createAntigravityAdapter(env);
  }
}
export const createAdapter = createBuiltinAdapter;
export const createAdapters = (): Record<BuiltinBackend, CliAdapter> => ({
  pi: createBuiltinAdapter("pi"),
  codex: createBuiltinAdapter("codex"),
  claude: createBuiltinAdapter("claude"),
  grok: createBuiltinAdapter("grok"),
  antigravity: createBuiltinAdapter("antigravity"),
});
