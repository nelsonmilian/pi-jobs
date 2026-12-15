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
  assert.equal(
    grok[grok.indexOf("--tools") + 1],
    "web_search,web_fetch",
  );
  for (const denied of ["MCPTool", "Bash", "Edit", "Write", "Read", "Grep"]) {
    assert.ok(grok.some((v, i) => v === "--deny" && grok[i + 1] === denied));
  }
  assert.equal(grok[grok.indexOf("--permission-mode") + 1], "dontAsk");
  const grokRead = command("grok", "q", { mode: "workspace" });
  assert.equal(
    grokRead[grokRead.indexOf("--tools") + 1],
    "web_search,web_fetch,read_file,list_dir,grep",
  );
  const grokWrite = command("grok", "q", {
    mode: "workspace",
    write: true,
    writeRoots: ["/workspace"],
  });
  assert.equal(
    grokWrite[grokWrite.indexOf("--tools") + 1],
    "web_search,web_fetch,read_file,list_dir,grep,run_terminal_cmd,search_replace,write",
  );
  for (const list of [grok, grokRead, grokWrite]) {
    const tools = list[list.indexOf("--tools") + 1];
    for (const invalid of ["x_search", "XSearch", "write_file"])
      assert.ok(!tools.split(",").includes(invalid), invalid);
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
