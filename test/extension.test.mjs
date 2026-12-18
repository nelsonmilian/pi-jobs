import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

test("installed Pi loader exposes one jobs tool with all execution backends", async () => {
  const agent = fileURLToPath(new URL("../", import.meta.url));
  const { discoverAndLoadExtensions } =
    await import("@earendil-works/pi-coding-agent");
  const loaded = await discoverAndLoadExtensions(
    [join(agent, "index.ts")],
    agent,
    join(agent, ".test-agent"),
  );
  assert.deepEqual(loaded.errors, []);
  const tools = loaded.extensions.flatMap((extension) => [
    ...extension.tools.keys(),
  ]);
  assert.equal(tools.filter((name) => name === "jobs").length, 1);
  const extension = loaded.extensions.find((extension) =>
    extension.tools.has("jobs"),
  );
  assert.ok(extension.commands.has("jobs"));
  const names = [...extension.handlers.keys()];
  assert.ok(names.includes("session_start"));
  assert.ok(names.includes("session_shutdown"));
  // Schema inference and runtime registration both need real action enums.
  const tool = extension.tools.get("jobs");
  const definition = tool.definition ?? tool;
  assert.ok(JSON.stringify(definition.parameters).includes("writeRoots"));
  assert.ok(JSON.stringify(definition.parameters).includes('"wait"'));
  assert.ok(JSON.stringify(definition.parameters).includes('"backends"'));
  assert.equal(definition.parameters.properties.kind, undefined);
  assert.equal(definition.parameters.properties.question, undefined);
  assert.equal(definition.parameters.properties.providers, undefined);
  const ctx = {
    cwd: agent,
    hasUI: false,
    sessionManager: { getSessionId: () => "loader-test" },
    ui: { setWidget() {} },
  };
  const shutdown = async () => {
    for (const handler of extension.handlers.get("session_shutdown"))
      await handler({ reason: "reload" }, ctx);
  };
  const catalog = await definition.execute(
    "catalog",
    { action: "backends" },
    undefined,
    undefined,
    ctx,
  );
  assert.deepEqual(
    catalog.details.backends.map((x) => x.id),
    ["pi", "codex", "claude", "grok", "antigravity"],
  );
  assert.equal(
    catalog.details.backends.find((x) => x.id === "pi").workspaceWrite,
    true,
  );
  assert.equal(
    catalog.details.backends.find((x) => x.id === "grok").workspaceWrite,
    true,
  );
  // Pi clones message history before each provider request. Tool details must
  // contain only cloneable data, so backend policies cannot leak functions.
  const cloned = structuredClone(catalog);
  assert.deepEqual(cloned.details.backends, catalog.details.backends);
  // detach also prevents launch if the admission gate regresses.
  const queued = definition.execute(
    "queued",
    { action: "start", task: "Must never launch", detach: true },
    undefined,
    undefined,
    ctx,
  );
  const closing = shutdown();
  try {
    await assert.rejects(queued, /Session changed|session is closed/);
  } finally {
    await closing;
    await shutdown();
  }
  for (const handler of extension.handlers.get("session_start"))
    await handler({}, ctx);
  ctx.ui.setWidget = () => {
    throw Error("UI disposed");
  };
  await assert.doesNotReject(shutdown());
});

test("the manifest-supplied skill reaches the prompt only while the jobs tool is active", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const cwd = await mkdtemp(join(tmpdir(), "pi-jobs-skill-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const agent = fileURLToPath(new URL("../", import.meta.url));
  const { DefaultResourceLoader, SettingsManager } =
    await import("@earendil-works/pi-coding-agent");
  const core = fileURLToPath(
    new URL("./core/", import.meta.resolve("@earendil-works/pi-coding-agent")),
  );
  const { buildSystemPromptSections } = await import(
    pathToFileURL(join(core, "system-prompt.js"))
  );
  const entry = join(agent, "index.ts");
  const skillFile = join(agent, "skills/jobs/SKILL.md");
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: join(cwd, "agent"),
    settingsManager: SettingsManager.inMemory(),
    noExtensions: true,
    additionalExtensionPaths: [entry],
    // The package manifest declares ./skills, and the app layer hands each
    // resolved skill path to the loader. A settings filter withholds it.
    additionalSkillPaths: [skillFile],
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
  });
  for (const reason of ["startup", "reload"]) {
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const extension = loader
      .getExtensions()
      .extensions.find((ext) => ext.tools.has("jobs"));
    assert.ok(extension, "the extension must register the jobs tool");
    assert.equal(
      extension.handlers.has("resources_discover"),
      false,
      "the manifest owns the skill, so the extension must not report it again",
    );
    const { skills, diagnostics } = loader.getSkills();
    assert.deepEqual(diagnostics, []);
    const bundled = skills.filter((s) => s.filePath === skillFile);
    assert.equal(bundled.length, 1, `the skill must load once on ${reason}`);
    assert.equal(bundled[0].name, "jobs");
    assert.equal(bundled[0].disableModelInvocation, false);
    const definition = extension.tools.get("jobs").definition;
    assert.ok(definition.promptGuidelines?.length);
    const options = {
      cwd,
      skills: bundled,
      toolGuidelines: { jobs: definition.promptGuidelines },
      toolSnippets: { jobs: definition.promptSnippet },
    };
    const active = buildSystemPromptSections({
      ...options,
      selectedTools: ["read", "jobs"],
    });
    assert.ok(
      active.skills.includes(bundled[0].filePath),
      "agent must see the bundled skill path",
    );
    const inactive = buildSystemPromptSections({
      ...options,
      selectedTools: ["read"],
    });
    for (const guideline of definition.promptGuidelines) {
      assert.ok(active.rules.includes(guideline));
      assert.ok(
        !inactive.rules.includes(guideline),
        "disabled tool must not keep injecting its rules",
      );
    }
  }
});
