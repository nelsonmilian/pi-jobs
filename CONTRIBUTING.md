# Contributing

Use Node 24+ and `npm ci --ignore-scripts`. Run `npm run check` and inspect `npm pack --dry-run` before submitting changes. Tests must not require personal credentials or make billable calls by default.

Keep native protocols inside adapters and lifecycle policy inside the runtime. Preserve finalization ordering, independent waiters, writer leases, and native sandbox/permission configuration. Add regression coverage for lifecycle and permission changes. Do not add permissive fallback retries.

Update the bundled skill and README when public options change. CLI profile updates need fixture, native CLI sandbox/permission checks, cancellation, and explicit live compatibility evidence before their validated write-version range is widened. Raising the cap after live validation is the only way an untested newer build gains write trust. Document platform/account limits accurately.

Never include auth files, runtime jobs, logs, transcripts, personal configuration, or real task content in fixtures or issues. See SECURITY.md for private reports.
