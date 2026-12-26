"use strict";
/**
 * Screen-Time Ledger: hours for each program, site and project. The title of a window is looked at once, to see which
 * site or project it is, and is then forgotten: only names and minutes are written down, on this PC.
 */
const kit = require("./kit.cjs");
const { HOUR, MINUTE, addDays, at, change, clip, count, dayOf, each, fail, niceDay, read, span } =
  kit;

const KEEP_DAYS = 90;
/** Without another sign of him a window counts for this long at most. */
const LONGEST = 2 * HOUR;
const fresh = () => ({ now: null, here: true, days: {}, limits: {}, projects: {}, told: {} });

const BROWSER =
  /\b(?:google chrome|chrome|microsoft.? edge|edge|mozilla firefox|firefox|brave|opera|vivaldi|chromium|duckduckgo)\b/i;
const SITES = {
  YouTube: /youtube/i,
  WhatsApp: /whatsapp/i,
  Instagram: /instagram/i,
  Facebook: /facebook/i,
  "X (Twitter)": /\/ x$|twitter/i,
  Reddit: /reddit/i,
  LinkedIn: /linkedin/i,
  Netflix: /netflix/i,
  "Prime Video": /prime video/i,
  Hotstar: /hotstar/i,
  Gmail: /gmail/i,
  GitHub: /github/i,
  "Stack Overflow": /stack overflow/i,
  Google: /google search|google docs|google sheets|google drive/i,
  Telegram: /telegram/i,
  Amazon: /amazon/i,
  Flipkart: /flipkart/i,
};
const LEISURE = new Set([
  "YouTube",
  "Instagram",
  "Facebook",
  "X (Twitter)",
  "Reddit",
  "Netflix",
  "Prime Video",
  "Hotstar",
]);

/** What stands for a window in the ledger: the program and, in a browser, a known site. Never its title. */
function readWindow(one, projects) {
  const title = String(one.title || "");
  const parts = title
    .split(/\s[-–—|]\s/)
    .map((part) => part.trim())
    .filter(Boolean);
  const said = clip(one.app || parts.at(-1), 60).replace(/^\(\d+\)\s*/, "");
  const browser = BROWSER.exec(said) || BROWSER.exec(title);
  const app = browser
    ? browser[0].replace(/^./, (sign) => sign.toUpperCase())
    : parts.length > 1 || one.app !== title
      ? said
      : "Other";
  const site = browser
    ? Object.keys(SITES).find((name) => parts.some((part) => SITES[name].test(part))) || ""
    : "";
  const low = title.toLowerCase();
  const project =
    Object.keys(projects).find((name) => projects[name].some((word) => low.includes(word))) || "";
  return { name: site || app || "Other", project };
}

function dayRow(state, when) {
  const key = dayOf(when);
  if (!state.days[key]) {
    state.days[key] = { apps: {}, projects: {}, total: 0 };
    for (const old of Object.keys(state.days))
      if (old < addDays(key, -KEEP_DAYS)) delete state.days[old];
  }
  return state.days[key];
}
/** Writes the time of the window in front down up to this moment; time across midnight goes to both days. */
function settle(state, when) {
  const { now } = state;
  if (!now || !state.here) return;
  const until = Math.min(when, now.seen + LONGEST);
  let from = now.since;
  while (from < until) {
    const midnight = new Date(from).setHours(24, 0, 0, 0);
    const stop = Math.min(until, midnight);
    const row = dayRow(state, from);
    const ms = stop - from;
    row.total += ms;
    row.apps[now.name] = (row.apps[now.name] || 0) + ms;
    if (now.project) row.projects[now.project] = (row.projects[now.project] || 0) + ms;
    from = stop;
  }
  now.since = Math.max(now.since, when);
}
const leave = (state, when) => {
  settle(state, when);
  state.here = false;
};
const come = (state, when) => {
  state.here = true;
  if (state.now) Object.assign(state.now, { since: when, seen: when });
};
const top = (map, n) =>
  Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);
const bar = (part, whole) => "▬".repeat(Math.max(1, Math.round((part / Math.max(1, whole)) * 12)));

function sumOf(state, from, to) {
  const sum = { apps: {}, projects: {}, total: 0, days: [] };
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const row = state.days[day];
    sum.days.push({ day, minutes: Math.round((row?.total || 0) / MINUTE) });
    if (!row) continue;
    sum.total += row.total;
    for (const kind of ["apps", "projects"])
      for (const [name, ms] of Object.entries(row[kind]))
        sum[kind][name] = (sum[kind][name] || 0) + ms;
  }
  return sum;
}

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const row = state.days[dayOf(now)] || { apps: {}, total: 0 };
  const over = Object.entries(state.limits).filter(
    ([name, minutes]) => (row.apps[name] || 0) >= minutes * MINUTE,
  );
  await ctx.friday.card({
    level: over.length ? "warn" : "info",
    title: over.length
      ? `${over[0][0]} is past its limit`
      : `${span(row.total)} on the screen today`,
    text:
      top(row.apps, 4)
        .map(([name, ms]) => `${name} ${span(ms)}`)
        .join(", ") || "Nothing is counted yet today.",
    metrics: Object.fromEntries(top(row.apps, 5).map(([name, ms]) => [name, span(ms)])),
    actions: [
      { label: "This week", command: "screen_week" },
      { label: "Today", command: "screen_time" },
    ],
  });
}

async function watchLimits(ctx, now) {
  const today = dayOf(now);
  const over = change(ctx, fresh, (state) => {
    const row = state.days[today];
    const hit = Object.entries(state.limits).find(
      ([name, minutes]) => state.told[name] !== today && (row?.apps[name] || 0) >= minutes * MINUTE,
    );
    if (!hit) return null;
    state.told[hit[0]] = today;
    return { name: hit[0], minutes: hit[1] };
  });
  if (over && ctx.settings.notices !== false)
    await ctx.friday.notify({
      key: `limit:${over.name}:${today}`,
      level: "warn",
      title: `${over.name}: ${over.minutes} minutes are up`,
      body: "That was the limit you set for today.",
    });
}

const mark = (edit) => async (payload, ctx) => {
  const now = at(payload);
  change(ctx, fresh, (state) => {
    for (const one of each(payload)) edit(state, one, at(one));
  });
  await watchLimits(ctx, now);
  await showCard(ctx, now);
  return { ok: true };
};

module.exports = {
  "on-window": mark((state, one, when) => {
    if (state.now && when < state.now.seen) return;
    settle(state, when);
    state.here = true;
    state.now = { ...readWindow(one, state.projects), since: when, seen: when };
  }),
  "on-away": mark((state, _one, when) => leave(state, when)),
  "on-lock": mark((state, _one, when) => leave(state, when)),
  "on-return": mark((state, _one, when) => come(state, when)),
  "on-unlock": mark((state, _one, when) => come(state, when)),
  "on-power": mark((state, one, when) => {
    if (one.state === "suspend") leave(state, when);
    if (one.state === "resume") come(state, when);
  }),
  "on-app-start": mark((state) => {
    // What was open when FRIDAY closed says nothing about the time since then.
    state.now = null;
    state.here = true;
  }),
  "on-app-quit": (payload, ctx) => {
    change(ctx, fresh, (state) => {
      settle(state, at(payload));
      state.now = null;
    });
    return { ok: true };
  },
  "on-schedule": mark((state, _one, when) => settle(state, when)),

  register(ctx) {
    /** Up to this second, without writing it: a question never changes the ledger. */
    const current = () => {
      const state = read(ctx, fresh);
      settle(state, Date.now());
      return state;
    };
    const known = (state, name) => {
      const low = String(name || "")
        .toLowerCase()
        .trim();
      const all = new Set([
        ...Object.keys(SITES),
        ...Object.keys(state.limits),
        ...Object.values(state.days).flatMap((row) => Object.keys(row.apps)),
      ]);
      return (
        [...all].find((one) => one.toLowerCase() === low) ||
        [...all].find((one) => one.toLowerCase().includes(low)) ||
        clip(name, 60)
      );
    };
    ctx.tools.register("screen_time", ({ day = "today" }) => {
      const now = Date.now();
      const key = kit.readDay(day, now, { past: true });
      if (!key) return fail(`“${clip(day, 40)}” is no day I can read.`);
      const row = current().days[key];
      if (!row)
        return {
          ok: true,
          day: key,
          minutes: 0,
          answer: `Nothing is counted for ${niceDay(key)}.`,
        };
      return {
        ok: true,
        day: key,
        minutes: Math.round(row.total / MINUTE),
        programs: top(row.apps, 12).map(([name, ms]) => ({
          name,
          minutes: Math.round(ms / MINUTE),
        })),
        projects: top(row.projects, 8).map(([name, ms]) => ({
          name,
          minutes: Math.round(ms / MINUTE),
        })),
        answer: `${niceDay(key)}: ${span(row.total)}.\n${top(row.apps, 6)
          .map(([name, ms]) => `${bar(ms, row.total)} ${name} ${span(ms)}`)
          .join("\n")}`,
      };
    });
    ctx.tools.register("screen_week", ({ weeks_ago: ago = 0 }) => {
      const state = current();
      const to = addDays(dayOf(Date.now()), -7 * ago);
      const week = sumOf(state, addDays(to, -6), to);
      const past = sumOf(state, addDays(to, -13), addDays(to, -7));
      const used = week.days.filter((row) => row.minutes > 0).length;
      if (!used) return { ok: true, days: week.days, answer: "Nothing is counted for that week." };
      const most = Math.max(...week.days.map((row) => row.minutes));
      const leisure = Object.entries(week.apps)
        .filter(([name]) => LEISURE.has(name))
        .reduce((sum, [, ms]) => sum + ms, 0);
      const step = past.total ? Math.round(((week.total - past.total) / past.total) * 100) : null;
      return {
        ok: true,
        days: week.days,
        programs: top(week.apps, 12).map(([name, ms]) => ({
          name,
          minutes: Math.round(ms / MINUTE),
        })),
        projects: top(week.projects, 8).map(([name, ms]) => ({
          name,
          minutes: Math.round(ms / MINUTE),
        })),
        averageMinutes: Math.round(week.total / used / MINUTE),
        changePercent: step,
        leisurePercent: Math.round((leisure / week.total) * 100),
        answer: [
          `${span(week.total)} in ${count(used, "day")}, ${span(week.total / used)} a day${step === null ? "" : ` (${step >= 0 ? "+" : ""}${step}% to the week before)`}.`,
          ...week.days.map(
            (row) =>
              `${niceDay(row.day)} ${row.minutes ? `${bar(row.minutes, most)} ${span(row.minutes * MINUTE)}` : "-"}`,
          ),
          `Most: ${top(week.apps, 4)
            .map(([name, ms]) => `${name} ${span(ms)}`)
            .join(", ")}.`,
        ].join("\n"),
      };
    });
    ctx.tools.register("time_on", ({ name, days = 7 }) => {
      const state = current();
      const to = dayOf(Date.now());
      const sum = sumOf(state, addDays(to, 1 - days), to);
      const project = Object.keys(state.projects).find(
        (one) => one.toLowerCase() === String(name).toLowerCase().trim(),
      );
      const key = project || known(state, name);
      const ms = (project ? sum.projects[key] : sum.apps[key]) || 0;
      return {
        ok: true,
        name: key,
        minutes: Math.round(ms / MINUTE),
        days,
        answer: ms
          ? `${key}: ${span(ms)} in ${count(days, "day")}, ${span(ms / days)} a day.`
          : `No time on ${key} in the last ${count(days, "day")}.`,
      };
    });
    ctx.tools.register("screen_limit", ({ name, minutes }) => {
      const key = change(ctx, fresh, (state) => {
        const one = known(state, name);
        delete state.told[one];
        if (minutes) state.limits[one] = minutes;
        else delete state.limits[one];
        return one;
      });
      return {
        ok: true,
        name: key,
        minutes,
        answer: minutes
          ? `I tell you when ${key} reaches ${count(minutes, "minute")} in a day. I do not close it.`
          : `${key} has no limit any more.`,
      };
    });
    ctx.tools.register("screen_project", ({ name, words = "", remove = false }) => {
      const title = clip(name, 60);
      const list = words
        .split(",")
        .map((word) => clip(word, 60).toLowerCase())
        .filter((word) => word.length > 1);
      if (!remove && !list.length)
        return fail("Say which words in a window title belong to this project.");
      change(ctx, fresh, (state) => {
        delete state.projects[title];
        if (!remove) state.projects[title] = list.slice(0, 20);
      });
      return {
        ok: true,
        answer: remove
          ? `“${title}” is no longer counted.`
          : `Windows with ${list.join(", ")} count for “${title}” from now on.`,
      };
    });
    ctx.tools.register("screen_rules", () => {
      const { limits, projects } = read(ctx, fresh);
      const rows = [
        ...Object.entries(limits).map(([name, minutes]) => `${name}: ${minutes} min a day`),
        ...Object.entries(projects).map(([name, words]) => `Project ${name}: ${words.join(", ")}`),
      ];
      return {
        ok: true,
        limits,
        projects,
        answer: rows.join("\n") || "No limit and no project is set.",
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const state = fresh();
    const start = new Date(2026, 0, 5, 23, 30).getTime();
    state.now = {
      ...readWindow(
        { title: "Rent agreement secret - YouTube - Google Chrome", app: "Google Chrome" },
        {},
      ),
      since: start,
      seen: start,
    };
    settle(state, start + HOUR);
    const [a, b] = [state.days["2026-01-05"], state.days["2026-01-06"]];
    return a?.apps.YouTube === 30 * MINUTE &&
      b?.total === 30 * MINUTE &&
      !JSON.stringify(state).includes("secret")
      ? { ok: true }
      : fail("The time across midnight is counted wrong.");
  },
};
