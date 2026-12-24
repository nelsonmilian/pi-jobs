import { join, resolve } from "node:path";
import { Type } from "typebox";
import {
  defineTool,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Box, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import { JobRuntime } from "./runtime.ts";
import { resolveBackends } from "./backends.ts";
import { loadBackendRegistry } from "./registry.ts";
import {
  changesText,
  completionPointer,
  jobCardLines,
  plain,
  report,
  sidebarLines,
  statusColor,
  summary,
  unreadResults,
} from "./presentation.ts";
import type { BackendPolicy, JobSnapshot } from "./types.ts";

const Selection = Type.Union([
  Type.String({ maxLength: 160 }),
  Type.Record(Type.String(), Type.String({ maxLength: 160 })),
]);
const Common = {
  name: Type.Optional(Type.String({ maxLength: 32 })),
  context: Type.Optional(Type.String({ maxLength: 48000 })),
  model: Type.Optional(Selection),
  reasoning: Type.Optional(Selection),
  notify: Type.Optional(
    Type.Union(
      [
        Type.Literal("brief"),
        Type.Literal("full"),
        Type.Literal("none"),
        Type.Literal("on-failure"),
      ],
      {
        description:
          "brief sends a short completion pointer. on-failure notifies only when the job does not complete successfully. full is a deprecated alias. none stays silent.",
      },
    ),
  ),
  jobId: Type.Optional(Type.String({ maxLength: 80 })),
  since: Type.Optional(Type.Integer({ minimum: 0 })),
  maxChars: Type.Optional(Type.Integer({ minimum: 200, maximum: 60000 })),
  maxBytes: Type.Optional(Type.Integer({ minimum: 500, maximum: 60000 })),
  query: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        "Case-insensitive substring to search in a job action log when action is log.",
    }),
  ),
  waitTimeoutMs: Type.Optional(
    Type.Integer({
      minimum: 100,
      maximum: 3600000,
      description:
        "start: optionally wait inline this long; omitted returns immediately. wait: default 20000. Does not change execution deadlines.",
    }),
  ),
};
const createParameters = (backendIds: readonly string[]) => {
  const backendIdSchema = backendIds.length
    ? Type.Union(backendIds.map((id) => Type.Literal(id)))
    : Type.Never();
  return Type.Object({
  ...Common,
  mode: Type.Optional(
    Type.Union([Type.Literal("workspace"), Type.Literal("research")], {
      description:
        "workspace: local read tools; write:true enables edits for one backend. research: native web tools only, task/context. Defaults to workspace for Pi or workspace inputs, otherwise research.",
    }),
  ),
  action: Type.Optional(
    Type.Union([
      Type.Literal("backends"),
      Type.Literal("start"),
      Type.Literal("status"),
      Type.Literal("log"),
      Type.Literal("wait"),
      Type.Literal("stop"),
      Type.Literal("diff"),
      Type.Literal("prune"),
    ]),
  ),
  task: Type.Optional(Type.String({ minLength: 1, maxLength: 16000 })),
  cwd: Type.Optional(
    Type.String({
      maxLength: 500,
      description:
        "Working directory for this job, absolute or relative to the conversation folder. Defaults to the conversation folder.",
    }),
  ),
  tags: Type.Optional(
    Type.Array(Type.String({ maxLength: 32 }), {
      maxItems: 8,
      description: "Free-form labels for grouping and filtering in the Jobs pane.",
    }),
  ),
  dependsOn: Type.Optional(
    Type.Array(Type.String({ maxLength: 80 }), {
      maxItems: 8,
      description:
        "Job ids that must settle successfully before this job starts. Their results are included as context.",
    }),
  ),
  budgetUsd: Type.Optional(
    Type.Number({
      minimum: 0.0001,
      maximum: 10000,
      description: "Stop the job when its live cost reaches this many USD.",
    }),
  ),
  maxSteps: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 1000,
      description: "Stop the job when its tool/status steps reach this count.",
    }),
  ),
  idleTimeoutMs: Type.Optional(
    Type.Integer({
      minimum: 100,
      maximum: 3600000,
      description: "Stop a run that produces no progress for this many milliseconds.",
    }),
  ),
  env: Type.Optional(
    Type.Record(Type.String(), Type.String({ maxLength: 8192 }), {
      description:
        "Extra environment variables for the job's CLI process. Never stored in the job record.",
    }),
  ),
  worktree: Type.Optional(
    Type.Boolean({
      default: false,
      description:
        "Run this workspace write job in a fresh git worktree on a new branch. Changes are kept for review.",
    }),
  ),
  branch: Type.Optional(
    Type.String({
      maxLength: 80,
      description: "Branch name for worktree; implies worktree:true.",
    }),
  ),
  fallbacks: Type.Optional(
    Type.Array(Type.String({ maxLength: 32 }), {
      maxItems: 5,
      description: "Backends tried sequentially if every primary backend fails.",
    }),
  ),
  format: Type.Optional(
    Type.Union([Type.Literal("text"), Type.Literal("json")], {
      description:
        "Ask for JSON output and validate it against resultSchema (default schema: any object).",
    }),
  ),
  resultSchema: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description:
        "JSON Schema object the final result must validate against; implies format:json.",
    }),
  ),
  refs: Type.Optional(
    Type.Array(Type.String({ maxLength: 500 }), { maxItems: 24 }),
  ),
  write: Type.Optional(Type.Boolean({ default: false })),
  writeRoots: Type.Optional(
    Type.Array(Type.String({ maxLength: 500 }), {
      maxItems: 8,
      description:
        "Additional roots this job may edit; refs alone do not grant write access.",
    }),
  ),
  transcript: Type.Optional(Type.Boolean({ default: false })),
  detach: Type.Optional(
    Type.Boolean({ description: "Must be false. Jobs are session-owned." }),
  ),
  timeoutMs: Type.Optional(
    Type.Integer({
      minimum: 100,
      maximum: 3600000,
      description:
        "Per-run execution deadline: default 600000, maximum 3600000. Independent of waitTimeoutMs.",
    }),
  ),
  backends: Type.Optional(
    Type.Array(
      backendIdSchema,
      {
        minItems: 1,
        maxItems: 5,
        uniqueItems: true,
        description:
          "Execution backends, default [pi]. Native CLIs keep their own authentication and web and workspace tools. Pi uses its configured model providers and workspace tools.",
      },
    ),
  ),
});
};
type BackendDetail = Omit<BackendPolicy, "validateModel" | "writeGate">;
const backendDetail = (policy: BackendPolicy): BackendDetail => {
  const { validateModel: _validateModel, writeGate: _writeGate, ...detail } = policy;
  return detail;
};
const toolResult = (
  text: string,
  job?: JobSnapshot,
  backends?: readonly BackendDetail[],
) => ({
  content: [{ type: "text" as const, text }],
  details: { ...(job ? { job } : {}), ...(backends ? { backends } : {}) },
});

const JOBS_COMPLETION_MESSAGE = "jobs-completion";
const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const argsAction = (args: unknown): string =>
  typeof recordOf(args)?.action === "string"
    ? (recordOf(args)!.action as string)
    : "start";
const callSummary = (args: unknown): string => {
  const record = recordOf(args) ?? {};
  const action =
    typeof record.action === "string" ? record.action : "start";
  if (action === "backends") return "backends";
  const parts = [action];
  const target =
    typeof record.jobId === "string"
      ? record.jobId
      : typeof record.task === "string"
        ? record.task.split("\n")[0]
        : "";
  if (target) parts.push(plain(target).slice(0, 90));
  if (typeof record.mode === "string") parts.push(record.mode);
  if (Array.isArray(record.backends)) {
    const backends = record.backends.filter(
      (backend): backend is string => typeof backend === "string",
    );
    if (backends.length) parts.push(backends.join("+"));
  }
  if (record.write === true) parts.push("write");
  if (typeof record.query === "string")
    parts.push(`query:${plain(record.query).slice(0, 60)}`);
  return parts.join(" · ");
};
const textFromContent = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter(
            (part): part is { type: "text"; text: string } =>
              typeof part === "object" &&
              part !== null &&
              "type" in part &&
              part.type === "text" &&
              "text" in part &&
              typeof part.text === "string",
          )
          .map((part) => part.text)
          .join("\n")
      : "";
const jobFromDetails = (details: unknown): JobSnapshot | undefined => {
  const record = recordOf(details);
  const job = recordOf(record?.job);
  if (
    !job ||
    typeof job.id !== "string" ||
    typeof job.task !== "string" ||
    typeof job.phase !== "string" ||
    typeof job.status !== "string" ||
    !Array.isArray(job.backends) ||
    !Array.isArray(job.results) ||
    !Array.isArray(job.roots) ||
    !Array.isArray(job.notes) ||
    !recordOf(job.runs) ||
    typeof job.logPath !== "string" ||
    typeof job.reportPath !== "string"
  )
    return undefined;
  return job as unknown as JobSnapshot;
};
const cardText = (
  job: JobSnapshot,
  expanded: boolean,
  theme: { fg(color: string, text: string): string },
): string =>
  jobCardLines(job, { expanded })
    .map((line) => theme.fg(line.tone, line.text))
    .join("\n");

/** Pad a line to the panel width so its background covers the full row. */
export const padTo = (text: string, width: number) =>
  text + " ".repeat(Math.max(0, width - visibleWidth(text)));

/** Sole registration surface. Runtime state is scoped to the host session, never module-global. */
export default async function registerJobs(pi: ExtensionAPI) {
  const registry = await loadBackendRegistry(getAgentDir());
  const Parameters = createParameters(registry.ids());
  let runtime: JobRuntime | undefined,
    context: ExtensionContext | undefined,
    tick: ReturnType<typeof setInterval> | undefined;
  let sessionId = "",
    generation = 0,
    stopping: Promise<void> = Promise.resolve();
  // The sidebar is one overlay per session, toggled instead of reopened.
  let sideHandle: OverlayHandle | undefined,
    sideTui: TUI | undefined,
    accepting = true;
  const renderBoard = () => {
    if (!context?.hasUI || !runtime) return;
    const rows = runtime
      .ownedSnapshots()
      .filter(
        (job) =>
          job.sessionId === sessionId &&
          (job.phase !== "settled" ||
            unreadResults(job).length > 0 ||
            job.notification.state === "failed"),
      );
    const limit = context.ui.getToolsExpanded() ? 10 : 4;
    context.ui.setWidget(
      "jobs",
      rows.length
        ? [
            "Background jobs · /jobs side",
            ...rows.slice(0, limit).map((job) => summary(job, { live: true })),
            ...(rows.length > limit ? [`+${rows.length - limit} more`] : []),
          ]
        : undefined,
    );
  };
  const ensure = (ctx: ExtensionContext) => {
    if (!accepting) throw Error("This session is closed.");
    context = ctx;
    const current = ctx.sessionManager.getSessionId();
    if (runtime && sessionId === current) return runtime;
    if (runtime)
      throw Error(
        "Session transition is still shutting down its previous jobs.",
      );
    sessionId = current;
    const epoch = generation;
    runtime = new JobRuntime({
      root: getAgentDir(),
      sessionId,
      adapters: registry.createAdapters(),
      registry,
      onChange: renderBoard,
      notify: (job) => {
        if (
          epoch !== generation ||
          ctx.sessionManager.getSessionId() !== job.sessionId
        )
          throw Error("Session changed.");
        pi.sendMessage(
          {
            customType: JOBS_COMPLETION_MESSAGE,
            content: completionPointer(job),
            display: true,
            details: { job },
          },
          { deliverAs: "followUp", triggerTurn: true },
        );
      },
    });
    if (!tick) {
      tick = setInterval(renderBoard, 1000);
      tick.unref?.();
    }
    return runtime;
  };
  pi.registerTool(
    defineTool({
      name: "jobs",
      label: "Jobs",
      executionMode: "parallel",
      description:
        "Submit and manage bounded background jobs through Pi or native CLIs. start takes one task and optional context; backends defaults to [pi] and may fan out to several executors. Pi uses its configured provider authentication and models (provider/model). Native backends codex, claude, grok and antigravity use their own CLI authentication and native tools in research or workspace mode. Workspace jobs can read refs and edit with write:true. Writes require exactly one primary backend; read-only jobs can fan out; fallbacks run sequentially if primaries fail. research mode is native web tools only. model/reasoning can be a string or a map keyed by backend. Limits: timeoutMs, idleTimeoutMs, budgetUsd, maxSteps. Optional tags, cwd, env, dependsOn, worktree/branch, format/resultSchema. start returns immediately unless waitTimeoutMs is supplied. status, log, wait, stop, diff and prune work for every backend. Aborting a wait leaves execution running. All jobs belong to this session. Use action backends to inspect executor capabilities. Verify returned claims and workspace changes.",
      promptSnippet:
        "Run background jobs with Pi or native CLIs: start, status, log, wait, stop, diff, prune, backends.",
      promptGuidelines: [
        "Before starting delegated work with jobs, read the bundled jobs skill listed in available skills for backend/model selection, workspace permissions, and result collection.",
      ],
      parameters: Parameters,
      async execute(_id, params, signal, onUpdate, ctx) {
        const epoch = generation;
        await stopping;
        if (epoch !== generation)
          throw Error("Session changed before this call could be admitted.");
        const owner = ensure(ctx),
          action = params.action ?? "start";
        const selected = params.backends
          ? resolveBackends(params.backends, registry)
          : undefined;
        if (action === "backends") {
          const entries = registry
            .catalog()
            .filter((backend) => !selected || selected.includes(backend.id));
          const warnings = registry.errors.length
            ? `\nConfig warnings:\n${registry.errors.map((error) => `- ${error}`).join("\n")}`
            : "";
          return toolResult(
            entries
              .map(
                (backend) =>
                  `${backend.id}: ${backend.auth}. ${backend.tools}. Interface: ${backend.interface}. Model: ${backend.model}.`,
              )
              .join("\n") +
              "\nCapabilities describe configured policy; login availability is checked by each backend when it runs." +
              warnings,
            undefined,
            entries.map(backendDetail),
          );
        }
        let jobId = params.jobId;
        if (action === "start") {
          const job = owner.submit({
            cwd: params.cwd ? resolve(ctx.cwd, params.cwd) : ctx.cwd,
            task: params.task ?? "",
            backends: selected,
            mode: params.mode,
            name: params.name,
            context: params.context,
            refs: params.refs,
            model: params.model,
            reasoning: params.reasoning,
            write: params.write,
            writeRoots: params.writeRoots,
            transcriptPath: params.transcript
              ? ctx.sessionManager.getSessionFile()
              : undefined,
            detach: params.detach,
            timeoutMs: params.timeoutMs,
            idleTimeoutMs: params.idleTimeoutMs,
            budgetUsd: params.budgetUsd,
            maxSteps: params.maxSteps,
            notify: params.notify,
            fallbacks: params.fallbacks,
            tags: params.tags,
            dependsOn: params.dependsOn,
            env: params.env,
            worktree: params.worktree,
            branch: params.branch,
            format: params.format,
            resultSchema: params.resultSchema,
          });
          jobId = job.id;
          if (params.waitTimeoutMs === undefined)
            return toolResult(
              `${summary(job)}\nPreparation runs in the background. Collect with jobs {"action":"wait","jobId":"${job.id}"}.\n${job.notes.join("\n")}`,
              job,
            );
        }
        if (action === "status") {
          if (!jobId)
            return toolResult(
              owner
                .list()
                .filter(
                  (job) =>
                    !selected ||
                    job.backends.some((backend) => selected.includes(backend)),
                )
                .map((job) => summary(job))
                .join("\n") || "No jobs.",
            );
          const job = owner.snapshot(jobId);
          const seen = report(job, params.maxChars, { unreadFirst: true });
          // The text was just handed over, so it counts as read the same way `wait`
          // counts it. Otherwise a status read still earns a completion pointer.
          owner.acknowledge(job.id, seen.returnedIds);
          return toolResult(seen.text, job);
        }
        if (action === "prune") {
          const removed = owner.prune(jobId);
          return toolResult(
            removed.length
              ? `Pruned ${removed.length} job${removed.length === 1 ? "" : "s"}: ${removed.join(", ")}`
              : "No settled jobs to prune.",
          );
        }
        if (!jobId) throw Error(`${action} requires jobId.`);
        const current = owner.snapshot(jobId);
        if (action === "stop") {
          const job = owner.stop(current.id);
          return toolResult(summary(job), job);
        }
        if (action === "diff") {
          return toolResult(
            `${summary(current)}\n${changesText(current)}`,
            current,
          );
        }
        if (action === "log") {
          if (params.query !== undefined) {
            const result = owner.store.searchLog(
              current,
              params.query,
              params.maxChars ?? 8000,
            );
            return toolResult(
              `${summary(current)}\n${plain(result.text)}`,
              current,
            );
          }
          const result = owner.store.log(
            current,
            params.since,
            params.maxBytes ?? params.maxChars,
          );
          return toolResult(
            `${summary(current)}\n${plain(result.text)}\nnext: ${result.next} (byte offset); size: ${result.size}`,
            current,
          );
        }
        const unsubscribe = owner.subscribe(current.id, () =>
          onUpdate?.(
            toolResult(
              summary(owner.snapshot(current.id)),
              owner.snapshot(current.id),
            ),
          ),
        );
        try {
          const job = await owner.wait(
            current.id,
            params.waitTimeoutMs ?? 20000,
            signal,
          );
          const rendered = report(job, params.maxChars, { unreadFirst: true });
          owner.acknowledge(job.id, rendered.returnedIds);
          return toolResult(rendered.text, job);
        } finally {
          unsubscribe();
        }
      },
    }),
  );
  pi.registerToolRenderer((name, next) => {
    if (name !== "jobs") return next();
    return {
      renderCall: (args, theme) =>
        new Text(
          theme.fg("toolTitle", `${name} ${callSummary(args)}`),
          0,
          0,
        ),
      renderResult: (result, options, theme, context) => {
        const text = textFromContent(result.content);
        const action = argsAction(context.args);
        const job = jobFromDetails(result.details);
        if (!job) {
          const shown = action === "backends" || options.expanded ? text : (text.split("\n")[0] ?? name);
          return new Text(theme.fg("text", shown), 0, 0);
        }
        const card = cardText(job, options.expanded, theme);
        if (action === "log" || options.expanded) {
          const body = text.trim();
          if (body)
            return new Text(
              `${card}\n${theme.fg(action === "log" ? "text" : "dim", body)}`,
              0,
              0,
            );
        }
        return new Text(card, 0, 0);
      },
    };
  });
  pi.registerMessageRenderer(
    JOBS_COMPLETION_MESSAGE,
    (message, options, theme) => {
      const job = jobFromDetails(message.details);
      const box = new Box(options.outputPad, 1, (text) =>
        theme.bg("customMessageBg", text),
      );
      const body = job
        ? cardText(job, options.expanded, theme)
        : theme.fg("text", textFromContent(message.content));
      box.addChild(new Text(body, 0, 0));
      return box;
    },
  );
  /**
   * Persistent right-hand board. It never takes the keyboard and never reports
   * blocked status, so the prompt stays usable and the terminal sees no wait.
   * It covers the right columns instead of reflowing them, which is why it is
   * opt-in and needs a wide terminal.
   */
  const toggleSidebar = async (ctx: ExtensionContext) => {
    await stopping;
    ensure(ctx);
    if (sideHandle) {
      sideHandle.setHidden(!sideHandle.isHidden());
      sideTui?.requestRender();
      ctx.ui.notify(
        sideHandle.isHidden()
          ? "Jobs sidebar hidden. /jobs side shows it again."
          : "Jobs sidebar shown.",
        "info",
      );
      return;
    }
    if (!ctx.hasUI) {
      ctx.ui.notify("The jobs sidebar needs the interactive UI.", "info");
      return;
    }
    void ctx.ui.custom<void>((tui, theme, _keys) => {
      sideTui = tui;
      let hasActive = false;
      let lastIdleRefresh = 0;
      const refresh = setInterval(() => {
        if (sideHandle?.isHidden()) return;
        const now = Date.now();
        if (hasActive || now - lastIdleRefresh >= 1000) {
          lastIdleRefresh = now;
          tui.requestRender();
        }
      }, 150);
      refresh.unref?.();
      return {
        render(width: number) {
          const currentSession = ctx.sessionManager.getSessionId();
          const jobs = (runtime?.ownedSnapshots() ?? []).filter(
            (job) => job.sessionId === currentSession,
          );
          hasActive = jobs.some((job) => job.phase !== "settled");
          return sidebarLines(jobs, {
            frame: Math.floor(Date.now() / 150),
          }).map((line) =>
            theme.style(
              padTo(truncateToWidth(plain(line.text), width, "…"), width),
              {
                fg:
                  line.kind === "row"
                    ? statusColor(line.job)
                    : line.kind === "header"
                      ? "accent"
                      : "dim",
                bg: "customMessageBg",
                bold: line.kind === "header",
              },
            ),
          );
        },
        // A non-capturing overlay is skipped by input routing, so this never runs.
        handleInput() {},
        invalidate() {},
        dispose: () => {
          clearInterval(refresh);
          sideHandle = undefined;
          sideTui = undefined;
        },
      };
    },
    {
      overlay: true,
      overlayOptions: () => ({
        anchor: "right-center",
        width: "26%",
        minWidth: 30,
        maxHeight: "70%",
        margin: { right: 0 },
        nonCapturing: true,
        visible: (width: number) => width >= 140,
      }),
      onHandle: (handle) => {
        sideHandle = handle;
      },
    });
  };
  pi.registerCommand("jobs", {
    description: "Toggle the persistent jobs sidebar with /jobs side, or clear stopped jobs with /jobs clear.",
    handler: async (args, ctx) => {
      if (args.trim() === "side") {
        await toggleSidebar(ctx);
        return;
      }
      if (args.trim() === "clear") {
        await stopping;
        ensure(ctx);
        const currentSession = ctx.sessionManager.getSessionId();
        const stopped = (runtime?.ownedSnapshots() ?? []).filter(
          (job) =>
            job.sessionId === currentSession &&
            job.phase === "settled" &&
            (job.status === "cancelled" || job.status === "interrupted"),
        );
        for (const job of stopped) runtime?.dismiss(job.id);
        ctx.ui.notify(
          stopped.length
            ? `Cleared ${stopped.length} stopped job${stopped.length === 1 ? "" : "s"}.`
            : "No stopped jobs to clear.",
          "info",
        );
        return;
      }
      ctx.ui.notify(
        "Use /jobs side to toggle the persistent board, /jobs clear to remove stopped jobs, or the jobs tool for reports.",
        "info",
      );
    },
  });
  pi.on("session_start", async (_event, ctx) => {
    const epoch = generation;
    await stopping;
    if (epoch !== generation) return;
    accepting = true;
    ensure(ctx);
    renderBoard();
  });
  pi.on("session_shutdown", async () => {
    accepting = false;
    generation++;
    if (tick) clearInterval(tick);
    tick = undefined;
    const old = runtime;
    runtime = undefined;
    const oldContext = context;
    context = undefined;
    sessionId = "";
    stopping = old?.shutdown() ?? Promise.resolve();
    sideHandle?.hide();
    sideHandle = undefined;
    sideTui = undefined;
    try {
      oldContext?.ui.setWidget("jobs", undefined);
    } catch {
      /* A disposed UI must not prevent process cleanup. */
    }
    await stopping;
  });
}
