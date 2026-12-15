import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleWidth } from "@earendil-works/pi-tui";

const FG_TOKENS = [
  "accent",
  "dim",
  "error",
  "muted",
  "success",
  "text",
  "warning",
];

test("the jobs command opens only the persistent sidebar, not a panel", async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-jobs-sidebar-"));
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
  const extension = loaded.extensions.find((candidate) =>
    candidate.commands.has("jobs"),
  );
  assert.ok(extension.messageRenderers.has("jobs-completion"));
  const command = extension.commands.get("jobs");
  const handler = typeof command === "function" ? command : command.handler;

  let factory;
  let overlayOptions;
  let opened = 0;
  const notices = [];
  const ctx = {
    cwd: agent,
    hasUI: true,
    sessionManager: { getSessionId: () => "sidebar-test" },
    ui: {
      setWidget() {},
      notify(message) {
        notices.push(message);
      },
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
  assert.equal(opened, 0, "the jobs command no longer opens a panel");
  assert.match(notices.join("\n"), /jobs tool|jobs side/);

  await handler("side", ctx);
  assert.equal(opened, 1, "the sidebar opened its overlay");
  assert.ok(factory);
  assert.ok(overlayOptions, "the sidebar passed overlay options");
  assert.equal(
    overlayOptions.blocked,
    undefined,
    "a board that cannot be answered does not report a wait",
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

  const styles = [];
  const sidebar = factory(
    { requestRender() {} },
    {
      style: (text, options) => {
        styles.push(options);
        return text;
      },
    },
    { matches: () => false },
    () => {},
  );
  const lines = sidebar.render(34);
  assert.ok(lines.length >= 2);
  assert.ok(
    lines.every((line) => visibleWidth(line) === 34),
    "every sidebar row fills the board width",
  );
  assert.match(lines.join("\n"), /JOBS 0 active · 0 done/);
  assert.match(lines.join("\n"), /no jobs yet/);
  for (const style of styles) {
    assert.equal(style.bg, "customMessageBg");
    assert.ok(FG_TOKENS.includes(style.fg), `foreground token ${style.fg}`);
  }

  await handler("side", ctx);
  assert.equal(hidden, true, "a second /jobs side hides the board");
  assert.equal(opened, 1, "hiding does not open another overlay");
  await handler("side", ctx);
  assert.equal(hidden, false, "a third shows it again");
});
