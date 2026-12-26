/** What matters now: questions, what is due or planned today, today's calendar, what runs, and what the week brings. */
import { useMemo, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  CalendarClock,
  Loader2,
  ShieldQuestion,
  Sun,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { timedEvents } from "@/lib/friday/connector-watch";
import type { DeskTask } from "@/lib/friday/personal-desk";
import { graphProgress, type TaskGraph } from "@/lib/friday/self/task-graph";
import type { TaskRecord } from "@/lib/friday/self/task-ledger";
import {
  countTasks,
  dayStart,
  filterTasks,
  groupTasks,
  sortTasks,
  whenText,
} from "@/lib/friday/task-view";
import type { TodoFilter } from "@/lib/friday/tasks-sections";
import type { WaitingItem } from "@/lib/friday/waiting";
import { DayPlanView, PlanButton } from "./DayPlan";
import { useDayPlan } from "./use-day-plan";
import { QuickAdd } from "./QuickAdd";
import { TodoGroups } from "./TodoGroups";
import { WaitingCard } from "./WaitingCard";

const NOTHING: ReadonlySet<string> = new Set();

/** Due on the seven days after today: today's own stand beside it. */
const dueAfterToday = (tasks: readonly DeskTask[], now: number) =>
  tasks.filter(
    (task) =>
      !task.done &&
      task.dueAt !== null &&
      task.dueAt >= dayStart(now, 1) &&
      task.dueAt < dayStart(now, 8),
  );

function Week({
  tasks,
  now,
  onOpen,
}: {
  tasks: readonly DeskTask[];
  now: number;
  onOpen: (task: DeskTask) => void;
}) {
  const days = [1, 2, 3, 4, 5, 6, 7].map((add) => {
    const from = dayStart(now, add);
    const to = dayStart(now, add + 1);
    return {
      from,
      rows: dueAfterToday(tasks, now)
        .filter((task) => task.dueAt! >= from && task.dueAt! < to)
        .sort((a, b) => a.dueAt! - b.dueAt!),
    };
  });
  const busy = days.filter((day) => day.rows.length);
  if (!busy.length)
    return <p className="text-sm text-muted-foreground">Nothing is due in the next seven days.</p>;
  return (
    <ul className="space-y-2">
      {busy.map((day) => (
        <li key={day.from}>
          <p className="label-xs text-primary/70">
            {new Date(day.from).toLocaleDateString("en-GB", {
              weekday: "long",
              day: "numeric",
              month: "short",
            })}
          </p>
          <ul>
            {day.rows.slice(0, 3).map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  className="w-full truncate rounded-ctl text-left text-sm hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  title={task.title}
                  onClick={() => onOpen(task)}
                >
                  <span className="font-mono text-meta text-muted-foreground">
                    {whenText(task.dueAt!, now).split(" ").at(-1)}
                  </span>{" "}
                  {task.title}
                </button>
              </li>
            ))}
            {day.rows.length > 3 ? (
              <li className="text-meta text-muted-foreground">and {day.rows.length - 3} more</li>
            ) : null}
          </ul>
        </li>
      ))}
    </ul>
  );
}

export function TodaySection({
  tasks,
  waiting,
  graphs,
  live,
  now,
  onOpen,
  go,
}: {
  tasks: readonly DeskTask[];
  waiting: readonly WaitingItem[];
  graphs: readonly TaskGraph[];
  live: readonly TaskRecord[];
  now: number;
  onOpen: (task: DeskTask) => void;
  go: (section: "todo" | "queue" | "waiting", filter?: TodoFilter) => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const day = useDayPlan(now);
  const counts = useMemo(() => countTasks(tasks, now), [tasks, now]);
  const groups = useMemo(
    () => groupTasks(sortTasks(filterTasks(tasks, { filter: "today" }, now), "due"), "date", now),
    [tasks, now],
  );
  const doneToday = useMemo(
    () => tasks.filter((task) => task.done && (task.doneAt ?? 0) >= dayStart(now)),
    [tasks, now],
  );
  const others = tasks.filter((task) => !task.done && task.waitingOn);
  const events = timedEvents(now)
    .filter((event) => event.at >= dayStart(now) && event.at < dayStart(now, 1))
    .sort((a, b) => a.at - b.at);
  const running = graphs.filter((graph) => graph.state === "running" || graph.state === "queued");

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <HudPanel
          title="For today"
          icon={Sun}
          hint={`${counts.today} open · ${counts.doneToday} done`}
          actions={
            <>
              <PlanButton busy={day.busy} open={counts.open} onPress={() => void day.make()} />
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() => go("todo", "open")}
              >
                All to-dos <ArrowRight className="size-3" />
              </Button>
            </>
          }
        >
          <div className="mb-2">
            <QuickAdd now={now} />
          </div>
          {day.plan ? <DayPlanView plan={day.plan} now={now} onClose={day.close} /> : null}
          {groups.length ? (
            <TodoGroups
              groups={groups}
              by="date"
              mine={false}
              now={now}
              onOpen={onOpen}
              selecting={false}
              selected={NOTHING}
              onSelect={() => undefined}
            />
          ) : (
            <EmptyState
              icon={Sun}
              title={
                counts.doneToday
                  ? "Everything for today is done."
                  : tasks.length
                    ? "Nothing asks for you today."
                    : "Nothing to do yet"
              }
              hint={
                counts.undated
                  ? `${counts.undated} open to-dos have no date.`
                  : "What is due today, overdue or planned for today stands here."
              }
              {...(counts.undated
                ? {
                    action: (
                      <Button size="sm" variant="outline" onClick={() => go("todo", "undated")}>
                        Give them a day
                      </Button>
                    ),
                  }
                : {})}
            />
          )}
          {doneToday.length ? (
            <div className="mt-2 border-t border-border/60 pt-2">
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                aria-expanded={showDone}
                onClick={() => setShowDone((open) => !open)}
              >
                {showDone ? "Hide" : "Show"} what you finished today ({doneToday.length})
              </Button>
              {showDone ? (
                <TodoGroups
                  groups={[{ key: "done", label: "", tasks: doneToday }]}
                  by="none"
                  mine={false}
                  now={now}
                  onOpen={onOpen}
                  selecting={false}
                  selected={NOTHING}
                  onSelect={() => undefined}
                />
              ) : null}
            </div>
          ) : null}
        </HudPanel>
        {waiting.length ? (
          <HudPanel
            title="Waiting for your yes"
            icon={ShieldQuestion}
            hint={`${waiting.length} open`}
            actions={
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() => go("waiting")}
              >
                See all <ArrowRight className="size-3" />
              </Button>
            }
          >
            <ul className="space-y-2">
              {waiting.slice(0, 2).map((item) => (
                <WaitingCard key={item.id} item={item} now={now} short />
              ))}
            </ul>
          </HudPanel>
        ) : null}
      </div>
      <div className="space-y-4">
        <HudPanel title="Today's calendar" icon={CalendarClock} hint={`${events.length} events`}>
          {events.length ? (
            <ol className="space-y-1 text-sm">
              {events.map((event) => (
                <li key={`${event.at}-${event.title}`} className="flex gap-2">
                  <span className="font-mono text-meta text-muted-foreground">
                    {whenText(event.at, now).split(" ").at(-1)}
                  </span>
                  <span className="min-w-0 break-words">{event.title}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">
              No event with a time was read. A connected calendar shows here.
            </p>
          )}
        </HudPanel>
        <HudPanel
          title="Running now"
          icon={Loader2}
          hint={`${running.length + live.length} in hand`}
          actions={
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => go("queue")}
            >
              Queue <ArrowRight className="size-3" />
            </Button>
          }
        >
          {running.length || live.length ? (
            <ul className="space-y-1.5 text-sm">
              {running.slice(0, 4).map((graph) => {
                const { done, total } = graphProgress(graph);
                return (
                  <li key={graph.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate" title={graph.request}>
                      {graph.request}
                    </span>
                    <StatusPill
                      label={graph.state === "running" ? `${done}/${total}` : "in line"}
                      tone={graph.state === "running" ? "primary" : "muted"}
                    />
                  </li>
                );
              })}
              {live.slice(0, 3).map((task) => (
                <li key={task.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={task.title}>
                    {task.title}
                  </span>
                  <StatusPill label={task.status} tone="primary" />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">FRIDAY has nothing in hand.</p>
          )}
        </HudPanel>
        <HudPanel
          title="Next 7 days"
          icon={CalendarDays}
          hint={`${dueAfterToday(tasks, now).length} due`}
        >
          <Week tasks={tasks} now={now} onOpen={onOpen} />
        </HudPanel>
        {others.length ? (
          <HudPanel title="You wait for" icon={UserRound} hint={`${others.length} open`}>
            <ul className="space-y-1 text-sm">
              {others.slice(0, 5).map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className="w-full truncate rounded-ctl text-left hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => onOpen(task)}
                  >
                    <span className="text-muted-foreground">{task.waitingOn}:</span> {task.title}
                  </button>
                </li>
              ))}
            </ul>
          </HudPanel>
        ) : null}
      </div>
    </div>
  );
}
