# Runtime architecture

The package has one entry point, `index.ts`, which calls `src/extension.ts`. `package.json` declares the extension and the skill root under the `pi` key, so Pi loads both from the manifest; the extension reports no resources of its own. Library code remains outside Pi extension discovery so it cannot accidentally register duplicate tools.

```text
jobs tool → runtime → CLI adapter → process supervisor → native CLI
               ↓
       workspace leases / store / notifications / views
```

The runtime owns admission, per-run deadlines, execution state, independent waiters, receipts, and finalization. Adapters own native protocol details. The supervisor is the sole agent-process spawn site and owns pipes, strict LF/UTF-8 framing, output bounds, group cleanup and signal escalation.

```text
preparing → running → finalizing → settled
                ↘ stopping ↗
```

Native completion enters `finalizing` before process cleanup. Finalization reconciles cleanup and transport outcomes against the final decision before settlement; a later stop cannot overwrite an already-finalizing run. A stop accepted first wins over a later success. Cleanup failure can turn native success into effective failure. Reports settle only after cleanup and bounded workspace observations, with storage failures visible in memory. Unexpected internal runtime failures settle as failed through the runtime guard instead of becoming unhandled rejections.

`JobSnapshot.phase` and the per-run view phases are projections of run state. `jobPhase()` in `machine.ts` derives the job phase and `project()` in `runtime.ts` writes both projections, once for the live view and once before a report is committed. No other site assigns them, so a record cannot disagree with the runs it reports. Access is one `RunSpec` union: a research run carries no `write` field, so it cannot ask for edit tools, and a workspace run states plainly whether it may write.

Writers acquire canonical overlapping roots atomically across processes. A baseline precedes launch. Launch intent is recorded before spawn, then the child PID is recorded before stdin/RPC input. Native argv prompts may execute immediately after spawn: unreconciled launch intent therefore prevents automatic lease reclamation. Cleanup uncertainty quarantines the lease. Observations compare content and index before and after; external edits can contribute.

Waiters own their own timeout, abort handler, and subscription. Cancelling a waiter never cancels execution. Notification delivery is one discriminated union whose variants carry their own reason, and it stays separate from result-ID read receipts; queued does not mean read. Only a result returned whole counts as read, so a truncated report leaves the rest unread and keeps the pointer armed. Persistence records which store write failed. Reports are written before terminal metadata so foreign readers can recover a committed report. Foreign sessions can inspect but cannot stop another owner. Session replacement closes admission and disposes the old owner before accepting new work.

Native transports: Pi RPC, Codex exec JSON events, Claude stream-json result events, Grok streaming-json events, Antigravity stream-json input/output. An exit code of zero or progress text alone never proves native completion. Native usage remains unknown when unavailable.

The authoritative contracts are in `src/types.ts`. `registry.ts` owns backend registration and config; `machine.ts` contains pure transitions; `runtime.ts` coordinates effects; `leases.ts` owns write leases; `workspace.ts` owns git observations; `process.ts` owns spawning and process identity; `store.ts` owns persistence. Jobs are selected by backend and mode. Records live under `jobs/`. Records written by an earlier build are read forward: `store.ts` upgrades the pointer and persistence fields. An older build reading a newer record loses only the reason text.

The CLI layer lives under `src/adapters/`. `driver.ts` owns the shared process driver and result envelope, `probe.ts` detects what an installed CLI can do, `write-gate.ts` holds the validated version range, `prepare.ts` builds native argv plus sandbox settings, `protocol.ts` speaks the remaining native protocols, and `index.ts` wires them into adapters. Pi is the first ported backend module under `src/backends/pi.ts`; its module definition uses the shared driver and `src/backend-api.ts` exposes the module-facing types and helpers. `src/adapters.ts` is a barrel that re-exports the names callers use, so the split stays invisible from outside. `workspace.ts` re-exports the lease and identity helpers for the same reason: the lease race test spawns a subprocess against that exact path.

## Planned batch execution

[Batch inference jobs](batch-jobs.md) defines the next execution type. The design shares the jobs facade, result projections, receipts and views, while giving provider-managed batches their own persistent coordinator, submission/reconciliation state, and adapter contract. Current agent execution remains session-owned; accepted remote batches survive session exit and resume observation later. This is a design specification, not a currently registered tool capability.
