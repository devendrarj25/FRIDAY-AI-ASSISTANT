/** To-dos under their headings. A row is dragged by its handle: onto a heading it takes that date, list, project or priority; onto a row, in "My order", it goes before it. */
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusPill, TABLE_ROW_STEP } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { personalDesk, type DeskTask, type TaskPriority } from "@/lib/friday/personal-desk";
import { dayStart, type TodoGroup, type TodoGroupBy } from "@/lib/friday/task-view";
import { cn } from "@/lib/utils";
import { TodoRow } from "./TodoRow";
import { moveTasks } from "./use-desk";

/** What dropping a task under a heading changes; null when that heading takes none. */
function dropOf(by: TodoGroupBy, group: TodoGroup, now: number): ((task: DeskTask) => void) | null {
  if (by === "list")
    return (task) => personalDesk.edit(task.id, { list: group.key === "No list" ? "" : group.key });
  if (by === "project")
    return (task) =>
      personalDesk.edit(task.id, { project: group.key === "No project" ? "" : group.key });
  if (by === "priority")
    return (task) =>
      personalDesk.edit(task.id, { priority: group.key.toLowerCase() as TaskPriority });
  if (by !== "date") return null;
  const day = { Today: 0, Tomorrow: 1 }[group.key];
  if (group.key === "No date") return (task) => moveTasks([task], null);
  if (day === undefined) return null;
  return (task) => {
    const clock = new Date(task.dueAt ?? dayStart(now) + 9 * 3_600_000);
    const at = new Date(dayStart(now, day));
    at.setHours(clock.getHours(), clock.getMinutes(), 0, 0);
    // Today, at a time that is over already: by the end of the day.
    if (at.getTime() <= now) at.setHours(23, 59, 0, 0);
    moveTasks([task], at.getTime());
  };
}

export function TodoGroups({
  groups,
  by,
  mine,
  now,
  onOpen,
  selecting,
  selected,
  onSelect,
}: {
  groups: TodoGroup[];
  by: TodoGroupBy;
  /** Shown in the owner's own order, so a row can be moved between rows. */
  mine: boolean;
  now: number;
  onOpen: (task: DeskTask) => void;
  selecting: boolean;
  selected: ReadonlySet<string>;
  onSelect: (id: string, on: boolean) => void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const [limit, setLimit] = useState(TABLE_ROW_STEP);
  const [dragged, setDragged] = useState<DeskTask | null>(null);
  const total = groups.reduce((sum, group) => sum + group.tasks.length, 0);
  /** How many of the shown rows stand before each open group. */
  const before = new Map(
    groups.map((group, index) => [
      group.key,
      groups
        .slice(0, index)
        .reduce((sum, one) => sum + (closed.has(one.key) ? 0 : one.tasks.length), 0),
    ]),
  );

  return (
    <div className="space-y-3">
      {groups.map((group) => {
        const shut = closed.has(group.key);
        const rows = shut
          ? []
          : group.tasks.slice(0, Math.max(0, limit - (before.get(group.key) ?? 0)));
        if (!shut && !rows.length) return null;
        const take = dropOf(by, group, now);
        const drop =
          dragged && take && !group.tasks.some((task) => task.id === dragged.id)
            ? () => {
                take(dragged);
                setDragged(null);
              }
            : undefined;
        return (
          <section
            key={group.key}
            aria-label={group.label || "To-dos"}
            onDragOver={(event) => {
              if (drop) event.preventDefault();
            }}
            onDrop={(event) => {
              if (!drop) return;
              event.preventDefault();
              drop();
            }}
            className={cn("rounded-ctl", drop && "outline-dashed outline-1 outline-primary/40")}
          >
            {group.label ? (
              <button
                type="button"
                aria-expanded={!shut}
                onClick={() =>
                  setClosed((now_) => {
                    const next = new Set(now_);
                    if (!next.delete(group.key)) next.add(group.key);
                    return next;
                  })
                }
                className="flex w-full items-center gap-1.5 rounded-ctl py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {shut ? (
                  <ChevronRight className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
                <span
                  className={cn(
                    "label-xs",
                    group.key === "Overdue" ? "text-destructive" : "text-primary/70",
                  )}
                >
                  {group.label}
                </span>
                <StatusPill label={String(group.tasks.length)} tone="muted" />
              </button>
            ) : null}
            {rows.length ? (
              <ul>
                {rows.map((task, index) => {
                  const above = rows[index - 1];
                  const after = group.tasks[index + 1];
                  const move = (beforeId: string | null) => {
                    if (!personalDesk.move(task.id, beforeId))
                      toast.message("It is there already.");
                  };
                  const sorted = mine && !task.done;
                  return (
                    <TodoRow
                      key={task.id}
                      task={task}
                      now={now}
                      onOpen={onOpen}
                      selecting={selecting}
                      selected={selected.has(task.id)}
                      onSelect={(on) => onSelect(task.id, on)}
                      order={
                        sorted
                          ? {
                              up: above ? () => move(above.id) : undefined,
                              down:
                                after && !after.done
                                  ? () => void personalDesk.move(after.id, task.id)
                                  : undefined,
                            }
                          : undefined
                      }
                      onDrag={sorted || by !== "none" ? setDragged : undefined}
                      onDropHere={
                        sorted && dragged && dragged.id !== task.id && !drop
                          ? () => {
                              personalDesk.move(dragged.id, task.id);
                              setDragged(null);
                            }
                          : undefined
                      }
                    />
                  );
                })}
              </ul>
            ) : null}
          </section>
        );
      })}
      {total > limit ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="text-meta text-muted-foreground">
            Showing {limit} of {total}
          </span>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => setLimit((n) => n + TABLE_ROW_STEP)}
          >
            Show more
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => setLimit(total)}
          >
            Show all {total}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
