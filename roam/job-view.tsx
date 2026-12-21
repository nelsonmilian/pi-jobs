// The visual pieces of a job, shared by the Jobs pane and a job's own session tab: its header (status, task, facts and
// a phase track), its body (each run's card with its usage, timeout, step timeline and live output; its results; its
// workspace changes, notes and files beside them where there's room) and its log.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Text } from "@earendil-works/elanor-react";
import {
	AutoAwesomeIcon,
	BoltIcon,
	BuildIcon,
	CheckIcon,
	CodeIcon,
	ComputerIcon,
	DescriptionIcon,
	EditIcon,
	EditSquareIcon,
	ErrorIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	FolderIcon,
	HistoryIcon,
	InfoIcon,
	LockIcon,
	MemoryIcon,
	MoreHorizIcon,
	NeurologyIcon,
	PublicIcon,
	SearchIcon,
	SmartToyIcon,
	StopCircleIcon,
	TaskAltIcon,
	TerminalIcon,
	useMessages,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./jobs-pane.module.css";
import { messages } from "./messages.ts";
import type { JobResultRow, JobRootRow, JobRow, JobRunRow, JobStepRow, JobUsageSampleRow } from "./own.ts";

/** A job's task first line, for lists and tabs. */
export const firstLine = (text: string): string => text.split("\n")[0]?.trim() || text.trim().slice(0, 80) || "(no task)";

/** A span of milliseconds as `12s`, `2m 10s` or `1h 5m`. */
export const formatSpan = (ms: number): string => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

/** A step's duration, finer than a span while it's short: `340ms`, `1.2s`. */
const formatDuration = (ms: number): string => {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	return ms < 9950 ? `${(ms / 1000).toFixed(1)}s` : formatSpan(ms);
};

export const elapsedOf = (job: JobRow, now: number): string => formatSpan(Math.max(0, (job.finishedAt ?? now) - job.startedAt));

const formatCost = (cost: number): string => (cost >= 0.01 ? `$${cost.toFixed(2)}` : `$${cost.toFixed(4)}`);

export const costOf = (job: JobRow): string => (job.costUsd === undefined ? "" : formatCost(job.costUsd));

/** A job's compact status mark (kept for text fallbacks and tests). */
export const markOf = (job: JobRow): string => {
	if (job.phase !== "settled") {
		return job.phase === "preparing" ? "P" : job.phase === "running" ? "R" : job.phase === "stopping" ? "S" : "F";
	}
	switch (job.status) {
		case "completed":
			return "✓";
		case "failed":
			return "✗";
		case "partial":
			return "~";
		case "cancelled":
			return "-";
		case "timeout":
			return "T";
		case "interrupted":
			return "I";
		default:
			return "·";
	}
};

const basenameOf = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** Whether a step's target reads as a path: absolute, or with a slash and no spaces. */
const isPath = (target: string): boolean => target.startsWith("/") || (!target.includes(" ") && target.includes("/"));

/** A count, short: `12.4K`. */
export const formatTokens = (value: number): string =>
	value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : `${Math.round(value)}`;

const PHASES = ["preparing", "running", "finalizing", "settled"] as const;
const PHASE_KEYS = {
	preparing: "phasePreparing",
	running: "phaseRunning",
	stopping: "phaseStopping",
	finalizing: "phaseFinalizing",
	settled: "phaseSettled",
} as const;
const STATUS_KEYS = {
	running: "phaseRunning",
	completed: "statusCompleted",
	failed: "statusFailed",
	partial: "statusPartial",
	cancelled: "statusCancelled",
	timeout: "statusTimeout",
	interrupted: "statusInterrupted",
} as const;
const OUTCOME_KEYS = {
	succeeded: "statusSucceeded",
	failed: "statusFailed",
	partial: "statusPartial",
	cancelled: "statusCancelled",
	timed_out: "statusTimeout",
	interrupted: "statusInterrupted",
} as const;

/** The text of a job's state: its phase while it's active, its outcome once settled. */
export const statusKeyOf = (job: JobRow) => (job.phase === "settled" ? STATUS_KEYS[job.status] : PHASE_KEYS[job.phase]);

/** The message `keys` has for `word`, which a row carries as plain text; none for a word it doesn't know. */
const keyIn = <Key extends string>(keys: Readonly<Record<string, Key>>, word: string): Key | undefined =>
	Object.hasOwn(keys, word) ? keys[word] : undefined;

const phaseIndex = (phase: JobRow["phase"]): number => {
	switch (phase) {
		case "preparing":
			return 0;
		case "running":
		case "stopping":
			return 1;
		case "finalizing":
			return 2;
		case "settled":
			return 3;
	}
};

/** The one colour family a job, run, step or result shows its state in (`.tone` in the styles). */
type Tone = "information" | "positive" | "warning" | "negative" | "neutral";

const toneOfOutcome = (outcome: string): Tone => {
	switch (outcome) {
		case "succeeded":
		case "completed":
			return "positive";
		case "failed":
			return "negative";
		case "cancelled":
			return "neutral";
		default:
			return "warning";
	}
};

export const toneOf = (job: JobRow): Tone => (job.phase === "settled" ? toneOfOutcome(job.status) : "information");

/** A CSS spinner, sized like an icon. */
function Spinner({ size = 14 }: { readonly size?: number }) {
	return <span className={styles.spinner} data-spinner="" style={{ inlineSize: size, blockSize: size }} />;
}

/** An outcome's glyph: a job's status or a result's outcome. */
function OutcomeIcon({ outcome, size = 14 }: { readonly outcome: string; readonly size?: number }) {
	switch (toneOfOutcome(outcome)) {
		case "positive":
			return <TaskAltIcon size={size} />;
		case "negative":
			return <ErrorIcon size={size} />;
		case "neutral":
			return <StopCircleIcon size={size} />;
		default:
			return <WarningIcon size={size} />;
	}
}

/** A job's status glyph: a spinner while active, an outcome icon once settled. */
export function StatusIcon({ job, size = 14 }: { readonly job: JobRow; readonly size?: number }) {
	return job.phase === "settled" ? <OutcomeIcon outcome={job.status} size={size} /> : <Spinner size={size} />;
}

/** A backend's glyph. */
export function BackendIcon({ backend, size = 14 }: { readonly backend: string; readonly size?: number }) {
	switch (backend) {
		case "antigravity":
			return <AutoAwesomeIcon size={size} />;
		case "claude":
			return <NeurologyIcon size={size} />;
		case "codex":
			return <CodeIcon size={size} />;
		case "grok":
			return <BoltIcon size={size} />;
		case "pi":
			return <SmartToyIcon size={size} />;
		default:
			return <ComputerIcon size={size} />;
	}
}

/** A tool's glyph, by its name. */
function ToolIcon({ tool, size = 12 }: { readonly tool: string; readonly size?: number }) {
	const name = tool.toLowerCase();
	if (/read|view|cat|open/.test(name)) return <DescriptionIcon size={size} />;
	if (/write|edit|replace|delete|create|move/.test(name)) return <EditIcon size={size} />;
	if (/command|terminal|bash|shell|exec|run/.test(name)) return <TerminalIcon size={size} />;
	if (/search|grep|find|glob|list/.test(name)) return <SearchIcon size={size} />;
	if (/url|fetch|web|browse|http/.test(name)) return <PublicIcon size={size} />;
	if (/folder|dir/.test(name)) return <FolderIcon size={size} />;
	return <BuildIcon size={size} />;
}

/** A button of text and a chevron that opens and closes what it belongs to. */
function Disclosure({
	open,
	onToggle,
	children,
}: {
	readonly open: boolean;
	readonly onToggle: () => void;
	readonly children: ReactNode;
}) {
	return (
		<button aria-expanded={open} className={styles.textButton} onClick={onToggle} type="button">
			{open ? <ExpandLessIcon size={14} /> : <ExpandMoreIcon size={14} />}
			<span>{children}</span>
		</button>
	);
}

/** A box its styles cut short while closed (`data-clamped`): whether it cuts anything, measured as `content` or its
 * own size changes, so only a box with more to show offers it. */
function useClamp<E extends HTMLElement>(content: string) {
	const ref = useRef<E>(null);
	const [open, setOpen] = useState(false);
	const [cut, setCut] = useState(false);
	useLayoutEffect(() => {
		const box = ref.current;
		if (!box || open) return;
		const measure = () => setCut(box.scrollHeight > box.clientHeight + 1);
		measure();
		const sizes = new ResizeObserver(measure);
		sizes.observe(box);
		// What's inside grows after it renders too (highlighted code, pictures) without changing the cut box.
		for (const child of box.children) sizes.observe(child);
		return () => sizes.disconnect();
	}, [content, open]);
	return { ref, open, cut, toggle: () => setOpen(!open) };
}

/** A scroller that stays at its end as `content` grows, until its reader scrolls up from it. */
function useFollowEnd<E extends HTMLElement>(content: string | undefined, follow: boolean) {
	const ref = useRef<E>(null);
	const atEnd = useRef(true);
	useLayoutEffect(() => {
		const box = ref.current;
		if (box && follow && atEnd.current) box.scrollTop = box.scrollHeight;
	}, [content, follow]);
	const onScroll = () => {
		const box = ref.current;
		if (box) atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
	};
	return { ref, onScroll };
}

/** A job's header: its status and the actions passed in, its task, its facts, and a track of its phases. */
export function JobHeader({ job, now, children }: { readonly job: JobRow; readonly now: number; readonly children?: ReactNode }) {
	const { t } = useMessages(messages);
	const active = job.phase !== "settled";
	const cost = costOf(job);
	return (
		<header className={styles.head}>
			<div className={styles.headTop}>
				<span
					className={`${styles.tone} ${styles.badge}`}
					data-job-active={active ? "" : undefined}
					data-job-phase={job.phase}
					data-job-status={job.status}
					data-tone={toneOf(job)}
				>
					<StatusIcon job={job} />
					<span>{t(statusKeyOf(job))}</span>
				</span>
				{job.unread > 0 ? <span className={styles.unread}>{t("unreadCount", job.unread)}</span> : null}
				<div className={styles.actions}>{children}</div>
			</div>
			<JobTask task={job.task} />
			<div className={styles.facts}>
				<span className={styles.fact} data-fact="backend">
					<BackendIcon backend={job.backends[0] ?? "pi"} size={14} />
					<span>{job.backends.join(" + ")}</span>
				</span>
				{job.model !== "default" ? (
					<span className={styles.fact} data-fact="model" title={job.model}>
						<MemoryIcon size={14} />
						<span>{job.model}</span>
					</span>
				) : null}
				<span className={styles.fact} data-fact="elapsed">
					<HistoryIcon size={14} />
					<span>{elapsedOf(job, now)}</span>
				</span>
				{cost ? (
					<span className={styles.fact} data-fact="cost">
						<span>{cost}</span>
					</span>
				) : null}
				<span className={styles.fact} data-fact="access">
					{job.writable ? <EditSquareIcon size={14} /> : <LockIcon size={14} />}
					<span>{job.writable ? t("writeJob") : t("readOnly")}</span>
				</span>
				{job.worktree ? (
					<span className={styles.fact} data-fact="worktree" title={`${job.worktree.path} (branch ${job.worktree.branch})`}>
						<CodeIcon size={14} />
						<span>{job.worktree.branch}</span>
					</span>
				) : null}
			</div>
			{job.tags?.length ? (
				<div className={styles.tags}>
					{job.tags.map((tag) => (
						<span className={styles.tag} data-job-tag={tag} key={tag}>
							{tag}
						</span>
					))}
				</div>
			) : null}
			<PhaseStepper job={job} />
		</header>
	);
}

/** The task: its first line as the title, the rest quieter under it, a long one cut to a few lines until opened. */
function JobTask({ task }: { readonly task: string }) {
	const { t } = useMessages(messages);
	const { ref, open, cut, toggle } = useClamp<HTMLDivElement>(task);
	const text = task.trim();
	const end = text.indexOf("\n");
	return (
		<div className={styles.taskBox}>
			<div className={styles.task} data-clamped={open ? undefined : ""} data-jobs-task="" ref={ref}>
				<span className={styles.taskTitle}>{end < 0 ? text : text.slice(0, end)}</span>
				{end < 0 ? null : text.slice(end)}
			</div>
			{cut ? (
				<Disclosure onToggle={toggle} open={open}>
					{open ? t("showLess") : t("showMore")}
				</Disclosure>
			) : null}
		</div>
	);
}

/** The phase track: preparing, running, finalizing, settled, named while the job is on its way. */
function PhaseStepper({ job }: { readonly job: JobRow }) {
	const { t } = useMessages(messages);
	const current = phaseIndex(job.phase);
	return (
		<div aria-hidden className={`${styles.tone} ${styles.stepper}`} data-phase-stepper={job.phase} data-tone={toneOf(job)}>
			{PHASES.map((phase, index) => {
				const name = t(PHASE_KEYS[index === current ? job.phase : phase]);
				return (
					<span
						className={styles.stepperStep}
						data-step-phase={phase}
						data-step-state={index < current ? "done" : index === current ? "current" : "todo"}
						key={phase}
						title={name}
					>
						<span className={styles.stepperBar} />
						{job.phase === "settled" ? null : <span className={styles.stepperName}>{name}</span>}
					</span>
				);
			})}
		</div>
	);
}

/** What a job did, under its header: its runs, its results and the log passed in; its workspace changes, notes and
 * files after them, or beside them in a wide view. */
export function JobBody({ job, now, children }: { readonly job: JobRow; readonly now: number; readonly children?: ReactNode }) {
	return (
		<div className={styles.columns}>
			<div className={styles.column}>
				<JobRuns job={job} now={now} />
				<JobResults job={job} />
				{children}
			</div>
			<aside className={styles.column}>
				<JobRoots job={job} />
				<JobNotes job={job} />
				<JobPaths job={job} />
			</aside>
		</div>
	);
}

/** Each run of a job as a card, under a heading where there are several. */
function JobRuns({ job, now }: { readonly job: JobRow; readonly now: number }) {
	const { t } = useMessages(messages);
	if (job.runs.length === 0) return null;
	return (
		<section aria-label={t("runsTitle")} className={styles.section} data-jobs-runs="">
			{job.runs.length > 1 ? <h3 className={styles.heading}>{t("runsTitle")}</h3> : null}
			{job.runs.map((run) => (
				<RunCard job={job} key={run.backend} now={now} run={run} />
			))}
		</section>
	);
}

/** The live rate from the streaming text's growth over the last couple of seconds (pi-ai's 3.5 chars per token). */
function useLiveTextRate(text: string | undefined, active: boolean): number | undefined {
	const [samples, setSamples] = useState<{ at: number; chars: number }[]>([]);
	const latest = useRef<{ at: number; chars: number } | undefined>(undefined);
	useEffect(() => {
		if (!active) {
			setSamples([]);
			latest.current = undefined;
			return;
		}
		if (text === undefined) return;
		const chars = text.length;
		const at = Date.now();
		const previous = latest.current;
		if (previous && previous.chars === chars) return;
		latest.current = { at, chars };
		setSamples((old) => {
			const next = [...old, { at, chars }];
			const kept = next.filter((sample) => sample.at >= at - 2500);
			return kept.length >= 2 ? kept : next.slice(-2);
		});
	}, [active, text]);
	if (!active || samples.length < 2) return undefined;
	const first = samples[0];
	const last = samples[samples.length - 1];
	if (!first || !last) return undefined;
	if (Date.now() - last.at > 2500) return undefined;
	const seconds = (last.at - first.at) / 1000;
	const chars = last.chars - first.chars;
	return seconds > 0 && chars > 0 ? chars / 3.5 / seconds : undefined;
}

/** The live rate from the newest usage readings: output tokens over the last few samples. */
function liveRate(samples: JobUsageSampleRow[] | undefined): number | undefined {
	if (!samples || samples.length < 2) return undefined;
	const last = samples[samples.length - 1];
	const first = samples[Math.max(0, samples.length - 4)];
	if (!last || !first) return undefined;
	const seconds = (last.at - first.at) / 1000;
	const delta = last.out - first.out;
	return seconds > 0 && delta > 0 ? delta / seconds : undefined;
}

/** A tiny graph of output tokens over time: a line over its own faint area. */
function Sparkline({ samples }: { readonly samples: JobUsageSampleRow[] }) {
	const first = samples[0];
	const last = samples[samples.length - 1];
	if (samples.length < 2 || !first || !last) return null;
	const values = samples.map((sample) => sample.out);
	const min = Math.min(...values);
	const span = Math.max(1, Math.max(...values) - min);
	const spanAt = Math.max(1, last.at - first.at);
	const points = samples
		.map((sample) => {
			const x = ((sample.at - first.at) / spanAt) * 60;
			const y = 22 - ((sample.out - min) / span) * 20;
			return `${x.toFixed(1)},${y.toFixed(1)}`;
		})
		.join(" ");
	return (
		<svg aria-hidden className={styles.spark} data-usage-spark="" preserveAspectRatio="none" viewBox="0 0 60 24">
			<polygon points={`0,24 ${points} 60,24`} />
			<polyline points={points} />
		</svg>
	);
}

/** A run's tokens: its rate over its output so far, beside their graph; the input, cached and cost figures on hover. */
function RunUsage({ run, rate }: { readonly run: JobRunRow; readonly rate: number | undefined }) {
	const { t } = useMessages(messages);
	const usage = run.usage;
	if (!usage) return null;
	const details = [
		...(usage.inputTokens === undefined ? [] : [t("tokensIn", formatTokens(usage.inputTokens))]),
		...(usage.cacheReadTokens === undefined ? [] : [t("tokensCached", formatTokens(usage.cacheReadTokens))]),
		...(usage.costUsd === undefined ? [] : [formatCost(usage.costUsd)]),
	].join(" · ");
	return (
		<span className={styles.usage} data-run-usage="" title={details || undefined}>
			<Sparkline samples={run.usageSamples ?? []} />
			<span className={styles.usageFigures}>
				{rate !== undefined ? <span className={styles.usageRate}>{t("rateLabel", `${Math.round(rate)}`)}</span> : null}
				{usage.outputTokens !== undefined ? <span>{t("tokensOut", formatTokens(usage.outputTokens))}</span> : null}
			</span>
		</span>
	);
}

/** One backend's run: who runs and for how long, its usage, how much of its time is left, its steps and its output. */
function RunCard({ job, run, now }: { readonly job: JobRow; readonly run: JobRunRow; readonly now: number }) {
	const { t } = useMessages(messages);
	const active = run.phase !== "settled";
	const elapsedMs = Math.max(0, (job.finishedAt ?? now) - (run.startedAt ?? job.startedAt));
	const textRate = useLiveTextRate(run.text, active);
	const live = active ? (textRate ?? liveRate(run.usageSamples)) : undefined;
	const output = run.usage?.outputTokens;
	const average = output !== undefined && elapsedMs >= 1000 ? output / (elapsedMs / 1000) : undefined;
	const outcome = active ? undefined : job.results.find((result) => result.provider === run.backend)?.outcome;
	const stateKey = outcome === undefined ? keyIn(PHASE_KEYS, run.phase) : keyIn(OUTCOME_KEYS, outcome);
	return (
		<article
			className={`${styles.tone} ${styles.card}`}
			data-run-active={active ? "" : undefined}
			data-run-backend={run.backend}
			data-run-phase={run.phase}
			data-tone={active ? "information" : outcome === undefined ? "neutral" : toneOfOutcome(outcome)}
		>
			<div className={styles.runHead}>
				<span className={styles.avatar}>
					<BackendIcon backend={run.backend} size={16} />
				</span>
				<span className={styles.runName}>
					<span className={styles.name}>{run.backend}</span>
					<span className={styles.runState}>
						<span className={styles.runPhase}>{stateKey === undefined ? (outcome ?? run.phase) : t(stateKey)}</span>
						<span>{formatSpan(elapsedMs)}</span>
					</span>
				</span>
				<RunUsage rate={live ?? average} run={run} />
			</div>
			<RunTimeout active={active} elapsedMs={elapsedMs} timeoutMs={run.timeoutMs} />
			<RunSteps active={active} run={run} />
			<LiveOutput active={active} run={run} />
		</article>
	);
}

/** How much of its time a run has used, and what's left of it. */
function RunTimeout({
	active,
	elapsedMs,
	timeoutMs,
}: {
	readonly active: boolean;
	readonly elapsedMs: number;
	readonly timeoutMs: number | undefined;
}) {
	const { t } = useMessages(messages);
	if (timeoutMs === undefined || timeoutMs <= 0) return null;
	const fraction = Math.min(1, elapsedMs / timeoutMs);
	return (
		<div className={styles.timeout}>
			<div
				className={styles.bar}
				data-bar-active={active ? "" : undefined}
				data-timeout-bar=""
				data-timeout-state={fraction >= 0.95 ? "negative" : fraction >= 0.8 ? "warning" : "neutral"}
			>
				<span style={{ inlineSize: `${(fraction * 100).toFixed(2)}%` }} />
			</div>
			<span className={styles.meta}>
				{active ? t("timeLeft", formatSpan(Math.max(0, timeoutMs - elapsedMs))) : t("timeoutLabel", formatSpan(timeoutMs))}
			</span>
		</div>
	);
}

/** How many of a long timeline's last steps show until its reader asks for the ones before. */
const SHOWN_STEPS = 8;

/** Each step with a key that stays its own as older ones are dropped: its time, numbered where several share one. */
function keyedSteps(steps: readonly JobStepRow[]): { readonly key: string; readonly step: JobStepRow }[] {
	const seen = new Map<number, number>();
	return steps.map((step) => {
		const count = seen.get(step.at) ?? 0;
		seen.set(step.at, count + 1);
		return { key: `${step.at}-${count}`, step };
	});
}

/** A run's steps as a timeline: a long one's earlier steps folded, and what it does now at its end. */
function RunSteps({ run, active }: { readonly run: JobRunRow; readonly active: boolean }) {
	const { t } = useMessages(messages);
	const [all, setAll] = useState(false);
	const steps = keyedSteps(run.steps ?? []);
	const writing = run.progress === "Generating response";
	const pending = active && (writing || !steps.some(({ step }) => step.state === "active"));
	if (steps.length === 0 && !pending && !run.progress) return null;
	// Folding a step or two would take the room it saves.
	const earlier = steps.length > SHOWN_STEPS + 2 ? steps.length - SHOWN_STEPS : 0;
	return (
		<div className={styles.steps}>
			{steps.length === 0 && run.progress && !writing ? (
				<div className={styles.progress} data-run-progress="">
					{run.progress}
				</div>
			) : null}
			{steps.length > 0 || pending ? (
				<ol className={styles.timeline} data-job-steps="">
					{earlier > 0 ? (
						<li className={`${styles.tone} ${styles.step}`} data-step-category="fold">
							<span className={styles.stepNode}>
								<MoreHorizIcon size={14} />
							</span>
							<button aria-expanded={all} className={styles.textButton} onClick={() => setAll(!all)} type="button">
								{all ? t("hideEarlierSteps") : t("showEarlierSteps", earlier)}
							</button>
						</li>
					) : null}
					{(all ? steps : steps.slice(earlier)).map(({ key, step }) => (
						<StepItem key={key} step={step} />
					))}
					{pending ? (
						<li
							className={`${styles.tone} ${styles.step}`}
							data-step-category="pending"
							data-step-state="active"
							data-tone="information"
						>
							<span className={styles.stepNode}>
								<Spinner />
							</span>
							<span className={styles.pending}>{writing ? t("writing") : t("working")}</span>
						</li>
					) : null}
				</ol>
			) : null}
		</div>
	);
}

/** One step: its tool's glyph on the rail (ringed while it runs), the tool, what it acted on, how long it took, and
 * a line or two of what came out. */
function StepItem({ step }: { readonly step: JobStepRow }) {
	const state = step.state ?? "done";
	const target = step.target;
	return (
		<li
			className={`${styles.tone} ${styles.step}`}
			data-step-category={step.category}
			data-step-state={state}
			data-step-tool={step.tool}
			data-tone={state === "error" ? "negative" : state === "active" ? "information" : "neutral"}
		>
			<span className={styles.stepNode}>
				{state === "error" ? (
					<ErrorIcon size={14} />
				) : step.category === "status" ? (
					<InfoIcon size={12} />
				) : (
					<ToolIcon tool={step.tool ?? ""} />
				)}
				{state === "active" ? <Spinner size={20} /> : null}
			</span>
			<div className={styles.stepBody}>
				<div className={styles.stepTop}>
					{step.tool ? <span className={styles.stepTool}>{step.tool}</span> : null}
					{target !== undefined ? (
						<span className={isPath(target) ? styles.fileChip : styles.command} title={target}>
							{isPath(target) ? basenameOf(target) : target}
						</span>
					) : step.tool ? null : (
						<span className={styles.stepText}>{step.text}</span>
					)}
					{step.durationMs !== undefined ? <span className={styles.duration}>{formatDuration(step.durationMs)}</span> : null}
				</div>
				{step.detail !== undefined && step.detail !== "done" ? (
					<div className={styles.stepDetail} title={step.detail}>
						{step.detail}
					</div>
				) : null}
			</div>
		</li>
	);
}

/** A run's answer as Markdown, following its end as it streams, collapsing to its line once the run settles. */
function LiveOutput({ run, active }: { readonly run: JobRunRow; readonly active: boolean }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(active);
	useEffect(() => setOpen(active), [active]);
	const scroller = useFollowEnd<HTMLDivElement>(open ? run.text : undefined, active);
	if (!run.text) return null;
	return (
		<div className={styles.output} data-job-output={active ? "live" : "settled"} data-writing={active ? "" : undefined}>
			<div className={styles.outputHead}>
				<Disclosure onToggle={() => setOpen(!open)} open={open}>
					{t("liveOutputTitle")}
				</Disclosure>
				{active ? (
					<span className={styles.writing}>{t("writing")}</span>
				) : (
					<span className={styles.meta}>{t("charCount", formatTokens(run.text.length))}</span>
				)}
			</div>
			{open ? (
				<div
					className={`${styles.outputBody} ${styles.prose}`}
					data-writing={active ? "" : undefined}
					onScroll={scroller.onScroll}
					ref={scroller.ref}
				>
					<Markdown text={run.text} writing={active} />
				</div>
			) : null}
		</div>
	);
}

/** The job's results. */
function JobResults({ job }: { readonly job: JobRow }) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.section} data-jobs-results="">
			<h3 className={styles.heading}>{t("resultsTitle")}</h3>
			{job.results.length === 0 ? (
				<Text className={styles.placeholder}>{job.phase === "settled" ? t("noResultsSettled") : t("noResults")}</Text>
			) : (
				job.results.map((result) => <ResultCard key={result.id} result={result} />)
			)}
		</section>
	);
}

/** A result as a card: its outcome, its provider, copy, why it failed, and its Markdown, a long one cut until opened. */
function ResultCard({ result }: { readonly result: JobResultRow }) {
	const { t } = useMessages(messages);
	const { ref, open, cut, toggle } = useClamp<HTMLDivElement>(result.preview);
	const [copied, copy] = useCopied();
	const key = keyIn(OUTCOME_KEYS, result.outcome);
	return (
		<article className={styles.card} data-job-result={result.outcome}>
			<div className={styles.resultHead}>
				<span
					className={`${styles.tone} ${styles.badge}`}
					data-job-result-outcome={result.outcome}
					data-outcome={result.outcome}
					data-tone={toneOfOutcome(result.outcome)}
				>
					<OutcomeIcon outcome={result.outcome} />
					<span>{key === undefined ? result.outcome : t(key)}</span>
				</span>
				<span className={styles.fact}>
					<BackendIcon backend={result.provider} size={14} />
					<span>{result.provider}</span>
				</span>
				{result.chars > result.preview.length ? (
					<span className={styles.meta}>{t("charCount", formatTokens(result.chars))}</span>
				) : null}
				{result.preview ? (
					<button className={styles.textButton} onClick={() => copy(result.preview)} type="button">
						{copied ? <CheckIcon size={14} /> : null}
						<span aria-live="polite">{copied ? t("copied") : t("copy")}</span>
					</button>
				) : null}
			</div>
			{result.error ? <div className={styles.resultError}>{result.error}</div> : null}
			{result.preview ? (
				<div
					className={`${styles.resultBody} ${styles.prose}`}
					data-clamped={open ? undefined : ""}
					data-cut={cut && !open ? "" : undefined}
					ref={ref}
				>
					<Markdown text={result.preview} />
				</div>
			) : null}
			{cut ? (
				<div className={styles.resultFoot}>
					<Disclosure onToggle={toggle} open={open}>
						{open ? t("showLess") : t("showMore")}
					</Disclosure>
				</div>
			) : null}
		</article>
	);
}

/** The job's observed workspace changes, a line per root. */
function JobRoots({ job }: { readonly job: JobRow }) {
	const { t } = useMessages(messages);
	if (job.roots.length === 0) return null;
	return (
		<section className={styles.section} data-jobs-roots="">
			<h3 className={styles.heading}>{t("workspaceTitle")}</h3>
			<div className={`${styles.card} ${styles.lines}`}>
				{job.roots.map((root) => (
					<RootLine key={root.dir} root={root} />
				))}
			</div>
		</section>
	);
}

/** A workspace root: its name, how many files changed and went, and git's own stat, its files behind its summary. */
function RootLine({ root }: { readonly root: JobRootRow }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const stat = root.diffStat.trim();
	const end = stat.lastIndexOf("\n");
	const summary = stat.slice(end + 1).trim();
	return (
		<div className={styles.root} data-root-chip={root.dir}>
			<div className={styles.rootTop} title={root.dir}>
				<FolderIcon size={14} />
				<span className={styles.name}>{basenameOf(root.dir)}</span>
				{root.complete ? null : (
					<span className={styles.incomplete} title={t("changesIncomplete")}>
						<WarningIcon size={14} />
					</span>
				)}
				<span className={styles.counts}>
					{root.changed > 0 ? (
						<span className={styles.added} title={t("filesChanged", root.changed)}>
							+{root.changed}
						</span>
					) : null}
					{root.removed > 0 ? (
						<span className={styles.removed} title={t("filesRemoved", root.removed)}>
							−{root.removed}
						</span>
					) : null}
					{root.changed === 0 && root.removed === 0 ? <span className={styles.meta}>{t("noChanges")}</span> : null}
				</span>
			</div>
			{end >= 0 ? (
				<Disclosure onToggle={() => setOpen(!open)} open={open}>
					{summary}
				</Disclosure>
			) : summary ? (
				<span className={styles.meta}>{summary}</span>
			) : null}
			{open && end >= 0 ? <pre className={styles.stat}>{stat.slice(0, end)}</pre> : null}
		</div>
	);
}

/** The job's notes. */
function JobNotes({ job }: { readonly job: JobRow }) {
	const { t } = useMessages(messages);
	if (job.notes.length === 0) return null;
	return (
		<section className={styles.section} data-jobs-notes="">
			<h3 className={styles.heading}>{t("notesTitle")}</h3>
			<ul className={styles.notes}>
				{job.notes.map((note, index) => (
					<li className={styles.note} key={index}>
						<InfoIcon size={14} />
						<span>{note}</span>
					</li>
				))}
			</ul>
		</section>
	);
}

/** The log and report files, each a press away from the clipboard. */
function JobPaths({ job }: { readonly job: JobRow }) {
	const { t } = useMessages(messages);
	return (
		<section className={styles.section} data-jobs-paths="">
			<h3 className={styles.heading}>{t("pathsTitle")}</h3>
			<div className={`${styles.card} ${styles.lines}`}>
				<PathLine label={t("pathLog")} path={job.logPath} />
				<PathLine label={t("pathReport")} path={job.reportPath} />
			</div>
		</section>
	);
}

/** A file's path as a line that copies it: its folders give way first, its name last. */
function PathLine({ label, path }: { readonly label: string; readonly path: string }) {
	const { t } = useMessages(messages);
	const [copied, copy] = useCopied();
	const name = path.lastIndexOf("/") + 1;
	return (
		<button
			aria-label={`${label}: ${path}`}
			className={styles.path}
			data-copied={copied ? "" : undefined}
			data-copy-path={path}
			onClick={() => copy(path)}
			title={path}
			type="button"
		>
			<span className={styles.pathLabel}>{label}</span>
			<span className={styles.pathText}>
				<span className={styles.pathFolder}>{path.slice(0, name)}</span>
				<span className={styles.pathName}>{path.slice(name)}</span>
			</span>
			<span aria-live="polite" className={styles.pathCopy}>
				{copied ? <CheckIcon size={14} /> : null}
				{copied ? t("copied") : t("copy")}
			</span>
		</button>
	);
}

/** The job's raw log: read once, then again with Refresh, or followed at its end while `follow`. */
export function JobLog({
	title,
	text,
	error,
	busy,
	follow,
	reveal = false,
	onRefresh,
}: {
	readonly title: string;
	readonly text: string | undefined;
	readonly error: string | undefined;
	readonly busy: boolean;
	readonly follow: boolean;
	/** Scrolls the log into view once it's read: a press just asked for it, and it may be past the view's end. */
	readonly reveal?: boolean;
	readonly onRefresh: () => void;
}) {
	const { t } = useMessages(messages);
	const section = useRef<HTMLElement>(null);
	const scroller = useFollowEnd<HTMLPreElement>(text, follow);
	const read = text !== undefined;
	useEffect(() => {
		if (reveal && read) section.current?.scrollIntoView({ block: "nearest" });
	}, [reveal, read]);
	return (
		<section className={styles.section} data-jobs-log-section="" ref={section}>
			<div className={styles.sectionHead}>
				<h3 className={styles.heading}>{title}</h3>
				<button className={styles.textButton} disabled={busy} onClick={onRefresh} type="button">
					{t("refresh")}
				</button>
			</div>
			<ErrorLine text={error} />
			{read || error === undefined ? (
				<pre
					className={styles.log}
					data-jobs-log=""
					data-log-empty={text ? undefined : ""}
					onScroll={scroller.onScroll}
					ref={scroller.ref}
				>
					{text || (read ? t("logEmpty") : t("logLoading"))}
				</pre>
			) : null}
		</section>
	);
}

/** A copy action with a short "Copied" state. */
function useCopied(): [boolean, (text: string) => void] {
	const [copied, setCopied] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(
		() => () => {
			if (timer.current !== undefined) clearTimeout(timer.current);
		},
		[],
	);
	const copy = (text: string) => {
		if (!navigator.clipboard) return;
		void navigator.clipboard
			.writeText(text)
			.then(() => {
				setCopied(true);
				if (timer.current !== undefined) clearTimeout(timer.current);
				timer.current = setTimeout(() => setCopied(false), 1500);
			})
			.catch(() => {});
	};
	return [copied, copy];
}
