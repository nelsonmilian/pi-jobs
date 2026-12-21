// The jobs plugin's contract: the jobs tool's switches kind (`nmilian.jobs.tools`), its tool's installed name, and the
// job id its pane's address carries. Data only: every facet imports it.

import { agentTool, type Brand, type IdOf, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { jobsPlugin } from "./plugin.ts";

/** A job's id, as the runtime makes it (`j-<label>-<8 hex>`), checked at the wire. */
export type JobId = Brand<string, "nmilian.jobs.job">;

/** A job's id, checked at the wire. */
export const JobId = str<JobId>({ min: 1, max: 80, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]*$" });

/** The jobs tool's switches, in the order Settings shows them. */
export const JOBS_SWITCHES = ["jobs"] as const;

/** The jobs tools: one switch per tool; Use gives the agents those switched on. */
export const JobsToolsKind = jobsPlugin.thing("tools", toolSwitches(JOBS_SWITCHES, "Jobs"));

/** A jobs tools thing's id. */
export type JobsToolsId = IdOf<typeof JobsToolsKind>;

/** The jobs tool's installed name (`nmilian__jobs__tools__jobs`): its card's key and its calls' name. */
export const JOBS_TOOL = agentTool(JobsToolsKind.name, "jobs");

/** What a finished job's completion message carries for the transcript to draw (`JobFinished`). */
export type JobFinishedData = {
	readonly jobId: string;
	readonly task: string;
	readonly status: string;
	readonly outcome?: string;
	readonly backends: string[];
	readonly model?: string;
	readonly elapsedMs?: number;
	readonly costUsd?: number;
	readonly preview?: string;
	readonly error?: string;
	readonly changed?: number;
	readonly removed?: number;
};

/** A finished job's completion message in a session's transcript, drawn as a card (not the raw pointer text). */
export const JobFinished = jobsPlugin.entry<JobFinishedData>("finished");
