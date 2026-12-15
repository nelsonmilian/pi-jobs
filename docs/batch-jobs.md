# Batch inference jobs

Status: design accepted for the next implementation; not available in the current tool schema. First provider: OpenRouter. Direct provider adapters can follow without changing the public job workflow.

## Purpose and scope

Extend `jobs` with provider-managed asynchronous inference for independent reviews, extraction, classification, and generation. Keep CLI agent jobs available for interactive tool loops and project editing. Batch inference takes explicitly supplied text and returns data; it executes no local tools, holds no workspace write lease, and never automatically applies generated changes.

The common concepts are job identity, progress, results, usage completeness, independent waiters, read receipts, and completion pointers. Process supervision and session-owned cancellation belong to CLI execution. Remote submission, reconciliation, polling, and persistent ownership belong to batch execution. Do not expand `CliAdapter.run()` into a day-long remote operation or encode a provider batch as a CLI backend.

## Public contract

Add an explicit execution discriminator. Existing calls default to `execution:"agent"` and keep their existing `backends`, modes, permissions, and deadlines. `execution:"batch"` selects a batch provider and one concrete model. A batch model is not a Pi virtual model, native CLI, or fanout executor.

Proposed call, not currently executable:

```json
{
  "action": "start",
  "execution": "batch",
  "provider": "openrouter",
  "model": "google/gemini-4-carbon",
  "name": "Independent design reviews",
  "context": "Shared background explicitly supplied to every request.",
  "reasoning": "medium",
  "maxOutputTokens": 4096,
  "requests": [
    {"customId": "cancellation", "task": "Review this cancellation design.", "context": "The relevant design text."},
    {"customId": "persistence", "task": "Review this persistence design.", "context": "The relevant design text."}
  ],
  "notify": "brief"
}
```

Rules:

- Require non-empty `requests` with unique `customId` values. Every row uses the job's provider/model; row reasoning/output caps may override the job defaults if the provider supports them.
- `context` and row content are the only inputs. Reject `backends`, `mode`, `refs`, `transcript`, `write`, `writeRoots`, `detach`, and agent `timeoutMs` on batch starts. Never implicitly read or upload the workspace or conversation.
- Initially accept text only, with at most 100 rows and 10 MiB serialized input per job. Enforce stricter live provider limits too. Larger batches and media require an explicit later capability, not silent splitting.
- Default `maxOutputTokens` to 4096 per row. Validate model support, reasoning, output limits, and batch eligibility before submission. No silent model substitution, synchronous fallback, provider fanout, or retry of billable rows.
- Keep `model` as the base provider ID. OpenRouter's `:batch` catalog entry identifies batch availability/pricing; users do not select it as an ordinary Pi model here. Reject a suffixed input with a clear correction instead of routing it through chat.
- `start` persists local admission and returns `preparing` before remote submission. Return admission/storage errors without submitting. An optional `waitTimeoutMs` waits for the same job, without changing the remote lifetime.
- `status`, `log`, `wait`, and `stop` accept either execution kind. Batch `status` reports cached state and when it was last checked, triggering a due refresh under the coordinator lease. A rate-limited refresh still returns the cached snapshot with its warning.
- Batch `wait` defaults to 20000 ms and can return active status/available results. `maxChars` bounds presentation; add result pagination with `afterCustomId` and `limit` so large results need not be loaded into one tool response. Row order in reports is admission order, independent of provider result order.
- `action:"backends"` retains existing CLI entries and adds a separate `batchProviders` capability collection. Do not add OpenRouter to the native `Backend` enum. Conversation cards and the sidebar show execution kind, provider, counts, cached-state freshness, and needs-attention warnings.

`stop` means request remote cancellation when the adapter supports it. It returns a visible unsupported-cancellation result when cancellation is unavailable, leaving the remote job active. Aborting a waiter stops only that wait. Closing Pi stops local observation, not provider execution.

## Durable identity and ownership

Introduce schema version 3 as a discriminated job envelope. Agent and batch requests/snapshots retain their own typed state and result shapes; expose common summaries through projections. Read version 2 history as agent jobs without rewriting it. Existing CLI job ownership and recovery stay unchanged.

A batch owner is the local Pi agent directory plus a stable provider account reference, not the session PID. Record the originating session as provenance. Store the submitter's non-secret account identity or credential-scope fingerprint where available; never persist credentials. A missing/changed account prevents remote operations until the correct scope is resolved. Reload credentials for every operation so key rotation is supported.

Persist private records under `getAgentDir()/jobs/batches/<jobId>/`:

- `request.json`: immutable normalized request, schema, row IDs, content hash, and submit attempt ID.
- `meta.json`: revision, phase, remote handle if known, capability snapshot, next poll time, provider status, observation/cancellation state, expiry and account reference.
- `results/`: atomically committed immutable row records keyed by an opaque local ID; store `customId` in the record, never splice user/provider identifiers into paths.
- `report.json`: finalized aggregate, counts, usage completeness, and exact result IDs.
- `receipts.json`: mutable read receipts and notification attempt state, separate from the immutable report.
- `events.log`: bounded, sanitized transition/operation diagnostics; never raw authenticated HTTP dumps.

Use atomic rename and an exclusive per-job operation lock across Pi processes. Every observation validates revision and remote identity before applying updates. A poll may repeat safely; simultaneous poll/collect/cancel operations must not publish competing reports or pointers. A new process can reclaim a disproved-dead local operation owner, while persisted submission uncertainty remains unresolved regardless of PID death.

No daemon is required for version 1: startup discovers remote jobs and schedules due polls while Pi is active; `status` and `wait` also drive collection. When Pi is closed, the provider continues but local collection and notification pause. Reopening Pi resumes polling the same remote handle. Promise persistence and resumability, not continuous local background execution.

### Startup collection

On `session_start`, schedule recovery after local startup without blocking the UI or the first user turn. Scan the batch store for submitted, processing, collecting, and uncertain jobs. For each due job, acquire its operation lock and resolve the saved provider/account scope:

1. For a known remote handle, inspect that same batch. If it has finished, download its results, deduplicate and commit rows, then finalize the local report. If it is still processing, update progress and schedule the next check.
2. For an uncertain submission, reconcile it without issuing another submit. If acceptance cannot be resolved, display needs-attention status rather than guessing.
3. For already committed results, reuse the local records. Resume an incomplete report commit or pending delivery according to its persisted state; do not download or acknowledge rows merely because startup discovered them.
4. If credentials, connectivity, or provider availability prevent collection, retain the remote handle and cached snapshot, expose the observation problem, and back off or pause appropriately. Do not mark the remote job failed merely because Pi could not check it.

Bound concurrent startup checks and HTTP operation timeouts. Persist polling/backoff state so multiple sessions or repeated restarts cannot create a burst. Other Pi sessions skip a job with a live operation owner; recovery can continue after that owner is disproved dead. Shutting down a collector aborts its local network waits without implying remote cancellation.

Show recovered jobs and row counts in conversation cards and `/jobs side`. When newly collected results are ready, use one short completion pointer in the collecting session, subject to durable notification-attempt state and existing receipts. Do not inject entire provider responses into the new conversation or imply a pointer was read. Uncertain delivery attempts remain visible rather than being blindly resent on every restart.

## Execution state and independent observation

```mermaid
stateDiagram-v2
    [*] --> preparing
    preparing --> submitting: Request persisted and capabilities checked
    preparing --> finalizing: Validation failure or stop before submission
    submitting --> submitted: Remote handle committed
    submitting --> submission_unknown: Response lost or ambiguous acceptance
    submitting --> finalizing: Definite rejection
    submission_unknown --> submitted: Same submission reconciled to a remote handle
    submitted --> processing: Provider reports progress
    submitted --> collecting: Provider already terminal
    processing --> collecting: Provider terminal
    collecting --> settled: All available row records and report committed
    finalizing --> settled: Local terminal report committed
```

A provider terminal status is not a final local report. Download/normalize results and commit the aggregate before settling. If collection fails after remote completion, retain `collecting` and retry safe reads; do not lose paid-for outputs or report success without them. Warn before result expiry and retain metadata if the provider later removes results.

Keep these orthogonal to execution:

- Observation: `idle`, `polling`, `backoff`, `auth_required`, or `needs_attention`, with next attempt and last successful observation. HTTP polling failures do not prove remote failure.
- Cancellation: `none`, `requested`, `unsupported`, `confirmed`, or `failed`. A supported cancel request is not terminal until provider evidence confirms the outcome; completion can race it.
- Row result: `succeeded`, `failed`, `cancelled`, `expired`, or `missing`, with immutable local result identity. Store native status and errors separately.
- Receipts/delivery: use the existing result-ID receipt principle. A queued completion pointer is not a read receipt. Reading part of a batch acknowledges only the exact rows actually returned.

Do not reuse the agent reducer's rule that an accepted local stop always wins: batch work may have completed remotely before the cancel request was processed. Preserve both facts and let authoritative provider/row evidence decide the outcome. Stop before any submission can settle locally as cancelled. A stop during `submitting` with unknown acceptance enters reconciliation rather than claiming cancellation.

Aggregate outcomes distinguish all-success, mixed results, all-failure, confirmed cancellation, and expiry. Unknown/missing rows are explicit; never infer their success from a completed container. Preserve successful outputs from failed/expired/cancelled batches. Costs remain unknown until reported or explicitly labeled estimates, with aggregate usage provenance to prevent counting row costs and provider totals twice.

## Submission safety and retry policy

Persist the exact request hash and submit intent before the first outbound POST. Check the operation lock and that no earlier attempt is accepted or uncertain. Store the remote handle immediately after acceptance and before returning an accepted state.

If the provider accepts the batch but the response is lost, or local persistence fails after acceptance, the job is `submission_unknown`. Do not automatically repeat POST after a timeout, dropped connection, 5xx, or process crash. A local request hash is not provider idempotency. Reuse a provider idempotency key only if that API documents its exact scope and retention.

Reconciliation uses the same provider/account and persisted attempt metadata to find or confirm the original submission. If the adapter cannot unambiguously find it, show a needs-attention state. Design a `reconcile` action accepting `jobId` and a known `remoteId`; verify provider/account/model and available row metadata before attaching. Mark any association that cannot be fully verified as such; never imply the hash proves equality when the provider cannot expose inputs. A fresh billable submission requires an explicit new job, with the uncertain attempt still visible.

Retry GET/list/result downloads with bounded operation timeouts, exponential backoff, jitter, provider polling hints, and `Retry-After`. Persist the next poll time. Authentication errors pause observation rather than resubmitting. Keep model output/errors as untrusted data and redact known credentials before storage/display. No webhooks in the first implementation; later webhooks must be authenticated and deduplicated as wakeups followed by authoritative reconciliation.

## Provider adapter boundary

Define a batch-specific interface in a future `src/batch/types.ts`; do not add unused methods to the current CLI adapter:

```ts
interface BatchAdapter {
  capabilities(): Promise<BatchCapabilities>;
  validate(request: BatchRequest): Promise<ValidatedBatchRequest>;
  submit(request: ValidatedBatchRequest, attempt: SubmitAttempt): Promise<SubmitResult>;
  inspect(handle: BatchHandle): Promise<RemoteBatchSnapshot>;
  readResults(handle: BatchHandle, cursor?: string): Promise<BatchResultPage>;
  cancel?(handle: BatchHandle): Promise<CancelReceipt>;
  reconcile?(attempt: SubmitAttempt): Promise<ReconciliationResult>;
  deleteRemote?(handle: BatchHandle): Promise<DeletionReceipt>;
}
```

Every operation receives an AbortSignal/deadline and a freshly resolved credential context in the concrete contract. `SubmitResult` distinguishes accepted, definitely rejected, and acceptance unknown; ordinary exceptions must not erase that distinction. Handles contain provider/account/model, remote ID, endpoint, submission time, and known expiry; they contain no secrets.

Capabilities declare supported endpoints, models/eligibility lookup, input forms, effort/output controls, limits, completion windows, cancellation, deletion, reconciliation/idempotency, partial retrieval, and polling hints. Unsupported operations fail explicitly. Preserve sanitized native evidence beside normalized fields.

Pi's SDK already has `DeferredHandle`, deferred fetch/cancel hooks, and collection helpers. Reuse these where they fit single-response normalization and authentication. A multi-row batch still needs an enclosing container, durable submit/reconciliation, and row aggregation. A small bridge may expose one row as a deferred response using batch ID plus row ID; it must not issue a new submit for each fetch. The first delivery should implement only the abstractions actually used by the OpenRouter adapter.

Sources: [Pi deferred types](https://github.com/earendil-works/pi/blob/main/packages/ai/src/types.ts), [Pi provider/model operations](https://github.com/earendil-works/pi/blob/main/packages/ai/src/models.ts).

## OpenRouter first-provider profile

Submit one model's requests through `POST /api/v1/batches`, using its base model slug. Poll `GET /api/v1/batches/<id>`; retain each row's `custom_id` and response/error. The documented completion window is `24h`, inputs/results are retained 30 days after submission, and streaming is unsupported. Metadata fields must precede `requests` in the serialized POST body. The first adapter should use `/v1/chat/completions` and text-only rows rather than implement every available wire shape.

Cancellation is currently unsupported; deletion is for finished batches and is a separate operation. `stop` must therefore leave an accepted OpenRouter batch active and return that fact. Do not confuse cancelled statuses that can be observed with a supported client cancel endpoint. Save results locally before any explicitly requested remote deletion.

Source: [OpenRouter batch quickstart](https://openrouter.ai/docs/batch-quickstart). Revalidate these capabilities at implementation and release; no hardcoded model prices or assumption that all OpenRouter models support batch.

## Implementation sequence and acceptance

1. Add the discriminated job envelope and batch schema; preserve the existing CLI API and v2 history reader. Add pure batch transition and aggregation contracts with fake-provider tests.
2. Build the private batch store, operation lock, immutable row commits, receipts, and recovery tests. Prove no duplicate submit after crashes/ambiguous responses before adding a billable provider.
3. Implement OpenRouter validation, credential resolution, submit, inspect, and result normalization. Test HTTP fixtures, field ordering, provider errors, limits, shuffled/duplicate/missing row IDs, and usage provenance.
4. Wire explicit batch dispatch into the existing `jobs` tool, cached status, bounded waits, due-poll scheduling, and views. Update the bundled skill only when the executable schema is available; current agents must not be instructed to call proposed fields.
5. Verify reload/exit/resume, concurrent Pi sessions, unsupported cancellation, a cancellation/completion race on a fake cancellable provider, result expiry, failed persistence, account changes, rate limiting, and partial receipt/pointer behavior.
6. Add an explicit opt-in low-output live batch smoke check with durable tracking of its remote handle. Never make billable batch calls in default tests/CI. Release only after results can be recovered across a full process restart and the limitations are documented.

Later providers can use the same adapter contract. Media, file-upload references, provider webhooks, always-on collector services, cross-provider grouping, automatic failed-row retries, and multi-step tool-agent batches are outside the first release.
