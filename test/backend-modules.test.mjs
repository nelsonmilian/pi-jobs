import test from "node:test";
import assert from "node:assert/strict";

for (const id of ["codex", "claude", "grok", "antigravity"]) {
  test(`${id} is exposed as a standalone backend definition`, async () => {
    const module = await import(`../src/backends/${id}.ts`);
    const definition = module[`${id}Definition`];
    const policy = module[`${id}Policy`];
    assert.ok(definition, `${id}Definition export`);
    assert.equal(definition.policy, policy);
    assert.equal(policy.id, id);
    assert.equal(typeof definition.createAdapter, "function");
    const adapter = definition.createAdapter({});
    assert.equal(typeof adapter.probe, "function");
    assert.equal(typeof adapter.run, "function");
  });
}

test("createNativeAdapter accepts custom backends and uses their write gate", async () => {
  const { createNativeAdapter } = await import("../src/backends/native.ts");
  let supported = false;
  const adapter = createNativeAdapter({
    backend: "custom-cli",
    env: {},
    probe: async () => ({
      backend: "custom-cli",
      version: "1.2.3",
      executable: "custom-cli",
      capabilities: {
        progress: "events",
        cancellation: "terminate-only",
        modelSelection: true,
        effortSelection: true,
        steer: false,
        resume: false,
      },
    }),
    prepare: async () => ({
      plan: {
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        cwd: process.cwd(),
      },
      input: "",
      cleanup: async () => {},
    }),
    protocol: () => ({
      initialize: async () => {},
      receive: () => {},
    }),
    writeGate: {
      supported: () => supported,
      message: () => "custom version is not validated",
    },
  });
  const controller = new AbortController();
  const spec = {
    backend: "custom-cli",
    runId: "custom",
    mode: "workspace",
    cwd: process.cwd(),
    prompt: "test",
    write: true,
    timeoutMs: 1000,
  };
  const run = () =>
    adapter.run(spec, {
      signal: controller.signal,
      emit: () => {},
    });
  const blocked = await run();
  assert.equal(blocked.error?.code, "unsupported_cli_version");
  assert.match(blocked.error.message, /not validated/);
  supported = true;
  const admitted = await run();
  assert.notEqual(admitted.error?.code, "unsupported_cli_version");
});
