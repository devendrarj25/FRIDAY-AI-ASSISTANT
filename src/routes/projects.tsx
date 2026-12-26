/** Projects & Workspaces. The page is components/friday/projects/ProjectsPage.tsx; electron/project-workspaces.cjs keeps them. */
import { createFileRoute } from "@tanstack/react-router";
import { ProjectsPage } from "@/components/friday/projects/ProjectsPage";
import { PROJECTS_ADDRESS } from "@/lib/friday/project-sections";

export const Route = createFileRoute("/projects")({
  head: () => ({
    meta: [
      { title: "Projects & Workspaces — FRIDAY" },
      {
        name: "description",
        content:
          "Scoped owner work: instructions, knowledge, sources, Chat and Auto hands-off — same Core Brain, not a second IDE.",
      },
      { property: "og:title", content: "Projects & Workspaces — FRIDAY" },
      {
        property: "og:description",
        content: "Owner project workspaces under FRIDAY_ROOT/projects.",
      },
    ],
  }),
  validateSearch: PROJECTS_ADDRESS.parse,
  component: ProjectsPage,
});
