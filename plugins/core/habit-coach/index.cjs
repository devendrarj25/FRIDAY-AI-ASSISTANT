"use strict";
/**
 * Habit Coach: a few habits, one tick a day, a streak that forgives one missed day a week, and one reminder at the hour
 * he really does it. More than five habits at once are refused: that is how all of them fail.
 */
const kit = require("./kit.cjs");
const {
  DAY,
  addDays,
  at,
  change,
  clip,
  clockOf,
  count,
  dayOf,
  daysBetween,
  fail,
  noon,
  read,
  two,
} = kit;

const MOST = 5;
const fresh = () => ({ habits: [], next: 1, told: {} });
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const plain = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
const active = (state) => state.habits.filter((habit) => !habit.paused);
/** Is the habit planned for this day? A day of a pause is not. */
const wants = (habit, day) =>
  !habit.off?.includes(day) &&
  (!habit.days.length || habit.days.includes(DAYS[noon(day).getDay()]));
function choose(state, { id, name }) {
  if (id) return state.habits.find((habit) => habit.id === id) || null;
  const low = plain(name);
  if (!low) return active(state).length === 1 ? active(state)[0] : null;
  const fit = state.habits.filter(
    (habit) => plain(habit.name).includes(low) || low.includes(plain(habit.name)),
  );
  return (
    state.habits.find((habit) => plain(habit.name) === low) || (fit.length === 1 ? fit[0] : null)
  );
}
const notFound = (state, name) =>
  fail(
    state.habits.length
      ? `Which habit: ${state.habits.map((habit) => habit.name).join(", ")}?`
      : "There is no habit yet. Say “start a habit: walk 20 minutes”.",
    { notFound: true, said: clip(name, 60) },
  );

/**
 * Days in a row up to today. Today counts when it is ticked and does not break it when it is not. One missed day in any
 * seven is forgiven (it adds nothing); days he did not plan are skipped.
 */
function streakOf(habit, today) {
  const done = new Set(Object.keys(habit.ticks));
  let day = done.has(today) || !wants(habit, today) ? today : addDays(today, -1);
  let n = 0;
  let mercyAt = null;
  const first = habit.from;
  while (day >= first) {
    if (done.has(day)) n += 1;
    else if (wants(habit, day)) {
      if (mercyAt && daysBetween(day, mercyAt) < 7) break;
      mercyAt = day;
    }
    day = addDays(day, -1);
  }
  return n;
}
function bestStreak(habit, today) {
  let best = 0;
  for (const day of [...Object.keys(habit.ticks), today])
    best = Math.max(
      best,
      streakOf(
        {
          ...habit,
          ticks: Object.fromEntries(Object.entries(habit.ticks).filter(([one]) => one <= day)),
        },
        day,
      ),
    );
  return best;
}
/** The usual minute of the day he does it, from the last ticks of that same day, or null while it is not known. */
function usualTime(habit) {
  const minutes = Object.values(habit.ticks)
    .filter((minute) => minute !== null)
    .slice(-14)
    .sort((a, b) => a - b);
  return minutes.length >= 4 ? minutes[Math.floor(minutes.length / 2)] : null;
}
const clockAt = (minute) => `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
/** When to remind: his own hour, else half an hour after he usually does it, so it is only for days it was forgotten. */
function remindAt(habit, settings) {
  if (habit.at) return habit.at;
  const usual = usualTime(habit);
  if (usual !== null) return clockAt(Math.min(22 * 60 + 30, Math.max(6 * 60, usual + 30)));
  return kit.readClock(settings.time) || "19:00";
}

async function showCard(ctx, now) {
  const today = dayOf(now);
  const state = read(ctx, fresh);
  const rows = active(state).filter((habit) => wants(habit, today));
  const open = rows.filter((habit) => !(today in habit.ticks));
  await ctx.friday.card({
    level: rows.length && !open.length ? "good" : "info",
    title: rows.length
      ? open.length
        ? `${count(open.length, "habit")} left today`
        : "All habits done today"
      : "Habits",
    text: rows.length
      ? rows
          .map(
            (habit) =>
              `${today in habit.ticks ? "Done" : "Open"}: ${habit.name} (${count(streakOf(habit, today), "day")} in a row)`,
          )
          .join(". ")
      : active(state).length
        ? "Nothing is planned for today."
        : "Say “start a habit: walk 20 minutes”.",
    metrics: Object.fromEntries(
      rows.slice(0, 5).map((habit) => [clip(habit.name, 30), streakOf(habit, today)]),
    ),
    actions: open.slice(0, 3).map((habit) => ({
      label: `Done: ${clip(habit.name, 26)}`,
      command: "tick_habit",
      args: { id: habit.id },
    })),
  });
}

/** One reminder a day for a habit, and one notice for all that are due at the same time. */
async function remind(ctx, now) {
  const today = dayOf(now);
  const clock = clockOf(now);
  const due = change(ctx, fresh, (state) => {
    const rows = active(state).filter(
      (habit) =>
        wants(habit, today) &&
        !(today in habit.ticks) &&
        state.told[habit.id] !== today &&
        clock >= remindAt(habit, ctx.settings) &&
        clock < "23:00",
    );
    for (const habit of rows) state.told[habit.id] = today;
    return rows;
  });
  await showCard(ctx, now);
  if (!due.length || ctx.settings.notices === false) return { ok: true, due: due.length };
  const streaks = due.map((habit) => streakOf(habit, today));
  return ctx.friday.notify({
    key: `habits:${today}:${due.map((habit) => habit.id).join()}`,
    title: due.length === 1 ? due[0].name : `${count(due.length, "habit")} for today`,
    body:
      due.length === 1
        ? streaks[0] > 1
          ? `${count(streaks[0], "day")} in a row so far. Keep it going.`
          : "Even two minutes count."
        : due.map((habit) => habit.name).join(", "),
  });
}
const look = (payload, ctx) => remind(ctx, at(payload));

module.exports = {
  "on-schedule": look,
  "on-return": look,
  "on-app-start": look,

  register(ctx) {
    ctx.tools.register("add_habit", async ({ name, time = "", days = [] }) => {
      const clock = time ? kit.readClock(time) : "";
      if (time && !clock)
        return fail(`“${clip(time, 20)}” is no time I can read. Say it like 07:30 or 7 pm.`);
      const now = Date.now();
      const title = clip(name, 60);
      const said = change(ctx, fresh, (state) => {
        const old = state.habits.find((habit) => plain(habit.name) === plain(title));
        if (old) {
          Object.assign(old, {
            paused: false,
            at: clock || old.at,
            days: days.length ? days : old.days,
          });
          return { habit: old, old: true };
        }
        if (active(state).length >= MOST) return null;
        const habit = {
          id: state.next,
          name: title,
          at: clock,
          days,
          from: dayOf(now),
          ticks: {},
          paused: false,
        };
        state.next += 1;
        state.habits.push(habit);
        return { habit };
      });
      if (!said)
        return fail(`${MOST} habits at once are enough. Pause or remove one first.`, {
          full: true,
        });
      await showCard(ctx, now);
      const { habit } = said;
      return {
        ok: true,
        id: habit.id,
        answer: `${said.old ? "Going on with" : "Started"}: ${habit.name}${habit.days.length ? ` on ${habit.days.join(", ")}` : ", every day"}. If it is open I remind you at ${remindAt(habit, ctx.settings)}.`,
      };
    });
    ctx.tools.register("tick_habit", async ({ id, name, day, undo = false }) => {
      const now = Date.now();
      const today = dayOf(now);
      const when = day ? kit.readDay(day, now, { past: true }) : today;
      if (!when || when > today) return fail("Say today, yesterday or a day before.");
      const state = read(ctx, fresh);
      const found = choose(state, { id, name });
      if (!found) return notFound(state, name);
      const habit = change(ctx, fresh, (all) => {
        const row = all.habits.find((one) => one.id === found.id);
        if (undo) delete row.ticks[when];
        else {
          // Only a tick of the day itself tells at what hour he does it.
          row.ticks[when] =
            when === today ? new Date(now).getHours() * 60 + new Date(now).getMinutes() : null;
          if (when < row.from) row.from = when;
        }
        for (const old of Object.keys(row.ticks))
          if (old < addDays(today, -400)) delete row.ticks[old];
        return row;
      });
      await showCard(ctx, now);
      const n = streakOf(habit, today);
      return {
        ok: true,
        streak: n,
        answer: undo
          ? `Taken back: ${habit.name}. ${count(n, "day")} in a row.`
          : `${habit.name}: ${count(n, "day")} in a row.${n > 0 && n % 7 === 0 ? ` That is ${count(n / 7, "week")}.` : ""}`,
      };
    });
    ctx.tools.register("habits_today", () => {
      const today = dayOf(Date.now());
      const rows = active(read(ctx, fresh)).filter((habit) => wants(habit, today));
      return {
        ok: true,
        habits: rows.map((habit) => ({
          id: habit.id,
          name: habit.name,
          done: today in habit.ticks,
          streak: streakOf(habit, today),
          remindAt: remindAt(habit, ctx.settings),
        })),
        answer: rows.length
          ? rows
              .map(
                (habit) =>
                  `${today in habit.ticks ? "[x]" : "[ ]"} ${habit.name}, ${count(streakOf(habit, today), "day")} in a row`,
              )
              .join("\n")
          : "No habit is planned for today.",
      };
    });
    ctx.tools.register("habit_report", ({ id, name, days = 30 }) => {
      const state = read(ctx, fresh);
      const one = id || name ? choose(state, { id, name }) : null;
      if ((id || name) && !one) return notFound(state, name);
      const today = dayOf(Date.now());
      const rows = (one ? [one] : state.habits).map((habit) => {
        let planned = 0;
        let done = 0;
        for (let i = 0; i < days; i += 1) {
          const day = addDays(today, -i);
          if (day < habit.from) break;
          const ticked = day in habit.ticks;
          if (wants(habit, day) && (day !== today || ticked)) planned += 1;
          if (ticked) done += 1;
        }
        const usual = usualTime(habit);
        return {
          id: habit.id,
          name: habit.name,
          done,
          planned,
          percent: planned ? Math.min(100, Math.round((done / planned) * 100)) : null,
          streak: streakOf(habit, today),
          best: bestStreak(habit, today),
          usualTime: usual === null ? null : clockAt(usual),
          paused: habit.paused,
        };
      });
      return {
        ok: true,
        habits: rows,
        answer: rows.length
          ? rows
              .map(
                (row) =>
                  `${row.name}: ${row.done} of ${row.planned} days${row.percent === null ? "" : ` (${row.percent}%)`}, ${row.streak} in a row, best ${row.best}${row.usualTime ? `, mostly around ${row.usualTime}` : ""}`,
              )
              .join("\n")
          : "There is no habit yet.",
      };
    });
    ctx.tools.register("pause_habit", async ({ id, name, resume = false }) => {
      const state = read(ctx, fresh);
      const found = choose(state, { id, name });
      if (!found) return notFound(state, name);
      if (resume && found.paused && active(state).length >= MOST)
        return fail(`${MOST} habits at once are enough. Pause another one first.`, { full: true });
      change(ctx, fresh, (all) => {
        const row = all.habits.find((one) => one.id === found.id);
        row.paused = !resume;
        // Time off does not break what was before it.
        if (!resume) row.pausedOn = dayOf(Date.now());
        else if (row.pausedOn) {
          for (let day = row.pausedOn; day < dayOf(Date.now()); day = addDays(day, 1))
            row.off = [...(row.off || []), day].slice(-400);
          delete row.pausedOn;
        }
      });
      await showCard(ctx, Date.now());
      return {
        ok: true,
        answer: resume ? `${found.name} goes on.` : `${found.name} is paused. Its days are kept.`,
      };
    });
    ctx.tools.register("remove_habit", async ({ id, name }) => {
      const state = read(ctx, fresh);
      const found = choose(state, { id, name });
      if (!found) return notFound(state, name);
      change(ctx, fresh, (all) => {
        all.habits = all.habits.filter((habit) => habit.id !== found.id);
        delete all.told[found.id];
      });
      await showCard(ctx, Date.now());
      return {
        ok: true,
        answer: `${found.name} is removed with its ${count(Object.keys(found.ticks).length, "tick")}.`,
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const ticks = (...days) => Object.fromEntries(days.map((day) => [`2026-01-${two(day)}`, 480]));
    const habit = { days: [], from: "2026-01-01", ticks: ticks(1, 2, 3, 5, 6, 7) };
    const checks = [
      streakOf(habit, "2026-01-08") === 6,
      streakOf({ ...habit, ticks: ticks(1, 2, 4, 6, 7) }, "2026-01-07") === 3,
      usualTime(habit) === 480,
      DAY === 86_400_000,
    ];
    return checks.every(Boolean)
      ? { ok: true }
      : fail(`The streak is counted wrong (${checks.indexOf(false) + 1}).`);
  },
};
