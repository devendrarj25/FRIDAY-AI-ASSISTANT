/** What is going on in a project, with the way to each place that works on it. */
import { Button } from "@/components/ui/button";
import type { ProjectWorkspace } from "@/lib/friday/project-workspace-engine";
import { relativeTime } from "../tools/tool-model";
import type { Projects } from "./use-projects";

const PLACES = [
  { to: "/tasks", label: "Tasks" },
  { to: "/logs", label: "Logs" },
  { to: "/terminal", label: "Terminal" },
  { to: "/sandbox", label: "Sandbox lab" },
  { to: "/workspace", label: "Folders" },
  { to: "/browser", label: "FRIDAY Browser" },
];

export function ProjectOverview({
  row,
  projects,
  now,
  onTab,
}: {
  row: ProjectWorkspace;
  projects: Projects;
  now: number;
  onTab: (key: string) => void;
}) {
  const { activity } = row;
  const facts: [string, string][] = [
    ["Folder", row.rootPath || "none yet"],
    ["Instructions", row.instructions.trim() ? row.instructions.trim().slice(0, 160) : "none yet"],
    ["Files FRIDAY wrote", activity.lastFiles.slice(0, 8).join(", ") || "none yet"],
    ["Last page opened", activity.lastPreviewUrl || "none"],
    [
      "Last look at the folder",
      activity.lastRunLog || "none yet: press Detect this folder under Runs",
    ],
    ["Changed", relativeTime(row.updatedAt, now)],
    ["Made", new Date(row.createdAt).toLocaleDateString()],
  ];
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-meta">
        {facts.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void projects.reveal(row)}>
          Open its folder
        </Button>
        {row.instructions.trim() ? null : (
          <Button size="sm" onClick={() => onTab("instructions")}>
            Write instructions
          </Button>
        )}
        {row.sources.length ? null : (
          <Button size="sm" variant="outline" onClick={() => onTab("sources")}>
            Add sources
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <span className="text-note text-muted-foreground">Go to</span>
        {PLACES.map((place) => (
          <Button key={place.to} size="sm" variant="ghost" onClick={() => projects.go(place.to)}>
            {place.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
