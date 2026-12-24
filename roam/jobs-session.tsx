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
import { firstLine, JobBody, JobHeader, JobLog } from "./job-view.tsx";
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

/** The job's live tab: its header with Stop, its runs with their timeline and output, its results, the action log
 * followed while it runs, and its changes, notes and files. */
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
	const clear = () => {
		void action.run((ctx) => board.clear({ jobId: job.id }, ctx));
	};
	return (
		<div className={styles.session} data-jobs-session={job.id}>
			<JobHeader job={job} now={now}>
				{active ? (
					<Button density="compact" disabled={action.pending} hierarchy="secondary" onClick={stop} type="button">
						{action.pending ? t("stopping") : t("stop")}
					</Button>
				) : (
					<Button density="compact" disabled={action.pending} hierarchy="tertiary" onClick={clear} type="button">
						{t("clear")}
					</Button>
				)}
			</JobHeader>
			<ErrorLine text={action.error} />
			<JobBody job={job} now={now}>
				<JobLog
					busy={action.pending}
					error={logError}
					follow={active}
					onRefresh={loadLog}
					text={log}
					title={t("sessionActivity")}
				/>
			</JobBody>
		</div>
	);
}

/** The tab's name: its task's first line (cut), else its id. */
export function JobTabName({ session, value, onName }: SideTabNameProps<JobId>) {
	const hold = useHeld(JobsBoard, { session }, ["jobs"]);
	const job = hold.kind === "ready" ? hold.held.data.jobs.find((each) => each.id === value) : undefined;
	// A job no longer held (a plugin reload, or a finished job pruned) keeps its short id, never the generic title.
	const name = job === undefined ? shortJobId(value) : tabNameOf(job);
	useEffect(() => onName(name), [name, onName]);
	return null;
}

/** A job id without its prefix and random suffix: `notify-card-check`. */
function shortJobId(id: string): string {
	return id.replace(/^j-/, "").replace(/-[0-9a-f]{8}$/, "") || id;
}

/** A job's tab name: its task's first line, cut to 32 characters. */
export function tabNameOf(job: JobRow): string {
	const line = firstLine(job.task);
	return line.length > 32 ? `${line.slice(0, 31)}…` : line;
}
