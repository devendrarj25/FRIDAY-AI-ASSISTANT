"use strict";
/**
 * Day Brief: one card in the morning and one in the evening, made from what the owner already keeps in FRIDAY: his
 * tasks, reminders, birthdays, holidays, unpaid invoices and the weather. Each source is asked on its own and at the
 * same time; one that is slow, off or not reachable is named and the rest still stands.
 */
const kit = require("./kit.cjs");
const { HOUR, MINUTE, addDays, ask, at, change, clip, clockOf, count, dayOf, each, fail, read } =
  kit;

const T = {
  tasks: "tools/productivity/task-planner#list_tasks",
  reminders: "tools/time/reminders#list",
  birthdays: "tools/productivity/contacts#birthdays",
  holiday: "tools/time/holidays#is_holiday",
  weather: "tools/knowledge/weather#forecast",
  invoices: "tools/productivity/money-desk#invoice_list",
};
const KEEP = 14;
const fresh = () => ({ briefs: [], shown: {}, ran: {}, times: "" });

const list = (value) => (Array.isArray(value) ? value : []);
const rupeesOf = (n) => (Number(n) > 0 ? kit.rupees(n) : "");

/** Reads what the parts said into short lines. Every part is `{ ok, value }` or a reason. */
function lines(part, got, day, now) {
  const tomorrow = addDays(day, 1);
  const out = [];
  const say = (key, title, text, extra = {}) => out.push({ key, title, text, ...extra });
  const open = list(got.tasks?.value?.tasks).filter((task) => !task.done);
  const due = (task) =>
    task.dueAt ? (typeof task.dueAt === "number" ? task.dueAt : Date.parse(task.dueAt)) : 0;
  const titleOf = (task) => clip(task.title || task.text, 80);

  if (got.tasks?.ok) {
    const late = open.filter((task) => due(task) && dayOf(due(task)) < day);
    const mine = open.filter((task) => due(task) && dayOf(due(task)) === day);
    const next = open.filter((task) => due(task) && dayOf(due(task)) === tomorrow);
    if (part === "morning") {
      if (mine.length || late.length)
        say(
          "tasks",
          "Tasks",
          [
            mine.length &&
              `${count(mine.length, "task")} for today: ${mine.slice(0, 3).map(titleOf).join(", ")}${mine.length > 3 ? " and more" : ""}`,
            late.length && `${late.length} late: ${late.slice(0, 2).map(titleOf).join(", ")}`,
          ]
            .filter(Boolean)
            .join(". "),
          { n: mine.length + late.length, late: late.length },
        );
      else say("tasks", "Tasks", "Nothing is due today", { n: 0 });
    } else {
      const left = [...late, ...mine];
      say(
        "tasks",
        "Left over",
        left.length
          ? `${count(left.length, "task")}: ${left.slice(0, 3).map(titleOf).join(", ")}`
          : "Everything due today is done",
        { n: left.length },
      );
      if (next.length)
        say("next", "Tomorrow", next.slice(0, 3).map(titleOf).join(", "), { n: next.length });
    }
  }
  if (got.done?.ok) {
    const done = list(got.done.value.tasks).filter((task) => {
      const when = typeof task.doneAt === "number" ? task.doneAt : Date.parse(task.doneAt || "");
      return when && dayOf(when) === day;
    });
    if (done.length)
      say(
        "done",
        "Done today",
        `${count(done.length, "task")}: ${done.slice(0, 3).map(titleOf).join(", ")}`,
        { n: done.length },
      );
  }
  if (got.reminders?.ok) {
    const soon = list(got.reminders.value.items)
      .filter((one) => !one.done)
      .map((one) => ({
        text: clip(one.text || one.title, 80),
        when: Number(one.dueAt ?? one.at) || Date.parse(one.dueAt ?? one.at ?? ""),
      }))
      .filter(
        (one) =>
          one.when &&
          dayOf(one.when) === (part === "morning" ? day : tomorrow) &&
          one.when >= now - HOUR,
      )
      .sort((a, b) => a.when - b.when);
    if (soon.length)
      say(
        "reminders",
        "Reminders",
        soon
          .slice(0, 3)
          .map((one) => `${clockOf(one.when)} ${one.text}`)
          .join(", "),
        { n: soon.length },
      );
  }
  if (got.birthdays?.ok) {
    const soon = list(got.birthdays.value.birthdays).filter((one) => one.inDays <= 1);
    if (soon.length)
      say(
        "birthdays",
        "Birthdays",
        soon
          .map((one) => `${clip(one.name, 60)} ${one.inDays === 0 ? "today" : "tomorrow"}`)
          .join(", "),
        { n: soon.length },
      );
  }
  if (got.holiday?.ok) {
    const { holiday, holidays } = got.holiday.value;
    if (holiday === true)
      say(
        "holiday",
        "Holiday",
        `${part === "morning" ? "Today" : "Tomorrow"}: ${clip(list(holidays)[0]?.name || "a public holiday", 80)}`,
      );
  }
  if (got.weather?.ok) {
    const row = list(got.weather.value.days)[part === "morning" ? 0 : 1] || null;
    if (row) {
      const rain = Number(row.rainChance);
      say(
        "weather",
        "Weather",
        [
          clip(row.condition, 40),
          Number.isFinite(Number(row.max)) && `${Math.round(row.max)}° at most`,
          rain >= 40 && `rain ${rain}%`,
        ]
          .filter(Boolean)
          .join(", ") || "No details",
      );
    }
  }
  if (got.invoices?.ok) {
    const late = list(got.invoices.value.invoices).filter((one) => one.status !== "paid");
    if (late.length)
      say(
        "invoices",
        "Unpaid invoices",
        late
          .slice(0, 3)
          .map((one) => `${clip(one.customer, 40)} ${rupeesOf(one.total)}`.trim())
          .join(", "),
        { n: late.length },
      );
  }
  return out;
}

const NAMES = {
  tasks: "tasks",
  done: "finished tasks",
  reminders: "reminders",
  birthdays: "birthdays",
  holiday: "holidays",
  weather: "the weather",
  invoices: "invoices",
};

async function build(ctx, part, now) {
  const day = dayOf(now);
  const { settings } = ctx;
  const calls = {
    tasks: [T.tasks, { filter: "week", limit: 100 }],
    ...(part === "evening" ? { done: [T.tasks, { filter: "done", limit: 100 }] } : {}),
    reminders: [T.reminders, {}],
    birthdays: [T.birthdays, { days: 1 }],
    holiday: [T.holiday, { date: part === "morning" ? day : addDays(day, 1) }],
    ...(settings.weather === false ? {} : { weather: [T.weather, { days: 2 }] }),
    ...(settings.money === false ? {} : { invoices: [T.invoices, { status: "overdue" }] }),
  };
  const got = Object.fromEntries(
    await Promise.all(
      Object.entries(calls).map(async ([key, [id, args]]) => [key, await ask(ctx, id, args)]),
    ),
  );
  // No home city is saved: that is a choice, not a fault to name every morning.
  if (!got.weather?.ok && /home city/i.test(got.weather?.error || "")) delete got.weather;
  const missing = Object.entries(got)
    .filter(([, one]) => !one.ok)
    .map(([key, one]) => ({
      what: NAMES[key],
      why: one.error,
      ...(one.slow ? { slow: true } : {}),
    }));
  const sections = lines(part, got, day, now);
  if (part === "evening") {
    const ran = read(ctx, fresh).ran[day];
    if (ran?.n)
      sections.push({
        key: "ran",
        title: "FRIDAY ran",
        text: `${count(ran.n, "job")}${ran.failed ? `, ${ran.failed} failed: ${ran.names.join(", ")}` : ", all fine"}`,
        n: ran.n,
      });
  }
  const brief = {
    part,
    day,
    at: now,
    sections,
    ...(missing.length ? { missing } : {}),
    // Nothing at all could be read: that is no brief, and it is said as what it is.
    empty: missing.length === Object.keys(got).length,
  };
  return brief;
}
const textOf = (brief) =>
  [
    ...brief.sections.map((one) => `${one.title}: ${one.text}.`),
    brief.missing?.length && `Not read: ${brief.missing.map((one) => one.what).join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");

async function present(ctx, brief) {
  const morning = brief.part === "morning";
  change(ctx, fresh, (state) => {
    state.briefs = [
      ...state.briefs.filter((one) => one.day !== brief.day || one.part !== brief.part),
      brief,
    ].slice(-KEEP);
  });
  await ctx.friday.card({
    level: "info",
    title: morning ? "Your day" : "Your evening",
    text: textOf(brief),
    metrics: Object.fromEntries(
      brief.sections.filter((one) => Number.isFinite(one.n)).map((one) => [one.title, one.n]),
    ),
    actions: [
      { label: "Refresh", command: "brief", args: { part: brief.part } },
      { label: "In 30 minutes", command: "later", args: { minutes: 30 } },
    ],
  });
}

/** Shows the brief of this part of the day once: the time, the return to the PC and a late start all lead here. */
async function deliver(ctx, part, now, { again = false } = {}) {
  const day = dayOf(now);
  const weekend = [0, 6].includes(new Date(now).getDay());
  if (weekend && ctx.settings.weekends === false) return { ok: true, quiet: "weekend" };
  if (!again && read(ctx, fresh).shown[part] === day) return { ok: true, quiet: "already shown" };
  const brief = await build(ctx, part, now);
  if (brief.empty) return { ok: true, quiet: "nothing could be read" };
  change(ctx, fresh, (state) => {
    state.shown[part] = day;
  });
  await present(ctx, brief);
  if (ctx.settings.notices !== false)
    await ctx.friday.notify({
      key: `${part}:${day}${again ? `:${now}` : ""}`,
      title: part === "morning" ? "Good morning" : "Your evening",
      body: clip(textOf(brief), 230),
    });
  return { ok: true, shown: part };
}

const timesOf = (settings) => ({
  morning: { at: kit.readClock(settings.morning) || "08:00" },
  evening: { at: kit.readClock(settings.evening) || "20:30" },
});
/** The morning brief is still news until noon; the evening one until midnight. */
function partDue(settings, now) {
  const clock = clockOf(now);
  const times = timesOf(settings);
  if (clock >= times.evening.at) return "evening";
  return clock >= times.morning.at && clock < "12:00" ? "morning" : null;
}
const catchUp = async (payload, ctx) => {
  await kit.keepTimes(ctx, fresh, timesOf(ctx.settings));
  const now = at(payload);
  const part = partDue(ctx.settings, now);
  return part ? deliver(ctx, part, now) : { ok: true, quiet: "not the time" };
};
const countRun = (payload, ctx) => {
  change(ctx, fresh, (state) => {
    for (const one of each(payload)) {
      const day = dayOf(at(one));
      const row = (state.ran[day] ||= { n: 0, failed: 0, names: [] });
      row.n += 1;
      if (one.ok === false) {
        row.failed += 1;
        const name = String(one.id || "")
          .split("/")
          .pop();
        if (name && !row.names.includes(name)) row.names = [...row.names, name].slice(-3);
      }
      for (const old of Object.keys(state.ran))
        if (old < addDays(day, -KEEP)) delete state.ran[old];
    }
  });
  return { ok: true };
};

module.exports = {
  "on-app-start": catchUp,
  "on-return": catchUp,
  "on-workflow-run": countRun,
  "on-agent-run": countRun,
  "on-schedule": async (payload, ctx) => {
    const now = at(payload);
    await kit.keepTimes(ctx, fresh, timesOf(ctx.settings));
    if (payload.id === "later")
      return deliver(ctx, payload.data?.part === "evening" ? "evening" : "morning", now, {
        again: true,
      });
    const part = payload.id === "evening" ? "evening" : "morning";
    // FRIDAY was closed at the time: a morning brief in the afternoon is of no use.
    if (payload.late && partDue(ctx.settings, now) !== part) return { ok: true, quiet: "too late" };
    return deliver(ctx, part, now);
  },

  register(ctx) {
    ctx.tools.register("brief", async ({ part }) => {
      const now = Date.now();
      const wanted = part || (new Date(now).getHours() >= 17 ? "evening" : "morning");
      const brief = await build(ctx, wanted, now);
      if (brief.empty)
        return fail(
          `Nothing could be read for your brief: ${brief.missing[0]?.why || "no source answered"}`,
          {
            offline: true,
            missing: brief.missing,
          },
        );
      await present(ctx, brief);
      return { ok: true, ...brief, answer: textOf(brief) };
    });
    ctx.tools.register("last_briefs", ({ limit = 5 }) => {
      const rows = read(ctx, fresh).briefs.slice(-limit).reverse();
      return {
        ok: true,
        briefs: rows,
        answer: rows.length
          ? rows.map((one) => `${kit.niceDay(one.day)}, ${one.part}: ${textOf(one)}`).join("\n")
          : "No brief was made yet.",
      };
    });
    ctx.ipc.register("later", async ({ minutes = 30 }) => {
      const until = Date.now() + minutes * MINUTE;
      const part = new Date().getHours() >= 17 ? "evening" : "morning";
      const set = await ctx.friday.schedule.set({ id: "later", once: until, data: { part } });
      return set?.ok === false
        ? fail(set.error)
        : { ok: true, answer: `I will show it again at ${clockOf(until)}.` };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const now = new Date(2026, 0, 5, 8).getTime();
    const got = {
      tasks: {
        ok: true,
        value: {
          tasks: [
            { title: "Pay rent", dueAt: now + HOUR },
            { title: "Old", dueAt: now - 48 * HOUR },
          ],
        },
      },
      weather: { ok: false, error: "offline" },
    };
    const [tasks] = lines("morning", got, "2026-01-05", now);
    return tasks?.late === 1 &&
      tasks.n === 2 &&
      partDue({}, now) === "morning" &&
      partDue({}, now + 6 * HOUR) === null
      ? { ok: true }
      : fail("The brief does not read its sources right.");
  },
};
