# Changelog

## Unreleased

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
