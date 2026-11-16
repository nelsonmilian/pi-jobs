/**
 * Adapter wiring. The implementation lives under src/adapters/; this module is
 * the single import path callers and tests use, so the split stays invisible.
 */
export { probeCLI } from "./adapters/probe.ts";
export { prepareCLI } from "./adapters/prepare.ts";
export { runProtocol } from "./adapters/protocol.ts";
export {
  TESTED_WRITE_VERSIONS,
  WRITE_VERSION_CAPS,
  UNTESTED_WRITE_ENV,
  writeVersionSupported,
} from "./adapters/write-gate.ts";
export { createAdapter, createAdapters } from "./adapters/index.ts";
