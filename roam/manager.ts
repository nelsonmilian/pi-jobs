// The jobs runtime host on the server: one `JobRuntime` per session, kept for the plugin's life, publishing each
// session's job rows to the host object's watchable map. Jobs live on the server's machine (This device) in the
// working folder the worker's tool passes, so they survive a worker's idle stop or reload and are visible to every
// page viewing the session.

import type { Ctx, PiRoamPrincipal, SessionId, Writable } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { resolveBackends } from "../src/backends.ts";
import { AgentStore, isValidAgentName, isValidSessionId } from "../src/agents.ts";
import { birthIdentity } from "../src/process.ts";
import { changesText, completionPointer, plain, report, summary } from "../src/presentation.ts";
import { loadBackendRegistry, type BackendRegistry } from "../src/registry.ts";
import { JobRuntime } from "../src/runtime.ts";
import type { Backend, BackendPolicy, JobSnapshot } from "../src/types.ts";
import { JobFinished, type JobFinishedData } from "./contract.ts";
import type { AgentRow, JobRow, JobsAgentArgs, JobsAnswer, JobsLogAnswer, JobsStartArgs } from "./own.ts";
import { agentDir } from "./paths.ts";
import { jobsPlugin } from "./plugin.ts";
import { rowOf } from "./rows.ts";

/** A backend's policy without its functions. */
export type BackendDetail = Omit<BackendPolicy, "validateModel" | "writeGate">;
export const backendDetail = (policy: BackendPolicy): BackendDetail => {
	const { validateModel: _validateModel, writeGate: _writeGate, ...detail } = policy;
	return detail;
};

/** A job's answer fields from its snapshot. */
const jobFields = (job: JobSnapshot) => ({
	jobId: job.id,
	status: job.status,
	reportPath: job.reportPath,
});

/** The server's root host: opens a context as the server (where `SessionControl` is admitted). */
export type JobsRoot = <T>(fn: (root: Ctx<PiRoamPrincipal>) => Promise<T>) => Promise<T>;

/** A result's first words for the completion card: Markdown links and marks flattened to plain prose. */
const previewText = (text: string): string =>
	plain(text)
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/[`*_~]+/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 320);

/** What the transcript draws of a finished job: its status, task, facts, a short preview and its changes. */
const finishedData = (job: JobSnapshot, line: string): JobFinishedData => {
	const result = job.results[0];
	const costs = job.results
		.map((each) => each.usage.costUsd)
		.filter((cost): cost is number => cost !== undefined);
	const preview = result ? previewText(result.text) : "";
	const error = result?.error ? plain(result.error.message).trim().slice(0, 200) : "";
	const changed = job.roots.reduce((sum, root) => sum + root.changed.length, 0);
	const removed = job.roots.reduce((sum, root) => sum + root.removed.length, 0);
	return {
		jobId: job.id,
		task: line,
		status: job.status,
		...(job.outcome === undefined ? {} : { outcome: job.outcome }),
		backends: [...job.backends],
		...(job.model !== "default" ? { model: job.model } : {}),
		...(job.finishedAt === undefined ? {} : { elapsedMs: Math.max(0, job.finishedAt - job.startedAt) }),
		...(costs.length ? { costUsd: costs.reduce((sum, cost) => sum + cost, 0) } : {}),
		...(preview ? { preview } : {}),
		...(error ? { error } : {}),
		...(changed ? { changed } : {}),
		...(removed ? { removed } : {}),
	};
};

/** The jobs runtimes, one per session, and the rows they publish. */
export class JobsManager {
	private readonly sessions = new Map<string, { runtime: JobRuntime; registry: BackendRegistry }>();
	private readonly agentStore: AgentStore;
	/** The Pi agent directory: where jobs-backends.json and jobs/ live (shared with the Pi CLI extension). */
	private readonly agentDir: string;
	private registryPromise: Promise<BackendRegistry> | undefined;

	private readonly rows: Writable<Record<string, JobRow[]>>;
	private readonly agentRows: Writable<AgentRow[]>;
	private readonly root: JobsRoot;

	constructor(
		rows: Writable<Record<string, JobRow[]>>,
		agentRows: Writable<AgentRow[]>,
		root: JobsRoot,
	) {
		this.rows = rows;
		this.agentRows = agentRows;
		this.root = root;
		this.agentDir = agentDir();
		this.agentStore = new AgentStore(this.agentDir);
		this.publishAgents();
	}

	private registry(): Promise<BackendRegistry> {
		this.registryPromise ??= loadBackendRegistry(this.agentDir, process.env);
		return this.registryPromise;
	}

	private async session(sessionId: string): Promise<{ runtime: JobRuntime; registry: BackendRegistry }> {
		const existing = this.sessions.get(sessionId);
		if (existing) return existing;
		const registry = await this.registry();
		const runtime = new JobRuntime({
			root: this.agentDir,
			sessionId,
			adapters: registry.createAdapters(process.env),
			registry,
			onChange: () => {
				this.publish(sessionId);
				this.settleTurns(sessionId);
			},
			notify: (job) => this.notify(sessionId, job),
		});
		const made = { runtime, registry };
		this.sessions.set(sessionId, made);
		this.publish(sessionId);
		return made;
	}

	/** Puts a settled job's completion pointer in front of the session's main agent, as the Jobs plugin. */
	private async notify(sessionId: string, job: JobSnapshot): Promise<void> {
		await this.root(async (root) => {
			const control = await root.get(SessionControl, { session: sessionId as SessionId });
			const line = job.task.split("\n")[0]?.trim().slice(0, 120) || job.id;
			await control.send(
				{
					text: `Background job finished (${job.status}): ${line}\n${completionPointer(job)}`,
					author: { kind: "plugin", plugin: jobsPlugin.name, name: "Jobs" },
					entry: { kind: JobFinished.kind, data: finishedData(job, line) },
					requestId: `jobs:${job.id}:completion`,
					whenBusy: "followUp",
				},
				root,
			);
		});
	}

	/** Publishes session `sessionId`'s owned jobs, newest first. */
	private publish(sessionId: string): void {
		const session = this.sessions.get(sessionId);
		if (!session) return;
		const jobs = session.runtime
			.ownedSnapshots()
			.sort((a, b) => b.startedAt - a.startedAt)
			.slice(0, 50)
			.map(rowOf);
		this.rows.set({ ...this.rows.value, [sessionId]: jobs });
		this.publishAgents();
	}

	/** Publishes the agents (registry record + live turn state from every session's rows) for the page. */
	private publishAgents(): void {
		const jobs = Object.values(this.rows.value).flat();
		const rows: AgentRow[] = this.agentStore.list().map((record) => {
			const mine = jobs.filter((job) => job.agent === record.name);
			const active = mine.find((job) => job.phase !== "settled");
			const unread = mine.reduce((sum, job) => sum + job.unread, 0);
			return {
				name: record.name,
				backend: record.backend,
				workspace: record.workspace,
				...(record.role === undefined ? {} : { role: record.role }),
				...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
				...(record.model === undefined ? {} : { model: record.model }),
				...(record.reasoning === undefined ? {} : { reasoning: record.reasoning }),
				write: record.write === true,
				status: active === undefined ? "idle" : "running",
				...(active === undefined ? {} : { activeJobId: active.id }),
				turns: record.turns,
				...(record.lastUsed === undefined ? {} : { lastUsedAt: record.lastUsed }),
				...(record.lastTurn === undefined ? {} : { lastTurnStatus: record.lastTurn.status, lastTurnAt: record.lastTurn.at }),
				unread,
			};
		});
		this.agentRows.set(rows);
	}

	/** Settles the agent record of any of `sessionId`'s jobs that was a turn and has now settled. */
	private settleTurns(sessionId: string): void {
		const runtime = this.sessions.get(sessionId)?.runtime;
		if (!runtime) return;
		let changed = false;
		for (const row of this.rows.value[sessionId] ?? []) {
			if (row.phase !== "settled" || row.agent === undefined) continue;
			const record = this.agentStore.get(row.agent);
			if (!record || record.activeTurn?.jobId !== row.id) continue;
			let snapshot: JobSnapshot;
			try {
				snapshot = runtime.snapshot(row.id);
			} catch {
				continue;
			}
			const nativeId = [...snapshot.results]
				.reverse()
				.map((result) => result.nativeId)
				.find((value): value is string => isValidSessionId(value));
			this.agentStore.endTurn(row.agent, {
				jobId: row.id,
				status: snapshot.status,
				...(nativeId === undefined ? {} : { sessionId: nativeId }),
				at: snapshot.finishedAt ?? Date.now(),
			});
			changed = true;
		}
		if (changed) this.publishAgents();
	}

	/** The agents as the tool lists them: name, backend, workspace, state, turns and session. */
	async agents(_args: { session: string }): Promise<JobsAnswer> {
		this.publishAgents();
		const rows = this.agentRows.value;
		if (!rows.length)
			return {
				text: 'No agents. Define one with jobs {"action":"agent","agent":"<name>","backend":"claude","cwd":"<folder>","role":"…"}.',
			};
		return {
			text: rows
				.map((row) => {
					const facts = [
						row.backend,
						row.workspace,
						row.status === "running" ? `running ${row.activeJobId ?? ""}`.trim() : "idle",
						`turns ${row.turns}`,
						...(row.sessionId === undefined ? [] : [`session ${row.sessionId}`]),
						...(row.write ? ["can edit"] : ["read-only"]),
						...(row.unread > 0 ? [`${row.unread} unread`] : []),
					];
					return `${row.name}: ${facts.join(" · ")}${row.role ? ` — ${plain(row.role).slice(0, 160)}` : ""}`;
				})
				.join("\n"),
		};
	}

	/** Defines, updates, resets or removes a persistent agent. */
	async agent(args: JobsAgentArgs): Promise<JobsAnswer> {
		const name = args.agent;
		if (!isValidAgentName(name)) throw Error("Invalid agent name: use lowercase letters, digits and dashes, up to 32.");
		const existing = this.agentStore.get(name);
		if (args.delete) {
			const removed = this.agentStore.remove(name);
			this.publishAgents();
			return { text: removed ? `Removed agent ${name}.` : `No agent ${name}.` };
		}
		if (existing === undefined && args.reset)
			throw Error(`Unknown agent ${name}.`);
		if (existing !== undefined && this.agentStore.busy(existing))
			throw Error(`agent_busy: agent ${name} is running job ${existing.activeTurn?.jobId}. Wait for it or stop it first.`);
		const { registry } = await this.session(args.session);
		const backend = args.backend ?? existing?.backend;
		if (backend === undefined) throw Error(`Agent ${name} needs a backend (for example "claude").`);
		if (!registry.get(backend)) throw Error(`Unknown backend ${backend}.`);
		const workspace = args.cwd ?? existing?.workspace;
		if (workspace === undefined) throw Error(`Agent ${name} needs a workspace folder.`);
		const write = args.write ?? existing?.write ?? false;
		const writeRoots = args.writeRoots ?? existing?.writeRoots;
		if (writeRoots?.length && !write) throw Error("writeRoots requires write:true.");
		const model = typeof args.model === "string" ? args.model : existing?.model;
		const reasoning = typeof args.reasoning === "string" ? args.reasoning : existing?.reasoning;
		const now = Date.now();
		const record = {
			schemaVersion: 1 as const,
			name,
			backend,
			workspace,
			...(args.reset ? {} : existing?.sessionId === undefined ? {} : { sessionId: existing.sessionId }),
			...(args.role === undefined ? existing?.role === undefined ? {} : { role: existing.role } : { role: args.role }),
			...(model === undefined ? {} : { model }),
			...(reasoning === undefined ? {} : { reasoning }),
			...(existing?.mode === undefined ? {} : { mode: existing.mode }),
			...(write ? { write: true } : {}),
			...(write && writeRoots?.length ? { writeRoots: [...writeRoots] } : {}),
			created: existing?.created ?? now,
			updated: now,
			...(existing?.lastUsed === undefined ? {} : { lastUsed: existing.lastUsed }),
			turns: existing?.turns ?? 0,
			...(existing?.lastTurn === undefined ? {} : { lastTurn: existing.lastTurn }),
		};
		this.agentStore.save(record);
		this.publishAgents();
		return {
			text: `Agent ${name}: ${record.backend} in ${record.workspace}${write ? " (can edit)" : " (read-only)"}${record.sessionId ? ` · session ${record.sessionId}` : " · new session on first turn"}${args.reset ? " · session reset" : ""}`,
		};
	}

	/** A turn on a persistent agent: resumes its session (or starts its first) as an ordinary job of this session. */
	private async startTurn(args: JobsStartArgs): Promise<JobsAnswer> {
		const name = args.agent!;
		const record = this.agentStore.get(name);
		if (!record)
			throw Error(`Unknown agent ${name}. Define it with jobs {"action":"agent","agent":"${name}","backend":"claude","cwd":"<folder>","role":"…"}.`);
		if (this.agentStore.busy(record))
			throw Error(`agent_busy: agent ${name} is running job ${record.activeTurn?.jobId}. Wait for it or stop it first.`);
		const { runtime } = await this.session(args.session);
		const context =
			record.role === undefined
				? args.context
				: args.context === undefined
					? record.role
					: `${record.role}\n\n${args.context}`;
		const job = runtime.submit({
			cwd: record.workspace,
			task: args.task,
			backends: [record.backend],
			mode: record.mode ?? "workspace",
			...(args.name === undefined ? {} : { name: args.name }),
			...(context === undefined ? {} : { context }),
			...(record.write ? { write: true } : {}),
			...(record.write && record.writeRoots?.length ? { writeRoots: record.writeRoots } : {}),
			...(record.model === undefined ? {} : { model: record.model }),
			...(record.reasoning === undefined ? {} : { reasoning: record.reasoning }),
			...(record.sessionId === undefined ? {} : { resume: record.sessionId }),
			persistSession: true,
			agent: record.name,
			...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
			...(args.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: args.idleTimeoutMs }),
			...(args.budgetUsd === undefined ? {} : { budgetUsd: args.budgetUsd }),
			...(args.maxSteps === undefined ? {} : { maxSteps: args.maxSteps }),
			...(args.notify === undefined ? {} : { notify: args.notify }),
			...(args.tags === undefined ? {} : { tags: args.tags }),
			...(args.dependsOn === undefined ? {} : { dependsOn: args.dependsOn }),
			...(args.env === undefined ? {} : { env: args.env }),
			...(args.format === undefined ? {} : { format: args.format }),
			...(args.resultSchema === undefined ? {} : { resultSchema: args.resultSchema }),
		});
		this.agentStore.beginTurn(record.name, {
			jobId: job.id,
			pid: process.pid,
			ownerBirth: birthIdentity(process.pid),
			startedAt: job.startedAt,
		});
		this.publish(args.session);
		return {
			text: `${summary(job)}\nTurn sent to agent ${record.name}${record.sessionId ? " (resumed)" : " (new session)"}. Collect with nmilian__jobs__tools__jobs({"action":"wait","jobId":"${job.id}"}).\n${job.notes.join("\n")}`,
			...jobFields(job),
		};
	}

	async backends(sessionId: string): Promise<JobsAnswer> {
		const { registry } = await this.session(sessionId);
		const entries = registry.catalog();
		const warnings = registry.errors.length
			? `\nConfig warnings:\n${registry.errors.map((error) => `- ${error}`).join("\n")}`
			: "";
		return {
			text:
				entries
					.map(
						(backend) =>
							`${backend.id}: ${backend.auth}. ${backend.tools}. Interface: ${backend.interface}. Model: ${backend.model}.`,
					)
					.join("\n") +
				"\nCapabilities describe configured policy; login availability is checked by each backend when it runs." +
				warnings,
			backends: entries.map((backend) => backend.id),
		};
	}

	async start(args: JobsStartArgs): Promise<JobsAnswer> {
		if (args.agent !== undefined) return this.startTurn(args);
		const { runtime, registry } = await this.session(args.session);
		const selected = args.backends ? resolveBackends(args.backends, registry) : undefined;
		const job = runtime.submit({
			cwd: args.cwd,
			task: args.task,
			backends: selected,
			...(args.mode === undefined ? {} : { mode: args.mode }),
			...(args.name === undefined ? {} : { name: args.name }),
			...(args.context === undefined ? {} : { context: args.context }),
			...(args.refs === undefined ? {} : { refs: args.refs }),
			...(args.model === undefined ? {} : { model: args.model }),
			...(args.reasoning === undefined ? {} : { reasoning: args.reasoning }),
			...(args.write === undefined ? {} : { write: args.write }),
			...(args.writeRoots === undefined ? {} : { writeRoots: args.writeRoots }),
			...(args.detach === undefined ? {} : { detach: args.detach }),
			...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
			...(args.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: args.idleTimeoutMs }),
			...(args.budgetUsd === undefined ? {} : { budgetUsd: args.budgetUsd }),
			...(args.maxSteps === undefined ? {} : { maxSteps: args.maxSteps }),
			...(args.notify === undefined ? {} : { notify: args.notify }),
			...(args.fallbacks === undefined ? {} : { fallbacks: args.fallbacks as Backend[] }),
			...(args.tags === undefined ? {} : { tags: args.tags }),
			...(args.dependsOn === undefined ? {} : { dependsOn: args.dependsOn }),
			...(args.env === undefined ? {} : { env: args.env }),
			...(args.worktree === undefined ? {} : { worktree: args.worktree }),
			...(args.branch === undefined ? {} : { branch: args.branch }),
			...(args.format === undefined ? {} : { format: args.format }),
			...(args.resultSchema === undefined ? {} : { resultSchema: args.resultSchema }),
		});
		return {
			text: `${summary(job)}\nPreparation runs in the background. Collect with nmilian__jobs__tools__jobs({"action":"wait","jobId":"${job.id}"}).\n${job.notes.join("\n")}`,
			...jobFields(job),
		};
	}

	async status(args: { session: string; jobId?: string; backends?: string[]; maxChars?: number }): Promise<JobsAnswer> {
		const { runtime, registry } = await this.session(args.session);
		const selected = args.backends ? resolveBackends(args.backends, registry) : undefined;
		if (!args.jobId) {
			const jobs = runtime
				.list()
				.filter((job) => !selected || job.backends.some((backend) => selected.includes(backend)));
			return { text: jobs.map((job) => summary(job)).join("\n") || "No jobs." };
		}
		const job = runtime.snapshot(args.jobId);
		const seen = report(job, args.maxChars, { unreadFirst: true });
		runtime.acknowledge(job.id, seen.returnedIds);
		return { text: seen.text, ...jobFields(job) };
	}

	async log(args: {
		session: string;
		jobId: string;
		since?: number;
		maxBytes?: number;
		maxChars?: number;
		query?: string;
	}): Promise<JobsAnswer> {
		const { runtime } = await this.session(args.session);
		const current = runtime.snapshot(args.jobId);
		if (args.query !== undefined) {
			const result = runtime.store.searchLog(current, args.query, args.maxChars ?? 8000);
			return { text: `${summary(current)}\n${plain(result.text)}`, ...jobFields(current) };
		}
		const result = runtime.store.log(current, args.since, args.maxBytes ?? args.maxChars);
		return {
			text: `${summary(current)}\n${plain(result.text)}\nnext: ${result.next} (byte offset); size: ${result.size}`,
			...jobFields(current),
		};
	}

	async wait(
		args: { session: string; jobId: string; timeoutMs?: number; maxChars?: number },
		ctx: Ctx,
	): Promise<JobsAnswer> {
		const { runtime } = await this.session(args.session);
		const current = runtime.snapshot(args.jobId);
		const job = await runtime.wait(current.id, args.timeoutMs ?? 20000, ctx.abortSignal);
		const rendered = report(job, args.maxChars, { unreadFirst: true });
		runtime.acknowledge(job.id, rendered.returnedIds);
		return { text: rendered.text, ...jobFields(job) };
	}

	async stop(args: { session: string; jobId: string }): Promise<JobsAnswer> {
		const { runtime } = await this.session(args.session);
		const current = runtime.snapshot(args.jobId);
		const job = runtime.stop(current.id);
		return { text: summary(job), ...jobFields(job) };
	}

	async diff(args: { session: string; jobId: string }): Promise<JobsAnswer> {
		const { runtime } = await this.session(args.session);
		const job = runtime.snapshot(args.jobId);
		return { text: `${summary(job)}\n${changesText(job)}`, ...jobFields(job) };
	}

	async prune(args: { session: string; jobId?: string }): Promise<JobsAnswer> {
		const { runtime } = await this.session(args.session);
		const removed = runtime.prune(args.jobId);
		return {
			text: removed.length ? `Pruned ${removed.length} job${removed.length === 1 ? "" : "s"}: ${removed.join(", ")}` : "No settled jobs to prune.",
		};
	}

	/** Clears one settled job, or every stopped one, from the session's board. */
	async clear(args: { session: string; jobId?: string }): Promise<JobsAnswer> {
		const { runtime } = await this.session(args.session);
		if (args.jobId !== undefined) {
			const id = runtime.dismiss(args.jobId);
			return { text: `Cleared ${id}.` };
		}
		const stopped = runtime
			.ownedSnapshots()
			.filter((job) => job.phase === "settled" && (job.status === "cancelled" || job.status === "interrupted"));
		for (const job of stopped) runtime.dismiss(job.id);
		return {
			text: stopped.length
				? `Cleared ${stopped.length} stopped job${stopped.length === 1 ? "" : "s"}: ${stopped.map((job) => job.id).join(", ")}`
				: "No stopped jobs to clear.",
		};
	}

	async logForPage(args: {
		session: string;
		jobId: string;
		since?: number;
		maxBytes?: number;
		query?: string;
	}): Promise<JobsLogAnswer> {
		const { runtime } = await this.session(args.session);
		const current = runtime.snapshot(args.jobId);
		if (args.query !== undefined) {
			const result = runtime.store.searchLog(current, args.query, 16000);
			return { text: plain(result.text), next: result.size, size: result.size };
		}
		const result = runtime.store.log(current, args.since, args.maxBytes ?? 16000);
		return { text: plain(result.text), next: result.next, size: result.size };
	}

	async shutdown(): Promise<void> {
		const all = [...this.sessions.values()];
		this.sessions.clear();
		await Promise.all(all.map((session) => session.runtime.shutdown()));
		this.rows.set({});
	}
}
