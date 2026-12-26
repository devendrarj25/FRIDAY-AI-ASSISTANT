/** The Projects page: one list and one open project, in the address `/projects?section=&item=&status=`. */
import { PROJECT_TABS, type ProjectTab } from "./project-workspace-logic";
import { sectionLink } from "./section-link";

const LABELS: Record<ProjectTab, string> = {
  overview: "Overview",
  instructions: "Instructions",
  knowledge: "Knowledge",
  preferences: "Preferences",
  sources: "Sources",
  files: "Files",
  chat: "Chat",
  preview: "Preview",
  runs: "Runs",
};

export const PROJECTS_ADDRESS = sectionLink({
  path: "/projects",
  sections: [
    { key: "projects", label: "Projects" },
    { key: "archived", label: "Archived" },
  ],
  statuses: ["all", "active", "handsoff"],
  details: PROJECT_TABS.map((key) => ({ key, label: LABELS[key] })),
});
