import test from "node:test";
import assert from "node:assert/strict";
import {
  TESTED_WRITE_VERSIONS,
  writeVersionSupported,
} from "../src/adapters.ts";

// The write gate refuses every CLI version that was not validated by a direct
// run. These cases pin the exact-equality semantics, because ">= tested" would
// silently admit untested releases to workspace editing.

test("every advertised backend names a tested write version", () => {
  for (const backend of ["pi", "codex", "claude", "grok", "antigravity"])
    assert.match(
      TESTED_WRITE_VERSIONS[backend],
      /^\d+\.\d+\.\d+$/,
      `${backend} needs an exact tested version`,
    );
});

test("the tested version is accepted", () => {
  for (const [backend, version] of Object.entries(TESTED_WRITE_VERSIONS))
    assert.equal(writeVersionSupported(backend, version), true, backend);
});

test("a newer installed CLI is refused, not assumed compatible", () => {
  // Pi 1.5.2 hosts the extension while child writes were validated on 1.5.0.
  assert.equal(writeVersionSupported("pi", "1.5.2"), false);
  assert.equal(writeVersionSupported("pi", "1.6.0"), false);
  assert.equal(writeVersionSupported("codex", "0.168.0"), false);
  assert.equal(writeVersionSupported("claude", "2.2.0"), false);
});

test("an older CLI is refused", () => {
  assert.equal(writeVersionSupported("claude", "2.1.318"), false);
  assert.equal(writeVersionSupported("grok", "1.0.69"), false);
});

test("an unparseable version fails closed", () => {
  for (const version of ["", "unknown", "nightly", "0.167", undefined, null])
    assert.equal(
      writeVersionSupported("codex", version),
      false,
      `refuses ${JSON.stringify(version)}`,
    );
});

test("the tested triple is found inside prefixed CLI text", () => {
  assert.equal(writeVersionSupported("codex", "codex-cli 0.167.0 (beta)"), true);
  assert.equal(writeVersionSupported("antigravity", "v1.4.12"), true);
});
