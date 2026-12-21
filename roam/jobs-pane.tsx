// The Jobs pane, a side entry of a session view: the session's jobs listed with their status, progress, results and
// workspace changes, live from the server's `JobsBoard`; a selected job's detail, its action log, and Stop for a
// running job. The job is a piece of the address (`~side/nmilian.jobs.pane/<jobId>`), so Back returns to the job shown
// before and a reload lands on it.

import { Button, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	type Action,
	ErrorLine,
	NotAvailable,
	type PlainAccess,
	useAction,
	useHeld,
	useMessages,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useState } from "react";
import type { JobId } from "./contract.ts";
import { JobSessionPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { JobsBoard, type JobRow } from "./own.ts";
import styles from "./jobs-pane.module.css";

/** The pane for session `session` at its route's job (none: the newest active job, else the newest). */
export function JobsPane({ session, route }: SidePartProps<JobId | undefined>) {
	// Keyed by the session: nothing it shows leaks into another session's pane.
	return <SessionJobs key={session} route={route} session={session} />;
}

/** The pane of one session: its `JobsBoard`, or why it can't be held. */
function SessionJobs({
	session,
	route,
}: {
	readonly session: SessionId;
	readonly route: ViewRoute<JobId | undefined>;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(JobsBoard, { session }, ["jobs"]);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	switch (hold.kind) {
		case "loading":
			return <Text className={styles.faded}>{t("loading")}</Text>;
		case "unavailable":
			return hold.why === undefined ? (
				<div data-jobs-refused="">
					<NotAvailable />
				</div>
			) : (
				<Text className={styles.error} data-jobs-refused="" role="alert">
					{hold.why}
				</Text>
			);
		case "failed":
			return (
				<Text className={styles.error} data-jobs-refused="" role="alert">
					{hold.error}
				</Text>
			);
		case "ready":
			return (
				<Pane
					action={action}
					board={hold.held.plain}
					jobs={hold.held.data.jobs}
					route={route}
				/>
			);
	}
}

/** The pane over the session's held `JobsBoard`. */
function Pane({
	jobs,
	board,
	action,
	route,
}: {
	readonly jobs: readonly JobRow[];
	readonly board: PlainAccess<typeof JobsBoard>;
	readonly action: Action;
	readonly route: ViewRoute<JobId | undefined>;
}) {
	const { t } = useMessages(messages);
	const hasActive = jobs.some((job) => job.phase !== "settled");
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!hasActive) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasActive]);
	const named = route.value === undefined ? undefined : jobs.find((job) => job.id === route.value);
	const shown = named ?? jobs.find((job) => job.phase !== "settled") ?? jobs[0];
	if (jobs.length === 0)
		return (
			<section className={styles.pane} data-jobs-pane="">
				<Text className={styles.none} data-jobs-none="">
					{t("noJobs")}
				</Text>
			</section>
		);
	return (
		<section className={styles.pane} data-jobs-pane="">
			<div className={styles.work}>
				<nav aria-label={t("paneTitle")} className={styles.list} data-jobs-list="">
					{jobs.map((job) => (
						<JobListRow
							job={job}
							key={job.id}
							now={now}
							onSelect={() => route.go(job.id as JobId)}
							selected={shown?.id === job.id}
						/>
					))}
				</nav>
				{shown === undefined ? (
					<Text className={styles.none}>{t("noSelection")}</Text>
				) : (
					<JobDetail action={action} board={board} job={shown} key={shown.id} now={now} />
				)}
			</div>
		</section>
	);
}

/** One job's row in the list: its mark, its task's first line, its backends, status, elapsed and cost. */
function JobListRow({
	job,
	now,
	selected,
	onSelect,
}: {
	readonly job: JobRow;
	readonly now: number;
	readonly selected: boolean;
	readonly onSelect: () => void;
}) {
	return (
		<button
			aria-current={selected ? "true" : undefined}
			className={styles.row}
			data-job-id={job.id}
			data-job-phase={job.phase}
			data-job-selected={selected ? "" : undefined}
			data-job-status={job.status}
			data-job-unread={job.unread > 0 ? "" : undefined}
			onClick={onSelect}
			type="button"
		>
			<span className={styles.rowTop}>
				<span className={styles.mark} data-job-mark="">
					{markOf(job)}
				</span>
				<span className={styles.rowName}>{firstLine(job.task)}</span>
				{job.unread > 0 ? <span className={styles.dot} data-job-dot="" /> : null}
			</span>
			<span className={styles.rowFacts}>
				{job.backends.join("+")} · {job.phase === "settled" ? job.status : job.phase} · {elapsedOf(job, now)}
				{costOf(job)}
			</span>
		</button>
	);
}

/** The selected job: its task, facts, runs, results, workspace changes, notes, paths, actions and log. */
function JobDetail({
	job,
	board,
	action,
	now,
}: {
	readonly job: JobRow;
	readonly board: PlainAccess<typeof JobsBoard>;
	readonly action: Action;
	readonly now: number;
}) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const [logOpen, setLogOpen] = useState(false);
	const [log, setLog] = useState<string | undefined>();
	const [logError, setLogError] = useState<string | undefined>();
	const active = job.phase !== "settled";
	const loadLog = useCallback(() => {
		setLogError(undefined);
		void action.overlap((ctx) => board.log({ jobId: job.id, since: 0, maxBytes: 16000 }, ctx)).then((result) => {
			if (result.kind === "done") setLog(result.value.text);
			else if (result.kind === "failed") setLogError(result.error);
		});
	}, [action, board, job.id]);
	const toggleLog = () => {
		const next = !logOpen;
		setLogOpen(next);
		if (next && log === undefined) loadLog();
	};
	const stop = () => {
		void action.run((ctx) => board.stop({ jobId: job.id }, ctx));
	};
	return (
		<div className={styles.detail} data-jobs-detail={job.id}>
			<div className={styles.head}>
				<Text className={styles.task} data-jobs-task="">
					{job.task}
				</Text>
				<div className={styles.facts}>
					<span className={styles.status} data-job-status={job.status}>
						{markOf(job)} {job.phase === "settled" ? job.status : job.phase}
					</span>
					<span>{job.backends.join(" + ")}</span>
					<span>{elapsedOf(job, now)}</span>
					{costOf(job) ? <span>{costOf(job)}</span> : null}
					{job.model !== "default" ? <span>{job.model}</span> : null}
					<span>{job.writable ? t("writeJob") : t("readOnly")}</span>
					{job.unread > 0 ? <span className={styles.unread}>{t("unreadBadge", job.unread)}</span> : null}
				</div>
				<div className={styles.actions}>
					{active ? (
						<Button density="compact" disabled={action.pending} hierarchy="secondary" onClick={stop} type="button">
							{action.pending ? t("stopping") : t("stop")}
						</Button>
					) : null}
					{side ? (
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => side.open(JobSessionPane, job.id as JobId)}
							type="button"
						>
							{t("openSession")}
						</Button>
					) : null}
					<Button density="compact" hierarchy="tertiary" onClick={toggleLog} type="button">
						{logOpen ? t("hideLog") : t("showLog")}
					</Button>
					{logOpen ? (
						<Button density="compact" disabled={action.pending} hierarchy="tertiary" onClick={loadLog} type="button">
							{t("refresh")}
						</Button>
					) : null}
				</div>
				<ErrorLine text={action.error} />
			</div>

			{job.runs.length > 0 ? (
				<section className={styles.section}>
					<h3 className={styles.heading}>{t("runsTitle")}</h3>
					{job.runs.map((run) => (
						<div className={styles.run} key={run.backend}>
							<span className={styles.mono}>{run.backend}</span> {run.phase}
							{run.progress ? <span className={styles.progress}> · {run.progress}</span> : null}
						</div>
					))}
				</section>
			) : null}

			<section className={styles.section}>
				<h3 className={styles.heading}>{t("resultsTitle")}</h3>
				{job.results.length === 0 ? (
					<Text className={styles.faded}>{t("noResults")}</Text>
				) : (
					job.results.map((result) => (
						<div className={styles.result} key={result.id} data-job-result={result.outcome}>
							<div className={styles.resultHead}>
								<span className={styles.mono}>{result.provider}</span>
								<span data-job-result-outcome={result.outcome}>{result.outcome}</span>
								{result.error ? <span className={styles.errorText}>{result.error}</span> : null}
								{result.chars > result.preview.length ? (
									<span className={styles.faded}>{result.chars} chars</span>
								) : null}
							</div>
							{result.preview ? <pre className={styles.preview}>{result.preview}</pre> : null}
						</div>
					))
				)}
			</section>

			{job.roots.length > 0 ? (
				<section className={styles.section}>
					<h3 className={styles.heading}>{t("workspaceTitle")}</h3>
					{job.roots.map((root) => (
						<div className={styles.root} key={root.dir}>
							<span className={styles.mono}>{root.dir}</span> · {root.changed} changed, {root.removed} removed
							{root.complete ? "" : " (observation incomplete)"}
							{root.diffStat ? ` · ${root.diffStat}` : ""}
						</div>
					))}
				</section>
			) : null}

			{job.notes.length > 0 ? (
				<section className={styles.section}>
					<h3 className={styles.heading}>{t("notesTitle")}</h3>
					{job.notes.map((note, index) => (
						<div className={styles.note} key={index}>
							{note}
						</div>
					))}
				</section>
			) : null}

			{logOpen ? (
				<section className={styles.section}>
					<h3 className={styles.heading}>{t("logTitle")}</h3>
					<ErrorLine text={logError} />
					<pre className={styles.log} data-jobs-log="">
						{log ?? t("logEmpty")}
					</pre>
				</section>
			) : null}

			<section className={styles.section}>
				<h3 className={styles.heading}>{t("pathsTitle")}</h3>
				<div className={styles.path}>
					<span className={styles.faded}>log</span> <span className={styles.mono}>{job.logPath}</span>
				</div>
				<div className={styles.path}>
					<span className={styles.faded}>report</span> <span className={styles.mono}>{job.reportPath}</span>
				</div>
			</section>
		</div>
	);
}

/** A job's compact status mark. */
export function markOf(job: JobRow): string {
	if (job.phase !== "settled") {
		return job.phase === "preparing" ? "P" : job.phase === "running" ? "R" : job.phase === "stopping" ? "S" : "F";
	}
	switch (job.status) {
		case "completed":
			return "✓";
		case "failed":
			return "✗";
		case "partial":
			return "~";
		case "cancelled":
			return "-";
		case "timeout":
			return "T";
		case "interrupted":
			return "I";
		default:
			return "·";
	}
}

export const firstLine = (text: string): string => text.split("\n")[0]?.trim() || text.trim().slice(0, 80) || "(no task)";

export const elapsedOf = (job: JobRow, now: number): string => {
	const seconds = Math.max(0, Math.round(((job.finishedAt ?? now) - job.startedAt) / 1000));
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

export const costOf = (job: JobRow): string => {
	const cost = job.costUsd;
	if (cost === undefined) return "";
	return cost >= 0.01 ? `$${cost.toFixed(2)}` : `$${cost.toFixed(4)}`;
};
