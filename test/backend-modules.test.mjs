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
