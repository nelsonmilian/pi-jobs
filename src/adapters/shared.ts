import { join } from "node:path";
import type { RunResult, UsageTotals } from "../types.ts";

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
export const usage = (value: any, cost?: unknown): UsageTotals => ({
  inputTokens: number(value?.input_tokens ?? value?.input),
  outputTokens: number(value?.output_tokens ?? value?.output),
  cacheReadTokens: number(
    value?.cached_input_tokens ??
      value?.cache_read_input_tokens ??
      value?.cacheRead,
  ),
  cacheWriteTokens: number(
    value?.cache_creation_input_tokens ?? value?.cacheWrite,
  ),
  costUsd: number(cost ?? value?.cost?.total),
  completeness: value ? "final" : "unknown",
});
export const textContent = (value: any) =>
  Array.isArray(value)
    ? value
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
    : "";
