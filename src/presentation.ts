import type { JobSnapshot } from "./types.ts";
/** Strip terminal control sequences from CLI text before displaying it in the host TUI. */
export const plain = (text: string) =>
  text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
export function summary(job: JobSnapshot) {
  const costs = job.results.map((result) => result.usage.costUsd);
  const known = costs.filter((cost): cost is number => cost !== undefined);
  const cost = known.length
    ? ` $${known.reduce((sum, cost) => sum + cost, 0).toFixed(4)}${known.length < job.providers.length ? " + unknown" : ""}`
    : "";
  return `job ${job.id} · ${(job.backends ?? job.providers ?? []).join("+")} · ${job.phase === "settled" ? job.status : job.phase} · ${Math.max(0, Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000))}s${cost}${job.notification === "failed" ? " · pointer failed" : ""}`;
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
