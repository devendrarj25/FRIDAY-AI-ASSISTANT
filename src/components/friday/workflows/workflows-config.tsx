/** The Workflows page as the shared capability page reads it: its words, columns, tabs and own sections. */
import type { ReactNode } from "react";
import { Activity, CalendarClock, History, Pencil, Play, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/friday/ui";
import { verifyCapability } from "@/lib/friday/marketplace";
import { resumeTriggers } from "@/lib/friday/self/workflow-triggers";
import { workflowBuilder } from "@/lib/friday/workflow-builder-store";
import { WORKFLOWS_ADDRESS } from "@/lib/friday/workflows-sections";
import { wordsOf, type CapabilityConfig, type Page } from "../capability/capability-config";
import { SMALL_BUTTON } from "../tools/tool-button";
import { BuilderLazy } from "./BuilderLazy";
import { ActivityPanel } from "./ActivityPanel";
import { RunHistory } from "./RunHistory";
import { RunningNow } from "./RunningNow";
import { RunPanel } from "./RunPanel";
import { SchedulePanel } from "./SchedulePanel";
import { triggersOf } from "./pack-of";
import { StartsCell } from "./StartsCell";
import { TryBox } from "./TryBox";
import { useWorkflowsPage, type WorkflowsExtra } from "./use-workflows-page";
import { WorkflowOverview } from "./WorkflowOverview";

type WorkflowsPage = Page<WorkflowsExtra>;

const LONG = 8;
const desktop = (page: WorkflowsPage, title: string, body: () => ReactNode) =>
  page.supported ? (
    body()
  ) : (
    <EmptyState
      icon={Workflow}
      title={title}
      hint="Open FRIDAY on your PC: runs, times and events are kept there."
    />
  );

export const workflowsConfig: CapabilityConfig<WorkflowsExtra> = {
  kind: "workflows",
  words: wordsOf("workflow"),
  icon: Workflow,
  title: "Workflows",
  subtitle:
    "Several steps that run in order, when you say so, at a time, or when something happens",
  listTitle: "All Workflows",
  address: WORKFLOWS_ADDRESS,
  pinnedField: "workflowsPinned",
  searchPlaceholder: "Search workflows, steps, or what you would say…",
  desktopHint: "Open FRIDAY on your PC to see, run and build workflows.",
  examples: [
    "Every weekday at 6pm list the files I changed today",
    "Jab Downloads me PDF aaye to mujhe batao",
    "Every Monday ask me for my three goals and remind me on Friday",
  ],
  add: {
    drop: "Drop a zip, a workflow folder or a workflow.json here",
    shape:
      "A workflow is a folder with workflow.json: its steps, what it asks for and what starts it.",
    rule: "Every step is checked against this PC. A new workflow stays off until you turn it on.",
    gitExample: "https://github.com/owner/workflows-repo",
    samples: ["js"],
  },
  useExtra: useWorkflowsPage,
  tiles: (tiles, { extra, setSection }) => [
    ...tiles.filter((tile) => tile.key !== "runs"),
    {
      key: "running",
      label: "Running",
      value: extra.runs.running.length + extra.runs.waiting.length,
      state: extra.runs.waiting.length
        ? `${extra.runs.waiting.length} waiting`
        : extra.runs.running.length
          ? "working now"
          : "nothing now",
      tone: extra.runs.waiting.length ? "warning" : extra.runs.running.length ? "accent" : "muted",
      does: "Open Running now",
      onPress: () => setSection("running"),
    },
    ...tiles
      .filter((tile) => tile.key === "runs")
      .map((tile) => ({
        ...tile,
        value: extra.today,
        state: "with every step",
        onPress: () => {
          extra.setLog("runs");
          setSection("activity");
        },
      })),
  ],
  settle: ({ extra, setSection, refresh }) => [
    ...extra.runs.waiting
      .filter((run) => run.waiting?.kind !== "wait")
      .map((run) => ({
        id: `run:${run.runId}`,
        text: `${run.name} waits for you: ${run.waiting?.question ?? "its next step"}`,
        tone: "approval" as const,
        action: { label: "Answer", run: () => setSection("running") },
      })),
    ...extra.paused.map((pack) => ({
      id: `paused:${pack.id}`,
      text: `${pack.name} failed three times, so it no longer starts by itself`,
      tone: "warning" as const,
      action: {
        label: "Let it start",
        run: () => {
          resumeTriggers(pack.id);
          void refresh();
        },
      },
    })),
  ],
  selects: [
    {
      key: "starts",
      label: "Starts",
      options: () => [
        { key: "all", label: "However it starts" },
        { key: "time", label: "By time" },
        { key: "event", label: "By an event" },
        { key: "hand", label: "Only when you run it" },
      ],
      match: (row, value, page) => {
        const { triggers, schedule } = (page.itemOf(row.id) ?? {}) as never as {
          triggers?: unknown[];
          schedule?: string;
        };
        const kinds = triggersOf({ triggers, schedule } as never).map((trigger) => trigger.kind);
        if (value === "time") return kinds.includes("schedule");
        if (value === "event") return kinds.some((kind) => kind !== "schedule");
        return kinds.length === 0;
      },
    },
    {
      key: "length",
      label: "Length",
      options: () => [
        { key: "all", label: "Any length" },
        { key: "short", label: `Under ${LONG} steps` },
        { key: "long", label: `${LONG} steps or more` },
      ],
      match: (row, value, page) => {
        const count = page.itemOf(row.id)?.steps?.length ?? 0;
        return value === "long" ? count >= LONG : count < LONG;
      },
    },
  ],
  columns: [{ title: "Starts", cell: (row, page) => <StartsCell row={row} page={page} /> }],
  rowActions: (row, page) => (
    <Button
      size="sm"
      variant="outline"
      className={SMALL_BUTTON}
      disabled={!page.supported || page.extra.runs.started[row.id]?.busy === true}
      title="Run it now. It asks you once before it changes anything"
      aria-label={`Run ${row.name}`}
      onClick={() => page.extra.run(row.id)}
    >
      <Play className="size-3" />
      Run
    </Button>
  ),
  test: (page, row) => {
    const pack = row ? page.extra.packFor(row.id) : undefined;
    if (!row) return <TryBox page={page} />;
    return pack ? (
      <RunPanel
        key={pack.id}
        pack={pack}
        runs={page.extra.runs}
        supported={page.supported}
        links={{ ...page.extra.links, onOpen: undefined }}
      />
    ) : null;
  },
  details: {
    overview: (row, page) => {
      const { extra } = page;
      const pack = extra.packFor(row.id);
      return pack ? (
        <WorkflowOverview
          row={row}
          pack={pack}
          supported={page.supported}
          onAsk={page.askWords}
          onCopy={() => void extra.edit(pack.id, true)}
          onStudio={() => extra.studio(pack)}
          onChanged={page.refresh}
        />
      ) : null;
    },
    actions: (row, page) => (
      <>
        <Button
          size="sm"
          className={SMALL_BUTTON}
          disabled={!page.supported || page.extra.runs.started[row.id]?.busy === true}
          onClick={() => page.extra.run(row.id)}
        >
          <Play className="size-3" />
          Run now
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          onClick={() => page.extra.edit(row.id)}
        >
          <Pencil className="size-3" />
          Edit
        </Button>
      </>
    ),
    tabs: [
      {
        key: "runs",
        render: (row, page) => (
          <RunHistory
            key={row.id}
            id={row.id}
            runs={page.extra.runs}
            links={{ ...page.extra.links, onOpen: undefined }}
            now={page.now}
            openRun={page.extra.openRun}
            onOpenRun={page.extra.setOpenRun}
          />
        ),
      },
    ],
  },
  sections: {
    running: {
      icon: Activity,
      badge: ({ extra: { runs } }) => ({
        ...(runs.running.length ? { count: runs.running.length } : {}),
        ...(runs.waiting.length ? { warning: `${runs.waiting.length} wait for you` } : {}),
      }),
      render: (page) =>
        desktop(page, "Runs go on in the desktop app", () => (
          <RunningNow
            runs={page.extra.runs}
            links={page.extra.links}
            onList={() => page.setSection("list")}
          />
        )),
    },
    schedule: {
      icon: CalendarClock,
      badge: ({ extra, listRead }) => ({
        ...(listRead ? { count: extra.timed } : {}),
        ...(extra.paused.length
          ? { warning: `${extra.paused.length} no longer start by themselves` }
          : {}),
      }),
      render: (page) =>
        desktop(page, "Times and events are kept by the desktop app", () => (
          <SchedulePanel
            packs={page.extra.packs}
            loading={page.loading}
            supported={page.supported}
            now={page.now}
            busyIds={page.switches.busyIds}
            onOpen={(id) => page.openItem(id)}
            onEdit={(id) => void page.extra.edit(id)}
            onNew={() => page.setSection("builder")}
            onSwitch={(id) => {
              const row = page.byId.get(id);
              if (row) page.switches.onToolkitSwitch(row);
            }}
            onChanged={page.refresh}
          />
        )),
    },
    builder: {
      icon: Pencil,
      badge: () => (workflowBuilder.dirty() ? { warning: "a draft is not saved" } : {}),
      render: (page) => (
        <BuilderLazy
          packs={page.extra.packs}
          loading={page.loading}
          supported={page.supported}
          categories={page.categories}
          runs={page.extra.runs}
          links={page.extra.links}
          onSaved={async (id) => {
            // The saved files get their own check, so nothing says "not tested" about what was just checked.
            const checked = await verifyCapability(id);
            if (!checked.ok)
              toast.error(checked.error || "The saved workflow did not pass its check.");
            await page.refresh();
            page.openItem(id);
          }}
          onReview={page.review}
          onStudio={(pack) => page.extra.studio(pack)}
          onAskFriday={() => page.setSection("create")}
        />
      ),
    },
    activity: {
      icon: History,
      badge: ({ extra }) => (extra.today === null ? {} : { count: extra.today }),
      render: (page) =>
        desktop(page, "The runs are kept by the desktop app", () => <ActivityPanel page={page} />),
    },
  },
  write: (page) => (
    <Button size="sm" variant="outline" onClick={() => page.setSection("builder")}>
      <Pencil className="size-4" />
      Build it yourself
    </Button>
  ),
};
