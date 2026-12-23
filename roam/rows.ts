// A job snapshot as the UI and the agent's prompt section read it (`JobRow`): a compact, serializable summary of the
// runtime's snapshot, with result previews and unread counts.

import { plain, unreadResults } from "../src/presentation.ts";
import type { JobSnapshot, RunStep, RunView, UsageTotals } from "../src/types.ts";
import type { JobRow, JobRunRow, JobStepRow, JobUsageRow } from "./own.ts";

/** How many characters of a result's text a row carries; the full report is on disk and in the log view. */
const PREVIEW_CHARS = 1500;
/** How many characters of a run's streaming text a row carries. */
const LIVE_TEXT_CHARS = 4000;

const stepRowOf = (step: RunStep): JobStepRow => ({
	at: step.at,
	category: step.category,
	text: plain(step.text).slice(0, 300),
	...(step.state === undefined ? {} : { state: step.state }),
	...(step.tool === undefined ? {} : { tool: plain(step.tool).slice(0, 80) }),
	...(step.target === undefined ? {} : { target: plain(step.target).slice(0, 300) }),
	...(step.detail === undefined ? {} : { detail: plain(step.detail).slice(0, 300) }),
	...(step.durationMs === undefined ? {} : { durationMs: Math.round(step.durationMs) }),
});

const usageRowOf = (usage: UsageTotals): JobUsageRow => ({
	...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
	...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
	...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
	...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
	...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
	completeness: usage.completeness,
});

const runRowOf = (backend: string, run: RunView): JobRunRow => ({
	backend,
	phase: run.phase,
	...(run.progress ? { progress: plain(run.progress).slice(0, 300) } : {}),
	...(run.steps?.length ? { steps: run.steps.map(stepRowOf) } : {}),
	...(run.text ? { text: plain(run.text).slice(-LIVE_TEXT_CHARS) } : {}),
	...(run.usage ? { usage: usageRowOf(run.usage) } : {}),
	...(run.usageSamples?.length
		? { usageSamples: run.usageSamples.map((sample) => ({ at: sample.at, out: sample.out })) }
		: {}),
	...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
	...(run.timeoutMs === undefined ? {} : { timeoutMs: run.timeoutMs }),
});

/** A job snapshot as a row. */
export function rowOf(job: JobSnapshot): JobRow {
	const read = new Set(job.readResultIds);
	const costs = job.results
		.map((result) => result.usage.costUsd)
		.filter((cost): cost is number => cost !== undefined);
	const runs = Object.entries(job.runs)
		.filter((entry): entry is [string, NonNullable<typeof entry[1]>] => entry[1] !== undefined)
		.map(([backend, run]) => runRowOf(backend, run));
	return {
		id: job.id,
		task: job.task,
		...(job.agent === undefined ? {} : { agent: job.agent }),
		mode: job.mode,
		backends: [...job.backends],
		phase: job.phase,
		status: job.status,
		startedAt: job.startedAt,
		...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
		cwd: job.cwd,
		writable: job.writable,
		model: job.model,
		runs,
		results: job.results.map((result) => ({
			id: result.id,
			provider: result.provider,
			outcome: result.outcome,
			...(result.error ? { error: result.error.message } : {}),
			preview: plain(result.text).trim().slice(0, PREVIEW_CHARS),
			chars: result.text.length,
			read: read.has(result.id),
			...(result.usage.costUsd === undefined ? {} : { costUsd: result.usage.costUsd }),
		})),
		roots: job.roots.map((root) => ({
			dir: root.dir,
			changed: root.changed.length,
			removed: root.removed.length,
			complete: root.complete,
			diffStat: root.diffStat,
		})),
		...(costs.length ? { costUsd: costs.reduce((sum, cost) => sum + cost, 0) } : {}),
		unread: unreadResults(job).length,
		notes: job.notes.slice(0, 10),
		...(job.tags?.length ? { tags: [...job.tags] } : {}),
		...(job.dependsOn?.length ? { dependsOn: [...job.dependsOn] } : {}),
		...(job.budgetUsd === undefined ? {} : { budgetUsd: job.budgetUsd }),
		...(job.maxSteps === undefined ? {} : { maxSteps: job.maxSteps }),
		...(job.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: job.idleTimeoutMs }),
		...(job.worktree ? { worktree: { ...job.worktree } } : {}),
		...(job.fallbacks?.length ? { fallbacks: [...job.fallbacks] } : {}),
		...(job.format === undefined ? {} : { format: job.format }),
		logPath: job.logPath,
		reportPath: job.reportPath,
	};
}
