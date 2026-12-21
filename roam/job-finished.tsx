// A finished job's message in a session's transcript: the completion card the Jobs plugin sends the main agent
// (drawn from the entry's own data, while the model reads the completion pointer text). Status, task, backend and
// model, time, cost, a short result preview, workspace changes, and ways into the job's tab or the Jobs pane.

import { Button } from "@earendil-works/elanor-react";
import {
	ErrorIcon,
	FolderIcon,
	HistoryIcon,
	StopCircleIcon,
	TaskAltIcon,
	WarningIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { JobFinishedData, JobId } from "./contract.ts";
import { JobSessionPane, JobsPane } from "./contract.web.ts";
import { BackendIcon, ModelIcon } from "./brand-icons.tsx";
import { formatSpan } from "./job-view.tsx";
import styles from "./jobs-pane.module.css";
import { messages } from "./messages.ts";

const STATUS_KEYS = {
	completed: "finishedCompleted",
	failed: "finishedFailed",
	partial: "finishedPartial",
	cancelled: "finishedCancelled",
	timeout: "finishedTimeout",
	interrupted: "finishedInterrupted",
} as const;

const formatCost = (cost: number): string => (cost >= 0.01 ? `$${cost.toFixed(2)}` : `$${cost.toFixed(4)}`);

/** The completion card of a finished job in the transcript. */
export function JobFinishedBody({ entry }: EntryRendererProps<JobFinishedData>) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const job = entry.data;
	const tone = job.status === "completed" ? "positive" : job.status === "failed" ? "negative" : "warning";
	const statusKey = STATUS_KEYS[job.status as keyof typeof STATUS_KEYS] ?? "finishedCompleted";
	const changed = job.changed ?? 0;
	const removed = job.removed ?? 0;
	const jobId = job.jobId as JobId;
	return (
		<div className={styles.finished} data-job-finished={job.jobId} data-status={job.status}>
			<div className={styles.finishedHead}>
				<span className={styles.finishedBadge} data-tone={tone}>
					{tone === "positive" ? (
						<TaskAltIcon size={14} />
					) : tone === "negative" ? (
						<ErrorIcon size={14} />
					) : job.status === "cancelled" ? (
						<StopCircleIcon size={14} />
					) : (
						<WarningIcon size={14} />
					)}
					<span>{t(statusKey)}</span>
				</span>
				<span className={styles.finishedMeta}>
					<span className={styles.backendChip}>
						<BackendIcon backend={job.backends[0] ?? "pi"} size={13} />
						<span className={styles.mono}>{job.backends.join(" + ")}</span>
					</span>
					{job.model ? (
						<span className={styles.finishedFact}>
							<ModelIcon model={job.model} size={13} />
							<span className={styles.mono}>{job.model}</span>
						</span>
					) : null}
					{job.elapsedMs !== undefined ? (
						<span className={styles.finishedFact}>
							<HistoryIcon size={13} />
							<span>{formatSpan(job.elapsedMs)}</span>
						</span>
					) : null}
					{job.costUsd !== undefined ? <span className={styles.finishedFact}>{formatCost(job.costUsd)}</span> : null}
				</span>
			</div>
			<div className={styles.finishedTask}>{job.task}</div>
			{job.error ? (
				<div className={styles.finishedError}>{job.error}</div>
			) : job.preview ? (
				<div className={styles.finishedPreview}>{job.preview}</div>
			) : null}
			<div className={styles.finishedFoot}>
				<span className={styles.finishedChanges}>
					<FolderIcon size={13} />
					{changed > 0 ? <span className={styles.added}>+{changed}</span> : null}
					{removed > 0 ? <span className={styles.removed}>−{removed}</span> : null}
					<span className={styles.faded}>
						{changed > 0
							? t("filesChanged", changed)
							: removed > 0
								? t("filesRemoved", removed)
								: t("noChanges")}
					</span>
				</span>
				{side ? (
					<span className={styles.finishedActions}>
						<Button
							density="compact"
							hierarchy="secondary"
							onClick={() => side.open(JobSessionPane, jobId)}
							type="button"
						>
							{t("finishedOpen")}
						</Button>
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => side.open(JobsPane, jobId)}
							type="button"
						>
							{t("finishedJobs")}
						</Button>
					</span>
				) : null}
			</div>
		</div>
	);
}
