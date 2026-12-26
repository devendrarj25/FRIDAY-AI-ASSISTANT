/** One automation opened over the page: what starts it, what stops it, its time, its runs, and the place it lives. */
import { useState, type FormEvent } from "react";
import { ExternalLink, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusPill, ToggleRow } from "@/components/friday/ui";
import { SOURCES, type Automation } from "@/lib/friday/automations";
import { changeTime } from "@/lib/friday/automations-host";
import { agentMemory } from "@/lib/friday/self/agent-memory";
import { senseSwitch } from "@/lib/friday/senses";
import { whenOf } from "@/lib/friday/workflow-agenda";
import { DetailsSheet, Trouble } from "../capability/DetailsSheet";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { RowActions } from "./AutomationTable";
import { StatePill } from "./StatePill";
import type { AutomationsState } from "./use-automations";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "runs", label: "Runs" },
];

/** Another time, in the owner's own words. */
function TimeField({ row, state }: { row: Automation; state: AutomationsState }) {
  const [words, setWords] = useState(row.when ?? "");
  const busy = state.busyOf(row.id) === "time";
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (words.trim()) void state.hold(row, "time", () => changeTime(row, words.trim()));
  };
  return (
    <form onSubmit={save} className="space-y-1">
      <label className="block text-note text-foreground" htmlFor="automation-time">
        Another time
      </label>
      <span className="flex gap-2">
        <Input
          id="automation-time"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          placeholder={
            row.source === "reminder"
              ? "tomorrow 5 pm, every Monday 9 am"
              : "daily 9 am, every Monday 8 am, every 15 minutes"
          }
          className="h-8 max-w-md text-xs"
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          className="h-8"
          disabled={busy || !words.trim()}
        >
          {busy ? "Saving…" : "Save the time"}
        </Button>
      </span>
      <p className="text-note text-muted-foreground">
        Hindi and Hinglish work too: har somvar 8 baje.
      </p>
    </form>
  );
}

export function AutomationDetails({
  row,
  state,
  onClose,
}: {
  row: Automation;
  state: AutomationsState;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("overview");
  const { now, toggles } = state;
  const next = row.nextAfter(now);
  const source = SOURCES[row.source];
  const runs = (state.list?.activity ?? []).filter(
    (run) => run.source === row.source && run.name === row.name,
  );
  const removable =
    row.own || (row.source === "agent" && Boolean(agentMemory.choice(row.ref).schedule));
  return (
    <DetailsSheet
      title={row.name}
      badges={
        <>
          <StatePill row={row} />
          <StatusPill label={source.one} tone="muted" />
          {row.asks ? <StatusPill label="asks first" tone="warning" /> : null}
        </>
      }
      summary={row.about || row.starts[0] || ""}
      header={
        <div className="space-y-2">
          {row.why ? (
            <Trouble>
              <p>{row.why}</p>
              <span className="flex flex-wrap gap-2">
                {row.gaveUp ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    onClick={() => void state.flip(row, true)}
                  >
                    Let it start again
                  </Button>
                ) : null}
                {row.needsYes ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    disabled={state.busyOf(row.id) !== ""}
                    onClick={() => void state.allow(row)}
                  >
                    See what it asks for
                  </Button>
                ) : null}
                {row.last?.route ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    onClick={() => state.goto(row.last!.route!)}
                  >
                    Open the last run
                  </Button>
                ) : null}
              </span>
            </Trouble>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <RowActions row={row} state={state} />
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => state.goto(row.route)}
            >
              <ExternalLink className="size-3" />
              Open on {source.page}
            </Button>
            {removable ? (
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                disabled={state.busyOf(row.id) !== ""}
                onClick={() => void state.remove(row).then((gone) => gone && onClose())}
              >
                <Trash2 className="size-3" />
                {row.source === "agent" ? "Take its time away" : "Remove"}
              </Button>
            ) : null}
          </div>
        </div>
      }
      tabs={TABS.map((entry) => (entry.key === "runs" ? { ...entry, count: runs.length } : entry))}
      value={tab}
      onTab={setTab}
      onClose={onClose}
      idPrefix="automation"
      backTo={`[data-automation="${CSS.escape(row.id)}"]`}
    >
      {tab === "overview" ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-meta">
            <dt className="text-muted-foreground">Starts</dt>
            <dd className="space-y-0.5 text-foreground">
              {row.starts.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </dd>
            <dt className="text-muted-foreground">Next</dt>
            <dd className="text-foreground">
              {next
                ? whenOf(next, now)
                : row.on
                  ? row.byEvent
                    ? "when it happens"
                    : "no time ahead"
                  : "not while it is off"}
            </dd>
            <dt className="text-muted-foreground">Last run</dt>
            <dd className="break-words text-foreground">
              {row.last
                ? `${row.last.ok ? "worked" : "failed"} ${relativeTime(row.last.at, now)}${row.last.text ? `: ${row.last.text}` : ""}`
                : "not yet"}
            </dd>
            <dt className="text-muted-foreground">Lives in</dt>
            <dd className="text-foreground">{source.page}</dd>
          </dl>
          {row.silent.map((toggle) => {
            const sense = senseSwitch(toggle);
            return (
              <ToggleRow
                key={toggle}
                label={sense?.label ?? toggle}
                hint={`It listens to this. ${sense?.hint ?? ""}`}
                on={toggles[toggle] === true}
                onToggle={() => state.watch(toggle, toggles[toggle] !== true)}
              />
            );
          })}
          {row.when !== undefined ? <TimeField key={row.when} row={row} state={state} /> : null}
          {row.source === "plugin" || (row.source === "workflow" && row.when === undefined) ? (
            <p className="text-note text-muted-foreground">
              What starts it is set on the {source.page} page.
            </p>
          ) : null}
        </div>
      ) : runs.length ? (
        <ul className="divide-y divide-border/60">
          {runs.slice(0, 50).map((run) => (
            <li key={run.key} className="flex items-start gap-2 py-2 text-meta">
              <StatusPill
                label={run.ok ? "worked" : "failed"}
                tone={run.ok ? "accent" : "destructive"}
              />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-foreground">{run.text}</span>
                <span className="text-note text-muted-foreground">
                  {new Date(run.at).toLocaleString()} · {run.by}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                onClick={() => state.goto(run.route)}
              >
                Open
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-muted-foreground">
          No run is kept yet. {next ? `The next one is ${whenOf(next, now)}.` : ""}
        </p>
      )}
    </DetailsSheet>
  );
}
