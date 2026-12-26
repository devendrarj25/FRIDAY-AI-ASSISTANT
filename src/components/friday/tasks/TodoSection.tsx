/** The to-do list: add, find, group, order, change many at once, start a ready list, hand it to a calendar. */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarPlus,
  Check,
  CheckSquare,
  ClipboardList,
  Flag,
  Inbox,
  ListTodo,
  Tag,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BulkBar } from "@/components/friday/capability/BulkBar";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import { isDesktopApp } from "@/lib/friday/desktop";
import { personalDesk, type DeskTask, type TaskPriority } from "@/lib/friday/personal-desk";
import {
  TODO_GROUPS,
  TODO_SORTS,
  countTasks,
  filterTasks,
  groupTasks,
  namesIn,
  sortTasks,
  type TodoGroupBy,
  type TodoSort,
} from "@/lib/friday/task-view";
import { TODO_FILTERS, type TodoFilter } from "@/lib/friday/tasks-sections";
import { QuickAdd } from "./QuickAdd";
import { ReadyLists } from "./ReadyLists";
import { TodoGroups } from "./TodoGroups";
import { laterChoices } from "./later";
import { finishTask, moveTasks, removeTasks } from "./use-desk";

const FILTER_LABEL: Record<TodoFilter, string> = {
  open: "Open",
  today: "For today",
  overdue: "Overdue",
  week: "7 days",
  undated: "No date",
  waiting: "Waiting for someone",
  done: "Finished",
  all: "All",
};

const PRIORITIES = [
  { key: "", label: "Any priority" },
  { key: "high", label: "High" },
  { key: "normal", label: "Normal" },
  { key: "low", label: "Low" },
];

const EMPTY_LINE: Partial<Record<TodoFilter, string>> = {
  today: "Nothing asks for you today.",
  overdue: "Nothing is overdue.",
  week: "Nothing is due in the next seven days.",
  undated: "Every to-do has a date.",
  waiting: "You wait for nobody. Write @Name in a to-do to note who it waits for.",
  done: "Nothing finished yet.",
};

/** Saves the open to-dos as a calendar file, through the toolkit and its own question. */
async function saveCalendar() {
  const answer = (await invokeToolPack(
    "tools/productivity/task-planner",
    { action: "export_ics" },
    { allowDisabled: true },
  )) as { ok: boolean; error?: string; value?: { ok?: boolean; error?: string; answer?: string } };
  const value = answer.value;
  if (answer.ok && value?.ok !== false)
    toast.success(value?.answer || "The calendar file is saved.");
  else toast.error(value?.error || answer.error || "The calendar file was not saved.");
}

export function TodoSection({
  tasks,
  now,
  filter,
  onFilter,
  onOpen,
}: {
  tasks: readonly DeskTask[];
  now: number;
  filter: TodoFilter;
  onFilter: (filter: TodoFilter) => void;
  onOpen: (task: DeskTask) => void;
}) {
  const [text, setText] = useState("");
  const query = useDeferredValue(text);
  const [list, setList] = useState("");
  const [project, setProject] = useState("");
  const [priority, setPriority] = useState<TaskPriority | "">("");
  const [by, setBy] = useState<TodoGroupBy>("date");
  const [sort, setSort] = useState<TodoSort>("due");
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement | null;
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (at?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const lists = useMemo(() => namesIn(tasks, "list"), [tasks]);
  const projects = useMemo(() => namesIn(tasks, "project"), [tasks]);
  // A list that was emptied or renamed is no filter any more.
  const inList = lists.includes(list) ? list : "";
  const inProject = projects.includes(project) ? project : "";
  const counts = useMemo(() => countTasks(tasks, now), [tasks, now]);
  const shown = useMemo(
    () =>
      sortTasks(
        filterTasks(
          tasks,
          { filter, text: query, list: inList, project: inProject, priority },
          now,
        ),
        sort,
      ),
    [tasks, filter, query, inList, inProject, priority, now, sort],
  );
  const groups = useMemo(() => groupTasks(shown, by, now), [shown, by, now]);
  const filtered = Boolean(text || inList || inProject || priority || filter !== "open");
  const clear = () => {
    setText("");
    setList("");
    setProject("");
    setPriority("");
    onFilter("open");
  };

  const chosen = tasks.filter((task) => picked.has(task.id));
  const hidden = chosen.filter((task) => !shown.some((row) => row.id === task.id)).length;
  const stop = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  const change = (patch: Parameters<typeof personalDesk.edit>[1], said: string) => {
    for (const task of chosen) personalDesk.edit(task.id, patch);
    toast.success(`${chosen.length} to-dos: ${said}`, {
      action: { label: "Undo", onClick: () => personalDesk.put(chosen) },
    });
    stop();
  };

  const clearFinished = async () => {
    const done = tasks.filter((task) => task.done);
    const yes = await askConfirm({
      title: `Clear ${done.length} finished to-dos?`,
      lines: ["They leave the list and the reviews of past days. Open to-dos stay."],
      confirmLabel: "Clear finished",
      destructive: true,
    });
    if (!yes) return;
    personalDesk.clearDone();
    toast.success("Finished to-dos cleared.", {
      action: { label: "Undo", onClick: () => personalDesk.put(done) },
    });
  };

  const renameList = async () => {
    const name = await askText({
      title: `Rename the list “${inList}”`,
      label: "New name",
      value: inList,
      lines: ["An empty name takes the to-dos off the list; none is deleted."],
      confirmLabel: "Rename",
      optional: true,
    });
    if (name === null) return;
    const next = name.trim().slice(0, 60);
    for (const task of tasks) if (task.list === inList) personalDesk.edit(task.id, { list: next });
    setList(next);
    toast.success(next ? `The list is called “${next}” now.` : "The to-dos are on no list now.");
  };

  return (
    <HudPanel
      title="To-do"
      icon={ListTodo}
      hint={`${counts.open} open · ${counts.done} done`}
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            aria-pressed={selecting}
            disabled={!tasks.length}
            title={tasks.length ? undefined : "There is no to-do to select"}
            onClick={() => (selecting ? stop() : setSelecting(true))}
          >
            <CheckSquare className="size-3.5" /> {selecting ? "Stop selecting" : "Select"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => setReady(true)}
          >
            <ClipboardList className="size-3.5" /> Ready lists
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!isDesktopApp() || busy !== null || !counts.open}
            title={
              isDesktopApp()
                ? "Save the open to-dos with a date as an .ics file for any calendar"
                : "Saving a file needs the FRIDAY desktop app"
            }
            onClick={async () => {
              setBusy("ics");
              try {
                await saveCalendar();
              } finally {
                setBusy(null);
              }
            }}
          >
            <CalendarPlus className="size-3.5" /> Calendar file
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!counts.done}
            title={counts.done ? undefined : "Nothing is finished yet"}
            onClick={() => clearFinished()}
          >
            <Trash2 className="size-3.5" /> Clear finished
          </Button>
        </>
      }
    >
      <div className="mb-2">
        <QuickAdd
          now={now}
          defaults={{
            ...(inList ? { list: inList } : {}),
            ...(inProject ? { project: inProject } : {}),
            ...(priority ? { priority } : {}),
          }}
        />
      </div>
      <CapabilityToolbar
        searchRef={searchRef}
        search={{
          value: text,
          onChange: setText,
          label: "Search to-dos",
          placeholder: "Search your to-dos…",
        }}
        selects={[
          {
            label: "List",
            value: inList,
            onChange: setList,
            options: [
              { key: "", label: "All lists" },
              ...lists.map((name) => ({ key: name, label: name })),
            ],
          },
          {
            label: "Project",
            value: inProject,
            onChange: setProject,
            options: [
              { key: "", label: "All projects" },
              ...projects.map((name) => ({ key: name, label: name })),
            ],
          },
          {
            label: "Priority",
            value: priority,
            onChange: (key) => setPriority(key as TaskPriority | ""),
            options: PRIORITIES,
          },
          {
            label: "Group",
            value: by,
            onChange: (key) => setBy(key as TodoGroupBy),
            options: TODO_GROUPS,
          },
          {
            label: "Sort",
            value: sort,
            onChange: (key) => {
              setSort(key as TodoSort);
              // The owner's own order runs through the whole list, not inside dates.
              if (key === "mine" && by === "date") setBy("none");
            },
            options: TODO_SORTS,
          },
        ]}
        status={{
          value: filter,
          onChange: (key) => onFilter(key as TodoFilter),
          tabs: TODO_FILTERS.map((key) => ({
            key,
            label: `${FILTER_LABEL[key]} (${counts[key]})`,
          })),
        }}
        filtered={filtered}
        onClear={clear}
      />
      {inList ? (
        <div className="mb-2 flex items-center gap-2 text-meta text-muted-foreground">
          <Tag className="size-3.5" aria-hidden="true" />
          The list “{inList}”
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={() => renameList()}>
            Rename
          </Button>
        </div>
      ) : null}
      {selecting ? (
        <div className="mb-2">
          <BulkBar
            label="Change many to-dos"
            shown={shown.length}
            selected={chosen.length}
            hidden={hidden}
            allShownSelected={shown.every((task) => picked.has(task.id))}
            onSelectShown={(on) => setPicked(new Set(on ? shown.map((task) => task.id) : []))}
            onClearSelection={() => setPicked(new Set())}
            busy={null}
            disabled={false}
            actions={[
              {
                key: "done",
                label: "Finish",
                icon: Check,
                ticked: true,
                main: true,
                run: () => {
                  const open = chosen.filter((task) => !task.done);
                  if (open.length === 1) finishTask(open[0]!, true);
                  else {
                    for (const task of open) personalDesk.settle(task.id, true);
                    toast.success(`Finished ${open.length} to-dos`, {
                      action: {
                        label: "Undo",
                        onClick: () => {
                          for (const task of open) personalDesk.settle(task.id, false);
                        },
                      },
                    });
                  }
                  stop();
                },
              },
              {
                key: "tomorrow",
                label: "Tomorrow",
                icon: CalendarPlus,
                ticked: true,
                run: () => {
                  moveTasks(
                    chosen.filter((task) => !task.done),
                    laterChoices(now).find((choice) => choice.key === "tomorrow")!.at,
                  );
                  stop();
                },
              },
              {
                key: "high",
                label: "High priority",
                icon: Flag,
                ticked: true,
                run: () => change({ priority: "high" }, "high priority"),
              },
              {
                key: "list",
                label: "Put on a list",
                icon: Inbox,
                ticked: true,
                run: () =>
                  void askText({
                    title: `Put ${chosen.length} to-dos on a list`,
                    label: "Name of the list",
                    placeholder: lists.join(", ") || "Office",
                    confirmLabel: "Put on it",
                  }).then((name) => {
                    if (name?.trim())
                      change({ list: name.trim().slice(0, 60) }, `on “${name.trim()}”`);
                  }),
              },
              {
                key: "delete",
                label: "Delete",
                icon: Trash2,
                ticked: true,
                apart: true,
                run: () => {
                  removeTasks(chosen);
                  stop();
                },
              },
            ]}
          />
        </div>
      ) : null}
      {groups.length ? (
        <TodoGroups
          groups={groups}
          by={by}
          mine={sort === "mine"}
          now={now}
          onOpen={onOpen}
          selecting={selecting}
          selected={picked}
          onSelect={(id, on) =>
            setPicked((before) => {
              const next = new Set(before);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            })
          }
        />
      ) : tasks.length ? (
        <EmptyState
          icon={ListTodo}
          title={
            text || inList || inProject || priority
              ? "No to-do matches."
              : (EMPTY_LINE[filter] ?? "Everything is finished.")
          }
          {...(filtered
            ? {
                action: (
                  <Button size="sm" variant="outline" onClick={clear}>
                    Show all open
                  </Button>
                ),
              }
            : {})}
        />
      ) : (
        <EmptyState
          icon={ListTodo}
          title="Nothing to do yet"
          hint="Add one above, start a ready list, or say “todo: renew the licence” or “kal 5 baje bill bharna yaad dilana” in chat."
          action={
            <Button size="sm" variant="outline" onClick={() => setReady(true)}>
              <ClipboardList className="size-3.5" /> See the ready lists
            </Button>
          }
        />
      )}
      <ReadyLists
        open={ready}
        onClose={() => setReady(false)}
        tasks={tasks}
        onStarted={(name) => {
          setReady(false);
          clear();
          setList(name);
        }}
      />
    </HudPanel>
  );
}
