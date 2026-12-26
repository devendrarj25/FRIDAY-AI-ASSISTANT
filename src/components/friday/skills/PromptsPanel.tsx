/**
 * Prompts: requests to FRIDAY that are used again and again, and texts to copy. The ones that come with her and the
 * owner's own stand in one list; each opens in a sheet where its fields are filled, its text or file is given and the
 * answer comes back. The prompts of connected MCP servers have a view of their own.
 */
import { useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FileDown, FileUp, Loader2, MessageSquareQuote, Play, Plus, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LIST_STEP } from "@/components/friday/capability/CapabilityTable";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import type { Page } from "@/components/friday/capability/capability-config";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import {
  DataTable,
  EmptyState,
  HudPanel,
  LoadingState,
  SegmentedControl,
  StatusPill,
} from "@/components/friday/ui";
import { byUse, searchPrompts, type SavedPrompt } from "@/lib/friday/prompt-library";
import { PromptSheet, type PromptTab } from "./PromptSheet";
import { ServerPrompts } from "./ServerPrompts";
import type { SkillsLive } from "./use-skills-live";
import { usePrompts } from "./use-prompts";

const NO_FILTERS = { query: "", status: "all", category: "all", kind: "all", works: "all" };
type Filters = typeof NO_FILTERS;

const inStatus = (prompt: SavedPrompt, status: string) =>
  status === "hidden"
    ? prompt.hidden
    : !prompt.hidden &&
      (status === "all" || (status === "mine" ? prompt.origin === "mine" : prompt.pinned));

export type OpenPrompt = { id: string; tab: PromptTab };

export function PromptsPanel({ page }: { page: Page<SkillsLive> }) {
  const navigate = useNavigate();
  const live = usePrompts({
    onSkill: async (id) => {
      await page.refresh();
      if (id) page.openItem(id);
    },
  });
  const { library, error, loading, prompts, categories } = live;
  const [view, setView] = useState<"library" | "servers">("library");
  const [filters, setAll] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState("used");
  const [open, setOpen] = useState<OpenPrompt | null>(null);
  const [writing, setWriting] = useState<Partial<SavedPrompt> | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // A link (?prompt=, ?group=) is applied while rendering; the page then takes it out of the address.
  const link = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as {
    prompt?: string;
    group?: string;
  };
  const linkKey = `${link.prompt ?? ""}|${link.group ?? ""}`;
  const [applied, setApplied] = useState("|");
  if (applied !== linkKey) {
    setApplied(linkKey);
    if (link.prompt || link.group) setView("library");
    if (link.prompt) setOpen({ id: link.prompt, tab: "use" });
    if (link.group) setAll({ ...NO_FILTERS, category: link.group });
  }

  const set = (patch: Partial<Filters>) => setAll((now) => ({ ...now, ...patch }));
  const shown = useMemo(() => {
    const found = library
      ? filters.query.trim()
        ? searchPrompts(
            {
              ...library,
              // The search of chat leaves hidden ones out; here the status says which are looked at.
              prompts: library.prompts.map((prompt) => ({ ...prompt, hidden: false })),
            },
            filters.query,
          ).map((hit) => library.prompts.find((prompt) => prompt.id === hit.id)!)
        : [...library.prompts].sort(
            sort === "name" ? (a, b) => a.name.localeCompare(b.name) : byUse,
          )
      : [];
    return found.filter(
      (prompt) =>
        inStatus(prompt, filters.status) &&
        (filters.category === "all" || prompt.category === filters.category) &&
        (filters.kind === "all" || prompt.kind === filters.kind) &&
        (filters.works === "all" ||
          (filters.works === "text") === (prompt.material === "text" && prompt.kind === "prompt")),
    );
  }, [library, filters, sort]);
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const count = (status: string) => prompts.filter((prompt) => inStatus(prompt, status)).length;
  const label = new Map(categories.map((one) => [one.key, one.label]));
  const row = open
    ? prompts.find((prompt) => prompt.id === open.id || prompt.base === open.id)
    : null;

  if (!page.supported)
    return (
      <HudPanel title="Prompts" icon={MessageSquareQuote}>
        <EmptyState
          icon={MessageSquareQuote}
          title="Your prompts are kept in the desktop app"
          hint="Open FRIDAY on your PC to use, write and share prompts."
        />
      </HudPanel>
    );

  return (
    <HudPanel
      title="Prompts"
      icon={MessageSquareQuote}
      hint={
        view === "servers"
          ? "what your connected servers offer"
          : library
            ? `${shown.length} shown of ${prompts.length}`
            : "requests you use again and again"
      }
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <SegmentedControl
            label="Where the prompts come from"
            value={view}
            onChange={setView}
            options={[
              { id: "library", label: "Library" },
              { id: "servers", label: "MCP servers" },
            ]}
          />
          <Button
            size="sm"
            className={SMALL_BUTTON}
            disabled={!library}
            onClick={() => setWriting({})}
          >
            <Plus className="size-3.5" />
            New prompt
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!library || live.working("import")}
            title="A .json list of prompts (from here or another program) or a .md file"
            onClick={() => fileRef.current?.click()}
          >
            {live.working("import") ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FileUp className="size-3.5" />
            )}
            Import
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!count("mine") || live.working("export")}
            title={
              count("mine")
                ? "Every prompt and text of your own in one file"
                : "You have no prompt of your own yet"
            }
            onClick={() => live.exportFile()}
          >
            <FileDown className="size-3.5" />
            Export mine
          </Button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".json,.md,.txt,application/json,text/markdown"
            className="hidden"
            aria-label="Prompt files to import"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              if (files.length) void live.importFiles(files);
            }}
          />
        </span>
      }
    >
      {view === "servers" ? (
        <ServerPrompts
          onUse={(prompt) => setWriting(prompt)}
          onConnect={() =>
            void navigate({ to: "/connectors", search: { section: "mcp" } as never })
          }
          saved={prompts}
        />
      ) : !library ? (
        error ? (
          <ErrorState
            title="The prompts could not be read"
            error={error}
            onRetry={() => void live.reload()}
          />
        ) : (
          <LoadingState label="Reading your prompts…" rows={5} />
        )
      ) : (
        <>
          {error ? (
            <p role="alert" className="mb-2 text-xs text-warning">
              This is the last list that was read: {error}
            </p>
          ) : null}
          <CapabilityToolbar
            searchRef={searchRef}
            search={{
              value: filters.query,
              onChange: (query) => set({ query }),
              label: "Search prompts",
              placeholder: "Search prompts in any language…",
            }}
            selects={[
              {
                label: "Kind",
                value: filters.kind,
                options: [
                  { key: "all", label: "Prompts and texts" },
                  { key: "prompt", label: "Prompts" },
                  { key: "text", label: "Texts to copy" },
                ],
                onChange: (kind) => set({ kind }),
              },
              {
                label: "Works on",
                value: filters.works,
                options: [
                  { key: "all", label: "Anything" },
                  { key: "text", label: "A text or file" },
                  { key: "words", label: "Your words" },
                ],
                onChange: (works) => set({ works }),
              },
              {
                label: "Sort",
                value: sort,
                options: [
                  { key: "used", label: "Pinned and used" },
                  { key: "name", label: "Name" },
                ],
                onChange: setSort,
              },
            ]}
            status={{
              value: filters.status,
              onChange: (status) => set({ status }),
              tabs: [
                { key: "all", label: `All (${count("all")})` },
                { key: "mine", label: `Mine (${count("mine")})` },
                { key: "pinned", label: `Pinned (${count("pinned")})` },
                { key: "hidden", label: `Hidden (${count("hidden")})` },
              ],
            }}
            category={{
              value: filters.category,
              onChange: (category) => set({ category }),
              tabs: [
                { key: "all", label: "All" },
                ...categories.filter((one) =>
                  prompts.some((prompt) => prompt.category === one.key && !prompt.hidden),
                ),
              ],
            }}
            filtered={filtered}
            onClear={() => setAll(NO_FILTERS)}
          />
          {shown.length ? (
            <DataTable
              pinLast
              step={LIST_STEP}
              rowKey={(index) => shown[index]?.id ?? index}
              columns={["Prompt", "In chat", "Used", "Do"]}
              rows={shown.map((prompt) => [
                <span
                  key="n"
                  className="flex min-w-[15rem] max-w-[34rem] flex-col gap-0.5 whitespace-normal 2xl:max-w-[52rem]"
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-foreground">
                    <button
                      type="button"
                      aria-label={`${prompt.pinned ? "Unpin" : "Pin"} ${prompt.name}`}
                      aria-pressed={prompt.pinned}
                      title={prompt.pinned ? "Pinned: shown first" : "Pin: show it first"}
                      disabled={live.working(prompt.id)}
                      className="shrink-0 rounded-ctl text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={() => void live.mark(prompt, { pinned: !prompt.pinned })}
                    >
                      <Star
                        className={`size-3.5 ${prompt.pinned ? "fill-current text-primary" : ""}`}
                      />
                    </button>
                    <span className="min-w-0 break-words font-medium">{prompt.name}</span>
                    <span className="text-note text-muted-foreground">
                      {label.get(prompt.category) ?? "Mine"}
                      {prompt.material === "text" && prompt.kind === "prompt"
                        ? " · works on a text or file"
                        : ""}
                    </span>
                    {prompt.origin === "mine" ? (
                      <StatusPill label={prompt.base ? "your version" : "yours"} tone="accent" />
                    ) : null}
                    {prompt.kind === "text" ? (
                      <StatusPill label="text to copy" tone="muted" />
                    ) : null}
                  </span>
                  <span className="line-clamp-2 break-words text-note text-muted-foreground">
                    {prompt.about || prompt.text.replace(/\s+/g, " ").slice(0, 160)}
                  </span>
                </span>,
                <span key="w" className="font-mono text-xs text-primary">
                  {prompt.keyword ? `/${prompt.keyword}` : "—"}
                </span>,
                <span key="u" className="flex flex-col">
                  <span className="font-mono text-xs text-foreground">{prompt.uses}</span>
                  <span className="text-note text-muted-foreground">
                    {relativeTime(prompt.usedAt || null, page.now)}
                  </span>
                </span>,
                <span key="do" className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-haspopup="dialog"
                    aria-label={`Use ${prompt.name}`}
                    onClick={() => setOpen({ id: prompt.id, tab: "use" })}
                  >
                    <Play className="size-3" />
                    Use
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-haspopup="dialog"
                    aria-label={`Edit ${prompt.name}`}
                    onClick={() => setOpen({ id: prompt.id, tab: "text" })}
                  >
                    Edit
                  </Button>
                </span>,
              ])}
            />
          ) : (
            <EmptyState
              icon={MessageSquareQuote}
              title={filtered ? "No prompt fits these filters" : "No prompt here yet"}
              hint={
                filtered
                  ? "Clear the filters, or write one for it."
                  : "Write one, or bring in a file with prompts."
              }
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => (filtered ? setAll(NO_FILTERS) : setWriting({}))}
                >
                  {filtered ? "Clear filters" : "New prompt"}
                </Button>
              }
            />
          )}
        </>
      )}

      {row && open ? (
        <PromptSheet
          key={row.id}
          prompt={row}
          tab={open.tab}
          onTab={(tab) => setOpen({ id: row.id, tab })}
          live={live}
          onClose={() => setOpen(null)}
          onSaved={(id) => setOpen({ id, tab: "text" })}
        />
      ) : null}
      {writing ? (
        <PromptSheet
          prompt={null}
          start={writing}
          tab="text"
          onTab={() => undefined}
          live={live}
          onClose={() => setWriting(null)}
          onSaved={(id) => {
            setWriting(null);
            setOpen({ id, tab: "use" });
          }}
        />
      ) : null}
      {open && !row && library && !loading ? (
        <p role="alert" className="mt-2 text-xs text-warning">
          That prompt is not in the library any more.
        </p>
      ) : null}
    </HudPanel>
  );
}
