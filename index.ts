import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerJobs from "./src/extension.ts";
export default function jobs(pi: ExtensionAPI) {
  registerJobs(pi);
}
