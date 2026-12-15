import { checkSelection } from "./cli-support.ts";
import { builtinPolicies } from "./builtins.ts";
import {
  createDefaultRegistry,
  type BackendRegistry,
} from "./registry.ts";
import {
  isValidBackendId,
  type Backend,
  type BackendPolicy,
  type JobRequest,
} from "./types.ts";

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
  const backends = resolveBackends(request.backends ?? ["pi"], registry);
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
  if (request.writeRoots?.length && !request.write)
    throw Error("writeRoots requires write:true.");
  if (request.writeRoots?.length) {
    for (const policy of policies)
      if (!policy.supportsExtraWriteRoots)
        throw Error(
          `${policy.id} native sandbox supports the current workspace only; additional writeRoots are unsupported.`,
        );
  }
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
