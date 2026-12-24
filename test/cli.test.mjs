import test from "node:test";
import assert from "node:assert/strict";
import { command } from "../src/cli-support.ts";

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
  assert.equal(grok[grok.indexOf("--output-format") + 1], "streaming-json");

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
  assert.ok(command("antigravity", "q").includes("--no-server"));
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
      /Invalid selection/,
    );
  }
});

test("web permissions remain narrow and existing restrictions remain enabled", () => {
  const grok = command("grok", "q");
  assert.ok(!grok.includes("--disable-web-search"));
  // The allowlist flag --tools cannot name the X tools and removes them, so grok runs with the denylist.
  assert.ok(!grok.includes("--tools"));
  const grokDenied = (args) => args[args.indexOf("--disallowed-tools") + 1].split(",");
  for (const denied of ["MCPTool", "Bash", "Edit", "Write", "Read", "Grep"]) {
    assert.ok(grok.some((v, i) => v === "--deny" && grok[i + 1] === denied));
  }
  assert.equal(grok[grok.indexOf("--permission-mode") + 1], "dontAsk");
  const grokRead = command("grok", "q", { mode: "workspace" });
  const grokWrite = command("grok", "q", {
    mode: "workspace",
    write: true,
    writeRoots: ["/workspace"],
  });
  // Research removes the workspace tools; read-only workspace keeps the read tools; only a writer gets the edit tools.
  for (const tool of ["read_file", "list_dir", "grep", "run_terminal_cmd", "search_replace", "write"])
    assert.ok(grokDenied(grok).includes(tool), tool);
  for (const tool of ["read_file", "list_dir", "grep"])
    assert.ok(!grokDenied(grokRead).includes(tool), tool);
  for (const tool of ["run_terminal_cmd", "search_replace", "write"])
    assert.ok(grokDenied(grokRead).includes(tool), tool);
  for (const tool of ["read_file", "list_dir", "grep", "run_terminal_cmd", "search_replace", "write"])
    assert.ok(!grokDenied(grokWrite).includes(tool), tool);
  // Web search and the X tools are never denied: the wrapper keeps them available in every mode.
  for (const list of [grok, grokRead, grokWrite]) {
    const denied = grokDenied(list);
    for (const kept of ["web_search", "web_fetch", "x_user_search", "x_semantic_search", "x_keyword_search", "x_thread_fetch"])
      assert.ok(!denied.includes(kept), kept);
  }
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
