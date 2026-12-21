// The jobs plugin's own names, which its facets share: not its public API (its contract files), so no other plugin
// imports them. The server keeps each session's runtime in one host object; the worker reports through `JobsTools` and
// the page holds `JobsBoard`, both reading the host's rows.

import {
	arr,
	bool,
	int,
	map,
	method,
	num,
	obj,
	oneOf,
	opt,
	type SessionId,
	Server,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { jobsPlugin } from "./plugin.ts";

/** The session id schema: the brand is type-only, so the web bundle never names `SessionId` at run time. */
const Session = str<SessionId>();

/** One result of a job, as a row shows it. */
export const JobResultRow = obj({
	id: str(),
	provider: str(),
	outcome: str(),
	error: opt(str()),
	preview: str(),
	chars: int(),
	read: bool(),
	costUsd: opt(num()),
});

/** One result of a job (see `JobResultRow`). */
export type JobResultRow = {
	id: string;
	provider: string;
	outcome: string;
	error?: string;
	preview: string;
	chars: number;
	read: boolean;
	costUsd?: number;
};

/** One tool or status step of a run, as the timeline shows it. */
export const JobStepRow = obj({
	at: int(),
	category: oneOf("tool", "status"),
	text: str(),
	state: opt(oneOf("active", "done", "error")),
	tool: opt(str()),
	target: opt(str()),
	detail: opt(str()),
	durationMs: opt(int()),
});

/** One tool or status step of a run (see `JobStepRow`). */
export type JobStepRow = {
	at: number;
	category: "tool" | "status";
	text: string;
	state?: "active" | "done" | "error";
	tool?: string;
	target?: string;
	detail?: string;
	durationMs?: number;
};

/** A run's token usage so far. */
export const JobUsageRow = obj({
	inputTokens: opt(num()),
	outputTokens: opt(num()),
	cacheReadTokens: opt(num()),
	cacheWriteTokens: opt(num()),
	costUsd: opt(num()),
	completeness: oneOf("interim", "final", "unknown"),
});

/** A run's token usage so far (see `JobUsageRow`). */
export type JobUsageRow = {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	costUsd?: number;
	completeness: "interim" | "final" | "unknown";
};

/** One reading of a run's output tokens, for the live rate and sparkline. */
export const JobUsageSampleRow = obj({ at: int(), out: int() });

/** One reading of a run's output tokens (see `JobUsageSampleRow`). */
export type JobUsageSampleRow = { at: number; out: number };

/** One backend run of a job. */
export const JobRunRow = obj({
	backend: str(),
	phase: str(),
	progress: opt(str()),
	steps: opt(arr(JobStepRow)),
	text: opt(str()),
	usage: opt(JobUsageRow),
	usageSamples: opt(arr(JobUsageSampleRow)),
	startedAt: opt(int()),
	timeoutMs: opt(int()),
});

/** One backend run of a job (see `JobRunRow`). */
export type JobRunRow = {
	backend: string;
	phase: string;
	progress?: string;
	steps?: JobStepRow[];
	text?: string;
	usage?: JobUsageRow;
	usageSamples?: JobUsageSampleRow[];
	startedAt?: number;
	timeoutMs?: number;
};

/** A workspace root's observed changes. */
export const JobRootRow = obj({
	dir: str(),
	changed: int(),
	removed: int(),
	complete: bool(),
	diffStat: str(),
});

/** A workspace root's observed changes (see `JobRootRow`). */
export type JobRootRow = { dir: string; changed: number; removed: number; complete: boolean; diffStat: string };

/** A job as the pane and the agent's prompt section show it. */
export const JobRow = obj({
	id: str(),
	task: str(),
	mode: oneOf("workspace", "research"),
	backends: arr(str()),
	phase: oneOf("preparing", "running", "stopping", "finalizing", "settled"),
	status: oneOf("running", "completed", "failed", "partial", "cancelled", "timeout", "interrupted"),
	startedAt: int(),
	finishedAt: opt(int()),
	cwd: str(),
	writable: bool(),
	model: str(),
	runs: arr(JobRunRow),
	results: arr(JobResultRow),
	roots: arr(JobRootRow),
	costUsd: opt(num()),
	unread: int(),
	notes: arr(str()),
	tags: opt(arr(str())),
	dependsOn: opt(arr(str())),
	budgetUsd: opt(num()),
	maxSteps: opt(int()),
	idleTimeoutMs: opt(int()),
	worktree: opt(obj({ path: str(), branch: str(), root: str() })),
	fallbacks: opt(arr(str())),
	format: opt(oneOf("text", "json")),
	logPath: str(),
	reportPath: str(),
});

/** A job as the pane and the agent's prompt section show it (see `JobRow`). */
export type JobRow = {
	id: string;
	task: string;
	mode: "workspace" | "research";
	backends: string[];
	phase: "preparing" | "running" | "stopping" | "finalizing" | "settled";
	status: "running" | "completed" | "failed" | "partial" | "cancelled" | "timeout" | "interrupted";
	startedAt: number;
	finishedAt?: number;
	cwd: string;
	writable: boolean;
	model: string;
	runs: JobRunRow[];
	results: JobResultRow[];
	roots: JobRootRow[];
	costUsd?: number;
	unread: number;
	notes: string[];
	tags?: string[];
	dependsOn?: string[];
	budgetUsd?: number;
	maxSteps?: number;
	idleTimeoutMs?: number;
	worktree?: { path: string; branch: string; root: string };
	fallbacks?: string[];
	format?: "text" | "json";
	logPath: string;
	reportPath: string;
};

/** What every jobs tool answer carries: the text for the model, and the job's id and status where there is one. */
export const JobsAnswer = obj({
	text: str(),
	jobId: opt(str()),
	status: opt(str()),
	reportPath: opt(str()),
	backends: opt(arr(str())),
});

/** What a jobs tool answer carries (see `JobsAnswer`). */
export type JobsAnswer = {
	text: string;
	jobId?: string;
	status?: string;
	reportPath?: string;
	backends?: string[];
};

/** What a job's log read answers. */
export const JobsLogAnswer = obj({ text: str(), next: int(), size: int() });

/** What a job's log read answers (see `JobsLogAnswer`). */
export type JobsLogAnswer = { text: string; next: number; size: number };

/** A model or reasoning selection: one string, or one per backend. */
const Selection = union([str(), map(str())]);

/** The args of `start` on the host and `JobsTools`. */
export const JobsStartArgs = obj({
	session: Session,
	cwd: str(),
	task: str(),
	name: opt(str()),
	context: opt(str()),
	model: opt(Selection),
	reasoning: opt(Selection),
	notify: opt(oneOf("brief", "full", "none", "on-failure")),
	mode: opt(oneOf("workspace", "research")),
	refs: opt(arr(str())),
	write: opt(bool()),
	writeRoots: opt(arr(str())),
	detach: opt(bool()),
	timeoutMs: opt(int()),
	idleTimeoutMs: opt(int()),
	budgetUsd: opt(num()),
	maxSteps: opt(int()),
	backends: opt(arr(str())),
	fallbacks: opt(arr(str())),
	tags: opt(arr(str(), { max: 8 })),
	dependsOn: opt(arr(str(), { max: 8 })),
	env: opt(map(str())),
	worktree: opt(bool()),
	branch: opt(str()),
	format: opt(oneOf("text", "json")),
	resultSchema: opt(map(unknown())),
});

/** The args of `status` on the host and `JobsTools`. */
export const JobsStatusArgs = obj({
	session: Session,
	jobId: opt(str()),
	backends: opt(arr(str())),
	maxChars: opt(int()),
});

/** The args of `log` on the host and `JobsTools`. */
export const JobsLogArgs = obj({
	session: Session,
	jobId: str(),
	since: opt(int()),
	maxBytes: opt(int()),
	maxChars: opt(int()),
	query: opt(str()),
});

/** The args of `wait` on the host and `JobsTools`. */
export const JobsWaitArgs = obj({
	session: Session,
	jobId: str(),
	timeoutMs: opt(int()),
	maxChars: opt(int()),
});

/** The args of `stop` on the host and `JobsTools`. */
export const JobsStopArgs = obj({ session: Session, jobId: str() });

/** The args of `diff` and `prune` on the host and `JobsTools`. */
export const JobsJobArgs = obj({ session: Session, jobId: str() });
export const JobsPruneArgs = obj({ session: Session, jobId: opt(str()) });

/** The args of the page's `log` read on `JobsBoard`. */
export const BoardLogArgs = obj({
	jobId: str(),
	since: opt(int()),
	maxBytes: opt(int()),
	query: opt(str()),
});

/** What the host object serves: the rows of every session and every job action. */
export const JobsHostObject = jobsPlugin.local("host", {
	version: 1,
	params: {},
	members: {
		/** Each session's jobs, by session id, newest first. */
		rows: map(arr(JobRow)),
		backends: method(obj({ session: Session }), JobsAnswer),
		start: method(JobsStartArgs, JobsAnswer),
		status: method(JobsStatusArgs, JobsAnswer),
		log: method(JobsLogArgs, JobsAnswer),
		wait: method(JobsWaitArgs, JobsAnswer),
		stop: method(JobsStopArgs, JobsAnswer),
		diff: method(JobsJobArgs, JobsAnswer),
		prune: method(JobsPruneArgs, JobsAnswer),
		/** The raw log text for the page's log view. */
		logForPage: method(obj({ session: Session, jobId: str(), since: opt(int()), maxBytes: opt(int()), query: opt(str()) }), JobsLogAnswer),
	},
});

/**
 * A session's jobs for its people's page: the rows the session's worker reported, live, and the page's actions (stop
 * a running job, read its log). A page never starts a job: the agents do.
 */
export const JobsBoard = jobsPlugin.remote("board", {
	version: 1,
	params: { session: Session },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { jobs: arr(JobRow) },
	methods: {
		/** Stops a running job of this session. */
		stop: method(obj({ jobId: str() }), JobsAnswer),
		/** Reads a job's action log for the page's log view. */
		log: method(BoardLogArgs, JobsLogAnswer),
	},
});

/**
 * A session's jobs for its own agents: the same rows and actions the `jobs` tool calls, admitted only to the session's
 * own worker.
 */
export const JobsTools = jobsPlugin.remote("worker", {
	version: 1,
	params: { session: Session },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		backends: method(obj({}), JobsAnswer),
		start: method(JobsStartArgs, JobsAnswer),
		status: method(JobsStatusArgs, JobsAnswer),
		log: method(JobsLogArgs, JobsAnswer),
		wait: method(JobsWaitArgs, JobsAnswer),
		stop: method(JobsStopArgs, JobsAnswer),
		diff: method(JobsJobArgs, JobsAnswer),
		prune: method(JobsPruneArgs, JobsAnswer),
	},
});
