# Changelog

## 0.1.0 - Unreleased

- Extract the jobs extension into a standalone Pi package with a bundled usage skill.
- Support Pi, Codex, Claude Code, Grok, and Antigravity behind a shared job lifecycle.
- Include workspace ownership, bounded cancellation, and structured reports.
- Launch native CLIs directly using their own sandboxes and file permissions; remove the extension-owned seatbelt/bubblewrap layer.
- Replace personal model-router assumptions with explicit child-extension configuration.
