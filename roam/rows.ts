// A job snapshot as the UI and the agent's prompt section read it (`JobRow`): a compact, serializable summary of the
// runtime's snapshot, with result previews and unread counts.

import { plain, unreadResults } from "../src/presentation.ts";
import type { JobSnapshot } from "../src/types.ts";
import type { JobRow } from "./own.ts";

/** How many characters of a result's text a row carries; the full report is on disk and in the log view. */
const PREVIEW_CHARS = 1500;

/** A job snapshot as a row. */
export function rowOf(job: JobSnapshot): JobRow {
	const read = new Set(job.readResultIds);
	const costs = job.results
		.map((result) => result.usage.costUsd)
		.filter((cost): cost is number => cost !== undefined);
	const runs = Object.entries(job.runs)
		.filter((entry): entry is [string, NonNullable<typeof entry[1]>] => entry[1] !== undefined)
		.map(([backend, run]) => ({
			backend,
			phase: run.phase,
			...(run.progress ? { progress: plain(run.progress).slice(0, 300) } : {}),
		}));
	return {
		id: job.id,
		task: job.task,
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
		logPath: job.logPath,
		reportPath: job.reportPath,
	};
}
