import type { RunResult, UsageTotals } from "../types.ts";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
export const failed = (
  code: string,
  message: string,
  cleanupConfirmed = true,
): RunResult => ({
  outcome: "failed",
  text: "",
  usage: { completeness: "unknown" },
  error: { code, message },
  cleanupConfirmed,
});
export const usage = (value: unknown, cost?: unknown): UsageTotals => {
  const record = isRecord(value) ? value : undefined;
  const costRecord =
    record && isRecord(record.cost) ? record.cost : undefined;
  const totals: UsageTotals = {
    completeness: record ? "final" : "unknown",
  };
  const inputTokens = number(record?.input_tokens ?? record?.input);
  const outputTokens = number(record?.output_tokens ?? record?.output);
  const cacheReadTokens = number(
    record?.cached_input_tokens ??
      record?.cache_read_input_tokens ??
      record?.cacheRead,
  );
  const cacheWriteTokens = number(
    record?.cache_creation_input_tokens ?? record?.cacheWrite,
  );
  const costUsd = number(cost ?? costRecord?.total);
  if (inputTokens !== undefined) totals.inputTokens = inputTokens;
  if (outputTokens !== undefined) totals.outputTokens = outputTokens;
  if (cacheReadTokens !== undefined) totals.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== undefined) totals.cacheWriteTokens = cacheWriteTokens;
  if (costUsd !== undefined) totals.costUsd = costUsd;
  return totals;
};
export const textContent = (value: unknown): string =>
  Array.isArray(value)
    ? value
        .filter(
          (part): part is { type: "text"; text: string } =>
            isRecord(part) &&
            part.type === "text" &&
            typeof part.text === "string",
        )
        .map((part) => part.text)
        .join("\n")
    : "";
