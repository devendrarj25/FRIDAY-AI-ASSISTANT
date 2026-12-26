/** Schedule & triggers: what starts in the next seven days, and every workflow that can start by itself. */
import { useState } from "react";
import { CalendarClock, Pencil, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, FilterTabs, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import type { WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import { nextRunOf } from "@/lib/friday/self/workflow-schedule";
import { TRIGGER_FORMS, workflowPause } from "@/lib/friday/self/workflow-triggers";
import { agendaOf, clockOf, dayName, whenOf } from "@/lib/friday/workflow-agenda";
import { SMALL_BUTTON } from "../tools/tool-button";
import { triggersOf } from "./pack-of";
import { TriggerRows } from "./TriggerRows";

const STEP = 12;

/** Time and events are two different questions, so they are two filters. */
const FILTERS = [
  { key: "all", label: "All" },
  { key: "on", label: "On" },
  { key: "time", label: "By time" },
  { key: "event", label: "By an event" },
  { key: "off", label: "Off" },
] as const;

function fits(pack: WorkflowPackManifest, filter: string): boolean {
  const kinds = triggersOf(pack).map((trigger) => trigger.kind);
  if (filter === "on") return pack.enabled;
  if (filter === "off") return !pack.enabled;
  if (filter === "time") return kinds.includes("schedule");
  if (filter === "event") return kinds.some((kind) => kind !== "schedule");
  return true;
}

export function SchedulePanel({
  packs,
  loading,
  supported,
  now,
  busyIds,
  onOpen,
  onEdit,
  onNew,
  onSwitch,
  onChanged,
}: {
  packs: readonly WorkflowPackManifest[];
  loading: boolean;
  supported: boolean;
  now: number;
  /** Workflows whose switch is being saved. */
  busyIds: ReadonlySet<string>;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  onNew: () => void;
  onSwitch: (id: string) => void;
  onChanged: () => unknown;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(STEP);
  const timed = packs.filter((pack) => triggersOf(pack).length);
  const needle = query.trim().toLowerCase();
  const rows = timed
    .filter((pack) => fits(pack, filter))
    .filter(
      (pack) =>
        !needle ||
        `${pack.name} ${triggersOf(pack)
          .map((trigger) => `${TRIGGER_FORMS[trigger.kind].label} ${trigger.when ?? ""}`)
          .join(" ")}`
          .toLowerCase()
          .includes(needle),
    )
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  const days = agendaOf(packs, now, { paused: (id) => workflowPause(id) > 0 });

  if (loading) return <LoadingState label="Reading your workflows…" rows={4} />;
  return (
    <>
      <HudPanel title="Next seven days" icon={CalendarClock} hint="workflows that are on">
        {days.length ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {days.map((day) => (
              <section
                key={day.start}
                aria-label={dayName(day.start, now)}
                className="rounded-ctl border border-primary/20 p-2"
              >
                <h3 className="label-xs mb-1 text-primary">{dayName(day.start, now)}</h3>
                <ul className="space-y-0.5">
                  {day.rows.map((row) => (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="friday-btn flex w-full items-baseline gap-2 rounded-ctl px-1 py-0.5 text-left transition-colors hover:bg-primary/6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={() => onOpen(row.id)}
                      >
                        <span className="shrink-0 font-mono text-note text-primary">
                          {row.times.map(clockOf).join(" ")}
                          {row.more ? " …" : ""}
                        </span>
                        <span className="min-w-0 truncate text-meta text-foreground">
                          {row.name}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={CalendarClock}
            title="Nothing starts by the clock this week"
            hint={
              timed.length
                ? "Turn on a workflow below that has a time, or give one of yours a time."
                : "Give a workflow a time and turn it on."
            }
            action={
              <Button size="sm" variant="outline" onClick={onNew}>
                New workflow
              </Button>
            }
          />
        )}
      </HudPanel>
      <HudPanel
        title="What starts them"
        icon={Zap}
        hint="one that changes something always waits for your yes"
        actions={
          <FilterTabs
            value={filter}
            onChange={(next) => {
              setFilter(next);
              setLimit(STEP);
            }}
            tabs={FILTERS.map(({ key, label }) => ({
              key,
              label: `${label} (${timed.filter((pack) => fits(pack, key)).length})`,
            }))}
          />
        }
      >
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search a workflow or a time…"
          aria-label="Search what starts by itself"
          className="mb-3 h-8 max-w-md text-xs"
        />
        {rows.length ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {rows.slice(0, limit).map((pack) => {
              const next = pack.enabled ? nextRunOf(pack, now) : null;
              return (
                <section
                  key={pack.id}
                  aria-label={pack.name}
                  className="rounded-ctl border border-primary/20 px-3 py-2"
                >
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 break-words text-meta font-medium text-foreground">
                      {pack.name}
                    </h3>
                    <StatusPill
                      label={pack.enabled ? "on" : "off"}
                      tone={pack.enabled ? "accent" : "muted"}
                    />
                    {next ? (
                      <span className="text-note text-muted-foreground">
                        next {whenOf(next, now)}
                      </span>
                    ) : null}
                    <span className="ml-auto flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className={SMALL_BUTTON}
                        disabled={!supported || busyIds.has(pack.id)}
                        aria-label={`${pack.enabled ? "Turn off" : "Turn on"} ${pack.name}`}
                        onClick={() => onSwitch(pack.id)}
                      >
                        {pack.enabled ? "Turn off" : "Turn on"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={SMALL_BUTTON}
                        aria-label={`Change when ${pack.name} starts`}
                        onClick={() => onEdit(pack.id)}
                      >
                        <Pencil className="size-3" />
                        Change
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className={SMALL_BUTTON}
                        aria-label={`Details: ${pack.name}`}
                        onClick={() => onOpen(pack.id)}
                      >
                        Details
                      </Button>
                    </span>
                  </div>
                  <TriggerRows
                    pack={pack}
                    supported={supported}
                    onChanged={onChanged}
                    sayOff={false}
                  />
                </section>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={Zap}
            title={timed.length ? "None match this filter." : "No workflow starts by itself yet"}
            hint={
              timed.length
                ? "Change the filter or the search."
                : "In the Builder a workflow gets a time, a folder to watch, words you say, and more."
            }
          />
        )}
        {rows.length > limit ? (
          <Button
            size="sm"
            variant="ghost"
            className="mt-2"
            onClick={() => setLimit(limit + STEP * 2)}
          >
            Show {Math.min(STEP * 2, rows.length - limit)} more
          </Button>
        ) : null}
      </HudPanel>
    </>
  );
}
