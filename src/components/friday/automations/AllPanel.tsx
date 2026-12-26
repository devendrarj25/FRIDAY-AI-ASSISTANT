/** Everything that starts by itself in one list: what needs a look first, then what starts next. */
import { useDeferredValue, useRef, useState } from "react";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/friday/PageStates";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import {
  NO_AUTOMATION_FILTER,
  SOURCES,
  filterAutomations,
  hasStatus,
  type AutomationSource,
} from "@/lib/friday/automations";
import { AUTOMATION_STATUSES, type AutomationStatus } from "@/lib/friday/automations-sections";
import { CapabilityToolbar } from "../capability/CapabilityToolbar";
import { AutomationTable } from "./AutomationTable";
import type { AutomationsState } from "./use-automations";

const PAGE = 25;
const STATUS_WORDS: Record<AutomationStatus, string> = {
  all: "All",
  on: "Active",
  paused: "Paused",
  attention: "Needs attention",
  ready: "Ready to turn on",
};

export function AllPanel({
  state,
  status,
  onStatus,
  openId,
  onOpen,
  onNew,
}: {
  state: AutomationsState;
  status: AutomationStatus;
  onStatus: (status: AutomationStatus) => void;
  openId: string;
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const [filter, setFilter] = useState(NO_AUTOMATION_FILTER);
  const [limit, setLimit] = useState(PAGE);
  const searchRef = useRef<HTMLInputElement>(null);
  const { list, supported, error } = state;
  const rows = list?.rows ?? [];
  const query = useDeferredValue(filter.query);
  const shown = filterAutomations(rows, { ...filter, query, status });
  const narrowed = filterAutomations(rows, { ...filter, query, status: "all" });
  const present = (Object.keys(SOURCES) as AutomationSource[]).filter((source) =>
    rows.some((row) => row.source === source),
  );
  const filtered =
    filter.query !== "" || filter.source !== "all" || filter.start !== "all" || status !== "all";
  const clear = () => {
    setFilter(NO_AUTOMATION_FILTER);
    onStatus("all");
  };

  return (
    <HudPanel
      title="What starts by itself"
      icon={CalendarClock}
      hint={list ? `${shown.length} shown of ${rows.length}` : ""}
    >
      {!supported ? (
        <EmptyState
          icon={CalendarClock}
          title="Automations run in the desktop app"
          hint="Open FRIDAY on your PC to see what starts by itself, and to switch it."
        />
      ) : (
        <>
          <CapabilityToolbar
            search={{
              value: filter.query,
              onChange: (text) => {
                setFilter({ ...filter, query: text });
                setLimit(PAGE);
              },
              label: "Search automations",
              placeholder: "Search a name, a time or an event…",
              hint: "A search also looks at what is ready but off.",
            }}
            searchRef={searchRef}
            selects={[
              {
                label: "Kind",
                value: filter.source,
                options: [
                  { key: "all", label: "Any kind" },
                  ...present.map((source) => ({
                    key: source,
                    label: `${SOURCES[source].many} (${rows.filter((row) => row.source === source).length})`,
                  })),
                ],
                onChange: (source) => setFilter({ ...filter, source }),
              },
              {
                label: "Starts",
                value: filter.start,
                options: [
                  { key: "all", label: "Any way" },
                  { key: "time", label: "At a time" },
                  { key: "event", label: "On an event" },
                ],
                onChange: (start) => setFilter({ ...filter, start }),
              },
            ]}
            status={{
              value: status,
              tabs: AUTOMATION_STATUSES.map((key) => ({
                key,
                label: `${STATUS_WORDS[key]} (${(query && key === "all" ? narrowed : rows.filter((row) => hasStatus(row, key))).length})`,
              })),
              onChange: (key) => {
                setLimit(PAGE);
                onStatus(key as AutomationStatus);
              },
            }}
            filtered={filtered}
            onClear={clear}
          />
          {error && !list ? (
            <ErrorState
              title="The automations could not be read"
              error={error}
              onRetry={() => void state.refresh()}
            />
          ) : !list ? (
            <LoadingState label="Reading what starts by itself…" rows={5} />
          ) : shown.length ? (
            <>
              <AutomationTable
                rows={shown.slice(0, limit)}
                state={state}
                openId={openId}
                onOpen={onOpen}
              />
              {shown.length > limit ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-2"
                  onClick={() => setLimit(limit + PAGE)}
                >
                  Show {Math.min(PAGE, shown.length - limit)} more
                </Button>
              ) : null}
            </>
          ) : (
            <EmptyState
              icon={CalendarClock}
              title={filtered ? "None match this filter." : "Nothing starts by itself yet"}
              hint={
                filtered
                  ? "Change the filter or the search."
                  : "Say one sentence, take a ready-made one, or turn on one that ships with FRIDAY."
              }
              action={
                filtered ? (
                  <Button size="sm" variant="outline" onClick={clear}>
                    Clear filters
                  </Button>
                ) : (
                  <span className="flex flex-wrap justify-center gap-2">
                    <Button size="sm" onClick={onNew}>
                      New automation
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => onStatus("ready")}>
                      See what is ready
                    </Button>
                  </span>
                )
              }
            />
          )}
        </>
      )}
    </HudPanel>
  );
}
