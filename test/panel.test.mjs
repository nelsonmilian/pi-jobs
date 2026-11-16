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
  let overlayOptions;
  let opened = 0;
  const ctx = {
    cwd: agent,
    hasUI: true,
    sessionManager: { getSessionId: () => "panel-test" },
    ui: {
      setWidget() {},
      notify() {},
      getToolsExpanded: () => false,
      custom: (build, options) => {
        factory = build;
        overlayOptions = options;
        opened++;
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

  // The sidebar is a persistent right board. It must not take the keyboard and
  // must not claim pi is waiting on the user.
  await handler("side", ctx);
  assert.equal(opened, 2, "the sidebar opened its own overlay");
  assert.ok(overlayOptions, "the sidebar passed overlay options");
  assert.equal(
    overlayOptions.blocked,
    undefined,
    "a board that cannot be answered must not report a wait",
  );
  const placement = overlayOptions.overlayOptions();
  assert.equal(placement.nonCapturing, true, "the prompt keeps the keyboard");
  assert.equal(placement.anchor, "right-center");
  assert.equal(placement.margin.right, 0);
  assert.equal(placement.visible(120), false, "narrow terminals lose the board");
  assert.equal(placement.visible(160), true);

  let hidden = false;
  overlayOptions.onHandle?.({
    hide: () => {},
    setHidden: (value) => {
      hidden = value;
    },
    isHidden: () => hidden,
    focus: () => {},
    unfocus: () => {},
    isFocused: () => false,
    getBounds: () => undefined,
  });

  const sideStyles = [];
  const side = factory(
    tui,
    {
      style: (text, options) => {
        sideStyles.push(options);
        return text;
      },
    },
    keys,
    () => {},
  );
  const sideLines = side.render(34);
  assert.ok(sideLines.length >= 2);
  assert.ok(
    sideLines.every((line) => visibleWidth(line) === 34),
    "every sidebar row fills the board width",
  );
  assert.match(sideLines.join("\n"), /JOBS 0 active · 0 done/);
  assert.match(sideLines.join("\n"), /no jobs yet/);
  for (const style of sideStyles) {
    assert.equal(style.bg, "customMessageBg");
    assert.ok(FG_TOKENS.includes(style.fg), `foreground token ${style.fg}`);
  }

  await handler("side", ctx);
  assert.equal(hidden, true, "a second /jobs side hides the board");
  assert.equal(opened, 2, "hiding does not open another overlay");
  await handler("side", ctx);
  assert.equal(hidden, false, "a third shows it again");
});
