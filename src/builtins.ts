import type { BackendDefinition, BackendPolicy } from "./types.ts";
import { BUILTIN_BACKEND_IDS } from "./types.ts";
import { piDefinition, piPolicy } from "./backends/pi.ts";
import { codexDefinition, codexPolicy } from "./backends/codex.ts";
import { claudeDefinition, claudePolicy } from "./backends/claude.ts";
import { grokDefinition, grokPolicy } from "./backends/grok.ts";
import {
  antigravityDefinition,
  antigravityPolicy,
} from "./backends/antigravity.ts";

export const builtinPolicies = [
  piPolicy,
  codexPolicy,
  claudePolicy,
  grokPolicy,
  antigravityPolicy,
] as const satisfies readonly BackendPolicy[];

export const backendCatalog = builtinPolicies;

export const builtinDefinitions: readonly BackendDefinition[] = [
  piDefinition,
  codexDefinition,
  claudeDefinition,
  grokDefinition,
  antigravityDefinition,
];

export const builtinBackendIds = BUILTIN_BACKEND_IDS;
