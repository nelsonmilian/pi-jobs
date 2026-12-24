// The transcript's card of the jobs tool: its line names the action and the job's id (or the task started), its
// output shows in the step, and a call with a job links to it in the Jobs pane.

import { Button, CodeSnippet, Text } from "@earendil-works/elanor-react";
import { checkValue, type FacetSelf, type JsonObject, type JsonValue } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type CardCall,
	type Label,
	type NestedCall,
	type ToolCall,
	toolCard,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { JOBS_TOOL, type JobId, JobId as JobIdSchema } from "./contract.ts";
import { JobSessionPane } from "./contract.web.ts";
import { messages } from "./messages.ts";

const record = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** The jobs tool's card in every transcript. */
export function jobsToolCards(self: FacetSelf): void {
	toolCard(self, JOBS_TOOL, {
		describe: labelOf,
		running: labelOf,
		summary: (count, place) => ({ message: messages.message("cardJobs", count, place), count }),
		hasResult: (call) => jobIdOf(call) !== undefined,
		result: ({ call }) => <OpenJob jobId={jobIdOf(call)} />,
		detail: Output,
		arrived: (call, { side }) => {
			const details = record(call.details);
			if (side === undefined || details?.action !== "start") return;
			const jobId = jobIdOf({ details: call.details });
			if (jobId !== undefined) side.open(JobSessionPane, jobId, { focus: false });
		},
		callDetail: ({ call }) => (
			<>
				<NestedOutput call={call} />
				<OpenJob jobId={jobIdOf(call)} />
			</>
		),
	});
}

/** The call's line: its action and the job's id (or the task started). */
function labelOf(call: CardCall): Label {
	const args = call.args.kind === "object" ? call.args.value : {};
	const action = typeof args.action === "string" ? args.action : "start";
	const jobId = typeof args.jobId === "string" ? args.jobId : undefined;
	const task = typeof args.task === "string" ? (args.task.split("\n")[0] ?? "").trim() : "";
	switch (action) {
		case "start":
			return task
				? { kind: "agent", verb: messages.message("cardStarted"), object: task.slice(0, 80) }
				: { kind: "agent", verb: messages.message("cardStartedNoTask") };
		case "wait":
			return { kind: "tool", verb: messages.message("cardWaited"), ...(jobId ? { object: jobId } : {}) };
		case "status":
			return jobId
				? { kind: "tool", verb: messages.message("cardChecked"), object: jobId }
				: { kind: "tool", verb: messages.message("cardListedJobs") };
		case "log":
			return { kind: "read", verb: messages.message("cardReadLog"), ...(jobId ? { object: jobId } : {}) };
		case "stop":
			return { kind: "tool", verb: messages.message("cardStopped"), ...(jobId ? { object: jobId } : {}) };
		case "diff":
			return { kind: "tool", verb: messages.message("cardDiffed"), ...(jobId ? { object: jobId } : {}) };
		case "prune":
			return { kind: "tool", verb: messages.message("cardPruned"), ...(jobId ? { object: jobId } : {}) };
		case "agent":
			return { kind: "tool", verb: messages.message("cardAgent"), ...(typeof args.agent === "string" ? { object: args.agent } : {}) };
		case "agents":
			return { kind: "tool", verb: messages.message("cardAgents") };
		case "backends":
			return { kind: "tool", verb: messages.message("cardListedBackends") };
		default:
			return { kind: "tool", verb: messages.message("cardChecked") };
	}
}

/** The job `call` acted on: its details' or, a settled script's call, its subject's. */
function jobIdOf(call: { readonly details?: JsonValue; readonly subject?: JsonObject | null }): JobId | undefined {
	const details = record(call.details);
	const subject = record(call.subject);
	const id =
		typeof details?.jobId === "string"
			? details.jobId
			: typeof subject?.jobId === "string"
				? subject.jobId
				: undefined;
	return id !== undefined && checkValue(JobIdSchema, id) === undefined ? (id as JobId) : undefined;
}

/** A button opening `jobId` in the session's Jobs pane; nothing without a session area or a job. */
function OpenJob({ jobId }: { readonly jobId: JobId | undefined }) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	if (side === undefined || jobId === undefined) return null;
	return (
		<Button density="compact" hierarchy="tertiary" onClick={() => side.open(JobSessionPane, jobId)} type="button">
			{t("cardOpen")}
		</Button>
	);
}

/** A call's output; for a failed call without any, why it failed. */
function Output({ call }: { readonly call: ToolCall }) {
	const failed = call.status === "error" || call.status === "interrupted";
	const shown =
		call.output !== "" || !failed
			? call.output
			: call.diagnostics
					.filter((each) => each.severity === "error")
					.map((each) => each.message)
					.join("\n");
	return shown === "" ? null : <CodeSnippet data-jobs-failed={failed ? "" : undefined}>{shown}</CodeSnippet>;
}

/** A script's call's output while its script runs, else its error. */
function NestedOutput({ call }: { readonly call: NestedCall }) {
	if (call.output !== undefined && call.output !== "") return <CodeSnippet>{call.output}</CodeSnippet>;
	return call.error === undefined ? null : <Text>{call.error}</Text>;
}
