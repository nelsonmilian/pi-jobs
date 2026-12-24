# Jobs

Run bounded background work through Pi, Codex, Claude Code, Grok, or Antigravity from a Pi Roam session, using one `jobs` tool, with live UI for tracking every job. Each backend keeps its native authentication and agent tools; the shared runtime handles execution deadlines, cancellation, workspace ownership, reports, and completion pointers.

## What it adds

- **The jobs tool** (namespace `nmilian__jobs__tools`, behind code mode): one tool, `jobs`, with `action` `start`, `status`, `log`, `wait`, `stop`, `diff`, `prune`, `backends`, `agents` or `agent`.
- **Persistent agents**: a named native session of one CLI backend, bound to a workspace, with a standing role. `jobs {action:"agent", …}` defines or resets one, `action:"agents"` lists them, and `start` with `agent:"<name>"` sends a turn — an ordinary job that resumes the agent's session (`--resume`, `exec resume`, `--conversation`, `--session-id`). Records live in Pi's agent folder (`~/.pi/agent`, or `PI_CODING_AGENT_DIR` when set) under `jobs/agents/<name>.json`, shared by Pi and Pi Roam; the page's `JobsAgents` remote serves them live with turn state for a UI. It is given through the jobs tools thing in effect (`nmilian.jobs.tools`, one of the agent tools, seeded in Pi), with one switch and `manage` for the kind's own tools.
- **A Jobs pane** (side entry in a session's area, opened from the "+" menu): the session's jobs listed with status, backends, elapsed time, cost and unread marks; the selected job's task, runs, progress, results, workspace changes, notes, paths, Stop, Clear (for a settled job) and its action log. **Clear stopped** removes every cancelled or interrupted job from the session's board; stored files stay for `prune`.
- **A job's own session tab**: one tab beside the conversation that follows the job last opened (from the Jobs pane, a tool card, or a finished job's card — jobs don't open tabs on their own), named by its task, with its live action log (followed while it runs), runs, results, workspace changes, Stop, Clear (once settled) and Refresh.
- **A Jobs group in the left sidebar** (the coding rail): the open session's jobs, running ones first, then ones with unread results, each row opening the job's own tab; its heading shows `Jobs · N` (running count) and unread results, and a press opens the Jobs pane.
- **Tool cards** in the transcript: each `jobs` call names its action and job or task, shows its output in the step, and links a job to its session tab.
- **A prompt section** listing settled jobs whose results this session has not read yet.

## For agents

`nmilian__jobs__tools__jobs`:

```ts
const started = await tools.nmilian__jobs__tools__jobs({
  action: "start",
  task: "Summarize the failing tests in test/ and propose fixes",
  backends: ["pi"],
  refs: ["src/"],
});
const done = await tools.nmilian__jobs__tools__jobs({
  action: "wait",
  jobId: started.jobId,
  waitTimeoutMs: 60000,
});
return done.text;
```

A settled job with unread results sends a completion pointer to the session's main agent as a follow-up message from the Jobs plugin, drawn as a completion card in the transcript (unless the job asked `notify: "none"`, or its result was already read). Actions: `backends` lists executor capabilities; `start` submits a task (`task`, optional `context`, `refs`, `write`, `writeRoots`, `mode`, `model`, `reasoning`, `backends`, `fallbacks`, `cwd`, `timeoutMs`, `idleTimeoutMs`, `budgetUsd`, `maxSteps`, `notify`, `tags`, `env`, `dependsOn`, `worktree`/`branch`, `format`/`resultSchema`, `waitTimeoutMs`); `status` lists jobs or reads one (`jobId`); `log` reads a job's log (`since`, `maxBytes`, or `query`); `wait` waits for a job (`waitTimeoutMs`, default 20000); `diff` lists workspace changes; `stop` stops a job; `prune` deletes stored files of settled, read jobs. Jobs run on This device in the conversation's working folder (or `cwd`), kept by the server's jobs host so they survive a worker reload and are visible to every page viewing the session.
