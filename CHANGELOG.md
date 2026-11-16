# Changelog

## Unreleased

### Changed

- Declare the bundled skill in `package.json` under `pi.skills`, and drop the runtime `resources_discover` route from `index.ts`. An installed copy now loads the skill from the manifest, and a settings `skills: []` filter can disable it. The runtime route loaded the skill regardless of that filter.
- Document that a discovered directory contributes extensions only, and give the skill placement that covers it: link or copy `skills/jobs` into `~/.pi/agent/skills`.

### Corrected

- State that workspace writes are gated to the exact tested CLI version, by exact equality rather than as a minimum. The 0.1.0 wording read as a range.
- Correct the install documentation: a `skills` filter does not remove the skill that `index.ts` reports at runtime, `pi remove` also removes a cloned git checkout, package updates do not move a configured ref, and a discovered-directory copy carries `.git` and `node_modules`.
- Record that a git install needs the tag on the remote, and add that step to the release checklist.

### Tests

- Cover the write version gate: accepted, newer, older, and unparseable versions.
- Cover the POSIX platform guard: `submit` refuses `win32` before a job record exists, and accepts the same request on a POSIX platform.
- Rename the redaction test to the helper-level behavior it asserts. The adapter call sites stay with the live smoke scripts.
- Cover package resource resolution for the manifest fields: a git source, a local path source, a `skills: []` filter, and a manifest with no `pi.skills` field.
- Assert in the extension test that `index.ts` registers no `resources_discover` handler, and that the manifest skill path yields one skill on startup and on reload.

## 0.1.0 - 2026-11-15

First release of the standalone package.

### Package

- Extract the jobs extension into a standalone Pi package with a bundled usage skill.
- Replace the separate `worker` and `advisor` tools with `jobs`. `/worker` and `/advisor` remain filters of the shared `/jobs` panel.
- Register the bundled skill on startup and on reload. Load it on demand with `/skill:jobs`.
- Document the install paths: a pinned git ref, a one-session `-e` trial, project-local `-l`, a local clone, and a discovered directory. Include verify, update, remove, and partial resource loading.

### Jobs

- Support Pi, Codex, Claude Code, Grok, and Antigravity behind one shared lifecycle with `start`, `status`, `log`, `wait`, `stop`, and `backends`.
- Include workspace ownership, bounded cancellation, and structured reports.
- Let read-only jobs fan out across backends. Editing jobs require one backend and `write:true`, so one lease covers exactly one writer.
- Gate write support per backend by version: Pi 1.5.0, Codex 0.167.0, Claude Code 2.1.319, Grok 1.0.70, Antigravity 1.4.12. Unknown profiles fail closed, with no permissive retry.

### Sandboxes and permissions

- Launch native CLIs directly using their own sandboxes and file permissions. Remove the extension-owned seatbelt and bubblewrap layer.
- Replace personal model-router assumptions with explicit child-extension configuration through `PI_JOBS_PI_EXTENSIONS`.
- Redact known credentials from job results and diagnostics.

### Known limitations

- Pi 1.5.2 child writes need a dedicated compatibility check before the write gate widens.
- Successful Claude live editing remains unverified on the author's account.
- Linux native-CLI integration remains unverified.
- Native Windows is unsupported. The extension requires POSIX process groups.
- npm publication stays off. `private` remains in `package.json`.
