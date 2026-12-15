import type { AdapterProfile, CliAdapter, BuiltinBackend } from "../types.ts";
import { failed } from "./shared.ts";
import { probeCLI } from "./probe.ts";
import { prepareCLI } from "./prepare.ts";
import { UNTESTED_WRITE_ENV, writeVersionSupported, writeGateMessage, acceptsUntestedWrite } from "./write-gate.ts";
import { runProtocol } from "./protocol.ts";
import { createPiAdapter } from "../backends/pi.ts";

export function createBuiltinAdapter(
  backend: BuiltinBackend,
  env: NodeJS.ProcessEnv = process.env,
): CliAdapter {
  if (backend === "pi") return createPiAdapter(env);
  let profile: AdapterProfile | undefined;
  const probe = async (signal?: AbortSignal) =>
    profile ?? (profile = await probeCLI(backend, env, signal));
  return {
    probe,
    run: async (spec, context) => {
      try {
        const checked = await probe(context.signal);
        context.signal.throwIfAborted();
        const outsideRange =
          spec.mode === "workspace" &&
          spec.write &&
          !writeVersionSupported(backend, checked.version);
        if (outsideRange && !acceptsUntestedWrite(env))
          return failed(
            "unsupported_cli_version",
            writeGateMessage(backend, checked.version),
          );
        const prepared = await prepareCLI(spec, env);
        const result = await runProtocol(backend, spec, context, prepared);
        return {
          ...result,
          profile: checked,
          ...(outsideRange
            ? {
                warnings: [
                  ...(result.warnings ?? []),
                  `Write ran on ${backend} ${checked.version}, outside the validated range. Allowed by ${UNTESTED_WRITE_ENV}.`,
                ],
              }
            : {}),
        };
      } catch (cause) {
        // A missing restriction flag is a capability verdict, so keep its reason
        // instead of folding it into a generic setup failure.
        if ((cause as { code?: string } | undefined)?.code === "unsupported_cli_version")
          return failed("unsupported_cli_version", (cause as Error).message);
        return failed(
          "adapter_setup_failed",
          "CLI capability check or native setup failed. Check installation, authentication and native sandbox support separately; no permissive fallback was used.",
        );
      }
    },
  };
}
export const createAdapter = createBuiltinAdapter;
export const createAdapters = (): Record<BuiltinBackend, CliAdapter> => ({
  pi: createBuiltinAdapter("pi"),
  codex: createBuiltinAdapter("codex"),
  claude: createBuiltinAdapter("claude"),
  grok: createBuiltinAdapter("grok"),
  antigravity: createBuiltinAdapter("antigravity"),
});
