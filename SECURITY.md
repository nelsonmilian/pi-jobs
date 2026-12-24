# Security

Treat this as trusted local code: extensions and enabled model extensions run with your process permissions. Read the README's sandbox, network, state, Pi-bash, and process-group limits before enabling writing jobs.

Do not post credentials, job content, raw CLI diagnostics, or private project paths in public issues. Report vulnerabilities privately through GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Do not open a public issue for a security report.

No automatic authentication migration, CLI installation, sandbox bypass retry, or automatic native resume is performed; only an explicit turn to a persistent agent resumes its named native session. Unknown write versions fail closed unless the user sets `PI_JOBS_UNTESTED_WRITE=1`, which admits the build with a warning in the result. Per-job `env` overrides cannot set loader or execution variables (`PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `PI_JOBS_*`, and similar); such names are refused. Native CLIs own sandbox availability and degradation behavior; Claude is configured to fail when its sandbox is unavailable, while Antigravity may fall back to approval prompts. The extension never retries by disabling native sandbox settings. An uncertain writer lease requires inspection before reuse.
