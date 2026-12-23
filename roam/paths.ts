// Filesystem checks the worker's jobs tool and the server's manager share.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Whether `cwd` is a folder on this machine. */
export const folderExists = (cwd: string): boolean => existsSync(cwd);

/** Pi's agent directory: `PI_CODING_AGENT_DIR` if set (with `~` expanded), else `~/.pi/agent`, as Pi resolves it. */
export const agentDir = (env: NodeJS.ProcessEnv = process.env): string => {
	const dir = env.PI_CODING_AGENT_DIR;
	if (!dir) return join(homedir(), ".pi", "agent");
	if (dir === "~") return homedir();
	if (dir.startsWith("~/")) return join(homedir(), dir.slice(2));
	return resolve(dir);
};
