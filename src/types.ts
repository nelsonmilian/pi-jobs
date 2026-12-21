export const BUILTIN_BACKEND_IDS = [
  "pi",
  "codex",
  "claude",
  "grok",
  "antigravity",
] as const;
export type BuiltinBackend = (typeof BUILTIN_BACKEND_IDS)[number];
/** Runtime backend IDs are registered at startup, so this is an open string type. */
export type Backend = string;
export const BACKEND_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const isValidBackendId = (value: unknown): value is Backend =>
  typeof value === "string" && BACKEND_ID_PATTERN.test(value);
export const isBuiltinBackend = (value: unknown): value is BuiltinBackend =>
  typeof value === "string" &&
  (BUILTIN_BACKEND_IDS as readonly string[]).includes(value);
/** Compatibility alias for structural snapshot validation. */
export const isBackend = isValidBackendId;
export type Outcome =
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "interrupted";
export type StopReason = "user" | "deadline" | "shutdown";
export type JobStatus =
  | "running"
  | "completed"
  | "timeout"
  | "failed"
  | "partial"
  | "cancelled"
  | "interrupted";
export type Phase = ExecutionState["phase"];
export type ExecutionState =
  | { phase: "preparing" }
  | { phase: "running"; startedAt: number }
  | { phase: "stopping"; reason: StopReason; requestedAt: number }
  | { phase: "finalizing"; decision: Outcome }
  | { phase: "settled"; outcome: Outcome; reportId: string; settledAt: number };
export interface UsageTotals {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  completeness: "interim" | "final" | "unknown";
}
export interface RunError {
  code: string;
  message: string;
  retryable?: boolean;
}
export interface RunResult {
  outcome: Outcome;
  text: string;
  usage: UsageTotals;
  error?: RunError | undefined;
  warnings?: string[] | undefined;
  cleanupConfirmed: boolean;
  model?: string | undefined;
  effort?: string | undefined;
  nativeId?: string | undefined;
  nativeOutcome?: Outcome | undefined;
  stopReason?: StopReason | undefined;
  configuration?: {
    requestedModel?: string | undefined;
    requestedEffort?: string | undefined;
    reportedModel?: string | undefined;
    reportedEffort?: string | undefined;
  };
  profile?: AdapterProfile | undefined;
  transport?: { code: number | null; signal: string | null; error?: RunError | undefined };
}
export interface ResultRecord extends RunResult {
  id: string;
  provider: Backend;
  finishedAt: number;
}
export interface Capabilities {
  progress: "result-only" | "events";
  cancellation: "protocol" | "signal" | "terminate-only";
  modelSelection: boolean;
  effortSelection: boolean;
  steer: false;
  resume: false;
}
export interface AdapterProfile {
  backend: Backend;
  version: string;
  executable: string;
  capabilities: Capabilities;
}
export interface RunStep {
  at: number;
  category: "tool" | "status";
  text: string;
  state?: "active" | "done" | "error";
  tool?: string;
  target?: string;
  detail?: string;
  durationMs?: number;
}
export type ProgressStep = Omit<RunStep, "at" | "text" | "category">;
export type RunEvent =
  | { type: "finished"; outcome: Outcome }
  | { type: "accepted"; nativeId?: string | undefined }
  | {
      type: "progress";
      category: "text" | "tool" | "status";
      text: string;
      nativeItemId?: string | undefined;
      /** For text: the model's text so far (delta, or replacement when `replace` is set), for the live output view. */
      delta?: string | undefined;
      replace?: boolean | undefined;
      /** For tool and status: structured fields for the run's step timeline. */
      step?: ProgressStep | undefined;
    }
  | {
      type: "configuration";
      model?: string | undefined;
      effort?: string | undefined;
      evidence: "reported" | "requested";
    }
  | { type: "usage"; totals: UsageTotals };
export interface RunSpecBase {
  runId: string;
  backend: Backend;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  timeoutMs: number;
}
/**
 * Access is one choice, not two fields that can disagree. A research run carries no
 * `write` at all, so it cannot ask for edit tools its mode forbids, and a workspace
 * run states plainly whether it may write.
 */
export type RunSpec =
  | (RunSpecBase & { mode: "research" })
  | (
      RunSpecBase & {
        mode: "workspace";
        write: boolean;
        readRoots?: string[];
        writeRoots?: string[];
      }
    );
export interface RunContext {
  beforeSpawn?: () => Promise<void>;
  signal: AbortSignal;
  emit: (event: RunEvent) => void;
  onProcess?: (pid: number) => Promise<void>;
}
export interface CliAdapter {
  probe?: () => Promise<AdapterProfile>;
  run: (spec: RunSpec, context: RunContext) => Promise<RunResult>;
}
export type BackendMode = "workspace" | "research";
export interface BackendTimeouts {
  defaultMs: number;
  maxMs: number;
}
export interface BackendWriteGate {
  supported(version: string): boolean;
  message(version: string): string;
}
export interface BackendPolicy {
  id: Backend;
  label: string;
  aliases?: readonly string[];
  modes: readonly BackendMode[];
  defaultMode?: BackendMode;
  workspaceRead: boolean;
  workspaceWrite: boolean;
  supportsExtraWriteRoots: boolean;
  timeouts: BackendTimeouts;
  auth: string;
  tools: string;
  interface: string;
  model: string;
  researchPromptHint?: string;
  validateModel?: (value: string) => void;
  writeGate?: BackendWriteGate;
}
export interface BackendDefinition {
  policy: BackendPolicy;
  createAdapter: (env: NodeJS.ProcessEnv) => CliAdapter;
}
export interface JobRequest {
  mode?: "workspace" | "research" | undefined;
  backends?: Backend[] | undefined;
  cwd: string;
  task: string;
  name?: string | undefined;
  context?: string | undefined;
  refs?: string[] | undefined;
  model?: string | Partial<Record<Backend, string>> | undefined;
  reasoning?: string | Partial<Record<Backend, string>> | undefined;
  write?: boolean | undefined;
  writeRoots?: string[] | undefined;
  transcriptPath?: string | undefined;
  timeoutMs?: number | undefined;
  notify?: "brief" | "full" | "none" | undefined;
  detach?: boolean | undefined;
  notes?: string[] | undefined;
}
export interface RootChange {
  dir: string;
  changed: string[];
  removed: string[];
  complete: boolean;
  attribution: string;
  diffStat: string;
}
/**
 * How the completion pointer for this job was handled. The reason travels inside
 * the state, so a failure detail cannot be parked on a state that has no failure.
 */
export type NotificationState =
  | { state: "disabled"; reason: "request" | "no_sink" | "legacy" }
  | { state: "pending" }
  | { state: "sending" }
  | { state: "queued" }
  | { state: "suppressed"; reason: "read" | "owner_closed" | "owner_gone" }
  | { state: "failed"; error: string };
/** Which store write failed. One bare flag used to cover three different stores. */
export type Persistence =
  | "ok"
  | { failed: "meta" | "log" | "report" | "unknown" };
export interface UsageSample {
  at: number;
  out: number;
}
export interface RunView {
  phase: Phase;
  progress?: string;
  usage?: UsageTotals;
  /** Recent tool and status steps, oldest first (bounded). */
  steps?: RunStep[];
  /** The model's streaming text so far (bounded tail), for the live output view. */
  text?: string;
  /** When usage last rose, oldest first (bounded), for the live rate and sparkline. */
  usageSamples?: UsageSample[];
  startedAt?: number;
  timeoutMs?: number;
}
export interface JobSnapshot {
  mode: "workspace" | "research";
  schemaVersion: 2;
  id: string;
  sessionId: string;
  epoch: string;
  pid: number;
  ownerBirth: string;
  cwd: string;
  task: string;
  backends: Backend[];
  phase: Phase;
  status: JobStatus;
  outcome?: Outcome;
  startedAt: number;
  finishedAt?: number;
  revision: number;
  writable: boolean;
  model: string;
  results: ResultRecord[];
  runs: Partial<Record<Backend, RunView>>;
  roots: RootChange[];
  readResultIds: string[];
  notification: NotificationState;
  persistence: Persistence;
  notes: string[];
  logPath: string;
  reportPath: string;
}
