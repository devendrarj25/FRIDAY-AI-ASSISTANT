/**
 * FRIDAY · personal desk (tasks, reminders, notes, activity summary)
 *
 * Tasks/reminders persist through the one persist.ts path. Notes are stored
 * in the existing memory engine (no second notes database). Summaries are
 * built from the task ledger, this desk and memory — never from invented days.
 */

import { readDiskState, readLocalState, restoreFromDisk, writeState } from "./persist";
import { memory } from "./self/memory-engine";
import { ledger } from "./self/task-ledger";
import { notifications } from "./notifications";
import { NOTE_TAG, SOCIAL_DRAFT_TAG } from "./owner-work-logic";
import { considerLifeTrigger } from "./assistant-conduct";
import { autonomy } from "./self/autonomy";
import { lastOccurrence, nextOccurrence, type Recurrence } from "./speech-parse";
import { readTaskLine } from "./task-words";

export type TaskPriority = "high" | "normal" | "low";

/** One small step inside a task. */
export type TaskStep = { id: string; title: string; done: boolean };

export type DeskTask = {
  id: string;
  title: string;
  dueAt: number | null;
  done: boolean;
  createdAt: number;
  doneAt: number | null;
  remindedAt: number | null;
  /** The owner switched its ringing off for now: it stays on the list. */
  paused?: boolean;
  /** Set once the heads-up before the due time has been shown. Older stored tasks have none. */
  warnedAt?: number | null;
  priority: TaskPriority;
  /** The list it is on ("Office"); empty for none. */
  list: string;
  /** How long the owner thinks it takes, in minutes. */
  estimateMin: number | null;
  note: string;
  /** The project it belongs to, by its name; empty for none. */
  project: string;
  /** Who it waits for ("Ravi"); empty when it is the owner's own turn. */
  waitingOn: string;
  /** The day the owner means to work on it (YYYY-MM-DD), apart from the time it is due. */
  day: string | null;
  /** How it comes back: finishing it opens the next one. */
  repeat: Recurrence | null;
  steps: TaskStep[];
  /** The row of the reminder store it came from (electron/reminder-engine.cjs), so both say the same. */
  reminderId?: string;
  /** On a finished repeating task: the one that was opened after it. */
  nextId?: string;
};

/** What may be set beside the title and the due time when a task is added. */
export type TaskExtra = Partial<
  Pick<
    DeskTask,
    | "priority"
    | "list"
    | "estimateMin"
    | "note"
    | "project"
    | "waitingOn"
    | "day"
    | "repeat"
    | "steps"
    | "reminderId"
  >
>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EVERY = new Set(["interval", "hour", "day", "week", "month"]);

/** A stored rule, or null when it is none FRIDAY can work with. */
function ruleOf(value: unknown): Recurrence | null {
  const rule = value as Recurrence | null;
  return rule && typeof rule === "object" && EVERY.has(rule.every) && Number.isFinite(rule.hour)
    ? rule
    : null;
}

const stepsOf = (value: unknown): TaskStep[] =>
  (Array.isArray(value) ? value : []).flatMap((raw) => {
    const step = raw as Partial<TaskStep> | null;
    return step && typeof step === "object" && typeof step.title === "string" && step.title
      ? [
          {
            id: typeof step.id === "string" && step.id ? step.id : nextId(),
            title: step.title,
            done: step.done === true,
          },
        ]
      : [];
  });

/** A stored task in today's shape: a record from an older FRIDAY has no priority, list, estimate or note. */
export function migrateTask(raw: unknown): DeskTask | null {
  if (!raw || typeof raw !== "object") return null;
  const task = raw as Partial<DeskTask>;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const moment = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    ...task,
    id: text(task.id) || nextId(),
    title: text(task.title),
    dueAt: moment(task.dueAt),
    done: task.done === true,
    createdAt: moment(task.createdAt) ?? 0,
    doneAt: moment(task.doneAt),
    remindedAt: moment(task.remindedAt),
    priority: task.priority === "high" || task.priority === "low" ? task.priority : "normal",
    list: text(task.list),
    estimateMin: moment(task.estimateMin),
    note: text(task.note),
    project: text(task.project),
    waitingOn: text(task.waitingOn),
    day: DAY.test(text(task.day)) ? text(task.day) : null,
    repeat: ruleOf(task.repeat),
    steps: stepsOf(task.steps),
  };
}

const migrateTasks = (rows: unknown): DeskTask[] =>
  (Array.isArray(rows) ? rows : []).map(migrateTask).filter((task) => task !== null);

/** How long before the due time the heads-up is shown. */
export const HEADS_UP_MS = 60 * 60_000;

/** Where a task stands against its deadline: nothing to say yet, a heads-up is due, or the time has come. */
export function deadlineStage(
  task: Pick<DeskTask, "done" | "dueAt" | "remindedAt" | "warnedAt" | "paused">,
  now: number,
): "none" | "heads-up" | "due" {
  if (task.done || task.paused || task.dueAt == null) return "none";
  if (task.dueAt <= now) return task.remindedAt ? "none" : "due";
  if (task.dueAt - now <= HEADS_UP_MS && !task.warnedAt) return "heads-up";
  return "none";
}

/**
 * A repeating task that rang and was left open comes back at its next time: a daily reminder rings tomorrow too, also
 * when nobody ticked today's. Pure.
 */
export function nextRing(task: DeskTask, now: number): DeskTask {
  if (task.done || task.paused || !task.repeat || task.dueAt === null || !task.remindedAt)
    return task;
  const next = nextOccurrence(task.repeat, task.dueAt);
  if (next === null || next > now) return task;
  // After a gap one ring stands for the missed ones.
  return { ...task, dueAt: lastOccurrence(task.repeat, now) ?? next, remindedAt: null };
}

export type DeskState = {
  tasks: DeskTask[];
};

/**
 * The list after one task was finished or opened again. A finished task that repeats stays as done and the next one is
 * opened for its next time, always a future one; opening it again takes that next one away while it is untouched. Pure.
 */
export function settleTask(
  tasks: readonly DeskTask[],
  id: string,
  done: boolean,
  now: number,
): DeskTask[] {
  const task = tasks.find((item) => item.id === id);
  if (!task || task.done === done) return [...tasks];
  if (!done) {
    const next = task.nextId ? tasks.find((item) => item.id === task.nextId) : undefined;
    const untouched = next && !next.done && next.repeat;
    const { nextId: _gone, ...rest } = task;
    const open: DeskTask = {
      ...rest,
      done: false,
      doneAt: null,
      ...(untouched ? { repeat: next.repeat } : {}),
    };
    return tasks
      .filter((item) => !(untouched && item.id === next.id))
      .map((item) => (item.id === id ? open : item));
  }
  const dueAt = task.repeat ? nextOccurrence(task.repeat, Math.max(task.dueAt ?? now, now)) : null;
  const finished: DeskTask = { ...task, done: true, doneAt: now };
  if (!task.repeat || dueAt === null)
    return tasks.map((item) => (item.id === id ? finished : item));
  const { reminderId: _own, nextId: _old, ...rest } = task;
  const next: DeskTask = {
    ...rest,
    id: nextId(),
    dueAt,
    done: false,
    doneAt: null,
    createdAt: now,
    remindedAt: null,
    warnedAt: null,
    day: null,
    steps: task.steps.map((step) => ({ ...step, done: false })),
  };
  return tasks.flatMap((item) =>
    item.id === id ? [next, { ...finished, repeat: null, nextId: next.id }] : [item],
  );
}

const STORAGE_KEY = "friday.personal-desk.v1";
let seq = 0;
const nextId = () => `desk-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;

class PersonalDesk {
  private tasks: DeskTask[] = [];
  private loaded = false;
  private opened: Promise<unknown> | null = null;
  private listeners = new Set<() => void>();
  private snapshot: DeskState = { tasks: [] };

  /** The page re-reads the list through useSyncExternalStore. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    if (typeof window === "undefined") return;
    const local = readLocalState<DeskState>(STORAGE_KEY);
    if (local?.tasks) this.tasks = migrateTasks(local.tasks);
    this.refresh();
    restoreFromDisk<DeskState>(STORAGE_KEY, (disk) => {
      if (disk?.tasks?.length) {
        this.tasks = migrateTasks(disk.tasks);
        this.refresh();
      }
    });
  }

  /** The saved list is in: a change made before this could write over it. */
  async ready(): Promise<void> {
    this.load();
    this.opened ??= readDiskState(STORAGE_KEY);
    await this.opened;
  }

  /** Replaces the list with what `change` makes of it, saves it and tells the page (desk-services.ts). */
  update(change: (tasks: DeskTask[]) => DeskTask[]): void {
    this.load();
    this.tasks = change(this.tasks);
    this.emit();
  }

  /** A new snapshot object only when the list changed, then tell the page. */
  private refresh() {
    this.snapshot = { tasks: [...this.tasks] };
    for (const listener of this.listeners) listener();
  }

  private emit() {
    this.refresh();
    if (typeof window === "undefined") return;
    writeState(STORAGE_KEY, { tasks: this.tasks } satisfies DeskState);
  }

  reset() {
    this.loaded = true;
    this.tasks = [];
    this.emit();
  }

  restore(state: DeskState) {
    this.loaded = true;
    this.tasks = migrateTasks(state.tasks);
    this.emit();
  }

  /** Stable between changes, so a subscribed component does not re-render for nothing. */
  getSnapshot(): DeskState {
    this.load();
    return this.snapshot;
  }

  /** Tick or untick one task by id (the page's checkbox). */
  toggle(id: string): DeskTask | null {
    this.load();
    const task = this.tasks.find((item) => item.id === id);
    if (!task) return null;
    return this.settle(id, !task.done);
  }

  /** Finish a task or open it again. A repeating one opens its next time; one from the reminders is settled there too. */
  settle(id: string, done: boolean, now = Date.now()): DeskTask | null {
    this.load();
    const before = this.tasks.find((item) => item.id === id);
    if (!before) return null;
    if (before.done !== done) {
      this.tasks = settleTask(this.tasks, id, done, now);
      this.emit();
      this.tellReminders(before, { done });
    }
    return this.tasks.find((item) => item.id === id) ?? null;
  }

  /** Change fields of one task. A new time is told again when it comes. */
  edit(id: string, patch: Partial<Omit<DeskTask, "id" | "done" | "doneAt" | "createdAt">>) {
    this.load();
    const before = this.tasks.find((item) => item.id === id);
    if (!before) return null;
    const moved = patch.dueAt !== undefined && patch.dueAt !== before.dueAt;
    const next: DeskTask = {
      ...before,
      ...patch,
      ...(moved ? { remindedAt: null, warnedAt: null } : {}),
    };
    this.tasks = this.tasks.map((item) => (item.id === id ? next : item));
    this.emit();
    if (moved || (patch.title !== undefined && patch.title !== before.title))
      this.tellReminders(before, { dueAt: next.dueAt, text: next.title });
    return next;
  }

  /** Switch the ringing of one task off or on again. One that was missed meanwhile rings now, a repeating one next time. */
  setPaused(id: string, paused: boolean, now = Date.now()): DeskTask | null {
    this.load();
    const before = this.tasks.find((item) => item.id === id);
    if (!before) return null;
    const { paused: _was, ...rest } = before;
    const missed = !paused && before.repeat && before.dueAt !== null && before.dueAt <= now;
    const next: DeskTask = {
      ...rest,
      ...(paused ? { paused: true } : {}),
      ...(missed
        ? {
            dueAt: nextOccurrence(before.repeat!, now) ?? before.dueAt,
            remindedAt: null,
            warnedAt: null,
          }
        : {}),
    };
    this.tasks = this.tasks.map((item) => (item.id === id ? next : item));
    this.emit();
    return next;
  }

  /** Adds the to-dos of a backup that are not on the list; answers how many. What is on it stays as it is. */
  importNow(rows: unknown): number {
    this.load();
    const have = new Set(this.tasks.map((task) => task.id));
    const fresh = migrateTasks(rows).filter((task) => task.title && !have.has(task.id));
    if (!fresh.length) return 0;
    this.tasks = [...this.tasks, ...fresh];
    this.emit();
    return fresh.length;
  }

  /** Puts tasks back as they were: a changed one in its place, a deleted one on top (the Undo of the page). */
  put(rows: readonly DeskTask[]): void {
    this.load();
    const now = new Map(this.tasks.map((task) => [task.id, task]));
    const back = new Map(rows.map((task) => [task.id, task]));
    this.tasks = [
      ...rows.filter((task) => !now.has(task.id)),
      ...this.tasks.map((task) => back.get(task.id) ?? task),
    ];
    this.emit();
    for (const task of rows)
      this.tellReminders(task, { done: task.done, dueAt: task.dueAt, text: task.title });
  }

  /** Puts one task before another in the owner's own order; without a target it goes to the end. */
  move(id: string, beforeId: string | null): boolean {
    this.load();
    const task = this.tasks.find((item) => item.id === id);
    if (!task || id === beforeId) return false;
    const rest = this.tasks.filter((item) => item.id !== id);
    const at = beforeId ? rest.findIndex((item) => item.id === beforeId) : rest.length;
    if (at < 0) return false;
    this.tasks = [...rest.slice(0, at), task, ...rest.slice(at)];
    this.emit();
    return true;
  }

  /** The reminder a task came from follows it, so the reminders and the to-do list never disagree. */
  private tellReminders(
    task: DeskTask,
    change: { done?: boolean; dueAt?: number | null; text?: string },
  ) {
    if (!task.reminderId || typeof window === "undefined") return;
    const bridge = window.friday as unknown as {
      settleReminder?: (id: string, change: unknown) => Promise<unknown>;
    };
    void bridge?.settleReminder?.(task.reminderId, change)?.catch(() => undefined);
  }

  /** Delete one task by id. */
  remove(id: string): boolean {
    this.load();
    const gone = this.tasks.find((item) => item.id === id);
    if (!gone) return false;
    this.tasks = this.tasks.filter((item) => item.id !== id);
    this.emit();
    if (!gone.done) this.tellReminders(gone, { done: true });
    return true;
  }

  /** Delete every finished task. */
  clearDone(): number {
    this.load();
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((item) => !item.done);
    if (this.tasks.length !== before) this.emit();
    return before - this.tasks.length;
  }

  add(title: string, dueAt: number | null = null, extra: TaskExtra = {}): DeskTask {
    this.load();
    const task: DeskTask = {
      priority: "normal",
      list: "",
      estimateMin: null,
      note: "",
      project: "",
      waitingOn: "",
      day: null,
      repeat: null,
      steps: [],
      ...extra,
      id: nextId(),
      title: title.trim().slice(0, 200),
      dueAt,
      done: false,
      createdAt: Date.now(),
      doneAt: null,
      remindedAt: null,
    };
    this.tasks = [task, ...this.tasks];
    this.emit();
    return task;
  }

  complete(match: string): DeskTask | null {
    this.load();
    const want = match.trim().toLowerCase();
    const task = this.tasks.find((item) => !item.done && item.title.toLowerCase().includes(want));
    return task ? this.settle(task.id, true) : null;
  }

  list(opts: { includeDone?: boolean } = {}): DeskTask[] {
    this.load();
    return this.tasks.filter((task) => opts.includeDone || !task.done);
  }

  /**
   * Reminders an agent tool wrote in the desktop app (the workspace reminder file) join this desk, once each, so
   * they show in the HUD and fire when due like any other. Nothing happens in the browser preview.
   */
  async importToolReminders(): Promise<number> {
    this.load();
    const bridge =
      typeof window === "undefined"
        ? undefined
        : (window.friday as unknown as {
            pullReminders?: () => Promise<{
              ok: boolean;
              items: { id: string; text: string; dueAt: number | null }[];
              closed?: string[];
            }>;
          });
    if (!bridge?.pullReminders) return 0;
    let pulled: Awaited<ReturnType<NonNullable<typeof bridge.pullReminders>>>;
    try {
      pulled = await bridge.pullReminders();
    } catch {
      return 0;
    }
    if (!pulled?.ok) return 0;
    for (const item of pulled.items) this.add(item.text, item.dueAt, { reminderId: item.id });
    // What a toolkit finished in the reminders is finished here too.
    const closed = new Set(pulled.closed ?? []);
    const open = this.tasks.filter((task) => !task.done && closed.has(task.reminderId ?? ""));
    if (open.length) {
      const now = Date.now();
      this.update((tasks) =>
        open.reduce<DeskTask[]>((rows, task) => settleTask(rows, task.id, true, now), tasks),
      );
    }
    return pulled.items.length;
  }

  fireDueReminders(now = Date.now()): DeskTask[] {
    this.load();
    const snap = autonomy.getSnapshot();
    const gate = considerLifeTrigger({
      kind: "reminder",
      now,
      offeredAt: [],
      level: snap.approvalLevel,
      halted: snap.halted,
      solicited: true,
    });
    if (!gate.offer) return [];
    this.tasks = this.tasks.map((task) => nextRing(task, now));
    const soon = this.tasks.filter((task) => deadlineStage(task, now) === "heads-up");
    for (const task of soon) {
      task.warnedAt = now;
      const minutes = Math.max(1, Math.round(((task.dueAt ?? now) - now) / 60_000));
      notifications.push({
        id: `desk-headsup:${task.id}`,
        level: "info",
        title: `Coming up in ${minutes} min: ${task.title}`,
        detail: "A heads-up before the time you set. Nothing is done for you.",
        source: "Personal desk",
        route: "/tasks?section=today",
      });
    }
    const due = this.tasks.filter((task) => deadlineStage(task, now) === "due");
    for (const task of due) {
      task.remindedAt = now;
      notifications.push({
        id: `desk-reminder:${task.id}`,
        level: "action",
        title: `Reminder: ${task.title}`,
        detail: "This is the time you asked me to remind you.",
        source: "Personal desk",
        route: "/tasks?section=today",
      });
    }
    if (due.length || soon.length) this.emit();
    return due;
  }

  addNote(title: string, body: string) {
    return memory.remember({
      tier: "semantic",
      title: title.trim().slice(0, 80) || "Note",
      text: body.trim().slice(0, 4000),
      tags: [NOTE_TAG, "note"],
      source: "user",
      confidence: 1,
      pinned: false,
    });
  }

  findNotes(query: string) {
    return memory.retrieve(query, 8).filter((hit) => hit.item.tags.includes(NOTE_TAG));
  }

  listNotes() {
    return memory
      .getSnapshot()
      .items.filter((item) => item.tags.includes(NOTE_TAG) && item.tier !== "archived");
  }

  addSocialDraft(body: string) {
    return memory.remember({
      tier: "semantic",
      title: `Draft post: ${body.trim().slice(0, 40)}`,
      text: body.trim().slice(0, 4000),
      tags: [SOCIAL_DRAFT_TAG, "draft"],
      source: "user",
      confidence: 1,
      pinned: false,
    });
  }

  listSocialDrafts() {
    return memory
      .getSnapshot()
      .items.filter((item) => item.tags.includes(SOCIAL_DRAFT_TAG) && item.tier !== "archived");
  }

  /** Real activity only — empty windows stay empty. */
  summarise(range: "day" | "week", now = Date.now()): string {
    const since = now - (range === "day" ? 24 : 24 * 7) * 3600_000;
    const label = range === "day" ? "the last day" : "the last week";
    const lines: string[] = [];

    const mine = this.getSnapshot().tasks.filter(
      (task) => task.createdAt >= since || (task.doneAt ?? 0) >= since,
    );
    const opened = mine.filter((task) => task.createdAt >= since);
    const closed = mine.filter((task) => task.done && (task.doneAt ?? 0) >= since);
    const dueSoon = this.list().filter(
      (task) => task.dueAt && task.dueAt > now && task.dueAt <= now + 48 * 3600_000,
    );

    if (opened.length) lines.push(`${opened.length} task(s) you asked me to track.`);
    if (closed.length)
      lines.push(`${closed.length} marked done: ${closed.map((t) => t.title).join("; ")}.`);
    if (dueSoon.length) lines.push(`Coming up: ${dueSoon.map((t) => t.title).join("; ")}.`);

    const notes = this.listNotes().filter((item) => item.updatedAt >= since);
    if (notes.length) lines.push(`${notes.length} note(s) filed in memory.`);

    try {
      const runs = ledger.list().filter((task) => task.startedAt >= since);
      const done = runs.filter((task) => task.status === "done");
      const failed = runs.filter((task) => task.status === "failed");
      if (done.length) lines.push(`${done.length} FRIDAY run(s) finished.`);
      if (failed.length)
        lines.push(`${failed.length} run(s) failed: ${failed.map((t) => t.title).join("; ")}.`);
    } catch {
      /* ledger not hydrated */
    }

    if (!lines.length) {
      return `I have no recorded activity of yours or mine for ${label} — I will not invent a briefing.`;
    }
    return [`What actually happened in ${label}:`, ...lines.map((line) => `• ${line}`)].join("\n");
  }
}

export const personalDesk = new PersonalDesk();

/** One line of the owner as a task: "todo renew the licence tomorrow 5 pm", "kal 5 baje bill bharna yaad dilana". */
export function parseTaskTitle(text: string): { title: string; dueAt: number | null } {
  const read = readTaskLine(text, Date.now());
  return { title: read.title || text.trim().slice(0, 200), dueAt: read.dueAt };
}
