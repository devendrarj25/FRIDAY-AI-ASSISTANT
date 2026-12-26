/** The Automations page: everything that starts by itself, from every owner, in one place. */
import { useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  AppWindow,
  CalendarClock,
  CalendarDays,
  History,
  Plus,
  RadioTower,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { AppShell } from "@/components/friday/AppShell";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { Button } from "@/components/ui/button";
import { LiveBadge } from "@/components/friday/PageStates";
import { formatAutomationsExtra } from "@/lib/friday/automations-awareness";
import { hasStatus } from "@/lib/friday/automations";
import {
  AUTOMATIONS_ADDRESS,
  type AutomationSection,
  type AutomationStatus,
} from "@/lib/friday/automations-sections";
import { backgroundTasks } from "@/lib/friday/self/background-tasks";
import { allowGateItem } from "@/lib/friday/self/gate-allow";
import { governance } from "@/lib/friday/self/governance";
import { SettleStrip, type SettleItem } from "../capability/SettleStrip";
import { SummaryTiles, type SummaryTile } from "../capability/SummaryTiles";
import { AutomationActivity } from "./AutomationActivity";
import { AllPanel } from "./AllPanel";
import { AutomationDetails } from "./AutomationDetails";
import { AutomationCreate } from "./AutomationCreate";
import { AutomationEvents } from "./AutomationEvents";
import { SetupsPanel } from "./SetupsPanel";
import { UpkeepPanel } from "./UpkeepPanel";
import { WeekPanel } from "./WeekPanel";
import { useAutomations, type AutomationsState } from "./use-automations";

const ICONS = {
  all: CalendarClock,
  week: CalendarDays,
  events: RadioTower,
  setups: AppWindow,
  upkeep: Wrench,
  new: Plus,
  activity: History,
};
const DAY = 86_400_000;
/** How often the page looks again (use-automations.ts). */
const LIVE_MS = 30_000;

function settleOf(
  state: AutomationsState,
  open: (id: string) => void,
  decide: (question: Confirm) => void,
): SettleItem[] {
  const { list, waiting, jobs } = state;
  return [
    ...waiting.map((item) => ({
      id: item.id,
      text: item.title,
      detail: [item.rationale, ...item.evidence].join("\n"),
      tone: "approval" as const,
      action: {
        label: "Decide",
        run: () =>
          decide({
            title: item.title,
            lines: [item.rationale, ...item.evidence.slice(0, 8)],
            confirmLabel: "Yes, do it",
            run: () => allowGateItem(item.id),
            decline: { label: "No, not this time", run: () => governance.reject(item.id) },
          }),
      },
    })),
    ...(list?.problems ?? []).map((problem) => ({
      id: `problem:${problem.source}:${problem.error}`,
      text: `${problem.source === "n8n" ? "n8n" : `The ${problem.source} list`} did not answer: ${problem.error}`,
      tone: "destructive" as const,
      action: { label: "Try again", busy: state.reading, run: () => void state.refresh() },
    })),
    ...(list?.upkeep ?? [])
      .filter((row) => row.state === "attention")
      .map((row) => ({
        id: row.id,
        text: `${row.name}: ${row.why}`,
        tone: "warning" as const,
        action: row.on
          ? { label: "Run it again", run: () => void state.run(row) }
          : { label: "Switch it on", run: () => void state.flip(row, true) },
      })),
    ...(list?.rows ?? [])
      .filter((row) => row.state === "attention")
      .map((row): SettleItem => {
        const sense = row.silent[0];
        return {
          id: row.id,
          text: `${row.name}: ${row.why}`,
          tone: "warning",
          action: row.gaveUp
            ? { label: "Let it start again", run: () => void state.flip(row, true) }
            : row.needsYes
              ? {
                  label: "Allow…",
                  busy: state.busyOf(row.id) === "allow",
                  run: () => void state.allow(row),
                }
              : sense && /does not watch/.test(row.why)
                ? { label: "Watch it", run: () => state.watch(sense, true) }
                : { label: "Look", run: () => open(row.id) },
          ...(row.gaveUp || row.needsYes || /does not watch/.test(row.why)
            ? { why: () => open(row.id) }
            : {}),
        };
      }),
    ...(jobs.started && !jobs.running
      ? [
          {
            id: "upkeep-paused",
            text: "FRIDAY's own upkeep is paused. Your reminders and times go on.",
            tone: "warning" as const,
            action: { label: "Resume", run: () => backgroundTasks.start() },
          },
        ]
      : []),
  ];
}

export function AutomationsPage() {
  const navigate = useNavigate();
  const search = AUTOMATIONS_ADDRESS.parse(
    (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>,
  );
  const state = useAutomations();
  const section = search.section ?? AUTOMATIONS_ADDRESS.defaultSection;
  const status = (search.status ?? "all") as AutomationStatus;
  const item = search.item ?? "";
  const [event, setEvent] = useState("");
  const [fresh, setFresh] = useState(0);
  const [question, setQuestion] = useState<Confirm | null>(null);
  const go = (to: Parameters<typeof AUTOMATIONS_ADDRESS.link>[0]) =>
    void navigate({ ...AUTOMATIONS_ADDRESS.link(to), resetScroll: false } as never);
  const setSection = (next: AutomationSection) => go({ section: next });
  const openItem = (id: string) => go({ section, status: search.status, item: id || undefined });
  const openRow = (id: string) => go({ section: section === "setups" ? "all" : section, item: id });
  const create = (kind = "") => {
    setEvent(kind);
    setSection("new");
  };

  const { list, jobs, now } = state;
  const rows = list?.rows ?? [];
  const count = (key: string) => rows.filter((row) => hasStatus(row, key)).length;
  const upcoming = rows
    .map((row) => row.nextAfter(now))
    .filter((at): at is number => at !== null && at < now + DAY).length;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const today = (list?.activity ?? []).filter(
    (row) => row.alone && row.source !== "upkeep" && row.at >= midnight,
  ).length;
  const byStatus = (
    key: AutomationStatus,
    label: string,
    said: string,
    tone: SummaryTile["tone"],
  ): SummaryTile => ({
    key,
    label,
    value: list ? count(key) : null,
    state: said,
    tone: tone ?? "muted",
    on: section === "all" && status === key,
    does: "Show them",
    // The list opens without the search of before, so it shows as many as the tile says.
    onPress: () => {
      setFresh((count) => count + 1);
      go({ section: "all", status: key });
    },
  });
  const tiles: SummaryTile[] = [
    byStatus("on", "Active", "start by themselves", "accent"),
    byStatus("paused", "Paused", "held by you", "muted"),
    byStatus(
      "attention",
      "Needs attention",
      count("attention") ? "cannot start, or failed" : "all fine",
      count("attention") ? "warning" : "muted",
    ),
    {
      key: "day",
      label: "Next 24 hours",
      value: list ? upcoming : null,
      state: "start by the clock",
      tone: "muted",
      on: section === "week",
      does: "Open the week",
      onPress: () => setSection("week"),
    },
    {
      key: "today",
      label: "Ran today",
      value: list ? today : null,
      state: "without you",
      tone: "muted",
      on: section === "activity",
      does: "Open Activity",
      onPress: () => setSection("activity"),
    },
    byStatus("ready", "Ready", "ship with FRIDAY, off", "muted"),
  ];
  const settle = settleOf(state, (id) => go({ section: "all", item: id }), setQuestion);
  const opened =
    section === "setups"
      ? undefined
      : [...rows, ...(list?.upkeep ?? [])].find((row) => row.id === item);
  const badges = {
    all: {
      ...(list ? { count: count("all") } : {}),
      ...(count("attention")
        ? {
            warning: `${count("attention")} ${count("attention") === 1 ? "needs" : "need"} attention`,
          }
        : {}),
    },
    upkeep: jobs.running ? {} : { warning: "the upkeep is paused" },
  };

  return (
    <AppShell
      title="Automations"
      subtitle="When things start by themselves: at a time, or when something happens"
      actions={
        <>
          <LiveBadge at={list ? now : null} everyMs={LIVE_MS} error={state.error || null} />
          <Button size="sm" onClick={() => create()}>
            <Plus className="size-3.5" />
            New automation
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={state.reading}
            onClick={() => state.refresh()}
          >
            <RefreshCw className={`size-3.5 ${state.reading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <SummaryTiles label="Automations at a glance" tiles={tiles} />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={AUTOMATIONS_ADDRESS}
          icons={ICONS}
          value={section}
          onChange={setSection}
          badges={badges}
          label="Automation sections"
        />
        <SectionPanel address={AUTOMATIONS_ADDRESS} value={section}>
          {section === "all" ? (
            <AllPanel
              key={fresh}
              state={state}
              status={status}
              onStatus={(next) => go({ section: "all", status: next === "all" ? undefined : next })}
              openId={item}
              onOpen={openItem}
              onNew={() => create()}
            />
          ) : section === "week" ? (
            <WeekPanel state={state} onOpen={openRow} onNew={() => create()} />
          ) : section === "events" ? (
            <AutomationEvents state={state} onOpen={openRow} onNew={create} />
          ) : section === "setups" ? (
            <SetupsPanel state={state} openName={item} onOpen={openItem} onStart={() => create()} />
          ) : section === "upkeep" ? (
            <UpkeepPanel state={state} rows={list?.upkeep ?? []} />
          ) : section === "new" ? (
            <AutomationCreate
              key={event}
              state={state}
              event={event}
              onMade={(id) => go({ section: "all", item: id })}
              onReady={() => go({ section: "all", status: "ready" })}
            />
          ) : (
            <AutomationActivity state={state} />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="automations"
          about="She sees every automation here: what starts it, when it comes next and how it went. Ask what will run, or tell her to pause, run or make one."
          placeholder="Kal kya kya apne aap chalega?"
          extra={() => formatAutomationsExtra(list)}
          shape={(text) =>
            /automation|ऑटोमेशन/i.test(text) ? text : `${text} (about my automations)`
          }
        />
      </div>
      <ConfirmDialog pending={question} onClose={() => setQuestion(null)} />
      {opened ? (
        <AutomationDetails
          key={opened.id}
          row={opened}
          state={state}
          onClose={() => openItem("")}
        />
      ) : null}
    </AppShell>
  );
}
