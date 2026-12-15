import { execFileSync, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { readFileSync } from "node:fs";
import type { RunError } from "./types.ts";

export interface ProcessPlan {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  graceMs?: number;
  killMs?: number;
  maxRecordBytes?: number;
  maxOutputBytes?: number;
}
export interface ProcessResult {
  code: number | null;
  signal: string | null;
  error?: RunError | undefined;
  stderr: string;
  cleanupConfirmed: boolean;
}
export interface Receiver {
  line?: (line: string) => void;
  stderr?: (text: string) => void;
}
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The only agent-process spawn site. Listeners exist before start returns. */
export function supervise(plan: ProcessPlan, receiver: Receiver) {
  let phase: "starting" | "alive" | "stopping" | "exited" | "closed" =
    "starting";
  let stderr = "",
    raw = "",
    bytes = 0,
    error: RunError | undefined,
    code: number | null = null,
    exitSignal: string | null = null;
  let stopPromise: Promise<void> | undefined,
    finishing = false,
    done = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const decoder = new StringDecoder("utf8");
  let resolveClosed!: (value: ProcessResult) => void;
  const closed = new Promise<ProcessResult>(
    (resolve) => (resolveClosed = resolve),
  );
  const child = spawn(plan.command, plan.args, {
    cwd: plan.cwd,
    env: plan.env ?? process.env,
    shell: false,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const schedule = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
    return timer;
  };
  const groupAlive = () => !!child.pid && pidAlive(-child.pid);
  const kill = (signal: NodeJS.Signals) => {
    if (!child.pid || done) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      /* Already gone. */
    }
  };
  const finish = async () => {
    if (finishing || done) return;
    finishing = true;
    if (groupAlive()) kill("SIGKILL");
    const until = performance.now() + (plan.killMs ?? 1000);
    while (groupAlive() && performance.now() < until) await delay(20);
    const cleanupConfirmed = !groupAlive();
    done = true;
    phase = "closed";
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    resolveClosed({
      code,
      signal: exitSignal,
      error,
      stderr,
      cleanupConfirmed,
    });
  };
  const fail = (code: string, message: string) => {
    error ??= { code, message };
    void stop();
  };
  const deliver = (line: string) => {
    if (!line.trim()) return;
    try {
      receiver.line?.(line.replace(/\r$/, ""));
    } catch {
      fail("protocol_error", "Invalid or unsupported CLI protocol record.");
    }
  };
  function consume(chunk: Buffer) {
    bytes += chunk.length;
    if (bytes > (plan.maxOutputBytes ?? 32 * 1024 * 1024)) {
      fail("output_limit", "CLI output exceeded the capture limit.");
      return;
    }
    raw += decoder.write(chunk);
    let index: number;
    while ((index = raw.indexOf("\n")) >= 0) {
      const line = raw.slice(0, index);
      raw = raw.slice(index + 1);
      if (Buffer.byteLength(line) > (plan.maxRecordBytes ?? 1024 * 1024)) {
        fail("output_limit", "CLI protocol record exceeded 1 MiB.");
        return;
      }
      deliver(line);
    }
    if (Buffer.byteLength(raw) > (plan.maxRecordBytes ?? 1024 * 1024))
      fail("output_limit", "CLI protocol record exceeded 1 MiB.");
  }
  async function stop(interrupt?: () => Promise<void>) {
    if (done) return;
    if (stopPromise) return stopPromise;
    phase = "stopping";
    stopPromise = (async () => {
      const grace = plan.graceMs ?? 2000;
      if (interrupt) {
        const started = performance.now();
        try {
          await Promise.race([interrupt(), delay(grace)]);
        } catch {
          /* Escalate. */
        }
        if (!done)
          await Promise.race([
            closed,
            delay(Math.max(0, grace - (performance.now() - started))),
          ]);
      }
      if (done) return;
      kill("SIGTERM");
      await Promise.race([closed, delay(grace)]);
      if (done) return;
      kill("SIGKILL");
      await finish();
    })();
    return stopPromise;
  }
  child.once("spawn", () => {
    if (phase === "starting") phase = "alive";
  });
  child.once("error", () => {
    error = {
      code: "spawn_failed",
      message: "CLI executable could not be started.",
    };
    void finish();
  });
  child.once("exit", (value, signal) => {
    code = value;
    exitSignal = signal;
    phase = "exited";
    kill("SIGKILL");
    schedule(() => void finish(), plan.graceMs ?? 1500);
  });
  child.stdout?.on("data", consume);
  child.stdout?.once("end", () => {
    raw += decoder.end();
    if (raw.trim()) deliver(raw);
    raw = "";
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > (plan.maxOutputBytes ?? 32 * 1024 * 1024)) {
      fail("output_limit", "CLI output exceeded the capture limit.");
      return;
    }
    stderr = (stderr + chunk.toString()).slice(-16000);
    receiver.stderr?.(chunk.toString());
  });
  child.stdin?.on("error", () => {
    if (phase === "alive")
      fail("stdin_failed", "CLI input pipe closed unexpectedly.");
  });
  child.stdout?.on("error", () =>
    fail("stdout_failed", "CLI output pipe failed."),
  );
  child.stderr?.on("error", () =>
    fail("stderr_failed", "CLI diagnostic pipe failed."),
  );
  child.once("close", (value, signal) => {
    code = value;
    exitSignal = signal;
    void finish();
  });
  return {
    get pid() {
      return child.pid;
    },
    get phase() {
      return phase;
    },
    closed,
    stop,
    signal: (signal: NodeJS.Signals) => kill(signal),
    write: (text: string) =>
      new Promise<void>((resolve, reject) => {
        if (done || !child.stdin || child.stdin.destroyed) {
          reject(Error("CLI input is closed."));
          return;
        }
        child.stdin.write(text, (error) => (error ? reject(error) : resolve()));
      }),
    endInput: () => {
      if (!child.stdin?.destroyed) child.stdin?.end();
    },
    finish: () => {
      if (done) return;
      child.stdin?.end();
      schedule(() => void stop(), plan.graceMs ?? 2000);
    },
  };
}
export type SupervisedProcess = ReturnType<typeof supervise>;

export function birthIdentity(pid: number): string {
  try {
    if (process.platform === "linux") {
      const s = readFileSync(`/proc/${pid}/stat`, "utf8");
      return (
        s
          .slice(s.lastIndexOf(")") + 1)
          .trim()
          .split(/\s+/)[19] ?? ""
      );
    }
    return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8",
      timeout: 1000,
    }).trim();
  } catch {
    return "";
  }
}

