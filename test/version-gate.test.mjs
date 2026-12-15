import test from "node:test";
import assert from "node:assert/strict";
import {
  TESTED_WRITE_VERSIONS,
  UNTESTED_WRITE_ENV,
  WRITE_VERSION_CAPS,
  writeVersionSupported,
} from "../src/adapters.ts";

// Writes are admitted from the validated floor up to the cap, exclusive. These
// cases pin the boundaries, because the range is what decides whether a job can
// edit a workspace on a CLI build this package has not run against.

test("every backend has a floor below its cap", () => {
  for (const backend of Object.keys(TESTED_WRITE_VERSIONS)) {
    const floor = TESTED_WRITE_VERSIONS[backend];
    const cap = WRITE_VERSION_CAPS[backend];
    assert.match(floor, /^\d+\.\d+\.\d+$/, `${backend} floor`);
    assert.match(cap, /^\d+\.\d+\.\d+$/, `${backend} cap`);
    assert.equal(
      writeVersionSupported(backend, cap),
      false,
      `${backend} cap ${cap} must stay out of range until validated`,
    );
    assert.equal(writeVersionSupported(backend, floor), true, `${backend} floor`);
  }
});

test("the current validated CLI releases are admitted", () => {
  assert.equal(writeVersionSupported("pi", "1.5.2"), true);
  assert.equal(writeVersionSupported("codex", "codex-cli 0.177.4"), true);
  assert.equal(writeVersionSupported("claude", "2.1.347 (Claude Code)"), true);
  assert.equal(
    writeVersionSupported("grok", "grok 1.0.77 (50ca579fa996) [stable]"),
    true,
  );
  assert.equal(writeVersionSupported("antigravity", "1.5.31"), true);
});

test("the floor is inclusive and the cap is exclusive", () => {
  assert.equal(writeVersionSupported("claude", TESTED_WRITE_VERSIONS.claude), true);
  assert.equal(writeVersionSupported("claude", "2.99.99"), true);
  assert.equal(writeVersionSupported("claude", "3.0.0"), false);
  assert.equal(writeVersionSupported("pi", "1.99.0"), true);
  assert.equal(writeVersionSupported("pi", "2.0.0"), false);
  // Codex ships 0.x, so its cap stays on the next untested minor series.
  assert.equal(writeVersionSupported("codex", "0.168.0"), true);
  assert.equal(writeVersionSupported("codex", "0.177.4"), true);
  assert.equal(writeVersionSupported("codex", "0.177.9"), true);
  assert.equal(writeVersionSupported("codex", "0.178.0"), false);
});

test("a build older than the floor is refused", () => {
  assert.equal(writeVersionSupported("claude", "2.1.318"), false);
  assert.equal(writeVersionSupported("grok", "1.0.69"), false);
  assert.equal(writeVersionSupported("codex", "0.166.9"), false);
});

test("an unparseable version fails closed", () => {
  for (const version of ["", "unknown", "nightly", "0.167", undefined, null])
    assert.equal(
      writeVersionSupported("codex", version),
      false,
      `refuses ${JSON.stringify(version)}`,
    );
});

test("the version triple is read from prefixed CLI text", () => {
  assert.equal(writeVersionSupported("codex", "codex-cli 0.167.0 (beta)"), true);
  assert.equal(writeVersionSupported("antigravity", "v1.4.12"), true);
  assert.equal(writeVersionSupported("grok", "grok 1.0.70 (abc123) [stable]"), true);
});

test("an unknown backend is refused", () => {
  assert.equal(writeVersionSupported("opencode", "1.0.0"), false);
});

test("the escape hatch is named, not guessed", () => {
  assert.equal(UNTESTED_WRITE_ENV, "PI_JOBS_UNTESTED_WRITE");
});
