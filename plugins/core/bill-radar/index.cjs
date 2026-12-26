"use strict";
/**
 * Bill and Renewal Radar: EMI, recharge, rent, insurance, domains and subscriptions with their next day, and a word
 * seven, three and one day before, on the day, and once when it is late. It pays nothing and books nothing.
 */
const kit = require("./kit.cjs");
const {
  DAY,
  addDays,
  at,
  change,
  clip,
  count,
  dayOf,
  daysBetween,
  fail,
  niceDay,
  noon,
  read,
  rupees,
  two,
} = kit;

const fresh = () => ({ bills: [], next: 1, told: {}, times: "" });
const STEPS = { once: 0, week: 0, month: 1, quarter: 3, half_year: 6, year: 12 };
const EVERY = {
  once: "once",
  week: "every week",
  month: "every month",
  quarter: "every 3 months",
  half_year: "every 6 months",
  year: "every year",
};
const PER_YEAR = { once: 0, week: 52, month: 12, quarter: 4, half_year: 2, year: 1 };

/** The day after `day` in this rhythm. A bill of the 31st comes on the last day of a short month and on the 31st again after it. */
function nextDay(day, every, dayOfMonth) {
  if (every === "once") return "";
  if (every === "week") return addDays(day, 7);
  const from = noon(day);
  const month = new Date(from.getFullYear(), from.getMonth() + STEPS[every], 1, 12);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return `${month.getFullYear()}-${two(month.getMonth() + 1)}-${two(Math.min(dayOfMonth, last))}`;
}
const inWords = (left) =>
  left < 0
    ? `${count(-left, "day")} late`
    : left === 0
      ? "today"
      : left === 1
        ? "tomorrow"
        : `in ${left} days`;
const priceOf = (bill) => (bill.amount ? rupees(bill.amount) : "");
const describe = (bill, today) =>
  `${bill.name}${bill.amount ? ` ${priceOf(bill)}` : ""}, ${inWords(daysBetween(today, bill.due))} (${niceDay(bill.due)})${bill.autopay ? ", paid by itself" : ""}`;

const plainName = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/\b(?:bill|the|my|ka|ki|ke|payment|renewal)\b/g, " ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
/** The bill he names: by number, by its whole name, or by words that fit only one. */
function choose(state, { id, name }) {
  if (id) return { bill: state.bills.find((one) => one.id === id) };
  const wanted = plainName(name);
  if (!wanted) return {};
  const whole = state.bills.find((one) => plainName(one.name) === wanted);
  if (whole) return { bill: whole };
  const part = state.bills.filter((one) =>
    wanted.split(" ").every((word) => plainName(one.name).includes(word)),
  );
  return part.length > 1 ? { several: part } : { bill: part[0] };
}
const notFound = (found, name) =>
  found.several
    ? fail(`Which one: ${found.several.map((one) => `${one.id}. ${one.name}`).join(", ")}?`, {
        several: true,
      })
    : fail(`There is no bill called “${clip(name, 60)}”.`, { notFound: true });

const openBills = (state) =>
  [...state.bills].sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name));

async function showCard(ctx, now) {
  const today = dayOf(now);
  const state = read(ctx, fresh);
  const soon = openBills(state).filter((bill) => daysBetween(today, bill.due) <= 7);
  const late = soon.filter((bill) => bill.due < today && !bill.autopay);
  const first = soon[0];
  await ctx.friday.card({
    level: late.length ? "warn" : first ? "info" : "good",
    title: late.length
      ? `${count(late.length, "bill")} late`
      : first
        ? `${count(soon.length, "bill")} this week`
        : "No bill this week",
    text: first
      ? soon
          .slice(0, 4)
          .map((bill) => describe(bill, today))
          .join("; ")
      : state.bills.length
        ? `Next: ${describe(openBills(state)[0], today)}.`
        : "Say “remind me of the electricity bill on the 5th of every month”.",
    metrics: { Watched: state.bills.length, "Due in 7 days": soon.length },
    actions: [
      ...(first
        ? [{ label: `Paid: ${clip(first.name, 25)}`, command: "bill_paid", args: { id: first.id } }]
        : []),
      { label: "All bills", command: "bills_due", args: { days: 60 } },
      { label: "Cost a year", command: "bill_costs" },
    ],
  });
}

/** One notice a day for everything that is due, never one for each bill. */
async function remind(ctx, now) {
  const today = dayOf(now);
  const days = [7, 3, 1, 0].filter((n) => ctx.settings.seven !== false || n !== 7);
  const news = change(ctx, fresh, (state) => {
    // What pays itself moves on by itself.
    for (const bill of state.bills)
      while (bill.autopay && bill.every !== "once" && bill.due < today)
        bill.due = nextDay(bill.due, bill.every, bill.dayOfMonth);
    const out = [];
    for (const bill of openBills(state)) {
      const left = daysBetween(today, bill.due);
      // FRIDAY may have been closed on the exact day: the nearest stage that was passed counts, once.
      const stage = left < 0 ? "late" : days.filter((n) => left <= n).at(-1);
      if (stage === undefined || (bill.autopay && (left < 0 || stage === 7))) continue;
      const key = `${bill.id}:${bill.due}`;
      if (state.told[key] === stage) continue;
      state.told[key] = stage;
      out.push({ bill, left });
    }
    const live = new Set(state.bills.map((bill) => `${bill.id}:${bill.due}`));
    for (const key of Object.keys(state.told)) if (!live.has(key)) delete state.told[key];
    return out;
  });
  await showCard(ctx, now);
  if (!news.length || ctx.settings.notices === false) return { ok: true, due: news.length };
  const late = news.some((one) => one.left < 0);
  return ctx.friday.notify({
    key: `bills:${today}:${news.map((one) => one.bill.id).join()}`,
    level: late ? "warn" : "info",
    title:
      news.length === 1
        ? `${news[0].bill.name} ${inWords(news[0].left)}`
        : `${count(news.length, "bill")} coming up`,
    body: news
      .slice(0, 4)
      .map((one) => describe(one.bill, today))
      .join("; "),
  });
}
const timesOf = (settings) => ({ daily: { at: kit.readClock(settings.time) || "09:30" } });
const check = async (payload, ctx) => {
  await kit.keepTimes(ctx, fresh, timesOf(ctx.settings));
  const now = at(payload);
  // Before his hour nothing is said; after it whatever was missed is.
  if (kit.clockOf(now) < timesOf(ctx.settings).daily.at) {
    await showCard(ctx, now);
    return { ok: true, early: true };
  }
  return remind(ctx, now);
};

module.exports = {
  "on-schedule": check,
  "on-return": check,
  "on-app-start": check,

  register(ctx) {
    ctx.tools.register(
      "add_bill",
      async ({ name, amount = 0, due, every = "month", kind = "", autopay = false }) => {
        const now = Date.now();
        const day = kit.readDay(due, now);
        if (!day)
          return fail(
            `“${clip(due, 40)}” is no day I can read. Say it like 5 Jan, 2027-01-05 or “5 tarikh”.`,
          );
        const title = clip(name, 80);
        const done = change(ctx, fresh, (state) => {
          const old = state.bills.find((one) => plainName(one.name) === plainName(title));
          const bill = {
            id: old?.id || state.next,
            name: title,
            amount: Number(amount) || 0,
            due: day,
            dayOfMonth: Number(day.slice(8)),
            every,
            kind: clip(kind, 30),
            autopay,
            paid: old?.paid || [],
          };
          if (!old && state.bills.length >= 200) return null;
          if (old) state.bills[state.bills.indexOf(old)] = bill;
          else {
            state.bills.push(bill);
            state.next += 1;
          }
          return { bill, old: Boolean(old) };
        });
        if (!done) return fail("At most 200 bills are watched.");
        await showCard(ctx, now);
        return {
          ok: true,
          id: done.bill.id,
          due: day,
          answer: `${done.old ? "Changed" : "Watching"}: ${describe(done.bill, dayOf(now))}, ${EVERY[every]}.`,
        };
      },
    );
    ctx.tools.register("bills_due", ({ days = 30 }) => {
      const today = dayOf(Date.now());
      const rows = openBills(read(ctx, fresh)).filter(
        (bill) => daysBetween(today, bill.due) <= days,
      );
      const sum = rows.reduce((all, bill) => all + bill.amount, 0);
      return {
        ok: true,
        bills: rows.map(({ paid: _paid, ...bill }) => ({
          ...bill,
          daysLeft: daysBetween(today, bill.due),
        })),
        total: sum,
        answer: rows.length
          ? `${rows.map((bill) => `${bill.id}. ${describe(bill, today)}`).join("\n")}${sum ? `\n${rupees(sum)} in all.` : ""}`
          : `Nothing is due in the next ${count(days, "day")}.`,
      };
    });
    ctx.tools.register("bill_paid", async ({ id, name, amount, day }) => {
      const now = Date.now();
      const when = day ? kit.readDay(day, now, { past: true }) : dayOf(now);
      if (!when) return fail(`“${clip(day, 40)}” is no day I can read.`);
      const found = choose(read(ctx, fresh), { id, name });
      if (!found.bill) return notFound(found, name || String(id || ""));
      const said = change(ctx, fresh, (state) => {
        const bill = state.bills.find((one) => one.id === found.bill.id);
        bill.paid = [
          ...bill.paid,
          { day: when, amount: Number(amount) || bill.amount, for: bill.due },
        ].slice(-36);
        const next = nextDay(bill.due, bill.every, bill.dayOfMonth);
        if (!next) {
          state.bills = state.bills.filter((one) => one !== bill);
          return `${bill.name} is paid and done.`;
        }
        bill.due = next;
        return `${bill.name} is paid. Next: ${niceDay(bill.due)}.`;
      });
      await showCard(ctx, now);
      return { ok: true, answer: said };
    });
    ctx.tools.register("remove_bill", async ({ id, name }) => {
      const found = choose(read(ctx, fresh), { id, name });
      if (!found.bill) return notFound(found, name || String(id || ""));
      change(ctx, fresh, (state) => {
        state.bills = state.bills.filter((one) => one.id !== found.bill.id);
      });
      await showCard(ctx, Date.now());
      return { ok: true, answer: `${found.bill.name} is no longer watched.` };
    });
    ctx.tools.register("bill_costs", () => {
      const rows = read(ctx, fresh)
        .bills.filter((bill) => bill.amount && PER_YEAR[bill.every])
        .map((bill) => ({
          name: bill.name,
          every: EVERY[bill.every],
          amount: bill.amount,
          perYear: Math.round(bill.amount * PER_YEAR[bill.every]),
        }))
        .sort((a, b) => b.perYear - a.perYear);
      const year = rows.reduce((sum, row) => sum + row.perYear, 0);
      return {
        ok: true,
        bills: rows,
        perYear: year,
        perMonth: Math.round(year / 12),
        answer: rows.length
          ? `${rupees(year)} a year, ${rupees(Math.round(year / 12))} a month. Most: ${rows
              .slice(0, 4)
              .map((row) => `${row.name} ${rupees(row.perYear)}`)
              .join(", ")}.`
          : "No bill with an amount is watched yet.",
      };
    });
    ctx.tools.register("bill_history", ({ id, name }) => {
      const found = choose(read(ctx, fresh), { id, name });
      if (!found.bill) return notFound(found, name || String(id || ""));
      const rows = [...found.bill.paid].reverse();
      return {
        ok: true,
        paid: rows,
        answer: rows.length
          ? `${found.bill.name}: ${rows
              .slice(0, 12)
              .map((row) => `${niceDay(row.day)}${row.amount ? ` ${rupees(row.amount)}` : ""}`)
              .join(", ")}.`
          : `${found.bill.name}: no payment is noted yet.`,
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const feb = nextDay("2027-01-31", "month", 31);
    const ok =
      feb === "2027-02-28" &&
      nextDay(feb, "month", 31) === "2027-03-31" &&
      nextDay("2028-02-29", "year", 29) === "2029-02-28" &&
      nextDay("2026-11-30", "quarter", 30) === "2027-02-28" &&
      daysBetween("2026-12-31", "2027-01-01") * DAY === DAY;
    return ok ? { ok: true } : fail("The next day of a bill is worked out wrong.");
  },
};
