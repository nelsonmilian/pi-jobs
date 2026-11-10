import test from "node:test";
import assert from "node:assert/strict";
import {
  parseResponse,
  command,
  normalizeJobId,
  deriveQuestion,
  prepareStart,
} from "../src/advisor-support.mjs";

test("parsers reject misleading, incomplete and error responses", () => {
  assert.equal(
    parseResponse("grok", '{"text":"advice","stopReason":"end_turn"}'),
    "advice",
  );
  assert.equal(
    parseResponse("claude", '{"result":"advice","is_error":false}'),
    "advice",
  );
  const first = JSON.stringify({
    event: "result",
    result: { status: "SUCCESS", response: "first" },
  });
  const final = JSON.stringify({
    event: "result",
    result: { status: "SUCCESS", response: "advice", finished_reason: "stop" },
  });
  for (const alias of ["gemini", "antigravity"]) {
    assert.equal(parseResponse(alias, `${first}\n${final}\n`), "advice");
  }
  for (const [p, raw] of [
    [
      "codex",
      '{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}',
    ],
    ["codex", '{"type":"turn.failed","error":{"message":"failed"}}'],
    ["claude", '{"is_error":true,"result":"wrong"}'],
    ["grok", '{"text":"partial","stopReason":"max_tokens"}'],
    ["grok", '{"type":"error","message":"401 token"}'],
    ["claude", "{}"],
    [
      "gemini",
      '{"event":"result","result":{"status":"ERROR","response":"partial"}}',
    ],
    [
      "antigravity",
      '{"event":"result","result":{"status":"SUCCESS","response":"partial","error":"failed"}}',
    ],
    [
      "gemini",
      '{"event":"result","result":{"status":"SUCCESS","response":{}}}',
    ],
    ["gemini", '{"event":"result","result":{"response":"no status"}}'],
    [
      "gemini",
      '{"event":"step_update","step_update":{"text_delta":"partial"}}',
    ],
    ["gemini", `${final}\n{broken`],
    ["gemini", "{}"],
  ]) {
    assert.throws(() => parseResponse(p, raw));
  }
});

test("model and reasoning selections map to each CLI flag set", () => {
  const codex = command("codex", "q", {
    model: "gpt-6.1-terra",
    reasoning: "high",
  });
  assert.deepEqual(codex.slice(0, 3), ["exec", "--json", "-m"]);
  assert.equal(codex[3], "gpt-6.1-terra");
  assert.ok(codex.includes('model_reasoning_effort="high"'));
  assert.equal(codex.at(-1), "-");

  const claude = command("claude", "q", {
    model: "opus-4-6",
    reasoning: "high",
  });
  assert.ok(claude.includes("--model") && claude.includes("opus-4-6"));
  assert.ok(claude.includes("--effort") && claude.includes("high"));

  const grok = command("grok", "q", { model: "grok-5", reasoning: "low" });
  assert.ok(grok.includes("--model") && grok.includes("grok-5"));
  assert.ok(grok.includes("--reasoning-effort") && grok.includes("low"));

  // Antigravity now supports explicit model and effort selection.
  assert.ok(
    command("antigravity", "q", { model: "x", reasoning: "high" }).includes(
      "--model",
    ),
  );
  assert.ok(
    command("antigravity", "q", { model: "x", reasoning: "high" }).includes(
      "--effort",
    ),
  );
  assert.ok(claude.includes("stream-json") && claude.includes("--verbose"));
  assert.deepEqual(command("codex", "q"), command("codex", "q", {}));

  // A selection becomes argv, so it may never look like a flag or a path.
  for (const bad of [
    { model: "--yolo" },
    { model: "a b" },
    { reasoning: "-x" },
    { model: "" },
    { model: 5 },
    { reasoning: "../x" },
  ]) {
    assert.throws(
      () => command("codex", "q", bad),
      /Invalid advisor selection/,
    );
  }
});

test("web permissions remain narrow and existing restrictions remain enabled", () => {
  const grok = command("grok", "q");
  assert.ok(!grok.includes("--disable-web-search"));
  assert.equal(
    grok[grok.indexOf("--tools") + 1],
    "web_search,web_fetch,x_search,XSearch",
  );
  for (const denied of ["MCPTool", "Bash", "Edit", "Write", "Read", "Grep"]) {
    assert.ok(grok.some((v, i) => v === "--deny" && grok[i + 1] === denied));
  }
  assert.equal(grok[grok.indexOf("--permission-mode") + 1], "dontAsk");
  const claude = command("claude", "q");
  assert.equal(claude[claude.indexOf("--permission-mode") + 1], "dontAsk");
  for (const flag of ["--tools", "--allowedTools"])
    assert.equal(claude[claude.indexOf(flag) + 1], "WebSearch,WebFetch");
  for (const value of [
    "--safe-mode",
    "--strict-mcp-config",
    '{"mcpServers":{}}',
    "--no-session-persistence",
  ])
    assert.ok(claude.includes(value));
  assert.equal(claude[claude.indexOf("--permission-prompts") + 1], "none");
  const codex = command("codex", "q");
  for (const value of [
    'web_search="live"',
    'approval_policy="never"',
    "--ignore-user-config",
    "read-only",
    "shell_tool",
    "hooks",
    "multi_agent",
    "apps",
  ])
    assert.ok(codex.includes(value));
});

test("normalizeJobId strips the quotes that broke every lookup", () => {
  assert.equal(normalizeJobId("a-review-x-ra8g"), "a-review-x-ra8g");
  assert.equal(normalizeJobId('"a-review-x-ra8g"'), "a-review-x-ra8g");
  assert.equal(normalizeJobId("'a-review-x-ra8g'"), "a-review-x-ra8g");
  assert.equal(normalizeJobId('  "a-review-x-ra8g"  '), "a-review-x-ra8g");
  assert.equal(normalizeJobId(""), undefined);
  assert.equal(normalizeJobId(undefined), undefined);
});

test("deriveQuestion names a context-only call after its first non-empty line", () => {
  assert.equal(deriveQuestion("Review this design."), "Review this design.");
  assert.equal(
    deriveQuestion("\n\n  Site: Miami-Dade RU-1.\nMore text."),
    "Site: Miami-Dade RU-1.",
  );
  assert.equal(deriveQuestion("   "), "");
  assert.equal(deriveQuestion(undefined), "");
  assert.equal(deriveQuestion("x".repeat(900)).length, 400);
});

test("prepareStart repairs a call that forgot providers or a question", () => {
  const repaired = prepareStart({
    context: "Site: Miami-Dade RU-1.\nRest of the brief.",
  });
  assert.equal(repaired.question, "Site: Miami-Dade RU-1.");
  assert.deepEqual(repaired.providers, ["codex", "claude"]);
  assert.equal(repaired.notes.length, 2);
  assert.match(repaired.notes.join(" "), /first line of context/);
  assert.match(repaired.notes.join(" "), /codex and claude/);

  const explicit = prepareStart({
    question: "Review this.",
    providers: ["antigravity"],
  });
  assert.equal(explicit.question, "Review this.");
  assert.deepEqual(explicit.providers, ["antigravity"]);
  assert.deepEqual(explicit.notes, []);

  assert.throws(() => prepareStart({}), /need a question/);
  assert.throws(() => prepareStart({ context: "   " }), /need a question/);
  assert.throws(
    () => prepareStart({ question: "q", providers: ["gemini", "antigravity"] }),
    /same advisor/,
  );
  assert.throws(
    () => prepareStart({ question: "q", providers: ["nobody"] }),
    /Unknown provider/,
  );
});

test("prepareStart flags a timeout written as if it were seconds", () => {
  const slow = prepareStart({
    question: "q",
    providers: ["codex"],
    timeoutMs: 420,
  });
  assert.match(slow.notes.join(" "), /420 is milliseconds, which is 0\.4 s/);
  const fine = prepareStart({
    question: "q",
    providers: ["codex"],
    timeoutMs: 300000,
  });
  assert.deepEqual(fine.notes, []);
});
