# Security

This is an early preview. Treat it as trusted local code: extensions and enabled model extensions run with your process permissions. Read the README's sandbox, network, state, Pi-bash, and process-group limits before enabling writing jobs.

Do not post credentials, job content, raw CLI diagnostics, or private project paths in public issues. While this repository is private, report vulnerabilities to its owner through a private repository issue. Before public release, enable GitHub private vulnerability reporting and verify that reporting route.

No automatic authentication migration, CLI installation, sandbox bypass retry, or native resume is performed. Unknown write versions fail closed. Native CLIs own sandbox availability and degradation behavior; Claude is configured to fail when its sandbox is unavailable, while Antigravity may fall back to approval prompts. The extension never retries by disabling native sandbox settings. An uncertain writer lease requires inspection before reuse.
