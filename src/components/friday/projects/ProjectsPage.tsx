/** Projects & Workspaces: the owner's projects, and one of them open with its instructions, knowledge, files and chat. */
import { useEffect, useRef, useState } from "react";
import { Archive, Briefcase, FolderOpen, FolderTree, Loader2, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { formatProjectExtra } from "@/lib/friday/project-workspace-awareness";
import {
  PROJECT_KINDS,
  type ProjectKind,
  type ProjectWorkspace,
} from "@/lib/friday/project-workspace-engine";
import { PROJECTS_ADDRESS } from "@/lib/friday/project-sections";
import { usePageLink } from "@/lib/friday/use-page-section";
import { CapabilityToolbar } from "../capability/CapabilityToolbar";
import { SummaryTiles } from "../capability/SummaryTiles";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { ProjectDetails } from "./ProjectDetails";
import { KIND_WORD } from "./kind-words";
import { isHandsOff, useProjects, type Projects } from "./use-projects";

type Section = (typeof PROJECTS_ADDRESS)["defaultSection"];
type Status = (typeof PROJECTS_ADDRESS)["statuses"][number];
const STATUS: { key: Status; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "In use" },
  { key: "handsoff", label: "Hands-off" },
];

export function ProjectsPage() {
  const [search, go] = usePageLink(PROJECTS_ADDRESS);
  const projects = useProjects();
  const { items, activeId, publish } = projects;
  const section: Section = search.section ?? "projects";
  const status: Status = search.status ?? "all";
  const [tab, setTab] = useState("overview");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 30_000 ? at : was))), []);
  useEffect(() => {
    publish(tab);
  }, [publish, tab]);

  const open = (row: ProjectWorkspace | null, at = "overview") => {
    setTab(at);
    go({
      ...(row?.archived || (!row && section === "archived")
        ? { section: "archived" }
        : { section: "projects" }),
      ...(row ? { item: row.id } : {}),
    });
  };
  const live = items.filter((row) => !row.archived);
  const archived = items.filter((row) => row.archived);
  const active = live.find((row) => row.id === activeId);
  const shown = search.item ? items.find((row) => row.id === search.item) : undefined;
  const read = projects.loaded || items.length > 0;

  return (
    <AppShell
      title="Projects & Workspaces"
      subtitle="You work here and FRIDAY works here: each project has its own instructions, knowledge, sources and files"
      importStrip={false}
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={projects.busy !== null}
            onClick={() => projects.openFolder().then((row) => row && open(row))}
          >
            <FolderOpen className="size-4" /> Open folder
          </Button>
          <Button size="sm" variant="outline" onClick={() => projects.reveal()}>
            <FolderTree className="size-4" /> Reveal projects folder
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={projects.busy !== null}
            onClick={() => projects.reload()}
          >
            {projects.busy === "reload" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Refresh
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Projects at a glance"
          tiles={[
            {
              key: "all",
              label: "Projects",
              value: read ? live.length : null,
              state: `${live.reduce((sum, row) => sum + row.sources.length, 0)} sources in them`,
              tone: "primary",
              on: section === "projects" && status === "all",
              does: "Show all projects",
              onPress: () => go({ section: "projects" }),
            },
            {
              key: "active",
              label: "In use",
              value: read ? (active ? 1 : 0) : null,
              state: active?.name ?? "chat uses none",
              tone: active ? "accent" : "muted",
              does: active ? `Open ${active.name}` : "Show the project in use",
              onPress: () =>
                active ? open(active) : go({ section: "projects", status: "active" }),
            },
            {
              key: "handsoff",
              label: "Hands-off",
              value: read ? live.filter(isHandsOff).length : null,
              state: "Auto changes nothing there",
              tone: "warning",
              on: section === "projects" && status === "handsoff",
              does: "Show hands-off projects",
              onPress: () => go({ section: "projects", status: "handsoff" }),
            },
            {
              key: "archived",
              label: "Archived",
              value: read ? archived.length : null,
              state: "hidden, nothing deleted",
              tone: "muted",
              on: section === "archived",
              does: "Show archived projects",
              onPress: () => go({ section: "archived" }),
            },
          ]}
        />
        <SectionPageTabs
          address={PROJECTS_ADDRESS}
          label="Project sections"
          value={section}
          onChange={(next) => go({ section: next })}
          icons={{ projects: Briefcase, archived: Archive }}
          badges={
            read ? { projects: { count: live.length }, archived: { count: archived.length } } : {}
          }
        />
        <SectionPanel address={PROJECTS_ADDRESS} value={section}>
          {!projects.desktop ? (
            <p className="text-meta text-muted-foreground">
              This browser keeps projects only while the page is open. Folders and files work in the
              desktop app.
            </p>
          ) : null}
          <ProjectList
            key={section}
            rows={section === "archived" ? archived : live}
            archived={section === "archived"}
            read={read}
            projects={projects}
            status={status}
            onStatus={(next) => go({ section: "projects", status: next })}
            now={now}
            onOpen={open}
          />
        </SectionPanel>
        <AskFridayPanel
          page="projects"
          about="She sees your projects and the one in use. To work in one project, open it and use its Chat."
          placeholder="What projects do I have?"
          extra={() =>
            [
              formatProjectExtra(),
              `PROJECTS: ${live.map((row) => `${row.name} (${KIND_WORD[row.kind]}${isHandsOff(row) ? ", hands-off" : ""})`).join("; ") || "none"}`,
            ]
              .filter(Boolean)
              .join("\n\n")
          }
        />
        {shown ? (
          <ProjectDetails
            key={shown.id}
            row={shown}
            projects={projects}
            now={now}
            tab={tab}
            onTab={setTab}
            onClose={() => open(null)}
            onOpen={open}
          />
        ) : null}
      </div>
    </AppShell>
  );
}

function ProjectList({
  rows,
  archived,
  read,
  projects,
  status,
  onStatus,
  now,
  onOpen,
}: {
  rows: ProjectWorkspace[];
  archived: boolean;
  read: boolean;
  projects: Projects;
  status: Status;
  onStatus: (status: Status) => void;
  now: number;
  onOpen: (row: ProjectWorkspace, tab?: string) => void;
}) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const has = (row: ProjectWorkspace, key: Status) =>
    key === "all" || (key === "active" ? row.id === projects.activeId : isHandsOff(row));
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter(
    (row) =>
      (archived || has(row, status)) &&
      (kind === "all" || row.kind === kind) &&
      words.every((word) =>
        `${row.name} ${KIND_WORD[row.kind]} ${row.rootPath} ${row.id}`.toLowerCase().includes(word),
      ),
  );
  const kinds = PROJECT_KINDS.filter((key) => rows.some((row) => row.kind === key));
  return (
    <HudPanel
      title={archived ? "Archived projects" : "Projects"}
      icon={archived ? Archive : Briefcase}
      hint={rows.length ? `${shown.length} shown of ${rows.length}` : ""}
    >
      {archived ? null : (
        <NewProject projects={projects} onMade={(row) => onOpen(row, "instructions")} />
      )}
      {!read ? (
        projects.error ? (
          <ErrorState
            title="Projects could not be read"
            error={projects.error}
            onRetry={() => void projects.reload()}
          />
        ) : (
          <LoadingState label="Reading projects…" />
        )
      ) : !rows.length ? (
        <EmptyState
          icon={archived ? Archive : FolderTree}
          title={archived ? "Nothing is archived" : "No projects yet"}
          {...(archived
            ? { hint: "Archive a project to hide it without deleting anything." }
            : {
                hint: "Create “Labour app”, “Site”, or “Notes”. This is not Folders and not Sandbox.",
              })}
        />
      ) : (
        <>
          <CapabilityToolbar
            searchRef={searchRef}
            search={{
              value: text,
              onChange: setText,
              label: "Search projects",
              placeholder: "Search projects",
            }}
            selects={[
              {
                label: "Kind",
                value: kind,
                options: [
                  { key: "all", label: "All kinds" },
                  ...kinds.map((key) => ({ key, label: KIND_WORD[key] })),
                ],
                onChange: setKind,
              },
            ]}
            {...(archived
              ? {}
              : {
                  status: {
                    value: status,
                    tabs: STATUS.map((item) => ({
                      key: item.key,
                      label: `${item.label} (${rows.filter((row) => has(row, item.key)).length})`,
                    })),
                    onChange: (next: string) => onStatus(next as Status),
                  },
                })}
            filtered={Boolean(text) || kind !== "all" || (!archived && status !== "all")}
            onClear={() => {
              setText("");
              setKind("all");
              if (!archived) onStatus("all");
            }}
          />
          {shown.length ? (
            <DataTable
              pinLast
              rowKey={(at) => shown[at]?.id ?? at}
              columns={["Project", "Kind", "Holds", "Changed", "State", "Do"]}
              rows={shown.map((row) => [
                <span
                  key="n"
                  className="flex min-w-[12rem] max-w-[18rem] flex-col gap-0.5 whitespace-normal xl:max-w-[26rem]"
                >
                  <button
                    type="button"
                    className="rounded-ctl text-left font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => onOpen(row)}
                  >
                    {row.name}
                  </button>
                  <span className="truncate text-note text-muted-foreground" title={row.rootPath}>
                    {row.rootPath || "no folder yet"}
                  </span>
                </span>,
                <span key="k" className="text-note text-muted-foreground">
                  {KIND_WORD[row.kind]}
                </span>,
                <span key="h" className="flex flex-col text-note text-muted-foreground">
                  <span>
                    {row.knowledge.length} {row.knowledge.length === 1 ? "fact" : "facts"}
                  </span>
                  <span>
                    {row.sources.length} {row.sources.length === 1 ? "source" : "sources"}
                  </span>
                </span>,
                <span key="c" className="text-note text-muted-foreground">
                  {relativeTime(row.updatedAt, now)}
                </span>,
                <span key="s" className="flex max-w-[12rem] flex-wrap gap-1">
                  {row.archived ? (
                    <StatusPill label="archived" tone="muted" />
                  ) : row.id === projects.activeId ? (
                    <StatusPill label="in use" tone="accent" />
                  ) : null}
                  {isHandsOff(row) ? <StatusPill label="hands-off" tone="warning" /> : null}
                  {!row.archived && row.id !== projects.activeId && !isHandsOff(row) ? (
                    <span className="text-note text-muted-foreground">ready</span>
                  ) : null}
                </span>,
                <span key="d" className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-haspopup="dialog"
                    aria-label={`Open ${row.name}`}
                    onClick={() => onOpen(row)}
                  >
                    Open
                  </Button>
                  {row.archived ? null : (
                    <Button
                      size="sm"
                      variant={row.id === projects.activeId ? "default" : "outline"}
                      className={SMALL_BUTTON}
                      aria-pressed={row.id === projects.activeId}
                      aria-label={`${row.id === projects.activeId ? "Stop using" : "Use"} ${row.name}`}
                      title="Chat reads the instructions, knowledge and sources of the project in use"
                      onClick={() => projects.use(row)}
                    >
                      {row.id === projects.activeId ? "In use" : "Use"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`${row.archived ? "Unarchive" : "Archive"} ${row.name}`}
                    onClick={() => projects.archive(row)}
                  >
                    {row.archived ? "Unarchive" : "Archive"}
                  </Button>
                </span>,
              ])}
            />
          ) : (
            <EmptyState
              icon={FolderTree}
              title="No project matches"
              hint="Clear filters to see all of them."
            />
          )}
        </>
      )}
    </HudPanel>
  );
}

function NewProject({
  projects,
  onMade,
}: {
  projects: Projects;
  onMade: (row: ProjectWorkspace) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProjectKind>("mixed");
  return (
    <form
      className="mb-3 flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void projects.create(kind, name).then((row) => {
          if (!row) return;
          setName("");
          onMade(row);
        });
      }}
    >
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        aria-label="Name of the new project"
        placeholder="Labour app, Site, Notes…"
        className="h-8 max-w-[18rem] text-meta"
      />
      <select
        aria-label="Kind of the new project"
        className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta"
        value={kind}
        onChange={(event) => setKind(event.target.value as ProjectKind)}
      >
        {PROJECT_KINDS.map((key) => (
          <option key={key} value={key}>
            {KIND_WORD[key]}
          </option>
        ))}
      </select>
      <Button
        size="sm"
        type="submit"
        disabled={!name.trim() || projects.busy !== null}
        title={name.trim() ? undefined : "Write a name first"}
      >
        {projects.busy === "create" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Plus className="size-4" />
        )}
        New project
      </Button>
    </form>
  );
}
