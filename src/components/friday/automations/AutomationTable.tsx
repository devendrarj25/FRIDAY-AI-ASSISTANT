/** The one list of automations: what it is, when it starts, how it went, and the switch where it lives. */
import { CalendarClock, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DataTable } from "@/components/friday/ui";
import { SOURCES, type Automation } from "@/lib/friday/automations";
import { cannotRun } from "@/lib/friday/automations-host";
import { whenOf } from "@/lib/friday/workflow-agenda";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { SOURCE_ICON } from "./source-icon";
import { StatePill } from "./StatePill";
import type { AutomationsState } from "./use-automations";

export function NextCell({ row, now }: { row: Automation; now: number }) {
  const next = row.nextAfter(now);
  return (
    <span className="flex min-w-[8rem] max-w-[15rem] flex-col whitespace-normal">
      <span className="text-note text-foreground">
        {next
          ? whenOf(next, now)
          : row.on
            ? row.byEvent
              ? "on its event"
              : "—"
            : "not while it is off"}
      </span>
      <span className="line-clamp-2 text-note text-muted-foreground" title={row.starts.join("\n")}>
        {row.starts[0]}
        {row.starts.length > 1 ? ` and ${row.starts.length - 1} more` : ""}
      </span>
    </span>
  );
}

export function LastCell({ row, now }: { row: Automation; now: number }) {
  return row.last ? (
    <span className="flex min-w-[8rem] max-w-[14rem] flex-col whitespace-normal">
      <span className={`text-note ${row.last.ok ? "text-foreground" : "text-destructive"}`}>
        {row.last.ok ? "worked" : "failed"} {relativeTime(row.last.at, now)}
      </span>
      <span
        className="line-clamp-2 break-words text-note text-muted-foreground"
        title={row.last.text}
      >
        {row.last.text}
      </span>
    </span>
  ) : (
    <span className="text-note text-muted-foreground">not yet</span>
  );
}

/** The switch and Run now of one automation, the same in the list and in its details. */
export function RowActions({
  row,
  state,
  compact = false,
}: {
  row: Automation;
  state: AutomationsState;
  /** In the details the name stands above, so the buttons carry words. */
  compact?: boolean;
}) {
  const busy = state.busyOf(row.id);
  const cannot = cannotRun(row);
  return (
    <>
      <span className="flex h-7 items-center" title={row.on ? "Switch it off" : "Switch it on"}>
        <Switch
          checked={row.on}
          disabled={!state.supported || busy !== ""}
          aria-label={`${row.name}: ${row.on ? "on" : "off"}`}
          onCheckedChange={(next) => void state.flip(row, next)}
        />
      </span>
      <span title={cannot || undefined} className="inline-flex">
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          disabled={!state.supported || busy !== "" || cannot !== ""}
          aria-label={`Run ${row.name} now`}
          onClick={() => state.run(row)}
        >
          {busy === "run" ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Play className="size-3" />
          )}
          {compact ? "Run" : "Run now"}
        </Button>
      </span>
    </>
  );
}

export function AutomationTable({
  rows,
  state,
  openId,
  onOpen,
}: {
  rows: readonly Automation[];
  state: AutomationsState;
  openId: string;
  onOpen: (id: string) => void;
}) {
  const { now } = state;
  return (
    <DataTable
      pinLast
      step={20}
      rowKey={(index) => rows[index]?.id ?? index}
      columns={["Automation", "Starts", "Last run", "State", "Do"]}
      rows={rows.map((row) => {
        const Icon = SOURCE_ICON[row.source] ?? CalendarClock;
        return [
          <span
            key="n"
            className="flex min-w-[13rem] max-w-[26rem] flex-col gap-0.5 whitespace-normal 2xl:max-w-[40rem]"
          >
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-foreground">
              <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 break-words font-medium">{row.name}</span>
              <span className="text-note text-muted-foreground">{SOURCES[row.source].one}</span>
              {row.own ? <span className="text-note text-muted-foreground">yours</span> : null}
            </span>
            <span
              className={`line-clamp-2 break-words text-note ${row.why ? "text-warning" : "text-muted-foreground"}`}
              title={row.why || row.about}
            >
              {row.why || row.about}
            </span>
          </span>,
          <NextCell key="w" row={row} now={now} />,
          <LastCell key="l" row={row} now={now} />,
          <span key="s" className="flex flex-col items-start gap-1">
            <StatePill row={row} />
            {row.asks ? <span className="text-note text-muted-foreground">asks first</span> : null}
          </span>,
          <span key="do" className="flex items-center gap-1.5">
            <RowActions row={row} state={state} />
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-haspopup="dialog"
              aria-label={`Details: ${row.name}`}
              data-automation={row.id}
              onClick={() => onOpen(openId === row.id ? "" : row.id)}
            >
              Details
            </Button>
          </span>,
        ];
      })}
    />
  );
}
