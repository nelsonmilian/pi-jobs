import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBackendRegistry } from "../src/registry.ts";
import { resolveBackends, normalizeRequest } from "../src/backends.ts";
import { JobRuntime } from "../src/runtime.ts";
import { JobStore } from "../src/store.ts";

const fixture = async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-jobs-registry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
};

test("configured modules add a backend without changing core code", async (t) => {
  const root = await fixture(t);
  const agentDir = join(root, "agent");
  await mkdir(agentDir);
  const modulePath = join(root, "muse-backend.mjs");
  await writeFile(
    modulePath,
    `export default {
      policy: {
        id: "muse",
        label: "Muse Code",
        modes: ["workspace"],
        defaultMode: "workspace",
        workspaceRead: true,
        workspaceWrite: false,
        supportsExtraWriteRoots: false,
        timeouts: { defaultMs: 2000, maxMs: 4000 },
        auth: "Muse native auth",
        tools: "Muse tools",
        interface: "muse exec --json",
        model: "Muse model"
      },
      createAdapter() {
        return {
          async probe() {
            return { backend: "muse", version: "1.4.12", executable: "muse", capabilities: { progress: "events", cancellation: "terminate-only", modelSelection: true, effortSelection: true, steer: false, resume: false } };
          },
          async run(spec, context) {
            context.emit({ type: "accepted", nativeId: "muse-session" });
            context.emit({ type: "configuration", model: spec.model, evidence: "requested" });
            context.emit({ type: "progress", category: "tool", text: "read_file" });
            context.emit({ type: "finished", outcome: "succeeded" });
            return { outcome: "succeeded", text: "done", usage: { completeness: "unknown" }, cleanupConfirmed: true };
          }
        };
      }
    };`,
  );
  await writeFile(
    join(agentDir, "jobs-backends.json"),
    JSON.stringify({
      schemaVersion: 1,
      disabled: ["grok"],
      overrides: {
        muse: { timeouts: { defaultMs: 3000 } },
        codex: { timeouts: { defaultMs: 5000 } },
      },
      modules: [modulePath],
    }),
  );
  const registry = await loadBackendRegistry(agentDir, {});
  assert.deepEqual(registry.errors, []);
  assert.ok(registry.ids().includes("muse"));
  assert.ok(!registry.ids().includes("grok"));
  assert.equal(registry.get("muse").policy.timeouts.defaultMs, 3000);
  assert.equal(registry.get("codex").policy.timeouts.defaultMs, 5000);
  assert.deepEqual(resolveBackends(["muse"], registry), ["muse"]);
  assert.equal(
    normalizeRequest({ task: "test", cwd: root, backends: ["muse"] }, registry).mode,
    "workspace",
  );
  assert.throws(
    () => normalizeRequest({ task: "test", cwd: root, backends: ["grok"] }, registry),
    /Unknown or disabled backend/,
  );

  const runtime = new JobRuntime({
    root: join(root, "state"),
    sessionId: "test",
    registry,
    adapters: registry.createAdapters({}),
  });
  const job = runtime.submit({
    cwd: root,
    task: "test",
    backends: ["muse"],
    mode: "workspace",
    notify: "none",
  });
  const done = await runtime.wait(job.id, 1000);
  assert.equal(done.outcome, "succeeded");
  assert.equal(done.results[0].provider, "muse");
  assert.equal(new JobStore(join(root, "state")).read(job.id)?.backends[0], "muse");
  await runtime.shutdown();
});

test("invalid config modules and paths are reported without disabling built-ins", async (t) => {
  const root = await fixture(t);
  const agentDir = join(root, "agent");
  await mkdir(agentDir);
  await writeFile(
    join(agentDir, "jobs-backends.json"),
    JSON.stringify({
      schemaVersion: 1,
      modules: ["relative.ts", join(root, "missing.ts")],
    }),
  );
  const registry = await loadBackendRegistry(agentDir, {});
  assert.equal(registry.errors.length, 2);
  assert.ok(registry.ids().includes("pi"));
  assert.ok(registry.ids().includes("codex"));
});

const definition = (id, policy = {}) => ({
  policy: {
    id,
    label: id,
    modes: ["workspace"],
    defaultMode: "workspace",
    workspaceRead: true,
    workspaceWrite: false,
    supportsExtraWriteRoots: false,
    timeouts: { defaultMs: 1000, maxMs: 2000 },
    auth: "test",
    tools: "test",
    interface: "test",
    model: "test",
    ...policy,
  },
  createAdapter: () => ({
    run: async () => ({
      outcome: "succeeded",
      text: "done",
      usage: { completeness: "unknown" },
      cleanupConfirmed: true,
    }),
  }),
});

test("request admission enforces workspace modes, read access and write capability", async (t) => {
  const root = await fixture(t);
  const { BackendRegistry } = await import("../src/registry.ts");
  const registry = new BackendRegistry([
    definition("read-only", { workspaceWrite: false }),
    definition("research-only", {
      modes: ["research"],
      defaultMode: "research",
      workspaceRead: false,
    }),
    definition("write-record", {
      workspaceRead: false,
      workspaceWrite: true,
      writeGate: { supported: () => false, message: () => "test" },
    }),
  ]);
  assert.throws(
    () =>
      normalizeRequest(
        { task: "test", cwd: root, backends: ["read-only"], write: true },
        registry,
      ),
    /workspace write/i,
  );
  assert.throws(
    () =>
      normalizeRequest(
        { task: "test", cwd: root, backends: ["research-only"], mode: "workspace" },
        registry,
      ),
    /does not support workspace/i,
  );
  assert.throws(
    () =>
      normalizeRequest(
        { task: "test", cwd: root, backends: ["write-record"], mode: "workspace" },
        registry,
      ),
    /workspace read/i,
  );
});

test("registry rejects alias collisions and self aliases", async () => {
  const { BackendRegistry } = await import("../src/registry.ts");
  const first = new BackendRegistry([definition("alpha", { aliases: ["beta"] })]);
  assert.throws(() => first.register(definition("beta")), /already registered/);
  const second = new BackendRegistry();
  assert.throws(
    () => second.register(definition("gamma", { aliases: ["gamma"] })),
    /alias/,
  );
});

test("module definitions register atomically", async (t) => {
  const root = await fixture(t);
  const agentDir = join(root, "agent");
  await mkdir(agentDir);
  const modulePath = join(root, "partial.mjs");
  await writeFile(
    modulePath,
    `export default [
      { policy: {
        id: "alpha", label: "Alpha", modes: ["workspace"], workspaceRead: true,
        workspaceWrite: false, supportsExtraWriteRoots: false,
        timeouts: { defaultMs: 1000, maxMs: 2000 }, auth: "a", tools: "t",
        interface: "i", model: "m"
      }, createAdapter() { return { run: async () => ({}) }; } },
      { policy: { id: "broken", label: "Broken", modes: ["workspace"] } }
    ];`,
  );
  await writeFile(
    join(agentDir, "jobs-backends.json"),
    JSON.stringify({ schemaVersion: 1, modules: [modulePath] }),
  );
  const registry = await loadBackendRegistry(agentDir, {});
  assert.ok(registry.errors.length >= 1);
  assert.ok(!registry.ids().includes("alpha"));
});

test("built-in adapters use the env passed to createAdapters", async (t) => {
  const { chmodSync, rmSync } = await import("node:fs");
  const root = await fixture(t);
  const bin = join(root, "bin");
  await mkdir(bin);
  const flags =
    "--mode --no-session --no-extensions --no-context-files --no-skills --no-prompt-templates --no-mcp --offline --tools --thinking";
  await writeFile(
    join(bin, "pi"),
    `#!/bin/sh\ncase "$1" in\n  --version) echo "pi 9.9.9";;\n  *) echo "usage ${flags}";;\nesac\n`,
  );
  chmodSync(join(bin, "pi"), 0o755);
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const { createDefaultRegistry } = await import("../src/registry.ts");
  const registry = createDefaultRegistry({});
  const profile = await registry
    .createAdapters({ ...process.env, PATH: `${bin}:${process.env.PATH}` })
    .pi.probe();
  assert.match(profile.version, /9\.9\.9/);
});

test("reloading a changed module imports the current file contents", async (t) => {
  const root = await fixture(t);
  const agentDir = join(root, "agent");
  await mkdir(agentDir);
  const modulePath = join(root, "reload.mjs");
  const make = (id) =>
    `export default { policy: ${JSON.stringify(definition(id).policy)}, createAdapter() { return { run: async () => ({}) }; } };`;
  await writeFile(modulePath, make("first"));
  await writeFile(
    join(agentDir, "jobs-backends.json"),
    JSON.stringify({ schemaVersion: 1, modules: [modulePath] }),
  );
  const first = await loadBackendRegistry(agentDir, {});
  assert.ok(first.ids().includes("first"));
  await writeFile(modulePath, make("second"));
  const second = await loadBackendRegistry(agentDir, {});
  assert.ok(second.ids().includes("second"));
});

test("timeout overrides above the tool maximum are rejected", async (t) => {
  const root = await fixture(t);
  const agentDir = join(root, "agent");
  await mkdir(agentDir);
  await writeFile(
    join(agentDir, "jobs-backends.json"),
    JSON.stringify({
      schemaVersion: 1,
      overrides: { codex: { timeouts: { defaultMs: 2000, maxMs: 4000000 } } },
    }),
  );
  const registry = await loadBackendRegistry(agentDir, {});
  assert.ok(registry.errors.some((error) => /timeout/i.test(error)));
  assert.equal(registry.get("codex").policy.timeouts.maxMs, 3600000);
});

test("workspace-writing modules must declare a write gate", async () => {
  const { BackendRegistry } = await import("../src/registry.ts");
  assert.throws(
    () => new BackendRegistry([definition("ungated", { workspaceWrite: true })]),
    /writeGate/,
  );
  const registry = new BackendRegistry([
    definition("gated", {
      workspaceWrite: true,
      writeGate: { supported: () => false, message: () => "not validated" },
    }),
  ]);
  assert.equal(registry.get("gated").policy.writeGate.supported("1.0.0"), false);
});
