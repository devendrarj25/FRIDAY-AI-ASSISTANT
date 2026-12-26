/** What FRIDAY learned from real runs: what waits for a yes, the list with a search, and work she still has to finish. */
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Brain, SearchX, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, StatusPill, toneForStatus } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { toneText } from "@/components/friday/tones";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  brainKnowledge,
  knowledgeStatus,
  type BrainEntry,
} from "@/lib/friday/brain/knowledge-base";
import { meaningWords } from "@/lib/friday/brain/tool-phrases";
import { useBrainKnowledge } from "@/lib/friday/brain/use-brain-memory";
import { relative } from "./brain-words";
import { WebResearchPanel } from "./WebResearchPanel";

const ImportBar = lazy(() =>
  import("@/components/friday/ImportBar").then((m) => ({ default: m.ImportBar })),
);

const STATUSES = [
  { key: "all", label: "All" },
  { key: "permanent", label: "Permanent" },
  { key: "doubt", label: "In doubt" },
] as const;
type Status = (typeof STATUSES)[number]["key"];

const hasStatus = (entry: BrainEntry, status: Status) =>
  status === "all" ||
  (status === "permanent" ? entry.permanent : knowledgeStatus(entry) !== "known");

/** Asks first: knowledge has no copy to bring back from. */
async function forget(entry: BrainEntry): Promise<boolean> {
  const yes = await askConfirm({
    title: "Forget this?",
    lines: [entry.title, "FRIDAY may learn it again from a later run. This cannot be undone."],
    confirmLabel: "Forget",
    destructive: true,
  });
  if (!yes) return false;
  if (brainKnowledge.forget(entry.id)) toast.success("Forgotten");
  else toast.error("That entry is gone already.");
  return true;
}

export function KnowledgeSection() {
  const knowledge = useBrainKnowledge();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [kind, setKind] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const kinds = [...new Set(knowledge.entries.map((entry) => entry.kind))].sort();
  const shown = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    const words = wanted ? meaningWords(wanted) : [];
    return knowledge.entries.filter((entry) => {
      if (!hasStatus(entry, status) || (kind !== "all" && entry.kind !== kind)) return false;
      if (!wanted) return true;
      const hay = `${entry.title} ${entry.body} ${entry.source}`;
      if (hay.toLowerCase().includes(wanted)) return true;
      const held = new Set(meaningWords(hay));
      return words.length > 0 && words.every((word) => held.has(word));
    });
  }, [knowledge.entries, query, status, kind]);
  const filtered = query.trim() !== "" || status !== "all" || kind !== "all";
  const clear = () => {
    setQuery("");
    setStatus("all");
    setKind("all");
  };
  const unfinished = knowledge.tasks.filter((task) => task.status !== "done");
  const open = knowledge.entries.find((entry) => entry.id === openId);

  return (
    <>
      {knowledge.consent.length ? (
        <HudPanel title="Awaiting your consent" hint={`${knowledge.consent.length} pending`}>
          <ul className="space-y-3">
            {knowledge.consent.map((req) => (
              <li
                key={req.id}
                className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3 last:border-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">{req.title}</p>
                  <p className="mt-1 break-words text-xs text-muted-foreground">{req.body}</p>
                  <p className="mt-1 text-meta-sm text-muted-foreground">
                    {req.reason} · {relative(req.at)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Deny: ${req.title}`}
                    onClick={() => {
                      brainKnowledge.decideConsent(req.id, false);
                      toast.success("Not remembered");
                    }}
                  >
                    Deny
                  </Button>
                  <Button
                    size="sm"
                    aria-label={`Remember it: ${req.title}`}
                    onClick={() => {
                      if (brainKnowledge.decideConsent(req.id, true))
                        toast.success("Remembered for good");
                      else toast.error("That request is gone already.");
                    }}
                  >
                    Remember it
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </HudPanel>
      ) : null}

      <HudPanel
        title="What FRIDAY has learned"
        icon={Brain}
        hint={`${shown.length} of ${knowledge.entries.length} · updated ${relative(knowledge.updatedAt)}`}
        className="overflow-visible"
      >
        {knowledge.entries.length ? (
          <CapabilityToolbar
            search={{
              value: query,
              onChange: setQuery,
              label: "Search what FRIDAY learned",
              placeholder: "Search what she learned, in any language…",
            }}
            searchRef={searchRef}
            selects={[
              {
                label: "Kind",
                value: kind,
                options: [
                  { key: "all", label: "Every kind" },
                  ...kinds.map((key) => ({ key, label: key })),
                ],
                onChange: setKind,
              },
            ]}
            status={{
              value: status,
              onChange: (key) => setStatus(key as Status),
              tabs: STATUSES.map((tab) => ({
                key: tab.key,
                label: `${tab.label} (${knowledge.entries.filter((e) => hasStatus(e, tab.key)).length})`,
              })),
            }}
            filtered={filtered}
            onClear={clear}
          />
        ) : null}
        {shown.length ? (
          <DataTable
            pinLast
            columns={["Kind", "Title", "Source", "Confidence", "Do"]}
            rowKey={(index) => shown[index]!.id}
            rows={shown.map((entry) => {
              const state = knowledgeStatus(entry);
              return [
                <StatusPill key="k" label={entry.kind} tone="muted" />,
                <button
                  key="t"
                  type="button"
                  className="block min-w-[14rem] max-w-[34rem] whitespace-normal text-left text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => setOpenId(entry.id)}
                >
                  <span className="line-clamp-2 break-words">
                    {entry.title}
                    {entry.permanent ? (
                      <span className={`ml-2 text-meta-sm ${toneText("accent")}`}>permanent</span>
                    ) : null}
                    {state !== "known" ? (
                      <span className={`ml-2 text-meta-sm ${toneText("warning")}`}>{state}</span>
                    ) : null}
                  </span>
                </button>,
                <span
                  key="s"
                  className="block max-w-[12rem] truncate text-meta text-muted-foreground"
                >
                  {entry.source}
                </span>,
                <span key="c" className="text-meta text-primary">
                  {Math.round(entry.confidence * 100)}%
                </span>,
                <span key="d" className="flex gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Details: ${entry.title}`}
                    onClick={() => setOpenId(entry.id)}
                  >
                    Details
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={`${SMALL_BUTTON} text-destructive`}
                    aria-label={`Forget ${entry.title}`}
                    onClick={() => void forget(entry)}
                  >
                    Forget
                  </Button>
                </span>,
              ];
            })}
          />
        ) : knowledge.entries.length ? (
          <EmptyState
            icon={SearchX}
            title="Nothing matches"
            hint="Change the search, or clear the filters."
            action={
              <Button size="sm" variant="outline" onClick={clear}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Brain}
            title="Nothing learned yet"
            hint="FRIDAY writes knowledge from real runs, never from samples. What you want her to know now goes into Memory."
            action={
              <Button size="sm" variant="outline" asChild>
                <Link to="/memory" search={{ section: "teach" } as never}>
                  Teach her something
                </Link>
              </Button>
            }
          />
        )}
      </HudPanel>

      <div className="grid gap-4 xl:grid-cols-2">
        <HudPanel title="Unfinished work" hint={`${unfinished.length} to resume`}>
          {unfinished.length ? (
            <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {unfinished.map((task) => (
                <li key={task.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-foreground" title={task.goal}>
                    {task.title}
                  </span>
                  <StatusPill label={task.status} tone={toneForStatus(task.status)} />
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    aria-label={`Close ${task.title}`}
                    title="Take it off the list: FRIDAY will not go on with it"
                    onClick={() => {
                      const before = task.status;
                      brainKnowledge.updateTask(task.id, { status: "done" });
                      toast.success("Taken off the list", {
                        action: {
                          label: "Undo",
                          onClick: () => brainKnowledge.updateTask(task.id, { status: before }),
                        },
                      });
                    }}
                  >
                    Close
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-muted-foreground">
              Everything FRIDAY started is finished.
            </p>
          )}
        </HudPanel>
        <WebResearchPanel />
      </div>
      <Suspense fallback={null}>
        <ImportBar target="Brain" />
      </Suspense>
      <p className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
        What you import lands in FRIDAY&apos;s folder on this PC.
        <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
          <Link to="/workspace">Open Folders</Link>
        </Button>
      </p>

      {open ? (
        <DetailsSheet
          title={open.title}
          badges={<StatusPill label={open.kind} tone="muted" />}
          summary={`${open.source} · ${Math.round(open.confidence * 100)}% sure · ${relative(open.updatedAt)}`}
          header={
            <Button
              size="sm"
              variant="outline"
              className={`${SMALL_BUTTON} text-destructive`}
              onClick={async () => {
                if (await forget(open)) setOpenId(null);
              }}
            >
              <Trash2 className="size-3.5" /> Forget
            </Button>
          }
          tabs={[{ key: "text", label: "Details" }]}
          value="text"
          onTab={() => undefined}
          onClose={() => setOpenId(null)}
          idPrefix="knowledge-sheet"
        >
          <p className="whitespace-pre-wrap break-words text-sm text-foreground">{open.body}</p>
          <dl className="mt-4 space-y-2 text-xs text-muted-foreground">
            {[
              ["State", `${knowledgeStatus(open)}${open.permanent ? ", permanent" : ""}`],
              ["Used", `${open.uses} times: helped ${open.hits}, misled ${open.misses}`],
              ["Learned", relative(open.createdAt)],
              ...(open.contradictedBy?.length
                ? [["Disagrees with", `${open.contradictedBy.length} other`]]
                : []),
            ].map(([name, value]) => (
              <div key={name} className="flex gap-3">
                <dt className="w-24 shrink-0">{name}</dt>
                <dd className="text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </DetailsSheet>
      ) : null}
    </>
  );
}
