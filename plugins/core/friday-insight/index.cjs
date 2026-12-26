"use strict";
/**
 * FRIDAY Insight: how she and the owner are doing, from her own events. One set of counters for a day, one list of
 * failures by their shape and one row for each thing that ran; every question is answered from those.
 *
 * It took over the small counting plugins of before. What they had counted is read once from their folders and shown as
 * "before", because they lost events and their numbers cannot be added to true ones.
 */
const kit = require("./kit.cjs");
const { MINUTE, HOUR, addDays, at, change, clip, count, dayOf, each, fail, read, span } = kit;

const KEEP_DAYS = 90;
const SECTIONS = {
  speed: ["turn-latency-tracker", "slow-turn-watch"],
  errors: ["error-digest", "repeat-error-guard", "error-recovery-rate"],
  health: ["skill-health"],
  week: ["weekly-review"],
};
const fresh = () => ({
  days: {},
  speeds: [],
  outcomes: [],
  slowest: null,
  intents: {},
  errors: {},
  runs: {},
  session: null,
  sessions: [],
  notes: [],
  streak: { now: 0, best: 0 },
  hidden: [],
  before: null,
  clearedAt: 0,
});

/* ------------------------------------------------------------------ counting */

const emptyDay = () => ({
  turns: 0,
  failed: 0,
  ms: 0,
  hours: {},
  errors: 0,
  runs: 0,
  runFails: 0,
  idle: 0,
  found: 0,
});
function dayRow(state, when) {
  const key = dayOf(when);
  if (!state.days[key]) {
    state.days[key] = emptyDay();
    const first = addDays(key, -KEEP_DAYS);
    for (const old of Object.keys(state.days)) if (old < first) delete state.days[old];
  }
  return state.days[key];
}
/** Keeps the entries with the highest `rank`, so no list grows without an end. */
function keepTop(map, max, rank) {
  const rows = Object.entries(map);
  if (rows.length <= max) return map;
  return Object.fromEntries(rows.sort((a, b) => rank(b[1]) - rank(a[1])).slice(0, max));
}
const pushMax = (list, value, max) => {
  list.push(value);
  if (list.length > max) list.splice(0, list.length - max);
};
const percentile = (list, part) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0;
};
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

/** The same failure with other numbers, paths and ids is the same failure. */
const shapeOf = (text) =>
  String(text || "unknown error")
    .toLowerCase()
    .replace(/[a-z]:\\[^\s"']+|(?:\.{0,2}\/)[^\s"']+/g, "<path>")
    .replace(/0x[0-9a-f]+|\b[0-9a-f]{8,}\b|\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

const KINDS = [
  [
    "key",
    /\b(?:401|403)\b|unauthori[sz]ed|api key|forbidden|invalid token/i,
    "Check the key of that service on the Models or Connectors page.",
  ],
  [
    "limit",
    /\b429\b|rate.?limit|quota|too many requests/i,
    "The service asks for a pause. Try later or use another model.",
  ],
  [
    "network",
    /enotfound|econn|etimedout|network|fetch failed|socket|dns|offline/i,
    "The internet or that service was not reachable. Try again when it is.",
  ],
  [
    "slow",
    /time.?out|timed out|did not (?:finish|answer)/i,
    "It took too long. A smaller model or a shorter request helps.",
  ],
  [
    "memory",
    /out of memory|oom|enomem|cuda|vram/i,
    "The PC ran out of memory. Close a program or pick a smaller model.",
  ],
  ["disk", /enospc|disk full|no space/i, "The disk is full. Free some space first."],
  [
    "permission",
    /eacces|eperm|permission|access is denied|not allowed/i,
    "Windows or a FRIDAY rule did not allow it.",
  ],
  [
    "missing",
    /enoent|not found|no such file|missing|not installed/i,
    "Something it needs is not there. The Doctor page shows what.",
  ],
];
function kindOfError(text) {
  const hit = KINDS.find(([, words]) => words.test(String(text || "")));
  return hit
    ? { kind: hit[0], advice: hit[2] }
    : { kind: "other", advice: "The Logs page has the full story." };
}

function countError(state, payload) {
  const when = at(payload);
  dayRow(state, when).errors += 1;
  const shape = shapeOf(payload.error);
  const row = state.errors[shape] || {
    kind: kindOfError(payload.error).kind,
    first: when,
    count: 0,
    times: [],
  };
  row.count += 1;
  row.last = when;
  if (payload.secret) row.secret = true;
  pushMax(row.times, when, 10);
  state.errors[shape] = row;
  state.errors = keepTop(state.errors, 60, (one) => one.last);
}

/** What ran: a skill, a tool, a workflow, an agent or a module, with how the last five runs ended. */
function countRun(state, payload) {
  const id = clip(payload.id || payload.skillId || payload.name, 120);
  if (!id) return;
  const when = at(payload);
  const day = dayRow(state, when);
  day.runs += 1;
  if (payload.ok === false) day.runFails += 1;
  const key = payload.action ? `${id}#${clip(payload.action, 60)}` : id;
  const row = state.runs[key] || { runs: 0, fails: 0, ms: 0, last5: [] };
  row.runs += 1;
  row.ms += Number(payload.ms) || 0;
  row.at = when;
  if (payload.ok === false) {
    row.fails += 1;
    row.why = clip(payload.failure || "error", 40);
  }
  pushMax(row.last5, payload.ok === false ? 0 : 1, 5);
  state.runs[key] = row;
  state.runs = keepTop(state.runs, 200, (one) => one.at);
}
const isFailing = (row) => row.last5.length >= 3 && row.last5.filter((ok) => !ok).length >= 3;
const shortName = (id) => String(id).split("/").pop();

/* ----------------------------------------------------------- what came before */

/** Reads once what the old counting plugins had kept, and which of them the owner had switched off. */
function takeOver(ctx) {
  if (read(ctx, fresh).before || read(ctx, fresh).clearedAt) return;
  const before = { at: Date.now(), days: {}, from: [] };
  const take = (slug, name, use) => {
    const data = kit.oldJson(ctx, slug, name);
    if (data === null) return;
    use(data);
    if (!before.from.includes(slug)) before.from.push(slug);
  };
  take("daily-turn-log", "days.json", (days) => {
    for (const [day, row] of Object.entries(kit.plain(days) ? days : {}))
      if (/^\d{4}-\d{2}-\d{2}$/.test(day))
        before.days[day] = {
          turns: Number(row?.turns) || 0,
          failed: Number(row?.errors) || 0,
          ms: Number(row?.ms) || 0,
        };
  });
  take("weekly-review", "days.json", (days) => {
    for (const [day, row] of Object.entries(kit.plain(days) ? days : {}))
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && !before.days[day])
        before.days[day] = {
          turns: Number(row?.turns) || 0,
          failed: Number(row?.errors) || 0,
          ms: 0,
        };
  });
  take("activity-streak", "days.json", (days) => {
    before.usedDays = (Array.isArray(days) ? days : Object.keys(days || {}))
      .map(String)
      .slice(-120);
  });
  take("peak-hours", "hours.json", (hours) => {
    if (Array.isArray(hours)) before.hours = hours.slice(0, 24).map((n) => Number(n) || 0);
  });
  take("intent-mix", "intents.json", (intents) => {
    if (kit.plain(intents)) before.intents = intents;
  });
  take("skill-top-five", "counts.json", (counts) => {
    if (kit.plain(counts)) before.skills = counts;
  });
  take("idle-note-log", "notes.json", (notes) => {
    if (Array.isArray(notes)) before.notes = notes.slice(-20);
  });
  change(ctx, fresh, (state) => {
    if (state.before) return;
    state.before = before;
    state.notes = [...(before.notes || []), ...state.notes].slice(-20);
    state.hidden = Object.keys(SECTIONS).filter((name) =>
      SECTIONS[name].every((slug) => kit.wasOff(ctx, slug)),
    );
  });
}

/* ------------------------------------------------------------------- questions */

const rangeOf = (period, today) =>
  ({
    today: [today, today, "today"],
    yesterday: [addDays(today, -1), addDays(today, -1), "yesterday"],
    week: [addDays(today, -6), today, "the last 7 days"],
    month: [addDays(today, -29), today, "the last 30 days"],
    quarter: [addDays(today, -89), today, "the last 90 days"],
  })[period] || null;

function sumOf(state, from, to) {
  const sum = { ...emptyDay(), used: 0, old: 0 };
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const row = state.days[day];
    const before = state.before?.days?.[day];
    if (row) {
      for (const key of ["turns", "failed", "ms", "errors", "runs", "runFails", "idle", "found"])
        sum[key] += row[key] || 0;
      for (const [hour, n] of Object.entries(row.hours || {}))
        sum.hours[hour] = (sum.hours[hour] || 0) + n;
    } else if (before) {
      sum.turns += before.turns;
      sum.failed += before.failed;
      sum.ms += before.ms;
      sum.old += 1;
    }
    if (row?.turns || before?.turns) sum.used += 1;
  }
  return sum;
}
const busiestHour = (hours) => {
  const best = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
  return best ? `${String(best[0]).padStart(2, "0")}:00` : null;
};
/** Days in a row with at least one request, up to today (a day that has just begun does not break it). */
function dayStreak(state, today) {
  const old = new Set(state.before?.usedDays || []);
  const used = (day) =>
    (state.days[day]?.turns || state.before?.days?.[day]?.turns || 0) > 0 || old.has(day);
  let day = used(today) ? today : addDays(today, -1);
  let n = 0;
  while (used(day)) {
    n += 1;
    day = addDays(day, -1);
  }
  return n;
}

function overview(state, period, now) {
  const range = rangeOf(period, dayOf(now));
  if (!range) return fail("Say today, yesterday, week, month or quarter.");
  const [from, to, label] = range;
  const sum = sumOf(state, from, to);
  const streak = dayStreak(state, dayOf(now));
  const rate = sum.turns ? Math.round(((sum.turns - sum.failed) / sum.turns) * 100) : null;
  const hour = busiestHour(sum.hours);
  const parts = sum.turns
    ? [
        `${count(sum.turns, "request")} ${label}, ${rate}% of them worked`,
        ...(sum.ms ? [`about ${seconds(sum.ms / sum.turns)} each`] : []),
        ...(hour ? [`busiest around ${hour}`] : []),
        ...(sum.runs
          ? [`${count(sum.runs, "tool or skill run")}, ${sum.runFails} of them failed`]
          : []),
        ...(streak > 1 ? [`${streak} days in a row`] : []),
      ]
    : [`Nothing was asked ${label}`];
  return {
    ok: true,
    period,
    from,
    to,
    turns: sum.turns,
    failed: sum.failed,
    successPercent: rate,
    averageSeconds: sum.turns ? Math.round(sum.ms / sum.turns / 100) / 10 : null,
    medianSeconds: Math.round(percentile(state.speeds, 0.5) / 100) / 10,
    slowTenthSeconds: Math.round(percentile(state.speeds, 0.9) / 100) / 10,
    busiestHour: hour,
    runs: sum.runs,
    failedRuns: sum.runFails,
    daysUsed: sum.used,
    streakDays: streak,
    ...(sum.old
      ? { note: `${count(sum.old, "day")} of it comes from the older counters, which missed some.` }
      : {}),
    answer: `${parts.join(", ")}.`,
  };
}

function errorReport(state, days, limit, now) {
  const since = now - days * kit.DAY;
  const rows = Object.entries(state.errors)
    .filter(([, row]) => row.last >= since)
    .sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)
    .slice(0, limit)
    .map(([shape, row]) => ({
      what: shape,
      kind: row.kind,
      count: row.count,
      last: `${dayOf(row.last)} ${kit.clockOf(row.last)}`,
      advice:
        (KINDS.find(([kind]) => kind === row.kind) || [])[2] || "The Logs page has the full story.",
      ...(row.secret ? { keyTakenOut: true } : {}),
    }));
  return {
    ok: true,
    days,
    errors: rows,
    answer: rows.length
      ? rows.map((row) => `${row.count}× ${row.what}. ${row.advice}`).join("\n")
      : `No failure in the last ${count(days, "day")}.`,
  };
}

function healthReport(state, kind, limit) {
  const rows = Object.entries(state.runs)
    .filter(([id]) => !kind || id.startsWith(`${kind}/`))
    .map(([id, row]) => ({
      id,
      runs: row.runs,
      failed: row.fails,
      averageSeconds: Math.round(row.ms / row.runs / 100) / 10,
      failing: isFailing(row),
      ...(row.why ? { lastFailure: row.why } : {}),
    }));
  const failing = rows.filter((row) => row.failing).slice(0, limit);
  const most = [...rows].sort((a, b) => b.runs - a.runs).slice(0, limit);
  const slow = rows
    .filter((row) => row.runs >= 3 && row.averageSeconds >= 5)
    .sort((a, b) => b.averageSeconds - a.averageSeconds)
    .slice(0, limit);
  const names = (list, say) => list.map((row) => `${shortName(row.id)} (${say(row)})`).join(", ");
  return {
    ok: true,
    seen: rows.length,
    failing,
    mostUsed: most,
    slow,
    answer: rows.length
      ? [
          failing.length
            ? `Keeps failing: ${names(failing, (row) => row.lastFailure || "error")}.`
            : "Nothing keeps failing.",
          `Used most: ${names(most.slice(0, 5), (row) => `${row.runs}×`)}.`,
          ...(slow.length
            ? [`Slow: ${names(slow.slice(0, 3), (row) => `${row.averageSeconds} s`)}.`]
            : []),
        ].join(" ")
      : "Nothing has run since this was switched on.",
  };
}

function weekReview(state, weeksAgo, now) {
  const to = addDays(dayOf(now), -7 * weeksAgo);
  const from = addDays(to, -6);
  const sum = sumOf(state, from, to);
  const past = sumOf(state, addDays(from, -7), addDays(from, -1));
  if (!sum.turns && !sum.runs)
    return { ok: true, from, to, turns: 0, answer: `Nothing happened from ${from} to ${to}.` };
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1))
    days.push({ day, turns: state.days[day]?.turns ?? state.before?.days?.[day]?.turns ?? 0 });
  const best = [...days].sort((a, b) => b.turns - a.turns)[0];
  const change = past.turns ? Math.round(((sum.turns - past.turns) / past.turns) * 100) : null;
  const common = Object.entries(state.errors)
    .filter(([, row]) => dayOf(row.last) >= from && dayOf(row.last) <= to)
    .sort((a, b) => b[1].count - a[1].count)[0];
  return {
    ok: true,
    from,
    to,
    turns: sum.turns,
    failed: sum.failed,
    runs: sum.runs,
    failedRuns: sum.runFails,
    changePercent: change,
    busiestDay: best.day,
    days,
    ...(common ? { commonFailure: common[0] } : {}),
    answer: [
      `${count(sum.turns, "request")} on ${count(sum.used, "day")}`,
      change === null ? "" : ` (${change >= 0 ? "+" : ""}${change}% to the week before)`,
      `. Busiest: ${kit.niceDay(best.day)} with ${best.turns}.`,
      sum.failed || sum.runFails
        ? ` Failed: ${sum.failed} answers, ${sum.runFails} runs.`
        : " Nothing failed.",
      common ? ` Most common failure: ${common[0]}.` : "",
    ].join(""),
  };
}

/* --------------------------------------------------------------- card and news */

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const show = (name) => !state.hidden.includes(name);
  const today = overview(state, "today", now);
  const lastHour = Object.values(state.errors).reduce(
    (sum, row) => sum + row.times.filter((when) => now - when < HOUR && when <= now).length,
    0,
  );
  const failing = Object.entries(state.runs).filter(([, row]) => isFailing(row));
  const recent = state.outcomes;
  const rate = recent.length
    ? Math.round((recent.filter(Boolean).length / recent.length) * 100)
    : 100;
  const slow = percentile(state.speeds, 0.9);
  const warnings = [
    show("errors") && lastHour >= 5 && `${lastHour} failures in the last hour.`,
    show("errors") &&
      recent.length >= 10 &&
      rate < 80 &&
      `Only ${rate}% of the last ${recent.length} answers worked.`,
    show("health") &&
      failing.length &&
      `Keeps failing: ${failing
        .slice(0, 3)
        .map(([id]) => shortName(id))
        .join(", ")}.`,
    show("speed") &&
      state.speeds.length >= 5 &&
      slow > 30_000 &&
      `The slowest tenth of the answers takes over ${seconds(slow)}. A smaller local model is quicker.`,
  ].filter(Boolean);
  const actions = [
    ...(warnings.length ? [{ label: "What fails", command: "errors" }] : []),
    { label: "This week", command: "week_review" },
    { label: "Runs", command: "run_health" },
  ];
  await ctx.friday.card({
    level: warnings.length ? "warn" : today.turns ? "good" : "info",
    title: warnings.length ? "Something needs a look" : "How FRIDAY is doing",
    text: [...warnings, today.answer].join(" "),
    metrics: {
      Today: today.turns,
      Worked: today.successPercent === null ? "-" : `${today.successPercent}%`,
      "Typical answer": state.speeds.length ? seconds(percentile(state.speeds, 0.5)) : "-",
      "Days in a row": today.streakDays,
    },
    actions,
  });
}

/** The same failure three times in half an hour is one notice; the host keeps the same one quiet for six hours. */
async function warnRepeats(ctx, payloads) {
  const state = read(ctx, fresh);
  if (state.hidden.includes("errors") || ctx.settings.notices === false) return;
  for (const shape of new Set(payloads.map((one) => shapeOf(one.error)))) {
    const times = state.errors[shape]?.times || [];
    const last = times.at(-1);
    if (times.filter((when) => last - when <= 30 * MINUTE).length < 3) continue;
    const { advice } = kindOfError(shape);
    await ctx.friday.notify({
      key: `repeat:${shape}`,
      level: "warn",
      title: "The same thing keeps failing",
      body: `${clip(shape, 110)}. ${advice}`,
    });
  }
}

/* ---------------------------------------------------------------------- events */

const counting = (edit) => async (payload, ctx) => {
  takeOver(ctx);
  change(ctx, fresh, (state) => {
    for (const one of each(payload)) edit(state, one);
  });
  await showCard(ctx, at(payload));
  return { ok: true, counted: each(payload).length };
};

module.exports = {
  "on-app-start": async (payload, ctx) => {
    takeOver(ctx);
    change(ctx, fresh, (state) => {
      if (state.session) pushMax(state.sessions, { ...state.session, closed: false }, 60);
      state.session = { start: at(payload), turns: 0, failed: 0 };
    });
    await showCard(ctx, at(payload));
    return { ok: true };
  },
  "on-app-quit": (payload, ctx) => {
    change(ctx, fresh, (state) => {
      if (state.session)
        pushMax(state.sessions, { ...state.session, end: at(payload), closed: true }, 60);
      state.session = null;
    });
    return { ok: true };
  },
  "on-turn-start": (payload, ctx) => {
    change(ctx, fresh, (state) => {
      for (const one of each(payload)) {
        const intent = clip(one.intent || "chat", 60);
        state.intents[intent] = (state.intents[intent] || 0) + 1;
      }
      state.intents = keepTop(state.intents, 60, (n) => n);
    });
    return { ok: true };
  },
  "on-turn-complete": counting((state, one) => {
    const when = at(one);
    const ms = Math.max(0, Number(one.ms) || 0);
    const ok = one.ok !== false;
    const day = dayRow(state, when);
    const hour = new Date(when).getHours();
    day.turns += 1;
    day.ms += ms;
    day.hours[hour] = (day.hours[hour] || 0) + 1;
    if (!ok) day.failed += 1;
    if (ms) pushMax(state.speeds, ms, 200);
    pushMax(state.outcomes, ok ? 1 : 0, 50);
    if (ok && ms > (state.slowest?.ms || 0)) state.slowest = { ms, at: when };
    state.streak.now = ok ? state.streak.now + 1 : 0;
    state.streak.best = Math.max(state.streak.best, state.streak.now);
    state.session ||= { start: when, turns: 0, failed: 0 };
    state.session.turns += 1;
    if (!ok) state.session.failed += 1;
  }),
  "on-error": async (payload, ctx) => {
    await counting(countError)(payload, ctx);
    await warnRepeats(ctx, each(payload));
    return { ok: true, counted: each(payload).length };
  },
  "on-idle": (payload, ctx) => {
    change(ctx, fresh, (state) => {
      for (const one of each(payload)) {
        const day = dayRow(state, at(one));
        day.idle += 1;
        day.found += (Number(one.discovered) || 0) + (Number(one.researched) || 0);
        const note = clip(one.note, 240);
        if (note) pushMax(state.notes, { at: at(one), note }, 20);
      }
    });
    return { ok: true };
  },
  "on-skill-run": counting(countRun),
  "on-tool-run": counting(countRun),
  "on-workflow-run": counting(countRun),
  "on-agent-run": counting(countRun),
  "on-module-run": counting(countRun),
  "on-schedule": async (payload, ctx) => {
    if (payload.id !== "week") return { ok: true };
    const state = read(ctx, fresh);
    const week = weekReview(state, 0, at(payload));
    await showCard(ctx, at(payload));
    if (!week.turns || ctx.settings.weekly === false || state.hidden.includes("week"))
      return { ok: true, quiet: true };
    return ctx.friday.notify({
      key: `week:${week.to}`,
      title: "Your week with FRIDAY",
      body: week.answer,
    });
  },

  register(ctx) {
    const days = (args) => args.days ?? 7;
    ctx.tools.register("how_am_i_doing", ({ period = "today" }) => {
      takeOver(ctx);
      return overview(read(ctx, fresh), period, Date.now());
    });
    ctx.tools.register("errors", (args) =>
      errorReport(read(ctx, fresh), days(args), args.limit ?? 5, Date.now()),
    );
    ctx.tools.register("run_health", (args) =>
      healthReport(read(ctx, fresh), args.kind || "", args.limit ?? 5),
    );
    ctx.tools.register("week_review", (args) => {
      takeOver(ctx);
      return weekReview(read(ctx, fresh), args.weeks_ago ?? 0, Date.now());
    });
    ctx.tools.register("most_asked", (args) => {
      const state = read(ctx, fresh);
      const rows = Object.entries(state.intents)
        .sort((a, b) => b[1] - a[1])
        .slice(0, args.limit ?? 5)
        .map(([what, times]) => ({ what, times }));
      return {
        ok: true,
        asked: rows,
        answer: rows.length
          ? `You ask most for: ${rows.map((row) => `${row.what} (${row.times}×)`).join(", ")}.`
          : "Nothing was asked since this was switched on.",
      };
    });
    ctx.tools.register("sessions", (args) => {
      const state = read(ctx, fresh);
      const rows = state.sessions.slice(-(args.limit ?? 5)).reverse();
      const line = (row) =>
        `${dayOf(row.start)} ${kit.clockOf(row.start)}: ${count(row.turns, "request")}, ` +
        (row.end ? span(row.end - row.start) : "FRIDAY was not closed properly");
      return {
        ok: true,
        sessions: rows,
        notes: state.notes.slice(-3).map((note) => note.note),
        answer: rows.length ? rows.map(line).join("\n") : "No finished session is recorded yet.",
      };
    });
    ctx.ipc.register("show_section", ({ section, on = true }) => {
      if (!Object.hasOwn(SECTIONS, section))
        return fail(`The parts are ${Object.keys(SECTIONS).join(", ")}.`);
      change(ctx, fresh, (state) => {
        state.hidden = state.hidden.filter((name) => name !== section);
        if (!on) state.hidden.push(section);
      });
      return { ok: true, answer: `“${section}” is ${on ? "shown" : "left out"} from now on.` };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const state = fresh();
    for (const ok of [true, true, false]) {
      const day = dayRow(state, Date.UTC(2026, 0, 5, 12));
      day.turns += 1;
      if (!ok) day.failed += 1;
      countRun(state, {
        id: "tools/a/b",
        action: "c",
        ok: false,
        ms: 10,
        at: Date.UTC(2026, 0, 5, 12),
      });
    }
    const seen = overview(state, "today", Date.UTC(2026, 0, 5, 12));
    const ok =
      seen.turns === 3 && seen.successPercent === 67 && isFailing(state.runs["tools/a/b#c"]);
    return ok && shapeOf("Error 42 at C:\\x\\y.js") === shapeOf("Error 7 at C:\\z.js")
      ? { ok: true }
      : fail("The counters do not add up.");
  },
};
