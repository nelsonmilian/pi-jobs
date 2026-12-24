# Pi Jobs

![Pi Jobs banner](docs/banner.png)

[![Checks](https://github.com/nelsonmilian/pi-jobs/actions/workflows/check.yml/badge.svg)](https://github.com/nelsonmilian/pi-jobs/actions/workflows/check.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Run bounded background work through **Pi, Codex, Claude Code, Grok, or Antigravity**, or a configured local CLI adapter, using one `jobs` tool. Each backend keeps its native authentication and agent tools. A shared runtime handles execution deadlines, cancellation, workspace ownership, reports, and completion pointers.

This is an early release. Install it from git, pinned to a tag, or from a clone; there is no npm package.

## Install

Requires Node.js 24 or newer and Pi. The host extension and skill loader are tested against Pi 1.11.0. Install only the native CLIs you intend to use and authenticate them separately. Install the sandbox dependencies required by each CLI on your platform. This extension requires POSIX process groups; native Windows is unsupported. Native sandbox support and scope are determined by the selected CLI.

The package declares Pi's host modules in `peerDependencies` and Pi supplies them, so the runtime needs no dependency install of its own.

### From git

```sh
pi install git:github.com/nelsonmilian/pi-jobs@v0.5.0
```

Pi clones the package into its own package directory. Install the tag, not the branch. A pinned git source stays pinned: package updates reconcile the checkout but do not move a configured ref. Pinning a ref that does not exist fails the install, with `Error: git checkout v0.5.0 failed with code 1`.

### For one session

```sh
pi -e git:github.com/nelsonmilian/pi-jobs
```

Adds nothing to settings. Pi caches the source under `~/.pi/agent/tmp/extensions/` and checks it on every start and `/reload`.

### In one project

```sh
pi install -l git:github.com/nelsonmilian/pi-jobs@v0.5.0
```

`-l` (or `--local`) writes the entry to `.pi/settings.json`. Pi loads a project entry only after you grant project trust. Without the flag, the entry goes to `~/.pi/agent/settings.json`.

### From a clone

Use this path to develop the package or run an unreleased checkout.

```sh
gh repo clone nelsonmilian/pi-jobs   # or: git clone https://github.com/nelsonmilian/pi-jobs.git
pi install ./pi-jobs
```

A local source loads from its own path. Pi does not copy it and does not install or modify its dependencies. Move or delete the clone and the entry stops loading; install again from the new path. `pi install` may store a local path relative to the settings file that declares it, and `pi list` shows where it resolves. Pass an absolute path unless the clone sits beside that file.

Run `npm ci --ignore-scripts` in the clone only to develop. It supplies TypeScript, the Node types, and the pinned Pi packages for `npm run check` and the live smoke scripts. The runtime does not need any of them.

### In a discovered directory

```sh
cp -R pi-jobs ~/.pi/agent/extensions/jobs
```

Pi discovers extension files and subdirectories with `index.ts`/`index.js` or a `package.json` `pi.extensions` field under `~/.pi/agent/extensions/`, and reloads discovered code with `/reload`. The project scope is `.pi/extensions/`. Delete the directory to remove the extension. This path writes no settings entry, so `pi list` does not show it. The copy carries `.git` and `node_modules` with it; delete them in the copy for a clean tree.

A discovered directory contributes extensions only: Pi does not read `pi.skills` there. Place the skill where Pi scans skills, or the tool loads without its guidance. A symlink keeps the working text live:

```sh
mkdir -p ~/.pi/agent/skills
ln -s "$PWD/skills/jobs" ~/.pi/agent/skills/jobs
```

While developing, a discovered shim can point at a working tree instead of a copy:

```ts
// ~/.pi/agent/extensions/jobs/index.ts
import jobs from "/absolute/path/to/pi-jobs/index.ts";
export default function register(pi) { jobs(pi); }
```

`/reload` then loads working-tree changes. A bare shim carries no manifest, so it needs the skill link above as well. Annotated version: import `ExtensionAPI` from `@earendil-works/pi-coding-agent` and type the `pi` parameter. Publish the package, not the shim.

### Verify

1. `pi list` prints `User packages:` with each stored source and the path it resolves to. Discovered directories do not appear there; check the directory instead. A failed install leaves no entry behind.
2. Start Pi and run `/reload`, or restart Pi.
3. Run `/jobs side` on a terminal at least 140 columns wide to toggle the persistent jobs board.
4. Run `/skill:jobs` to load the bundled [jobs skill](skills/jobs/SKILL.md) explicitly. The tool description tells the agent to read it before delegating, so an explicit load is rarely needed.
5. Call the tool with `{"action":"backends"}`. It reports backend profiles. It does not prove a native CLI is installed, logged in, or able to run a job.

### Load part of the package

The manifest declares two resources: the extension at `./index.ts` and the skill root `./skills`. The object form in settings filters either one, so the tool can load without the skill, or the skill without the tool:

```json
{
  "packages": [
    { "source": "git:github.com/nelsonmilian/pi-jobs@v0.5.0", "skills": [] }
  ]
}
```

Omit a property to load everything the package declares, or set it to `[]` to load none of that type. A filter narrows the manifest; it cannot expose a resource the package does not declare. `pi config` toggles discovered resources; `pi config --local` starts in project scope.

Tests run against Pi 1.11.0 confirm that the plain entry advertises the `jobs` skill exactly once, and `skills: []` leaves the `jobs` tool loaded with no advertised skill.

### On Pi Roam

The repository also holds a Pi Roam plugin, `nmilian.jobs`, in `roam/` (`package.json` lists it under `chord.plugins`). Install the repository folder as a plugin source:

```sh
pi-roam plugin install /path/to/pi-jobs
```

Or use **Add plugin** on Pi Roam's Plugins page, or `pi__control__plugins__install({ "source": "/path/to/pi-jobs" })` from a session. Pi Roam itself requires Node.js 26.15.1 or newer. The plugin gives Pi Roam sessions the `jobs` tool in the code-mode namespace `nmilian__jobs__tools` (behind the `Jobs` agent-tools switch in Settings), including the persistent-agent actions (`agent`, `agents`, and `start` with `agent`), rooted at Pi's agent folder (`~/.pi/agent`, or `PI_CODING_AGENT_DIR` when set): it reads `jobs-backends.json` and writes records under `jobs/`. Jobs run on This device in the conversation's working folder, kept by the server's jobs host so they outlive a worker reload. The plugin's README (`roam/README.md`, also readable with the docs tool as `nmilian.jobs`) lists the actions and the UI: a Jobs pane in a session's area, a live tab per job that opens beside the conversation when a job starts, a Jobs group in the left sidebar with running and unread counts, tool cards in the transcript, and a prompt section for settled jobs with unread results. The Pi TUI sidebar (`/jobs side`) is Pi-only.

### Update and remove

```sh
pi update git:github.com/nelsonmilian/pi-jobs   # one package
pi update --extensions                          # every installed package
pi remove git:github.com/nelsonmilian/pi-jobs   # alias: pi uninstall
```

Pass the same source string you installed, and add `-l` for a project entry. `pi remove` deletes the settings entry, and for a git source it also removes the cloned checkout under Pi's package directory. Job history stays under Pi's configured agent directory (`getAgentDir()`, normally `~/.pi/agent`) in `jobs/` and `job-locks/`. Delete those directories to clear prompts, logs, and reports; kept worktrees live under `<agentDir>/worktrees/`, and each native CLI keeps its own session store for persistent-agent conversations.

### One copy at a time

Pi identifies an npm package by name, a git package by repository URL without the ref, and a local package by resolved absolute path. Two source forms for the same code are two packages, and both load. Keep one entry. Check `pi list` and `pi config`, and check the discovered directories separately.

## Use

![How a job runs](docs/workflow.png)

`jobs` tool calls render as rich conversation cards. A card shows the job status, task, backend, elapsed time, cost, active progress, result summaries, workspace changes, report path, and action-log path. Expanded cards add more result detail and the log-search call. Completion notifications also render as custom cards and trigger the agent with a short pointer containing the report path and action-log search hint. Report and log bodies stay out of the main agent context unless the agent calls `wait`, `status`, or `log`.

Reading a report with `status` counts as read the same way `wait` does, so a job whose results were all shown sends no completion pointer. A report cut at `maxChars` names the result ids it dropped, and unread results come first on the next read.

`/jobs side` toggles a persistent board pinned to the right edge: status mark, short name, and cost per job, newest first. Active rows use an animated spinner and show the latest per-backend progress line; the animation pauses when the board is hidden or no job is active. It never takes the keyboard and never reports a wait, so you keep typing. The conversation cards and the `jobs` tool provide detail and actions. Pi overlays cover text instead of reflowing it, so the board hides the rightmost columns of whatever is behind it. It draws itself only on terminals at least 140 columns wide, and the same command hides it again. `/jobs clear` removes stopped (cancelled or interrupted) jobs from the session's board. `/jobs` without an argument shows a short hint; use the `jobs` tool for reports, status, logs, and control.

Start a read-only project review with Pi:

```json
{"action":"start","backends":["pi"],"mode":"workspace","task":"Review cancellation handling and identify races. Cite relevant files."}
```

Allow a native agent to edit the current project:

```json
{"action":"start","backends":["claude"],"mode":"workspace","write":true,"task":"Implement the agreed fix and run relevant checks. Report changes and validation."}
```

Writes require a CLI build inside the validated range listed under [Compatibility and boundaries](#compatibility-and-boundaries). A build outside the range is refused unless you set `PI_JOBS_UNTESTED_WRITE=1`, which admits it with a warning.

Research with native tools:

```json
{"action":"start","backends":["grok","antigravity"],"mode":"research","task":"Research this question and cite primary sources","context":"The question and background"}
```

Collect the report using the returned ID:

```json
{"action":"wait","jobId":"<returned job ID>","waitTimeoutMs":20000}
```

Other actions are `backends`, `status`, `log`, `diff`, `stop`, and `prune`. `backends` describes profiles; it does not discover account-specific model lists or prove login availability. `log` returns a byte window with `since` and `maxBytes`, or searches the per-job action log with `query`; matches include line numbers. Completion pointers include the job id, status, report path, and action-log path. The action log records progress items and the final result; full native CLI transcripts are not stored. Model output is a claim: inspect actual diffs and validation before integrating results.

## Options

| Field | Behavior |
| --- | --- |
| `backends` | Defaults to `["pi"]`. Built-ins: `codex`, `claude`, `grok`, `antigravity`; configured backend IDs appear in `jobs {"action":"backends"}`. A job can select up to five backends. |
| `fallbacks` | Backends tried sequentially if every primary run fails; write jobs may use fallbacks because only one runs at a time. A successful fallback completes the job and is noted. |
| `name` | Optional short label used in the job id and notifications. |
| `task`, `context` | A bounded task plus explicit background. Runs start with fresh context. |
| `cwd` | Working directory for the job, absolute or relative to the conversation folder. Defaults to the conversation folder; must exist on this device. |
| `mode` | `workspace` reads the project; `research` uses restricted native web tools in private scratch space. |
| `write` | Default false. Enables edits and commands; requires exactly one primary backend. |
| `worktree`, `branch` | Run a workspace write job in a fresh git worktree on a new branch (`pi-jobs/<job id>` by default). Changes are kept for review with a note naming the worktree and branch; a run with no changes removes its worktree and branch. `branch` implies `worktree:true`. |
| `refs` | Additional files/directories to inspect, without granting writes. |
| `writeRoots` | Additional authorized roots; requires `write:true`. The native CLI matches these paths literally and does not resolve symlinks, so pass the canonical path: `/private/tmp/...` on macOS, not `/tmp/...`. A root that does not match the path the job writes to denies the write. Grok currently supports only its current workspace and rejects additional roots. |
| `transcript` | Opt-in access to the parent session transcript file in workspace mode. |
| `model`, `reasoning` | Strings or maps keyed by backend. Supported values depend on the CLI/model. |
| `timeoutMs` | Per-run execution deadline in milliseconds. Default 600000 (10 min), max 3600000 (1 hour). |
| `idleTimeoutMs` | Stop a run that produces no progress for this many milliseconds. Progress, usage and configuration events reset the idle clock. |
| `budgetUsd` | Stop the job when its live cost reaches this many USD. Stops with `budget_exceeded`. Native CLIs report cost only when a run ends or not at all, so a single native run cannot be stopped midway by this budget; pair it with `timeoutMs` and `maxSteps`. |
| `maxSteps` | Stop the job when its combined tool/status steps reach this count. Stops with `step_limit_exceeded`. |
| `tags` | Up to eight labels (1–32 characters) for grouping and filtering in the Jobs pane. |
| `dependsOn` | Up to eight job ids that must settle successfully before this job starts; their results are included as context. A failed dependency stops the dependent job with a note. |
| `env` | Extra environment variables for the job's CLI process (at most 32, secret-like values redacted from logs). Never written to the job record. Loader and execution variables (`PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `PI_JOBS_*`, and similar) are refused. |
| `format`, `resultSchema` | `format:"json"` asks for JSON output and validates it against `resultSchema` (a JSON Schema object, 8000 characters maximum). `resultSchema` implies `format:"json"`; a valid result carries its parsed `json` field, an invalid one fails with `invalid_json_result`. |
| `waitTimeoutMs` | Caller wait budget. On `start`, optionally waits inline; separate `wait` defaults to 20000. |
| `notify` | `brief` sends a completion pointer; `on-failure` notifies only when the job does not complete successfully; `none` stays silent. `full` is a deprecated alias for brief. |
| `query` | With `action:"log"`, searches the job action log for a case-insensitive substring and returns matching lines. |

Mode defaults to workspace for Pi or workspace inputs; otherwise native-only jobs default to research. Research requires native backends and accepts task/context plus name, model, reasoning, timeout, idleTimeout, budget, maxSteps, tags, dependsOn, fallbacks, format/resultSchema, and notify options; it rejects refs, transcript, write, and worktree options. Read-only jobs can fan out. Overlapping write jobs conflict rather than race; `worktree:true` gives each writer its own checkout so they can run in parallel.

`diff` lists a job's observed workspace changes and worktree. `prune` deletes stored files of settled, unread-free jobs this session owns (all, or one with `jobId`). In the Pi Roam UI, a settled job's **Clear** button (and **Clear stopped** in the Jobs pane) removes it from the session's board without deleting its stored files.

Aborting a wait leaves execution running. Use `stop` to cancel. Jobs are session-owned and stop on exit, reload, or session replacement. `detach:true` is unsupported. A report settles after process cleanup, workspace observations, and a persistence attempt. Unknown cost is not zero.

## Models and custom Pi integrations

![One tool, five executors](docs/backends.png)

Pi uses its configured model providers and authentication. Native backends use their own CLI model identifiers and accounts. Reasoning maps to Pi `--thinking`, Codex `model_reasoning_effort`, Claude/Antigravity `--effort`, and Grok `--reasoning-effort`. A model may reject a requested effort.

```json
{"action":"start","backends":["claude"],"mode":"workspace","model":"sonnet","reasoning":"high","task":"Review this project without editing"}
```

Pi child jobs disable general extension discovery, MCP, skills, context files, and prompt templates. To enable a trusted model/provider extension in children, explicitly set `PI_JOBS_PI_EXTENSIONS` to a JSON array of existing absolute extension paths before starting the parent Pi process. No personal router path is assumed. A virtual model registered only in the parent is unavailable in a child unless its defining extension is explicitly loaded there. Enabling an extension runs its code with the child process's permissions.

## Compatibility and boundaries

Writes are gated twice. First the CLI must advertise the restriction flags the adapter invokes, such as `--sandbox`, `--permission-prompts`, or `--deny`; a missing flag is refused by name. Second the version must sit inside a validated range, floor inclusive and cap exclusive: Pi `>=1.5.0 <2.0.0`, Codex `>=0.167.0 <0.178.0`, Claude Code `>=2.1.319 <3.0.0`, Grok `>=1.0.70 <2.0.0`, Antigravity `>=1.4.12 <2.0.0`. Codex is measured in minor series because a `0.x` minor bump is allowed to break. A routine CLI update therefore keeps write support, while an untested major line stays refused until it is validated. To write on a build above the cap anyway, set `PI_JOBS_UNTESTED_WRITE=1`; the job result then carries a warning naming that build. Unknown profiles fail closed; there is no permissive retry.

Native CLIs launch directly, using their supported sandbox and tool-permission interfaces:

| Backend | Execution policy |
| --- | --- |
| Codex | `--sandbox read-only` or `workspace-write`, with `approval_policy="never"`; explicit extra write roots use `--add-dir`. |
| Grok | `--sandbox read-only` or `workspace`, with a `--disallowed-tools` denylist (web search, X search and, per mode, the workspace tools stay available; `--tools` would drop the X tools it cannot name), `dontAsk` permissions, and streaming-json progress. Additional write roots are rejected. |
| Claude | Native Bash sandbox enabled, `failIfUnavailable:true`, unsandboxed retries disabled, and sandbox auto-approval. File writes use root-scoped tool permissions, with referenced roots outside the write roots write-denied. |
| Antigravity | `--sandbox`, session-only `enableTerminalSandbox:true`, and `proceed-in-sandbox` for writers. No blanket command allow rule; unsandboxed grants are denied. Read-only jobs deny file writes and commands. |

There is no extension-owned seatbelt/bubblewrap wrapper or sandbox fallback. The native CLIs control their dependencies, supported platforms, temporary/state access, network policy, and managed-setting precedence. Read-only means job tools/native policy; it does not mean no CLI state changes. Claude and Antigravity sandbox terminal commands; their in-process file tools use native permission controls. Antigravity documents that unavailable sandbox support can degrade to interactive approval; unattended jobs cannot answer those approvals. Treat requested settings as configuration, not attestation that every native tool is inside one OS boundary.

Native sandbox details: [Codex](https://learn.chatgpt.com/docs/sandboxing), [Grok](https://docs.grok.com/build/features/sandbox), [Claude](https://code.claude.com/docs/en/sandboxing), [Antigravity](https://antigravity.google/docs/sandbox?tab=cli).

Native CLI use stays within each provider's terms. The extension runs published, unmodified CLI binaries through their documented headless and sandbox/permission interfaces. It leaves authentication to each CLI, does not read or pool credentials, does not resell or intermediate access for other users, and does not scrape provider sites, harvest outputs, train competing models, or bypass limits. It captures only the documented non-interactive output for the task it ran.

Account terms depend on how each CLI authenticates:

- **Codex:** ChatGPT sign-in uses OpenAI's [Terms of Use](https://openai.com/policies/row-terms-of-use/) and [Service Terms](https://openai.com/policies/service-terms/). API and business accounts use the OpenAI Services Agreement.
- **Claude Code:** Free, Pro, Max, and Ultra use Anthropic's [Consumer Terms](https://www.anthropic.com/legal/consumer-terms). Team, Enterprise, and API use the [Commercial Terms](https://www.anthropic.com/legal/commercial-terms). Anthropic's [Claude Code legal page](https://code.claude.com/docs/en/legal-and-compliance) requires the unmodified binary and permits subscription OAuth for ordinary individual use, not for intermediating other users' access.
- **Grok:** `XAI_API_KEY` uses xAI's [Enterprise Terms](https://x.ai/legal/terms-of-service-enterprise) and [Acceptable Use Policy](https://x.ai/legal/acceptable-use-policy). Consumer sign-in uses the [Consumer Terms](https://x.ai/legal/terms-of-service).
- **Antigravity:** the [Additional Terms](https://antigravity.google/terms) permit calling the unmodified CLI in headless mode from another harness. Google records and stores Interactions and may use consumer interactions to improve its products, so do not send material you are not permitted to share.

Consumer plans can have different data-use and automation rules from API or commercial accounts. Check the account that authenticates each CLI before sending sensitive code or using jobs for continuous automation. This is an operational summary, not legal advice.

Pi Jobs is an independent project, not affiliated with or endorsed by OpenAI, Anthropic, xAI, Google, or the maintainers of Pi. Product names and icons belong to their owners.

Pi writers use tool restrictions and workspace leases, not an OS sandbox for bash. Leases coordinate participating jobs; external editors remain possible. Cleanup covers owned process groups, not descendants that deliberately escape them. Interrupted writer launches and unconfirmed cleanup leave leases quarantined for inspection.

History is stored under Pi's configured agent directory (`getAgentDir()`, normally `~/.pi/agent`), in `jobs/` and `job-locks/`. Job prompts, answers, logs, file paths and observations can be sensitive. Never commit runtime state or credentials. Records written by an earlier build are read forward: the pointer and persistence fields are upgraded on read. An older build reading a record from this build still reads it, and shows the pointer state without its reason.

A quarantined lease stays until you clear it. When a writer cannot confirm process cleanup the job reports `write lease remains quarantined` and its workspace stays closed to other writers, because a child that was never recorded may still be editing. Confirm no process from that job is running, then remove `<agentDir>/job-locks/<job-id>.json` to release it.

Native editing smoke checks use disposable repositories and verify actual files and cleanup. On 2026-12-15, Codex 0.177.4, Claude Code 2.1.347, Antigravity 1.5.31, and Grok 1.0.77 passed live write checks on macOS. Read-only smoke, edit-denial, and cancellation checks also passed for those builds. Linux native-CLI integration remains unverified. Custom modules that declare `workspaceWrite: true` must supply a `writeGate`; modules without one are rejected at config load.

## Adding a CLI backend

The five built-ins are standalone modules under `src/backends/`: `pi`, `codex`, `claude`, `grok`, and `antigravity`. To add another CLI agent, create a local adapter module, list its absolute path in `~/.pi/agent/jobs-backends.json`, and reload Pi. No core change is needed.

1. **Verify the installed CLI first.** Inspect `--version`, the non-interactive help, auth flow, and a real sample of its JSONL/text output. Identify the authoritative terminal event and the flags that enforce its sandbox, read-only mode, permissions, and output format. Never use `--yolo`, `--dangerously-bypass-approvals-and-sandbox`, or any equivalent sandbox/approval bypass. Do not read or pool credentials.
2. **Create the module.** Use an absolute path such as `~/.pi/agent/jobs-backends/my-cli.ts`. A module default-exports `{ policy, createAdapter(env) }` (or an array of definitions). The shared `src/backend-api.ts` exports the types and helpers shown below.
3. **Start read-only.** Set `workspaceRead: true`, `workspaceWrite: false`, and `supportsExtraWriteRoots: false` until the CLI's read-only policy and live workspace behavior are verified. For `research`, restrict the CLI to its native web tools and private scratch space.
4. **Enable writes only after validation.** Set `workspaceWrite: true` only with a `policy.writeGate` that checks a validated CLI version range and returns a clear refusal message. Test writes in a disposable repository and verify cleanup and lease behavior.
5. **Register and test.** Add the module path to `jobs-backends.json`, run `/reload`, and check `jobs {"action":"backends"}` for the backend and any config warnings. Run a read-only job, then a write job if enabled. Run `npm run check`; for a Pi-based module, `npm run test:module` runs the live configured-module proof.

### Configuration

```json
{
  "schemaVersion": 1,
  "modules": ["/Users/you/.pi/agent/jobs-backends/my-cli.ts"],
  "disabled": ["grok"],
  "overrides": {
    "my-cli": { "enabled": true, "timeouts": { "defaultMs": 600000, "maxMs": 3600000 } }
  }
}
```

`modules` accepts existing absolute file paths only. `disabled` hides built-in or configured backends. `overrides` supports per-backend `enabled` and timeouts (`100` to `3600000` milliseconds). `defaults` applies session defaults (`backends`, `mode`, `notify`, `timeoutMs`, `idleTimeoutMs`, `budgetUsd`, `maxSteps`, `tags`) when a request omits them; see [docs/backends.md](docs/backends.md). Invalid config is reported through `jobs {"action":"backends"}` and never removes the built-ins. Project directories cannot auto-load code.

### Module contract

```ts
import {
  beginNativeInput,
  createNativeAdapter,
  prepareNative,
  probeExecutable,
  type BackendDefinition,
  type BackendPolicy,
  type DriverProtocol,
  type RunSpec,
} from "file:///absolute/path/to/pi-jobs/src/backend-api.ts";

const policy: BackendPolicy = {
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
};

const probe = (env: NodeJS.ProcessEnv, signal?: AbortSignal) =>
  probeExecutable({
    backend: policy.id,
    executable: "my-cli",
    helpArgs: ["exec", "--help"],
    requiredFlags: ["--json", "--sandbox"],
    capabilities: {
      progress: "events",
      cancellation: "terminate-only",
      modelSelection: true,
      effortSelection: true,
      steer: false,
      resume: false,
    },
    env,
    ...(signal ? { signal } : {}),
  });

const prepare = (spec: RunSpec, env: NodeJS.ProcessEnv) =>
  prepareNative(spec, env, {
    command: "my-cli",
    buildArgs: ({ write }) => [
      "exec",
      "--json",
      "--sandbox",
      write ? "workspace-write" : "read-only",
      "-",
    ],
  });

const protocol = (): DriverProtocol => ({
  initialize: async (ctx) => {
    await beginNativeInput(ctx);
  },
  receive(record, ctx) {
    // Replace with the CLI's verified authoritative terminal event.
    if (record.type === "result") {
      const ok = record.status === "success";
      ctx.complete({
        outcome: ok ? "succeeded" : "failed",
        text: typeof record.text === "string" ? record.text : "",
        usage: { completeness: "unknown" },
        cleanupConfirmed: true,
        ...(ok
          ? {}
          : {
              error: {
                code: "native_failure",
                message: "CLI reported a terminal failure.",
              },
            }),
      });
    }
  },
});

const definition: BackendDefinition = {
  policy,
  createAdapter: (env) =>
    createNativeAdapter({
      backend: policy.id,
      env,
      probe: (signal) => probe(env, signal),
      prepare,
      protocol,
      // When workspaceWrite is true, add:
      // writeGate: policy.writeGate,
    }),
};

export default definition;
```

`createNativeAdapter` and `runCliProtocol` own process spawning, cancellation, cleanup, result metadata, and output redaction. The module owns only its probe flags, argv preparation, write gate, and native protocol event handling. Existing modules under `src/backends/` are working examples, including RPC (`pi`), JSON events (`codex`), stream-json (`claude`/`antigravity`), and streaming-json (`grok`). `docs/backends.md` has the full policy field list and Muse Code checklist. For a built-in contribution, add `src/backends/<id>.ts`, import its definition in `src/builtins.ts`, and add tests; local modules only need the config entry.

## Planned batch inference

The next design adds `execution:"batch"` for asynchronous provider-managed inference, starting with OpenRouter. It includes persistent tracking across Pi sessions, per-request results, safe recovery after uncertain submissions, and honest provider cancellation capabilities. It is **not implemented in the current tool schema**; a `:batch` model suffix alone does not enable it. See [the batch-jobs design](docs/batch-jobs.md) for the proposed API, state machines, storage, and implementation sequence.

## Develop

```sh
npm ci --ignore-scripts
npm run check
npm pack --dry-run
```

Default tests use fake agents and temporary repositories and send no model requests. CI checks native invocation/configuration contracts, protocol handling, process cleanup, and workspace coordination on Ubuntu. A macOS job is available through the workflow_dispatch input because GitHub-hosted macOS runner capacity is unpredictable. CI does not claim to validate each installed native sandbox without the explicit live checks. Live checks incur model usage and require a deliberate opt-in:

```sh
npm run test:live -- codex
npm run test:workspace -- codex grok antigravity
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [architecture](docs/architecture.md), and [release checklist](docs/releasing.md). The package follows [Pi's package contract](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md). MIT licensed; see [LICENSE](LICENSE).
