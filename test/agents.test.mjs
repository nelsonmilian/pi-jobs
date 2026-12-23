import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AgentStore, isValidAgentName, isValidSessionId } from "../src/agents.ts";
import { agentDir } from "../roam/paths.ts";
import { normalizeRequest } from "../src/backends.ts";
import { prepareCLI } from "../src/adapters.ts";
import { JobRuntime } from "../src/runtime.ts";

const fixture = async (t) => {
  const root = await mkdtemp(join(tmpdir(), "jobs-agents-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
};

const definition = (name, extra = {}) => ({
  schemaVersion: 1,
  name,
  backend: "claude",
  workspace: "/tmp/project",
  created: 1,
  updated: 1,
  turns: 0,
  ...extra,
});

test("agent names and session ids keep to a safe shape", () => {
  assert.equal(isValidAgentName("gemini"), true);
  assert.equal(isValidAgentName("claude-review-2"), true);
  assert.equal(isValidAgentName("Bad Name"), false);
  assert.equal(isValidAgentName("../escape"), false);
  assert.equal(isValidAgentName(""), false);
  assert.equal(isValidSessionId("0f5a6b2e-4a41-4b7c-9a5e-3d0f8f6c1a2b"), true);
  assert.equal(isValidSessionId("thread_abc.1:2"), true);
  assert.equal(isValidSessionId("has space"), false);
  assert.equal(isValidSessionId("-leading-dash"), false);
});

test("the agent store saves, lists, reads and removes agents", async (t) => {
  const root = await fixture(t);
  const store = new AgentStore(root);
  assert.deepEqual(store.list(), []);
  assert.equal(store.get("gemini"), undefined);

  store.save(definition("gemini", { backend: "antigravity", role: "Owns item 4." }));
  store.save(definition("claude"));
  assert.deepEqual(
    store.list().map((record) => record.name),
    ["claude", "gemini"],
  );
  assert.equal(store.get("gemini").role, "Owns item 4.");
  assert.equal(store.get("gemini").backend, "antigravity");

  // A malformed or misnamed file is not an agent.
  await writeFile(join(root, "jobs", "agents", "broken.json"), "{not json");
  await writeFile(join(root, "jobs", "agents", "other.json"), JSON.stringify(definition("renamed")));
  assert.deepEqual(
    store.list().map((record) => record.name),
    ["claude", "gemini"],
  );

  assert.equal(store.remove("gemini"), true);
  assert.equal(store.remove("gemini"), false);
  assert.deepEqual(store.list().map((record) => record.name), ["claude"]);
});

test("a turn is exclusive while its owner lives, and settling it records the session id", async (t) => {
  const root = await fixture(t);
  const store = new AgentStore(root);
  store.save(definition("claude"));
  const turn = { jobId: "j-one", pid: process.pid, ownerBirth: "", startedAt: 1 };
  const { birthIdentity } = await import("../src/process.ts");
  turn.ownerBirth = birthIdentity(process.pid);

  store.beginTurn("claude", turn);
  assert.equal(store.busy(store.get("claude")), true);
  assert.throws(() => store.beginTurn("claude", { ...turn, jobId: "j-two" }), /agent_busy/);
  assert.throws(() => store.beginTurn("missing", turn), /Unknown agent/);

  // A dead owner's turn is stale and can be reclaimed.
  store.save({ ...store.get("claude"), activeTurn: { ...turn, pid: 2147483646, ownerBirth: "gone" } });
  assert.equal(store.busy(store.get("claude")), false);
  store.beginTurn("claude", { ...turn, jobId: "j-three" });

  // Another job's settlement leaves the active turn alone.
  store.endTurn("claude", { jobId: "j-other", status: "completed", at: 2 });
  assert.equal(store.get("claude").activeTurn.jobId, "j-three");

  const settled = store.endTurn("claude", {
    jobId: "j-three",
    status: "completed",
    sessionId: "0f5a6b2e-4a41-4b7c-9a5e-3d0f8f6c1a2b",
    at: 3,
  });
  assert.equal(settled.activeTurn, undefined);
  assert.equal(settled.sessionId, "0f5a6b2e-4a41-4b7c-9a5e-3d0f8f6c1a2b");
  assert.equal(settled.turns, 1);
  assert.deepEqual(settled.lastTurn, { jobId: "j-three", status: "completed", at: 3 });
  assert.equal(store.busy(store.get("claude")), false);
});

test("resuming a session passes each backend's resume flag and keeps the session on disk", async (t) => {
  const cwd = await fixture(t);
  const spec = (backend, extra = {}) => ({
    runId: "resume",
    backend,
    mode: "workspace",
    cwd,
    prompt: "continue",
    write: false,
    timeoutMs: 1000,
    ...extra,
  });
  const argsOf = async (s) => (await prepareCLI(s)).plan.args;

  // Default one-shot runs stay ephemeral.
  assert.ok((await argsOf(spec("pi"))).includes("--no-session"));
  assert.ok((await argsOf(spec("codex"))).includes("--ephemeral"));
  assert.ok((await argsOf(spec("claude"))).includes("--no-session-persistence"));

  // A resume id continues the native session.
  const pi = await argsOf(spec("pi", { resume: "sess-1" }));
  assert.ok(!pi.includes("--no-session"));
  assert.equal(pi[pi.indexOf("--session-id") + 1], "sess-1");

  const codex = await argsOf(spec("codex", { resume: "thread-1" }));
  assert.deepEqual(codex.slice(0, 3), ["exec", "resume", "thread-1"]);
  assert.ok(!codex.includes("--ephemeral"));
  assert.ok(!codex.includes("--sandbox"));
  assert.ok(codex.includes('sandbox_mode="read-only"'));
  assert.equal(codex.at(-1), "-");

  const claude = await argsOf(spec("claude", { resume: "sess-1" }));
  assert.ok(!claude.includes("--no-session-persistence"));
  assert.equal(claude[claude.indexOf("--resume") + 1], "sess-1");

  const grok = await argsOf(spec("grok", { resume: "sess-1" }));
  assert.equal(grok[grok.indexOf("--resume") + 1], "sess-1");

  const agy = await argsOf(spec("antigravity", { resume: "conv-1" }));
  assert.equal(agy[agy.indexOf("--conversation") + 1], "conv-1");

  // A first turn of an agent persists its new session without a resume id.
  assert.ok(!(await argsOf(spec("pi", { persistSession: true }))).includes("--no-session"));
  assert.ok(!(await argsOf(spec("codex", { persistSession: true }))).includes("--ephemeral"));
  assert.ok(!(await argsOf(spec("claude", { persistSession: true }))).includes("--no-session-persistence"));
});

test("an agent turn is one backend, no fallbacks, and a safe session id", () => {
  const cwd = "/tmp";
  const base = { task: "work", cwd, backends: ["claude"], agent: "claude", resume: "sess-1", persistSession: true };
  const request = normalizeRequest(base);
  assert.equal(request.agent, "claude");
  assert.equal(request.resume, "sess-1");
  assert.equal(request.persistSession, true);
  assert.throws(() => normalizeRequest({ ...base, agent: "Bad Name" }), /Invalid agent name/);
  assert.throws(() => normalizeRequest({ ...base, backends: ["claude", "pi"] }), /exactly one backend/);
  assert.throws(() => normalizeRequest({ ...base, fallbacks: ["pi"] }), /fallback/);
  assert.throws(() => normalizeRequest({ ...base, resume: "bad id" }), /Invalid resume session id/);
});

test("the runtime hands the resume id to the adapter and marks the job with its agent", async (t) => {
  const root = await fixture(t);
  let seen;
  const runtime = new JobRuntime({
    root,
    sessionId: "test",
    adapters: {
      claude: {
        run: async (spec) => {
          seen = spec;
          return {
            outcome: "succeeded",
            text: "continued",
            usage: { completeness: "unknown" },
            cleanupConfirmed: true,
            nativeId: "sess-2",
          };
        },
      },
    },
  });
  t.after(() => runtime.shutdown());
  const job = runtime.submit({
    task: "next step",
    cwd: root,
    mode: "workspace",
    backends: ["claude"],
    agent: "claude",
    resume: "sess-1",
    persistSession: true,
    notify: "none",
  });
  assert.equal(job.agent, "claude");
  const settled = await runtime.wait(job.id, 5000);
  assert.equal(settled.phase, "settled");
  assert.equal(seen.resume, "sess-1");
  assert.equal(seen.persistSession, true);
  assert.match(seen.prompt, /persistent agent/);
  assert.equal(settled.results[0].nativeId, "sess-2");
});

test("the agent directory follows PI_CODING_AGENT_DIR and defaults to ~/.pi/agent", () => {
  assert.equal(agentDir({}), join(homedir(), ".pi", "agent"));
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: "/srv/pi-agent" }), "/srv/pi-agent");
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: "~" }), homedir());
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: "~/agent" }), join(homedir(), "agent"));
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: "relative/dir" }), resolve("relative/dir"));
  assert.equal(agentDir(), process.env.PI_CODING_AGENT_DIR ? agentDir(process.env) : join(homedir(), ".pi", "agent"));
});
