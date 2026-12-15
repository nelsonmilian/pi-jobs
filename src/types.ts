export const BACKEND_IDS = [
  "pi",
  "codex",
  "claude",
  "grok",
  "antigravity",
] as const;
export type Backend = (typeof BACKEND_IDS)[number];
export const isBackend = (value: unknown): value is Backend =>
  typeof value === "string" &&
  (BACKEND_IDS as readonly string[]).includes(value);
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
export type RunEvent =
  | { type: "finished"; outcome: Outcome }
  | { type: "accepted"; nativeId?: string | undefined }
  | {
      type: "progress";
      category: "text" | "tool" | "status";
      text: string;
      nativeItemId?: string | undefined;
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
export interface JobRequest {
  mode?: "workspace" | "research" | undefined;
  /** Compatibility for internal callers; jobs selects executors using backends. */
  kind?: "worker" | "advisor" | undefined;
  backends?: Backend[] | undefined;
  cwd: string;
  task: string;
  name?: string | undefined;
  context?: string | undefined;
  refs?: string[] | undefined;
  providers?: Backend[] | undefined;
  model?: string | Record<string, string> | undefined;
  reasoning?: string | Record<string, string> | undefined;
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
export interface RunView {
  phase: Phase;
  progress?: string;
  usage?: UsageTotals;
}
export interface JobSnapshot {
  mode?: "workspace" | "research";
  schemaVersion: 2;
  id: string;
  sessionId: string;
  epoch: string;
  pid: number;
  ownerBirth: string;
  kind: "worker" | "advisor";
  cwd: string;
  task: string;
  question?: string;
  providers: Backend[];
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
