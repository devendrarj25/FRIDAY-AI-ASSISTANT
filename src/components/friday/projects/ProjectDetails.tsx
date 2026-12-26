/** One project, open over the list: its instructions, knowledge, sources, files, chat, preview and runs. */
import { useState } from "react";
import {
  BookOpen,
  Copy,
  FileText,
  Globe,
  Info,
  Library as LibraryIcon,
  MessageSquare,
  Play,
  ScrollText,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { formatProjectWorkspaceExtra } from "@/lib/friday/project-workspace-awareness";
import { PROJECTS_ADDRESS } from "@/lib/friday/project-sections";
import { projectWorkspaces, type ProjectWorkspace } from "@/lib/friday/project-workspace-engine";
import { DetailsSheet } from "../capability/DetailsSheet";
import { KIND_WORD } from "./kind-words";
import { ProjectFiles } from "./ProjectFiles";
import { draftOf, patchOf, type ProjectDraft } from "./project-draft";
import { InstructionsForm, PreferencesForm } from "./ProjectForms";
import { ProjectKnowledge } from "./ProjectKnowledge";
import { ProjectOverview } from "./ProjectOverview";
import { ProjectPreview, ProjectRuns } from "./ProjectRuns";
import { ProjectSources } from "./ProjectSources";
import { isHandsOff, type Projects } from "./use-projects";

const ICONS = {
  overview: Info,
  instructions: ScrollText,
  knowledge: BookOpen,
  preferences: SlidersHorizontal,
  sources: LibraryIcon,
  files: FileText,
  chat: MessageSquare,
  preview: Globe,
  runs: Play,
} as const;

export function ProjectDetails({
  row,
  projects,
  now,
  tab,
  onTab,
  onClose,
  onOpen,
}: {
  row: ProjectWorkspace;
  projects: Projects;
  now: number;
  tab: string;
  onTab: (key: string) => void;
  onClose: () => void;
  onOpen: (row: ProjectWorkspace) => void;
}) {
  // What is typed is kept while the project is open, whatever tab is shown.
  const [draft, setDraft] = useState<ProjectDraft>(() => draftOf(row));
  const edit = (patch: Partial<ProjectDraft>) => setDraft((was) => ({ ...was, ...patch }));
  const unsaved = JSON.stringify(draft) !== JSON.stringify(draftOf(row));
  const save = () => {
    projectWorkspaces.save({ id: row.id, ...patchOf(row, draft) });
    return true;
  };
  const close = async () => {
    if (
      unsaved &&
      (await askConfirm({
        title: `Save the changes to ${row.name}?`,
        lines: ["Its instructions or preferences were changed and not saved."],
        confirmLabel: "Save",
        cancelLabel: "Leave without saving",
      }))
    )
      save();
    onClose();
  };
  const inUse = row.id === projects.activeId;
  const handsOff = isHandsOff(row);
  const count = { knowledge: row.knowledge.length, sources: row.sources.length };

  return (
    <DetailsSheet
      title={row.name}
      badges={
        <>
          <StatusPill label={KIND_WORD[row.kind]} tone="muted" />
          {inUse ? <StatusPill label="in use" tone="accent" /> : null}
          {row.archived ? <StatusPill label="archived" tone="muted" /> : null}
          {handsOff ? (
            <StatusPill label="Auto hands-off" tone="warning" />
          ) : (
            <StatusPill label="Auto may help" tone="muted" />
          )}
        </>
      }
      summary={
        handsOff
          ? "Auto mode and background agents change nothing in this folder until you turn hands-off off or ask in Chat."
          : "Auto mode may help here when you ask, under the same permissions as everywhere."
      }
      idPrefix="project"
      // Preview stands with Runs: both are about seeing it work, and the row fits the sheet.
      tabs={PROJECTS_ADDRESS.details
        .filter(({ key }) => key !== "preview")
        .map(({ key, label }) => ({
          key,
          label,
          icon: ICONS[key],
          ...(key in count ? { count: count[key as keyof typeof count] } : {}),
          ...((key === "instructions" || key === "preferences") && unsaved
            ? { dot: "Not saved yet" }
            : {}),
        }))}
      value={tab === "preview" ? "runs" : tab}
      onTab={onTab}
      onClose={() => void close()}
      header={
        <div className="flex flex-wrap items-center gap-2">
          {row.archived ? null : (
            <Button
              size="sm"
              variant={inUse ? "outline" : "default"}
              onClick={() => projects.use(row)}
            >
              {inUse ? "Stop using" : "Use in Chat"}
            </Button>
          )}
          <Button
            size="sm"
            variant={handsOff ? "default" : "outline"}
            aria-pressed={handsOff}
            onClick={() => projects.handsOff(row)}
          >
            Auto Mode hands-off this project
          </Button>
          <Button size="sm" variant="outline" onClick={() => void projects.rename(row)}>
            Rename
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const copy = projects.duplicate(row);
              if (copy) onOpen(copy);
            }}
          >
            <Copy className="size-4" /> Duplicate
          </Button>
          <Button size="sm" variant="outline" onClick={() => projects.archive(row)}>
            {row.archived ? "Unarchive" : "Archive"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={projects.busy !== null}
            onClick={() => void projects.remove(row).then((gone) => gone && onClose())}
          >
            <Trash2 className="size-4" /> Delete
          </Button>
        </div>
      }
    >
      {tab === "instructions" ? (
        <InstructionsForm draft={draft} onEdit={edit} unsaved={unsaved} onSave={save} />
      ) : tab === "preferences" ? (
        <PreferencesForm row={row} draft={draft} onEdit={edit} unsaved={unsaved} onSave={save} />
      ) : tab === "knowledge" ? (
        <ProjectKnowledge row={row} />
      ) : tab === "sources" ? (
        <ProjectSources row={row} projects={projects} />
      ) : tab === "files" ? (
        <ProjectFiles row={row} projects={projects} />
      ) : tab === "chat" ? (
        <div className="space-y-3">
          <AskFridayPanel
            page={`project:${row.id}`}
            open
            title="Ask FRIDAY"
            about="She reads this project's instructions, knowledge and selected sources, and may write files in its folder when you ask."
            placeholder="Ask FRIDAY to build or edit in this project…"
            extra={() => formatProjectWorkspaceExtra(row)}
            shape={(text) => `Project ${row.name}: ${text}`}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                projects.send(row, `Summarise instructions and selected sources for ${row.name}.`)
              }
            >
              Summarise context
            </Button>
            <Button size="sm" variant="outline" onClick={() => projects.go("/")}>
              Open Friday (Main Window)
            </Button>
          </div>
        </div>
      ) : tab === "runs" || tab === "preview" ? (
        <div className="space-y-5">
          <ProjectRuns row={row} projects={projects} />
          <ProjectPreview row={row} projects={projects} />
        </div>
      ) : (
        <ProjectOverview row={row} projects={projects} now={now} onTab={onTab} />
      )}
    </DetailsSheet>
  );
}
