// The composer's Jobs chip (its `below` slot, the chips under the frame): how many jobs run (or exist) and how many
// results are unread; a press opens the Jobs pane. It shows nothing while the session has no jobs, and nothing outside
// a session's composer. Jobs don't open tabs on their own: a job's tab opens from the Jobs pane or its completion card,
// and one tab follows the job last opened.

import { BoltIcon, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionSide, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { JobsPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { JobsBoard } from "./own.ts";
import styles from "./jobs-pane.module.css";

export function JobsChip({ where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const session = where.session;
	const hold = useHeld(JobsBoard, session === undefined ? undefined : { session }, ["jobs"]);
	const side = useSessionSide();
	const jobs = hold.kind === "ready" ? hold.held.data.jobs : undefined;
	if (session === undefined || hold.kind !== "ready" || jobs === undefined || jobs.length === 0) return null;
	const active = jobs.filter((job) => job.phase !== "settled").length;
	const unread = jobs.reduce((sum, job) => sum + job.unread, 0);
	return (
		<button
			className={styles.chip}
			data-jobs-header=""
			onClick={() => side?.open(JobsPane, undefined)}
			title={t("jobHeaderTitle")}
			type="button"
		>
			<BoltIcon />
			<span>{t("jobHeader", active, jobs.length)}</span>
			{unread > 0 ? <span className={styles.unread}>{t("unreadBadge", unread)}</span> : null}
		</button>
	);
}
