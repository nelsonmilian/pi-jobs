---
name: jobs
description: Run and manage bounded background tasks with the jobs extension through Pi, Codex, Claude Code, Grok, or Antigravity, or add a local CLI backend adapter. Use when delegating project review, implementation, or native web research, selecting job models and reasoning, collecting and stopping jobs, or integrating another CLI agent.
---

# Jobs

Use the `jobs` tool for delegated work within the user's task and authorization. Each run starts with fresh context: give it a concrete task, relevant background, constraints, and a checkable completion condition. The parent conversation is not inherited.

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
| Project editing | `mode:"workspace", write:true`; exactly one backend. |
| Native web research | `mode:"research"`; native backends only; supply `task` and `context`. |

Workspace jobs start in `cwd` (the parent session's current directory by default; `cwd` may be absolute or relative to it). Relative `refs` and `writeRoots` resolve from that directory. `refs` identifies files or directories to inspect, without granting writes. `writeRoots` adds intentional writable roots and requires `write:true`; roots normalize to their Git worktree root or canonical directory outside Git. The default writable root is the current workspace. `transcript:true` explicitly shares the parent transcript file when available.

Read-only jobs may fan out to several backends. Write jobs require one primary backend, and overlapping writers are rejected with `workspace_busy`; use `worktree:true` (optionally `branch`) to run a writer in a fresh git worktree on a new branch, keeping changes for review. `fallbacks` names backends tried sequentially if every primary run fails. Collect the active writer before starting another in that workspace. Do not delete a lease to force admission. Native jobs use each CLI's own sandbox and file/tool permission controls, whose scope varies; Pi write roots coordinate jobs but do not OS-sandbox its bash tool. Grok rejects additional `writeRoots`; its native workspace profile permits the current working directory. See [README.md](../../README.md) for the exact boundaries.

Research jobs receive task/context and restricted native web tools in private scratch space. They cannot take workspace refs, transcripts, or write permissions. Ask for source URLs and evidence when research needs verification; selecting a backend does not prove it searched.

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

## Start, work, collect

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

`start` normally returns a job ID immediately. `name` optionally sets a short label used in the id and notifications; `tags` adds up to eight labels for grouping in the Jobs pane. By default a completion pointer is sent when the job settles; `notify:"on-failure"` notifies only when the job does not complete successfully, `notify:"none"` suppresses it, and `full` is a deprecated alias for brief. `env` passes extra environment variables to the CLI process (never stored in the job record). `dependsOn` waits for named jobs to settle successfully and includes their results as context. `format:"json"` with an optional `resultSchema` validates structured results. Continue independent work, then collect with:

```json
{"action":"wait","jobId":"<returned job ID>","waitTimeoutMs":20000}
```

All times are **milliseconds**. `timeoutMs` controls each backend's execution deadline: Every backend defaults to 600000 (10 minutes), maximum 3600000 (1 hour). `idleTimeoutMs` stops a run that produces no progress for that long. `budgetUsd` stops the job when live cost reaches the limit, and `maxSteps` stops it when tool/status steps reach the limit. `waitTimeoutMs` only limits the caller's wait; supplying it to `start` requests an inline wait. A wait timeout or aborted waiter does not stop execution. Use `jobs {"action":"stop","jobId":"<returned job ID>"}` to cancel, `jobs {"action":"diff","jobId":"..."}` for workspace changes, and `jobs {"action":"prune"}` to delete stored files of settled, read jobs.

Use `status` without `jobId` to list recent jobs, or with `jobId` for a snapshot/report. Use `log` for diagnostic progress and live action updates. Log `since`/`next` values are byte offsets. With `query`, `log` searches the per-job action log case-insensitively and returns matching line numbers; use it when a report needs clarification. Example: `jobs {"action":"log","jobId":"...","query":"timeout"}`. The action log records progress items and the final result, not the full native CLI transcript. Progress is best-effort and backend-dependent; it may be sparse or absent depending on the backend. Completion pointers include the job id, status, report path, and action-log path. A `status` read counts as read the way `wait` does, so a job whose results were all shown stops waiting to notify. If a report is truncated, its receipt names the result ids that were dropped. Raise `maxChars` up to 60000 or call again: the next read shows unread results first. Only results returned whole count as read, so a dropped result still sends its own pointer. A `wait` can return an active snapshot or partial results: check `phase` and each backend outcome, then collect again when necessary. Do not resubmit merely because a wait timed out.

Completed turns are claims, not proof of task completion. Inspect reported changes, actual diffs, and validation before integrating or repeating results. A backend may complete successfully while reporting it could not perform the task. One backend can fail while another succeeds. Unknown usage is not zero.

`notify:"brief"` sends a short completion pointer; `none` stays silent. The pointer and rich cards contain paths, not report or log bodies. Call `wait`/`status` or `log` only when the details are needed. Collect the report rather than treating the pointer as the result. Jobs belong to their session and stop on exit, reload, or session replacement; `detach:true` is unsupported.

If a backend reports authentication, model compatibility, or an unsupported CLI version, report that cause and use the corresponding CLI's supported setup/version-validation path. Do not weaken permissions, bypass version checks, or retry repeatedly without a relevant change.

The public tool is `jobs`; there is no full-screen jobs panel. Tool calls and completion notices render as rich conversation cards. `/jobs side` toggles a persistent read-only board on the right edge for the user; it takes no input, so use the tool to act on jobs. `/skill:jobs` explicitly loads these instructions.

## Add a CLI backend

When the user asks to add another CLI agent, do not hard-code it in Pi Jobs. Use a local module and config entry unless the user explicitly wants a built-in contribution.

1. Inspect the installed CLI before writing code: `--version`, the non-interactive subcommand `--help`, authentication flow, and a real sample of output. Confirm its authoritative terminal event, sandbox/read-only flags, permission behavior, and how model and reasoning selections map to argv. Never use `--yolo` or any equivalent approval/sandbox bypass; never read, pool, or scrape CLI credentials or provider sites.
2. Create an absolute-path module under `~/.pi/agent/jobs-backends/<id>.ts`. Import the supported API from `src/backend-api.ts` by absolute file URL: `probeExecutable` for version and required-flag checks, `prepareNative` for scratch/workspace setup and env scrubbing, `createNativeAdapter` plus `runCliProtocol`/`DriverProtocol` and `beginNativeInput` for spawn, cancellation, cleanup, metadata, and redaction. Existing modules in `src/backends/` are references; use only argv arrays, never shell command strings.
3. Define `policy` with `id`, `label`, `modes`/`defaultMode`, `workspaceRead`, `workspaceWrite`, `supportsExtraWriteRoots`, `timeouts` (must be at most 3600000 ms), `auth`, `tools`, `interface`, `model`, and optional aliases/prompt hints/model validation. Start with `workspaceWrite: false` and `supportsExtraWriteRoots: false`. A backend claiming `workspaceWrite: true` must provide `policy.writeGate` (`supported(version)` and `message(version)`); writes must fail closed outside a validated version range. Research support must restrict the CLI to native web tools and private scratch space.
4. Register the module in `~/.pi/agent/jobs-backends.json` with `schemaVersion: 1` and an absolute `modules` path. Disable conflicting backends or set timeout overrides there if needed. Run `/reload`, call `jobs {"action":"backends"}` to check the backend and config warnings, and confirm it is listed before using it.
5. Test with a tiny read-only workspace job first. Only after the read path and CLI policy are verified, test `write: true` in a disposable Git repository with a version gate and confirm edits, reports, cleanup, and lease release. Run `npm run check`; `npm run test:module` is the live Pi-based configured-module proof. Report any unverified platform, sandbox, or event-schema behavior instead of claiming support.

For a built-in contribution, put the module in `src/backends/<id>.ts`, add its definition/policy to `src/builtins.ts`, and add unit plus live coverage. For a local module, leave the core untouched and keep the config and module path documented for the user.
