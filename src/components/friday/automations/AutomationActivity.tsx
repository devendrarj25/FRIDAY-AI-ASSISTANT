/** What ran, of every owner, newest first: what started it, whether it worked, and the place that shows it whole. */
import { useState } from "react";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatusPill,
} from "@/components/friday/ui";
import { SOURCES, type AutomationSource } from "@/lib/friday/automations";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { SOURCE_ICON } from "./source-icon";
import type { AutomationsState } from "./use-automations";

const PAGE = 25;

export function AutomationActivity({ state }: { state: AutomationsState }) {
  const [filter, setFilter] = useState("alone");
  const [source, setSource] = useState("all");
  const [limit, setLimit] = useState(PAGE);
  const all = state.list?.activity ?? [];
  const mine = all.filter((row) => source === "all" || row.source === source);
  const fits = {
    alone: mine.filter((row) => row.alone && row.source !== "upkeep"),
    failed: mine.filter((row) => !row.ok),
    all: mine,
  };
  const rows = fits[filter as keyof typeof fits] ?? mine;
  const kinds = (Object.keys(SOURCES) as AutomationSource[]).filter((key) =>
    all.some((row) => row.source === key),
  );
  return (
    <HudPanel
      title="What ran"
      icon={History}
      hint={state.list ? `${rows.length} shown of ${all.length}` : ""}
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <FilterTabs
            label="Which runs"
            value={filter}
            onChange={(key) => {
              setFilter(key);
              setLimit(PAGE);
            }}
            tabs={[
              { key: "alone", label: `By itself (${fits.alone.length})` },
              { key: "failed", label: `Failed (${fits.failed.length})` },
              { key: "all", label: `All (${mine.length})` },
            ]}
          />
          <select
            aria-label="Kind"
            value={source}
            className={SELECT_CLASS}
            onChange={(event) => {
              setSource(event.target.value);
              // Her upkeep is not in "By itself": choosing it alone shows it.
              if (event.target.value === "upkeep" && filter === "alone") setFilter("all");
            }}
          >
            <option value="all">Any kind</option>
            {kinds.map((key) => (
              <option key={key} value={key}>
                {SOURCES[key].many}
              </option>
            ))}
          </select>
        </span>
      }
    >
      {state.supported && !state.list ? (
        <LoadingState label="Reading the runs…" rows={4} />
      ) : rows.length ? (
        <>
          <DataTable
            pinLast
            rowKey={(index) => rows[index]?.key ?? index}
            columns={["When", "What", "Started by", "How it went", ""]}
            rows={rows.slice(0, limit).map((row) => {
              const Icon = SOURCE_ICON[row.source];
              return [
                <span
                  key="t"
                  className="text-note text-muted-foreground"
                  title={new Date(row.at).toLocaleString()}
                >
                  {relativeTime(row.at, state.now)}
                </span>,
                <span
                  key="n"
                  className="flex min-w-[10rem] items-center gap-2 whitespace-normal text-foreground"
                >
                  <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  {row.name}
                </span>,
                <span
                  key="b"
                  className="block max-w-[14rem] whitespace-normal text-note text-muted-foreground"
                >
                  {row.by}
                </span>,
                <span key="r" className="flex max-w-[34rem] items-start gap-2 whitespace-normal">
                  <StatusPill
                    label={row.ok ? "worked" : "failed"}
                    tone={row.ok ? "accent" : "destructive"}
                  />
                  <span
                    className="line-clamp-2 break-words text-note text-muted-foreground"
                    title={row.text}
                  >
                    {row.text}
                  </span>
                </span>,
                <Button
                  key="o"
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  aria-label={`Open ${row.name}`}
                  onClick={() => state.goto(row.route)}
                >
                  Open
                </Button>,
              ];
            })}
          />
          {rows.length > limit ? (
            <Button
              size="sm"
              variant="ghost"
              className="mt-2"
              onClick={() => setLimit(limit + PAGE)}
            >
              Show {Math.min(PAGE, rows.length - limit)} more
            </Button>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={History}
          title={filter === "failed" ? "Nothing failed" : "Nothing ran by itself yet"}
          hint={
            filter === "failed"
              ? "Every run that is still kept worked."
              : "What starts at a time or on an event is listed here with its result."
          }
        />
      )}
    </HudPanel>
  );
}
