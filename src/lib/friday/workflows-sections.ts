/**
 * The Workflows page's sections and its address: `/workflows?section=&item=&action=&status=&run=`. `run` opens one kept
 * run in Activity; the notices of a run link to it. Everything here is pure.
 */
import { sectionLink } from "./section-link";

export const WORKFLOW_SECTIONS = [
  { key: "list", label: "Workflows" },
  { key: "running", label: "Running now" },
  { key: "schedule", label: "Schedule & triggers" },
  { key: "builder", label: "Builder" },
  { key: "create", label: "Add & create" },
  { key: "activity", label: "Activity" },
] as const;

export type WorkflowSection = (typeof WORKFLOW_SECTIONS)[number]["key"];

const ADDRESS = sectionLink({
  path: "/workflows",
  tree: "workflows",
  sections: WORKFLOW_SECTIONS,
  details: [
    { key: "overview", label: "Overview" },
    { key: "test", label: "Run" },
    { key: "runs", label: "Runs" },
    { key: "code", label: "Code" },
    { key: "versions", label: "Versions" },
    { key: "settings", label: "Settings" },
    { key: "about", label: "About" },
  ],
});

const RUN = /^wf-[a-z0-9]{1,20}-[a-z0-9]{1,12}$/;

export type WorkflowsLink = ReturnType<typeof ADDRESS.parse> & { run?: string | undefined };

/** Reads an address. A run opens Activity, whatever section the address names. Pure. */
export function parseWorkflowsSearch(raw: Record<string, unknown>): WorkflowsLink {
  const link = ADDRESS.parse(raw);
  const run = typeof raw["run"] === "string" && RUN.test(raw["run"]) ? raw["run"] : undefined;
  return { ...link, section: run ? "activity" : link.section, run };
}

export const WORKFLOWS_ADDRESS = { ...ADDRESS, parse: parseWorkflowsSearch };
