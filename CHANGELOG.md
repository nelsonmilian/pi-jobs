# Changelog

## Unreleased

### Fixed

- Worktree runs keep their worktree when the workspace observation is incomplete instead of deleting possibly edited files.
- Per-job `env` refuses loader and execution variables (`PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `PI_JOBS_*`, and similar).
- `package.json` `exports` now exposes the package root, `./backend-api`, and `./package.json` alongside the Roam contracts.
- Corrected stale compatibility shims (`command()` and `probeCLI`) for Antigravity `--no-server` and Grok `--disallowed-tools`.

### Changed

- The bundled skill scopes persistent agents to the Pi Roam tool; the Pi CLI `jobs` tool does not expose `agent`/`agents`.
- README and SECURITY.md corrections: validated-write note, Codex/Grok sandbox links, Pi Roam Node requirement, kept worktrees and native session stores, `budgetUsd` caveat, `env` restrictions, non-affiliation note, and persistent-agent scope.
- Roam UI text and card labels cover `diff`, `prune`, `agent`, and `agents`; corrected the job-tab description and two CSS token names.
- Distribution stays git-only (`private: true` remains in `package.json`); docs no longer describe npm publication.

### Validation

- `npm run check`: 147 automated tests passed.

## 0.5.0 - 2026-12-24

### Added

- Clearing settled jobs: a stopped or cancelled job can be removed from the session's board with **Clear** on the job (Jobs pane and job tab) or **Clear stopped** in the Jobs pane, without deleting its stored files; `/jobs clear` does the same for the Pi TUI sidebar. The runtime gains `dismiss(id)` and the Roam board gains `clear({ jobId? })`.

### Fixed

- The packaged tarball (`npm pack`) includes `roam/`, so the Pi Roam plugin and its `./roam/contract` exports travel with the package.

### Changed

- Development dependencies moved to Pi 1.11.0 (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`), with an npm override pinning `semver` to 7.8.6 to clear the audit advisory.
- README and SECURITY.md updated for public release: install paths, tested Pi version, and GitHub private vulnerability reporting. Package metadata adds author, homepage, and issue links.

### Validation

- `npm run check`: 146 automated tests passed.
- Packed tarball installed into a throwaway agent directory with Pi 1.11.0: `jobs` tool visible and one `jobs` skill; with `skills: []`, tool visible and zero skills.
- `npm audit`: 0 vulnerabilities.

## 0.4.1 - 2026-12-23

### Fixed

- The Pi Roam plugin resolves the Pi agent directory the way Pi does (`PI_CODING_AGENT_DIR` when set, with `~` expanded, else `~/.pi/agent`) instead of always `~/.pi/agent`.

### Changed

- Test fixtures use a neutral placeholder project name instead of a real one.

### Validation

- `npm run check`: 144 automated tests passed.

## 0.4.0 - 2026-12-23

### Added

- Persistent agents: a named native session of one CLI backend, bound to a workspace and a standing role, stored under `<agentDir>/jobs/agents/<name>.json`. Actions `agents` (list) and `agent` (define, update, reset, delete); `start` with `agent` runs a turn as an ordinary job of the session and resumes the agent's native session (`claude --resume`, `codex exec resume`, `agy --conversation`, `grok --resume`, `pi --session-id`), one turn at a time, so the specialist keeps its context while the conversation keeps only receipts.
- Job settings: `budgetUsd` and `maxSteps` (stop when cost or steps reach a limit), `idleTimeoutMs` (stop a run with no progress), `notify:"on-failure"` (notify only when a job does not complete successfully), `tags`, `cwd`, `env` (passed to the CLI, never stored in the job record), `dependsOn` (wait for successful jobs and include their results as context), `worktree`/`branch` (run a write job in a fresh git worktree, keeping changes or cleaning up an unchanged tree), `fallbacks` (sequential backends tried if all primaries fail), and `format`/`resultSchema` (JSON result validation with a parsed `json` field).
- Actions `diff` (workspace changes and worktree) and `prune` (delete stored files of settled, read jobs).
- Session defaults under `defaults` in `<agentDir>/jobs-backends.json`.
- Jobs UI: tags chips and worktree branch in the job header; brand icons for backends and model providers; a horizontal job strip instead of an empty side list; job session tabs use one tab that follows the job last opened and jobs no longer auto-open tabs; the running and unread counts moved from the composer chip to a Jobs group in the left sidebar.
- Refreshed the bundled `skills/jobs/SKILL.md` with the new settings, actions, limits, defaults and worktree workflow.
- `maxSteps` counts every tool/status step across the job, including steps trimmed from the visible timeline; Pi reports interim usage per assistant turn so `budgetUsd` can stop it between turns; fallbacks are not started after a budget or step-limit stop.
- Completion notifications arrive as a Jobs card in the transcript; live output shows streaming text, steps and usage.

### Fixed

- Grok research and workspace jobs keep native X search (`x_keyword_search`, `x_semantic_search`, `x_user_search`, `x_thread_fetch`) alongside `web_search` and `web_fetch`. The wrapper now passes the `--disallowed-tools` denylist instead of the `--tools` allowlist, which cannot name the X tools and silently removed them; the research prompt hint names the real X tools.
- Antigravity runs with `--no-server`, so a stopped job's turn cannot attach to a shared server and keep running.

### Validation

- `npm run check`: 143 automated tests passed.
- Live smoke checks: persistent agent turns with Pi and Claude Code resumed their sessions and kept context across turns; a Grok research job called both `x_keyword_search` and `web_search` through the wrapper.

## 0.3.0 - 2026-12-15

### Changed

- Added a `BackendRegistry` and `<agentDir>/jobs-backends.json` config for user adapter modules, disabled backends, and per-backend timeout overrides. Backend IDs are validated IDs rather than a closed enum, so configured CLI agents can be used without core changes; see `docs/backends.md`.
- Ported all five built-ins to standalone `BackendDefinition` modules under `src/backends/` (`pi`, `codex`, `claude`, `grok`, `antigravity`) backed by the shared `runCliProtocol` driver in `src/adapters/driver.ts` and shared native helpers in `src/backends/native.ts`. `src/backend-api.ts` exposes the module-facing types and helpers. A configured `pi-proof` module passed live read and disposable-repository write jobs through the existing Pi/OpenRouter authentication, and read-only live smoke checks passed for all four native CLIs after the port.
- Workspace-writing modules now must declare `policy.writeGate`; module definitions without a gate are rejected at config load, keeping writes fail-closed by default. `createNativeAdapter` accepts arbitrary backend IDs and an optional `writeGate`.
- README and the bundled `jobs` skill now document how to add a local CLI backend through `jobs-backends.json` and `src/backend-api.ts`, including probe, preparation, protocol, write-gate, and live-test steps.
- Hardened backend config loading and admission: modules register atomically, aliases reject collisions, changed modules bypass the import cache on reload, passed env reaches built-in adapters, timeout overrides cap at 3600000, and request admission enforces backend modes plus workspace read/write capabilities.
- Added workflow and executor diagrams at `docs/workflow.png` and `docs/backends.png`.
- Job metadata, reports, and action logs are written under `<agentDir>/jobs/`, which also reserves `jobs/batches/` for the planned batch store.

### Validation

- `npm run check`: 121 automated tests passed.
- The live configured-module proof passed read and disposable-repository write jobs through a `pi-proof` module using Pi 1.10.0 and the existing OpenRouter model routing.
- Read-only live smoke checks passed after the backend module port for Codex 0.177.4, Claude Code 2.1.347, Grok 1.0.77, and Antigravity 1.5.31.

## 0.2.0 - 2026-12-15

### Changed

- Added a generated README hero banner at `docs/banner.png`.
- Grok headless jobs now use `streaming-json`. Grok reports live tool/plan/status progress, concatenated text results, session IDs, and final cost/usage from `end` events. The adapter no longer waits for one final JSON object.
- Completion pointers now name the job report, action-log path, and log-search call. `jobs` action `log` accepts `query` for case-insensitive, line-numbered searches of the per-job action log; `maxChars` bounds the returned matches.
- Removed the legacy compatibility surface: the separate inspection commands, panel filters, request and snapshot fields, kind split, and separate storage path. Higher-level workflows compose on top of `jobs` instead of adding job types inside it.
- Workspace writes are admitted from the validated floor up to a per-backend cap instead of exact release equality, so an ordinary CLI update no longer disables writes. Ranges are floor inclusive and cap exclusive: Pi `>=1.5.0 <2.0.0`, Codex `>=0.167.0 <0.178.0`, Claude Code `>=2.1.319 <3.0.0`, Grok `>=1.0.70 <2.0.0`, Antigravity `>=1.4.12 <2.0.0`.
- The capability probe now checks every flag the adapters invoke, not only the core restriction flags, so a renamed flag is refused before a job runs.
- The runtime is split into `prepareWorkspace`, `executeRun`, `finalizeJob`, and a short `drive` loop. Settled jobs leave the live map after they are read and their completion pointer is terminal; the store remains the source for history, reports, and later reads.
- Type boundaries are tightened across the runtime and adapters. `cli-support` is now TypeScript, backend IDs and job statuses are closed unions, CLI protocol records and persisted/lease records pass runtime guards, `JobSnapshot.runs` is backend-keyed, and `tsconfig` enables `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, and `noImplicitReturns`.
- Grok child jobs disable the Codex-imported sources and session discovery alongside the Cursor and Claude sources.
- Documented provider terms and account boundaries for Codex, Claude Code, Grok, and Antigravity. The extension invokes unmodified CLIs through supported headless interfaces and leaves authentication, billing, and data terms with the account that signs in to each CLI. The README records consumer versus commercial/API terms, Antigravity's Interactions recording, and the prohibition on reselling or intermediating access for other users.
- A build above the cap can be admitted on purpose with `PI_JOBS_UNTESTED_WRITE=1`. The job result then carries a warning naming that build, so the exception stays visible in the record.
- `notification` transitions now go through one pure `transitionNotification` state machine, and `ExecutionState.finalizing` can reconcile a cleanup or transport outcome with an explicit `finalize` event before `settle`. `notification` is a discriminated union, and each variant carries its own reason: `suppressed (read)`, `suppressed (owner_closed)`, `suppressed (owner_gone)`, `disabled (request|no_sink|legacy)`, or `failed: <host message>`. A failure detail sitting on a state that has no failure no longer type-checks. `persistence` names which store write failed instead of latching one bare flag for three of them. Records written by an earlier build are upgraded on read.
- `RunSpec` access is one union. A research run has no `write` field, so an adapter called directly with a research run that asks to write now fails as `invalid_run_spec`. Previously Pi honored the write while the native CLIs silently downgraded to read-only, and the two gates disagreed.
- `JobSnapshot.phase` and the per-run view phases are projections of run state, derived by `jobPhase()` in `machine.ts` and written once by `project()` in `runtime.ts`. Five call sites used to assign the job phase by hand and stored the run phase twice, once in the run state and once in the view.
- The CLI layer moved from one 848-line `src/adapters.ts` into `src/adapters/`: `probe.ts` for capability detection, `write-gate.ts` for the validated version range, `prepare.ts` for argv and sandbox settings, `protocol.ts` for the stream-JSON run, `index.ts` for wiring. `src/adapters.ts` remains as the barrel every caller imports, so no import site changed and nothing moved twice.
- `birthIdentity` moved to `process.ts` beside `pidAlive`, and the lease code to a new `src/leases.ts`. `workspace.ts` re-exports both so its old path still loads, which the lease race test needs because it spawns a subprocess against that file.
- The one-shot compatibility layer is gone. `src/cli-support` now holds only the CLI command builders, selection validation, diagnostics, and redaction that the adapters call.

### Fixed

- The sidebar renders from live in-memory runtime snapshots instead of calling `JobStore.list()` on every redraw. It no longer runs synchronous metadata reads or `/bin/ps` checks per tick, and it tracks the current runtime instead of a stale session closure.
- Active sidebar rows animate with a time-based spinner and show the latest per-job progress line. Animation pauses when the board is hidden or idle.
- `JobStore` read paths are read-only: `paths()` and `read()` normalize IDs with `validId()`, and directory creation/chmod happens only on writes.
- Legacy snapshot reads now fill all required fields and validate results, runs, roots, and metadata shapes instead of casting partial records.
- A fast non-zero CLI exit retains its classified `cli_exit` diagnostic instead of being masked as `protocol_error`. Requested effort is reported for non-Pi configuration events, and stop/timeout clears synthetic preparation errors.
- Unexpected runtime failures are caught and settled instead of becoming unhandled rejections. `JobSnapshot.mode` is required and model/reasoning maps are narrowed to backend keys.
- Development dependencies and lockfile are updated to Pi 1.10.0.
- Grok's `--tools` allowlist named tools that Grok 1.0.77 does not have (`x_search`, `XSearch`, and `write_file`). Grok then keeps its full toolset instead of applying the allowlist, so the task allowlist now uses valid names only, with `write` replacing `write_file` for writers. Grok's description also no longer claims X search support.
- A CLI that stops advertising a required restriction flag now fails as `unsupported_cli_version` and names the missing flags. That probe error used to be swallowed into `adapter_setup_failed`.
- A report cut at `maxChars` no longer stops at the first oversized result. The budget is filled with whatever else fits, the receipt names the result ids that were dropped, and a reader sees unread results before ones it already saw. Previously one long result starved every later one, and a single oversized result acknowledged nothing, so a job stayed unread and re-notifyed forever.
- A Pi run reads its result only after `agent_settled` finishes fetching session totals. A run whose child exits during finalization now keeps the warning that says final usage is unavailable, instead of returning a result object that may miss it.
- Settled jobs with status `timeout` and `interrupted` show `T` and `I`. They used to render the blank placeholder, the same mark as an unknown state.
- A job recovered from a dead owner records an end time and marks its pointer suppressed. It used to settle with no end time, so it showed no elapsed time, and kept a pending notification nothing could ever send.
- A quarantined write lease no longer keeps a stale `launching` flag, and quarantining a lease that was already released no longer writes the file back into existence. The refusal to reclaim a quarantined lease automatically is unchanged on purpose: cleanup that could not be confirmed means the recorded child set may be incomplete, so an operator clears it by removing `<agentDir>/job-locks/<job-id>.json` once nothing from that job is writing.
- A pointer that failed to queue now records why, taken from the host error and capped at 200 characters. The state used to carry one fixed sentence in a separate field that any reader could set on any state.
- Tests: 104 automated cases. Added regression coverage for finalization reconciliation, guarded completion-pointer transitions, malformed pointer/persistence records, malformed lease records, and pruning read settled jobs while preserving historical snapshots.

### Interface

- `/jobs side` toggles a persistent board anchored to the right edge: one row per job with a status mark, short name, and cost, newest first. It opens with `nonCapturing`, so the editor keeps the keyboard, and it omits the `blocked` option, so pi reports no wait on its account. The conversation cards and the `jobs` tool provide detail and actions. It draws only on terminals 140 columns or wider.
- The interactive `/jobs` overlay panel and its shortcuts are removed. `/jobs side` toggles the persistent board; other arguments show a hint. Tool calls and completion notices render as rich conversation cards with status, task, backend, elapsed time, cost, progress, result summaries, workspace changes, and report/log paths. Completion notices are custom messages that still trigger the agent. Jobs use one storage directory and `mode` distinguishes workspace from research.
- `status` with a `jobId` acknowledges the results it returns, the way `wait` does. Reading a report no longer leaves a completion pointer armed.
- One `unreadResults()` helper backs the board visibility, the acknowledge path, and the notification timer. Those three used to write the same predicate differently.
- Sidebar rows read without color: `✓` completed, `✗` failed, `~` partial, `-` cancelled, and `R`/`P`/`S`/`F` for running, preparing, stopping, and finalizing.
- Elapsed time prints only once a run settles, so a frozen tool result no longer shows a clock the live board contradicts seconds later. The live board keeps timing running jobs.

### Validation

- On 2026-12-15, live write jobs succeeded on Codex 0.177.4, Claude Code 2.1.347, Antigravity 1.5.31, and Grok 1.0.77 with OAuth login. Codex 0.177.4 needed `PI_JOBS_UNTESTED_WRITE=1` before its cap was raised to `<0.178.0`; each wrote one file inside a disposable repository and cleaned up. Read-only live smoke checks, read-only edit denial checks, and cancellation checks passed for these builds; their fixture files stayed unchanged and cleanup was confirmed.
- After the state and type refactor, read-only live smoke checks succeeded for Pi 1.10.0, Codex 0.177.4, Claude Code 2.1.347, Grok 1.0.77 with OAuth, and Antigravity 1.5.31.
- Live write jobs succeeded on the three builds the exact gate used to refuse: Pi 1.5.2, Codex 0.169.0, and Claude Code 2.1.325. Each wrote one file inside a disposable repository and touched nothing else, verified from the working tree rather than the transcript. Both routes were exercised: the adapter directly, and the `jobs` tool after a host reload.
- Grok 1.0.77 and Antigravity 1.5.9 were updated and then wrote through the `jobs` tool on 2026-11-16, one verified file each. Under the old exact gate both updates would have disabled writes on the day they landed. The capability probe accepted both new builds, so no restriction flag was renamed or dropped.
- The Pi finalization read is hardening, not a reproduced fault. `runProtocol` copies the result object before returning it, so a warning written after that copy cannot reach the caller. The new stub-CLI fixture passed in 10 runs with the change reverted, so the suite does not reproduce the microtask race on demand; the ordering hazard is read from the source, not demonstrated in CI.
- The record-format change was read against real history, not only fixtures: 35 records under `~/.pi/agent`, written by the pre-union build, render through the new store. Pointer fields come back as tagged states (`queued`, `suppressed`, `disabled`) with no bare strings left, and every report rendered without throwing.

### Known limitations

- A write root given through a symlink is refused by the CLI sandbox. Claude Code denied `Write` under `/tmp/...` and accepted the same job under `/private/tmp/...`. Pass the canonical path.
- The sidebar covers the right columns of the transcript and editor; pi overlays cannot reflow the text behind them. Hide it with `/jobs side` when the covered text matters.
- The record format moved forward, not backward. An older build reading a record written by this one still reads it, and shows the pointer state without its reason.

## 0.1.0 - 2026-11-15

First release of the standalone package.

### Package

- Extract the jobs extension into a standalone Pi package with a bundled usage skill.
- Replace the separate legacy tools with `jobs`.
- Declare both resources in the package manifest: `pi.extensions` lists `./index.ts` and `pi.skills` lists `./skills`. The manifest is the only route to the bundled skill, so a settings filter of `skills: []` or `extensions: []` disables that resource on its own. Load the skill on demand with `/skill:jobs`.
- Document the install paths: a pinned git ref, a one-session `-e` trial, project-local `-l`, a local clone, and a discovered directory. Include verify, update, remove, and partial resource loading.
- Record what each install path does: a discovered directory contributes extensions only, so its skill needs a link or copy under `~/.pi/agent/skills`; `pi remove` deletes the settings entry and, for a git source, the cloned checkout; a configured ref stays pinned across updates; a discovered-directory copy carries `.git` and `node_modules`.

### Jobs

- Support Pi, Codex, Claude Code, Grok, and Antigravity behind one shared lifecycle with `start`, `status`, `log`, `wait`, `stop`, and `backends`.
- Include workspace ownership, bounded cancellation, and structured reports.
- Let read-only jobs fan out across backends. Editing jobs require one backend and `write:true`, so one lease covers exactly one writer.
- Gate write support to the exact tested CLI version per backend: Pi 1.5.0, Codex 0.167.0, Claude Code 2.1.319, Grok 1.0.70, Antigravity 1.4.12. The comparison is equality, not a minimum, so a newer installed CLI gains no write support until it is validated. Unknown profiles fail closed, with no permissive retry.

### Sandboxes and permissions

- Launch native CLIs directly using their own sandboxes and file permissions. Remove the extension-owned seatbelt and bubblewrap layer.
- Replace personal model-router assumptions with explicit child-extension configuration through `PI_JOBS_PI_EXTENSIONS`.
- Redact known credentials from job results and diagnostics.

### Tests

- 63 tests pass with `tsc --noEmit` clean. CI runs the suite on `ubuntu-latest` and `macos-latest` with Node 24.
- Cover the write version gate: accepted, newer, older, and unparseable versions.
- Cover the POSIX platform guard: `submit` refuses `win32` before a job record exists, and accepts the same request on a POSIX platform.
- Cover package resource resolution for the manifest fields: a git source, a local path source, a `skills: []` filter, and a manifest with no `pi.skills` field.
- Assert that `index.ts` registers no `resources_discover` handler, and that the manifest skill path yields one skill on startup and on reload.
- Check install behavior against the installed Pi 1.5.2 binary in throwaway agent directories: the skill loads exactly once, `skills: []` removes it while the tool stays, and a discovered directory loads extensions only.
- Credential redaction is covered at the helper level. The adapter call sites stay with the live smoke scripts.

### Known limitations

- Pi 1.5.2 child writes need a dedicated compatibility check before the write gate widens.
- Successful Claude live editing remains unverified on the author's account.
- Linux native-CLI integration remains unverified.
- Native Windows is unsupported. The extension requires POSIX process groups.
- npm publication stays off. `private` remains in `package.json`.
