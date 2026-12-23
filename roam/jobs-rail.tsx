// The Jobs section of the coding rail (the left sidebar): the open session's jobs — running ones first, then settled
// ones with unread results, then the rest — each a row that opens the job's own tab; the section's heading opens the
// Jobs pane. It draws nothing outside a session's area, or while the session has no jobs, as the composer chip it
// replaces did. The rail stays mounted for the app's life, so the hold follows the address's session: another
// session's jobs are another hold, and the last one is let go.

import { SideNavigation } from "@earendil-works/elanor-react";
import { sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BoltIcon, useHeld, useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { CodingRailSection } from "@earendil-works/pi-roam/v1/web/coding";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useId } from "react";
import { JobSessionPane, JobsPane } from "./contract.web.ts";
import { firstLine, StatusIcon, statusKeyOf, toneOf } from "./job-view.tsx";
import { messages } from "./messages.ts";
import { JobsBoard, type JobRow } from "./own.ts";
import { jobsPlugin } from "./plugin.ts";
import styles from "./jobs-pane.module.css";

/** The most job rows the rail lists; the rest open the Jobs pane. */
const RAIL_JOBS = 8;

/** The workspace the address shows and its piece in the coding app (a job's tab is a side piece). */
function useShownWorkspace(): { readonly workspace: WorkspaceId | undefined; readonly piece: readonly string[] } {
	const route = useRoute();
	if (route.kind !== "target" && route.kind !== "at") return { workspace: undefined, piece: [] };
	if (route.target.kind !== "workspace") return { workspace: undefined, piece: [] };
	return { workspace: route.target.workspace, piece: route.piece };
}

/** The session's jobs in the order the rail lists them: active, unread, then the rest. */
function ordered(jobs: readonly JobRow[]): readonly JobRow[] {
	const active = jobs.filter((job) => job.phase !== "settled");
	const unread = jobs.filter((job) => job.phase === "settled" && job.unread > 0);
	const rest = jobs.filter((job) => job.phase === "settled" && job.unread === 0);
	return [...active, ...unread, ...rest];
}

function JobsRailSection({ root: _root }: { readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const label = useId();
	const links = useLinks();
	const { workspace, piece } = useShownWorkspace();
	const session = workspace === undefined ? undefined : sessionOf(workspace);
	const hold = useHeld(JobsBoard, session === undefined ? undefined : { session }, ["jobs"]);
	if (workspace === undefined || hold.kind !== "ready") return null;
	const jobs = hold.held.data.jobs;
	if (jobs.length === 0) return null;
	const active = jobs.filter((job) => job.phase !== "settled");
	const unread = jobs.reduce((sum, job) => sum + job.unread, 0);
	const shown = ordered(jobs).slice(0, RAIL_JOBS);
	const more = jobs.length - shown.length;
	const openJob = piece[0] === "~side" && piece[1] === JobSessionPane.part ? piece[2] : undefined;
	const target = { kind: "workspace" as const, workspace };
	const pane = links.href(target, { kind: "piece", piece: ["~side", JobsPane.part] });
	const tab = (jobId: string) =>
		links.href(target, { kind: "piece", piece: ["~side", JobSessionPane.part, jobId] });
	return (
		<SideNavigation.Root aria-labelledby={label} data-jobs-rail={workspace}>
			<SideNavigation.Group aria-labelledby={label} className={styles.railGroup} role="group">
				<SideNavigation.GroupLabel className={styles.railLabel} id={label}>
					<a className={styles.railHeading} data-jobs-rail-head="" href={pane} title={t("jobHeaderTitle")}>
						<BoltIcon />
						<span className={styles.railHeadingText}>{t("jobHeader", active.length, jobs.length)}</span>
						{unread > 0 ? <span className={styles.unread}>{t("unreadBadge", unread)}</span> : null}
					</a>
				</SideNavigation.GroupLabel>
				<SideNavigation.List>
					{shown.map((job) => (
						<SideNavigation.Item key={job.id}>
							<SideNavigation.Link
								active={openJob === job.id}
								aria-description={job.unread > 0 ? t("unreadCount", job.unread) : undefined}
								className={styles.railLink}
								data-job-id={job.id}
								data-job-phase={job.phase}
								data-job-status={job.status}
								data-job-unread={job.unread > 0 ? "" : undefined}
								data-tone={toneOf(job)}
								href={tab(job.id)}
								iconStart={<StatusIcon job={job} size={14} />}
								title={`${firstLine(job.task)} · ${t(statusKeyOf(job))}`}
							>
								<span className={styles.railLine}>
									<span className={styles.railName}>{firstLine(job.task)}</span>
									{job.unread > 0 ? (
										<span className={styles.railBadge}>{job.unread}</span>
									) : null}
								</span>
							</SideNavigation.Link>
						</SideNavigation.Item>
					))}
					{more > 0 ? (
						<SideNavigation.Item>
							<SideNavigation.Link className={styles.railLink} href={pane}>
								<span className={styles.railName}>{t("railMore", more)}</span>
							</SideNavigation.Link>
						</SideNavigation.Item>
					) : null}
				</SideNavigation.List>
			</SideNavigation.Group>
		</SideNavigation.Root>
	);
}

/** The Jobs group in the rail, after Pinned and before Places. */
export const JOBS_SECTION: CodingRailSection = {
	slot: "body",
	part: jobsPlugin.id("rail"),
	order: 30,
	component: JobsRailSection,
};
