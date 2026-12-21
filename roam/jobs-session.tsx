// A job's own tab in a session's area (like a subagent's tab): its task, live status, the job's action log followed
// while it runs, its results, workspace changes and paths. A tab per job, named by its task's first line.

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
import type { SidePartProps, SideTabNameProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { JobId } from "./contract.ts";
import { costOf, elapsedOf, firstLine, markOf } from "./jobs-pane.tsx";
import styles from "./jobs-pane.module.css";
import { messages } from "./messages.ts";
import { JobsBoard, type JobRow } from "./own.ts";

/** A job's tab in session `session`'s area. */
export function JobSessionView({ session, route }: SidePartProps<JobId>) {
	return <SessionJob jobId={route.value} key={`${session}:${route.value}`} session={session} />;
}

/** The tab of one job: its `JobsBoard`, or why it can't be held. */
function SessionJob({ session, jobId }: { readonly session: SessionId; readonly jobId: JobId }) {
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
		case "ready": {
			const job = hold.held.data.jobs.find((each) => each.id === jobId);
			return job === undefined ? (
				<Text className={styles.none} data-jobs-gone="">
					{t("jobNotFound")}
				</Text>
			) : (
				<JobSession action={action} board={hold.held.plain} job={job} />
			);
		}
	}
}

/** The job's live tab: task and facts, Stop and Refresh, the followed action log, results, changes and paths. */
function JobSession({
	job,
	board,
	action,
}: {
	readonly job: JobRow;
	readonly board: PlainAccess<typeof JobsBoard>;
	readonly action: Action;
}) {
	const { t } = useMessages(messages);
	const active = job.phase !== "settled";
	const [log, setLog] = useState<string | undefined>();
	const [logError, setLogError] = useState<string | undefined>();
	const [now, setNow] = useState(() => Date.now());
	// The latest `overlap`: a call started by the effect below (the next poll) runs through it, never a stale render's.
	const overlap = useRef(action.overlap);
	useLayoutEffect(() => {
		overlap.current = action.overlap;
	}, [action]);
	const loadLog = useCallback(() => {
		void overlap
			.current((ctx) => board.log({ jobId: job.id, since: 0, maxBytes: 64000 }, ctx))
			.then((result) => {
				if (result.kind === "done") {
					setLog(result.value.text);
					setLogError(undefined);
				} else if (result.kind === "failed") setLogError(result.error);
			});
	}, [board, job.id]);
	useEffect(() => {
		loadLog();
		if (!active) return;
		const timer = setInterval(loadLog, 1000);
		return () => clearInterval(timer);
	}, [active, loadLog]);
	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [active]);
	const stop = () => {
		void action.run((ctx) => board.stop({ jobId: job.id }, ctx));
	};
	return (
		<div className={styles.session} data-jobs-session={job.id}>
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
					<Button density="compact" disabled={action.pending} hierarchy="tertiary" onClick={loadLog} type="button">
						{t("refresh")}
					</Button>
				</div>
				<ErrorLine text={action.error} />
				<ErrorLine text={logError} />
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
				<h3 className={styles.heading}>{t("sessionActivity")}</h3>
				<pre className={styles.log} data-jobs-log="">
					{log === undefined ? t("logEmpty") : log || t("logEmpty")}
				</pre>
			</section>

			<section className={styles.section}>
				<h3 className={styles.heading}>{t("resultsTitle")}</h3>
				{job.results.length === 0 ? (
					<Text className={styles.faded}>{t("noResults")}</Text>
				) : (
					job.results.map((result) => (
						<div className={styles.result} data-job-result={result.outcome} key={result.id}>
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

/** The tab's name: its task's first line (cut), else its id. */
export function JobTabName({ session, value, onName }: SideTabNameProps<JobId>) {
	const hold = useHeld(JobsBoard, { session }, ["jobs"]);
	const job = hold.kind === "ready" ? hold.held.data.jobs.find((each) => each.id === value) : undefined;
	const name = job === undefined ? undefined : tabNameOf(job);
	useEffect(() => onName(name), [name, onName]);
	return null;
}

/** A job's tab name: its task's first line, cut to 32 characters. */
export function tabNameOf(job: JobRow): string {
	const line = firstLine(job.task);
	return line.length > 32 ? `${line.slice(0, 31)}…` : line;
}
