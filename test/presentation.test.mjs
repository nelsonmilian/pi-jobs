import test from "node:test";
import assert from "node:assert/strict";
import {
  glyph,
  matchesFilter,
  panelLines,
  plain,
  report,
  row,
  shortId,
  sidebarLines,
  statusColor,
  summary,
} from "../src/presentation.ts";

const job = (over = {}) => ({
  id: "j-demo-1",
  backends: ["claude"],
  providers: ["claude"],
  phase: "running",
  status: "running",
  startedAt: Date.parse("2026-11-16T10:00:00Z"),
  finishedAt: undefined,
  results: [
    {
      id: "r1",
      provider: "claude",
      outcome: "succeeded",
      text: "finished the task",
      usage: { costUsd: 0.25 },
    },
  ],
  notification: { state: "pending" },
  persistence: "ok",
  kind: "worker",
  task: "Fix the panel\nsecond line stays out",
  runs: {},
  roots: [],
  readResultIds: [],
  notes: [],
  ...over,
});
const done = (over = {}) => ({
  ...job(over),
  phase: "settled",
  status: over.status ?? "completed",
  finishedAt: Date.parse("2026-11-16T10:01:30Z"),
});

test("a running job shows no elapsed time in frozen text", () => {
  assert.doesNotMatch(row(job()), /· \d+s/);
  assert.doesNotMatch(summary(job()), /· \d+s/);
  assert.match(row(job(), { live: true }), /· \d+s/);
  assert.match(summary(job(), { live: true }), /· \d+s/);
});

test("a settled job reports its elapsed time", () => {
  assert.match(row(done()), /· 90s/);
  assert.match(summary(done()), /^job j-demo-1 ·/);
});

test("cost prints once and flags providers without a figure", () => {
  assert.match(row(done()), / \$0\.25$/);
  assert.match(
    row(done({ providers: ["claude", "codex"], backends: ["claude", "codex"] })),
    / \$0\.25 \+ unknown/,
  );
});

test("row colors follow the outcome", () => {
  assert.equal(statusColor(job()), "accent");
  assert.equal(statusColor(done()), "success");
  assert.equal(statusColor(done({ status: "failed" })), "error");
  assert.equal(statusColor(done({ status: "partial" })), "warning");
});

test("plain strips escapes and turns tabs into spaces", () => {
  assert.equal(plain("\x1b[31mred\x1b[0m"), "red");
  assert.equal(plain("a\tb"), "a  b");
  assert.equal(plain("a\r\nb"), "a\nb");
});

test("the panel opens as a compact list", () => {
  const lines = panelLines([job()], {
    index: 0,
    showReport: false,
    filter: "all",
    all: false,
    });
  assert.equal(lines[0].kind, "header");
  assert.match(lines[0].text, /enter report/);
  assert.deepEqual(
    lines.map((line) => line.kind),
    ["header", "row", "hint", "hint"],
  );
  assert.equal(lines.at(-1).text, "enter opens the report");
  assert.match(lines[2].text, /^task: Fix the panel$/);
  assert.ok(lines[1].text.startsWith("▸ "), "the selected row carries a glyph");
});

test("the report appears only on request", () => {
  const lines = panelLines([done()], {
    index: 0,
    showReport: true,
    filter: "all",
    all: false,
  });
  const body = lines.filter((line) => line.kind === "body");
  assert.ok(body.length > 0, "report lines are present");
  assert.match(body[0].text, /^job j-demo-1 · claude · completed · 90s/);
  assert.match(lines.map((line) => line.text).join("\n"), /report · enter hides/);
});

test("an empty list says so", () => {
  const lines = panelLines([], {
    index: 0,
    showReport: true,
    filter: "worker",
    all: true,
  });
  assert.match(lines[0].text, /all sessions/);
  assert.equal(lines.at(-1).text, "No jobs.");
});

test("the sidebar row is short, marked, and costed", () => {
  const lines = sidebarLines([
    job({ id: "j-tp-claude-24f8dfd7" }),
    done({
      id: "j-tp-agy-b7162e36",
      startedAt: Date.parse("2026-11-16T10:05:00Z"),
    }),
  ]);
  assert.equal(lines[0].kind, "header");
  assert.equal(lines[0].text, "JOBS 1 active · 1 done");
  assert.equal(lines[1].text, "✓ tp-agy $0.25", "newest job first");
  assert.ok(lines[2].text.startsWith("R tp-claude"));
});

test("the sidebar lists the newest ten and counts the rest", () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    done({ id: `j-n${i}-x`, startedAt: 1000 + i, finishedAt: 2000 + i }),
  );
  const lines = sidebarLines(many);
  const rows = lines.filter((line) => line.kind === "row");
  assert.equal(rows.length, 10);
  assert.equal(rows[0].job.id, "j-n11-x");
  assert.ok(lines.some((line) => line.text === "+2 more"));
});

test("the sidebar says so when empty", () => {
  const lines = sidebarLines([]);
  assert.equal(lines.length, 2);
  assert.equal(lines[1].text, "no jobs yet");
});

test("status marks read without color", () => {
  assert.equal(glyph(job()), "R");
  assert.equal(glyph(job({ phase: "preparing" })), "P");
  assert.equal(glyph(done()), "✓");
  assert.equal(glyph(done({ status: "failed" })), "✗");
  assert.equal(glyph(done({ status: "partial" })), "~");
  assert.equal(glyph(done({ status: "cancelled" })), "-");
  assert.equal(shortId(job({ id: "j-tp-agy-b7162e36" })), "tp-agy");
  assert.equal(shortId(job({ id: "j-24f8dfd7" })), "24f8dfd7");
});

test("a long list windows and counts what is hidden", () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    job({ id: `j-n${i}-x`, task: `task ${i}` }),
  );
  const lines = panelLines(many, {
    index: 11,
    showReport: false,
    filter: "all",
    all: false,
  });
  const rows = lines.filter((line) => line.kind === "row");
  assert.equal(rows.length, 5);
  assert.equal(rows.at(-1).job.id, "j-n11-x");
  assert.ok(rows.at(-1).text.startsWith("▸ "));
  assert.ok(rows.at(0).text.startsWith("  "), "unselected rows keep the gutter");
  assert.ok(
    lines.some((line) => line.kind === "hint" && line.text === "+7 more"),
    "hidden rows are counted",
  );
});

test("timeout and interrupted jobs keep a settled mark", () => {
  assert.equal(glyph(done({ status: "timeout" })), "T");
  assert.equal(glyph(done({ status: "interrupted" })), "I");
});

test("a truncated report still returns the results that fit", () => {
  const wide = done({
    backends: ["claude", "codex"],
    providers: ["claude", "codex"],
    results: [
      {
        id: "r-big",
        provider: "claude",
        outcome: "succeeded",
        text: "x".repeat(600),
        usage: {},
      },
      {
        id: "r-small",
        provider: "codex",
        outcome: "succeeded",
        text: "short answer",
        usage: {},
      },
    ],
  });
  const rendered = report(wide, 240);
  assert.deepEqual(
    rendered.returnedIds,
    ["r-small"],
    "a long first result no longer starves the result behind it",
  );
  assert.equal(rendered.truncated, true);
  assert.equal(rendered.unread, 1, "the dropped result stays counted as unread");
  assert.match(rendered.text, /not returned: r-big/);
});

test("unread results print first for a reader, and provider order for the board", () => {
  const seen = done({
    backends: ["claude", "codex"],
    providers: ["claude", "codex"],
    readResultIds: ["r-a"],
    results: [
      {
        id: "r-a",
        provider: "claude",
        outcome: "succeeded",
        text: "already read",
        usage: {},
      },
      {
        id: "r-b",
        provider: "codex",
        outcome: "succeeded",
        text: "never read",
        usage: {},
      },
    ],
  });
  const reader = report(seen, 100000, { unreadFirst: true });
  assert.ok(
    reader.text.indexOf("never read") < reader.text.indexOf("already read"),
    "a second read starts with what nobody has seen",
  );
  const board = report(seen, 100000);
  assert.ok(
    board.text.indexOf("already read") < board.text.indexOf("never read"),
    "the panel keeps provider order",
  );
});

test("the filter follows what a job may touch, not which CLI ran it", () => {
  const nativeWorker = done({
    kind: "worker",
    backends: ["codex"],
    providers: ["codex"],
  });
  const nativeAdvisor = done({
    kind: "advisor",
    backends: ["codex"],
    providers: ["codex"],
  });
  const fanout = done({
    kind: "worker",
    backends: ["pi", "codex"],
    providers: ["pi", "codex"],
  });
  assert.ok(matchesFilter(nativeWorker, "worker"), "a codex workspace job works");
  assert.ok(!matchesFilter(nativeWorker, "advisor"));
  assert.ok(matchesFilter(nativeAdvisor, "advisor"), "a read-only review advises");
  assert.ok(!matchesFilter(nativeAdvisor, "worker"));
  assert.ok(matchesFilter(fanout, "worker"));
  assert.ok(
    !matchesFilter(fanout, "advisor"),
    "one job appears under exactly one filter",
  );
  for (const each of [nativeWorker, nativeAdvisor, fanout])
    assert.ok(matchesFilter(each, "all"));
});

test("a single oversized result keeps the whole budget for its preview", () => {
  const lone = done({
    results: [
      {
        id: "r-only",
        provider: "claude",
        outcome: "succeeded",
        text: "z".repeat(5000),
        usage: {},
      },
    ],
  });
  const rendered = report(lone, 800);
  assert.equal(rendered.returnedIds.length, 0, "one huge block cannot be acked");
  assert.match(rendered.text, /not returned: r-only/);
  assert.ok(
    rendered.text.includes("z".repeat(700)),
    "the preview keeps the remaining budget, not half of it",
  );
});

test("a second read reaches the result the first read dropped", () => {
  const wide = done({
    backends: ["claude", "codex"],
    providers: ["claude", "codex"],
    results: [
      {
        id: "r-big",
        provider: "claude",
        outcome: "succeeded",
        text: "y".repeat(600),
        usage: {},
      },
      {
        id: "r-small",
        provider: "codex",
        outcome: "succeeded",
        text: "short answer",
        usage: {},
      },
    ],
  });
  const first = report(wide, 240, { unreadFirst: true });
  assert.ok(first.returnedIds.length, "the first read acknowledges something");
  const second = report(
    { ...wide, readResultIds: first.returnedIds },
    4000,
    { unreadFirst: true },
  );
  assert.ok(
    second.returnedIds.includes("r-big"),
    "widening the budget on a later read returns the dropped result",
  );
});
