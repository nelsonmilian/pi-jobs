// The jobs plugin on the page: its tools kind's page (`switchesPage`: its switch in Settings), its texts, the Jobs
// pane and header chip of a session view, and the jobs tool's transcript card.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BoltIcon, CheckRow } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { composerPart, entryRenderer, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { JobFinished, JOBS_SWITCHES, JobsToolsKind } from "./contract.ts";
import { JobSessionPane, JobsPane } from "./contract.web.ts";
import { jobRoute, jobSessionRoute } from "./job-route.ts";
import { jobsToolCards } from "./jobs-card.tsx";
import { JobFinishedBody } from "./job-finished.tsx";
import { JobsChip } from "./jobs-header.tsx";
import { JobsPane as JobsPaneView } from "./jobs-pane.tsx";
import { JobSessionView, JobTabName } from "./jobs-session.tsx";
import { messages } from "./messages.ts";
import { jobsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	switchesPage(self, JobsToolsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: BoltIcon,
		switches: JOBS_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			jobs: { label: messages.message("toolJobs") },
		},
	});
	self.contribute(SessionParts, [
		sidePart({
			token: JobsPane,
			title: messages.message("paneTitle"),
			icon: BoltIcon,
			component: JobsPaneView,
			route: jobRoute,
			placement: "beside",
		}),
		sidePart({
			token: JobSessionPane,
			title: messages.message("jobTabTitle"),
			icon: BoltIcon,
			component: JobSessionView,
			route: jobSessionRoute,
			opens: "open",
			tabs: "one",
			tabName: JobTabName,
			placement: "beside",
		}),
	]);
	composerPart(self, { slot: "below", part: jobsPlugin.id("chip"), component: JobsChip });
	entryRenderer(self, JobFinished, JobFinishedBody);
	jobsToolCards(self);
});
