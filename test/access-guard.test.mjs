import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { prepareCLI } from "../src/adapters.ts";

const base = {
  runId: "access-guard",
  cwd: tmpdir(),
  prompt: "unused by the arg builder",
  timeoutMs: 5000,
};

test("a research spec that asks for write is refused, not downgraded", async () => {
  await assert.rejects(
    () =>
      prepareCLI({
        ...base,
        backend: "pi",
        mode: "research",
        write: true,
      }),
    /only a workspace run may write/,
    "the pair the type system forbids still fails for a JavaScript caller",
  );
  await assert.rejects(
    () => prepareCLI({ ...base, backend: "claude", write: true }),
    /only a workspace run may write/,
    "a missing mode cannot carry a write request",
  );
});

test("a workspace run picks pi tools by write intent", async () => {
  const writable = await prepareCLI({
    ...base,
    backend: "pi",
    mode: "workspace",
    write: true,
  });
  assert.ok(
    writable.plan.args.includes("read,bash,edit,write,grep,find,ls"),
    "a writable workspace run gets edit tools",
  );
  const readOnly = await prepareCLI({
    ...base,
    backend: "pi",
    mode: "workspace",
    write: false,
  });
  assert.ok(
    readOnly.plan.args.includes("read,grep,find,ls"),
    "a read-only workspace run keeps read tools only",
  );
});

test("a research run has no write field and stays read-only", async () => {
  const prepared = await prepareCLI({
    ...base,
    backend: "pi",
    mode: "research",
  });
  assert.ok(prepared.plan.args.includes("read,grep,find,ls"));
  assert.ok(!prepared.plan.args.includes("read,bash,edit,write,grep,find,ls"));
});
