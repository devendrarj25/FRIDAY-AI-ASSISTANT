"use strict";
/**
 * Break and Eye Coach: how long the owner has really been at the PC, and one kind word when a break is due. With the
 * Idle sense on it knows when he left; without it, his requests to FRIDAY are the only sign of him. It is silent in a
 * call, after "not now", and in FRIDAY's quiet hours (the host sees to that).
 */
const kit = require("./kit.cjs");
const { HOUR, MINUTE, addDays, at, change, count, dayOf, each, fail, read, span } = kit;

const KEEP_DAYS = 90;
const NUDGES = { breaks: "break-reminder", late: "late-night-watch" };
const fresh = () => ({
  block: null,
  away: null,
  meeting: false,
  senseAt: 0,
  eyesAt: 0,
  waterAt: 0,
  quietUntil: 0,
  breakUntil: 0,
  days: {},
  muted: [],
  took: false,
});

function takeOver(ctx) {
  if (read(ctx, fresh).took) return;
  const focus = kit.oldJson(ctx, "focus-blocks", "focus.json");
  const nights = kit.oldJson(ctx, "late-night-watch", "nights.json");
  const muted = Object.keys(NUDGES).filter((name) => kit.wasOff(ctx, NUDGES[name]));
  change(ctx, fresh, (state) => {
    state.took = true;
    state.muted = muted;
    const row = (day) => (state.days[day] ||= emptyDay());
    if (/^\d{4}-\d\d-\d\d$/.test(focus?.day) && Number(focus.best) > 0)
      row(focus.day).longest = Math.max(row(focus.day).longest, Number(focus.best) * MINUTE);
    for (const [day, n] of Object.entries(kit.plain(nights) ? nights : {}))
      if (/^\d{4}-\d\d-\d\d$/.test(day)) row(day).late = Math.max(row(day).late, Number(n) || 0);
  });
}

/* ------------------------------------------------------------- time at the PC */

const emptyDay = () => ({ active: 0, longest: 0, breaks: 0, late: 0 });
function dayRow(state, when) {
  const key = dayOf(when);
  if (!state.days[key]) {
    state.days[key] = emptyDay();
    const first = addDays(key, -KEEP_DAYS);
    for (const old of Object.keys(state.days)) if (old < first) delete state.days[old];
  }
  return state.days[key];
}
const senses = (state, now) => now - state.senseAt < 7 * kit.DAY && state.senseAt > 0;

/** The owner is at the PC at this moment: the time since the last sign counts, unless the gap was a break. */
function present(state, when) {
  if (state.away) return;
  const gapMax = (senses(state, when) ? 10 : 20) * MINUTE;
  const { block } = state;
  if (!block || when < block.last || when - block.last > gapMax) {
    if (block && when > block.last && dayOf(block.last) === dayOf(when))
      dayRow(state, when).breaks += 1;
    state.block = { start: when, last: when };
    return;
  }
  dayRow(state, block.last).active += when - block.last;
  block.last = when;
  const row = dayRow(state, when);
  row.longest = Math.max(row.longest, when - block.start);
}
function left(state, when) {
  if (!state.away) {
    present(state, when);
    state.away = when;
  }
}
function back(state, when, awayMs) {
  const gone = Math.max(Number(awayMs) || 0, state.away ? when - state.away : 0);
  state.away = null;
  if (state.block && gone < 5 * MINUTE) {
    state.block.last = when;
    return;
  }
  // A break he asked for was counted when it began.
  const asked = state.breakUntil && when <= state.breakUntil + 5 * MINUTE;
  if (state.block && !asked) dayRow(state, when).breaks += 1;
  state.block = { start: when, last: when };
}

/* ----------------------------------------------------------------- the nudges */

const isNight = (when, from) => {
  const minutes = new Date(when).getHours() * 60 + new Date(when).getMinutes();
  const [hour, minute] = (kit.readClock(from) || "00:30").split(":").map(Number);
  const start = hour * 60 + minute;
  return start < 5 * 60
    ? minutes >= start && minutes < 5 * 60
    : minutes >= start || minutes < 5 * 60;
};

/** The one thing worth saying now, or null. */
function dueNudge(state, settings, now) {
  if (state.meeting || state.away || now < state.quietUntil || now < state.breakUntil) return null;
  if (!state.block || now - state.block.last > 10 * MINUTE) return null;
  const on = (name) => settings[name] !== false && !state.muted.includes(name);
  const length = now - state.block.start;
  const every = Math.max(20, Number(settings.every) || 50) * MINUTE;
  const nth = Math.floor(length / every);
  if (on("late") && isNight(now, settings.night) && length >= 15 * MINUTE)
    return {
      key: `late:${dayOf(now - 5 * HOUR)}`,
      title: "It is late",
      body: "Write down where you stopped, then sleep. It will still be here tomorrow.",
    };
  if (on("breaks") && nth >= 1 && nth <= 2)
    return {
      key: `break:${state.block.start}:${nth}`,
      title: nth === 1 ? "Time for a short break" : "Still no break",
      body: `${span(length)} without a pause. Stand up, stretch and rest your eyes for five minutes.`,
    };
  const water = Number(settings.water) || 0;
  if (water >= 30 && now - Math.max(state.waterAt, state.block.start) >= water * MINUTE)
    return {
      key: `water:${Math.floor(now / MINUTE)}`,
      title: "Drink some water",
      body: "",
      mark: "waterAt",
    };
  if (settings.eyes === true && now - Math.max(state.eyesAt, state.block.start) >= 20 * MINUTE)
    return {
      key: `eyes:${Math.floor(now / MINUTE)}`,
      title: "Rest your eyes",
      body: "Look at something far away for twenty seconds.",
      mark: "eyesAt",
    };
  return null;
}

async function nudge(ctx, now) {
  const note = dueNudge(read(ctx, fresh), ctx.settings, now);
  if (!note) return;
  const shown = await ctx.friday.notify({
    key: note.key,
    title: note.title,
    body: note.body || note.title,
  });
  if (note.mark && shown?.ok)
    change(ctx, fresh, (state) => {
      state[note.mark] = now;
    });
}

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const row = state.days[dayOf(now)] || emptyDay();
  const length = state.block && !state.away ? now - state.block.start : 0;
  const every = Math.max(20, Number(ctx.settings.every) || 50) * MINUTE;
  const long = length >= every;
  await ctx.friday.card({
    level: long ? "warn" : "good",
    title: long ? "A break is due" : "Breaks",
    text: length
      ? `${span(length)} at a stretch now. Today ${span(row.active)} at the PC and ${count(row.breaks, "break")}.`
      : `Today ${span(row.active)} at the PC and ${count(row.breaks, "break")}.`,
    metrics: {
      "At the PC today": span(row.active),
      "Longest stretch": span(row.longest),
      Breaks: row.breaks,
    },
    actions: [
      { label: "Take 5 minutes", command: "take_break", args: { minutes: 5 } },
      { label: "Not now", command: "not_now", args: { minutes: 30 } },
      { label: "This week", command: "break_report" },
    ],
  });
}

/* ------------------------------------------------------------------ questions */

function report(state, days, now) {
  const today = dayOf(now);
  const rows = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = addDays(today, -i);
    if (state.days[day]) rows.push({ day, ...state.days[day] });
  }
  if (!rows.length) return { ok: true, days: [], answer: "Nothing is recorded yet." };
  const sum = rows.reduce((total, row) => total + row.active, 0);
  const longest = rows.reduce((best, row) => (row.longest > best.longest ? row : best));
  const late = rows.filter((row) => row.late > 0).length;
  return {
    ok: true,
    days: rows.map((row) => ({
      day: row.day,
      activeMinutes: Math.round(row.active / MINUTE),
      longestMinutes: Math.round(row.longest / MINUTE),
      breaks: row.breaks,
      lateRequests: row.late,
    })),
    averageMinutes: Math.round(sum / rows.length / MINUTE),
    lateNights: late,
    exact: senses(state, now),
    answer:
      `${count(rows.length, "day")}: ${span(sum / rows.length)} a day at the PC. ` +
      `Longest stretch ${span(longest.longest)} on ${kit.niceDay(longest.day)}. ` +
      `${late ? `${count(late, "late night")}.` : "No late night."}` +
      (senses(state, now)
        ? ""
        : " This counts only the time around your requests; switch the Idle sense on for the real hours."),
  };
}

/* --------------------------------------------------------------------- events */

const seen =
  (edit, { sense = false } = {}) =>
  async (payload, ctx) => {
    takeOver(ctx);
    const now = at(payload);
    change(ctx, fresh, (state) => {
      for (const one of each(payload)) {
        if (sense) state.senseAt = at(one);
        edit(state, one);
      }
    });
    await nudge(ctx, now);
    await showCard(ctx, now);
    return { ok: true };
  };

module.exports = {
  "on-app-start": seen((state, one) => {
    state.meeting = false;
    state.away = null;
    present(state, at(one));
  }),
  "on-turn-start": seen((state, one) => {
    const when = at(one);
    state.away = null;
    present(state, when);
    const hour = new Date(when).getHours();
    if (hour >= 1 && hour < 5) dayRow(state, when).late += 1;
  }),
  "on-turn-complete": seen((state, one) => present(state, at(one))),
  "on-away": seen((state, one) => left(state, at(one)), { sense: true }),
  "on-lock": seen((state, one) => left(state, at(one)), { sense: true }),
  "on-return": seen((state, one) => back(state, at(one), one.awayMs), { sense: true }),
  "on-unlock": seen((state, one) => back(state, at(one), 0), { sense: true }),
  "on-meeting-start": seen((state, one) => {
    present(state, at(one));
    state.meeting = true;
  }),
  "on-meeting-end": seen((state, one) => {
    state.meeting = false;
    present(state, at(one));
  }),
  "on-schedule": async (payload, ctx) => {
    const now = at(payload);
    takeOver(ctx);
    if (payload.id === "back") {
      change(ctx, fresh, (state) => {
        state.breakUntil = 0;
        state.away = null;
        state.block = { start: now, last: now };
      });
      return ctx.friday.notify({
        key: `back:${now}`,
        title: "Break over",
        body: "Ready when you are.",
      });
    }
    // Only a sense can say that he is still here; without one this is no sign of him.
    change(ctx, fresh, (state) => {
      if (senses(state, now) && now >= state.breakUntil) present(state, now);
    });
    await nudge(ctx, now);
    await showCard(ctx, now);
    return { ok: true };
  },

  register(ctx) {
    ctx.tools.register("break_status", () => {
      const now = Date.now();
      const state = read(ctx, fresh);
      const row = state.days[dayOf(now)] || emptyDay();
      const length = state.block && !state.away ? Math.max(0, now - state.block.start) : 0;
      return {
        ok: true,
        stretchMinutes: Math.round(length / MINUTE),
        activeMinutesToday: Math.round(row.active / MINUTE),
        breaksToday: row.breaks,
        answer: `${span(length)} since your last break. Today ${span(row.active)} at the PC with ${count(row.breaks, "break")}.`,
      };
    });
    ctx.tools.register("take_break", async ({ minutes = 5 }) => {
      const now = Date.now();
      const until = now + minutes * MINUTE;
      const set = await ctx.friday.schedule.set({ id: "back", once: until });
      if (set?.ok === false) return fail(set.error);
      change(ctx, fresh, (state) => {
        present(state, now);
        dayRow(state, now).breaks += 1;
        state.breakUntil = until;
        state.block = null;
      });
      return {
        ok: true,
        until,
        answer: `Break until ${kit.clockOf(until)}. I will call you back.`,
      };
    });
    ctx.tools.register("not_now", async ({ minutes = 30 }) => {
      const until = Date.now() + minutes * MINUTE;
      change(ctx, fresh, (state) => {
        state.quietUntil = until;
      });
      return { ok: true, until, answer: `No break reminder until ${kit.clockOf(until)}.` };
    });
    ctx.tools.register("break_report", ({ days = 7 }) => {
      takeOver(ctx);
      return report(read(ctx, fresh), days, Date.now());
    });
    ctx.ipc.register("set_nudge", ({ nudge: name, on = true }) => {
      if (!Object.hasOwn(NUDGES, name)) return fail("Say breaks or late.");
      change(ctx, fresh, (state) => {
        state.muted = state.muted.filter((one) => one !== name);
        if (!on) state.muted.push(name);
      });
      return { ok: true, answer: `“${name}” reminders are ${on ? "on" : "off"}.` };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const state = fresh();
    const start = new Date(2026, 0, 5, 10).getTime();
    for (let i = 0; i <= 6; i += 1) present(state, start + i * 9 * MINUTE);
    const due = dueNudge(state, { every: 50 }, start + 54 * MINUTE);
    back(state, start + 70 * MINUTE, 16 * MINUTE);
    const row = state.days["2026-01-05"];
    return due?.title === "Time for a short break" && row.active === 54 * MINUTE && row.breaks === 1
      ? { ok: true }
      : fail("The time at the PC is not counted right.");
  },
};
