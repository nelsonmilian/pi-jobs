import { checkSelection } from "./cli-support.ts";
import { builtinPolicies } from "./builtins.ts";
import { isValidAgentName, isValidSessionId } from "./agents.ts";
import {
  createDefaultRegistry,
  type BackendRegistry,
} from "./registry.ts";
import {
  isValidBackendId,
  type Backend,
  type BackendPolicy,
  type JobRequest,
  type NotifyMode,
  type ResultFormat,
} from "./types.ts";

/** Env names that can hijack the spawned CLI's binary resolution, loaders, or job controls. */
const UNSAFE_ENV_KEYS = new Set([
  "PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_AUDIT",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "BASH_ENV",
  "ENV",
  "IFS",
  "SHELLOPTS",
  "BASHOPTS",
  "PS4",
  "PROMPT_COMMAND",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "GIT_SSH_COMMAND",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "PI_CODING_AGENT_DIR",
]);
const UNSAFE_ENV_PREFIXES = ["LD_", "DYLD_", "PI_JOBS_", "BASH_FUNC_"];

/** Built-in executor metadata, kept as a public compatibility export. */
export const backendCatalog = builtinPolicies;
export type BackendDescription = BackendPolicy;

export function resolveBackends(
  values: readonly string[] = ["pi"],
  registry: BackendRegistry = createDefaultRegistry(),
): Backend[] {
  return registry.resolve(values);
}

/** Validate policy before admission, including direct runtime callers. */
export function normalizeRequest(
  input: JobRequest,
  registry: BackendRegistry = createDefaultRegistry(),
): JobRequest & { backends: Backend[]; mode: "workspace" | "research" } {
  const request = structuredClone(input);
  const defaults = registry.defaults ?? {};
  if (request.backends === undefined && defaults.backends !== undefined)
    request.backends = [...defaults.backends];
  if (request.mode === undefined && defaults.mode !== undefined)
    request.mode = defaults.mode;
  if (request.notify === undefined && defaults.notify !== undefined)
    request.notify = defaults.notify;
  if (request.timeoutMs === undefined && defaults.timeoutMs !== undefined)
    request.timeoutMs = defaults.timeoutMs;
  if (request.idleTimeoutMs === undefined && defaults.idleTimeoutMs !== undefined)
    request.idleTimeoutMs = defaults.idleTimeoutMs;
  if (request.budgetUsd === undefined && defaults.budgetUsd !== undefined)
    request.budgetUsd = defaults.budgetUsd;
  if (request.maxSteps === undefined && defaults.maxSteps !== undefined)
    request.maxSteps = defaults.maxSteps;
  if (request.tags === undefined && defaults.tags !== undefined)
    request.tags = [...defaults.tags];
  if (request.agent !== undefined) {
    if (!isValidAgentName(request.agent))
      throw Error("Invalid agent name.");
    if (request.fallbacks?.length)
      throw Error("An agent turn cannot use fallback backends.");
  }
  if (request.resume !== undefined && !isValidSessionId(request.resume))
    throw Error("Invalid resume session id.");
  if (
    request.persistSession !== undefined &&
    typeof request.persistSession !== "boolean"
  )
    throw Error("persistSession must be a boolean.");
  const backends = resolveBackends(request.backends ?? ["pi"], registry);
  if (request.agent !== undefined && backends.length !== 1)
    throw Error("An agent turn runs on exactly one backend.");
  const policies = backends.map((id) => {
    const definition = registry.get(id);
    if (!definition) throw Error(`Backend ${id} is unavailable.`);
    return definition.policy;
  });
  const needsWorkspace = !!(
    request.write ||
    request.refs?.length ||
    request.writeRoots?.length ||
    request.transcriptPath
  );
  const mode =
    request.mode ??
    (needsWorkspace || policies.some((policy) => policy.defaultMode === "workspace")
      ? "workspace"
      : "research");
  if (mode !== "workspace" && mode !== "research")
    throw Error("Unknown job mode.");
  for (const policy of policies)
    if (!policy.modes.includes(mode))
      throw Error(`${policy.id} does not support ${mode} mode.`);
  if (mode === "research" && needsWorkspace)
    throw Error(
      "research mode accepts only task/context, without workspace permissions or references.",
    );
  if (mode === "workspace") {
    for (const policy of policies) {
      if (!policy.workspaceRead)
        throw Error(`${policy.id} does not support workspace read access.`);
      if (request.write && !policy.workspaceWrite)
        throw Error(`${policy.id} does not support workspace writes.`);
    }
  }
  if (request.write && backends.length !== 1)
    throw Error(
      "Write jobs require exactly one backend; use separate workspaces for parallel writers.",
    );
  let fallbacks: Backend[] | undefined;
  if (request.fallbacks?.length) {
    if (request.fallbacks.length > 5)
      throw Error("Choose at most five fallback backends.");
    fallbacks = registry.resolve(request.fallbacks);
    for (const id of fallbacks) {
      if (backends.includes(id))
        throw Error(`Fallback backend ${id} is already a primary backend.`);
      const policy = registry.get(id)!.policy;
      if (!policy.modes.includes(mode))
        throw Error(`${id} does not support ${mode} mode.`);
      if (mode === "workspace" && request.write && !policy.workspaceWrite)
        throw Error(`${id} does not support workspace writes.`);
      if (request.writeRoots?.length && !policy.supportsExtraWriteRoots)
        throw Error(
          `${id} native sandbox supports the current workspace only; additional writeRoots are unsupported.`,
        );
    }
    request.fallbacks = fallbacks;
  }
  if (request.writeRoots?.length && !request.write)
    throw Error("writeRoots requires write:true.");
  if (request.writeRoots?.length) {
    for (const policy of policies)
      if (!policy.supportsExtraWriteRoots)
        throw Error(
          `${policy.id} native sandbox supports the current workspace only; additional writeRoots are unsupported.`,
        );
  }
  if (request.tags !== undefined) {
    if (!Array.isArray(request.tags) || request.tags.length > 8)
      throw Error("tags must be an array of at most 8 labels.");
    const tags = [
      ...new Set(
        request.tags.map((tag) => {
          if (typeof tag !== "string") throw Error("Each tag must be a string.");
          const trimmed = tag.trim();
          if (!trimmed || trimmed.length > 32)
            throw Error("Each tag must be 1 to 32 characters.");
          if (!/^[A-Za-z0-9][A-Za-z0-9 ._:/+-]{0,31}$/.test(trimmed))
            throw Error(`Invalid tag: ${trimmed}`);
          return trimmed;
        }),
      ),
    ];
    request.tags = tags;
  }
  if (request.dependsOn !== undefined) {
    if (!Array.isArray(request.dependsOn) || request.dependsOn.length > 8)
      throw Error("dependsOn must be an array of at most 8 job ids.");
    const ids = [...new Set(request.dependsOn)];
    for (const id of ids)
      if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id.trim()))
        throw Error(`Invalid dependency job id: ${String(id)}`);
    request.dependsOn = ids.map((id) => id.trim());
  }
  if (request.budgetUsd !== undefined) {
    if (typeof request.budgetUsd !== "number" || !Number.isFinite(request.budgetUsd) || request.budgetUsd <= 0 || request.budgetUsd > 10000)
      throw Error("budgetUsd must be a positive number up to 10000.");
  }
  if (request.maxSteps !== undefined) {
    if (!Number.isInteger(request.maxSteps) || request.maxSteps < 1 || request.maxSteps > 1000)
      throw Error("maxSteps must be an integer between 1 and 1000.");
  }
  if (request.idleTimeoutMs !== undefined) {
    if (!Number.isInteger(request.idleTimeoutMs) || request.idleTimeoutMs < 100 || request.idleTimeoutMs > 3600000)
      throw Error("idleTimeoutMs must be an integer between 100 and 3600000.");
  }
  if (request.env !== undefined) {
    if (typeof request.env !== "object" || request.env === null || Array.isArray(request.env))
      throw Error("env must be an object of string values.");
    const entries = Object.entries(request.env);
    if (entries.length > 32) throw Error("env accepts at most 32 variables.");
    for (const [key, value] of entries) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || UNSAFE_ENV_KEYS.has(key) || UNSAFE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)))
        throw Error(`Invalid env variable name: ${key}`);
      if (typeof value !== "string" || value.length > 8192)
        throw Error(`Invalid env value for ${key}.`);
    }
  }
  if (request.branch !== undefined) {
    if (typeof request.branch !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(request.branch) || request.branch.includes("..") || request.branch.endsWith("/") || request.branch.endsWith(".lock"))
      throw Error("branch must be a valid git branch name.");
    request.worktree = true;
  }
  if (request.worktree) {
    if (mode !== "workspace" || !request.write)
      throw Error("worktree requires a workspace write job (write:true).");
  }
  if (request.format !== undefined && request.format !== "text" && request.format !== "json")
    throw Error("format must be text or json.");
  if (request.resultSchema !== undefined) {
    if (typeof request.resultSchema !== "object" || request.resultSchema === null || Array.isArray(request.resultSchema))
      throw Error("resultSchema must be a JSON Schema object.");
    if (JSON.stringify(request.resultSchema).length > 8000)
      throw Error("resultSchema is too large (8000 characters maximum).");
    request.format = "json";
  }
  if (request.format === "json" && request.resultSchema === undefined)
    request.resultSchema = { type: "object" };
  for (const field of ["model", "reasoning"] as const) {
    const value = request[field];
    if (value && typeof value === "object")
      for (const key of Object.keys(value))
        if (!isValidBackendId(key) || !backends.includes(key))
          throw Error(
            `${field} map names an unselected backend: ${key}. Use backend names, not Pi model-provider names.`,
          );
    for (const backend of backends) {
      const selected = typeof value === "string" ? value : value?.[backend];
      if (selected === undefined) continue;
      const policy = registry.get(backend)!.policy;
      if (field === "model" && policy.validateModel)
        policy.validateModel(selected);
      else checkSelection(selected, field);
    }
  }
  return { ...request, mode, backends };
}
