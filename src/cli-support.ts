import { dirname, join } from "node:path";
import type { BuiltinBackend } from "./types.ts";

type Provider = BuiltinBackend | "gemini";

export interface CommandSelection {
  model?: string | undefined;
  reasoning?: string | undefined;
  mode?: "research" | "workspace" | undefined;
  write?: boolean | undefined;
  readRoots?: string[] | undefined;
  writeRoots?: string[] | undefined;
}

const agySettings = JSON.stringify({
  toolPermission: "request-review",
  enableTerminalSandbox: true,
  agentMode: "",
  permissions: {
    allow: ["read_url(*)"],
    deny: [
      "read_file(*)",
      "write_file(*)",
      "command(*)",
      "unsandboxed(*)",
      "mcp(*)",
      "execute_url(*)",
    ],
  },
});

// A selection is spliced into argv, so it may never look like a flag or a path.
const selectionToken = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,79}$/;

export function checkSelection(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !selectionToken.test(value)) {
    throw new Error(
      `Invalid selection: ${field} must be an identifier (letters, digits, . _ : @ / + -), not a flag or path.`,
    );
  }
  return value;
}

/**
 * Grok tools removed from the default set. `--tools` is an allowlist that cannot name the X tools
 * (`x_user_search`, `x_semantic_search`, `x_keyword_search`, `x_thread_fetch`), so it removes them; the denylist
 * leaves them available alongside web_search, web_fetch, open_page and open_page_with_find.
 */
const GROK_ALWAYS_DENIED = [
  "kill_command_or_subagent",
  "get_command_or_subagent_output",
  "todo_write",
  "scheduler_create",
  "scheduler_delete",
  "scheduler_list",
  "monitor",
  "search_tool",
  "use_tool",
  "update_goal",
  "enter_plan_mode",
  "exit_plan_mode",
  "ask_user_question",
  "send_feedback",
  "image_gen",
  "image_edit",
  "image_to_video",
  "reference_to_video",
];

/** The comma-separated `--disallowed-tools` value for a run: everything the run may not use. */
export function grokDisallowedTools(workspace: boolean, write: boolean): string {
  return [
    ...GROK_ALWAYS_DENIED,
    ...(workspace ? [] : ["read_file", "list_dir", "grep"]),
    ...(write ? [] : ["run_terminal_cmd", "search_replace", "write"]),
  ].join(",");
}

export function command(
  provider: Provider,
  promptFile: string,
  selection: CommandSelection = {},
): string[] {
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
  const fileRules = writeRoots.flatMap((root) =>
    ["Edit", "Write"].map((tool) => `${tool}(/${root}/**)`),
  );
  const readOnlyRoots = readRoots.filter(
    (root) => !writeRoots.some((w) => root === w || root.startsWith(w + "/")),
  );
  switch (provider) {
    case "grok":
      return [
        "--prompt-file",
        promptFile,
        "--output-format",
        "streaming-json",
        "--permission-mode",
        "dontAsk",
        "--sandbox",
        write ? "workspace" : "read-only",
        "--leader-socket",
        join(dirname(promptFile), "leader.sock"),
        "--disallowed-tools",
        grokDisallowedTools(workspace, write),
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
        [
          "WebSearch",
          "WebFetch",
          ...(workspace ? ["Read", "Glob", "Grep"] : []),
          ...fileRules,
        ].join(","),
        "--settings",
        JSON.stringify({
          sandbox: {
            enabled: true,
            failIfUnavailable: true,
            autoAllowBashIfSandboxed: true,
            allowUnsandboxedCommands: false,
            excludedCommands: [],
            filesystem: { allowWrite: writeRoots, denyWrite: readOnlyRoots },
          },
          permissions: {
            deny: readOnlyRoots.flatMap((root) =>
              ["Edit", "Write"].map((tool) => `${tool}(/${root}/**)`),
            ),
          },
        }),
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
        write ? "workspace-write" : "read-only",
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
      // Antigravity's terms permit calling the unmodified CLI in headless mode
      // from another harness. Keep using its supported stream-json interface;
      // never read its credentials or call the underlying model API directly.
      return [
        "--no-server",
        "--sandbox",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        workspace
          ? JSON.stringify({
              toolPermission: write ? "proceed-in-sandbox" : "request-review",
              enableTerminalSandbox: true,
              agentMode: "",
              permissions: {
                allow: [
                  "read_url(*)",
                  ...readRoots.map((root) => `read_file(${root})`),
                  ...writeRoots.map((root) => `write_file(${root})`),
                ],
                deny: [
                  ...readOnlyRoots.map((root) => `write_file(${root})`),
                  "unsandboxed(*)",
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

// Never return raw stderr or diagnostic JSON: it can contain auth URLs/tokens.
export function diagnostic(raw: string): string {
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

export function redact(text: string, env: NodeJS.ProcessEnv): string {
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
