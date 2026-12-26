// FRIDAY · Study Companion
//
// Counts down to the exams, shares the day between them by how near and how unread they are, and sits on the study
// cards of FRIDAY: how many are due, a quiz, what is weak. Studied minutes make the streak; one rest day a week does
// not break it.

const EMPTY = { exams: [], log: [] };
const DAY = 86_400_000;
const CARDS = "tools/knowledge/study-cards";

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

const two = (n) => String(n).padStart(2, "0");
const dayOf = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** Midday of a day written 2027-03-12 or 12/3/2027, or null when there is no such day. */
function readDay(text) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(text || "").trim());
  const indian = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(text || "").trim());
  const [y, m, d] = iso
    ? iso.slice(1).map(Number)
    : indian
      ? [+indian[3], +indian[2], +indian[1]]
      : [];
  const at = y ? new Date(y, m - 1, d, 12) : null;
  return at && at.getMonth() === m - 1 && at.getDate() === d ? at.getTime() : null;
}
const daysUntil = (at, now) => Math.round((at - readDay(dayOf(now))) / DAY);
const inWords = (days) =>
  days === 0
    ? "today"
    : days === 1
      ? "tomorrow"
      : days < 0
        ? `${-days} day(s) ago`
        : `in ${days} days`;
const showDay = (at) =>
  new Date(at).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** The daily look comes at the time of the setting; it is set again only when that changed. */
async function keepTime(ctx) {
  const at = String(ctx.settings.remindAt || "").trim();
  const { items = [] } = await ctx.friday.schedule.list();
  if (
    /^([01]?\d|2[0-3]):[0-5]\d$/.test(at) &&
    items.find((one) => one.id === "daily")?.at !== at.padStart(5, "0")
  )
    await ctx.friday.schedule.set({ id: "daily", at });
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Days in a row with study, where a single free day in seven is a rest and not a break. */
function streakOf(log, now) {
  const studied = new Set(log.map((row) => row.day));
  let streak = 0;
  let rested = -7;
  for (let back = 0; back < 400; back += 1) {
    const day = dayOf(readDay(dayOf(now)) - back * DAY);
    if (studied.has(day)) streak += 1;
    else if (back === 0) continue;
    else if (back - rested >= 7) rested = back;
    else break;
  }
  return streak;
}

/** Minutes for each exam today: a near exam, a big one and one that got little time so far weigh more. */
function share(exams, log, minutes, now) {
  const rows = exams
    .map((exam) => ({ ...exam, days: daysUntil(exam.at, now) }))
    .filter((exam) => exam.days >= 0)
    .map((exam) => {
      const done = log
        .filter((row) => row.subject === exam.name.toLowerCase())
        .reduce((sum, row) => sum + row.minutes, 0);
      const wanted = (exam.hours || 40) * 60;
      const left = Math.max(0.1, 1 - done / wanted);
      return { ...exam, done, wanted, weight: left / Math.sqrt(exam.days + 1) };
    })
    .sort((a, b) => b.weight - a.weight)
    // More than three subjects in one day is a list, not a plan.
    .slice(0, 3);
  const total = rows.reduce((sum, row) => sum + row.weight, 0);
  return rows.map((row) => ({
    ...row,
    minutes: Math.max(15, Math.round((minutes * row.weight) / total / 5) * 5),
  }));
}

async function cardsNow(ctx) {
  const got = await ctx.friday.tool(`${CARDS}#decks`, {});
  if (!got.ok) return { due: 0, decks: [], error: got.error };
  const decks = got.value.decks || [];
  return { due: decks.reduce((sum, deck) => sum + (deck.due || 0), 0), decks };
}

async function today(ctx, now, { tell = false } = {}) {
  const [state, cards] = await Promise.all([load(ctx), cardsNow(ctx)]);
  const minutes = ctx.settings.minutesPerDay ?? 120;
  const done = state.log
    .filter((row) => row.day === dayOf(now))
    .reduce((sum, row) => sum + row.minutes, 0);
  const cardMinutes = Math.min(30, Math.ceil(cards.due / 3));
  const plan = share(state.exams, state.log, Math.max(30, minutes - cardMinutes), now);
  const streak = streakOf(state.log, now);
  const lines = [
    ...(cards.due
      ? [
          `${cardMinutes} min: ${plural(cards.due, "card")} due${
            cards.decks.length > 1
              ? ` in ${cards.decks
                  .filter((deck) => deck.due)
                  .map((deck) => deck.name)
                  .slice(0, 3)
                  .join(", ")}`
              : ""
          }.`,
        ]
      : []),
    ...plan.map((row) => `${row.minutes} min: ${row.name}, exam ${inWords(row.days)}.`),
  ];
  const answer = {
    ok: true,
    due: cards.due,
    plan: plan.map(({ name, minutes: part, days }) => ({ name, minutes: part, days })),
    doneToday: done,
    streak,
    ...(cards.error ? { cardsNote: cards.error } : {}),
    answer: lines.length
      ? `${lines.join("\n")}\n${done ? `Done today: ${done} min. ` : ""}${streak ? `Streak: ${plural(streak, "day")}.` : ""}`.trim()
      : "No exam is noted and no card is due. Tell me an exam with its date, or make a deck.",
  };
  if (!lines.length) return answer;
  const deck = cards.decks.find((one) => one.due)?.name;
  await ctx.friday.card({
    level: plan[0]?.days <= 3 && plan.length ? "warn" : "info",
    title: plan.length
      ? `${plan[0].name} ${inWords(plan[0].days)}`
      : `${plural(cards.due, "card")} due`,
    text: lines.join(" "),
    metrics: { due: cards.due, minutesToday: done, streak },
    actions: [
      ...(deck ? [{ label: "Quiz me", command: "quiz_me", args: { deck } }] : []),
      {
        label: "I studied 30 min",
        command: "log_study",
        args: { minutes: 30, ...(plan[0] ? { subject: plan[0].name } : {}) },
      },
    ],
  });
  if (tell && done < minutes / 2 && (plan.length || cards.due >= 5))
    await ctx.friday.notify({
      level: "info",
      title: plan.length ? `${plan[0].name} ${inWords(plan[0].days)}` : "Cards are due",
      body: lines[0],
      key: `study-${dayOf(now)}`,
    });
  return answer;
}

module.exports = {
  register(ctx) {
    ctx.tools.register("study_today", () => today(ctx, Date.now()));
    ctx.tools.register("add_exam", async ({ name, date, hours }) => {
      const at = readDay(date);
      const title = String(name).trim().slice(0, 80);
      if (at === null) return { ok: false, error: "Give the day like 2027-03-12 or 12/3/2027." };
      if (daysUntil(at, Date.now()) < 0)
        return { ok: false, error: `${showDay(at)} is over already.` };
      const done = await change(ctx, (state) => {
        state.exams = [
          ...state.exams.filter((one) => one.name.toLowerCase() !== title.toLowerCase()),
          { name: title, at, ...(hours ? { hours } : {}) },
        ]
          .sort((a, b) => a.at - b.at)
          .slice(0, 30);
        return { ok: true };
      });
      if (!done.ok) return done;
      await keepTime(ctx);
      await today(ctx, Date.now());
      return {
        ok: true,
        answer: `${title}: ${showDay(at)}, ${inWords(daysUntil(at, Date.now()))}. It is in the daily plan now.`,
      };
    });
    ctx.tools.register("exams", async () => {
      const { exams, log } = await load(ctx);
      const now = Date.now();
      const rows = exams.map((exam) => ({
        name: exam.name,
        day: dayOf(exam.at),
        days: daysUntil(exam.at, now),
        studiedMinutes: log
          .filter((row) => row.subject === exam.name.toLowerCase())
          .reduce((sum, row) => sum + row.minutes, 0),
      }));
      return {
        ok: true,
        exams: rows,
        answer: rows.length
          ? rows
              .map(
                (row) =>
                  `- ${row.name}: ${row.day}, ${inWords(row.days)}, ${Math.round(row.studiedMinutes / 6) / 10} h studied`,
              )
              .join("\n")
          : "No exam is noted yet.",
      };
    });
    ctx.tools.register("remove_exam", ({ name }) =>
      change(ctx, (state) => {
        const said = String(name).trim().toLowerCase();
        const same = state.exams.filter((one) => one.name.toLowerCase() === said);
        // A part of the name is enough while it means one exam only.
        const near = same.length
          ? same
          : state.exams.filter((one) => said && one.name.toLowerCase().includes(said));
        if (near.length > 1 && !same.length)
          return {
            ok: true,
            removed: false,
            answer: `Which one: ${near.map((one) => one.name).join(", ")}?`,
          };
        const removed = near.length > 0;
        state.exams = state.exams.filter((one) => !near.includes(one));
        return {
          ok: true,
          removed,
          answer: removed
            ? `${near[0].name} is off the list. The minutes you studied stay.`
            : `There is no exam called “${String(name).slice(0, 60)}”.`,
        };
      }),
    );
    ctx.tools.register("log_study", async ({ minutes, subject = "" }) => {
      const now = Date.now();
      const done = await change(ctx, (state) => {
        const said = String(subject).trim().toLowerCase().slice(0, 80);
        const exam = state.exams.find((one) => said && one.name.toLowerCase().includes(said));
        state.log = [
          ...state.log,
          { day: dayOf(now), at: now, minutes, subject: exam ? exam.name.toLowerCase() : said },
        ].slice(-600);
        const total = state.log
          .filter((row) => row.day === dayOf(now))
          .reduce((sum, row) => sum + row.minutes, 0);
        return { ok: true, today: total, streak: streakOf(state.log, now) };
      });
      return done.ok
        ? {
            ...done,
            answer: `Noted ${minutes} min${subject ? ` of ${subject}` : ""}. Today: ${done.today} min. Streak: ${plural(done.streak, "day")}.`,
          }
        : done;
    });
    ctx.tools.register("quiz_me", async ({ deck, count = 5 }) => {
      const cards = await cardsNow(ctx);
      if (cards.error) return { ok: false, offline: true, error: cards.error };
      const wanted = String(deck || "").toLowerCase();
      const pick =
        cards.decks.find((one) => one.name.toLowerCase().includes(wanted) && (wanted || one.due)) ||
        (wanted ? null : cards.decks[0]);
      if (!pick)
        return {
          ok: false,
          needsOwner: true,
          error: cards.decks.length
            ? `Say which deck: ${cards.decks
                .map((one) => one.name)
                .slice(0, 8)
                .join(", ")}.`
            : "There is no deck yet. Say “make cards from my notes”.",
        };
      const got = await ctx.friday.tool(`${CARDS}#quiz`, { deck: pick.name, count, kind: "short" });
      if (!got.ok) return got;
      const questions = (got.value.questions || []).map(({ n, question, answer }) => ({
        n,
        question,
        answer,
      }));
      return {
        ok: true,
        deck: pick.name,
        questions,
        answer: `Quiz from “${pick.name}”. Ask one at a time and show the answer only after his:\n${questions.map((row) => `${row.n}. ${row.question}`).join("\n")}`,
      };
    });
    ownData(ctx);
  },
  "on-app-start": async (_payload, ctx) => {
    await keepTime(ctx);
    return { ok: true };
  },
  "on-schedule": (payload, ctx) =>
    today(ctx, payload.at || Date.now(), { tell: ctx.settings.notice !== false }),
  selfTest() {
    const now = readDay("2027-01-10");
    const log = ["2027-01-10", "2027-01-09", "2027-01-07", "2027-01-06"].map((day) => ({ day }));
    const plan = share(
      [
        { name: "A", at: now + DAY },
        { name: "B", at: now + 40 * DAY },
      ],
      [],
      100,
      now,
    );
    return streakOf(log, now) === 4 &&
      plan[0].name === "A" &&
      plan[0].minutes > plan[1].minutes &&
      readDay("31/2/2027") === null
      ? { ok: true }
      : { ok: false, error: "The plan or the streak came out wrong." };
  },
};
