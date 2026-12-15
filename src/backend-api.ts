/**
 * Public API for local backend modules loaded by jobs-backends.json.
 * Modules can import this file by absolute path, or plain JavaScript modules
 * can implement the same shapes directly.
 */
export type {
  AdapterProfile,
  BackendDefinition,
  BackendMode,
  BackendPolicy,
  BackendTimeouts,
  BackendWriteGate,
  CliAdapter,
  Outcome,
  RunContext,
  RunEvent,
  RunResult,
  RunSpec,
  UsageTotals,
} from "./types.ts";
export {
  createPiAdapter,
  piDefinition,
  piPolicy,
  preparePi,
  probePi,
  runPiProtocol,
} from "./backends/pi.ts";
export {
  codexDefinition,
  codexPolicy,
  createCodexAdapter,
  prepareCodex,
  probeCodex,
  runCodexProtocol,
} from "./backends/codex.ts";
export {
  claudeDefinition,
  claudePolicy,
  createClaudeAdapter,
  prepareClaude,
  probeClaude,
  runClaudeProtocol,
} from "./backends/claude.ts";
export {
  grokDefinition,
  grokPolicy,
  createGrokAdapter,
  prepareGrok,
  probeGrok,
  runGrokProtocol,
} from "./backends/grok.ts";
export {
  antigravityDefinition,
  antigravityPolicy,
  createAntigravityAdapter,
  prepareAntigravity,
  probeAntigravity,
  runAntigravityProtocol,
} from "./backends/antigravity.ts";
export {
  createNativeAdapter,
  prepareNative,
  runNativeProtocol,
} from "./backends/native.ts";
export type {
  NativeAdapterOptions,
  NativePrepareContext,
  NativePrepareOptions,
} from "./backends/native.ts";
export { beginNativeInput, runCliProtocol } from "./adapters/driver.ts";
export type {
  DriverContext,
  DriverMetadata,
  DriverProtocol,
} from "./adapters/driver.ts";
export { probeExecutable } from "./adapters/probe.ts";
