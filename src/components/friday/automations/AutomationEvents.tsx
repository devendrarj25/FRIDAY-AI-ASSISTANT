/** Events: what can happen on this PC, who reacts, and the switch that lets FRIDAY notice it at all. */
import { useMemo, useState } from "react";
import { ChevronsDown, RadioTower } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel, LoadingState, ToggleRow } from "@/components/friday/ui";
import { eventRows, type Automation, type EventRow } from "@/lib/friday/automations";
import { TRIGGER_FORMS } from "@/lib/friday/self/workflow-triggers";
import { SOURCE_ICON } from "./source-icon";
import type { AutomationsState } from "./use-automations";

const CHIPS = 6;
/** Events drawn before "Show more". */
const STEP = 10;

function Chips({ rows, onOpen }: { rows: readonly Automation[]; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  return (
    <ul className="flex flex-wrap gap-1.5">
      {(all ? rows : rows.slice(0, CHIPS)).map((row) => {
        const Icon = SOURCE_ICON[row.source];
        return (
          <li key={row.id}>
            <button
              type="button"
              className={`friday-btn inline-flex items-center gap-1.5 rounded-ctl border px-2 py-0.5 text-note transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${row.on ? "border-primary/40 text-foreground" : "border-border text-muted-foreground"}`}
              onClick={() => onOpen(row.id)}
            >
              <Icon className="size-3" aria-hidden="true" />
              {row.name}
            </button>
          </li>
        );
      })}
      {rows.length > CHIPS && !all ? (
        <li>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-note"
            onClick={() => setAll(true)}
          >
            {rows.length - CHIPS} more
          </Button>
        </li>
      ) : null}
    </ul>
  );
}

export function AutomationEvents({
  state,
  onOpen,
  onNew,
}: {
  state: AutomationsState;
  onOpen: (id: string) => void;
  onNew: (event?: string) => void;
}) {
  const { list, toggles, supported } = state;
  const [filter, setFilter] = useState("used");
  const [limit, setLimit] = useState(STEP);
  const events = useMemo(
    () =>
      list
        ? eventRows(list.rows, {
            table: list.table,
            toggles,
            kindsOf: (row) => list.kinds.get(row.id) ?? [],
            needsOf: (kind) => TRIGGER_FORMS[kind as keyof typeof TRIGGER_FORMS]?.needs ?? "",
          })
        : [],
    [list, toggles],
  );
  const used = events.filter((row) => row.live.length);
  const deaf = events.filter((row) => row.senses.some((sense) => !sense.on));
  const pick = (next: string) => {
    setFilter(next);
    setLimit(STEP);
  };
  const shown: EventRow[] = filter === "used" ? used : filter === "switch" ? deaf : events;

  return (
    <HudPanel
      title="What can happen, and who reacts"
      icon={RadioTower}
      hint="an event FRIDAY does not watch starts nothing"
      actions={
        <FilterTabs
          label="Which events"
          value={filter}
          onChange={pick}
          tabs={[
            { key: "used", label: `In use (${used.length})` },
            { key: "switch", label: `Not watched (${deaf.length})` },
            { key: "all", label: `All (${events.length})` },
          ]}
        />
      }
    >
      {!supported ? (
        <EmptyState
          icon={RadioTower}
          title="Events are heard by the desktop app"
          hint="Open FRIDAY on your PC to see them."
        />
      ) : !list ? (
        <LoadingState label="Reading the events…" rows={4} />
      ) : shown.length ? (
        <>
          <ul className="divide-y divide-border/60">
            {shown.slice(0, limit).map((row) => (
              <li
                key={row.key}
                className="grid gap-x-4 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]"
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-sm text-foreground">{row.label}</p>
                  {row.senses.map((sense) => (
                    <ToggleRow
                      key={sense.toggle}
                      label={sense.label}
                      hint={
                        sense.on
                          ? sense.hint
                          : `Off, so FRIDAY does not notice it.${/^off\b/i.test(sense.hint) ? "" : ` ${sense.hint}`}`
                      }
                      on={sense.on}
                      onToggle={() => state.watch(sense.toggle, !sense.on)}
                    />
                  ))}
                </div>
                <div className="min-w-0 space-y-1.5">
                  {row.live.length ? (
                    <>
                      <p className="text-note text-muted-foreground">Reacts now</p>
                      <Chips rows={row.live} onOpen={onOpen} />
                    </>
                  ) : null}
                  {row.waiting.length ? (
                    <>
                      <p className="text-note text-muted-foreground">
                        Would react when turned on or allowed
                      </p>
                      <Chips rows={row.waiting} onOpen={onOpen} />
                    </>
                  ) : null}
                  {row.live.length + row.waiting.length === 0 ? (
                    <p className="text-note text-muted-foreground">Nothing reacts to it yet.</p>
                  ) : null}
                  {row.key in TRIGGER_FORMS ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-note"
                      aria-label={`New automation: ${row.label}`}
                      onClick={() => onNew(row.key)}
                    >
                      New automation on this
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {shown.length > limit ? (
            <div className="flex flex-wrap items-center justify-center gap-2 py-3">
              <span className="text-meta text-muted-foreground">
                Showing {limit} of {shown.length}
              </span>
              <Button size="sm" variant="outline" onClick={() => setLimit(limit + STEP)}>
                <ChevronsDown className="size-4" /> Show {Math.min(STEP, shown.length - limit)} more
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={RadioTower}
          title={
            filter === "used" ? "Nothing reacts to an event yet" : "FRIDAY watches everything here"
          }
          hint={
            filter === "used"
              ? "Look at All to see what can happen, or make an automation that waits for something."
              : "Every event that needs a switch has it on."
          }
          action={
            <Button size="sm" variant="outline" onClick={() => pick("all")}>
              Show all events
            </Button>
          }
        />
      )}
    </HudPanel>
  );
}
