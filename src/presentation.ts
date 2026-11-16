import type { JobSnapshot } from "./types.ts";
/**
 * Strip terminal control sequences from CLI text before displaying it in the host TUI.
 * Tabs become spaces so panel width math holds; newlines survive because callers split
 * reports on them.
 */
export const plain = (text: string) =>
  text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");

/** One scannable line per job. Elapsed time appears once a run is final, unless `live`. */
export function row(
  job: JobSnapshot,
  options: { live?: boolean } = {},
): string {
  const costs = job.results.map((result) => result.usage.costUsd);
  const known = costs.filter((cost): cost is number => cost !== undefined);
  const cost = known.length
    ? ` $${known.reduce((sum, cost) => sum + cost, 0).toFixed(4)}${known.length < job.providers.length ? " + unknown" : ""}`
    : "";
  const final = job.finishedAt !== undefined;
  // A frozen tool result that prints its own clock disagrees with the live board
  // seconds later, so only the live surface may show a running elapsed time.
  const elapsed =
    final || options.live
      ? ` · ${Math.max(0, Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000))}s`
      : "";
  return `${job.id} · ${(job.backends ?? job.providers ?? []).join("+")} · ${job.phase === "settled" ? job.status : job.phase}${elapsed}${cost}${job.notification === "failed" ? " · pointer failed" : ""}`;
}

export const summary = (
  job: JobSnapshot,
  options: { live?: boolean } = {},
): string => `job ${row(job, options)}`;

/** Theme foreground token for a job row. */
export const statusColor = (
  job: JobSnapshot,
): "success" | "error" | "warning" | "accent" =>
  job.phase !== "settled"
    ? "accent"
    : job.status === "completed"
      ? "success"
      : job.status === "failed"
        ? "error"
        : "warning";

export type PanelLine =
  | { kind: "header"; text: string }
  | { kind: "hint"; text: string }
  | { kind: "body"; text: string }
  | { kind: "row"; text: string; job: JobSnapshot };

/**
 * Panel content and order, without theme or width. The extension owns color and
 * padding, so this stays testable without a TUI.
 */
export function panelLines(
  jobs: JobSnapshot[],
  view: { index: number; showReport: boolean; filter: string; all: boolean },
): PanelLine[] {
  const index = Math.max(0, Math.min(view.index, jobs.length - 1));
  const offset = Math.max(0, index - 4);
  const window = jobs.slice(offset, offset + 8);
  const lines: PanelLine[] = [
    {
      kind: "header",
      text: `Jobs · ${view.filter} · ${view.all ? "all sessions" : "this session"} · j/k move · enter report · w/a/b filter · s scope · esc close`,
    },
    ...window.map((job, at) => ({
      kind: "row" as const,
      // The gutter keeps a non-color cue: a bold background is invisible in a
      // monochrome terminal, and the marker aligns every row.
      text: `${offset + at === index ? "▸" : " "} ${row(job)}`,
      job,
    })),
  ];
  if (jobs.length > window.length)
    lines.push({ kind: "hint", text: `+${jobs.length - window.length} more` });
  const selected = jobs[index];
  if (!selected) return [...lines, { kind: "hint", text: "No jobs." }];
  lines.push({
    kind: "hint",
    text: `task: ${plain(selected.task.split("\n")[0] ?? "").slice(0, 200)}`,
  });
  if (!view.showReport)
    return [...lines, { kind: "hint", text: "enter opens the report" }];
  lines.push({ kind: "hint", text: "report · enter hides" });
  return [
    ...lines,
    ...report(selected, 4000)
      .text.split("\n")
      .slice(0, 14)
      .map((text) => ({ kind: "body" as const, text })),
  ];
}

export function report(job: JobSnapshot, maxChars = 12000) {
  const returnedIds: string[] = [];
  let text = summary(job) + "\n";
  for (const result of job.results) {
    const block = `\n[${result.provider}] ${result.outcome}${result.error ? " · " + result.error.code + ": " + result.error.message : ""}\n${plain(result.text)}${result.warnings?.length ? "\n" + result.warnings.join("\n") : ""}\n`;
    const available = Math.max(0, maxChars - text.length);
    if (block.length <= available) {
      text += block;
      returnedIds.push(result.id);
    } else {
      text +=
        block.slice(0, available) +
        "\n[Truncated. Increase maxChars or read the log.]";
      break;
    }
  }
  if (!job.results.length)
    for (const [provider, run] of Object.entries(job.runs))
      text += `${provider}: ${run.phase}${run.progress ? " · " + plain(run.progress) : ""}\n`;
  for (const root of job.roots)
    text += `\nWORKSPACE ${root.dir}: ${root.changed.length} changed, ${root.removed.length} removed${root.complete ? "" : " (observation incomplete)"}\n${[...root.changed, ...root.removed.map((path) => "- " + path)].slice(0, 40).join("\n")}\n${root.attribution}\n`;
  if (job.notes.length) text += "\n" + job.notes.join("\n");
  text += `\nnotification: ${job.notification}${job.notificationError ? " · " + job.notificationError : ""}`;
  if (job.persistence === "failed")
    text +=
      "\nPersistence failed; retain this report before closing the session.";
  text += `\nlog: ${job.logPath}\nResults are claims; verify changes and evidence before relying on them.`;
  return { text, returnedIds };
}
