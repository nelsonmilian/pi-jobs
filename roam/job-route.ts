// The Jobs pane's piece of the address (`~side/nmilian.jobs.pane/<jobId>`): the job shown, so a reload lands on it and
// Back returns to the one shown before. No piece: the newest active job, else the newest job.

import { checkValue } from "@earendil-works/pi-roam/v1";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { type JobId, JobId as JobIdSchema } from "./contract.ts";

/** The pane's route shape: a job's id, or none. */
export const jobRoute: RouteShape<JobId | undefined> = {
	parse: (segments) => {
		const [job, ...rest] = segments;
		if (job === undefined) return { value: undefined, inner: [] };
		if (rest.length > 0 || checkValue(JobIdSchema, job) !== undefined) return undefined;
		return { value: job as JobId, inner: [] };
	},
	format: (job) => (job === undefined ? [] : [job]),
};

/** A job tab's route shape: one job's id. */
export const jobSessionRoute: RouteShape<JobId> = {
	parse: (segments) => {
		const [job, ...rest] = segments;
		if (job === undefined || rest.length > 0 || checkValue(JobIdSchema, job) !== undefined) return undefined;
		return { value: job as JobId, inner: [] };
	},
	format: (job) => [job],
};
