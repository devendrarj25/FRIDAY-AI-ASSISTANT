/** The next seven days: what the clock starts, day by day, of every owner. */
import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { SOURCES, canStart, weekOf } from "@/lib/friday/automations";
import { clockOf, dayName } from "@/lib/friday/workflow-agenda";
import { SOURCE_ICON } from "./source-icon";
import type { AutomationsState } from "./use-automations";

const FIRST = 8;

export function WeekPanel({
  state,
  onOpen,
  onNew,
}: {
  state: AutomationsState;
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const { list, now, supported } = state;
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const days = list ? weekOf(list.rows, now) : [];
  const waits = list?.rows.filter((row) => canStart(row) && row.byEvent && !row.byTime).length ?? 0;
  return (
    <HudPanel
      title="Next 7 days"
      icon={CalendarClock}
      hint={
        waits
          ? `${waits} more ${waits === 1 ? "waits" : "wait"} for an event, not for a time`
          : "what the clock starts"
      }
    >
      {supported && !list ? (
        <LoadingState label="Reading the times…" rows={4} />
      ) : days.length ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {days.map((day) => {
            const rows = open.has(day.start) ? day.rows : day.rows.slice(0, FIRST);
            return (
              <section
                key={day.start}
                aria-label={dayName(day.start, now)}
                className="rounded-ctl border border-primary/20 p-2"
              >
                <h3 className="label-xs mb-1 flex justify-between text-primary">
                  {dayName(day.start, now)}
                  <span className="text-muted-foreground">{day.rows.length}</span>
                </h3>
                <ul className="space-y-0.5">
                  {rows.map(({ automation, times, more }) => {
                    const Icon = SOURCE_ICON[automation.source];
                    return (
                      <li key={automation.id}>
                        <button
                          type="button"
                          title={`${SOURCES[automation.source].one}: ${automation.starts[0]}`}
                          className="friday-btn flex w-full items-baseline gap-2 rounded-ctl px-1 py-0.5 text-left transition-colors hover:bg-primary/6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          onClick={() => onOpen(automation.id)}
                        >
                          <span className="shrink-0 font-mono text-note text-primary">
                            {times.map(clockOf).join(" ")}
                            {more ? " …" : ""}
                          </span>
                          <Icon
                            className="size-3 shrink-0 self-center text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 truncate text-meta text-foreground">
                            {automation.name}
                          </span>
                          {automation.asks ? (
                            <span className="ml-auto shrink-0 text-note text-muted-foreground">
                              asks
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {day.rows.length > FIRST && !open.has(day.start) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-1 h-7 px-2 text-note"
                    onClick={() => setOpen(new Set(open).add(day.start))}
                  >
                    Show {day.rows.length - FIRST} more
                  </Button>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={CalendarClock}
          title={
            supported ? "Nothing starts by the clock this week" : "Times run in the desktop app"
          }
          hint={
            supported
              ? "Give something a time: a reminder, a workflow or an agent."
              : "Open FRIDAY on your PC to see the week."
          }
          action={
            supported ? (
              <Button size="sm" onClick={onNew}>
                New automation
              </Button>
            ) : undefined
          }
        />
      )}
    </HudPanel>
  );
}
