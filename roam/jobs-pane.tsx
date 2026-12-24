// The Jobs pane, a side entry of a session view: the session's jobs listed with their status, progress, results and
// workspace changes, live from the server's `JobsBoard`; a selected job's detail, its action log, and Stop for a
// running job. The job is a piece of the address (`~side/nmilian.jobs.pane/<jobId>`), so Back returns to the job shown
// before and a reload lands on it.

import { Button, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	type Action,
	BoltIcon,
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
import {
	BackendIcon,
	costOf,
	elapsedOf,
	firstLine,
	JobBody,
	JobHeader,
	JobLog,
	markOf,
	StatusIcon,
	statusKeyOf,
	toneOf,
} from "./job-view.tsx";
import { messages } from "./messages.ts";
import { JobsBoard, type JobRow } from "./own.ts";
import styles from "./jobs-pane.module.css";

export { costOf, elapsedOf, firstLine, markOf } from "./job-view.tsx";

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
	const stopped = jobs.filter(
		(job) => job.phase === "settled" && (job.status === "cancelled" || job.status === "interrupted"),
	);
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
				<div className={styles.empty} data-jobs-none="">
					<span className={styles.emptyIcon} aria-hidden>
						<BoltIcon />
					</span>
					<Text className={styles.emptyTitle}>{t("noJobsTitle")}</Text>
					<Text className={styles.none}>{t("noJobs")}</Text>
					<code className={styles.emptyHint}>{t("noJobsHint")}</code>
				</div>
			</section>
		);
	return (
		<section className={styles.pane} data-jobs-pane="">
			<div className={styles.work}>
				{stopped.length > 0 ? (
					<div className={styles.listBar}>
						<Button
							density="compact"
							disabled={action.pending}
							hierarchy="tertiary"
							onClick={() => void action.run((ctx) => board.clear({}, ctx))}
							type="button"
						>
							{t("clearStopped", stopped.length)}
						</Button>
					</div>
				) : null}
				{jobs.length > 1 ? (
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
				) : null}
				{shown === undefined ? (
					<Text className={styles.none}>{t("noSelection")}</Text>
				) : (
					<JobDetail action={action} board={board} job={shown} key={shown.id} now={now} />
				)}
			</div>
		</section>
	);
}

/** One job's row in the list: its status mark, its task's first line and time, its backends, state and cost, and how
 * much of its time an active one has used. */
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
	const { t } = useMessages(messages);
	const active = job.phase !== "settled";
	const run = job.runs[0];
	const startedAt = run?.startedAt ?? job.startedAt;
	const timeoutMs = active ? run?.timeoutMs : undefined;
	const cost = costOf(job);
	return (
		<button
			aria-current={selected ? "true" : undefined}
			className={`${styles.tone} ${styles.row}`}
			data-job-id={job.id}
			data-job-phase={job.phase}
			data-job-selected={selected ? "" : undefined}
			data-job-status={job.status}
			data-job-unread={job.unread > 0 ? "" : undefined}
			data-tone={toneOf(job)}
			onClick={onSelect}
			type="button"
		>
			<span className={styles.mark} data-job-mark={markOf(job)}>
				<StatusIcon job={job} size={active ? 16 : 14} />
			</span>
			<span className={styles.rowBody}>
				<span className={styles.rowLine}>
					<span className={styles.rowName}>{firstLine(job.task)}</span>
					<span className={styles.rowTime}>{elapsedOf(job, now)}</span>
				</span>
				<span className={styles.rowLine}>
					<span className={styles.rowFacts}>
						<BackendIcon backend={job.backends[0] ?? "pi"} size={12} />
						<span className={styles.rowBackends}>{job.backends.join(" + ")}</span>
						<span className={styles.rowState}>{t(statusKeyOf(job))}</span>
						{cost ? <span>{cost}</span> : null}
					</span>
					{job.unread > 0 ? <span className={styles.dot} data-job-dot="" title={t("unreadCount", job.unread)} /> : null}
				</span>
				{timeoutMs !== undefined && timeoutMs > 0 ? (
					<span className={styles.bar} data-bar-active="" data-row-bar="">
						<span style={{ inlineSize: `${(Math.min(1, Math.max(0, (now - startedAt) / timeoutMs)) * 100).toFixed(2)}%` }} />
					</span>
				) : null}
			</span>
		</button>
	);
}

/** The selected job: its header and actions, what it did, and its action log once asked for. */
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
	const clear = () => {
		void action.run((ctx) => board.clear({ jobId: job.id }, ctx));
	};
	return (
		<div className={styles.detail} data-jobs-detail={job.id}>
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
				<Button aria-expanded={logOpen} density="compact" hierarchy="tertiary" onClick={toggleLog} type="button">
					{logOpen ? t("hideLog") : t("showLog")}
				</Button>
			</JobHeader>
			<ErrorLine text={action.error} />
			<JobBody job={job} now={now}>
				{logOpen ? (
					<JobLog
						busy={action.pending}
						error={logError}
						follow={active}
						onRefresh={loadLog}
						reveal
						text={log}
						title={t("logTitle")}
					/>
				) : null}
			</JobBody>
		</div>
	);
}
