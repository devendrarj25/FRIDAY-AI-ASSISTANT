/** Team & memory: who does what, whom an agent may call for help, where and when each one works, and what it remembers. */
import { useState } from "react";
import { Brain, SlidersHorizontal, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatusPill,
} from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { agentMemory } from "@/lib/friday/self/agent-memory";
import { describeSchedule } from "@/lib/friday/self/workflow-schedule";
import { LIST_STEP } from "../capability/CapabilityTable";
import { SELECT_CLASS } from "../tools/tool-args";
import { matchesStatus, statePill } from "../tools/tool-model";
import { memorySpace, partLabel, partTree } from "./agent-view";
import type { AgentsPage } from "./use-agent-work";

const NAMED = 3;
const few = (names: string[]) =>
  names.length > NAMED
    ? `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`
    : names.join(", ");

export function TeamSection({ page }: { page: AgentsPage }) {
  const { agents, error, reload } = page.extra;
  const [show, setShow] = useState("all");
  const [role, setRole] = useState("all");
  if (!page.supported)
    return (
      <EmptyState
        icon={Users}
        title="The team works in the desktop app"
        hint="Open FRIDAY on your PC to see who does what and what each agent remembers."
      />
    );
  if (error && !agents)
    return (
      <ErrorState title="Your team could not be read" error={error} onRetry={() => void reload()} />
    );
  if (!agents && page.loading) return <LoadingState label="Reading what each agent may use…" />;
  if (!page.rows.length)
    return (
      <EmptyState icon={Users} title="No agents installed yet" hint="Add one in Add & create." />
    );
  const team = page.rows
    .map((row) => ({ row, agent: agents?.get(row.id) }))
    .sort((a, b) => a.row.name.localeCompare(b.row.name));
  const states = {
    all: team,
    on: team.filter(({ row }) => matchesStatus(row, "on")),
    asks: team.filter(({ row }) => matchesStatus(row, "asks")),
    timed: team.filter(({ row, agent }) => {
      const time = agentMemory.choice(row.id).schedule || agent?.spec?.schedule || "";
      return describeSchedule(time, page.now).next !== null;
    }),
    remembers: team.filter(
      ({ agent }) => agent !== undefined && agentMemory.recall(memorySpace(agent)).length > 0,
    ),
  };
  const inState = states[show as keyof typeof states] ?? team;
  const inside = inState.filter(({ row }) => role === "all" || row.category === role);
  const roles = [...new Set(team.map(({ row }) => row.category))].sort();
  return (
    <HudPanel
      title="Team"
      icon={Users}
      hint={`${inside.length} of ${team.length} shown`}
      actions={
        <select
          aria-label="Role"
          value={role}
          className={`${SELECT_CLASS} max-w-[14rem]`}
          onChange={(event) => setRole(event.target.value)}
        >
          <option value="all">Every role</option>
          {roles.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      }
    >
      <div className="space-y-3">
        <FilterTabs
          value={show}
          onChange={setShow}
          tabs={[
            { key: "all", label: `Everyone (${states.all.length})` },
            { key: "on", label: `On (${states.on.length})` },
            { key: "asks", label: `Asks (${states.asks.length})` },
            { key: "timed", label: `Has a time (${states.timed.length})` },
            { key: "remembers", label: `Remembers something (${states.remembers.length})` },
          ]}
        />
        {inside.length ? (
          <DataTable
            pinLast
            step={LIST_STEP}
            rowKey={(i) => inside[i]?.row.id ?? i}
            columns={["Agent", "What it may use", "Folder and time", "Do"]}
            rows={inside.map(({ row, agent }) => {
              const spec = agent?.spec;
              const uses = spec?.uses ?? [];
              const helpers = uses.filter(({ use }) => partTree(use) === "agents");
              const others = uses.filter(({ use }) => partTree(use) !== "agents");
              const choice = agentMemory.choice(row.id);
              const time = describeSchedule(choice.schedule || spec?.schedule || "", page.now);
              const folder = choice.folder || spec?.folder.default || "";
              const notes = agent ? agentMemory.recall(memorySpace(agent)).length : 0;
              return [
                <span
                  key="a"
                  className="flex min-w-[13rem] max-w-[24rem] flex-col gap-0.5 whitespace-normal"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="rounded-ctl text-left font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={() => page.openItem(row.id)}
                    >
                      {row.name}
                    </button>
                    <StatusPill {...statePill(row)} />
                    <span className="text-note text-muted-foreground">{row.category}</span>
                  </span>
                  <span className="line-clamp-2 text-note text-muted-foreground" title={spec?.goal}>
                    {spec?.goal || row.summary}
                  </span>
                </span>,
                <span
                  key="u"
                  className="block min-w-[10rem] max-w-[22rem] whitespace-normal text-note text-foreground"
                  title={uses.map(({ use }) => use).join("\n")}
                >
                  {others.length
                    ? few(others.map(({ use }) => partLabel(use)))
                    : "only its own code"}
                  {helpers.length ? (
                    <span className="block text-muted-foreground">
                      calls {few(helpers.map(({ use }) => page.nameOf(use)))}
                    </span>
                  ) : null}
                </span>,
                <span
                  key="f"
                  className="block min-w-[11rem] max-w-[16rem] whitespace-normal text-note"
                >
                  <span className="block break-all text-foreground">
                    {folder || (spec?.folder.ask ? "asks for a folder" : "the one you name")}
                  </span>
                  <span className="text-muted-foreground">
                    {time.ok ? time.meaning : "its time cannot be read"}
                  </span>
                </span>,
                <span key="d" className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-note"
                    aria-label={`Memory of ${row.name}`}
                    onClick={() => page.openItem(row.id, "memory")}
                  >
                    <Brain className="size-3" />
                    {notes ? `Memory (${notes})` : "Memory"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-note"
                    aria-label={`Folder and time of ${row.name}`}
                    onClick={() => page.openItem(row.id, "settings")}
                  >
                    <SlidersHorizontal className="size-3" />
                    Folder and time
                  </Button>
                </span>,
              ];
            })}
          />
        ) : (
          <EmptyState
            icon={Users}
            title="No agent matches this filter."
            hint="Pick another group or role."
          />
        )}
      </div>
    </HudPanel>
  );
}
