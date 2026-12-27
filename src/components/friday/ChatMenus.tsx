import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  Blocks,
  Boxes,
  Link2,
  Plug,
  RotateCcw,
  Sparkle,
  Trash2,
  Workflow,
  Wrench,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { LoadingState } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { libraryAttachment } from "@/lib/friday/attachments";
import type { CapabilityGroup, CapabilityKind } from "@/lib/friday/capabilities";
import { composer } from "@/lib/friday/composer";
import { library } from "@/lib/friday/library-engine";
import { applySelectionMode, pinManualModel } from "@/lib/friday/model-modes";
import {
  choiceOf,
  groupModels,
  modelRegistry,
  MODES_NEEDING_PICKS,
  ROUTE_MODE_HINTS,
  ROUTE_MODE_LABELS,
  ROUTE_MODES,
  type RouteSurface,
} from "@/lib/friday/model-registry";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { useCapabilityGroups } from "@/lib/friday/use-capability-groups";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { usePreferences } from "@/lib/friday/use-preferences";

/**
 * What the menus of the chat toolbar show. They are loaded with the first menu that opens (the dock fetches them while
 * it is idle) and exist only while one is open, so a streaming reply and a key press never build them.
 */

/** The prompts come with the first menu or "/" that shows them. */
const PromptMenu = lazy(() =>
  import("@/components/friday/skills/PromptCommands").then((m) => ({ default: m.PromptMenu })),
);

const COMMANDS = [
  { cmd: "/plan ", label: "Plan a goal step by step" },
  { cmd: "/code ", label: "Write or refactor code" },
  { cmd: "/research ", label: "Research a topic" },
  { cmd: "/explain ", label: "Explain something" },
  { cmd: "/remember ", label: "Save to long-term memory" },
  { cmd: "/status", label: "Report system status" },
];

/** Icon per capability group (the groups themselves are built from real state). */
const GROUP_ICONS: Record<CapabilityKind, typeof Boxes> = {
  models: Boxes,
  modules: Blocks,
  tools: Wrench,
  workflows: Workflow,
  skills: Sparkle,
  plugins: Plug,
  agents: Sparkle,
  connectors: Link2,
};

const useAttached = () =>
  useSyncExternalStore(composer.subscribe, composer.getSnapshot, composer.getSnapshot);

/**
 * Local / cloud / auto / manual / multi picker plus the installed-only
 * toggle. Both model menus render the same block, and every choice goes
 * straight to the one authoritative router in the main process.
 */
function RouteModeControls({
  surface,
  follows,
  mode,
  showAll,
  hidden,
  picks,
}: {
  surface: RouteSurface;
  /** Voice has no choice of its own: it does what the chat does. */
  follows: boolean;
  mode: string;
  showAll: boolean;
  hidden: number;
  picks: number;
}) {
  return (
    <>
      <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
        Routing mode{surface === "voice" ? " for voice" : ""}
      </DropdownMenuLabel>
      {surface === "voice" ? (
        <DropdownMenuCheckboxItem
          checked={follows}
          onCheckedChange={() => void modelRegistry.setVoiceRoute({ follow: true })}
          onSelect={(e) => e.preventDefault()}
        >
          <span className="truncate">Same as chat</span>
        </DropdownMenuCheckboxItem>
      ) : null}
      {ROUTE_MODES.map((m) => (
        <DropdownMenuCheckboxItem
          key={m}
          checked={!(surface === "voice" && follows) && mode === m}
          onCheckedChange={() => void applySelectionMode(m, { surface })}
          onSelect={(e) => e.preventDefault()}
        >
          <span className="truncate">{ROUTE_MODE_LABELS[m]}</span>
          <span className="ml-auto text-meta-sm text-muted-foreground">{ROUTE_MODE_HINTS[m]}</span>
        </DropdownMenuCheckboxItem>
      ))}
      {MODES_NEEDING_PICKS.has(mode as (typeof ROUTE_MODES)[number]) && picks === 0 ? (
        <DropdownMenuLabel className="text-note-sm font-normal text-amber-400">
          Pick {mode === "multi" ? "one or more models" : "a model"} below — this mode runs only on
          your choice.
        </DropdownMenuLabel>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={showAll}
        onCheckedChange={(next) => modelRegistry.setShowAll(Boolean(next))}
        onSelect={(e) => e.preventDefault()}
      >
        <span className="truncate">Show every catalog model</span>
        {hidden > 0 ? (
          <span className="ml-auto text-meta-sm text-muted-foreground">+{hidden}</span>
        ) : null}
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** The picks of one surface: voice writes its own choice, chat the default one. */
function pickModel(surface: RouteSurface, id: string) {
  if (surface === "chat") {
    modelRegistry.toggle(id);
    return;
  }
  const { mode, ids } = modelRegistry.choiceFor("voice");
  const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  if (mode === "manual" && !ids.includes(id)) void pinManualModel(id, { surface });
  else void modelRegistry.setVoiceRoute({ ids: next });
}

/**
 * Default routing for every turn, and the models pinned to this message only. The chat toolbar, the chat's model chip
 * and the one of the voice window all open this menu; for voice it reads and writes the choice of voice mode.
 */
export function ModelsMenu({ surface = "chat" }: { surface?: RouteSurface }) {
  const all = useModelRegistry();
  const navigate = useNavigate();
  const brainStage = usePreferences().voice.stageModes.brain;
  const own = choiceOf(all, surface);
  const registry = { ...all, routeMode: own.mode, selected: own.ids };
  // Installed / reachable models only by default — the same rule the /models
  // page's "Installed" tab applies. "Show every catalog model" opens it up.
  const [modelQuery, setModelQuery] = useState("");
  const registryGroups = useMemo(() => {
    const groups = groupModels(registry.models, registry.showAll);
    const query = modelQuery.trim().toLowerCase();
    if (!query) return groups;
    return groups
      .map((group) => ({
        ...group,
        models: group.models.filter((model) =>
          `${model.choiceLabel || model.label} ${model.providerName || ""} ${(model.marks || []).join(" ")}`
            .toLowerCase()
            .includes(query),
        ),
      }))
      .filter((group) => group.models.length > 0);
  }, [registry.models, registry.showAll, modelQuery]);
  const selectableCount = useMemo(
    () =>
      groupModels(registry.models, registry.showAll).reduce(
        (count, group) => count + group.models.length,
        0,
      ),
    [registry.models, registry.showAll],
  );
  const hiddenModelCount = registry.showAll
    ? 0
    : registry.models.length - registry.models.filter((m) => m.available).length;

  return (
    <>
      {surface === "voice" && brainStage !== "auto" ? (
        <DropdownMenuLabel className="text-note-sm font-normal text-muted-foreground">
          Voice mode decides first: the brain is set to {brainStage === "local" ? "PC" : brainStage}
          .
        </DropdownMenuLabel>
      ) : null}
      <RouteModeControls
        surface={surface}
        follows={surface === "voice" && all.voiceRoute.follow}
        mode={registry.routeMode}
        showAll={registry.showAll}
        hidden={hiddenModelCount}
        picks={registry.selected.length}
      />

      {/* Sub-section 1: Default brain routing (persistent) */}
      <div className="px-2 py-1">
        <div className="flex items-center justify-between text-note-sm font-bold uppercase text-muted-foreground">
          <span>Default Brain</span>
          <span className="text-meta-sm font-normal lowercase">
            {registry.selected.length ? `${registry.selected.length} picked` : "auto"}
          </span>
        </div>
        <div className="text-note-sm text-muted-foreground">
          {surface === "voice"
            ? "Persistent routing for spoken turns"
            : "Persistent routing for all turns"}
        </div>
      </div>

      <DropdownMenuCheckboxItem
        checked={registry.selected.length === 0}
        onCheckedChange={() =>
          surface === "chat"
            ? modelRegistry.clearSelection()
            : void modelRegistry.setVoiceRoute({ ids: [] })
        }
        onSelect={(e) => e.preventDefault()}
      >
        <span className="truncate">Auto</span>
        <span className="ml-auto text-meta-sm text-muted-foreground">{registry.policy}</span>
      </DropdownMenuCheckboxItem>
      {selectableCount > 8 ? (
        <div className="px-2 py-1">
          <Input
            value={modelQuery}
            onChange={(event) => setModelQuery(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
            placeholder="Search models"
            aria-label="Search models"
            className="h-7 text-note"
          />
        </div>
      ) : null}
      {registryGroups.map((group) => (
        <div key={group.label}>
          <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
            {group.label}
          </DropdownMenuLabel>
          {group.models.map((m) => (
            <DropdownMenuCheckboxItem
              key={m.id}
              checked={registry.selected.includes(m.id)}
              disabled={m.visibility === "disabled" || (m.visibility == null && !m.eligible)}
              onCheckedChange={() => pickModel(surface, m.id)}
              onSelect={(e) => e.preventDefault()}
            >
              <span className="truncate">{m.choiceLabel || m.label}</span>
              <span className="ml-2 shrink-0 text-meta-sm text-muted-foreground">
                {m.badge || (m.type === "local" ? "LOCAL" : "")}
                {m.marks?.length ? ` · ${m.marks.join(", ")}` : ""}
              </span>
              {m.disabledReason ? (
                <span className="ml-auto shrink-0 text-meta-sm text-muted-foreground">
                  {m.disabledReason}
                </span>
              ) : null}
            </DropdownMenuCheckboxItem>
          ))}
        </div>
      ))}
      {registry.hint ? (
        <DropdownMenuLabel className="text-note-sm font-normal normal-case text-muted-foreground">
          {registry.hint}
        </DropdownMenuLabel>
      ) : null}
      {registry.loading ? (
        <div className="px-2 py-1">
          <LoadingState rows={0} />
        </div>
      ) : null}
      {!registry.loading && !registryGroups.length ? (
        <DropdownMenuLabel className="text-note-sm font-normal text-muted-foreground">
          {registry.error ?? "No models detected yet — get one in Models or add an API key."}
        </DropdownMenuLabel>
      ) : null}
      {!registry.loading && !registryGroups.length && registry.error ? (
        <div className="px-2 pb-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-note text-accent"
            onClick={() => modelRegistry.refresh(true)}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            Retry
          </Button>
        </div>
      ) : null}

      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() => void navigate({ to: "/models", search: { section: surface } as never })}
      >
        Open Models <ArrowRight className="ml-auto size-3" />
      </DropdownMenuItem>
      {surface === "chat" ? <TurnModels /> : null}
    </>
  );
}

/** Just for this message: models pinned to the next line only. */
function TurnModels() {
  const modelGroup = useCapabilityGroups().find((g) => g.kind === "models") ?? null;
  const attached = useAttached();
  const attachedIds = attached.map((c) => c.id);
  const attachedModelCount = attached.filter((c) => c.kind === "models").length;
  return (
    <>
      <DropdownMenuSeparator />
      <div className="px-2 py-1">
        <div className="flex items-center justify-between text-note-sm font-bold uppercase text-muted-foreground">
          <span>Just for this message</span>
          <span className="text-meta-sm font-normal lowercase">
            {attachedModelCount ? `${attachedModelCount} pinned` : "none"}
          </span>
        </div>
        <div className="text-note-sm text-muted-foreground">
          Pin models to the composer for this turn only
        </div>
      </div>
      {modelGroup?.items.length ? (
        modelGroup.items.map((item) => (
          <DropdownMenuCheckboxItem
            key={item.id}
            checked={attachedIds.includes(item.id)}
            onCheckedChange={() => composer.toggle(item)}
            onSelect={(e) => e.preventDefault()}
          >
            <span className="truncate">{item.name}</span>
            {item.detail ? (
              <span className="ml-2 truncate text-meta-sm text-muted-foreground">
                {item.detail}
              </span>
            ) : null}
          </DropdownMenuCheckboxItem>
        ))
      ) : (
        <DropdownMenuLabel className="text-note-sm font-normal text-muted-foreground">
          No catalog models installed to pin
        </DropdownMenuLabel>
      )}
      {attachedModelCount ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() =>
              attached.filter((c) => c.kind === "models").forEach((c) => composer.detach(c.id))
            }
          >
            <Trash2 className="size-4" /> Clear turn pinned models
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );
}

export function CapabilitiesMenu() {
  const capabilityGroups = useCapabilityGroups().filter((g) => g.kind !== "models");
  const attached = useAttached();
  const attachedIds = attached.map((c) => c.id);
  const attachedCapabilityCount = attached.filter((c) => c.kind !== "models").length;
  return (
    <>
      <DropdownMenuLabel>Select capabilities</DropdownMenuLabel>
      {capabilityGroups.map((g) => {
        const Icon = GROUP_ICONS[g.kind];
        const count = g.items.filter((item) => attachedIds.includes(item.id)).length;
        return (
          <DropdownMenuSub key={g.kind}>
            <DropdownMenuSubTrigger>
              <Icon className="size-4" /> {g.label}
              <span className="ml-auto text-meta-sm text-muted-foreground">
                {count ? `${count}/${g.items.length}` : g.items.length}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
              {g.items.length === 0 ? (
                <DropdownMenuItem disabled>Nothing installed yet</DropdownMenuItem>
              ) : null}
              {g.items.map((item) => (
                <DropdownMenuCheckboxItem
                  key={item.id}
                  checked={attachedIds.includes(item.id)}
                  onCheckedChange={() => composer.toggle(item)}
                  onSelect={(e) => e.preventDefault()}
                >
                  <span className="truncate">{item.name}</span>
                  {item.detail ? (
                    <span className="ml-2 truncate text-meta-sm text-muted-foreground">
                      {item.detail}
                    </span>
                  ) : null}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      })}
      {attachedCapabilityCount ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() =>
              attached.filter((c) => c.kind !== "models").forEach((c) => composer.detach(c.id))
            }
          >
            <Trash2 className="size-4" /> Clear capabilities
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );
}

/** A click puts the file into this message; the whole Library is one press away. */
export function LibraryMenu() {
  const navigate = useNavigate();
  const [libraryItems, setLibraryItems] = useState(() => library.list());
  useEffect(() => library.subscribe(() => setLibraryItems(library.list())), []);
  return (
    <>
      <div className="flex items-center justify-between px-2 py-1.5">
        <DropdownMenuLabel className="p-0 text-xs font-semibold">Library</DropdownMenuLabel>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-note-sm"
          onClick={() => navigate({ to: "/library" })}
        >
          Open full <ArrowRight className="size-3" />
        </Button>
      </div>
      <DropdownMenuSeparator />
      {libraryItems.length === 0 ? (
        <DropdownMenuItem disabled>No files in Library</DropdownMenuItem>
      ) : (
        libraryItems.slice(0, 6).map((item) => (
          <DropdownMenuItem
            key={item.id}
            title={`Attach ${item.name} to this message`}
            onSelect={() => composer.addAttachment(libraryAttachment(item))}
          >
            <span className="truncate">{item.name}</span>
            <span className="ml-auto text-meta-sm text-muted-foreground">{item.type}</span>
          </DropdownMenuItem>
        ))
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => void navigate({ to: "/library" })}>
        View all in Library ({libraryItems.length})
      </DropdownMenuItem>
    </>
  );
}

function readProjects() {
  const projectsList = projectWorkspaces.list();
  const active = projectWorkspaces.activeId();
  return { projectsList, activeProject: projectsList.find((p) => p.id === active) ?? null };
}

export function ProjectsMenu() {
  const navigate = useNavigate();
  const [{ projectsList, activeProject }, setProjects] = useState(readProjects);
  useEffect(() => projectWorkspaces.subscribe(() => setProjects(readProjects())), []);
  return (
    <>
      <div className="flex items-center justify-between px-2 py-1.5">
        <DropdownMenuLabel className="p-0 text-xs font-semibold">Projects</DropdownMenuLabel>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-note-sm"
          onClick={() => navigate({ to: "/projects" })}
        >
          Open full <ArrowRight className="size-3" />
        </Button>
      </div>
      {activeProject ? (
        <>
          <DropdownMenuSeparator />
          <div className="px-2 py-1">
            <div className="text-note-sm font-bold uppercase text-muted-foreground">
              Active Workspace
            </div>
            <div className="truncate text-xs font-medium text-primary">{activeProject.name}</div>
            <div className="text-meta-sm text-muted-foreground">{activeProject.kind}</div>
          </div>
        </>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
        Workspaces ({projectsList.length})
      </DropdownMenuLabel>
      {projectsList.length === 0 ? (
        <DropdownMenuItem disabled>No project workspaces</DropdownMenuItem>
      ) : (
        projectsList.slice(0, 5).map((p) => (
          <DropdownMenuItem
            key={p.id}
            onSelect={() => {
              void projectWorkspaces.setActive(p.id);
              void navigate({ to: "/projects" });
            }}
          >
            <span className="truncate">{p.name}</span>
            <span className="ml-auto text-meta-sm text-muted-foreground">{p.kind}</span>
          </DropdownMenuItem>
        ))
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => void navigate({ to: "/projects" })}>
        Manage Projects & Workspaces
      </DropdownMenuItem>
    </>
  );
}

export function CommandsMenu({ onInsert }: { onInsert: (command: string) => void }) {
  return (
    <>
      <DropdownMenuLabel>Commands</DropdownMenuLabel>
      {COMMANDS.map((c) => (
        <DropdownMenuItem key={c.cmd} onSelect={() => onInsert(c.cmd)}>
          <span className="font-mono text-xs text-primary">{c.cmd.trim()}</span>
          <span className="ml-2 truncate text-note text-muted-foreground">{c.label}</span>
        </DropdownMenuItem>
      ))}
      <Suspense fallback={null}>
        <PromptMenu onPick={onInsert} />
      </Suspense>
    </>
  );
}
