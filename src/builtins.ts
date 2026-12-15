import type {
  BackendDefinition,
  BackendPolicy,
  BuiltinBackend,
} from "./types.ts";
import { BUILTIN_BACKEND_IDS } from "./types.ts";
import { createBuiltinAdapter } from "./adapters/index.ts";
import { piDefinition, piPolicy } from "./backends/pi.ts";

const nativePolicies = [
  {
    id: "codex",
    label: "Codex CLI",
    modes: ["research", "workspace"],
    defaultMode: "research",
    workspaceRead: true,
    workspaceWrite: true,
    supportsExtraWriteRoots: true,
    timeouts: { defaultMs: 180000, maxMs: 300000 },
    auth: "Codex CLI authentication",
    tools:
      "Native web research plus workspace tools with native CLI sandbox/permission controls",
    interface: "exec JSON events",
    model: "Codex CLI model identifier",
  },
  {
    id: "claude",
    label: "Claude Code CLI",
    modes: ["research", "workspace"],
    defaultMode: "research",
    workspaceRead: true,
    workspaceWrite: true,
    supportsExtraWriteRoots: true,
    timeouts: { defaultMs: 180000, maxMs: 300000 },
    auth: "Claude Code CLI authentication",
    tools:
      "Native WebSearch and WebFetch plus workspace tools with native CLI sandbox/permission controls",
    interface: "stream-json",
    model: "Claude Code model identifier",
  },
  {
    id: "grok",
    label: "Grok CLI",
    modes: ["research", "workspace"],
    defaultMode: "research",
    workspaceRead: true,
    workspaceWrite: true,
    supportsExtraWriteRoots: false,
    timeouts: { defaultMs: 180000, maxMs: 300000 },
    auth: "Grok CLI authentication",
    tools:
      "Native web search and fetching plus workspace tools with native CLI sandbox/permission controls",
    interface: "streaming-json events",
    model: "Grok CLI model identifier",
    researchPromptHint:
      "For X research use native XSearch; do not substitute site:x.com web search.",
  },
  {
    id: "antigravity",
    label: "Antigravity CLI",
    aliases: ["gemini"],
    modes: ["research", "workspace"],
    defaultMode: "research",
    workspaceRead: true,
    workspaceWrite: true,
    supportsExtraWriteRoots: true,
    timeouts: { defaultMs: 180000, maxMs: 300000 },
    auth: "Antigravity CLI authentication",
    tools:
      "Native URL reading plus workspace tools with native CLI sandbox/permission controls",
    interface: "stream-json",
    model: "Antigravity CLI model identifier",
  },
] as const satisfies readonly BackendPolicy[];

export const builtinPolicies = [piPolicy, ...nativePolicies] as const;

export const backendCatalog = builtinPolicies;

export const builtinDefinitions: readonly BackendDefinition[] = [
  piDefinition,
  ...nativePolicies.map((policy) => ({
    policy,
    createAdapter: (env: NodeJS.ProcessEnv) =>
      createBuiltinAdapter(policy.id as BuiltinBackend, env),
  })),
];

export const builtinBackendIds = BUILTIN_BACKEND_IDS;
