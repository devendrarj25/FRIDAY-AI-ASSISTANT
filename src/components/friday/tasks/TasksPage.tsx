/** The Tasks page: today, the to-do list, the queue, what waits for a yes, everything that ran, and the reports. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Activity,
  Copy,
  FileText,
  ListOrdered,
  ListTodo,
  MoreHorizontal,
  Pause,
  Play,
  ShieldQuestion,
  Square,
  Sun,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import {
  SectionPageTabs,
  SectionPanel,
  type SectionBadge,
} from "@/components/friday/SectionPageTabs";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { askConfirm } from "@/lib/friday/ask-owner";
import { brain } from "@/lib/friday/brain-engine";
import { copyText } from "@/lib/friday/clipboard";
import { isDesktopApp } from "@/lib/friday/desktop";
import type { DeskTask } from "@/lib/friday/personal-desk";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { autonomy } from "@/lib/friday/self/autonomy";
import { taskGraph } from "@/lib/friday/self/task-graph";
import { ledger } from "@/lib/friday/self/task-ledger";
import { registerTaskRunners } from "@/lib/friday/self/task-runners";
import { useAutonomy, useLedger, useTaskGraph } from "@/lib/friday/self/use-self";
import { countTasks, isOverdue } from "@/lib/friday/task-view";
import {
  formatTasksExtra,
  graphIsLive,
  publishTasksSession,
  registerTasksAsk,
  type TasksFilter,
} from "@/lib/friday/tasks-awareness";
import { TASKS_ADDRESS, type TasksSection, type TodoFilter } from "@/lib/friday/tasks-sections";
import { usePageSection } from "@/lib/friday/use-page-section";
import { ActivitySection } from "./ActivitySection";
import { QueueSection } from "./QueueSection";
import { ReportsSection } from "./ReportsSection";
import { TodaySection } from "./TodaySection";
import { TodoDetails } from "./TodoDetails";
import { TodoSection } from "./TodoSection";
import { WaitingSection } from "./WaitingSection";
import { laterChoices } from "./later";
import { moveTasks, useDesk, useNow } from "./use-desk";
import { useRunLog } from "./use-run-log";
import { useWaiting } from "./use-waiting";

const ICONS = {
  today: Sun,
  todo: ListTodo,
  queue: ListOrdered,
  waiting: ShieldQuestion,
  activity: Activity,
  reports: FileText,
};

const NO_NAMES: readonly string[] = [];
let projectNames: readonly string[] = NO_NAMES;
/** The names of the project workspaces; the same array until they change. */
const readProjects = () => {
  const names = projectWorkspaces.list().map((project) => project.name);
  if (names.join("\n") !== projectNames.join("\n")) projectNames = names;
  return projectNames;
};

/** Everything overdue goes to tomorrow morning. */
const moveOverdue = (todos: readonly DeskTask[]) => {
  const now = Date.now();
  moveTasks(
    todos.filter((task) => isOverdue(task, now)),
    laterChoices(now).find((choice) => choice.key === "tomorrow")!.at,
  );
};

function useTasksAddress() {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const link = TASKS_ADDRESS.parse(raw);
  return {
    link,
    go: (to: Parameters<typeof TASKS_ADDRESS.link>[0], replace = false) =>
      void navigate({
        to: TASKS_ADDRESS.path,
        search: TASKS_ADDRESS.link(to).search as never,
        resetScroll: false,
        replace,
      }),
  };
}

export function TasksPage() {
  const { link, go } = useTasksAddress();
  const [section, setSection] = usePageSection(TASKS_ADDRESS);
  const now = useNow();
  const todos = useDesk();
  const waiting = useWaiting();
  const { graphs, queue, runningId, idlePaused } = useTaskGraph();
  const { tasks, approvals } = useLedger();
  const { halted } = useAutonomy();
  const log = useRunLog(section === "activity");
  const projects = useSyncExternalStore(projectWorkspaces.subscribe, readProjects, () => NO_NAMES);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<TasksFilter>("all");
  const [query, setQuery] = useState("");
  const todoFilter: TodoFilter = link.status ?? "open";
  const open = todos.find((task) => task.id === link.item);

  useEffect(() => registerTaskRunners(), []);
  useEffect(() => {
    registerTasksAsk((prompt) => {
      const result = brain.send(prompt, { extra: formatTasksExtra(), promptOrigin: "typed" });
      if (!result.accepted) toast.error(result.message || "FRIDAY is busy.");
    });
    return () => registerTasksAsk(null);
  }, []);
  useEffect(() => {
    publishTasksSession({
      desktop: isDesktopApp(),
      follow,
      filter,
      query,
      runningId,
      idlePaused,
      graphs,
      queue,
      tasks,
      approvals,
    });
  }, [follow, filter, query, runningId, idlePaused, graphs, queue, tasks, approvals]);

  const counts = useMemo(() => countTasks(todos, now), [todos, now]);
  const live = useMemo(
    () =>
      tasks.filter(
        (task) =>
          (task.status === "running" ||
            task.status === "queued" ||
            task.status === "awaiting-approval") &&
          // A question of the queue stands under Waiting for your yes, with its answers.
          task.kind !== "approval",
      ),
    [tasks],
  );
  const running = graphs.filter((graph) => graph.state === "running");
  const held = graphs.filter((graph) => graph.state === "paused" || graph.state === "interrupted");
  const failed = graphs.filter((graph) => graph.state === "failed");

  const openTask = (task: DeskTask) => go({ section, item: task.id, status: link.status });
  const openTodos = (status?: TodoFilter) => go({ section: "todo", status });
  const openQueue = (next: TasksFilter) => {
    setFilter(next);
    go({ section: "queue" });
  };

  const settle: SettleItem[] = [
    ...(halted
      ? [
          {
            id: "halted",
            text: "Stop everything is on: no job runs.",
            tone: "destructive" as const,
            action: {
              label: "Resume FRIDAY",
              run: () => {
                autonomy.resume();
                toast.success("FRIDAY works again.");
              },
            },
          },
        ]
      : []),
    ...(waiting.length && section !== "waiting"
      ? [
          {
            id: "waiting",
            text:
              waiting.length === 1
                ? `One question waits for your yes: ${waiting[0]!.title.slice(0, 70)}`
                : `${waiting.length} questions wait for your yes.`,
            detail: waiting.map((item) => item.title).join("\n"),
            tone: "approval" as const,
            action: { label: "Answer", run: () => setSection("waiting") },
          },
        ]
      : []),
    ...(counts.overdue
      ? [
          {
            id: "overdue",
            text: `${counts.overdue} ${counts.overdue === 1 ? "to-do is" : "to-dos are"} overdue.`,
            tone: "warning" as const,
            action: {
              label: "Move to tomorrow",
              run: () => moveOverdue(todos),
            },
            why: () => openTodos("overdue"),
          },
        ]
      : []),
    ...(failed.length > 1
      ? [
          {
            id: "failed",
            text: `${failed.length} jobs failed.`,
            detail: failed.map((graph) => graph.request).join("\n"),
            tone: "destructive" as const,
            action: { label: "Show them", run: () => openQueue("failed") },
          },
        ]
      : []),
    ...(failed.length === 1 ? failed : []).map((graph) => ({
      id: graph.id,
      text: `A job failed: ${graph.request.slice(0, 60)}`,
      ...(graph.error ? { detail: graph.error } : {}),
      tone: "destructive" as const,
      action: {
        label: "Retry",
        run: () => {
          if (!taskGraph.retry(graph.id)) toast.error("There is no step left to try again.");
        },
      },
      why: () => {
        setFilter("failed");
        go({ section: "queue", item: graph.id });
      },
    })),
  ];

  const badges: Partial<Record<TasksSection, SectionBadge>> = {
    ...(counts.today ? { today: { count: counts.today } } : {}),
    todo: { count: counts.open },
    ...(queue.length + running.length ? { queue: { count: queue.length + running.length } } : {}),
    waiting: {
      count: waiting.length,
      ...(waiting.length ? { warning: `${waiting.length} waiting for you` } : {}),
    },
  };

  const pauseAll = () => {
    const n = taskGraph.pauseAll();
    if (n) toast.success(`Paused ${n} running ${n === 1 ? "job" : "jobs"}.`);
    else toast.message("Nothing running to pause.");
  };
  const resumeAll = () => {
    const n = taskGraph.resumeAllPaused();
    if (n) toast.success(`Resumed ${n} ${n === 1 ? "job" : "jobs"}.`);
    else toast.message("Nothing is waiting to resume.");
  };
  const cancelAll = async () => {
    const open_ = graphs.filter((graph) => graphIsLive(graph.state));
    const yes = await askConfirm({
      title: "Cancel all work in hand?",
      lines: [
        `${open_.length} jobs of the queue and ${live.length} running tasks end now.`,
        "Your to-dos stay.",
      ],
      confirmLabel: "Cancel all",
      cancelLabel: "Keep working",
      destructive: true,
    });
    if (!yes) return;
    ledger.cancelAll();
    for (const graph of open_) taskGraph.cancel(graph.id);
    toast.success("All work in hand is cancelled.");
  };
  const clearHistory = async () => {
    const yes = await askConfirm({
      title: "Clear finished work?",
      lines: ["Finished jobs and FRIDAY's own task history go. Live work and your to-dos stay."],
      confirmLabel: "Clear history",
      destructive: true,
    });
    if (!yes) return;
    ledger.clearHistory();
    taskGraph.clearFinished();
    toast.success("Finished work cleared.");
  };
  const copySession = async () => {
    if (await copyText(formatTasksExtra())) toast.success("Copied the live task session.");
    else toast.error("Could not copy.");
  };

  return (
    <AppShell
      title="Tasks"
      subtitle="Your to-dos, FRIDAY's work, and everything that waits for you"
      actions={
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={!running.length}
            title={running.length ? "Hold every running job" : "No job runs now"}
            onClick={pauseAll}
          >
            <Pause className="size-3.5" /> Pause all
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!held.length}
            title={held.length ? "Go on with every held job" : "No job is held"}
            onClick={resumeAll}
          >
            <Play className="size-3.5" /> Resume paused
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost">
                <MoreHorizontal className="size-3.5" /> More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void copySession()}>
                <Copy className="size-3.5" /> Copy the live session
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!live.length && !graphs.some((graph) => graphIsLive(graph.state))}
                onSelect={() => void cancelAll()}
              >
                <Square className="size-3.5" /> Cancel all
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!tasks.length && !graphs.length}
                onSelect={() => void clearHistory()}
              >
                <Trash2 className="size-3.5" /> Clear history
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
    >
      <div className="mb-3">
        <SummaryTiles
          label="Tasks at a glance"
          tiles={[
            {
              key: "today",
              label: "For today",
              value: counts.today,
              state: `${counts.doneToday} done`,
              tone: "primary",
              on: section === "today",
              does: "Show today",
              onPress: () => setSection("today"),
            },
            {
              key: "overdue",
              label: "Overdue",
              value: counts.overdue,
              state: counts.overdue ? "past their time" : "none",
              tone: counts.overdue ? "destructive" : "muted",
              on: section === "todo" && todoFilter === "overdue",
              does: "Show what is overdue",
              onPress: () => openTodos("overdue"),
            },
            {
              key: "open",
              label: "Open to-dos",
              value: counts.open,
              state: `${counts.undated} without a date`,
              tone: "accent",
              on: section === "todo" && todoFilter === "open",
              does: "Show the open to-dos",
              onPress: () => openTodos("open"),
            },
            {
              key: "waiting",
              label: "Your yes",
              value: waiting.length,
              state: waiting.length
                ? waiting.length === 1
                  ? "question"
                  : "questions"
                : "nothing waits",
              tone: waiting.length ? "warning" : "muted",
              on: section === "waiting",
              does: "Show what waits for you",
              onPress: () => setSection("waiting"),
            },
            {
              key: "running",
              label: "Running",
              value: running.length + live.length,
              state: `${queue.length} in line`,
              tone: "primary",
              on: section === "queue" && filter === "live",
              does: "Show the live queue",
              onPress: () => openQueue("live"),
            },
            {
              key: "failed",
              label: "Failed",
              value: failed.length,
              state: failed.length ? (failed.length === 1 ? "job" : "jobs") : "none",
              tone: failed.length ? "destructive" : "muted",
              on: section === "queue" && filter === "failed",
              does: "Show the failed jobs",
              onPress: () => openQueue("failed"),
            },
          ]}
        />
      </div>
      {settle.length ? (
        <div className="mb-3">
          <SettleStrip items={settle} />
        </div>
      ) : null}
      <SectionPageTabs
        address={TASKS_ADDRESS}
        icons={ICONS}
        value={section}
        onChange={setSection}
        badges={badges}
        label="Sections of Tasks"
      />
      <SectionPanel address={TASKS_ADDRESS} value={section} className="mt-3 space-y-4">
        {section === "today" ? (
          <TodaySection
            tasks={todos}
            waiting={waiting}
            graphs={graphs}
            live={live}
            now={now}
            onOpen={openTask}
            go={(to, status) => go({ section: to, status })}
          />
        ) : null}
        {section === "todo" ? (
          <TodoSection
            tasks={todos}
            now={now}
            filter={todoFilter}
            onFilter={(status) => go({ section: "todo", status }, true)}
            onOpen={openTask}
          />
        ) : null}
        {section === "queue" ? (
          <>
            <QueueSection
              key={link.item ?? "queue"}
              graphs={graphs}
              queue={queue}
              runningId={runningId}
              idlePaused={idlePaused}
              live={live}
              tasks={tasks}
              now={now}
              filter={filter}
              onFilter={setFilter}
              query={query}
              onQuery={setQuery}
              follow={follow}
              onFollow={setFollow}
              item={link.item}
            />
            <p className="text-meta text-muted-foreground">
              FRIDAY&apos;s background jobs (health watch, memory upkeep, digest and more) have
              their switches in{" "}
              <Link
                to={"/automations" as never}
                search={{ section: "upkeep" } as never}
                className="text-primary underline-offset-2 hover:underline"
              >
                Automations
              </Link>
              .
            </p>
          </>
        ) : null}
        {section === "waiting" ? <WaitingSection items={waiting} now={now} /> : null}
        {section === "activity" ? (
          <ActivitySection log={log} tasks={tasks} todos={todos} now={now} />
        ) : null}
        {section === "reports" ? (
          <ReportsSection tasks={todos} work={tasks} now={now} onOpen={openTask} />
        ) : null}
        <AskFridayPanel
          page="tasks"
          about="FRIDAY can see your to-dos, the queue, its checkpoints, waiting approvals and the last errors. Say what to add, move or finish, or: task status, interrupt, resume, pause all, retry."
          placeholder="Task status · kal ke kaam dikhao · pause all"
          extra={formatTasksExtra}
          // Only a bare order for the queue needs the page's name; the owner's own sentence stays as he wrote it.
          shape={(text) =>
            /^(?:pause|resume|retry|cancel|interrupt|what failed|errors?|progress)\b[^.]{0,20}$/i.test(
              text,
            ) && !/task|queue|graph/i.test(text)
              ? `${text} in the tasks`
              : text
          }
        />
      </SectionPanel>
      {open ? (
        <TodoDetails
          task={open}
          tasks={todos}
          now={now}
          projects={projects}
          onClose={() => go({ section, status: link.status }, true)}
        />
      ) : null}
    </AppShell>
  );
}
