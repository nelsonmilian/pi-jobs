---
name: jobs
description: Run and manage bounded background tasks with the jobs extension through Pi, Codex, Claude Code, Grok, or Antigravity, or add a local CLI backend adapter. Use when delegating project review, implementation, or native web research, selecting job models and reasoning, limiting, chaining, isolating, collecting and stopping jobs, or integrating another CLI agent.
---

# Jobs

Use the `jobs` tool for delegated work within the user's task and authorization. Each run starts with fresh context: give it a concrete task, relevant background, constraints, and a checkable completion condition. The parent conversation is not inherited. Jobs are told not to delegate, commit, push, or switch branches, so integrating their changes is your step.

## Choose execution and access

`backends` selects the **executor**, not the model provider:

- `pi` runs Pi with its configured provider authentication and model integrations, with optional explicit model extensions.
- `codex`, `claude`, `grok`, and `antigravity` run each native CLI's own agent, authentication, and tools under that provider's account terms and data-use rules. Do not share accounts, intermediate access for other users, or bypass provider limits. Antigravity may record interactions, so avoid confidential content unless the account's terms allow it.
- A job can select up to five distinct backends, once each. For multiple Pi agents, start separate jobs. Pi runs workspace jobs only; native CLIs also support research mode.

Use `jobs {"action":"backends"}` when you need capability descriptions. It includes built-ins and configured backends, but does not list account-specific models or verify login. Configured backends follow their registered modes, permissions, and timeout policies; do not assume only the five built-ins exist.

Choose `mode` explicitly:

| Work | Parameters |
| --- | --- |
| Project review | `mode:"workspace"`; read-only by default; optionally supply `refs`. |
| Project editing | `mode:"workspace", write:true`; exactly one primary backend. |
| Native web research | `mode:"research"`; native backends only; supply `task` and `context`. |

Paths and permissions for workspace jobs:

- `cwd` sets the job's folder, absolute or relative to the conversation folder (the default). It must exist. With `write:true` it is also the default writable root, so point it only at folders the user's task covers.
- `refs` names files or directories to inspect, without granting writes. Relative `refs` and `writeRoots` resolve from the job's `cwd`.
- `writeRoots` adds intentional writable roots and requires `write:true`. Roots normalize to their Git worktree root, or to the canonical directory outside Git. Grok rejects additional `writeRoots`.
- `transcript:true` explicitly shares the parent transcript file when available (Pi only).

Read-only jobs may fan out to several backends. Overlapping writers are rejected with `workspace_busy`: collect the active writer first, chain the next one with `dependsOn`, or isolate it with `worktree:true`. Do not delete a lease to force admission. Native jobs use each CLI's own sandbox and file/tool permission controls, whose scope varies; Pi write roots coordinate jobs but do not OS-sandbox its bash tool. See [README.md](../../README.md) for the exact boundaries.

Research jobs receive task/context and restricted native web tools in private scratch space. They cannot take workspace refs, transcripts, worktrees, or write permissions. Ask for source URLs and evidence when research needs verification; selecting a backend does not prove it searched.

## Select model and reasoning

Both fields are optional. Omit them to use backend defaults; preserve an explicit user selection. For one backend, use strings:

```json
{
  "action": "start",
  "backends": ["claude"],
  "mode": "workspace",
  "model": "sonnet",
  "reasoning": "high",
  "task": "Review the job lifecycle for races. Cite file locations and propose fixes; do not edit."
}
```

For several backends, use maps keyed by **backend**:

```json
{
  "action": "start",
  "backends": ["pi", "claude"],
  "mode": "workspace",
  "model": {"claude": "sonnet"},
  "reasoning": {"pi": "high", "claude": "medium"},
  "task": "Review the same design independently and identify the most consequential failure modes."
}
```

A Pi model can be `provider/model-id` or a configured virtual model. Native models use that CLI's IDs or aliases. Pi child jobs disable normal extension discovery; a virtual model or provider extension is available only when the user configures `PI_JOBS_PI_EXTENSIONS`. `reasoning` maps to Pi `--thinking`, Codex `model_reasoning_effort`, Claude/Antigravity `--effort`, and Grok `--reasoning-effort`. Supported levels depend on the model and CLI. There is no universal level list or automatic model discovery; input syntax is checked here and compatibility is checked by the backend. Do not silently substitute an explicitly requested model or effort after rejection.

## Start

```json
{
  "action": "start",
  "backends": ["codex"],
  "mode": "workspace",
  "write": true,
  "task": "Implement the agreed cancellation fix. Preserve unrelated edits, run the relevant checks, and report changed files and results.",
  "context": "Include the agreed behavior and relevant file locations here."
}
```

`start` returns a job ID immediately unless you pass `waitTimeoutMs` for an inline wait. Add options only when the work needs them:

- **Label:** `name` is a short label used in the job ID and notifications. `tags` (up to eight) group related jobs in the Jobs pane.
- **Notify:** `brief` (default) sends a completion pointer. `on-failure` sends one only when the job does not fully succeed, including partial results; use it for routine jobs you will collect anyway. `none` stays silent. `full` is a deprecated alias for `brief`.
- **Chain:** `dependsOn` takes up to eight job IDs. The job waits for them to settle, then gets their result text as context (first 8000 characters each). Partial success counts; a failed, stopped, or missing dependency fails this job before it launches. Waiting does not use up `timeoutMs`.
- **Isolate:** `worktree:true` runs a write job in a fresh git worktree on a new branch, so writers can work in parallel. `branch` names the branch and implies `worktree:true`. See below.
- **Back up:** `fallbacks` lists backends tried one at a time only if every primary fails, including by timeout, but not after a budget or step-limit stop or after you stop the job. Write jobs may use them; a fallback writer starts from whatever the failed run left behind. A string `model` or `reasoning` also applies to fallbacks, so use a map keyed by the primary when the value is backend-specific.
- **Structure:** `resultSchema` (a JSON Schema object) makes the backend return JSON and validates it; `format:"json"` alone accepts any object. A valid result carries a parsed `json` field; an invalid one fails with `invalid_json_result`. Validation covers types, enums, required and additional properties, items, and length/number bounds, not `pattern`, `anyOf`, or `$ref`.
- **Environment:** `env` passes extra variables to the CLI process. They are never stored in the job record, but they are visible in your tool call, so do not pass secrets there; use the CLI's own authentication.

An isolated writer with a backup:

```json
{
  "action": "start",
  "backends": ["codex"],
  "fallbacks": ["claude"],
  "mode": "workspace",
  "write": true,
  "branch": "jobs/cancel-fix",
  "timeoutMs": 1800000,
  "idleTimeoutMs": 300000,
  "notify": "on-failure",
  "tags": ["cancellation"],
  "task": "Implement the agreed cancellation fix, run the relevant checks, and report changed files and results.",
  "context": "Include the agreed behavior and relevant file locations here."
}
```

A dependent review with a structured result:

```json
{
  "action": "start",
  "backends": ["claude"],
  "mode": "workspace",
  "cwd": "packages/api",
  "dependsOn": ["<first job ID>"],
  "resultSchema": {
    "type": "object",
    "required": ["verdict", "findings"],
    "properties": {
      "verdict": {"type": "string", "enum": ["pass", "fail"]},
      "findings": {"type": "array", "items": {"type": "string"}}
    }
  },
  "task": "Check the previous job's claims against the code. List each unsupported claim as a finding."
}
```

Worktree jobs need a git repository and `write:true`. They start from the `HEAD` commit, so uncommitted edits and ignored files such as `node_modules` are absent. Changes stay uncommitted in the kept worktree, so merging the branch alone does not bring them over: get the path from `diff`, then review and integrate from there. To have another job review it, collect the writer first, then start the reviewer with `cwd` set to that path. A run with no changes (ignored files do not count) removes its worktree and branch.

## Persistent agents (Pi Roam tool only)

These actions exist on the Pi Roam `jobs` tool. The Pi CLI extension's `jobs` tool does not expose `agent`, `agents`, or `start` with `agent`; on Pi CLI, start ordinary one-shot jobs instead.

A persistent agent is a named native session of one CLI backend, bound to a workspace, with a standing role. Use one when the same project needs a long-lived specialist the main agent sends turns to (a reviewer, an implementer, a researcher) so the specialist keeps its own context and the main conversation keeps only receipts. A turn is an ordinary job: one process, deadlines, write lease, report and completion pointer; the run resumes the agent's native session (`claude --resume`, `codex exec resume`, `agy --conversation`, `grok --resume`, `pi --session-id`).

- `jobs {"action":"agent","agent":"claude","backend":"claude","cwd":"<folder>","role":"<standing role>"}` defines or updates an agent; add `write:true` (and optional `writeRoots`), `model`, `reasoning` as needed. `reset:true` forgets its session, `delete:true` removes it.
- `jobs {"action":"agents"}` lists them: backend, workspace, idle/running, turns, session id.
- `jobs {"action":"start","agent":"claude","task":"…"}` sends a turn. It runs on that agent's backend, in its workspace, with its role as context, and resumes its session; the agent's first turn starts and persists a new session, whose id is recorded when the turn settles. Do not pass `backends`, `fallbacks`, `cwd` or `write` with `agent`: the agent's own settings apply. One turn runs per agent at a time (`agent_busy` otherwise); wait for or stop the running turn first.
- Agent records live in `~/.pi/agent/jobs/agents/<name>.json`, shared by Pi and Pi Roam; they hold no credentials. The CLI's own session store keeps the conversation.

## Set limits

All times are **milliseconds**.

| Field | Stops when | Run result |
| --- | --- | --- |
| `timeoutMs` | A backend run reaches its deadline. Default 600000 (10 minutes), maximum 3600000 (1 hour). | `timed_out` |
| `idleTimeoutMs` | A run reports no progress for this long. | `timed_out`, with a note |
| `maxSteps` | The job's combined tool/status steps reach this count. | `step_limit_exceeded` |
| `budgetUsd` | The job's reported cost reaches this amount. | `budget_exceeded` |

- `waitTimeoutMs` is not a limit on the job. It only bounds the caller's wait; a wait timeout or aborted waiter leaves execution running.
- Set `idleTimeoutMs` above the longest silent command you expect, such as a full test run.
- Do not rely on `budgetUsd` as a hard cap. Pi reports cost as assistant turns finish, but native CLIs report it only when a run ends or not at all, so a single native run cannot be stopped midway by `budgetUsd`. Bound spending with `timeoutMs` and `maxSteps`.
- A fallback is not started after a budget or step-limit stop.

## Collect and manage

Continue independent work, then collect:

```json
{"action":"wait","jobId":"<returned job ID>","waitTimeoutMs":20000}
```

| Action | Use |
| --- | --- |
| `wait` | Wait for a job and read its report. |
| `status` | Without `jobId`, list recent jobs; with it, read a snapshot or report now. |
| `log` | Read the action log from byte offset `since` (continue from `next`), or search it with `query`, for example `jobs {"action":"log","jobId":"...","query":"timeout"}`. |
| `diff` | After a job settles, list its changed and removed paths, plus its worktree path and branch. It shows paths and a diffstat, not hunks. |
| `stop` | Cancel a job. |
| `prune` | Delete the stored records, reports, and logs of this session's settled, read jobs: all, or one `jobId`. Kept worktrees stay on disk, so note their paths first, and do not prune a job another still depends on. |

- A `wait` can return an active snapshot or partial results: check `phase` and each backend outcome, then collect again when necessary. Do not resubmit merely because a wait timed out.
- A `status` read counts as read the way `wait` does, so a job whose results were all shown stops waiting to notify.
- If a report is truncated, its receipt names the result ids that were dropped. Raise `maxChars` up to 60000 or call again: the next read shows unread results first. Only results returned whole count as read, so a dropped result still sends its own pointer.
- The action log records progress items and the final result, not the full native CLI transcript. Progress is best-effort and may be sparse or absent depending on the backend.
- Completion pointers contain the job id, status, and report and log paths, not the results. Collect the report rather than treating the pointer as the result.

Completed turns are claims, not proof of task completion. Inspect reported changes, actual diffs, and validation before integrating or repeating results. A backend may complete successfully while reporting it could not perform the task. One backend can fail while another succeeds. Schema-valid JSON is still only a claim. Unknown usage is not zero.

Jobs belong to their session and stop on exit, reload, or session replacement; `detach:true` is unsupported.

If a backend reports authentication, model compatibility, or an unsupported CLI version, report that cause and use the corresponding CLI's supported setup/version-validation path. Do not weaken permissions, bypass version checks, or retry repeatedly without a relevant change.

Tool calls and completion notices render as conversation cards. In Pi, `/jobs side` toggles a persistent read-only board on the right edge for the user, and `/skill:jobs` explicitly loads these instructions. Pi Roam shows jobs in a Jobs pane. Use the tool to act on jobs.

## Session defaults

The user can set defaults for omitted `start` fields under `defaults` in `~/.pi/agent/jobs-backends.json`: `backends`, `mode`, `notify`, `timeoutMs`, `idleTimeoutMs`, `budgetUsd`, `maxSteps`, and `tags`. Other fields have no configurable default.

```json
{
  "schemaVersion": 1,
  "defaults": {
    "backends": ["pi"],
    "notify": "on-failure",
    "idleTimeoutMs": 300000,
    "tags": ["review"]
  }
}
```

Explicit request fields override these defaults. Pass `backends` and `mode` yourself when they matter: a default list of several backends rejects a write job, and a default of `research` rejects `refs` and `write`. The file applies to every session and loads at startup or `/reload`; edit it only when the user asks. `jobs {"action":"backends"}` reports config warnings.

## Add a CLI backend

When the user asks to add another CLI agent, do not hard-code it in Pi Jobs. Use a local module and config entry unless the user explicitly wants a built-in contribution.

1. Inspect the installed CLI before writing code: `--version`, the non-interactive subcommand `--help`, authentication flow, and a real sample of output. Confirm its authoritative terminal event, sandbox/read-only flags, permission behavior, and how model and reasoning selections map to argv. Never use `--yolo` or any equivalent approval/sandbox bypass; never read, pool, or scrape CLI credentials or provider sites.
2. Create an absolute-path module under `~/.pi/agent/jobs-backends/<id>.ts`. Import the supported API from `src/backend-api.ts` by absolute file URL: `probeExecutable` for version and required-flag checks, `prepareNative` for scratch/workspace setup and env scrubbing, `createNativeAdapter` plus `runCliProtocol`/`DriverProtocol` and `beginNativeInput` for spawn, cancellation, cleanup, metadata, and redaction. Existing modules in `src/backends/` are references; use only argv arrays, never shell command strings.
3. Define `policy` with `id`, `label`, `modes`/`defaultMode`, `workspaceRead`, `workspaceWrite`, `supportsExtraWriteRoots`, `timeouts` (must be at most 3600000 ms), `auth`, `tools`, `interface`, `model`, and optional aliases/prompt hints/model validation. Start with `workspaceWrite: false` and `supportsExtraWriteRoots: false`. A backend claiming `workspaceWrite: true` must provide `policy.writeGate` (`supported(version)` and `message(version)`); writes must fail closed outside a validated version range. Research support must restrict the CLI to native web tools and private scratch space.
4. Register the module in `~/.pi/agent/jobs-backends.json` with `schemaVersion: 1` and an absolute `modules` path. Disable conflicting backends or set timeout overrides there if needed. Run `/reload`, call `jobs {"action":"backends"}` to check the backend and config warnings, and confirm it is listed before using it.
5. Test with a tiny read-only workspace job first. Only after the read path and CLI policy are verified, test `write: true` in a disposable Git repository with a version gate and confirm edits, reports, cleanup, and lease release. Run `npm run check`; `npm run test:module` is the live Pi-based configured-module proof. Report any unverified platform, sandbox, or event-schema behavior instead of claiming support.

For a built-in contribution, put the module in `src/backends/<id>.ts`, add its definition/policy to `src/builtins.ts`, and add unit plus live coverage. For a local module, leave the core untouched and keep the config and module path documented for the user.
