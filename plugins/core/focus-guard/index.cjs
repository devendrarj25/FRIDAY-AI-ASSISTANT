"use strict";
/**
 * Focus Guard: "25 minutes thesis". It sees which window is in front, says so once when something pulls the owner away,
 * and gives a score at the end. It never closes or hides a program. Of a window it keeps only the program, no title.
 */
const kit = require("./kit.cjs");
const { MINUTE, addDays, ask, at, change, clip, clockOf, count, dayOf, each, fail, read, span } =
  kit;

const SETUP = "tools/applications/work-setups#launch_setup";
const KEEP = 200;
const PULLS = {
  YouTube: /youtube/i,
  Instagram: /instagram/i,
  Facebook: /facebook/i,
  "X (Twitter)": /\btwitter\b|\/ x\b|\bx\.com\b/i,
  Reddit: /reddit/i,
  Netflix: /netflix/i,
  "Prime Video": /prime video/i,
  Hotstar: /hotstar/i,
  JioCinema: /jio ?cinema/i,
  WhatsApp: /whatsapp/i,
  Telegram: /telegram/i,
  Snapchat: /snapchat/i,
  Games: /\bsteam\b|epic games|\bbgmi\b|minecraft|roblox|\bvalorant\b|free fire/i,
  Shopping: /\bamazon\.|flipkart|myntra|meesho/i,
  "Sports scores": /cricbuzz|cricinfo/i,
};
const fresh = () => ({ now: null, past: [] });

const wordsOf = (value) =>
  (Array.isArray(value) ? value : String(value || "").split(","))
    .map((word) => clip(word, 60).toLowerCase())
    .filter((word) => word.length > 1);
/** The name of what pulls away in this window, or "". What the owner allowed for this session never does. */
function pullOf(window, session, settings) {
  const text = `${window.title || ""} ${window.app || ""}`;
  const low = text.toLowerCase();
  if (session.allow.some((word) => low.includes(word))) return "";
  const own = [...session.block, ...wordsOf(settings.distractions)].find((word) =>
    low.includes(word),
  );
  if (own) return own.slice(0, 1).toUpperCase() + own.slice(1);
  return Object.keys(PULLS).find((name) => PULLS[name].test(text)) || "";
}

/** Adds the time since the last sign to what he was doing. */
function settle(session, when) {
  const until = Math.min(when, session.until);
  const ms = Math.max(0, until - session.since);
  if (session.state === "away") session.awayMs += ms;
  else if (session.pull) {
    session.pulledMs += ms;
    const row = (session.pulls[session.pull] ||= { times: 0, ms: 0 });
    row.ms += ms;
  } else session.focusMs += ms;
  session.since = Math.max(session.since, until);
}
const scoreOf = (session) => {
  const all = session.focusMs + session.pulledMs + session.awayMs;
  return all > 0 ? Math.round((session.focusMs / all) * 100) : 0;
};
const pullsText = (session) =>
  Object.entries(session.pulls)
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 3)
    .map(([name, row]) => `${name} ${row.times}×`)
    .join(", ");

function finish(state, when, how) {
  const session = state.now;
  settle(session, when);
  const done = {
    day: dayOf(session.start),
    start: session.start,
    end: Math.min(when, session.until),
    goal: session.goal,
    planned: session.minutes,
    focusMs: session.focusMs,
    pulledMs: session.pulledMs,
    awayMs: session.awayMs,
    pulls: session.pulls,
    score: scoreOf(session),
    how,
  };
  state.past = [...state.past, done].slice(-KEEP);
  state.now = null;
  return done;
}
const resultText = (done) =>
  `${span(done.focusMs)} focused${done.goal ? ` on ${done.goal}` : ""}, score ${done.score}. ` +
  (Object.keys(done.pulls).length
    ? `Pulled away by ${pullsText(done)}.`
    : "Nothing pulled you away.");

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const session = state.now;
  if (session) {
    const left = Math.max(0, session.until - now);
    return ctx.friday.card({
      level: session.pull ? "warn" : "good",
      title: session.pull
        ? `${session.pull} pulled you away`
        : `Focus${session.goal ? `: ${session.goal}` : ""}`,
      text: `Until ${clockOf(session.until)}, ${span(left)} left.`,
      metrics: {
        Score: scoreOf(session),
        "Pulled away": Object.values(session.pulls).reduce((n, row) => n + row.times, 0),
      },
      actions: [
        { label: "5 minutes off", command: "snooze_focus", args: { minutes: 5 } },
        { label: "10 more", command: "extend_focus", args: { minutes: 10 } },
        { label: "Stop", command: "stop_focus" },
      ],
    });
  }
  const today = state.past.filter((one) => one.day === dayOf(now));
  return ctx.friday.card({
    level: "info",
    title: "Focus",
    text: today.length
      ? `${span(today.reduce((sum, one) => sum + one.focusMs, 0))} focused today in ${count(today.length, "session")}. Last: ${resultText(today.at(-1))}`
      : "No focus session today.",
    actions: [
      { label: "25 minutes", command: "start_focus", args: { minutes: 25 } },
      { label: "50 minutes", command: "start_focus", args: { minutes: 50 } },
      { label: "Report", command: "focus_report" },
    ],
  });
}

async function end(ctx, when, how) {
  const done = change(ctx, fresh, (state) => (state.now ? finish(state, when, how) : null));
  if (!done) return null;
  await ctx.friday.schedule.cancel("end");
  await showCard(ctx, when);
  return done;
}
/** Has the time run out without the alarm (FRIDAY was closed, the PC slept)? Then it ends now, at its planned time. */
async function endIfOver(ctx, now) {
  const { now: session } = read(ctx, fresh);
  if (!session || now < session.until) return false;
  const done = await end(ctx, session.until, "time");
  if (done)
    await ctx.friday.notify({
      key: `end:${done.start}`,
      title: `${done.planned} minutes done`,
      body: resultText(done),
    });
  return true;
}

module.exports = {
  "on-window": async (payload, ctx) => {
    const now = at(payload);
    if (!read(ctx, fresh).now) return { ok: true, idle: true };
    if (await endIfOver(ctx, now)) return { ok: true, ended: true };
    const news = change(ctx, fresh, (state) => {
      const session = state.now;
      if (!session) return null;
      let name = null;
      for (const one of each(payload)) {
        const when = at(one);
        if (when < session.since) continue;
        settle(session, when);
        session.state = "here";
        const pull = pullOf(one, session, ctx.settings);
        if (pull && pull !== session.pull && when >= session.quietUntil) {
          (session.pulls[pull] ||= { times: 0, ms: 0 }).times += 1;
          name = pull;
        }
        session.pull = when >= session.quietUntil ? pull : "";
      }
      // It is news only when it is still in front.
      return name && session.pull === name ? { name, session } : null;
    });
    await showCard(ctx, now);
    if (news && ctx.settings.notices !== false)
      await ctx.friday.notify({
        key: `pull:${news.session.start}:${news.name}`,
        level: "warn",
        title: `${news.name} pulled you away`,
        body: `${span(news.session.until - now)} left${news.session.goal ? ` for ${news.session.goal}` : ""}. Say “5 minutes off” if it is a break.`,
      });
    return { ok: true, pulled: news?.name || null };
  },
  "on-away": (payload, ctx) => {
    change(ctx, fresh, ({ now: session }) => {
      if (!session) return;
      settle(session, at(payload));
      session.state = "away";
    });
    return { ok: true };
  },
  "on-return": async (payload, ctx) => {
    if (await endIfOver(ctx, at(payload))) return { ok: true, ended: true };
    change(ctx, fresh, ({ now: session }) => {
      if (!session) return;
      settle(session, at(payload));
      session.state = "here";
      session.pull = "";
    });
    return { ok: true };
  },
  "on-app-start": async (payload, ctx) => {
    await endIfOver(ctx, at(payload));
    await showCard(ctx, at(payload));
    return { ok: true };
  },
  "on-schedule": async (payload, ctx) => {
    if (payload.id === "end")
      await endIfOver(ctx, Math.max(at(payload), Number(payload.dueAt) || 0));
    return { ok: true };
  },

  register(ctx) {
    ctx.tools.register(
      "start_focus",
      async ({ minutes, goal = "", allow = [], block = [], setup = "" }) => {
        const now = Date.now();
        await endIfOver(ctx, now);
        const running = read(ctx, fresh).now;
        if (running)
          return fail(
            `A focus session runs until ${clockOf(running.until)}. Stop it first, or add minutes to it.`,
            { busy: true },
          );
        const length = minutes || Number(ctx.settings.minutes) || 25;
        const until = now + length * MINUTE;
        const set = await ctx.friday.schedule.set({ id: "end", once: until });
        if (set?.ok === false) return fail(set.error);
        let opened = null;
        if (setup) opened = await ask(ctx, SETUP, { name: setup }, 0);
        change(ctx, fresh, (state) => {
          state.now = {
            start: now,
            since: now,
            until,
            minutes: length,
            goal: clip(goal, 80),
            allow: wordsOf(allow),
            block: wordsOf(block),
            focusMs: 0,
            pulledMs: 0,
            awayMs: 0,
            pull: "",
            pulls: {},
            quietUntil: 0,
            state: "here",
          };
        });
        await showCard(ctx, now);
        return {
          ok: true,
          until,
          ...(opened && !opened.ok
            ? { setup: `The setup “${setup}” was not opened: ${opened.error}` }
            : {}),
          answer: `Focus${goal ? ` on ${clip(goal, 80)}` : ""} until ${clockOf(until)}.${opened && !opened.ok ? ` The setup was not opened: ${opened.error}` : ""}`,
        };
      },
    );
    ctx.tools.register("stop_focus", async () => {
      const done = await end(ctx, Date.now(), "stopped");
      return done
        ? { ok: true, score: done.score, answer: resultText(done) }
        : { ok: true, answer: "No focus session is running." };
    });
    const longer = (edit, say) => async (args) => {
      const session = change(ctx, fresh, (state) => {
        if (!state.now || state.now.until <= Date.now()) return null;
        edit(state.now, args);
        return state.now;
      });
      if (!session) return { ok: true, running: false, answer: "No focus session is running." };
      await ctx.friday.schedule.set({ id: "end", once: session.until });
      await showCard(ctx, Date.now());
      return { ok: true, until: session.until, answer: say(session, args) };
    };
    ctx.tools.register(
      "extend_focus",
      longer(
        (session, { minutes = 10 }) => {
          session.until += minutes * MINUTE;
          session.minutes += minutes;
        },
        (session) => `Focus runs until ${clockOf(session.until)} now.`,
      ),
    );
    ctx.tools.register(
      "snooze_focus",
      longer(
        (session, { minutes = 5 }) => {
          settle(session, Date.now());
          session.quietUntil = Date.now() + minutes * MINUTE;
          session.pull = "";
        },
        (session, { minutes = 5 }) =>
          `Fine, ${count(minutes, "minute")} off. The session runs until ${clockOf(session.until)}.`,
      ),
    );
    ctx.tools.register("focus_status", () => {
      const session = read(ctx, fresh).now;
      const now = Date.now();
      if (!session || session.until <= now)
        return { ok: true, running: false, answer: "No focus session is running." };
      settle(session, now);
      return {
        ok: true,
        running: true,
        goal: session.goal,
        minutesLeft: Math.ceil((session.until - now) / MINUTE),
        score: scoreOf(session),
        answer: `${span(session.until - now)} left${session.goal ? ` for ${session.goal}` : ""}, score ${scoreOf(session)}.`,
      };
    });
    ctx.tools.register("focus_report", ({ days = 7 }) => {
      const from = addDays(dayOf(Date.now()), 1 - days);
      const rows = read(ctx, fresh).past.filter((one) => one.day >= from);
      if (!rows.length)
        return {
          ok: true,
          sessions: [],
          answer: `No focus session in the last ${count(days, "day")}.`,
        };
      const focus = rows.reduce((sum, one) => sum + one.focusMs, 0);
      const pulls = {};
      for (const one of rows)
        for (const [name, row] of Object.entries(one.pulls)) {
          pulls[name] ||= { times: 0, ms: 0 };
          pulls[name].times += row.times;
          pulls[name].ms += row.ms;
        }
      const score = Math.round(rows.reduce((sum, one) => sum + one.score, 0) / rows.length);
      return {
        ok: true,
        sessions: rows.slice(-30).map((one) => ({
          day: one.day,
          goal: one.goal,
          minutes: Math.round(one.focusMs / MINUTE),
          score: one.score,
        })),
        focusMinutes: Math.round(focus / MINUTE),
        averageScore: score,
        pulls,
        answer: `${span(focus)} focused in ${count(rows.length, "session")}, average score ${score}. ${Object.keys(pulls).length ? `What pulled you away: ${pullsText({ pulls })}.` : "Nothing pulled you away."}`,
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const session = {
      allow: ["lecture"],
      block: [],
      since: 0,
      until: 10 * MINUTE,
      state: "here",
      pull: "",
      pulls: {},
      focusMs: 0,
      pulledMs: 0,
      awayMs: 0,
    };
    settle(session, 6 * MINUTE);
    session.pull = pullOf({ title: "Songs - YouTube - Google Chrome" }, session, {});
    settle(session, 8 * MINUTE);
    session.pull = pullOf({ title: "Physics lecture - YouTube" }, session, {});
    settle(session, 20 * MINUTE);
    return session.focusMs === 8 * MINUTE &&
      session.pulledMs === 2 * MINUTE &&
      scoreOf(session) === 80
      ? { ok: true }
      : fail("The score is not counted right.");
  },
};
