// The composer's Jobs chip (its `below` slot, the chips under the frame): how many jobs run (or exist) and how many
// results are unread; a press opens the Jobs pane. It also watches the session's jobs for new ones started while the
// page is open and opens each one's own tab in the session's area (unfocused), so an agent's job shows its live
// session beside the conversation like a subagent's tab. It shows nothing while the session has no jobs, and nothing
// outside a session's composer.

import { BoltIcon, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionSide, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef } from "react";
import type { JobId } from "./contract.ts";
import { JobSessionPane, JobsPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { JobsBoard } from "./own.ts";
import styles from "./jobs-pane.module.css";

export function JobsChip({ where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const session = where.session;
	const hold = useHeld(JobsBoard, session === undefined ? undefined : { session }, ["jobs"]);
	const side = useSessionSide();
	const jobs = hold.kind === "ready" ? hold.held.data.jobs : undefined;
	// Jobs already there when the page first reads them: never opened; a job that appears after opens its own tab.
	const seen = useRef<Set<string> | undefined>(undefined);
	useEffect(() => {
		if (jobs === undefined) return;
		if (seen.current === undefined) {
			seen.current = new Set(jobs.map((job) => job.id));
			return;
		}
		if (side === undefined) return;
		for (const job of jobs) {
			if (seen.current.has(job.id)) continue;
			seen.current.add(job.id);
			side.open(JobSessionPane, job.id as JobId, { focus: false });
		}
	}, [jobs, side]);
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
