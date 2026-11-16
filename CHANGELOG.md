# Changelog

## Unreleased

### Changed

- Workspace writes are admitted from the validated floor up to a per-backend cap instead of exact release equality, so an ordinary CLI update no longer disables writes. Ranges are floor inclusive and cap exclusive: Pi `>=1.5.0 <2.0.0`, Codex `>=0.167.0 <0.170.0`, Claude Code `>=2.1.319 <3.0.0`, Grok `>=1.0.70 <2.0.0`, Antigravity `>=1.4.12 <2.0.0`.
- A build above the cap can be admitted on purpose with `PI_JOBS_UNTESTED_WRITE=1`. The job result then carries a warning naming that build, so the exception stays visible in the record.

### Fixed

- A CLI that stops advertising a required restriction flag now fails as `unsupported_cli_version` and names the missing flags. That probe error used to be swallowed into `adapter_setup_failed`.
- A report cut at `maxChars` no longer stops at the first oversized result. The budget is filled with whatever else fits, the receipt names the result ids that were dropped, and a reader sees unread results before ones it already saw. Previously one long result starved every later one, and a single oversized result acknowledged nothing, so a job stayed unread and re-notifyed forever.
- A Pi run reads its result only after `agent_settled` finishes fetching session totals. A run whose child exits during finalization now keeps the warning that says final usage is unavailable, instead of returning a result object that may miss it.
- Settled jobs with status `timeout` and `interrupted` show `T` and `I`. They used to render the blank placeholder, the same mark as an unknown state.
- A job recovered from a dead owner records an end time and marks its pointer suppressed. It used to settle with no end time, so it showed no elapsed time, and kept a pending notification nothing could ever send.
- Tests: 92 automated cases, up from 63 at the start of this unreleased range. Added the write-gate range boundaries and a stub-CLI test covering both refusal paths, report truncation and acknowledgement, dead-owner recovery, and Pi finalization shape.

### Interface

- `/jobs side` toggles a persistent board anchored to the right edge: one row per job with a status mark, short name, and cost, newest first. It opens with `nonCapturing`, so the editor keeps the keyboard, and it omits the `blocked` option, so pi reports no wait on its account. It is read-only; the `/jobs` panel still does the interaction. It draws only on terminals 140 columns or wider.
- Sidebar rows read without color: `✓` completed, `✗` failed, `~` partial, `-` cancelled, and `R`/`P`/`S`/`F` for running, preparing, stopping, and finalizing.
- The `/jobs` panel draws a filled card instead of bare lines over the transcript. Rows sit on `customMessageBg`, the selected row on `selectedBg` in bold, and each row keeps a `▸` gutter so selection survives a terminal without color or bold.
- The list opens compact and `Enter` toggles the report for the selected job. Previously `Enter` closed the panel while the header advertised only `Esc`, and the report always filled the panel.
- Elapsed time prints only once a run settles, so a frozen tool result no longer shows a clock the live board contradicts seconds later. The live board keeps timing running jobs.
- CLI text containing tabs no longer breaks panel width; tabs become spaces and newlines survive.
- Added tests cover panel and sidebar content, padding, theme tokens, overlay placement, and key bindings, driven through the real overlay factories with a stub theme.

### Validation

- Live write jobs succeeded on the three builds the exact gate used to refuse: Pi 1.5.2, Codex 0.169.0, and Claude Code 2.1.325. Each wrote one file inside a disposable repository and touched nothing else, verified from the working tree rather than the transcript. Both routes were exercised: the adapter directly, and the `jobs` tool after a host reload.
- Grok 1.0.77 and Antigravity 1.5.9 were updated and then wrote through the `jobs` tool on 2026-11-16, one verified file each. Under the old exact gate both updates would have disabled writes on the day they landed. The capability probe accepted both new builds, so no restriction flag was renamed or dropped.
- The Pi finalization read is hardening, not a reproduced fault. `runProtocol` copies the result object before returning it, so a warning written after that copy cannot reach the caller. The new stub-CLI fixture passed in 10 runs with the change reverted, so the suite does not reproduce the microtask race on demand; the ordering hazard is read from the source, not demonstrated in CI.

### Known limitations

- A write root given through a symlink is refused by the CLI sandbox. Claude Code denied `Write` under `/tmp/...` and accepted the same job under `/private/tmp/...`. Pass the canonical path.
- The sidebar covers the right columns of the transcript and editor; pi overlays cannot reflow the text behind them. Hide it with `/jobs side` when the covered text matters.

## 0.1.0 - 2026-11-15

First release of the standalone package.

### Package

- Extract the jobs extension into a standalone Pi package with a bundled usage skill.
- Replace the separate `worker` and `advisor` tools with `jobs`. `/worker` and `/advisor` remain filters of the shared `/jobs` panel.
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
