// FRIDAY · tools/productivity/task-planner · lib/task-planner
//
// The actions of Tasks & Day Planner. The one store is the desk FRIDAY already has (`deps.tasks`, the To-do panel's own
// rows, reminders included), so an item is never kept twice. Planning and reviewing are arithmetic over those rows;
// only break_down asks a model, and it saves nothing.
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");
const { pickOne } = require("../../snippets/lib/local-store.cjs");
const { clock, label, dayLabel, dayStart, dueOf, withoutWhen, hintsOf } = require("./when.cjs");
const { planDay } = require("./plan.cjs");
const { toIcs } = require("./ics.cjs");
const { askRows } = require("./model-rows.cjs");
const READY_LISTS = require("./ready-lists.json");

const NO_DESK = {
  ok: false,
  error: "The to-do list is reached through the FRIDAY desktop app, and it is not ready here.",
};
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

function create(deps = {}) {
  const now = deps.now || (() => Date.now());
  const desk = deps.tasks;
  const net = () => createNet({ ...deps, toolkit: "task-planner" });

  const shape = (task) => ({
    ...task,
    due: task.dueAt == null ? null : label(task.dueAt),
    overdue: !task.done && task.dueAt != null && task.dueAt < now(),
  });
  const line = (task) =>
    `${task.done ? "[x]" : "[ ]"} ${task.title}` +
    `${task.dueAt == null ? "" : ` (${!task.done && task.dueAt < now() ? "overdue since" : "due"} ${label(task.dueAt)})`}` +
    `${task.priority === "high" ? " [high]" : ""}${task.list ? ` #${task.list}` : ""}` +
    `${task.project ? ` +${task.project}` : ""}${task.waitingOn ? `, waiting for ${task.waitingOn}` : ""}` +
    `${task.repeats && !task.done ? `, ${task.repeats}` : ""}` +
    `${task.steps?.length ? `, ${task.steps.filter((s) => s.done).length} of ${task.steps.length} steps` : ""}`;

  const all = async () => {
    const got = await desk.list({ includeDone: true, limit: 2000 });
    return got && got.ok
      ? got
      : fail(String((got && got.error) || "The to-do list did not answer."));
  };
  /** One task by id or words: among the open (or finished) ones first, then all. */
  async function one(wanted, prefer) {
    const got = await all();
    if (!got.ok) return { answer: got };
    const naming = { name: (t) => t.title, what: "task" };
    const first = got.tasks.filter((t) => (prefer === "done" ? t.done : !t.done));
    const hit = pickOne(first, wanted, naming);
    return hit.row || hit.answer.needsChoice ? hit : pickOne(got.tasks, wanted, naming);
  }

  async function listTasks(input) {
    const got = await all();
    if (!got.ok) return got;
    const filter = String(input.filter || "open");
    const today = dayStart(now());
    const tomorrow = dayStart(now(), 1);
    const passes = {
      open: (t) => !t.done,
      // "Today" is what today still asks for, so what is already late belongs to it.
      today: (t) => !t.done && t.dueAt != null && t.dueAt < tomorrow,
      overdue: (t) => !t.done && t.dueAt != null && t.dueAt < now(),
      week: (t) => !t.done && t.dueAt != null && t.dueAt < dayStart(now(), 7),
      waiting: (t) => !t.done && Boolean(t.waitingOn),
      undated: (t) => !t.done && t.dueAt == null,
      done: (t) => t.done,
      all: () => true,
    }[filter];
    if (!passes) return fail(`“${filter}” is not a filter.`);
    const words = String(input.text || "")
      .trim()
      .toLowerCase();
    const list = String(input.list || "")
      .replace(/^#/, "")
      .trim()
      .toLowerCase();
    const project = String(input.project || "")
      .replace(/^\+/, "")
      .trim()
      .toLowerCase();
    let rows = got.tasks.filter(
      (t) =>
        passes(t) &&
        (!words ||
          `${t.title} ${t.note || ""} ${t.waitingOn || ""}`.toLowerCase().includes(words)) &&
        (!project || String(t.project || "").toLowerCase() === project) &&
        (!list || String(t.list || "").toLowerCase() === list) &&
        (!input.priority || (t.priority || "normal") === input.priority),
    );
    if (filter === "done") rows = rows.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 50));
    const count = rows.length;
    const shown = rows.slice(0, limit);
    const names = {
      open: "open",
      today: "for today",
      overdue: "overdue",
      week: "due within a week",
      waiting: "waiting for somebody",
      undated: "without a date",
      done: "finished",
      all: "in all",
    };
    return {
      ok: true,
      filter,
      count,
      tasks: shown.map(shape),
      lists: got.lists || [],
      projects: got.projects || [],
      dueToday: got.tasks.filter((t) => !t.done && t.dueAt >= today && t.dueAt < tomorrow).length,
      overdue: got.tasks.filter((t) => !t.done && t.dueAt != null && t.dueAt < now()).length,
      answer: count
        ? [
            `${count} task${count === 1 ? "" : "s"} ${names[filter]}${count > limit ? `, the first ${limit}` : ""}:`,
            ...shown.map(line),
          ].join("\n")
        : words || list || project || input.priority
          ? "No task matches that."
          : filter === "open" || filter === "all"
            ? "The to-do list is empty."
            : `No task ${names[filter]}.`,
    };
  }

  async function addTask(input) {
    const said = String(input.text || "").trim();
    if (!said) return fail("Say what the task is.");
    const hints = hintsOf(said);
    // An explicit time wins; otherwise the sentence is read for one.
    const due = dueOf(input.dueAt || hints.text, now(), { required: Boolean(input.dueAt) });
    if (due.error) return fail(due.error, { needsTime: true });
    // The words of the time leave the title only when they said this time ("due today" can be a name too).
    const spoken = input.dueAt ? dueOf(hints.text, now()).at : due.at;
    const title = due.at != null && spoken === due.at ? withoutWhen(hints.text, now()) : hints.text;
    if (!title) return fail("Say what the task is.");
    const fields = {
      dueAt: due.at,
      priority: input.priority || hints.priority || "normal",
      list: String(input.list || hints.list || "")
        .replace(/^#/, "")
        .trim(),
      estimateMin: input.estimateMin || hints.estimateMin || null,
      note: String(input.note || "").trim(),
      project: String(input.project || hints.project || "")
        .replace(/^\+/, "")
        .trim(),
      waitingOn: String(input.waitingOn || hints.waitingOn || "").trim(),
      // The desk reads the words of a repeat itself, by the one rule of the to-do list.
      ...(input.repeat || due.repeat
        ? { repeat: String(input.repeat || input.dueAt || hints.text).slice(0, 120) }
        : {}),
    };
    const steps = (Array.isArray(input.steps) ? input.steps : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .slice(0, 20);
    if (input.probe) return { ok: true, probe: true, would: "add_task", title, ...fields, steps };
    // Steps of a goal become one task each, in a list named after the goal.
    const rows = steps.length
      ? steps.map((step) => ({ ...fields, title: step, list: fields.list || title.slice(0, 40) }))
      : [{ ...fields, title }];
    const added = [];
    for (const row of rows) {
      const got = await desk.add(row);
      if (!got || !got.ok)
        return fail(String((got && got.error) || "The task was not saved."), {
          ...(added.length
            ? { added: added.map(shape), note: `${added.length} of ${rows.length} were added.` }
            : {}),
        });
      added.push(got.task);
    }
    return {
      ok: true,
      task: shape(added[0]),
      ...(added.length > 1 ? { tasks: added.map(shape) } : {}),
      answer:
        added.length > 1
          ? `Added ${added.length} tasks to the list “${added[0].list}”.`
          : `Added: ${line(added[0]).slice(4)}.`,
    };
  }

  const change = (verb, prefer, op, said) => async (input) => {
    const hit = await one(input.task, prefer);
    if (hit.answer) return hit.answer;
    if (input.probe) return { ok: true, probe: true, would: verb, task: shape(hit.row) };
    const got = await desk[op](hit.row.id);
    if (!got || !got.ok) return fail(String((got && got.error) || "The task was not changed."));
    return {
      ok: true,
      task: shape(got.task),
      changed: got.changed !== false,
      answer: said(got.task, got.changed !== false),
    };
  };

  async function edit(input) {
    const hit = await one(input.task, "open");
    if (hit.answer) return hit.answer;
    const patch = {};
    if (input.title != null && String(input.title).trim()) patch.title = String(input.title).trim();
    if (input.dueAt) {
      const due = dueOf(input.dueAt, now(), { required: true });
      if (due.error) return fail(due.error, { needsTime: true });
      patch.dueAt = due.at;
    } else if (input.noDue) patch.dueAt = null;
    if (input.priority) patch.priority = input.priority;
    if (input.list != null) patch.list = String(input.list).replace(/^#/, "").trim();
    if (input.estimateMin) patch.estimateMin = input.estimateMin;
    if (input.note != null) patch.note = String(input.note).trim();
    if (input.project != null) patch.project = String(input.project).replace(/^\+/, "").trim();
    if (input.waitingOn != null) patch.waitingOn = String(input.waitingOn).trim();
    if (input.noRepeat) patch.repeat = null;
    else if (input.repeat) patch.repeat = String(input.repeat).slice(0, 120);
    if (!Object.keys(patch).length)
      return fail(
        "Say what to change: the title, due time, repeat, priority, list, project, length, note or who it waits for.",
      );
    if (input.probe) return { ok: true, probe: true, would: "edit", task: shape(hit.row), patch };
    const got = await desk.edit(hit.row.id, patch);
    if (!got || !got.ok) return fail(String((got && got.error) || "The task was not changed."));
    return {
      ok: true,
      task: shape(got.task),
      before: got.before ? shape(got.before) : shape(hit.row),
      answer: `Changed: ${line(got.task).slice(4)}.`,
    };
  }

  /** Moves one task, or everything overdue, to another time. */
  async function postpone(input) {
    const due = dueOf(input.to || "tomorrow", now(), { required: true });
    if (due.error) return fail(due.error, { needsTime: true });
    let rows;
    if (input.overdue || !String(input.task || "").trim()) {
      const got = await all();
      if (!got.ok) return got;
      if (!input.overdue) return fail("Say which task, or that you mean everything overdue.");
      rows = got.tasks.filter((t) => !t.done && t.dueAt != null && t.dueAt < now());
      if (!rows.length) return { ok: true, moved: [], answer: "Nothing is overdue." };
    } else {
      const hit = await one(input.task, "open");
      if (hit.answer) return hit.answer;
      rows = [hit.row];
    }
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: "postpone",
        tasks: rows.map(shape),
        to: label(due.at),
      };
    const moved = [];
    for (const row of rows) {
      const got = await desk.edit(row.id, { dueAt: due.at });
      if (!got || !got.ok)
        return fail(String((got && got.error) || "The task was not moved."), {
          moved: moved.map(shape),
        });
      moved.push(got.task);
    }
    return {
      ok: true,
      moved: moved.map(shape),
      answer:
        moved.length === 1
          ? `Moved: ${line(moved[0]).slice(4)}.`
          : `Moved ${moved.length} tasks to ${label(due.at)}.`,
    };
  }

  /** Ticks, unticks or adds one step inside a task. */
  async function step(input) {
    const title = String(input.step || "").trim();
    if (!title) return fail("Say which step.");
    const hit = await one(input.task, "open");
    if (hit.answer) return hit.answer;
    if (input.probe) return { ok: true, probe: true, would: "step", task: shape(hit.row), title };
    const got = await desk.step(hit.row.id, {
      title,
      done: input.done !== false,
      add: input.add === true,
    });
    if (!got || !got.ok) return fail(String((got && got.error) || "The step was not changed."));
    const rows = got.task.steps;
    return {
      ok: true,
      task: shape(got.task),
      answer: [
        `${got.task.title}: ${rows.filter((s) => s.done).length} of ${rows.length} steps done.`,
        ...rows.map((s) => `${s.done ? "[x]" : "[ ]"} ${s.title}`),
      ].join("\n"),
    };
  }

  const listed = (entry) => ({
    id: entry.id,
    name: entry.name,
    about: entry.about,
    list: entry.list,
    tasks: entry.items.map((item) => item.title),
  });

  async function readyLists() {
    return {
      ok: true,
      lists: READY_LISTS.map(listed),
      answer: [
        `${READY_LISTS.length} ready lists:`,
        ...READY_LISTS.map((l) => `- ${l.name} (${l.items.length})`),
        "Say “use the tender checklist” to put one on your list.",
      ].join("\n"),
    };
  }

  /** Puts the tasks of a ready list on the to-do list; what stands there already under the same name is left alone. */
  async function startList(input) {
    const wanted = String(input.name || "")
      .trim()
      .toLowerCase();
    if (!wanted) return fail("Say which ready list.");
    const hits = READY_LISTS.filter((l) => l.id === wanted || l.name.toLowerCase() === wanted);
    const near = hits.length
      ? hits
      : READY_LISTS.filter(
          (l) =>
            l.name.toLowerCase().includes(wanted) ||
            l.also.some((word) => wanted.includes(word) || word.includes(wanted)),
        );
    if (near.length !== 1)
      return near.length
        ? {
            ok: false,
            needsChoice: true,
            choices: near.map((l) => ({ id: l.id, name: l.name })),
            error: `Which one: ${near.map((l) => l.name).join(", ")}?`,
          }
        : fail(`There is no ready list like “${input.name}”. Ask for the ready lists.`);
    const [entry] = near;
    const got = await all();
    if (!got.ok) return got;
    const have = new Set(
      got.tasks.filter((t) => !t.done && t.list === entry.list).map((t) => t.title),
    );
    const items = entry.items.filter((item) => !have.has(item.title));
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: "start_list",
        list: listed(entry),
        adds: items.length,
      };
    if (!items.length)
      return {
        ok: true,
        added: 0,
        answer: `Everything of “${entry.name}” is on your list already.`,
      };
    const added = [];
    for (const item of [...items].reverse()) {
      const due = item.when ? dueOf(item.when, now()) : { at: null };
      const put = await desk.add({
        title: item.title,
        list: entry.list,
        dueAt: due.at ?? null,
        ...(due.repeat ? { repeat: item.when } : {}),
        priority: item.priority || "normal",
        estimateMin: item.estimateMin || null,
        steps: item.steps || [],
      });
      if (!put || !put.ok)
        return fail(String((put && put.error) || "The list was not added."), {
          added: added.length,
        });
      added.unshift(put.task);
    }
    return {
      ok: true,
      added: added.length,
      tasks: added.map(shape),
      answer: [
        `Added ${added.length} task${added.length === 1 ? "" : "s"} of “${entry.name}”:`,
        ...added.map(line),
        entry.about,
      ].join("\n"),
    };
  }

  /** A clock time on the planned day, from "09:30", or a full local time. */
  function momentOn(dayFrom, value) {
    const text = String(value || "").trim();
    const hm = /^(\d{1,2}):(\d{2})$/.exec(text);
    if (hm) {
      if (Number(hm[1]) > 24 || Number(hm[2]) > 59) return null;
      const d = new Date(dayFrom);
      return new Date(
        d.getFullYear(),
        d.getMonth(),
        d.getDate(),
        Number(hm[1]),
        Number(hm[2]),
      ).getTime();
    }
    const at = /^\d{4}-\d{2}-\d{2}T/.test(text) ? Date.parse(text) : NaN;
    return Number.isNaN(at) ? null : at;
  }

  async function planTheDay(input) {
    const got = await all();
    if (!got.ok) return got;
    let dayFrom = dayStart(now());
    if (input.date) {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(input.date).trim());
      const day = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
      if (!day || day.getMonth() !== Number(m[2]) - 1)
        return fail("Give the day as YYYY-MM-DD, for example 2027-01-05.");
      dayFrom = day.getTime();
      if (dayFrom < dayStart(now()))
        return fail("That day has passed, so there is nothing to plan.");
    }
    const start = momentOn(dayFrom, input.workStart || "09:00");
    const end = momentOn(dayFrom, input.workEnd || "18:00");
    if (start == null || end == null || end <= start)
      return fail("Give the working hours as 09:00 and 18:00, the end after the start.");
    const events = [];
    const skipped = [];
    for (const event of Array.isArray(input.events) ? input.events.slice(0, 100) : []) {
      const from = momentOn(dayFrom, event && event.start);
      const to = momentOn(dayFrom, event && event.end);
      const title = String((event && event.title) || "Busy").slice(0, 120);
      if (from == null || to == null || to <= from) skipped.push(title);
      else events.push({ title, start: from, end: to });
    }
    const plan = planDay({
      tasks: got.tasks,
      events,
      dayFrom,
      start,
      end,
      now: now(),
      breakMin: input.breakMin ?? 10,
      defaultMin: input.defaultMin || 30,
    });
    const placed = plan.blocks.filter((b) => b.taskId);
    const late = placed.filter((b) => b.late);
    const name = dayFrom === dayStart(now()) ? "today" : dayLabel(dayFrom);
    return {
      ok: true,
      day: name,
      saved: false,
      blocks: plan.blocks,
      unplaced: plan.unplaced,
      freeMin: plan.freeMin,
      ...(skipped.length ? { skippedEvents: skipped } : {}),
      answer: [
        placed.length
          ? `Plan for ${name} (a proposal, nothing is changed):`
          : now() >= end
            ? `The working day of ${name} is over, so nothing was placed.`
            : `Nothing could be placed on ${name}.`,
        ...plan.blocks.map(
          (b) =>
            `${b.from}-${b.to} ${b.title}${b.event ? "" : ` (${b.why}${b.late ? ", finishes after its due time" : ""})`}`,
        ),
        ...(plan.unplaced.length
          ? [`Did not fit: ${plan.unplaced.map((u) => `${u.title} (${u.why})`).join("; ")}.`]
          : []),
        ...(late.length ? [`${late.length} would finish after the due time.`] : []),
        ...(skipped.length ? [`Left out, no clear start and end: ${skipped.join(", ")}.`] : []),
        ...(events.length ? [] : ["No calendar events were given, so meetings are not in it."]),
      ].join("\n"),
    };
  }

  async function weekReview(input) {
    const got = await all();
    if (!got.ok) return got;
    const back = input.week === "last" ? 7 : 0;
    const weekday = (new Date(now()).getDay() + 6) % 7;
    const from = dayStart(now(), -weekday - back);
    const to = dayStart(from, 7);
    const cut = Math.min(to, now());
    const done = got.tasks
      .filter((t) => t.done && t.doneAt >= from && t.doneAt < to)
      .sort((a, b) => a.doneAt - b.doneAt);
    const late = done.filter((t) => t.dueAt != null && t.doneAt > t.dueAt);
    const slipped = got.tasks.filter((t) => !t.done && t.dueAt != null && t.dueAt < cut);
    const coming = got.tasks.filter(
      (t) => !t.done && t.dueAt != null && t.dueAt >= now() && t.dueAt < dayStart(now(), 8),
    );
    const undated = got.tasks.filter((t) => !t.done && t.dueAt == null);
    const part = (title, rows, empty) =>
      rows.length
        ? [
            `${title} (${rows.length}):`,
            ...rows.slice(0, 15).map((t) => `  ${line(t).slice(4)}`),
            ...(rows.length > 15 ? [`  and ${rows.length - 15} more`] : []),
          ]
        : [empty];
    return {
      ok: true,
      week: `${dayLabel(from)} to ${dayLabel(dayStart(from, 6))}`,
      done: done.map(shape),
      doneLate: late.length,
      slipped: slipped.map(shape),
      coming: coming.map(shape),
      undated: undated.length,
      answer: [
        `Week ${dayLabel(from)} to ${dayLabel(dayStart(from, 6))}`,
        ...part("Done", done, "Nothing was finished."),
        ...(late.length ? [`${late.length} of them after the due time.`] : []),
        ...part("Slipped", slipped, "Nothing slipped."),
        ...part("Coming in 7 days", coming, "Nothing is due in the next 7 days."),
        ...(undated.length ? [`${undated.length} open without a date.`] : []),
      ].join("\n"),
    };
  }

  async function breakDown(input) {
    const goal = String(input.goal || "").trim();
    if (!goal) return fail("Say the goal to split.");
    const count = Math.max(2, Math.min(12, Number(input.count) || 6));
    const got = await askRows(
      deps.kernelMethod,
      `Split the goal into at most ${count} concrete steps in working order, in the language it is written in. ` +
        'Answer as [{"title":"short step that starts with a verb","minutes":30}].',
      goal.slice(0, 2000),
    );
    if (!got.ok) return got;
    const steps = got.rows
      .map((row) => {
        const title = String((row && typeof row === "object" ? row.title : row) || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 200);
        const minutes = Math.round(Number(row && row.minutes));
        return title
          ? { title, estimateMin: minutes >= 5 && minutes <= 600 ? minutes : null }
          : null;
      })
      .filter(Boolean)
      .slice(0, count);
    if (!steps.length) return fail("The model gave no usable steps. Try again, or say it shorter.");
    return {
      ok: true,
      goal,
      steps,
      saved: false,
      modelId: got.modelId,
      answer: [
        `Steps for “${goal.slice(0, 120)}” (a draft, nothing is saved):`,
        ...steps.map(
          (s, i) => `${i + 1}. ${s.title}${s.estimateMin ? ` (~${s.estimateMin} min)` : ""}`,
        ),
        "Say “add them” to put them on the to-do list.",
      ].join("\n"),
    };
  }

  async function exportIcs(input) {
    const kind = input.kind === "todos" ? "todos" : "events";
    const got = await all();
    if (!got.ok) return got;
    const open = got.tasks.filter((t) => input.includeDone || !t.done);
    const rows = kind === "events" ? open.filter((t) => t.dueAt != null) : open;
    const undated = open.length - rows.length;
    const d = new Date(now());
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${clock(now()).replace(":", "")}`;
    const target = String(input.out || `exports/tasks-${stamp}.ics`);
    if (!/\.ics$/i.test(target)) return fail("Save it as an .ics file.");
    const bridge = net();
    const file = bridge.resolve(target, { write: true });
    if (input.probe) return { ok: true, probe: true, would: "export_ics", file };
    if (!rows.length)
      return fail(
        undated
          ? "No open task has a date, and a calendar needs one. Give a task a due time, or export as todos."
          : "There is no open task to export.",
      );
    bridge.write(file, toIcs(rows, { kind, now: now() }), { overwrite: Boolean(input.overwrite) });
    return {
      ok: true,
      file,
      kind,
      count: rows.length,
      undated,
      answer:
        `Saved ${rows.length} task${rows.length === 1 ? "" : "s"} to ${file}.` +
        (undated ? ` ${undated} without a date ${undated === 1 ? "was" : "were"} left out.` : "") +
        " Open or import it in your calendar app.",
    };
  }

  const impl = {
    list_tasks: listTasks,
    add_task: addTask,
    complete: change("complete", "open", "complete", (t, changed) =>
      changed ? `Done: ${t.title}.` : `“${t.title}” was already done.`,
    ),
    reopen: change("reopen", "done", "reopen", (t, changed) =>
      changed ? `Open again: ${line(t).slice(4)}.` : `“${t.title}” is already open.`,
    ),
    edit,
    postpone,
    step,
    ready_lists: readyLists,
    start_list: startList,
    remove: change("remove", "open", "remove", (t) => `Removed: ${line(t).slice(4)}.`),
    plan_day: planTheDay,
    week_review: weekReview,
    break_down: breakDown,
    export_ics: exportIcs,
  };
  for (const [name, fn] of Object.entries(impl))
    if (!["break_down", "ready_lists"].includes(name) && !desk)
      impl[name] = async () => ({ ...NO_DESK });
    else impl[name] = fn;
  return impl;
}

module.exports = { create };
