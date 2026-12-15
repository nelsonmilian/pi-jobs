import { isBackend, type Backend, type JobRequest } from "./types.ts";
import { checkSelection } from "./advisor-support.ts";

/** Executors are distinct from the model providers configured inside Pi. */
export const backendCatalog = [
  {
    id: "pi",
    modes: ["workspace"],
    label: "Pi",
    workspaceRead: true,
    workspaceWrite: true,
    auth: "Pi provider authentication and configured models",
    tools: "Pi read tools; bash/edit/write only with write:true",
    interface: "RPC",
    model: "provider/model-id or an explicitly configured virtual model",
  },
  {
    id: "codex",
    label: "Codex CLI",
    modes: ["research", "workspace"],
    workspaceRead: true,
    workspaceWrite: true,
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
    workspaceRead: true,
    workspaceWrite: true,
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
    workspaceRead: true,
    workspaceWrite: true,
    auth: "Grok CLI authentication",
    tools:
      "Native web search and fetching plus workspace tools with native CLI sandbox/permission controls",
    interface: "JSON result",
    model: "Grok CLI model identifier",
  },
  {
    id: "antigravity",
    label: "Antigravity CLI",
    modes: ["research", "workspace"],
    workspaceRead: true,
    workspaceWrite: true,
    auth: "Antigravity CLI authentication",
    tools:
      "Native URL reading plus workspace tools with native CLI sandbox/permission controls",
    interface: "stream-json",
    model: "Antigravity CLI model identifier",
  },
] as const;
export type BackendDescription = (typeof backendCatalog)[number];
// Compile-time coverage: every Backend must have a catalog description.
export const backendCatalogCoversAll: Exclude<
  Backend,
  (typeof backendCatalog)[number]["id"]
> extends never
  ? true
  : never = true;

export function resolveBackends(values: readonly string[] = ["pi"]): Backend[] {
  if (!values.length || values.length > 5)
    throw Error("Choose between one and five backends.");
  const resolved = values.map((value) =>
    value === "gemini" ? "antigravity" : value,
  );
  if (new Set(resolved).size !== resolved.length)
    throw Error(
      "Choose each backend once; gemini is an alias for antigravity.",
    );
  const checked: Backend[] = [];
  for (const value of resolved) {
    if (!isBackend(value))
      throw Error(
        "Unknown backend; use pi, codex, claude, grok, or antigravity.",
      );
    checked.push(value);
  }
  return checked;
}

/** Validate policy before admission, including direct runtime callers. */
export function normalizeRequest(
  input: JobRequest,
): JobRequest & {
  kind: "worker" | "advisor";
  backends: Backend[];
  mode: "workspace" | "research";
} {
  const request = structuredClone(input);
  // Internal compatibility for existing callers and regression fixtures; the public tool only uses backends.
  const backends = resolveBackends(
    request.backends ??
      (request.kind === "advisor"
        ? (request.providers ?? ["codex", "claude"])
        : ["pi"]),
  );
  const hasPi = backends.includes("pi");
  const needsWorkspace = !!(
    request.write ||
    request.refs?.length ||
    request.writeRoots?.length ||
    request.transcriptPath
  );
  const mode =
    request.mode ?? (hasPi || needsWorkspace ? "workspace" : "research");
  if (mode !== "workspace" && mode !== "research")
    throw Error("Unknown job mode.");
  if (mode === "research" && (hasPi || needsWorkspace))
    throw Error(
      "research mode requires native CLI backends and accepts only task/context, without workspace permissions or references.",
    );
  if (request.write && backends.length !== 1)
    throw Error(
      "Write jobs require exactly one backend; use separate workspaces for parallel writers.",
    );
  if (request.writeRoots?.length && !request.write)
    throw Error("writeRoots requires write:true.");
  if (backends.includes("grok") && request.writeRoots?.length)
    throw Error(
      "Grok native sandbox supports the current workspace only; additional writeRoots are unsupported.",
    );
  for (const field of ["model", "reasoning"] as const) {
    const value = request[field];
    if (value && typeof value === "object")
      for (const key of Object.keys(value))
        if (!isBackend(key) || !backends.includes(key))
          throw Error(
            `${field} map names an unselected backend: ${key}. Use backend names, not Pi model-provider names.`,
          );
    for (const backend of backends) {
      const selected = typeof value === "string" ? value : value?.[backend];
      if (selected === undefined) continue;
      if (backend === "pi" && field === "model") {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:@/+*-]{0,159}$/.test(selected))
          throw Error("Invalid Pi model pattern.");
      } else checkSelection(selected, field);
    }
  }
  return {
    ...request,
    mode,
    kind: mode === "workspace" ? "worker" : "advisor",
    backends,
  };
}
