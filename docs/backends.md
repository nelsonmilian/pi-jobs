# Custom CLI backends

Pi Jobs has five built-in backends: `pi`, `codex`, `claude`, `grok`, and `antigravity`. Additional CLI agents can be registered without changing Pi Jobs by adding a local adapter module and listing it in the user backend config.

The config is loaded when the extension starts or reloads. It is read only from the Pi agent directory, normally `~/.pi/agent/jobs-backends.json`; project directories cannot auto-load code.

## Configuration

```json
{
  "schemaVersion": 1,
  "modules": ["/Users/you/.pi/agent/jobs-backends/muse.ts"],
  "disabled": ["grok"],
  "overrides": {
    "codex": {
      "enabled": true,
      "timeouts": { "defaultMs": 600000, "maxMs": 3600000 }
    }
  },
  "defaults": {
    "backends": ["pi"],
    "notify": "on-failure",
    "timeoutMs": 600000,
    "idleTimeoutMs": 120000,
    "budgetUsd": 5,
    "maxSteps": 100,
    "tags": ["review"]
  }
}
```

- `modules`: existing absolute paths to adapter modules. Relative paths, missing files, and invalid modules are reported as config warnings.
- `disabled`: backend IDs to hide and reject. Built-ins and configured modules can be disabled.
- `overrides`: per-backend `enabled` and timeout limits. `defaultMs` and `maxMs` must be integers from 100 through 3600000, with `maxMs >= defaultMs`. Built-in defaults are `600000`/`3600000` (10 minutes, maximum 1 hour) for every backend unless overridden.
- `defaults`: session defaults applied when a `jobs start` request omits them: `backends`, `mode`, `notify` (`brief`, `full`, `none`, `on-failure`), `timeoutMs`, `idleTimeoutMs`, `budgetUsd`, `maxSteps`, and `tags`.
- `jobs {"action":"backends"}` lists enabled backends and includes config warnings in its response. Invalid config never removes the built-in backends.

## Adapter modules

A module default-exports a backend definition, or an array of definitions:

```ts
export default {
  policy: {
    id: "my-cli",
    label: "My CLI",
    modes: ["workspace"],
    defaultMode: "workspace",
    workspaceRead: true,
    workspaceWrite: false,
    supportsExtraWriteRoots: false,
    timeouts: { defaultMs: 600000, maxMs: 3600000 },
    auth: "My CLI authentication",
    tools: "My CLI native tools and sandbox",
    interface: "my-cli exec --json",
    model: "My CLI model identifier",
  },
  createAdapter(env) {
    return {
      async probe() {
        return {
          backend: "my-cli",
          version: "1.0.0",
          executable: "my-cli",
          capabilities: {
            progress: "events",
            cancellation: "terminate-only",
            modelSelection: true,
            effortSelection: true,
            steer: false,
            resume: false,
          },
        };
      },
      async run(spec, context) {
        // Spawn the unmodified native CLI, honor context.signal,
        // call context.beforeSpawn/onProcess around spawn, and return a
        // RunResult. Do not treat exit code 0 or streamed progress as proof
        // of completion without an authoritative native terminal result.
        return {
          outcome: "failed",
          text: "",
          usage: { completeness: "unknown" },
          cleanupConfirmed: true,
          error: { code: "not_implemented", message: "Adapter not implemented." },
        };
      },
    };
  },
};
```

A definition contains:

- `policy.id`: lowercase id matching `^[a-z][a-z0-9-]{0,31}$`.
- `policy.modes` and optional `defaultMode`: supported job modes and default when the caller omits `mode`.
- `policy.workspaceRead`, `workspaceWrite`, `supportsExtraWriteRoots`: capabilities used by request validation. `workspaceWrite: true` requires `policy.writeGate` with `supported(version)` and `message(version)`; modules without a gate are rejected at config load. A custom write gate must keep writes fail-closed until the installed CLI version is validated.
- `policy.timeouts`: default and maximum execution deadlines.
- `policy.auth`, `tools`, `interface`, `model`: and optional `aliases`, `researchPromptHint`, `validateModel`: metadata and policy hooks shown by `action:"backends"`.
- `createAdapter(env)`: returns a `CliAdapter` with `probe()` and `run(spec, context)`. Use `probeExecutable`, `prepareNative`, `createNativeAdapter`, `runCliProtocol`, and `beginNativeInput` from `src/backend-api.ts` to reuse the shared probe, workspace preparation, process supervision, cancellation, cleanup, and redaction. Custom modules are trusted local code and run with the Pi process permissions. For `workspaceWrite: true`, provide `policy.writeGate = { supported(version), message(version) }` and pass it to `createNativeAdapter` as `writeGate`.

## Reference implementation

All five built-in backends are now standalone modules under `src/backends/`: `pi`, `codex`, `claude`, `grok`, and `antigravity`. Each module uses the shared `runCliProtocol` driver for spawn, stdin, cancellation, cleanup, result metadata, and redaction; the module owns only its probe flags, argv preparation, write gate, and native protocol events.

Local modules can reuse the module API through `src/backend-api.ts`:

```ts
import { piPolicy, createPiAdapter } from "file:///absolute/path/to/pi-jobs/src/backend-api.ts";

export default {
  policy: { ...piPolicy, id: "pi-proof", label: "Pi Proof", aliases: [] },
  createAdapter: createPiAdapter,
};
```

`npm run test:module` runs the live proof with this configured module. It uses the installed Pi CLI's own authentication and configured model, then runs a read request and a disposable-repository write request.

## Example: adding Muse Code

Muse Code is not a built-in backend. Add a module after confirming the installed CLI flags and JSONL event schema with `muse exec --help` and `muse schema`:

- Use `muse exec --prompt-file <file> --json` for non-interactive runs; `--json` emits JSONL events.
- Never pass `--yolo`; it disables both approval and the sandbox.
- `--disable-approval` keeps the sandbox on. Verify its read-only profile/tool restrictions before claiming `workspaceRead` or enabling writes.
- Pass `--max-model-steps` to bound unattended runs.
- Authenticate with Muse's own browser sign-in or `META_API_KEY`; never read its credentials directly.
- Start with `workspaceWrite: false`, `supportsExtraWriteRoots: false`, and no write capability until a disposable-repository write test passes.

Add the module path to `jobs-backends.json`, run `/reload`, and confirm `jobs {"action":"backends"}` lists it.
