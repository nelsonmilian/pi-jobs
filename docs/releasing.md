# Before a public release

- Verify README examples and supported host/CLI versions from a clean install.
- Run npm ci, npm run check, and npm pack --dry-run; confirm the tarball includes `roam/` (the Pi Roam plugin and its `./roam/contract` exports), then inspect the packed extension and skill with the real Pi loader.
- Prove resource loading with the installed binary in a throwaway agent directory. Copy `auth.json` and `models.json` into it, run `pi install <path>`, then run `pi --no-session --print` with a prompt asking whether a tool named `jobs` and a skill named exactly `jobs` are visible. Expect `TOOL=yes` and `SKILL_COUNT=1`. Repeat with the settings entry `{ "source": "<path>", "skills": [] }` and expect `SKILL_COUNT=0`.
- Validate the CLI-native read-only/write policies and cancellation on each claimed platform, including native fallback/approval behavior when sandbox dependencies are missing.
- Validate live writing for each advertised write profile with a disposable repository; retain account limitations honestly. On 2026-12-15, Codex 0.177.4, Claude Code 2.1.347, Antigravity 1.5.31, and Grok 1.0.77 with OAuth login each wrote one verified file in a disposable repository on macOS. Read-only smoke, edit-denial, and cancellation checks passed for those builds. Earlier, on 2026-11-16, Pi 1.5.2, Codex 0.169.0, Claude Code 2.1.325, Grok 1.0.77 and Antigravity 1.5.9 wrote one verified file each. Grok permits writes only in its current workspace, so its evidence came from the parent workspace, not a scratch repository.
- Check each native CLI's current provider terms before changing invocation or permissions. Keep binaries unmodified, leave credentials with the CLI, and do not read or pool credentials, resell or intermediate access for other users, or bypass limits. Account terms depend on authentication: ChatGPT sign-in versus API, Claude subscription versus API or commercial, Grok consumer versus API or enterprise, and Antigravity's separate additional terms.
- Review tracked files and history for credentials, runtime data, personal paths, and private task content. Run GitHub secret scanning where available.
- Review dependency vulnerability notices and license/attribution obligations.
- Enable and verify GitHub private vulnerability reporting; update SECURITY.md.
- Review MIT licensing, package name, changelog, and version. Update the version in `package.json`, `roam/plugin.json`, the changelog, and the README install tags. Distribution is git-only: keep `private: true` in `package.json` and no publish workflow.
- Tag the reviewed commit and document the supported install reference.
- Push the tagged commit and the tag itself. A git install clones from the remote, so an unpushed tag fails with `Error: git checkout <ref> failed with code 1`.
