import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { builtinDefinitions } from "./builtins.ts";
import {
  BUILTIN_BACKEND_IDS,
  isValidBackendId,
  type Backend,
  type BackendDefinition,
  type BackendPolicy,
  type BackendTimeouts,
  type BuiltinBackend,
  type CliAdapter,
  type NotifyMode,
} from "./types.ts";

export interface BackendDefaults {
  backends?: string[];
  mode?: "workspace" | "research";
  notify?: NotifyMode;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  budgetUsd?: number;
  maxSteps?: number;
  tags?: string[];
}
export interface BackendConfig {
  schemaVersion: 1;
  disabled?: string[];
  overrides?: Record<string, { enabled?: boolean; timeouts?: Partial<BackendTimeouts> }>;
  modules?: string[];
  defaults?: BackendDefaults;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const MAX_TIMEOUT_MS = 3600000;
const positiveTimeout = (value: unknown): number | undefined =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 100 &&
  value <= MAX_TIMEOUT_MS
    ? value
    : undefined;
let moduleImportSeq = 0;

function validateDefinition(value: unknown): BackendDefinition {
  if (!isRecord(value) || !isRecord(value.policy))
    throw Error("Module must default-export a backend definition.");
  const policy = value.policy;
  if (!isValidBackendId(policy.id))
    throw Error("Backend id must match ^[a-z][a-z0-9-]{0,31}$.");
  if (typeof policy.label !== "string" || !policy.label.trim())
    throw Error(`Backend ${policy.id} needs a label.`);
  if (
    !Array.isArray(policy.modes) ||
    !policy.modes.length ||
    policy.modes.some((mode) => mode !== "workspace" && mode !== "research")
  )
    throw Error(`Backend ${policy.id} needs workspace/research modes.`);
  if (
    policy.defaultMode !== undefined &&
    policy.defaultMode !== "workspace" &&
    policy.defaultMode !== "research"
  )
    throw Error(`Backend ${policy.id} has an invalid defaultMode.`);
  if (
    policy.defaultMode !== undefined &&
    !(policy.modes as readonly string[]).includes(policy.defaultMode)
  )
    throw Error(`Backend ${policy.id} defaultMode must be one of its modes.`);
  if (typeof value.createAdapter !== "function")
    throw Error(`Backend ${policy.id} needs createAdapter(env).`);
  const timeouts = isRecord(policy.timeouts) ? policy.timeouts : {};
  const defaultMs = positiveTimeout(timeouts.defaultMs) ?? 600000;
  const maxMs = positiveTimeout(timeouts.maxMs) ?? 3600000;
  if (maxMs < defaultMs)
    throw Error(`Backend ${policy.id} max timeout is below its default.`);
  if (!isStringArray(policy.aliases ?? []))
    throw Error(`Backend ${policy.id} aliases must be strings.`);
  let writeGate: BackendPolicy["writeGate"];
  if (policy.workspaceWrite === true) {
    if (
      !isRecord(policy.writeGate) ||
      typeof policy.writeGate.supported !== "function" ||
      typeof policy.writeGate.message !== "function"
    )
      throw Error(
        `Backend ${policy.id} needs writeGate for workspaceWrite.`,
      );
    writeGate = {
      supported: policy.writeGate.supported as (version: string) => boolean,
      message: policy.writeGate.message as (version: string) => string,
    };
  }
  return {
    policy: {
      id: policy.id as Backend,
      label: policy.label as string,
      ...(Array.isArray(policy.aliases)
        ? { aliases: policy.aliases as string[] }
        : {}),
      modes: policy.modes as BackendPolicy["modes"],
      ...(policy.defaultMode === "workspace" || policy.defaultMode === "research"
        ? { defaultMode: policy.defaultMode }
        : {}),
      workspaceRead: policy.workspaceRead === true,
      workspaceWrite: policy.workspaceWrite === true,
      supportsExtraWriteRoots: policy.supportsExtraWriteRoots === true,
      timeouts: { defaultMs, maxMs },
      auth: typeof policy.auth === "string" ? policy.auth : "Configured CLI",
      tools:
        typeof policy.tools === "string"
          ? policy.tools
          : "Configured native tools",
      interface:
        typeof policy.interface === "string" ? policy.interface : "custom",
      model:
        typeof policy.model === "string"
          ? policy.model
          : "Configured CLI model",
      ...(typeof policy.researchPromptHint === "string"
        ? { researchPromptHint: policy.researchPromptHint }
        : {}),
      ...(typeof policy.validateModel === "function"
        ? {
            validateModel:
              policy.validateModel as NonNullable<BackendPolicy["validateModel"]>,
          }
        : {}),
      ...(writeGate ? { writeGate } : {}),
    },
    createAdapter: value.createAdapter as BackendDefinition["createAdapter"],
  };
}

export class BackendRegistry {
  private definitions = new Map<string, BackendDefinition>();
  private aliases = new Map<string, string>();
  private disabled = new Set<string>();
  private sources = new Map<string, string>();
  /** Session defaults from jobs-backends.json, applied to requests that omit them. */
  readonly defaults: BackendDefaults = {};
  readonly errors: string[] = [];

  constructor(definitions: Iterable<BackendDefinition> = []) {
    for (const definition of definitions) this.register(definition, "built-in");
  }

  register(definition: BackendDefinition, source = "configured"): void {
    this.registerMany([definition], source);
  }

  registerMany(
    definitions: Iterable<BackendDefinition>,
    source = "configured",
  ): void {
    const checked = [...definitions].map(validateDefinition);
    const ids = new Set<string>();
    const aliases = new Set<string>();
    for (const definition of checked) {
      const id = definition.policy.id;
      if (
        this.definitions.has(id) ||
        this.aliases.has(id) ||
        ids.has(id)
      )
        throw Error(`Backend ${id} is already registered.`);
      ids.add(id);
      for (const alias of definition.policy.aliases ?? []) {
        if (!isValidBackendId(alias))
          throw Error(`Backend ${id} has an invalid alias ${alias}.`);
        if (
          alias === id ||
          this.definitions.has(alias) ||
          this.aliases.has(alias) ||
          ids.has(alias) ||
          aliases.has(alias)
        )
          throw Error(`Backend alias ${alias} is already in use.`);
        aliases.add(alias);
      }
    }
    for (const definition of checked) {
      const id = definition.policy.id;
      for (const alias of definition.policy.aliases ?? [])
        this.aliases.set(alias, id);
      this.definitions.set(id, definition);
      this.sources.set(id, source);
    }
  }

  private disable(id: string): void {
    if (!this.definitions.has(id)) {
      this.errors.push(`Config names unknown backend ${id}.`);
      return;
    }
    this.disabled.add(id);
  }

  applyConfig(config: unknown): void {
    if (!isRecord(config) || config.schemaVersion !== 1) {
      this.errors.push("jobs-backends.json must use schemaVersion: 1.");
      return;
    }
    if (config.modules !== undefined && !isStringArray(config.modules))
      this.errors.push("jobs-backends.json modules must be an array of paths.");
    if (config.disabled !== undefined && !isStringArray(config.disabled))
      this.errors.push("jobs-backends.json disabled must be an array of ids.");
    else for (const id of config.disabled ?? []) this.disable(id);
    if (config.defaults !== undefined) {
      if (!isRecord(config.defaults))
        this.errors.push("jobs-backends.json defaults must be an object.");
      else {
        const d = config.defaults;
        if (d.backends !== undefined) {
          if (!isStringArray(d.backends) || !d.backends.length)
            this.errors.push("defaults.backends must be a non-empty array of backend ids.");
          else this.defaults.backends = [...d.backends];
        }
        if (d.mode !== undefined) {
          if (d.mode !== "workspace" && d.mode !== "research")
            this.errors.push("defaults.mode must be workspace or research.");
          else this.defaults.mode = d.mode;
        }
        if (d.notify !== undefined) {
          if (d.notify !== "brief" && d.notify !== "full" && d.notify !== "none" && d.notify !== "on-failure")
            this.errors.push("defaults.notify must be brief, full, none, or on-failure.");
          else this.defaults.notify = d.notify as NotifyMode;
        }
        for (const key of ["timeoutMs", "idleTimeoutMs"] as const) {
          if (d[key] === undefined) continue;
          const value = positiveTimeout(d[key]);
          if (value === undefined)
            this.errors.push(`defaults.${key} must be an integer between 100 and ${MAX_TIMEOUT_MS}.`);
          else this.defaults[key] = value;
        }
        if (d.budgetUsd !== undefined) {
          if (typeof d.budgetUsd !== "number" || !Number.isFinite(d.budgetUsd) || d.budgetUsd <= 0)
            this.errors.push("defaults.budgetUsd must be a positive number.");
          else this.defaults.budgetUsd = d.budgetUsd;
        }
        if (d.maxSteps !== undefined) {
          if (typeof d.maxSteps !== "number" || !Number.isInteger(d.maxSteps) || d.maxSteps < 1 || d.maxSteps > 1000)
            this.errors.push("defaults.maxSteps must be an integer between 1 and 1000.");
          else this.defaults.maxSteps = d.maxSteps;
        }
        if (d.tags !== undefined) {
          if (!isStringArray(d.tags))
            this.errors.push("defaults.tags must be an array of strings.");
          else this.defaults.tags = [...d.tags];
        }
      }
    }
    if (config.overrides !== undefined) {
      if (!isRecord(config.overrides))
        this.errors.push("jobs-backends.json overrides must be an object.");
      else
        for (const [id, override] of Object.entries(config.overrides)) {
          if (!this.definitions.has(id)) {
            this.errors.push(`Override names unknown backend ${id}.`);
            continue;
          }
          if (!isRecord(override)) {
            this.errors.push(`Override for ${id} must be an object.`);
            continue;
          }
          if (override.enabled === false) this.disabled.add(id);
          else if (override.enabled === true) this.disabled.delete(id);
          else if (override.enabled !== undefined)
            this.errors.push(`Override for ${id} has a non-boolean enabled.`);
          if (override.timeouts !== undefined) {
            if (!isRecord(override.timeouts)) {
              this.errors.push(`Timeout override for ${id} must be an object.`);
              continue;
            }
            const definition = this.definitions.get(id)!;
            const defaultMs =
              override.timeouts.defaultMs === undefined
                ? definition.policy.timeouts.defaultMs
                : positiveTimeout(override.timeouts.defaultMs);
            const maxMs =
              override.timeouts.maxMs === undefined
                ? definition.policy.timeouts.maxMs
                : positiveTimeout(override.timeouts.maxMs);
            if (
              defaultMs === undefined ||
              maxMs === undefined ||
              maxMs < defaultMs
            ) {
              this.errors.push(`Invalid timeout override for ${id}.`);
              continue;
            }
            this.definitions.set(id, {
              ...definition,
              policy: {
                ...definition.policy,
                timeouts: { defaultMs, maxMs },
              },
            });
          }
        }
    }
  }

  resolve(values: readonly string[] = ["pi"]): Backend[] {
    if (!values.length || values.length > 5)
      throw Error("Choose between one and five backends.");
    const resolved: Backend[] = [];
    const seen = new Set<string>();
    for (const value of values) {
      const id = this.aliases.get(value) ?? value;
      if (!isValidBackendId(id) || !this.definitions.has(id) || this.disabled.has(id))
        throw Error(
          `Unknown or disabled backend ${value}; use ${this.ids().join(", ") || "a configured backend"}.`,
        );
      if (seen.has(id))
        throw Error("Choose each backend once; aliases resolve to the same backend.");
      seen.add(id);
      resolved.push(id);
    }
    return resolved;
  }

  get(id: Backend): BackendDefinition | undefined {
    if (this.disabled.has(id)) return undefined;
    return this.definitions.get(id);
  }

  ids(): Backend[] {
    return [...this.definitions.keys()].filter((id) => !this.disabled.has(id));
  }

  catalog(): BackendPolicy[] {
    return this.ids().map((id) => this.definitions.get(id)!.policy);
  }

  source(id: Backend): string {
    return this.sources.get(id) ?? "unknown";
  }

  createAdapter(id: Backend, env: NodeJS.ProcessEnv = process.env): CliAdapter {
    const definition = this.get(id);
    if (!definition) throw Error(`Backend ${id} is disabled or unknown.`);
    return definition.createAdapter(env);
  }

  createAdapters(env: NodeJS.ProcessEnv = process.env): Partial<Record<Backend, CliAdapter>> {
    const adapters: Partial<Record<Backend, CliAdapter>> = {};
    for (const id of this.ids())
      adapters[id] = this.definitions.get(id)!.createAdapter(env);
    return adapters;
  }
}

export function createDefaultRegistry(env: NodeJS.ProcessEnv = process.env): BackendRegistry {
  return new BackendRegistry(
    builtinDefinitions.map((definition) => ({
      policy: definition.policy,
      createAdapter: (adapterEnv) => definition.createAdapter(adapterEnv),
    })),
  );
}

function validateConfigFile(value: unknown): BackendConfig | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined;
  if (value.modules !== undefined && !isStringArray(value.modules))
    return undefined;
  if (value.disabled !== undefined && !isStringArray(value.disabled))
    return undefined;
  return value as unknown as BackendConfig;
}

export async function loadBackendRegistry(
  agentDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BackendRegistry> {
  const registry = createDefaultRegistry(env);
  const configPath = join(agentDir, "jobs-backends.json");
  if (!existsSync(configPath)) return registry;
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    registry.errors.push(`jobs-backends.json is not valid JSON: ${configPath}`);
    return registry;
  }
  const checked = validateConfigFile(config);
  if (!checked) {
    registry.errors.push("jobs-backends.json has an invalid schema.");
    return registry;
  }
  for (const modulePath of checked.modules ?? []) {
    if (!isAbsolute(modulePath) || !existsSync(modulePath) || !statSync(modulePath).isFile()) {
      registry.errors.push(`Backend module must be an existing absolute file: ${modulePath}`);
      continue;
    }
    try {
      const url = pathToFileURL(modulePath);
      url.searchParams.set("v", `${Date.now()}-${++moduleImportSeq}`);
      const loaded: unknown = await import(url.href);
      const raw = isRecord(loaded) && "default" in loaded ? loaded.default : loaded;
      const definitions = Array.isArray(raw) ? raw : [raw];
      registry.registerMany(
        definitions.map(validateDefinition),
        `module:${modulePath}`,
      );
    } catch (error) {
      registry.errors.push(
        `Backend module ${modulePath} failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`,
      );
    }
  }
  registry.applyConfig(checked);
  return registry;
}

export const BUILTIN_IDS = BUILTIN_BACKEND_IDS;
