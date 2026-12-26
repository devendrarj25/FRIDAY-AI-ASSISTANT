/** One to-do: tick it, open it, move it to another day, or take the rest from its menu. */
import {
  AlarmClock,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Flag,
  GripVertical,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Repeat,
  StickyNote,
  Sun,
  Trash2,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { toneText } from "@/components/friday/tones";
import { personalDesk, type DeskTask } from "@/lib/friday/personal-desk";
import { dayKey, isOverdue, whenText } from "@/lib/friday/task-view";
import { repeatWords } from "@/lib/friday/task-words";
import { cn } from "@/lib/utils";
import { laterChoices } from "./later";
import { finishTask, moveTasks, removeTasks } from "./use-desk";

/** What of the row's list decides how it moves. */
export type RowOrder = { up?: (() => void) | undefined; down?: (() => void) | undefined };

function Facts({ task, now }: { task: DeskTask; now: number }) {
  const late = isOverdue(task, now);
  const ticked = task.steps.filter((step) => step.done).length;
  const planned = task.day !== null && task.day <= dayKey(now) && !task.done;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-meta-sm text-muted-foreground">
      {task.done && task.doneAt ? <span>Finished {whenText(task.doneAt, now)}</span> : null}
      {!task.done && task.dueAt ? (
        <span className={cn("inline-flex items-center gap-1", late && toneText("destructive"))}>
          <CalendarClock className="size-3" aria-hidden="true" />
          {late ? "Overdue: " : ""}
          {whenText(task.dueAt, now)}
        </span>
      ) : null}
      {planned ? (
        <span className="inline-flex items-center gap-1">
          <Sun className="size-3" aria-hidden="true" /> Planned for today
        </span>
      ) : null}
      {task.repeat ? (
        <span className="inline-flex items-center gap-1">
          <Repeat className="size-3" aria-hidden="true" /> {repeatWords(task.repeat)}
        </span>
      ) : null}
      {task.list ? <span>#{task.list}</span> : null}
      {task.project ? <span>+{task.project}</span> : null}
      {task.waitingOn ? (
        <span className="inline-flex items-center gap-1">
          <UserRound className="size-3" aria-hidden="true" /> Waits for {task.waitingOn}
        </span>
      ) : null}
      {task.steps.length ? (
        <span className="inline-flex items-center gap-1">
          <ListChecks className="size-3" aria-hidden="true" /> {ticked} of {task.steps.length} steps
        </span>
      ) : null}
      {task.estimateMin ? <span>{task.estimateMin} min</span> : null}
      {task.note ? (
        <span className="inline-flex items-center gap-1" title={task.note}>
          <StickyNote className="size-3" aria-hidden="true" /> Note
        </span>
      ) : null}
    </span>
  );
}

export function TodoRow({
  task,
  now,
  onOpen,
  selecting = false,
  selected = false,
  onSelect,
  order,
  onDrag,
  onDropHere,
}: {
  task: DeskTask;
  now: number;
  onOpen: (task: DeskTask) => void;
  /** The box ticks the row for a bulk action instead of finishing it. */
  selecting?: boolean;
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  order?: RowOrder | undefined;
  /** Dragged by its handle; the list decides what a drop means. */
  onDrag?: ((task: DeskTask | null) => void) | undefined;
  onDropHere?: (() => void) | undefined;
}) {
  const dragging = Boolean(onDrag) && !task.done;
  return (
    <li
      data-todo={task.id}
      draggable={dragging}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", task.title);
        onDrag?.(task);
      }}
      onDragEnd={() => onDrag?.(null)}
      onDragOver={(event) => {
        if (onDropHere) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!onDropHere) return;
        event.preventDefault();
        event.stopPropagation();
        onDropHere();
      }}
      className="group flex items-start gap-2 border-b border-border/60 px-1 py-2 last:border-0 hover:bg-primary/6"
    >
      {dragging ? (
        <GripVertical
          className="mt-0.5 size-4 shrink-0 cursor-grab text-muted-foreground opacity-40 group-hover:opacity-100"
          aria-hidden="true"
        />
      ) : null}
      {selecting ? (
        <Checkbox
          className="mt-0.5"
          checked={selected}
          aria-label={`Select ${task.title}`}
          onCheckedChange={(next) => onSelect?.(next === true)}
        />
      ) : (
        <Checkbox
          className="mt-0.5 rounded-full"
          checked={task.done}
          aria-label={`${task.done ? "Reopen" : "Finish"} ${task.title}`}
          onCheckedChange={() => finishTask(task)}
        />
      )}
      <button
        type="button"
        className="min-w-0 flex-1 rounded-ctl text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-label={`Open ${task.title}`}
        onClick={() => onOpen(task)}
      >
        <span
          className={cn(
            "flex items-center gap-1.5 text-sm text-foreground",
            task.done && "text-muted-foreground line-through",
          )}
        >
          {task.priority === "high" ? (
            <Flag
              className={cn("size-3.5 shrink-0", toneText("warning"))}
              aria-label="High priority"
            />
          ) : null}
          <span className="min-w-0 break-words">{task.title}</span>
        </span>
        <Facts task={task} now={now} />
      </button>
      <span className="flex shrink-0 items-center gap-1">
        {!task.done ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`Move ${task.title} to another time`}
              >
                <AlarmClock className="size-3.5" /> Later
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {laterChoices(now).map((choice) => (
                <DropdownMenuItem key={choice.key} onSelect={() => moveTasks([task], choice.at)}>
                  {choice.label}
                  <span className="ml-auto pl-4 text-meta-sm text-muted-foreground">
                    {whenText(choice.at, now)}
                  </span>
                </DropdownMenuItem>
              ))}
              {task.dueAt !== null ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => moveTasks([task], null)}>
                    No date
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              aria-label={`More for ${task.title}`}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onOpen(task)}>
              <Pencil className="size-3.5" /> Edit
            </DropdownMenuItem>
            {!task.done ? (
              <>
                <DropdownMenuItem
                  onSelect={() =>
                    personalDesk.edit(task.id, {
                      day: task.day === dayKey(now) ? null : dayKey(now),
                    })
                  }
                >
                  <Sun className="size-3.5" />
                  {task.day === dayKey(now) ? "Take off today's plan" : "Plan for today"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    personalDesk.edit(task.id, {
                      priority: task.priority === "high" ? "normal" : "high",
                    })
                  }
                >
                  <Flag className="size-3.5" />
                  {task.priority === "high" ? "Normal priority" : "High priority"}
                </DropdownMenuItem>
              </>
            ) : null}
            {order?.up ? (
              <DropdownMenuItem onSelect={order.up}>
                <ArrowUp className="size-3.5" /> Move up
              </DropdownMenuItem>
            ) : null}
            {order?.down ? (
              <DropdownMenuItem onSelect={order.down}>
                <ArrowDown className="size-3.5" /> Move down
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => removeTasks([task])}>
              <Trash2 className="size-3.5" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </li>
  );
}
