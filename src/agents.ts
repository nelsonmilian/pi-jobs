// Persistent project agents: a named native session of one CLI backend, bound to a workspace, that the main agent
// sends turns to. A turn is an ordinary job whose run resumes the agent's session; this registry remembers the
// session id and the one turn in flight, under `<root>/jobs/agents/<name>.json` (shared by Pi and Pi Roam, so the
// same agent works from every session and from the Pi CLI). It never holds credentials.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { birthIdentity, pidAlive } from "./process.ts";
import { atomicJson } from "./store.ts";
import { isValidBackendId } from "./types.ts";

export const AGENT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const isValidAgentName = (value: unknown): value is string =>
  typeof value === "string" && AGENT_NAME_PATTERN.test(value);

/** A native session id an adapter reported (thread, conversation or session id); kept to a safe shape. */
export const isValidSessionId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

/** The turn an agent is running: its job and the process that owns that job. */
export interface AgentTurn {
  jobId: string;
  pid: number;
  ownerBirth: string;
  startedAt: number;
}

/** One persistent agent, as stored. */
export interface AgentRecord {
  schemaVersion: 1;
  name: string;
  backend: string;
  workspace: string;
  sessionId?: string;
  role?: string;
  model?: string;
  reasoning?: string;
  mode?: "workspace" | "research";
  write?: boolean;
  writeRoots?: string[];
  created: number;
  updated: number;
  lastUsed?: number;
  turns: number;
  lastTurn?: { jobId: string; status: string; at: number };
  activeTurn?: AgentTurn;
}

/** What defining an agent may set. */
export interface AgentDefinition {
  backend: string;
  workspace: string;
  role?: string;
  model?: string;
  reasoning?: string;
  mode?: "workspace" | "research";
  write?: boolean;
  writeRoots?: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function isTurn(value: unknown): value is AgentTurn {
  return (
    isRecord(value) &&
    typeof value.jobId === "string" &&
    typeof value.pid === "number" &&
    typeof value.ownerBirth === "string" &&
    typeof value.startedAt === "number"
  );
}

/** Whether `value` is a well-formed agent record (records read from disk are validated like job records). */
export function isAgentRecord(value: unknown): value is AgentRecord {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== 1) return false;
  if (!isValidAgentName(value.name)) return false;
  if (!isValidBackendId(value.backend)) return false;
  if (typeof value.workspace !== "string" || !value.workspace) return false;
  if (value.sessionId !== undefined && !isValidSessionId(value.sessionId)) return false;
  if (value.role !== undefined && typeof value.role !== "string") return false;
  if (value.model !== undefined && typeof value.model !== "string") return false;
  if (value.reasoning !== undefined && typeof value.reasoning !== "string") return false;
  if (value.mode !== undefined && value.mode !== "workspace" && value.mode !== "research") return false;
  if (value.write !== undefined && typeof value.write !== "boolean") return false;
  if (value.writeRoots !== undefined && !isStringArray(value.writeRoots)) return false;
  if (typeof value.created !== "number" || typeof value.updated !== "number") return false;
  if (value.lastUsed !== undefined && typeof value.lastUsed !== "number") return false;
  if (typeof value.turns !== "number") return false;
  if (value.lastTurn !== undefined) {
    const turn = value.lastTurn;
    if (
      !isRecord(turn) ||
      typeof turn.jobId !== "string" ||
      typeof turn.status !== "string" ||
      typeof turn.at !== "number"
    )
      return false;
  }
  if (value.activeTurn !== undefined && !isTurn(value.activeTurn)) return false;
  return true;
}

/** The agents directory under a jobs root (`~/.pi/agent`). */
export const agentsDirectory = (root: string): string => join(root, "jobs", "agents");

/** The persistent agents kept under a jobs root. Every read goes to disk: another process may own the turn. */
export class AgentStore {
  private readonly root: string;
  constructor(root: string) {
    this.root = root;
  }

  private directory(): string {
    const path = agentsDirectory(this.root);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    return path;
  }

  private file(name: string): string {
    if (!isValidAgentName(name)) throw Error("Invalid agent name.");
    return join(this.directory(), `${name}.json`);
  }

  /** Every valid agent, by name. Malformed records are skipped, never repaired. */
  list(): AgentRecord[] {
    const directory = this.directory();
    const records: AgentRecord[] = [];
    for (const entry of readdirSync(directory).sort()) {
      if (!entry.endsWith(".json")) continue;
      const path = join(directory, entry);
      try {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (isAgentRecord(parsed) && `${parsed.name}.json` === entry) records.push(parsed);
      } catch {
        // A torn or foreign file is not an agent.
      }
    }
    return records;
  }

  get(name: string): AgentRecord | undefined {
    if (!isValidAgentName(name)) return undefined;
    const path = join(this.directory(), `${name}.json`);
    if (!existsSync(path)) return undefined;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      return isAgentRecord(parsed) && parsed.name === name ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  save(record: AgentRecord): void {
    if (!isAgentRecord(record)) throw Error("Invalid agent record.");
    atomicJson(this.file(record.name), record);
  }

  remove(name: string): boolean {
    if (!isValidAgentName(name)) return false;
    const path = join(this.directory(), `${name}.json`);
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    return true;
  }

  /** Whether the record's turn is still owned by a live process (a dead owner's turn is stale and may be reclaimed). */
  busy(record: AgentRecord): boolean {
    const turn = record.activeTurn;
    if (turn === undefined) return false;
    return pidAlive(turn.pid) && birthIdentity(turn.pid) === turn.ownerBirth;
  }

  /** Records the turn about to run for `name`; refuses while a live turn is already running on that agent. */
  beginTurn(name: string, turn: AgentTurn): AgentRecord {
    const record = this.get(name);
    if (!record) throw Error(`Unknown agent ${name}.`);
    if (this.busy(record))
      throw Error(
        `agent_busy: agent ${name} is running job ${record.activeTurn?.jobId}. Wait for it or stop it first.`,
      );
    const next: AgentRecord = { ...record, activeTurn: turn, updated: Date.now() };
    this.save(next);
    return next;
  }

  /** Settles the turn `done.jobId` when it still owns the agent: clears the turn, records the session id it reported. */
  endTurn(
    name: string,
    done: { jobId: string; status: string; sessionId?: string; at: number },
  ): AgentRecord | undefined {
    const record = this.get(name);
    if (!record) return undefined;
    if (record.activeTurn !== undefined && record.activeTurn.jobId !== done.jobId)
      return record;
    const { activeTurn: _active, ...rest } = record;
    const next: AgentRecord = {
      ...rest,
      updated: done.at,
      lastUsed: done.at,
      turns: record.turns + 1,
      lastTurn: { jobId: done.jobId, status: done.status, at: done.at },
      ...(done.sessionId !== undefined && isValidSessionId(done.sessionId)
        ? { sessionId: done.sessionId }
        : {}),
    };
    this.save(next);
    return next;
  }
}
