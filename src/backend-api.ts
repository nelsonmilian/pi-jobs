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
export { probeExecutable } from "./adapters/probe.ts";
export { runCliProtocol } from "./adapters/driver.ts";
export type {
  DriverContext,
  DriverMetadata,
  DriverProtocol,
} from "./adapters/driver.ts";
