"use strict";
/**
 * FRIDAY · what the built-in daily helpers have in common: their saved state, their dates and words, a tool call that
 * gives up in time, and "export my data" and "clear my data".
 *
 * A plugin folder is complete on its own (it can be copied, exported and changed), so every helper carries this same
 * file; core/__tests__/plugins-daily-helpers.test.ts keeps the copies equal.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STATE = "state.json";

const plain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const kindOf = (value) => (Array.isArray(value) ? "list" : value === null ? "none" : typeof value);

/* ------------------------------------------------------------- saved state */

function readJson(ctx, name, fallback) {
  try {
    return JSON.parse(ctx.fs.readFile(name)) ?? fallback;
  } catch {
    return fallback;
  }
}

/** The saved state over a fresh one. A field of another kind than today's code expects is left out, never trusted. */
function read(ctx, fresh) {
  const state = fresh();
  const saved = readJson(ctx, STATE, {});
  if (plain(saved))
    for (const [key, value] of Object.entries(saved))
      if (!(key in state) || state[key] === null || kindOf(state[key]) === kindOf(value))
        state[key] = value;
  return state;
}

/** One change of the state. It never waits in between, so an event and a command cannot overwrite each other. */
function change(ctx, fresh, edit) {
  const state = read(ctx, fresh);
  const answer = edit(state);
  ctx.fs.writeFile(STATE, JSON.stringify(state));
  return answer;
}

/** A file an older plugin left in its data folder, or null. Reading it needs "fs.read"; it is never changed. */
function oldJson(ctx, slug, name) {
  try {
    return JSON.parse(ctx.workspace.readFile(`plugins/data/${slug}/${name}`, 262_144).text);
  } catch {
    return null;
  }
}

/** Had the owner switched this older plugin off himself? */
function wasOff(ctx, slug) {
  try {
    const record = JSON.parse(ctx.workspace.readFile("config/capabilities.json", 262_144).text);
    const id = `plugins/installed/${slug}`;
    return (record[id] ?? record.prunedToggles?.[id]) === false;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ events */

/** Every event of a batch, in order. */
const each = (payload) => (payload?.batch?.length ? payload.batch : [payload || {}]);
const at = (payload) => (Number(payload?.at) > 0 ? Number(payload.at) : Date.now());

/* ---------------------------------------------------------- dates and words */

const two = (n) => String(n).padStart(2, "0");
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const clockOf = (ms) => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`;
/** A calendar day in steps of days; noon keeps a clock change out of it. */
const noon = (day) => {
  const [y, m, d] = String(day).split("-").map(Number);
  return new Date(y, m - 1, d, 12);
};
const addDays = (day, n) => {
  const d = noon(day);
  d.setDate(d.getDate() + n);
  return dayOf(d.getTime());
};
const daysBetween = (from, to) => Math.round((noon(to) - noon(from)) / DAY);
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const DAY_WORDS = [
  [/^(?:today|tonight|aaj|आज)$/u, 0],
  [/^(?:tomorrow|yesterday|kal|कल)$/u, 1],
  [/^(?:parso|parson|day after tomorrow|day before yesterday|परसों)$/u, 2],
];
const WEEK_WORDS = [
  /^(?:sun|ravivar|रविवार|itwar|इतवार)/u,
  /^(?:mon|somvar|सोमवार)/u,
  /^(?:tue|mangal|मंगल)/u,
  /^(?:wed|budh|बुध)/u,
  /^(?:thu|guru|गुरु|veervar|वीरवार)/u,
  /^(?:fri|shukra|शुक्र)/u,
  /^(?:sat|shani|शनि)/u,
];
/** The calendar day these parts name, or "": 31 February is no day. */
const realDay = (y, m, d) => {
  const day = new Date(y, m - 1, d, 12);
  return day.getMonth() === m - 1 && day.getDate() === d ? dayOf(day.getTime()) : "";
};
/**
 * A day in the owner's words as "YYYY-MM-DD", or "": 2027-01-05, 5/1/2027 (day first), 5 Jan, today, kal, parso,
 * Monday, "5 tarikh". A day without a year is the next one, or with `past` the last one.
 */
function readDay(value, now, { past = false } = {}) {
  const text = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(?:on|by|next|this|last)\s+(?!week|month)/, "")
    .replace(/(\d)(?:st|nd|rd|th)\b/, "$1");
  const today = dayOf(now);
  if (!text) return "";
  const word = DAY_WORDS.find(([rule]) => rule.test(text));
  if (word) return addDays(today, text === "yesterday" || past ? -word[1] : word[1]);
  if (text === "next week") return addDays(today, 7);
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (hit) return realDay(Number(hit[1]), Number(hit[2]), Number(hit[3]));
  hit = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (hit) return realDay((Number(hit[3]) % 2000) + 2000, Number(hit[2]), Number(hit[1]));
  const near = (make) => {
    const year = noon(today).getFullYear();
    const all = [year - 1, year, year + 1].map(make).filter(Boolean);
    return (
      (past ? all.filter((day) => day <= today).at(-1) : all.find((day) => day >= today)) || ""
    );
  };
  const month = (name) => MONTHS.findIndex((one) => name.startsWith(one.toLowerCase())) + 1;
  hit = /^(\d{1,2})[\s-]*([a-z]{3,9})\.?,?[\s-]*(\d{2,4})?$/.exec(text) || null;
  const turned = hit ? null : /^([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(text);
  const [d, name, y] = hit
    ? [hit[1], hit[2], hit[3]]
    : turned
      ? [turned[2], turned[1], turned[3]]
      : [];
  if (name && month(name))
    return y
      ? realDay((Number(y) % 2000) + 2000, month(name), Number(d))
      : near((year) => realDay(year, month(name), Number(d)));
  hit = /^(\d{1,2})[/-](\d{1,2})$/.exec(text);
  if (hit) return near((year) => realDay(year, Number(hit[2]), Number(hit[1])));
  hit = /^(\d{1,2})(?:\s*(?:tarikh|tareekh|तारीख))?$/u.exec(text);
  if (hit) {
    for (let step = 0; step < 62; step += 1) {
      const day = addDays(today, past ? -step : step);
      if (Number(day.slice(8)) === Number(hit[1])) return day;
    }
    return "";
  }
  const week = WEEK_WORDS.findIndex((rule) => rule.test(text));
  if (week < 0) return "";
  for (let step = past ? 0 : 1; step <= 7; step += 1) {
    const day = addDays(today, past ? -step : step);
    if (noon(day).getDay() === week) return day;
  }
  return "";
}
const niceDay = (day) => {
  const d = noon(day);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
};
const span = (ms) => {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
};
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (value, max) => {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};
const rupees = (n) =>
  `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2 })}`;
/** "08:30", "8", "8 pm" as "HH:MM", or "". */
function readClock(value) {
  const hit = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(String(value ?? "").trim());
  if (!hit) return "";
  const half = (hit[3] || "").toLowerCase();
  const hour = half ? (Number(hit[1]) % 12) + (half === "pm" ? 12 : 0) : Number(hit[1]);
  const minute = Number(hit[2] || 0);
  return hour < 24 && minute < 60 ? `${two(hour)}:${two(minute)}` : "";
}

/* ----------------------------------------------------------------- answers */

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/**
 * One tool call: `{ ok, value }` or `{ ok: false, error, … }` with the tool's own reason. `ms` ends the wait for a tool
 * that does not answer; 0 waits as long as the owner needs for his yes.
 */
async function ask(ctx, id, args = {}, ms = 20_000) {
  let timer = null;
  const work = Promise.resolve()
    .then(() => ctx.friday.tool(id, args))
    .catch((error) => fail(String(error?.message || error)));
  const got = ms
    ? await Promise.race([
        work,
        new Promise((resolve) => {
          const late = fail("It did not answer in time.", { offline: true, slow: true });
          timer = setTimeout(resolve, ms, late);
        }),
      ])
    : await work;
  clearTimeout(timer);
  if (!plain(got)) return fail("The tool gave no answer.", { offline: true });
  const value = plain(got.value) ? got.value : { value: got.value };
  if (got.ok && value.ok !== false) return { ok: true, value };
  const why = got.ok ? value : got;
  const flags = {};
  for (const key of ["offline", "needsOwner", "needsInstall", "unsupported", "denied", "halted"])
    if (why[key]) flags[key] = true;
  if (why.dryRun) flags.dryRun = true;
  if (got.slow) flags.slow = true;
  return fail(clip(why.error || "The tool did not work.", 300), flags);
}

/** The times a plugin wants, set again only when a setting changed them. `times` is `{ id: { at, days? } }`. */
async function keepTimes(ctx, fresh, times) {
  const wanted = JSON.stringify(times);
  if (read(ctx, fresh).times === wanted) return;
  for (const [id, time] of Object.entries(times)) {
    const set = await ctx.friday.schedule.set({ id, ...time });
    if (set?.ok === false) return;
  }
  change(ctx, fresh, (state) => {
    state.times = wanted;
  });
}

/** "Export my data" and "clear my data", the same in every helper. */
function dataDoors(ctx, fresh, { files = [], onClear } = {}) {
  const slug = String(ctx.id).split("/").pop();
  ctx.ipc.register("export_data", () => {
    const name = `export-${dayOf(Date.now())}.json`;
    const more = files.filter((file) => readJson(ctx, file, null) !== null);
    const data = {
      plugin: ctx.manifest.name,
      exportedAt: new Date().toISOString(),
      data: read(ctx, fresh),
      ...Object.fromEntries(more.map((file) => [file, readJson(ctx, file, null)])),
    };
    const body = JSON.stringify(data, null, 2);
    ctx.fs.writeFile(name, body);
    const file = `plugins/data/${slug}/${name}`;
    return { ok: true, file, bytes: Buffer.byteLength(body), answer: `Saved as ${file}.` };
  });
  ctx.ipc.register("clear_data", async () => {
    const own = await ctx.friday.schedule.list();
    const declared = new Set((ctx.manifest.schedule || []).map((time) => time.id));
    for (const time of own?.items || [])
      if (!declared.has(time.id)) await ctx.friday.schedule.cancel(time.id);
    if (onClear) await onClear();
    for (const file of files) ctx.fs.writeFile(file, "null");
    ctx.fs.writeFile(STATE, JSON.stringify({ ...fresh(), clearedAt: Date.now() }));
    await ctx.friday.card(null);
    return { ok: true, answer: `Everything “${ctx.manifest.name}” had saved is gone.` };
  });
}

module.exports = {
  MINUTE,
  HOUR,
  DAY,
  WEEKDAYS,
  MONTHS,
  addDays,
  ask,
  at,
  change,
  clip,
  clockOf,
  count,
  dataDoors,
  dayOf,
  daysBetween,
  each,
  fail,
  keepTimes,
  niceDay,
  noon,
  oldJson,
  plain,
  read,
  readClock,
  readDay,
  readJson,
  rupees,
  span,
  two,
  wasOff,
};
