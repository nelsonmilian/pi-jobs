// The jobs plugin's texts people see: its tools kind's Settings, the Jobs pane, the header chip and the tool cards.

import { jobsPlugin } from "./plugin.ts";

/** The jobs plugin's texts, by key. */
export const messages = jobsPlugin.messages({
	en: {
		kindTitle: "Jobs",
		toolsNote: "Agents can run bounded background jobs through Pi, Codex, Claude Code, Grok or Antigravity.",
		toolsHidden: "Disabled here: agents here and below get no jobs tool.",
		toolJobs: "Run background jobs",

		// The Jobs pane, a job's session tab and the composer chip.
		paneTitle: "Jobs",
		openSession: "Open session",
		jobNotFound: "This job is no longer running in this Pi. Its report stays on disk.",
		sessionActivity: "Activity",
		loading: "Loading jobs…",
		noJobs: "No jobs yet. Agents start jobs with the jobs tool.",
		noSelection: "Select a job to see its details.",
		stop: "Stop",
		stopping: "Stopping…",
		showLog: "Show log",
		hideLog: "Hide log",
		refresh: "Refresh",
		logTitle: "Action log",
		logEmpty: "The log is empty.",
		logFailed: "Could not read the log.",
		resultsTitle: "Results",
		noResults: "No results yet.",
		workspaceTitle: "Workspace changes",
		notesTitle: "Notes",
		pathsTitle: "Files",
		taskTitle: "Task",
		runsTitle: "Runs",
		unread: "unread",
		writeJob: "can edit files",
		readOnly: "read-only",
		jobHeader: (active: number, total: number) => (active > 0 ? `Jobs · ${active} running` : `Jobs · ${total}`),
		jobHeaderTitle: "Open the Jobs pane",
		elapsedSeconds: (seconds: number) => `${seconds}s`,
		unreadBadge: (count: number) => `· ${count} unread`,

		// The tool cards.
		cardStarted: "Started job",
		cardStartedNoTask: "Started a job",
		cardWaited: "Waited for job",
		cardChecked: "Checked job",
		cardListedJobs: "Listed jobs",
		cardReadLog: "Read job log",
		cardStopped: "Stopped job",
		cardListedBackends: "Listed job backends",
		cardJobs: (count: number, place: "first" | "later") =>
			`${place === "first" ? "Ran" : "ran"} ${count === 1 ? "a background job" : `${count} background jobs`}`,
		cardOpen: "Open session",
		cardJobTitle: (id: string) => `Job ${id}`,
		cardOpenPane: "Open Jobs",
	},
});
