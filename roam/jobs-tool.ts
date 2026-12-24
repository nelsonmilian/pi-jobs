// The `jobs` tool (behind code mode, in the namespace `nmilian__jobs__tools`): submit and manage bounded background
// jobs through the server's jobs host. Jobs run on This device in the conversation's working folder.

import { resolve } from "node:path";
import {
	arr,
	bool,
	described,
	int,
	map,
	num,
	obj,
	oneOf,
	opt,
	type SessionId,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { JOBS_TOOL } from "./contract.ts";
import { JobsTools } from "./own.ts";
import { folderExists } from "./paths.ts";

const Selection = union([str({ max: 160 }), map(str({ max: 160 }))]);

const Parameters = obj({
	name: opt(str({ max: 32 })),
	context: opt(str({ max: 48000 })),
	model: opt(Selection),
	reasoning: opt(Selection),
	notify: opt(
		described(
			oneOf("brief", "full", "none", "on-failure"),
			"brief sends a short completion pointer. on-failure notifies only when the job does not complete successfully. full is a deprecated alias. none stays silent.",
		),
	),
	jobId: opt(str({ max: 80 })),
	since: opt(int({ min: 0 })),
	maxChars: opt(int({ min: 200, max: 60000 })),
	maxBytes: opt(int({ min: 500, max: 60000 })),
	query: opt(
		described(str({ min: 1, max: 200 }), "Case-insensitive substring to search in a job action log when action is log."),
	),
	waitTimeoutMs: opt(
		described(
			int({ min: 100, max: 3600000 }),
			"start: optionally wait inline this long; omitted returns immediately. wait: default 20000. Does not change execution deadlines.",
		),
	),
	mode: opt(
		described(
			oneOf("workspace", "research"),
			"workspace: local read tools; write:true enables edits for one backend. research: native web tools only, task/context. Defaults to workspace for Pi or workspace inputs, otherwise research.",
		),
	),
	action: opt(
		oneOf("backends", "agents", "agent", "start", "status", "log", "wait", "stop", "diff", "prune"),
	),
	task: opt(str({ min: 1, max: 16000 })),
	agent: opt(
		described(
			str({ max: 32 }),
			"Persistent agent name: start sends a turn to it; action agent defines, resets or removes it; action agents lists them.",
		),
	),
	backend: opt(
		described(str({ max: 32 }), "For action agent: the CLI backend the agent runs on (claude, codex, grok, antigravity, pi)."),
	),
	role: opt(
		described(
			str({ max: 4000 }),
			"For action agent: the agent's standing role, sent as context with every turn.",
		),
	),
	reset: opt(
		described(bool(), "For action agent: forget the agent's native session; its next turn starts a new one."),
	),
	delete: opt(described(bool(), "For action agent: remove the agent. Its stored jobs stay.")),
	cwd: opt(
		described(
			str({ max: 500 }),
			"Working directory for this job, absolute or relative to the conversation folder. Defaults to the conversation folder.",
		),
	),
	tags: opt(
		described(
			arr(str({ max: 32 }), { max: 8 }),
			"Free-form labels for grouping and filtering in the Jobs pane.",
		),
	),
	dependsOn: opt(
		described(
			arr(str({ max: 80 }), { max: 8 }),
			"Job ids that must settle successfully before this job starts. Their results are included as context.",
		),
	),
	budgetUsd: opt(
		described(
			num({ min: 0.0001, max: 10000 }),
			"Stop the job when its live cost reaches this many USD.",
		),
	),
	maxSteps: opt(
		described(int({ min: 1, max: 1000 }), "Stop the job when its tool/status steps reach this count."),
	),
	idleTimeoutMs: opt(
		described(
			int({ min: 100, max: 3600000 }),
			"Stop a run that produces no progress for this many milliseconds.",
		),
	),
	env: opt(
		described(
			map(str({ max: 8192 })),
			"Extra environment variables for the job's CLI process. Never stored in the job record.",
		),
	),
	worktree: opt(
		described(
			bool({ default: false }),
			"Run this workspace write job in a fresh git worktree on a new branch. Changes are kept for review.",
		),
	),
	branch: opt(described(str({ max: 80 }), "Branch name for worktree; implies worktree:true.")),
	fallbacks: opt(
		described(
			arr(str({ max: 32 }), { max: 5 }),
			"Backends tried sequentially if every primary backend fails.",
		),
	),
	format: opt(
		described(
			oneOf("text", "json"),
			"Ask for JSON output and validate it against resultSchema (default schema: any object).",
		),
	),
	resultSchema: opt(
		described(
			map(unknown()),
			"JSON Schema object the final result must validate against; implies format:json.",
		),
	),
	refs: opt(arr(str({ max: 500 }), { max: 24 })),
	write: opt(bool({ default: false })),
	writeRoots: opt(
		described(
			arr(str({ max: 500 }), { max: 8 }),
			"Additional roots this job may edit; refs alone do not grant write access.",
		),
	),
	transcript: opt(bool({ default: false })),
	detach: opt(described(bool(), "Must be false. Jobs are session-owned.")),
	timeoutMs: opt(
		described(
			int({ min: 100, max: 3600000 }),
			"Per-run execution deadline: default 600000, maximum 3600000. Independent of waitTimeoutMs.",
		),
	),
	backends: opt(
		described(
			arr(str({ max: 32 }), { min: 1, max: 5 }),
			"Execution backends, default [pi]. Native CLIs keep their own authentication and web and workspace tools. Pi uses its configured model providers and workspace tools.",
		),
	),
});

const Output = obj({
	text: str(),
	jobId: opt(str()),
	status: opt(str()),
	reportPath: opt(str()),
	backends: opt(arr(str())),
});

/** The namespace's one line in every request. */
export const JOBS_DESCRIPTION =
	"Background jobs: run bounded tasks through Pi or native coding CLIs (codex, claude, grok, antigravity), with status, logs, waits, diff, prune and stop.";

/** How to use the tool, on demand (`api("nmilian__jobs__tools")`). */
export const JOBS_INSTRUCTIONS =
	"One tool, `jobs`, with `action`:\n" +
	"- `backends`: executor capabilities; does not prove a CLI is installed or logged in.\n" +
	"- `agents`: lists persistent project agents (name, backend, workspace, idle/running, turns, session).\n" +
	"- `agent`: defines or updates one with `agent` (name) plus `backend`, `cwd`, `role`, optional `model`, `reasoning`, `write`, `writeRoots`; `reset:true` forgets its session, `delete:true` removes it.\n" +
	"- `start`: `task` (required) and optional `context`, `refs`, `write`, `writeRoots`, `mode`, `model`, `reasoning`, `backends` (default [pi]), `fallbacks`, `timeoutMs`, `idleTimeoutMs`, `budgetUsd`, `maxSteps`, `notify`, `tags`, `cwd`, `env`, `dependsOn`, `worktree`/`branch`, `format`/`resultSchema`, `waitTimeoutMs`; or `agent` (name) to send a turn to a persistent agent: it runs on that agent's backend, in its workspace, with its role, resuming its session. Returns immediately unless `waitTimeoutMs` is given. Writes require exactly one primary backend; `worktree:true` runs a write job in a fresh git worktree. Jobs run on This device.\n" +
	"- `status`: with no `jobId`, lists jobs; with `jobId`, reads its report (unread results first).\n" +
	"- `wait`: waits for `jobId` (`waitTimeoutMs`, default 20000) and reads its report. Aborting leaves the job running.\n" +
	"- `log`: reads `jobId`'s action log (`since` byte offset, `maxBytes`, or `query` to search).\n" +
	"- `diff`: lists the workspace changes and worktree a job observed.\n" +
	"- `stop`: stops `jobId`.\n" +
	"- `prune`: deletes stored files of settled, read jobs (all, or one with `jobId`).\n" +
	"Verify returned claims and workspace changes before relying on them. Settled jobs with unread results also appear in a prompt section, and the Jobs pane in the session shows them live; a settled job can be cleared from the pane without deleting its stored files.";

const record = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** What a call acted on, kept for a settled script's list (its job id, when it has one). */
const jobSubject = (_args: object, outcome: { readonly details?: unknown } | undefined) => {
	const details = record(outcome?.details);
	if (!details) return {};
	const action = typeof details.action === "string" ? details.action : "jobs";
	return {
		action,
		...(typeof details.jobId === "string" ? { jobId: details.jobId } : {}),
		...(typeof details.status === "string" ? { status: details.status } : {}),
	};
};

/** The jobs tool for session workers; `harness` gives the calling conversation's working folder. */
export function jobsTools(
	session: SessionId,
	harness: { readonly value: OpenHarness | undefined },
) {
	return [
		defineTool({
			name: JOBS_TOOL,
			subject: jobSubject,
			description:
				"Submit and manage bounded background jobs through Pi or native CLIs. start takes one task and optional context; backends defaults to [pi] and may fan out to several executors. Pi uses its configured provider authentication and models (provider/model). Native backends codex, claude, grok and antigravity use their own CLI authentication and native tools in research or workspace mode. Workspace jobs can read refs and edit with write:true. Writes require exactly one backend; read-only jobs can fan out. research mode is native web tools only. model/reasoning can be a string or a map keyed by backend. start returns immediately unless waitTimeoutMs is supplied. status, log, wait and stop work for every backend. Aborting a wait leaves execution running. All jobs belong to this session. Use action backends to inspect executor capabilities. Verify returned claims and workspace changes.",
			parameters: Parameters,
			structuredOutputSchema: Output,
			execute: async (params, api, context) => {
				const location = await harness.value?.location(conversationKey(api.conversationId), context);
				const baseCwd = location?.folder ?? api.env?.cwd;
				if (!baseCwd) throw Error("jobs: this conversation has no working folder on This device.");
				if (!folderExists(baseCwd))
					throw Error(`jobs: working folder ${baseCwd} is not on This device; pi-jobs runs jobs on This device only.`);
				const cwd = params.cwd === undefined ? baseCwd : resolve(baseCwd, params.cwd);
				if (!folderExists(cwd))
					throw Error(`jobs: working directory ${cwd} is not on This device.`);
				const action = params.action ?? "start";
				const answer = await chord(async (ctx) => {
					const tools = await ctx.get(JobsTools, { session });
					switch (action) {
						case "backends":
							return tools.backends({}, ctx);
						case "agents":
							return tools.agents({ session }, ctx);
						case "agent": {
							if (!params.agent) throw Error("agent requires the agent name in `agent`.");
							return tools.agent(
								{
									session,
									agent: params.agent,
									...(params.backend === undefined ? {} : { backend: params.backend }),
									...(params.cwd === undefined ? {} : { cwd }),
									...(params.role === undefined ? {} : { role: params.role }),
									...(params.model === undefined ? {} : { model: params.model }),
									...(params.reasoning === undefined ? {} : { reasoning: params.reasoning }),
									...(params.write === undefined ? {} : { write: params.write }),
									...(params.writeRoots === undefined ? {} : { writeRoots: params.writeRoots }),
									...(params.reset === undefined ? {} : { reset: params.reset }),
									...(params.delete === undefined ? {} : { delete: params.delete }),
								},
								ctx,
							);
						}
						case "start": {
							const started = await tools.start(
								{
									session,
									cwd,
									task: params.task ?? "",
									...(params.name === undefined ? {} : { name: params.name }),
									...(params.context === undefined ? {} : { context: params.context }),
									...(params.model === undefined ? {} : { model: params.model }),
									...(params.reasoning === undefined ? {} : { reasoning: params.reasoning }),
									...(params.notify === undefined ? {} : { notify: params.notify }),
									...(params.mode === undefined ? {} : { mode: params.mode }),
									...(params.refs === undefined ? {} : { refs: params.refs }),
									...(params.write === undefined ? {} : { write: params.write }),
									...(params.writeRoots === undefined ? {} : { writeRoots: params.writeRoots }),
									...(params.detach === undefined ? {} : { detach: params.detach }),
									...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
									...(params.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: params.idleTimeoutMs }),
									...(params.budgetUsd === undefined ? {} : { budgetUsd: params.budgetUsd }),
									...(params.maxSteps === undefined ? {} : { maxSteps: params.maxSteps }),
									...(params.backends === undefined ? {} : { backends: params.backends }),
									...(params.fallbacks === undefined ? {} : { fallbacks: params.fallbacks }),
									...(params.tags === undefined ? {} : { tags: params.tags }),
									...(params.dependsOn === undefined ? {} : { dependsOn: params.dependsOn }),
									...(params.env === undefined ? {} : { env: params.env }),
									...(params.worktree === undefined ? {} : { worktree: params.worktree }),
									...(params.branch === undefined ? {} : { branch: params.branch }),
									...(params.format === undefined ? {} : { format: params.format }),
									...(params.resultSchema === undefined ? {} : { resultSchema: params.resultSchema }),
									...(params.agent === undefined ? {} : { agent: params.agent }),
								},
								ctx,
							);
							if (params.waitTimeoutMs === undefined || started.jobId === undefined) return started;
							return tools.wait(
								{
									session,
									jobId: started.jobId,
									timeoutMs: params.waitTimeoutMs,
									...(params.maxChars === undefined ? {} : { maxChars: params.maxChars }),
								},
								ctx,
							);
						}
						case "status":
							return tools.status(
								{
									session,
									...(params.jobId === undefined ? {} : { jobId: params.jobId }),
									...(params.backends === undefined ? {} : { backends: params.backends }),
									...(params.maxChars === undefined ? {} : { maxChars: params.maxChars }),
								},
								ctx,
							);
						case "log":
							if (!params.jobId) throw Error("log requires jobId.");
							return tools.log(
								{
									session,
									jobId: params.jobId,
									...(params.since === undefined ? {} : { since: params.since }),
									...(params.maxBytes === undefined ? {} : { maxBytes: params.maxBytes }),
									...(params.maxChars === undefined ? {} : { maxChars: params.maxChars }),
									...(params.query === undefined ? {} : { query: params.query }),
								},
								ctx,
							);
						case "wait":
							if (!params.jobId) throw Error("wait requires jobId.");
							return tools.wait(
								{
									session,
									jobId: params.jobId,
									...(params.waitTimeoutMs === undefined ? {} : { timeoutMs: params.waitTimeoutMs }),
									...(params.maxChars === undefined ? {} : { maxChars: params.maxChars }),
								},
								ctx,
							);
						case "diff":
							if (!params.jobId) throw Error("diff requires jobId.");
							return tools.diff({ session, jobId: params.jobId }, ctx);
						case "prune":
							return tools.prune(
								{
									session,
									...(params.jobId === undefined ? {} : { jobId: params.jobId }),
								},
								ctx,
							);
						case "stop":
							if (!params.jobId) throw Error("stop requires jobId.");
							return tools.stop({ session, jobId: params.jobId }, ctx);
					}
				}, context);
				const details = {
					action,
					...(answer.jobId === undefined ? {} : { jobId: answer.jobId }),
					...(answer.status === undefined ? {} : { status: answer.status }),
					...(answer.reportPath === undefined ? {} : { reportPath: answer.reportPath }),
				};
				await api.details(details, context);
				return {
					output: [{ type: "text" as const, text: answer.text }],
					structuredOutput: {
						text: answer.text,
						...(answer.jobId === undefined ? {} : { jobId: answer.jobId }),
						...(answer.status === undefined ? {} : { status: answer.status }),
						...(answer.reportPath === undefined ? {} : { reportPath: answer.reportPath }),
						...(answer.backends === undefined ? {} : { backends: answer.backends }),
					},
					details,
				};
			},
		}),
	];
}
