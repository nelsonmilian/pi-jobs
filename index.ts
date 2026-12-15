import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerJobs from "./src/extension.ts";
export default async function jobs(pi: ExtensionAPI) {
  await registerJobs(pi);
}
