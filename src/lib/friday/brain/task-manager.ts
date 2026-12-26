/**
 * FRIDAY · the owner's to-do list in chat and voice, beside the task-planner toolkit
 *
 * Carries out what task-commands.ts read, on the one list the Tasks page shows (personal-desk.ts). It is his own order on
 * his own list, so it is done at once, as a tick on the page is, and "undo" takes it back.
 */
import { personalDesk, type DeskTask } from "../personal-desk";
import { dueFromText } from "../speech-parse";
import { dayKey, dayStart, isForToday, isOverdue } from "../task-counts";
import { readTaskLine, repeatWords } from "../task-words";
import { TASKS_ADDRESS } from "../tasks-sections";
import { whenOf } from "../workflow-agenda";
import type { SectionOptions, SectionResult } from "./section-managers";
import { parseTaskCommand, type TaskCommand } from "./task-commands";

const say = (
  kind: SectionResult["kind"],
  text: string,
  more: Partial<SectionResult> & { section?: "today" | "todo" } = {},
): SectionResult => {
  const { section = "todo", ...rest } = more;
  return {
    handled: true,
    about: "task",
    kind,
    ok: true,
    text,
    links: [{ label: "Open Tasks", route: TASKS_ADDRESS.route({ section }) }],
    ...rest,
  };
};
const UNDO = [{ label: "Undo", prompt: "undo" }];
/** The to-do the last answer was about: what "it" means in the next line. */
let spokenOf = "";
const many = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
const openTasks = () => personalDesk.list();
/** So the next line can say "usko kal kar do" or "dusra wala". */
const namedTasks = (tasks: readonly DeskTask[]) =>
  tasks.map((task) => ({ one: "task", name: task.title, say: task.title }));
/** What was put on the list just now is what "that reminder" means. */
const JUST_ADDED_MS = 10 * 60_000;

function remove(title: string, now: number): SectionResult {
  const open = openTasks();
  const [last, before] = [...open].sort((a, b) => b.createdAt - a.createdAt);
  const task = title
    ? open.find((row) => row.title === title)
    : (open.find((row) => row.id === spokenOf) ??
      (last && now - last.createdAt < JUST_ADDED_MS && last.createdAt !== before?.createdAt
        ? last
        : undefined));
  if (!task)
    return say(
      "remove",
      open.length
        ? `Which one? Open are: ${open
            .slice(0, 8)
            .map((row) => row.title)
            .join(", ")}.`
        : "Your list is empty, so there is nothing to take off.",
      { ok: false, named: namedTasks(open.slice(0, 8)) },
    );
  const kept = { ...task };
  personalDesk.remove(task.id);
  spokenOf = "";
  return say("remove", `Taken off your list: ${lineOf(kept, now)}.`, {
    chips: UNDO,
    undo: backTo([kept], `${kept.title} is back on your list.`),
  });
}

/** "Exam 15 january ko hai, ek din pehle yaad dilana". */
function early(text: string, days: number, now: number): SectionResult | null {
  const { title, dueAt } = readTaskLine(text, now);
  if (!title || dueAt === null) return null;
  const at = new Date(dueAt);
  at.setDate(at.getDate() - days);
  if (at.getTime() <= now) return null;
  const made = personalDesk.add(title, at.getTime(), {
    note: `On ${new Date(dueAt).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`,
  });
  spokenOf = made.id;
  return say(
    "create",
    `I will remind you ${days === 1 ? "one day" : `${days} days`} before: ${lineOf(made, now)}.`,
    {
      named: namedTasks([made]),
      chips: UNDO,
      undo: backTo([], `Taken off your list again: ${made.title}.`, [made.id]),
    },
  );
}

const lineOf = (task: DeskTask, now: number) =>
  `${task.title}${task.dueAt ? ` (${isOverdue(task, now) ? `was due ${dayOf(task.dueAt, now)}` : whenOf(task.dueAt, now)})` : ""}`;
/** A moment that has passed: the clock alone only says enough for today. */
const dayOf = (at: number, now: number) =>
  at >= dayStart(now)
    ? whenOf(at, now)
    : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** Puts the tasks back as they stood. */
const backTo =
  (before: readonly DeskTask[], text: string, added: readonly string[] = []) =>
  async () => {
    for (const id of added) personalDesk.remove(id);
    personalDesk.put(before);
    return { ok: true, text };
  };

function add(command: Extract<TaskCommand, { kind: "add" }>, now: number): SectionResult {
  const made = command.items.flatMap((item) => {
    const { title, dueAt, ...extra } = readTaskLine(
      command.when ? `${item} ${command.when}` : item,
      now,
    );
    return title
      ? [
          personalDesk.add(title, dueAt, {
            ...extra,
            ...(command.list && !extra.list ? { list: command.list } : {}),
          }),
        ]
      : [];
  });
  spokenOf = made.at(-1)?.id ?? "";
  if (!made.length) return say("create", "What should I put on your list?", { ok: false });
  const named = namedTasks(made);
  const list = command.list ? ` to the list ${command.list}` : "";
  return say(
    "create",
    made.length === 1
      ? `On your list${command.list ? ` ${command.list}` : ""}: ${lineOf(made[0]!, now)}${made[0]!.repeat ? `, ${repeatWords(made[0]!.repeat)}` : ""}${made[0]!.priority === "high" ? ", high priority" : ""}.`
      : `Added ${made.length} to-dos${list}:\n${made.map((task) => `• ${lineOf(task, now)}`).join("\n")}`,
    {
      named,
      spoken: `Added ${made.length === 1 ? made[0]!.title : many(made.length, "to-do")}.`,
      chips: UNDO,
      undo: backTo(
        [],
        `Taken off your list again: ${made.map((task) => task.title).join(", ")}.`,
        made.map((task) => task.id),
      ),
    },
  );
}

/** The order in which today's work is best taken up, and why the first one stands first. */
export function inTurn(tasks: readonly DeskTask[], now: number): DeskTask[] {
  const rank = { high: 0, normal: 1, low: 2 } as const;
  const group = (task: DeskTask) => (isOverdue(task, now) ? 0 : isForToday(task, now) ? 1 : 2);
  return tasks
    .filter((task) => !task.done && !task.waitingOn)
    .sort(
      (a, b) =>
        group(a) - group(b) ||
        rank[a.priority] - rank[b.priority] ||
        (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
        a.createdAt - b.createdAt,
    );
}
const reasonOf = (task: DeskTask, now: number) =>
  [
    isOverdue(task, now)
      ? "it is overdue"
      : isForToday(task, now)
        ? "it is for today"
        : task.dueAt
          ? "it is due next"
          : "",
    task.priority === "high" ? "it has high priority" : "",
  ]
    .filter(Boolean)
    .join(" and ") || "nothing on your list has a time";

function first(now: number): SectionResult {
  const turn = inTurn(openTasks(), now);
  if (!turn.length)
    return say(
      "list",
      "Your to-do list is empty, so nothing comes first. Tell me what to put on it.",
      {
        section: "today",
      },
    );
  const [top, ...rest] = turn;
  spokenOf = top!.id;
  return say(
    "list",
    `First: ${lineOf(top!, now)}, because ${reasonOf(top!, now)}.${
      rest.length
        ? `\nThen: ${rest
            .slice(0, 3)
            .map((task) => lineOf(task, now))
            .join("; ")}.`
        : ""
    }`,
    {
      section: "today",
      spoken: `Start with ${top!.title}, because ${reasonOf(top!, now)}.`,
      chips: [{ label: "Plan my day", prompt: "plan my day" }],
    },
  );
}

function left(range: "today" | "all", now: number): SectionResult {
  const open = openTasks();
  const rows = inTurn(range === "today" ? open.filter((task) => isForToday(task, now)) : open, now);
  const waiting = open.filter((task) => task.waitingOn).length;
  if (!rows.length)
    return say(
      "list",
      range === "today"
        ? `Nothing is left for today.${open.length ? ` ${many(open.length, "other to-do")} ${open.length === 1 ? "is" : "are"} open.` : ""}`
        : "Nothing is left on your list.",
      { section: "today" },
    );
  return say(
    "list",
    `${rows.length} left${range === "today" ? " for today" : ""}:\n${rows
      .slice(0, 10)
      .map((task) => `• ${lineOf(task, now)}`)
      .join(
        "\n",
      )}${rows.length > 10 ? `\nand ${rows.length - 10} more` : ""}${waiting ? `\n${many(waiting, "more")} ${waiting === 1 ? "waits" : "wait"} for somebody else.` : ""}`,
    {
      section: "today",
      spoken: `${rows.length} left${range === "today" ? " for today" : ""}. First ${rows[0]!.title}.`,
    },
  );
}

/** The open ones a question picks, or the sentence that there are none. */
function picked(rows: readonly DeskTask[], head: string, none: string, now: number): SectionResult {
  return say(
    "list",
    rows.length
      ? `${many(rows.length, "to-do")} ${head}:\n${rows
          .slice(0, 12)
          .map(
            (task) =>
              `• ${lineOf(task, now)}${task.waitingOn ? `, waits for ${task.waitingOn}` : ""}`,
          )
          .join("\n")}`
      : none,
    {
      spoken: rows.length
        ? `${many(rows.length, "to-do")} ${head}: ${rows
            .slice(0, 4)
            .map((task) => task.title)
            .join(", ")}.`
        : none,
    },
  );
}

function clearDone(): SectionResult {
  const gone = personalDesk.list({ includeDone: true }).filter((task) => task.done);
  if (!gone.length) {
    const open = openTasks().length;
    return say(
      "edit",
      `No finished task is on your list.${open ? ` ${many(open, "open to-do")} ${open === 1 ? "stays" : "stay"}.` : ""}`,
    );
  }
  personalDesk.clearDone();
  return say("edit", `Deleted ${many(gone.length, "finished task")}.`, {
    chips: UNDO,
    undo: backTo(gone, `${many(gone.length, "finished task")} back on the list.`),
  });
}

function listOf(name: string, now: number): SectionResult {
  const rows = inTurn(
    openTasks().filter((task) => task.list === name),
    now,
  );
  return say(
    "list",
    rows.length
      ? `${name}, ${many(rows.length, "to-do")} open:\n${rows.map((task) => `• ${lineOf(task, now)}`).join("\n")}`
      : `Nothing is open on the list ${name}.`,
    { spoken: `${name}: ${rows.map((task) => task.title).join(", ") || "nothing open"}.` },
  );
}

function dayOfList(day: "tomorrow" | "week", now: number): SectionResult {
  const week = day === "week";
  const words = week ? "this week" : "tomorrow";
  const from = dayStart(now, week ? 0 : 1);
  // To the end of Sunday.
  const to = dayStart(now, week ? 7 - ((new Date(now).getDay() + 6) % 7) : 2);
  const rows = openTasks()
    .filter(
      (task) =>
        (task.dueAt !== null && task.dueAt < to && (week || task.dueAt >= from)) ||
        (task.day !== null && task.day >= dayKey(from) && task.day < dayKey(to)),
    )
    .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity));
  return say(
    "list",
    rows.length
      ? `${many(rows.length, "to-do")} for ${words}:\n${rows.map((task) => `• ${lineOf(task, now)}`).join("\n")}`
      : `Nothing is on your list for ${words}.`,
    {
      spoken: rows.length
        ? `For ${words}: ${rows.map((task) => task.title).join(", ")}.`
        : `Nothing for ${words}.`,
    },
  );
}

/** A day said for a task that has a time keeps that time. Null when the words name no moment. */
function momentOf(words: string, old: number | null, now: number): number | null {
  const before = old === null ? null : new Date(old);
  // "20 minute kar do" is twenty minutes from now.
  if (/^\d+\s*(?:min(?:ute)?s?|ghant[ae]|hours?|मिनट|घंटे|घंटा)$/iu.test(words.trim()))
    return dueFromText(
      `in ${words
        .trim()
        .replace(/ghant[ae]|घंटे|घंटा/iu, "hours")
        .replace(/मिनट/u, "minutes")}`,
      now,
    );
  const at = dueFromText(words, now, { defaultHour: before ? before.getHours() : 9 });
  if (at === null || !before || /\d{1,2}\s*(?::\d{2}|am|pm|baje|बजे)/iu.test(words)) return at;
  const day = new Date(at);
  day.setHours(before.getHours(), before.getMinutes(), 0, 0);
  return day.getTime();
}

function moveAll(to: string, now: number): SectionResult | null {
  if (dueFromText(to, now) === null) return null;
  const open = openTasks();
  const pressing = open.filter((task) => isForToday(task, now) || isOverdue(task, now));
  const before = (pressing.length ? pressing : open).map((task) => ({ ...task }));
  if (!before.length) return say("edit", "Your list is empty, so nothing was moved.");
  for (const task of before)
    personalDesk.edit(task.id, { dueAt: momentOf(to, task.dueAt, now), day: null });
  const moved = openTasks().filter((task) => before.some((one) => one.id === task.id));
  return say(
    "edit",
    `Moved ${many(moved.length, "to-do")}${pressing.length ? " of today and earlier" : ""}:\n${moved.map((task) => `• ${lineOf(task, now)}`).join("\n")}`,
    {
      spoken: `Moved ${many(moved.length, "to-do")}.`,
      chips: UNDO,
      undo: backTo(before, "They are back at their old times."),
    },
  );
}

function finished(range: "today" | "yesterday" | "week", now: number): SectionResult {
  const weekday = (new Date(now).getDay() + 6) % 7;
  const from = dayStart(now, range === "today" ? 0 : range === "yesterday" ? -1 : -weekday);
  const to = range === "yesterday" ? dayStart(now) : Infinity;
  const rows = personalDesk
    .list({ includeDone: true })
    .filter((task) => task.done && (task.doneAt ?? 0) >= from && (task.doneAt ?? 0) < to);
  const words = { today: "today", yesterday: "yesterday", week: "this week" }[range];
  return say(
    "list",
    rows.length
      ? `You finished ${many(rows.length, "task")} ${words}: ${rows
          .slice(0, 12)
          .map((task) => task.title)
          .join(", ")}${rows.length > 12 ? ` and ${rows.length - 12} more` : ""}.`
      : `You finished no task ${words}. ${many(openTasks().length, "to-do")} open.`,
    { spoken: `You finished ${rows.length ? many(rows.length, "task") : "no task"} ${words}.` },
  );
}

function change(
  command: Extract<TaskCommand, { kind: "done" | "move" | "wait" | "to-list" | "note" }>,
  now: number,
): SectionResult | null {
  const task = openTasks().find((row) =>
    command.title ? row.title === command.title : row.id === spokenOf,
  );
  if (!task)
    return command.title
      ? null
      : say("edit", "Which one? Say its name, like “mark buy paint done”.", { ok: false });
  spokenOf = task.id;
  const result = changeOne(task, command, now);
  return result && { ...result, named: namedTasks([task]) };
}
function changeOne(
  task: DeskTask,
  command: Extract<TaskCommand, { kind: "done" | "move" | "wait" | "to-list" | "note" }>,
  now: number,
): SectionResult | null {
  const before = { ...task };
  if (command.kind === "done") {
    const done = personalDesk.settle(task.id, true, now);
    const next = done?.nextId ? openTasks().find((row) => row.id === done.nextId) : undefined;
    return say(
      "edit",
      `Done: ${task.title}.${next?.dueAt ? ` It comes back ${whenOf(next.dueAt, now)}.` : ""}`,
      {
        chips: UNDO,
        undo: backTo([before], `${task.title} is open again.`, next ? [next.id] : []),
      },
    );
  }
  if (command.kind === "to-list") {
    personalDesk.edit(task.id, { list: command.list });
    return say("edit", `${task.title} is on the list ${command.list} now.`, {
      chips: UNDO,
      undo: backTo([before], `${task.title} is back${before.list ? ` on ${before.list}` : ""}.`),
    });
  }
  if (command.kind === "note") {
    personalDesk.edit(task.id, {
      note: [task.note, command.text].filter(Boolean).join("\n"),
    });
    return say("edit", `Noted on ${task.title}: ${command.text}`, {
      chips: UNDO,
      undo: backTo([before], "The note is gone again."),
    });
  }
  if (command.kind === "wait") {
    personalDesk.edit(task.id, { waitingOn: command.who });
    return say("edit", `${task.title} waits for ${command.who} now.`, {
      chips: UNDO,
      undo: backTo([before], `${task.title} is yours again.`),
    });
  }
  const at = momentOf(command.to, task.dueAt, now);
  if (at === null) return null;
  if (at <= now)
    return say("edit", `That time has already passed, so ${task.title} stays where it was.`, {
      ok: false,
    });
  personalDesk.edit(task.id, { dueAt: at });
  return say("edit", `${task.title} is due ${whenOf(at, now)} now.`, {
    chips: UNDO,
    undo: backTo([before], `${task.title} is back at its old time.`),
  });
}

/** What was offered as a to-do; the next line answers. */
let offered = "";
/** Every reminder is to go, once he says yes. */
let clearing = false;

function removeReminders(): SectionResult {
  const rows = openTasks().filter((task) => task.dueAt !== null);
  const kept = rows.map((task) => ({ ...task }));
  for (const task of rows) personalDesk.remove(task.id);
  return say("remove", `Taken off your list: ${kept.map((task) => task.title).join(", ")}.`, {
    chips: UNDO,
    undo: backTo(kept, `${many(kept.length, "reminder")} back on your list.`),
  });
}
const YES =
  /^\s*(?:yes|yeah|yep|ok(?:ay)?|sure|do it|go ahead|please do|haa?n|ha|ji|kar do|daal do|theek hai|हाँ|हां|जी|कर दो|डाल दो|ठीक है)[\s.!।]*$/iu;

export const taskManager = {
  async answer(line: string): Promise<SectionResult | null> {
    const text = offered;
    offered = "";
    const all = clearing;
    clearing = false;
    if (all && YES.test(line)) return removeReminders();
    if (!text || !YES.test(line)) return null;
    return add({ kind: "add", items: [text], list: "", when: "" }, Date.now());
  },
  async manage(line: string, _options: SectionOptions): Promise<SectionResult | null> {
    const now = Date.now();
    // One set by a toolkit a moment ago is on this list too.
    if (/remind|alarm|रिमाइंडर|अलार्म/iu.test(line))
      await personalDesk.importToolReminders().catch(() => 0);
    const command = parseTaskCommand(
      line,
      openTasks().map((task) => task.title),
      [
        ...new Set(
          openTasks()
            .map((task) => task.list)
            .filter(Boolean),
        ),
      ],
    );
    if (!command) return null;
    switch (command.kind) {
      case "add":
        return add(command, now);
      case "remove-reminders": {
        const rows = openTasks().filter((task) => task.dueAt !== null);
        if (!rows.length) return say("remove", "No reminder is set.");
        clearing = true;
        return say(
          "remove",
          `Take ${rows.length === 1 ? "this reminder" : `all ${rows.length} reminders`} off your list: ${rows.map((task) => task.title).join(", ")}?`,
          {
            asks: true,
            chips: [
              { label: "Yes, take them off", prompt: "yes" },
              { label: "No", prompt: "no" },
            ],
          },
        );
      }
      case "remove":
        return remove(command.title, now);
      case "before":
        return early(command.text, command.days, now);
      case "first":
        return first(now);
      case "waiting":
        return picked(
          openTasks().filter((task) => task.waitingOn),
          "waiting for somebody else",
          "None of your to-dos waits for somebody else.",
          now,
        );
      case "overdue":
        return picked(
          inTurn(openTasks(), now).filter((task) => isOverdue(task, now)),
          "overdue",
          "Nothing is overdue.",
          now,
        );
      case "clear-done":
        return clearDone();
      case "priority":
        return picked(
          inTurn(openTasks(), now).filter((task) => task.priority === command.level),
          `with ${command.level} priority`,
          `No open to-do has ${command.level} priority.`,
          now,
        );
      case "remind":
        return add({ kind: "add", items: [command.text], list: "", when: "" }, now);
      case "offer":
        // Told with a day that has gone by, it is talk about the past.
        if (command.told && (readTaskLine(command.text, now).dueAt ?? 0) <= now) return null;
        offered = command.text;
        return say(
          "create",
          command.told
            ? `Shall I put this on your list and remind you: ${readTaskLine(command.text, now).title}, ${whenOf(readTaskLine(command.text, now).dueAt ?? now, now)}?`
            : `That is yours to do: I cannot do it from this PC. Shall I put “${command.text}” on your to-do list?`,
          {
            ok: true,
            asks: true,
            chips: [
              { label: "Put it on my list", prompt: "yes" },
              { label: "No", prompt: "no" },
            ],
          },
        );
      case "list":
        return listOf(command.list, now);
      case "day":
        return dayOfList(command.day, now);
      case "move-all":
        return moveAll(command.to, now);
      case "left":
        return left(command.range, now);
      case "finished":
        return finished(command.range, now);
      default:
        return change(command, now);
    }
  },
};
