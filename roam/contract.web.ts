// The jobs plugin's web contract: its side entry's token, so a tool card's "Open jobs" opens the jobs pane.

import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { JobId } from "./contract.ts";

/** The plugin's names on the page: its side entry's token. */
const jobsWeb = plugin("nmilian.jobs");

/** The Jobs pane, a side entry of `SessionParts` showing the session's jobs (one job, or none: the newest active). */
export const JobsPane = jobsWeb.sidePart<JobId | undefined>("pane");

/** A job's own tab in a session's area (`~side/nmilian.jobs.session/<jobId>`): its live log, status and results. */
export const JobSessionPane = jobsWeb.sidePart<JobId>("session");
