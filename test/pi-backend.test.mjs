import test from "node:test";
import assert from "node:assert/strict";

test("Pi is exposed as a standalone backend definition", async () => {
  const { piDefinition, piPolicy, createPiAdapter } = await import(
    "../src/backends/pi.ts"
  );
  assert.equal(piDefinition.policy, piPolicy);
  assert.equal(piDefinition.policy.id, "pi");
  assert.equal(typeof piDefinition.createAdapter, "function");
  const adapter = createPiAdapter({ PI_JOBS_PI_EXTENSIONS: "[]" });
  assert.equal(typeof adapter.probe, "function");
  assert.equal(typeof adapter.run, "function");
});

test("a configured module can register a Pi-based backend through jobs-backends.json", async (t) => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { loadBackendRegistry } = await import("../src/registry.ts");
  const { normalizeRequest } = await import("../src/backends.ts");
  const root = await mkdtemp(join(tmpdir(), "pi-jobs-pi-module-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const bin = join(root, "bin");
  await mkdir(agentDir);
  await mkdir(bin);
  const modulePath = join(root, "pi-proof.mjs");
  const api = new URL("../src/backend-api.ts", import.meta.url).href;
  await writeFile(
    modulePath,
    `import { piPolicy, createPiAdapter } from ${JSON.stringify(api)};
export default {
  policy: { ...piPolicy, id: "pi-proof", label: "Pi Proof", aliases: [] },
  createAdapter: createPiAdapter,
};`,
  );
  await writeFile(
    join(agentDir, "jobs-backends.json"),
    JSON.stringify({ schemaVersion: 1, modules: [modulePath] }),
  );
  const flags =
    "--mode --no-session --no-extensions --no-context-files --no-skills --no-prompt-templates --no-mcp --offline --tools --thinking";
  const pi = join(bin, "pi");
  await writeFile(
    pi,
    `#!/bin/sh\ncase "$1" in\n  --version) echo "pi 9.9.9";;\n  *) echo "usage ${flags}";;\nesac\n`,
  );
  const { chmodSync } = await import("node:fs");
  chmodSync(pi, 0o755);
  const registry = await loadBackendRegistry(agentDir, {});
  assert.deepEqual(registry.errors, []);
  assert.ok(registry.ids().includes("pi-proof"));
  const request = normalizeRequest(
    { task: "test", cwd: root, backends: ["pi-proof"] },
    registry,
  );
  assert.equal(request.mode, "workspace");
  const profile = await registry
    .createAdapters({ ...process.env, PATH: `${bin}:${process.env.PATH}` })
    ["pi-proof"].probe();
  assert.match(profile.version, /9\.9\.9/);
});
