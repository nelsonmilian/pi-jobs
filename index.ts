import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerJobs from "./src/extension.ts";
export default function jobs(pi: ExtensionAPI) {
  pi.on("resources_discover", () => ({
    skillPaths: [
      fileURLToPath(new URL("./skills/jobs/SKILL.md", import.meta.url)),
    ],
  }));
  registerJobs(pi);
}
