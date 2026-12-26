/** One to-do, open: every field saves as it is changed, the steps have their own tab. */
import { useId, useState, type ReactNode } from "react";
import { Check, Loader2, Plus, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import { askText } from "@/lib/friday/ask-owner";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import { isDesktopApp } from "@/lib/friday/desktop";
import {
  personalDesk,
  type DeskTask,
  type TaskPriority,
  type TaskStep,
} from "@/lib/friday/personal-desk";
import { parseRecurrence, type Recurrence } from "@/lib/friday/speech-parse";
import { dayKey, isOverdue, namesIn, whenText } from "@/lib/friday/task-view";
import { repeatWords } from "@/lib/friday/task-words";
import { finishTask, removeTasks } from "./use-desk";

const two = (n: number) => String(n).padStart(2, "0");
const localValue = (at: number | null) => {
  if (at === null) return "";
  const day = new Date(at);
  return `${dayKey(at)}T${two(day.getHours())}:${two(day.getMinutes())}`;
};

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="label-xs text-muted-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

/** A text field that saves when it is left or Enter is pressed. */
function TextField({
  label,
  value,
  onSave,
  required = false,
  names,
  placeholder,
}: {
  label: string;
  value: string;
  onSave: (value: string) => void;
  required?: boolean;
  /** Offered while typing. */
  names?: readonly string[];
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  const [from, setFrom] = useState(value);
  if (from !== value) {
    setFrom(value);
    setText(value);
  }
  const save = () => {
    const next = text.trim();
    if (required && !next) setText(value);
    else if (next !== value) onSave(next);
  };
  return (
    <Field label={label}>
      {(id) => (
        <>
          <Input
            id={id}
            value={text}
            maxLength={200}
            list={names ? `${id}-names` : undefined}
            placeholder={placeholder}
            onChange={(event) => setText(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === "Enter") save();
            }}
            className="h-8 text-sm"
          />
          {names ? (
            <datalist id={`${id}-names`}>
              {names.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          ) : null}
        </>
      )}
    </Field>
  );
}

/** The usual repeats, at the task's own time and day. */
function repeatChoices(task: DeskTask, now: number): { key: string; rule: Recurrence }[] {
  const at = new Date(task.dueAt ?? now);
  const clock = task.dueAt
    ? { hour: at.getHours(), minute: at.getMinutes() }
    : { hour: 9, minute: 0 };
  return [
    { key: "day", rule: { every: "day", ...clock } },
    { key: "workdays", rule: { every: "week", weekdays: [1, 2, 3, 4, 5], ...clock } },
    { key: "week", rule: { every: "week", weekdays: [at.getDay()], ...clock } },
    { key: "month", rule: { every: "month", dayOfMonth: at.getDate(), ...clock } },
    {
      key: "year",
      rule: { every: "month", months: [at.getMonth()], dayOfMonth: at.getDate(), ...clock },
    },
  ];
}

function Steps({ task }: { task: DeskTask }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const save = (steps: TaskStep[]) => personalDesk.edit(task.id, { steps });
  const step = (title: string): TaskStep => ({
    id: `step-${crypto.randomUUID()}`,
    title: title.slice(0, 200),
    done: false,
  });
  const add = () => {
    // A pasted list becomes one step per line.
    const lines = text
      .split(/\r?\n|;/)
      .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
      .filter(Boolean);
    if (!lines.length) return;
    save([...task.steps, ...lines.map(step)]);
    setText("");
  };
  const split = async () => {
    setBusy(true);
    try {
      const answer = (await invokeToolPack(
        "tools/productivity/task-planner",
        { action: "break_down", goal: [task.title, task.note].filter(Boolean).join(". ") },
        { allowDisabled: true },
      )) as {
        ok: boolean;
        error?: string;
        value?: { ok?: boolean; error?: string; steps?: { title: string }[] };
      };
      const steps = answer.value?.steps ?? [];
      if (!steps.length) {
        toast.error(answer.value?.error || answer.error || "FRIDAY found no steps for this.");
        return;
      }
      const now = personalDesk.getSnapshot().tasks.find((row) => row.id === task.id);
      if (now)
        personalDesk.edit(task.id, { steps: [...now.steps, ...steps.map((s) => step(s.title))] });
      toast.success(`${steps.length} steps added. Change what does not fit.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Input
          value={text}
          aria-label="New step"
          placeholder="Add a step"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") add();
          }}
          className="h-8 text-sm"
        />
        <Button size="sm" disabled={!text.trim()} onClick={add}>
          <Plus className="size-3.5" /> Add
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !isDesktopApp()}
          title={
            isDesktopApp()
              ? "FRIDAY writes the steps with her own model"
              : "Splitting needs the FRIDAY desktop app"
          }
          onClick={() => split()}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          Split it for me
        </Button>
      </div>
      {task.steps.length ? (
        <ul>
          {task.steps.map((row) => (
            <li
              key={row.id}
              className="flex items-center gap-2 border-b border-border/60 py-1.5 text-sm last:border-0"
            >
              <Checkbox
                checked={row.done}
                aria-label={`${row.done ? "Untick" : "Tick"} ${row.title}`}
                onCheckedChange={(next) =>
                  save(
                    task.steps.map((one) =>
                      one.id === row.id ? { ...one, done: next === true } : one,
                    ),
                  )
                }
              />
              <span
                className={
                  row.done
                    ? "min-w-0 flex-1 break-words text-muted-foreground line-through"
                    : "min-w-0 flex-1 break-words"
                }
              >
                {row.title}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                aria-label={`Remove the step ${row.title}`}
                onClick={() => save(task.steps.filter((one) => one.id !== row.id))}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="No steps yet"
          hint="Small steps make a big to-do easy to start. Paste a list to add them all."
        />
      )}
    </div>
  );
}

function Fields({
  task,
  tasks,
  now,
  projects,
}: {
  task: DeskTask;
  tasks: readonly DeskTask[];
  now: number;
  projects: readonly string[];
}) {
  const save = (patch: Parameters<typeof personalDesk.edit>[1]) =>
    personalDesk.edit(task.id, patch);
  const [note, setNote] = useState(task.note);
  const choices = repeatChoices(task, now);
  const current = task.repeat
    ? (choices.find((one) => JSON.stringify(one.rule) === JSON.stringify(task.repeat))?.key ??
      "own")
    : "";
  const setRepeat = async (key: string) => {
    if (key === "own") return;
    if (key === "") return void save({ repeat: null });
    const rule =
      key === "say"
        ? await askText({
            title: "How often does it come back?",
            label: "In your words",
            placeholder: "every 2 days · har somvar 8 baje · last working day of the month",
            confirmLabel: "Set it",
            check: (value) =>
              parseRecurrence(value)
                ? ""
                : "Say it like “every monday” or “every month on the 5th”.",
          }).then((words) => (words ? parseRecurrence(words) : null))
        : choices.find((one) => one.key === key)!.rule;
    if (rule) save({ repeat: rule });
  };
  return (
    <div className="space-y-4">
      <TextField
        label="What needs doing"
        value={task.title}
        required
        onSave={(title) => save({ title })}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Due">
          {(id) => (
            <Input
              id={id}
              type="datetime-local"
              value={localValue(task.dueAt)}
              onChange={(event) => {
                const at = event.target.value ? new Date(event.target.value).getTime() : null;
                if (at === null || Number.isFinite(at)) save({ dueAt: at });
              }}
              className="h-8 text-sm"
            />
          )}
        </Field>
        <Field label="Comes back">
          {(id) => (
            <select
              id={id}
              className={`${SELECT_CLASS} w-full`}
              value={current}
              onChange={(event) => void setRepeat(event.target.value)}
            >
              <option value="">Once</option>
              {choices.map((one) => (
                <option key={one.key} value={one.key}>
                  {repeatWords(one.rule)}
                </option>
              ))}
              {task.repeat && current === "own" ? (
                <option value="own">{repeatWords(task.repeat)}</option>
              ) : null}
              <option value="say">Something else…</option>
            </select>
          )}
        </Field>
        <Field label="Plan to do it on">
          {(id) => (
            <Input
              id={id}
              type="date"
              value={task.day ?? ""}
              onChange={(event) => save({ day: event.target.value || null })}
              className="h-8 text-sm"
            />
          )}
        </Field>
        <Field label="Priority">
          {(id) => (
            <select
              id={id}
              className={`${SELECT_CLASS} w-full`}
              value={task.priority}
              onChange={(event) => save({ priority: event.target.value as TaskPriority })}
            >
              <option value="high">High</option>
              <option value="normal">Normal</option>
              <option value="low">Low</option>
            </select>
          )}
        </Field>
        <TextField
          label="List"
          value={task.list}
          names={namesIn(tasks, "list")}
          placeholder="Office"
          onSave={(list) => save({ list: list.slice(0, 60) })}
        />
        <TextField
          label="Project"
          value={task.project}
          names={[...new Set([...projects, ...namesIn(tasks, "project")])]}
          onSave={(project) => save({ project: project.slice(0, 80) })}
        />
        <TextField
          label="Waiting for"
          value={task.waitingOn}
          names={namesIn(tasks, "waitingOn")}
          placeholder="Nobody: it is your turn"
          onSave={(waitingOn) => save({ waitingOn: waitingOn.slice(0, 80) })}
        />
        <Field label="Takes (minutes)">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={5}
              max={1440}
              step={5}
              value={task.estimateMin ?? ""}
              onChange={(event) => {
                const minutes = Math.round(Number(event.target.value));
                save({ estimateMin: minutes > 0 ? Math.min(minutes, 1440) : null });
              }}
              className="h-8 text-sm"
            />
          )}
        </Field>
      </div>
      <Field label="Note">
        {(id) => (
          <Textarea
            id={id}
            value={note}
            rows={5}
            maxLength={2000}
            onChange={(event) => setNote(event.target.value)}
            onBlur={() => note.trim() !== task.note && save({ note: note.trim() })}
            className="text-sm"
          />
        )}
      </Field>
      <p className="text-meta-sm text-muted-foreground">
        Added {whenText(task.createdAt, now)}. Changes are kept as you make them.
      </p>
    </div>
  );
}

export function TodoDetails({
  task,
  tasks,
  now,
  projects,
  onClose,
}: {
  task: DeskTask;
  tasks: readonly DeskTask[];
  now: number;
  /** The names of the project workspaces. */
  projects: readonly string[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState("fields");
  const late = isOverdue(task, now);
  return (
    <DetailsSheet
      title={task.title}
      idPrefix="todo"
      badges={
        <StatusPill
          label={task.done ? "Finished" : late ? "Overdue" : "Open"}
          tone={task.done ? "accent" : late ? "destructive" : "primary"}
        />
      }
      summary={
        [
          task.done && task.doneAt ? `Finished ${whenText(task.doneAt, now)}` : "",
          !task.done && task.dueAt ? `Due ${whenText(task.dueAt, now)}` : "",
          task.repeat ? `Comes back ${repeatWords(task.repeat)}` : "",
          task.waitingOn ? `Waits for ${task.waitingOn}` : "",
        ]
          .filter(Boolean)
          .join(" · ") || "No date yet"
      }
      header={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => finishTask(task)}>
            {task.done ? <RotateCcw className="size-3.5" /> : <Check className="size-3.5" />}
            {task.done ? "Open again" : "Finish"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              onClose();
              removeTasks([task]);
            }}
          >
            <Trash2 className="size-3.5" /> Delete
          </Button>
        </div>
      }
      tabs={[
        { key: "fields", label: "Details" },
        { key: "steps", label: "Steps", count: task.steps.length },
      ]}
      value={tab}
      onTab={setTab}
      onClose={onClose}
      backTo={`[data-todo="${task.id}"] button`}
    >
      {tab === "steps" ? (
        <Steps task={task} />
      ) : (
        <Fields key={task.id} task={task} tasks={tasks} now={now} projects={projects} />
      )}
    </DetailsSheet>
  );
}
