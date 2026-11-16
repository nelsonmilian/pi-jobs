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

Native completion latches the decision before process cleanup. A later stop cannot overwrite that decision. A stop accepted first wins over a later success. Cleanup failure can turn native success into effective failure. Reports settle only after cleanup and bounded workspace observations, with storage failures visible in memory.

Writers acquire canonical overlapping roots atomically across processes. A baseline precedes launch. Launch intent is recorded before spawn, then the child PID is recorded before stdin/RPC input. Native argv prompts may execute immediately after spawn: unreconciled launch intent therefore prevents automatic lease reclamation. Cleanup uncertainty quarantines the lease. Observations compare content and index before and after; external edits can contribute.

Waiters own their own timeout, abort handler, and subscription. Cancelling a waiter never cancels execution. Notification queue state is separate from result-ID read receipts; queued does not mean read. Reports are written before terminal metadata so foreign readers can recover a committed report. Foreign sessions can inspect but cannot stop another owner. Session replacement closes admission and disposes the old owner before accepting new work.

Native transports: Pi RPC, Codex exec JSON events, Claude stream-json result events, Grok JSON result, Antigravity stream-json input/output. An exit code of zero or progress text alone never proves native completion. Native usage remains unknown when unavailable.

The authoritative contracts are in `src/types.ts`. `machine.ts` contains pure transitions; `runtime.ts` coordinates effects; `workspace.ts` owns leases/observations; `store.ts` owns persistence. Public selectors are backend/mode; historical worker/advisor storage categories remain readable.

## Planned batch execution

[Batch inference jobs](batch-jobs.md) defines the next execution kind. The design shares the jobs facade, result projections, receipts and views, while giving provider-managed batches their own persistent coordinator, submission/reconciliation state, and adapter contract. Current agent execution remains session-owned; accepted remote batches survive session exit and resume observation later. This is a design specification, not a currently registered tool capability.
