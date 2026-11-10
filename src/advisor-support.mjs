import {
  lstat,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const providers = ["grok", "claude", "codex", "antigravity", "gemini"];
const bubblewrap = "/usr/bin/bwrap";
const seatbelt = "/usr/bin/sandbox-exec";
const darwin = process.platform === "darwin";
const agySettings = JSON.stringify({
  toolPermission: "request-review",
  agentMode: "",
  permissions: {
    allow: ["read_url(*)"],
    deny: [
      "read_file(*)",
      "write_file(*)",
      "command(*)",
      "mcp(*)",
      "execute_url(*)",
    ],
  },
});

// A selection is spliced into argv, so it may never look like a flag or a path.
const selectionToken = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,79}$/;

export function checkSelection(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !selectionToken.test(value)) {
    throw new Error(
      `Invalid advisor selection: ${field} must be an identifier (letters, digits, . _ : @ / + -), not a flag or path.`,
    );
  }
  return value;
}

export function command(provider, promptFile, selection = {}) {
  const model = checkSelection(selection.model, "model");
  const reasoning = checkSelection(selection.reasoning, "reasoning");
  const modelArgs = model ? ["--model", model] : [];
  const reasoningArgs = reasoning ? ["--reasoning-effort", reasoning] : [];
  const workspace = selection.mode === "workspace";
  const write = workspace && selection.write === true;
  const readRoots = selection.readRoots ?? [];
  const writeRoots = write ? (selection.writeRoots ?? []) : [];
  const claudeTools = [
    "WebSearch",
    "WebFetch",
    ...(workspace ? ["Read", "Glob", "Grep"] : []),
    ...(write ? ["Bash", "Edit", "Write"] : []),
  ].join(",");
  switch (provider) {
    case "grok":
      return [
        "--prompt-file",
        promptFile,
        "--output-format",
        "json",
        "--permission-mode",
        "dontAsk",
        "--sandbox",
        "off",
        "--leader-socket",
        join(dirname(promptFile), "leader.sock"),
        "--tools",
        [
          "web_search",
          "web_fetch",
          "x_search",
          "XSearch",
          ...(workspace ? ["read_file", "list_dir", "grep"] : []),
          ...(write
            ? ["run_terminal_cmd", "search_replace", "write_file"]
            : []),
        ].join(","),
        ...[
          "MCPTool",
          ...(!workspace ? ["Read", "Grep"] : []),
          ...(!write ? ["Bash", "Edit", "Write"] : []),
        ].flatMap((tool) => ["--deny", tool]),
        ...[
          "WebSearch",
          "WebFetch",
          ...(workspace ? ["Read", "Grep"] : []),
          ...(write ? ["Bash", "Edit", "Write"] : []),
        ].flatMap((tool) => ["--allow", tool]),
        ...modelArgs,
        ...reasoningArgs,
        "--no-subagents",
        "--max-turns",
        workspace ? "40" : "8",
      ];
    case "claude":
      return [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "dontAsk",
        "--safe-mode",
        "--tools",
        claudeTools,
        "--allowedTools",
        claudeTools,
        ...readRoots.flatMap((root) => ["--add-dir", root]),
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        ...modelArgs,
        ...(reasoning ? ["--effort", reasoning] : []),
        "--no-session-persistence",
        "--permission-prompts",
        "none",
      ];
    case "codex":
      return [
        "exec",
        "--json",
        ...(model ? ["-m", model] : []),
        ...(reasoning ? ["-c", `model_reasoning_effort="${reasoning}"`] : []),
        "--sandbox",
        // The entire CLI already runs inside the required outer sandbox. macOS
        // cannot nest Codex seatbelt; this is an explicit external-sandbox profile,
        // never a retry/fallback. The outer profile enforces read/write roots.
        workspace ? "danger-full-access" : "read-only",
        ...writeRoots.flatMap((root) => ["--add-dir", root]),
        "--ignore-user-config",
        ...(!workspace ? ["--disable", "shell_tool"] : []),
        "--disable",
        "hooks",
        "--disable",
        "multi_agent",
        "--disable",
        "apps",
        "-c",
        'web_search="live"',
        "-c",
        'approval_policy="never"',
        "--ephemeral",
        "--skip-git-repo-check",
        "--color",
        "never",
        "-",
      ];
    case "antigravity":
    case "gemini":
      return [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        workspace
          ? JSON.stringify({
              toolPermission: "request-review",
              agentMode: "",
              permissions: {
                allow: [
                  "read_url(*)",
                  ...readRoots.map((root) => `read_file(${root})`),
                  ...writeRoots.map((root) => `write_file(${root})`),
                  ...(write ? ["command(*)"] : []),
                ],
                deny: [
                  "mcp(*)",
                  "execute_url(*)",
                  ...(!write ? ["write_file(*)", "command(*)"] : []),
                ],
              },
            })
          : agySettings,
        ...readRoots.flatMap((root) => ["--add-dir", root]),
        "--disable-slash-commands",
        ...modelArgs,
        ...(reasoning ? ["--effort", reasoning] : []),
      ];
    default:
      throw new Error("Provider disabled");
  }
}

async function optionalStat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

/** @param {import('node:fs').Stats | undefined} info @param {'state' | 'ipc'} kind */
export function validateSandboxDirectory(info, kind) {
  if (!info) return false;
  if (kind === "ipc" && info.isSymbolicLink())
    throw new Error("Sandbox setup failed: Codex ipc must not be a symlink.");
  if (!info.isDirectory())
    throw new Error(
      kind === "ipc"
        ? "Sandbox setup failed: Codex ipc must be a directory."
        : "Sandbox setup failed: provider state and .config paths must be real directories.",
    );
  return true;
}

// macOS ships no bubblewrap. A seatbelt profile keeps the same promise: the host
// filesystem stays readable. Writes are confined to private run/temp/state paths
// and explicit workspace roots. Namespace isolation is Linux-only.
function seatbeltPlan(provider, cwd, env, workspace) {
  const literal = (path) =>
    `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const stateName = {
    grok: ".grok",
    claude: ".claude",
    codex: ".codex",
    antigravity: ".gemini",
    gemini: ".gemini",
  }[provider];
  const home = resolve(env.HOME);
  // Linux overlays these paths so writes vanish; seatbelt cannot overlay, so the
  // provider keeps its real state directory and those writes persist.
  const writable = [
    cwd,
    env.TMPDIR,
    join(home, stateName),
    join(home, ".config"),
  ].filter((path) => typeof path === "string" && isAbsolute(path));
  const lines = ["(version 1)", "(allow default)", "(deny file-write*)"];
  for (const path of [
    ...writable,
    "/private/tmp",
    "/private/var/folders",
    "/dev",
  ]) {
    const exclusions = (workspace.readRoots ?? [])
      .map((root) => `(require-not (subpath ${literal(root)}))`)
      .join(" ");
    lines.push(
      `(allow file-write* (require-all (subpath ${literal(path)}) ${exclusions}))`,
    );
  }
  for (const root of workspace.writeRoots ?? [])
    lines.push(`(allow file-write* (subpath ${literal(root)}))`);
  lines.push(`(allow file-write* (literal ${literal("/dev/null")}))`);
  return { runner: seatbelt, args: ["-p", lines.join("\n")], statusFd: false };
}

// Host writes are limited to private scratch and explicitly authorized workspace roots.
async function sandboxArgs(provider, cwd, env, workspace) {
  if (typeof env.HOME !== "string" || !isAbsolute(env.HOME)) {
    throw new Error("Sandbox setup failed: HOME must be an absolute path.");
  }
  const stateRoot = resolve(env.HOME);
  const stateName = {
    grok: ".grok",
    claude: ".claude",
    codex: ".codex",
    antigravity: ".gemini",
    gemini: ".gemini",
  }[provider];
  const stateDir = join(stateRoot, stateName);
  const args = [
    "--json-status-fd",
    "3",
    "--die-with-parent",
    "--unshare-user",
    "--disable-userns",
    "--unshare-pid",
    "--unshare-ipc",
    "--ro-bind",
    "/",
    "/",
  ];
  for (const path of [stateDir, join(stateRoot, ".config")]) {
    if (validateSandboxDirectory(await optionalStat(path), "state"))
      args.push("--overlay-src", path, "--tmp-overlay", path);
  }
  const ipc = join(stateRoot, ".codex", "ipc");
  if (validateSandboxDirectory(await optionalStat(ipc), "ipc"))
    args.push("--tmpfs", ipc);
  for (const path of [
    join(stateRoot, ".cache", "ibus"),
    "/var/snap/cups/common/run",
  ]) {
    const info = await optionalStat(path);
    if (!info) continue;
    if (!info.isDirectory())
      throw new Error(
        "Sandbox setup failed: host socket paths must be real directories.",
      );
    args.push("--tmpfs", path);
  }
  args.push("--tmpfs", "/tmp", "--tmpfs", "/run");
  const resolv = await optionalStat("/etc/resolv.conf");
  if (resolv?.isSymbolicLink()) {
    let target;
    try {
      target = await realpath("/etc/resolv.conf");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (target?.startsWith("/run/") && (await stat(target)).isFile()) {
      const components = dirname(target).split("/").filter(Boolean);
      let directory = "";
      for (const component of components) {
        directory += `/${component}`;
        if (directory !== "/run") args.push("--dir", directory);
      }
      args.push("--ro-bind", target, target);
    }
  }
  for (const root of [...(workspace.readRoots ?? [])].sort(
    (a, b) => a.length - b.length,
  ))
    args.push("--ro-bind", root, root);
  for (const root of workspace.writeRoots ?? [])
    args.push("--bind", root, root);
  args.push(
    "--bind",
    cwd,
    cwd,
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--chdir",
    workspace.cwd ?? cwd,
    "--",
  );
  return { runner: bubblewrap, args, statusFd: true };
}

export function sandboxPlan(provider, cwd, env, workspace = {}) {
  if (darwin) return seatbeltPlan(provider, cwd, env, workspace);
  return sandboxArgs(provider, cwd, env, workspace);
}

// Never return raw stderr or diagnostic JSON: it can contain auth URLs/tokens.
export function diagnostic(raw) {
  if (
    /unauthorized|authentication|not logged|login|api.?key|oauth|401/i.test(raw)
  )
    return "Authentication failed or required; check this CLI separately.";
  if (/rate.limit|429|quota/i.test(raw))
    return "Provider rate limit or quota exceeded.";
  if (
    /unknown|unrecognized|unexpected argument|invalid.*(flag|option)/i.test(raw)
  )
    return "CLI flags/configuration rejected; installed version may be incompatible.";
  if (/permission|denied|sandbox/i.test(raw))
    return "Permission or sandbox restriction rejected the operation.";
  return "CLI reported an error (raw diagnostics withheld to avoid exposing credentials).";
}

export function parseResponse(provider, raw) {
  let value;
  try {
    value = ["codex", "antigravity", "gemini"].includes(provider)
      ? raw
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : JSON.parse(raw);
  } catch {
    throw new Error("Invalid or incomplete JSON output; no response accepted.");
  }
  if (provider === "antigravity" || provider === "gemini") {
    const result = value.filter((e) => e?.event === "result").at(-1)?.result;
    if (!result || typeof result !== "object")
      throw new Error("Antigravity stream ended without a result event.");
    if (result.status !== "SUCCESS" || result.error) {
      throw new Error(
        `Antigravity did not complete successfully. ${diagnostic(JSON.stringify(result))}`,
      );
    }
    if (typeof result.response !== "string" || !result.response.trim())
      throw new Error("Antigravity returned no final assistant text.");
    return result.response;
  }
  if (provider === "codex") {
    if (value.some((e) => e.type === "turn.failed" || e.type === "error"))
      throw new Error(diagnostic(raw));
    if (!value.some((e) => e.type === "turn.completed"))
      throw new Error("Codex stream ended without turn.completed.");
    const messages = value.filter(
      (e) => e.type === "item.completed" && e.item?.type === "agent_message",
    );
    const text = messages.at(-1)?.item.text;
    if (typeof text !== "string" || !text.trim())
      throw new Error("Codex returned no final assistant text.");
    return text;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Unexpected JSON response shape.");
  if (
    value.is_error ||
    value.type === "error" ||
    value.error ||
    (value.subtype && value.subtype !== "success")
  ) {
    throw new Error(diagnostic(raw));
  }
  if (provider === "grok" && value.stopReason !== "end_turn")
    throw new Error(
      "Grok did not finish normally (missing or non-end_turn stopReason).",
    );
  const text = provider === "grok" ? value.text : value.result;
  if (typeof text !== "string" || !text.trim())
    throw new Error("CLI returned no assistant text.");
  return text;
}

export function redact(text, env) {
  for (const [key, value] of Object.entries(env)) {
    if (
      /token|secret|password|api.?key|authorization/i.test(key) &&
      typeof value === "string" &&
      value.length >= 6
    ) {
      text = text.split(value).join("[REDACTED]");
    }
  }
  return text
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk-|xai-)[A-Za-z0-9_-]{12,}/g, "[REDACTED]");
}

/**
 * A quoted job id (`"a-abc"`) makes every lookup miss, because the log path becomes
 * `"a-abc".log`. Strip the wrapping quotes and whitespace instead of failing.
 */
export function normalizeJobId(value) {
  if (!value) return undefined;
  const trimmed = String(value)
    .trim()
    .replace(/^[\s"'`]+/, "")
    .replace(/[\s"'`]+$/, "")
    .trim();
  return trimmed || undefined;
}

/**
 * Fall back to the first non-empty line of the context when no question was given.
 * The question is the job label, so a context-only call would otherwise have nothing to
 * name the job after. Returns an empty string when there is no usable line.
 */
export function deriveQuestion(context) {
  const line =
    String(context ?? "")
      .split("\n")
      .map((value) => value.trim())
      .find((value) => value.length > 0) ?? "";
  return line.slice(0, 400);
}

/** Asked when the caller omits providers: two different vendors, both usually installed. */
export const DEFAULT_PROVIDERS = ["codex", "claude"];
/** Below this, a timeout is almost certainly seconds written as milliseconds. Noted, not fatal. */
export const MIN_SENSIBLE_TIMEOUT = 60_000;

/** Validate a model or effort choice: one identifier, or a map keyed by provider. */
export function validateSelectionFields(value, field, knownProviders) {
  if (value === undefined) return;
  let entries;
  if (typeof value === "string") entries = [[field, value]];
  else if (value && typeof value === "object" && !Array.isArray(value))
    entries = Object.entries(value);
  else
    throw new Error(
      `${field} must be a string or an object keyed by provider.`,
    );
  const known = new Set(knownProviders);
  for (const [key, item] of entries) {
    if (typeof value !== "string" && !known.has(key)) {
      throw new Error(
        `${field} names an unknown provider "${key}"; use grok, claude, codex or antigravity.`,
      );
    }
    if (typeof item !== "string" || !selectionToken.test(item)) {
      throw new Error(
        `${field} for ${key} must be an identifier (letters, digits, . _ : @ / + -), not a flag or path.`,
      );
    }
  }
}

/**
 * Fill in what a caller usually forgets, and report it, instead of rejecting the call.
 * Only a call with neither a question nor a usable context line fails.
 */
export function prepareStart(params) {
  validateSelectionFields(params.model, "model", providers);
  validateSelectionFields(params.reasoning, "reasoning", providers);
  const notes = [];
  const asked = (params.question ?? "").trim();
  const question = asked || deriveQuestion(params.context);
  if (!question)
    throw new Error(
      "ask and start need a question. Pass question, or pass context whose first line can serve as one.",
    );
  if (!asked)
    notes.push(
      "question was empty, so the first line of context was used as the question.",
    );
  const listed = (params.providers ?? [])
    .map((value) => String(value).trim())
    .filter(Boolean);
  const selected = listed.length
    ? [...new Set(listed)]
    : [...DEFAULT_PROVIDERS];
  if (!listed.length)
    notes.push(
      `providers was empty, so ${selected.join(" and ")} were asked. Pass providers explicitly to choose.`,
    );
  const unknown = selected.filter((value) => !providers.includes(value));
  if (unknown.length)
    throw new Error(
      `Unknown provider ${unknown.join(", ")}; use grok, claude, codex or antigravity.`,
    );
  if (selected.length > 4) throw new Error("At most four providers.");
  if (selected.includes("gemini") && selected.includes("antigravity"))
    throw new Error(
      "gemini and antigravity name the same advisor; choose only one.",
    );
  if (
    typeof params.timeoutMs === "number" &&
    params.timeoutMs < MIN_SENSIBLE_TIMEOUT
  ) {
    notes.push(
      `timeoutMs ${params.timeoutMs} is milliseconds, which is ${(params.timeoutMs / 1000).toFixed(1)} s. A research question needs 300000.`,
    );
  }
  return { question, providers: selected, notes };
}

/** A short block appended to a result, so a repaired call is visible and never silent. */
export function notesBlock(notes) {
  return notes && notes.length ? `\n\nNote: ${notes.join(" ")}` : "";
}
