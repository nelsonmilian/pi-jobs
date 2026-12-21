// Filesystem checks the worker's jobs tool and the server's manager share.

import { existsSync } from "node:fs";

/** Whether `cwd` is a folder on this machine. */
export const folderExists = (cwd: string): boolean => existsSync(cwd);
