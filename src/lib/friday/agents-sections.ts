/**
 * The Agents page's sections and its address: `/agents?section=&item=&status=` as on every capability page, and
 * `?run=<run id>`, which opens Work on that run (a notice or an answer in chat links to the run it speaks of).
 */
import { sectionLink } from "./section-link";

const ADDRESS = sectionLink({
  path: "/agents",
  tree: "agents",
  sections: [
    { key: "agents", label: "Agents" },
    { key: "work", label: "Work" },
    { key: "team", label: "Team & memory" },
    { key: "create", label: "Add & create" },
    { key: "activity", label: "Activity" },
  ],
  details: [
    { key: "overview", label: "Overview" },
    { key: "test", label: "Run & check" },
    { key: "memory", label: "Memory" },
    { key: "runs", label: "Runs" },
    { key: "code", label: "Code" },
    { key: "versions", label: "Versions" },
    { key: "settings", label: "Settings" },
    { key: "about", label: "About" },
  ],
});

export type AgentsLink = ReturnType<typeof ADDRESS.parse> & { run?: string | undefined };

const RUN = /^agent-[a-z0-9-]{3,60}$/;

/** Reads an address. A run opens Work, whatever section stands beside it. Pure. */
export function parseAgentsSearch(raw: Record<string, unknown>): AgentsLink {
  const link = ADDRESS.parse(raw);
  const run = typeof raw["run"] === "string" && RUN.test(raw["run"]) ? raw["run"] : undefined;
  return { ...link, section: run ? "work" : link.section, run };
}

export const AGENTS_ADDRESS = { ...ADDRESS, parse: parseAgentsSearch };

/** The run of an agent a text is about ("gov:agent-run:agent-…", the instruction of a task step), or null. Pure. */
export const agentRunIn = (text: string): string | null => {
  const id = text.replace(/^gov:agent-run:/, "");
  return RUN.test(id) ? id : null;
};

/** The address that opens one run, for a notice that keeps a route as text. Pure. */
export const agentRunRoute = (runId: string): string => `/agents?run=${encodeURIComponent(runId)}`;
