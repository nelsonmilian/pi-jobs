// The jobs runtime host on the server: one `JobRuntime` per session, kept for the plugin's life, publishing each
// session's job rows to the host object's watchable map. Jobs live on the server's machine (This device) in the
// working folder the worker's tool passes, so they survive a worker's idle stop or reload and are visible to every
// page viewing the session.

import { homedir } from "node:os";
import { join } from "node:path";
import type { Ctx, Writable } from "@earendil-works/pi-roam/v1";
import { resolveBackends } from "../src/backends.ts";
import { plain, report, summary } from "../src/presentation.ts";
import { loadBackendRegistry, type BackendRegistry } from "../src/registry.ts";
import { JobRuntime } from "../src/runtime.ts";
import type { BackendPolicy, JobSnapshot } from "../src/types.ts";
import type { JobRow, JobsAnswer, JobsLogAnswer, JobsStartArgs } from "./own.ts";
import { rowOf } from "./rows.ts";

/** The Pi agent directory: where jobs-backends.json and jobs/ live (shared with the Pi CLI extension). */
const AGENT_DIR = join(homedir(), ".pi", "agent");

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

/** The jobs runtimes, one per session, and the rows they publish. */
export class JobsManager {
	private readonly sessions = new Map<string, { runtime: JobRuntime; registry: BackendRegistry }>();
	private registryPromise: Promise<BackendRegistry> | undefined;

	constructor(private readonly rows: Writable<Record<string, JobRow[]>>) {}

	private registry(): Promise<BackendRegistry> {
		this.registryPromise ??= loadBackendRegistry(AGENT_DIR, process.env);
		return this.registryPromise;
	}

	private async session(sessionId: string): Promise<{ runtime: JobRuntime; registry: BackendRegistry }> {
		const existing = this.sessions.get(sessionId);
		if (existing) return existing;
		const registry = await this.registry();
		const runtime = new JobRuntime({
			root: AGENT_DIR,
			sessionId,
			adapters: registry.createAdapters(process.env),
			registry,
			onChange: () => this.publish(sessionId),
		});
		const made = { runtime, registry };
		this.sessions.set(sessionId, made);
		this.publish(sessionId);
		return made;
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
			...(args.notify === undefined ? {} : { notify: args.notify }),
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
