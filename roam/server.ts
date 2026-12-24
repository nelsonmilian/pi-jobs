// The jobs plugin on the server: the jobs tool's switches (`serveToolSwitches`), the host object that keeps one
// runtime per session and publishes its rows, the page's `JobsBoard` (rows, stop, log) and the worker's `JobsTools`.

import {
	type Admission,
	type Admit,
	allow,
	BACKGROUND_CONTEXT,
	constant,
	contribute,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	type SessionId,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { JOBS_SWITCHES, JobsToolsKind } from "./contract.ts";
import { JobsManager } from "./manager.ts";
import { JobsAgents, JobsBoard, JobsHostObject, JobsTools, type AgentRow, type JobRow } from "./own.ts";
import { jobsPlugin } from "./plugin.ts";

/** The jobs tool's switches, a value per thing (`switchesValue`). */
const JobsSwitches = jobsPlugin.thingValue(JobsToolsKind, "switches", switchesValue(JOBS_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, JobsToolsKind, JOBS_SWITCHES, JobsSwitches);
	host.serve(JobsHostObject, (_params, self) => {
		const published = self.writable<Record<string, JobRow[]>>({});
		const publishedAgents = self.writable<AgentRow[]>([]);
		const runtime = self.registry(ServerRuntime);
		const manager = new JobsManager(
			published,
			publishedAgents,
			(fn) => runtime.value.host.root(fn, BACKGROUND_CONTEXT),
		);
		const rows = self.derive([published], ([all]) => all);
		const agentRows = self.derive([publishedAgents], ([all]) => all);
		self.onLive(async (ctx) => {
			ctx.abortSignal?.addEventListener("abort", () => void manager.shutdown(), { once: true });
			await untilAborted(ctx);
		});
		return {
			rows,
			agentRows,
			backends: ({ session }) => manager.backends(session),
			agents: (args) => manager.agents(args),
			agent: (args) => manager.agent(args),
			start: (args) => manager.start(args),
			status: (args) => manager.status(args),
			log: (args) => manager.log(args),
			wait: (args, ctx) => manager.wait(args, ctx),
			stop: (args) => manager.stop(args),
			diff: (args) => manager.diff(args),
			prune: (args) => manager.prune(args),
			clear: (args) => manager.clear(args),
			logForPage: (args) => manager.logForPage(args),
		};
	});
	// The host lives for the plugin's life: its runtimes keep running jobs alive with no page or worker holding them.
	contribute(host, jobsPlugin.id("host-held"), (self) => void self.get(JobsHostObject, {}));
	host.serve(
		JobsBoard,
		({ session }, _principal, _admitted, self) => {
			const hostRef = self.get(JobsHostObject, {});
			return {
				jobs: self.derive([hostRef.rows], ([all]) => all[session] ?? []),
				stop: ({ jobId }, ctx) => hostRef.stop({ session, jobId }, ctx),
				clear: (args, ctx) => hostRef.clear({ session, ...args }, ctx),
				log: (args, ctx) => hostRef.logForPage({ session, ...args }, ctx),
			};
		},
		{ admit: boardAdmit },
	);
	host.serve(
		JobsAgents,
		(_params, _principal, _admitted, self) => {
			const hostRef = self.get(JobsHostObject, {});
			return { agents: self.derive([hostRef.agentRows], ([all]) => all) };
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person" || principal.kind === "server"
						? allow({})
						: deny("jobs: agents are for people"),
				),
		},
	);
	host.serve(
		JobsTools,
		({ session }, _principal, _admitted, self) => {
			const hostRef = self.get(JobsHostObject, {});
			return {
				backends: (_args, ctx) => hostRef.backends({ session }, ctx),
				agents: (args, ctx) => hostRef.agents({ ...args, session }, ctx),
				agent: (args, ctx) => hostRef.agent({ ...args, session }, ctx),
				start: (args, ctx) => hostRef.start({ ...args, session }, ctx),
				status: (args, ctx) => hostRef.status({ ...args, session }, ctx),
				log: (args, ctx) => hostRef.log({ ...args, session }, ctx),
				wait: (args, ctx) => hostRef.wait({ ...args, session }, ctx),
				stop: (args, ctx) => hostRef.stop({ ...args, session }, ctx),
				diff: (args, ctx) => hostRef.diff({ ...args, session }, ctx),
				prune: (args, ctx) => hostRef.prune({ ...args, session }, ctx),
			};
		},
		{ admit: toolsAdmit },
	);
});

const ADMITTED: Admission<Record<string, never>> = allow({});
const NO_ACCESS: Admission<never> = deny("jobs: no access to this session");
const NOT_OWN: Admission<never> = deny("jobs: a session's own worker only");

/** `JobsBoard`'s admission: a person let in on the session's agent thing (live), the server, the session's worker. */
const boardAdmit: Admit<typeof JobsBoard, PiRoamPrincipal> = ({ session }, principal, self) => {
	switch (principal.kind) {
		case "server":
			return constant(ADMITTED);
		case "worker":
			return constant(principal.session === session ? ADMITTED : NO_ACCESS);
		case "person": {
			const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
			return self.derive([answer], ([given]) => (given === null ? NO_ACCESS : ADMITTED));
		}
	}
};

/** `JobsTools`'s admission: session `session`'s own worker only. */
const toolsAdmit = (
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
): Admission<Record<string, never>> =>
	constant(principal.kind === "worker" && principal.session === session ? ADMITTED : NOT_OWN);
