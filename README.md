# Pi Jobs

Run bounded background work through **Pi, Codex, Claude Code, Grok, or Antigravity** using one `jobs` tool. Each backend keeps its native authentication and agent tools. A shared runtime handles execution deadlines, cancellation, workspace ownership, reports, and completion pointers.

This is an early private preview. The repository is private and npm publishing is disabled while compatibility and release readiness are established.

## Install

Requires Node.js 24 or newer and Pi. The host extension and skill loader are tested against Pi 1.5.2. Install only the native CLIs you intend to use and authenticate them separately. Install the sandbox dependencies required by each CLI on your platform. This extension requires POSIX process groups; native Windows is unsupported. Native sandbox support and scope are determined by the selected CLI.

While the repository is private, clone it using your GitHub credentials and install the local package:

```sh
gh repo clone nelsonmilian/pi-jobs
cd pi-jobs
npm ci --ignore-scripts
pi install .
```

Run `/reload` in Pi. Avoid loading another copy of the jobs extension at the same time. Once repository access is available, Pi also supports `pi install git:github.com/nelsonmilian/pi-jobs`.

The package registers its bundled [jobs skill](skills/jobs/SKILL.md) on startup and reload, and the active tool tells the agent to read it before delegating. `/skill:jobs` loads it explicitly. `/jobs` opens the inspection panel. `/worker` and `/advisor` are Pi/native filters of that panel.

## Use

Start a read-only project review with Pi:

```json
{"action":"start","backends":["pi"],"mode":"workspace","task":"Review cancellation handling and identify races. Cite relevant files."}
```

Allow a native agent to edit the current project:

```json
{"action":"start","backends":["codex"],"mode":"workspace","write":true,"task":"Implement the agreed fix and run relevant checks. Report changes and validation."}
```

Research with native tools:

```json
{"action":"start","backends":["grok","antigravity"],"mode":"research","task":"Research this question and cite primary sources","context":"The question and background"}
```

Collect the report using the returned ID:

```json
{"action":"wait","jobId":"<returned job ID>","waitTimeoutMs":20000}
```

Other actions are `backends`, `status`, `log`, and `stop`. `backends` describes profiles; it does not discover account-specific model lists or prove login availability. Model output is a claim: inspect actual diffs and validation before integrating results.

## Options

| Field | Behavior |
| --- | --- |
| `backends` | Defaults to `["pi"]`. Native names: `codex`, `claude`, `grok`, `antigravity`. |
| `task`, `context` | A bounded task plus explicit background. Runs start with fresh context. |
| `mode` | `workspace` reads the current project; `research` uses restricted native web tools in private scratch space. |
| `write` | Default false. Enables edits and commands; requires exactly one backend. |
| `refs` | Additional files/directories to inspect, without granting writes. |
| `writeRoots` | Additional authorized roots; requires `write:true`. Roots canonicalize to a Git worktree root or directory. Grok currently supports only its current workspace and rejects additional roots. |
| `transcript` | Opt-in access to the parent session transcript file in workspace mode. |
| `model`, `reasoning` | Strings or maps keyed by backend. Supported values depend on the CLI/model. |
| `timeoutMs` | Per-run execution deadline in milliseconds. Pi: default 600000, max 3600000. Native: default 180000, max 300000. |
| `waitTimeoutMs` | Caller wait budget. On `start`, optionally waits inline; separate `wait` defaults to 20000. |
| `notify` | `brief` sends a completion pointer; `none` stays silent. `full` is a deprecated alias for brief. |

Mode defaults to workspace for Pi or workspace inputs; otherwise native-only jobs default to research. Research accepts task/context, without refs, transcript, or writes. Workspace jobs use the parent cwd; there is no per-job `cwd` field. Read-only jobs can fan out. Overlapping write jobs conflict rather than race.

Aborting a wait leaves execution running. Use `stop` to cancel. Jobs are session-owned and stop on exit, reload, or session replacement. `detach:true` is unsupported. A report settles after process cleanup, workspace observations, and a persistence attempt. Unknown cost is not zero.

## Models and custom Pi integrations

Pi uses its configured model providers and authentication. Native backends use their own CLI model identifiers and accounts. Reasoning maps to Pi `--thinking`, Codex `model_reasoning_effort`, Claude/Antigravity `--effort`, and Grok `--reasoning-effort`. A model may reject a requested effort.

```json
{"action":"start","backends":["claude"],"mode":"workspace","model":"sonnet","reasoning":"high","task":"Review this project without editing"}
```

Pi child jobs disable general extension discovery, MCP, skills, context files, and prompt templates. To enable a trusted model/provider extension in children, explicitly set `PI_JOBS_PI_EXTENSIONS` to a JSON array of existing absolute extension paths before starting the parent Pi process. No personal router path is assumed. A virtual model registered only in the parent is unavailable in a child unless its defining extension is explicitly loaded there. Enabling an extension runs its code with the child process's permissions.

## Compatibility and boundaries

Writes are version-gated: Pi 1.5.0, Codex 0.167.0, Claude Code 2.1.319, Grok 1.0.70, Antigravity 1.4.12. Pi 1.5.2 host loading is tested, but child writes on that version remain gated pending a dedicated compatibility check. A newer installed CLI does not automatically gain write support. Unknown profiles fail closed; there is no permissive retry.

Native CLIs launch directly, using their supported sandbox and tool-permission interfaces:

| Backend | Execution policy |
| --- | --- |
| Codex | `--sandbox read-only` or `workspace-write`, with `approval_policy="never"`; explicit extra write roots use `--add-dir`. |
| Grok | `--sandbox read-only` or `workspace`, with narrow tool lists and `dontAsk` permissions. Additional write roots are rejected. |
| Claude | Native Bash sandbox enabled, `failIfUnavailable:true`, unsandboxed retries disabled, and sandbox auto-approval. File writes use root-scoped tool permissions, with referenced roots outside the write roots write-denied. |
| Antigravity | `--sandbox`, session-only `enableTerminalSandbox:true`, and `proceed-in-sandbox` for writers. No blanket command allow rule; unsandboxed grants are denied. Read-only jobs deny file writes and commands. |

There is no extension-owned seatbelt/bubblewrap wrapper or sandbox fallback. The native CLIs control their dependencies, supported platforms, temporary/state access, network policy, and managed-setting precedence. Read-only means job tools/native policy; it does not mean no CLI state changes. Claude and Antigravity sandbox terminal commands; their in-process file tools use native permission controls. Antigravity documents that unavailable sandbox support can degrade to interactive approval; unattended jobs cannot answer those approvals. Treat requested settings as configuration, not attestation that every native tool is inside one OS boundary.

Native sandbox details: [Codex](https://learn.chatgpt.com/docs/security), [Grok](https://docs.x.ai/build/features/sandbox), [Claude](https://code.claude.com/docs/en/sandboxing), [Antigravity](https://antigravity.google/docs/sandbox?tab=cli).

Pi writers use tool restrictions and workspace leases, not an OS sandbox for bash. Leases coordinate participating jobs; external editors remain possible. Cleanup covers owned process groups, not descendants that deliberately escape them. Interrupted writer launches and unconfirmed cleanup leave leases quarantined for inspection.

History is stored under Pi's configured agent directory (`getAgentDir()`, normally `~/.pi/agent`), in `workers/`, `advisors/`, and `job-locks/`. Job prompts, answers, logs, file paths and observations can be sensitive. Never commit runtime state or credentials.

Native editing smoke checks use disposable repositories and verify actual files and cleanup. Claude has an account authentication failure; its native settings/protocol contracts pass, but successful live editing remains unverified on that account. Linux native-CLI integration remains unverified.

## Planned batch inference

The next design adds `execution:"batch"` for asynchronous provider-managed inference, starting with OpenRouter. It includes persistent tracking across Pi sessions, per-request results, safe recovery after uncertain submissions, and honest provider cancellation capabilities. It is **not implemented in the current tool schema**; a `:batch` model suffix alone does not enable it. See [the batch-jobs design](docs/batch-jobs.md) for the proposed API, state machines, storage, and implementation sequence.

## Develop

```sh
npm ci --ignore-scripts
npm run check
npm pack --dry-run
```

Default tests use fake agents and temporary repositories and send no model requests. CI checks native invocation/configuration contracts, protocol handling, process cleanup, and workspace coordination on macOS and Linux. It does not claim to validate each installed native sandbox without the explicit live checks. Live checks incur model usage and require a deliberate opt-in:

```sh
npm run test:live -- codex
npm run test:workspace -- codex grok antigravity
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [architecture](docs/architecture.md), and [release checklist](docs/releasing.md). The package follows [Pi's package contract](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md). MIT licensed; see [LICENSE](LICENSE).
