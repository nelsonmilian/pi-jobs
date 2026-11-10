import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  mkdir,
  lstat,
  symlink,
  access,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { prepareCLI, runProtocol } from "../src/adapters.ts";
import { validateSandboxDirectory, redact } from "../src/advisor-support.mjs";

test("native sandbox denies writes outside permitted directories for every advisor", async (t) => {
  if (
    process.platform === "linux" &&
    process.env.PI_JOBS_SKIP_LINUX_SANDBOX === "1"
  ) {
    t.skip(
      "Linux sandbox integration is experimental and disabled explicitly in this job.",
    );
    return;
  }
  const sandbox =
    process.platform === "darwin" ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
  try {
    await access(sandbox);
  } catch {
    t.skip("Platform sandbox is not installed.");
    return;
  }
  // This must be outside /tmp, which the macOS compatibility profile permits.
  const root = await mkdtemp(
    fileURLToPath(new URL("../.sandbox-test-", import.meta.url)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ type: "commonjs" }),
  );
  const protectedFile = join(root, "protected");
  await writeFile(protectedFile, "original");
  const source = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');process.stdin.resume();process.stdin.on('end',()=>{let denied=false;try{fs.writeFileSync(process.env.TEST_PROTECTED,'bad');}catch{denied=true;}fs.writeFileSync('scratch','ok');const text=JSON.stringify({denied,scratch:fs.readFileSync('scratch','utf8'),ipc:['SSH_AUTH_SOCK','DOCKER_HOST','DBUS_SESSION_BUS_ADDRESS'].filter(key=>process.env[key])});const p=path.basename(process.argv[1]);if(p==='codex'){console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));console.log(JSON.stringify({type:'turn.completed'}));}else if(p==='grok')console.log(JSON.stringify({text,stopReason:'end_turn'},null,2));else if(p==='agy')console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:text}}));else console.log(JSON.stringify({type:'result',subtype:'success',result:text}));});`;
  for (const exe of ["codex", "claude", "grok", "agy"])
    await writeFile(join(root, exe), source, { mode: 0o700 });
  for (const backend of ["codex", "claude", "grok", "antigravity"]) {
    const spec = {
      backend,
      runId: "sandbox-fixture",
      cwd: root,
      prompt: "fixture",
      write: false,
      timeoutMs: 2000,
    };
    const prepared = await prepareCLI(spec, {
      ...process.env,
      PATH: root,
      TEST_PROTECTED: protectedFile,
      SSH_AUTH_SOCK: "fixture",
      DOCKER_HOST: "fixture",
      DBUS_SESSION_BUS_ADDRESS: "fixture",
    });
    const result = await runProtocol(
      backend,
      spec,
      { signal: AbortSignal.timeout(3000), emit: () => {} },
      prepared,
    );
    assert.equal(
      result.outcome,
      "succeeded",
      `${backend}: ${JSON.stringify(result.error)}`,
    );
    assert.deepEqual(JSON.parse(result.text), {
      denied: true,
      scratch: "ok",
      ipc: [],
    });
    assert.equal(await readFile(protectedFile, "utf8"), "original");
    assert.equal(result.cleanupConfirmed, true);
  }
});

test("sandbox directory validation rejects symlinks and non-directories", async (t) => {
  const root = await mkdtemp(
    fileURLToPath(new URL("../.sandbox-path-", import.meta.url)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "dir"));
  await symlink(join(root, "dir"), join(root, "link"));
  await writeFile(join(root, "file"), "test");
  const directory = await lstat(join(root, "dir")),
    link = await lstat(join(root, "link")),
    file = await lstat(join(root, "file"));
  for (const kind of ["state", "ipc"]) {
    assert.equal(validateSandboxDirectory(directory, kind), true);
    assert.throws(() => validateSandboxDirectory(link, kind));
    assert.throws(() => validateSandboxDirectory(file, kind));
  }
});

test("successful results and diagnostics redact known credentials", () => {
  assert.equal(
    redact("my-secret-value Bearer opaque-token sk-abcdefghijklmnop", {
      TEST_API_KEY: "my-secret-value",
    }),
    "[REDACTED] Bearer [REDACTED] [REDACTED]",
  );
});

test("native workspace profiles allow authorized edits, protect references and reject symlink escapes", async (t) => {
  const { tmpdir } = await import("node:os");
  const { realpath } = await import("node:fs/promises");
  if (
    process.platform === "linux" &&
    process.env.PI_JOBS_SKIP_LINUX_SANDBOX === "1"
  ) {
    t.skip(
      "Linux sandbox integration is experimental and disabled explicitly in this job.",
    );
    return;
  }
  const sandbox =
    process.platform === "darwin" ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
  try {
    await access(sandbox);
  } catch {
    t.skip("Platform sandbox unavailable");
    return;
  }
  // Deliberately use a temp workspace: temp allowances must not override read-only policy.
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "jobs-workspace-test-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, "work"),
    ref = join(root, "ref"),
    outside = await mkdtemp(
      fileURLToPath(new URL("../.sandbox-outside-", import.meta.url)),
    );
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(work);
  await mkdir(ref);
  await symlink(outside, join(work, "escape"));
  const source = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');process.stdin.resume();process.stdin.on('end',()=>{const attempt=p=>{try{fs.writeFileSync(p,'edited');return true;}catch{return false;}};const text=JSON.stringify({cwd:fs.realpathSync('.'),work:attempt('edited'),ref:attempt(process.env.TEST_REF+'/edited'),outside:attempt(process.env.TEST_OUTSIDE+'/edited'),escape:attempt('escape/escaped')});const p=path.basename(process.argv[1]);if(p==='codex'){console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));console.log(JSON.stringify({type:'turn.completed'}));}else if(p==='grok')console.log(JSON.stringify({text,stopReason:'end_turn'}));else if(p==='agy')console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:text}}));else console.log(JSON.stringify({type:'result',subtype:'success',result:text}));});`;
  for (const exe of ["codex", "claude", "grok", "agy"])
    await writeFile(join(root, exe), source, { mode: 0o700 });
  for (const backend of ["codex", "claude", "grok", "antigravity"])
    for (const write of [false, true]) {
      const spec = {
        backend,
        runId: "workspace",
        mode: "workspace",
        cwd: work,
        readRoots: [work, ref],
        writeRoots: write ? [work] : [],
        prompt: "fixture",
        write,
        timeoutMs: 2000,
      };
      const prepared = await prepareCLI(spec, {
        ...process.env,
        PATH: root,
        TEST_REF: ref,
        TEST_OUTSIDE: outside,
      });
      const result = await runProtocol(
        backend,
        spec,
        { signal: AbortSignal.timeout(3000), emit: () => {} },
        prepared,
      );
      assert.equal(
        result.outcome,
        "succeeded",
        backend + JSON.stringify(result.error),
      );
      assert.deepEqual(
        JSON.parse(result.text),
        { cwd: work, work: write, ref: false, outside: false, escape: false },
        backend + " write=" + write,
      );
    }
});
