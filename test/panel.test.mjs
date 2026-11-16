import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleWidth } from "@earendil-works/pi-tui";

// The panel reads its jobs from the session runtime, so this drives the real
// overlay factory with an empty list and a fake theme. Content ordering and the
// report toggle are covered in presentation.test.mjs; what matters here is what
// the panel asks the theme to draw, and which keys close or keep the panel.

const BG_TOKENS = ["customMessageBg", "selectedBg"];
const FG_TOKENS = [
  "accent",
  "dim",
  "error",
  "muted",
  "success",
  "text",
  "warning",
];

test("the panel draws padded rows on a themed surface and answers to esc", async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-jobs-panel-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    delete process.env.PI_CODING_AGENT_DIR;
    rmSync(agentDir, { recursive: true, force: true });
  });
  const agent = fileURLToPath(new URL("../", import.meta.url));
  const { discoverAndLoadExtensions } =
    await import("@earendil-works/pi-coding-agent");
  const loaded = await discoverAndLoadExtensions(
    [join(agent, "index.ts")],
    agent,
    join(agent, ".test-agent"),
  );
  assert.deepEqual(loaded.errors, []);
  const extension = loaded.extensions.find((extension) =>
    extension.commands.has("jobs"),
  );
  const command = extension.commands.get("jobs");
  const handler = typeof command === "function" ? command : command.handler;

  let factory;
  const ctx = {
    cwd: agent,
    hasUI: true,
    sessionManager: { getSessionId: () => "panel-test" },
    ui: {
      setWidget() {},
      getToolsExpanded: () => false,
      custom: (build) => {
        factory = build;
        return Promise.resolve(undefined);
      },
    },
  };
  await handler("", ctx);
  assert.ok(factory, "the command opened an overlay");

  const styles = [];
  const theme = {
    fg: (_token, text) => text,
    style: (text, options) => {
      styles.push(options);
      // The real theme wraps the same text in escapes, so widths are unchanged.
      return text;
    },
  };
  const tui = { requestRender() {} };
  const keys = { matches: () => false };
  let closed = false;
  const view = factory(tui, theme, keys, () => {
    closed = true;
  });

  const width = 64;
  const lines = view.render(width);
  assert.ok(lines.length >= 2, "header and body render");
  assert.ok(
    lines.every((line) => visibleWidth(line) === width),
    "every row is padded to the full panel width so its background covers it",
  );
  assert.match(lines.join("\n"), /Jobs · all/);
  assert.match(lines.join("\n"), /No jobs\./);
  assert.ok(styles.length >= 2);
  for (const style of styles) {
    assert.ok(BG_TOKENS.includes(style.bg), `background token ${style.bg}`);
    assert.ok(FG_TOKENS.includes(style.fg), `foreground token ${style.fg}`);
  }
  assert.ok(
    styles.some((style) => style.bg === "customMessageBg"),
    "the panel sits on a filled surface instead of bare transcript text",
  );

  view.handleInput("\r");
  assert.equal(closed, false, "enter opens the report instead of closing");
  view.handleInput("j");
  view.handleInput("s");
  assert.equal(closed, false, "navigation keeps the panel open");
  view.handleInput("\x1b");
  assert.equal(closed, true, "esc closes the panel");
});
