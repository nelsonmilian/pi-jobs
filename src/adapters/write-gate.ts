import type { Backend, BackendWriteGate, BuiltinBackend } from "../types.ts";
import { number } from "./shared.ts";

/**
 * Lowest CLI version whose workspace-write behavior was validated by a direct
 * run. Writes are admitted from this floor up to the matching entry in
 * WRITE_VERSION_CAPS, exclusive. A floor rises only after live write
 * validation, recorded through the release checklist.
 */
export const TESTED_WRITE_VERSIONS: Record<BuiltinBackend, string> = {
  pi: "1.5.0",
  codex: "0.167.0",
  claude: "2.1.319",
  grok: "1.0.70",
  antigravity: "1.4.12",
};

/**
 * First release line that validation has NOT covered, so an untested major line
 * cannot inherit trust. A new major of a 1.x CLI may break the flag contract,
 * hence one major of headroom. Codex ships 0.x, where a minor bump is allowed
 * to break, so its cap stays on the next untested minor series.
 */
export const WRITE_VERSION_CAPS: Record<BuiltinBackend, string> = {
  pi: "2.0.0",
  codex: "0.178.0",
  claude: "3.0.0",
  grok: "2.0.0",
  antigravity: "2.0.0",
};

/** Opt-in escape hatch for a build outside the validated range. */
export const UNTESTED_WRITE_ENV = "PI_JOBS_UNTESTED_WRITE";

const parseTriple = (version: string) => {
  const match =
    typeof version === "string" ? version.match(/\d+\.\d+\.\d+/) : undefined;
  return match ? (match[0].split(".").map(Number) as [number, number, number]) : undefined;
};

const compareTriples = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * True from the tested floor up to the cap, exclusive. An unparseable version,
 * or an unknown backend, fails closed.
 */
export const writeVersionSupported = (
  backend: Backend,
  version: string,
): boolean => {
  const found = parseTriple(version);
  const floor = parseTriple(
    TESTED_WRITE_VERSIONS[backend as BuiltinBackend],
  );
  const cap = parseTriple(
    WRITE_VERSION_CAPS[backend as BuiltinBackend],
  );
  return (
    !!found &&
    !!floor &&
    !!cap &&
    compareTriples(found, floor) >= 0 &&
    compareTriples(found, cap) < 0
  );
};

export const writeGateMessage = (backend: Backend, version: string) => {
  const builtin = backend as BuiltinBackend;
  const floor = TESTED_WRITE_VERSIONS[builtin];
  const cap = WRITE_VERSION_CAPS[builtin];
  return `Workspace writes are validated for ${backend} from ${floor ?? "unvalidated"} up to ${cap ?? "unvalidated"}, exclusive. Detected: ${version || "an unreadable version string"}. Set ${UNTESTED_WRITE_ENV}=1 to write on this build anyway.`;
};

export const acceptsUntestedWrite = (env: NodeJS.ProcessEnv) =>
  ["1", "true", "yes"].includes((env[UNTESTED_WRITE_ENV] ?? "").toLowerCase());

export const builtinWriteGate = (backend: BuiltinBackend): BackendWriteGate => ({
  supported: (version: string) => writeVersionSupported(backend, version),
  message: (version: string) => writeGateMessage(backend, version),
});
