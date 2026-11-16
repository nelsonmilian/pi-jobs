import test from "node:test";
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";

// Resolution level, not load level: these cases read the package manifest the way
// Pi does when a configured source becomes resource paths. Whether a path reaches
// the prompt is covered in extension.test.mjs.
const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const GIT_SOURCE = "git:github.com/nelsonmilian/pi-jobs";
const GIT_PATH = join("git", "github.com", "nelsonmilian", "pi-jobs");

/** Materialise a package copy at `rel` inside a throwaway agent dir. */
async function scaffold(agentDir, rel, { withSkillsField = true } = {}) {
  const dest = join(agentDir, rel);
  await mkdir(dest, { recursive: true });
  const pkg = JSON.parse(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  );
  if (withSkillsField) pkg.pi.skills = ["./skills"];
  else delete pkg.pi.skills;
  await writeFile(join(dest, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  await cp(join(packageRoot, "index.ts"), join(dest, "index.ts"));
  await cp(join(packageRoot, "skills"), join(dest, "skills"), { recursive: true });
  return dest;
}

async function resolveResources(t, { packages, agentDir, root }) {
  const manager = new DefaultPackageManager({
    cwd: agentDir,
    agentDir,
    settingsManager: SettingsManager.inMemory({ packages }),
  });
  const resolved = await manager.resolve();
  assert.deepEqual(resolved.installFailures ?? [], []);
  const pick = (list) =>
    list
      .filter((r) => r.path.startsWith(root))
      .map((r) => ({
        path: r.path.slice(root.length + 1),
        enabled: r.enabled,
      }));
  return {
    extensions: pick(resolved.extensions),
    skills: pick(resolved.skills),
  };
}

test("the manifest declares both the extension and the bundled skill", async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-jobs-pkg-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  await scaffold(agentDir, GIT_PATH);
  const resolved = await resolveResources(t, {
    packages: [GIT_SOURCE],
    agentDir,
    root: join(agentDir, GIT_PATH),
  });
  assert.deepEqual(resolved.extensions, [{ path: "index.ts", enabled: true }]);
  assert.deepEqual(resolved.skills, [
    { path: join("skills", "jobs", "SKILL.md"), enabled: true },
  ]);
});

test("a settings filter disables the skill and keeps the tool", async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-jobs-pkg-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  await scaffold(agentDir, GIT_PATH);
  const resolved = await resolveResources(t, {
    packages: [{ source: GIT_SOURCE, skills: [] }],
    agentDir,
    root: join(agentDir, GIT_PATH),
  });
  assert.deepEqual(resolved.extensions, [{ path: "index.ts", enabled: true }]);
  assert.deepEqual(resolved.skills, [
    { path: join("skills", "jobs", "SKILL.md"), enabled: false },
  ]);
});

test("a manifest without pi.skills resolves no skill for a git source", async (t) => {
  // Regression guard: the runtime skillPaths route is gone, so the declaration
  // in package.json is the only thing that ships the skill to an installed copy.
  const agentDir = await mkdtemp(join(tmpdir(), "pi-jobs-pkg-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  await scaffold(agentDir, GIT_PATH, { withSkillsField: false });
  const resolved = await resolveResources(t, {
    packages: [GIT_SOURCE],
    agentDir,
    root: join(agentDir, GIT_PATH),
  });
  assert.deepEqual(resolved.extensions, [{ path: "index.ts", enabled: true }]);
  assert.deepEqual(resolved.skills, []);
});

test("a local path install resolves the extension and the skill", async (t) => {
  // The development loop: pi install <working tree> must behave like a package.
  const srcRoot = await mkdtemp(join(tmpdir(), "pi-jobs-src-"));
  const agentDir = await mkdtemp(join(tmpdir(), "pi-jobs-pkg-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  t.after(() => rm(srcRoot, { recursive: true, force: true }));
  const root = await scaffold(srcRoot, "pi-jobs");
  const resolved = await resolveResources(t, { packages: [root], agentDir, root });
  assert.deepEqual(resolved.extensions, [{ path: "index.ts", enabled: true }]);
  assert.deepEqual(resolved.skills, [
    { path: join("skills", "jobs", "SKILL.md"), enabled: true },
  ]);
});
