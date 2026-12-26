"use strict";
// Bills and Renewals: the page of the Bill and Renewal Radar plugin, which keeps the bills and reminds. No second list here.

const RADAR = "plugins/installed/bill-radar";
const DAY = 86400000;
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const rupees = (value) =>
  `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(Number(value) || 0)}`;
const RHYTHM = {
  once: "once",
  week: "every week",
  month: "every month",
  quarter: "every 3 months",
  half_year: "every 6 months",
  year: "every year",
};
const STEP = { month: 1, quarter: 3, half_year: 6, year: 12 };
const when = (days) =>
  days < 0
    ? `${-days} ${days === -1 ? "day" : "days"} late`
    : days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : `in ${days} days`;

/** Every day a bill falls on from its next one up to `last`: a monthly one on the 31st takes the last day of a short month. */
function daysOf(bill, last) {
  const [y, m, d] = bill.due.split("-").map(Number);
  const wanted = bill.dayOfMonth || d;
  const out = [];
  for (let i = 0; i < 400; i += 1) {
    let at;
    if (bill.every === "week") at = Date.UTC(y, m - 1, d + 7 * i);
    else if (STEP[bill.every]) {
      const month = m - 1 + STEP[bill.every] * i;
      at = Date.UTC(y, month, Math.min(wanted, new Date(Date.UTC(y, month + 1, 0)).getUTCDate()));
    } else at = Date.UTC(y, m - 1, d);
    if (at > last) break;
    out.push(new Date(at).toISOString().slice(0, 10));
    if (!STEP[bill.every] && bill.every !== "week") break;
  }
  return out;
}

function overview(tools, { days = 90, given }) {
  if (!given)
    return asks(
      ask("due", `${RADAR}#bills_due`, { days }),
      ask("costs", `${RADAR}#bill_costs`, {}, true),
    );
  const now = tools.now ? tools.now() : new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const bills = (given.due.bills || []).map((one) => ({
    ...one,
    when: when(one.daysLeft),
    rhythm: RHYTHM[one.every] || one.every,
    kind: one.kind || "bill",
    paidBy: one.autopay ? "by itself" : "by you",
  }));
  const months = new Map();
  let week = 0;
  let month = 0;
  for (const bill of bills)
    for (const day of daysOf(bill, today + days * DAY)) {
      const left = Math.round((Date.parse(`${day}T00:00:00Z`) - today) / DAY);
      const amount = Number(bill.amount) || 0;
      if (left <= 7) week += amount;
      if (left <= 30) month += amount;
      if (amount) months.set(day.slice(0, 7), (months.get(day.slice(0, 7)) || 0) + amount);
    }
  const late = bills.filter((one) => one.daysLeft < 0);
  const costs = given.costs?.ok ? given.costs : {};
  const next = bills.find((one) => one.daysLeft >= 0);
  const answer = !bills.length
    ? `Nothing is due in the next ${days} days.${costs.bills?.length ? "" : " No bill is watched yet: add the first one."}`
    : [
        late.length ? `Late: ${late.map((one) => `${one.name} (${one.when})`).join(", ")}.` : "",
        next
          ? `Next: ${next.name}${next.amount ? ` ${rupees(next.amount)}` : ""}, ${next.when}.`
          : "",
        `The next 30 days take ${rupees(month)}.`,
        costs.perYear ? `Everything together is ${rupees(costs.perYear)} a year.` : "",
      ]
        .filter(Boolean)
        .join(" ");
  return {
    ok: true,
    answer,
    watched: Math.max(bills.length, costs.bills?.length || 0),
    late: late.length,
    week,
    month,
    perMonth: costs.perMonth ?? null,
    perYear: costs.perYear ?? null,
    bills,
    months: [...months].sort().map(([name, amount]) => ({ month: name, amount })),
    costs: costs.bills || [],
  };
}

function add(_tools, { given, ...bill }) {
  if (!given) return asks(ask("done", `${RADAR}#add_bill`, bill));
  return { ok: true, answer: given.done.answer, due: given.done.due };
}

/** Marks one bill as paid. In the books too when the owner wants it: then the amount has to be known first. */
function paid(_tools, { name, amount, day, books = false, given }) {
  if (books && !given) return asks(ask("due", `${RADAR}#bills_due`, { days: 400 }));
  if (!given?.done) {
    const bills = (given?.due?.bills || []).filter((one) =>
      one.name.toLowerCase().includes(name.toLowerCase()),
    );
    const exact =
      bills.find((one) => one.name.toLowerCase() === name.toLowerCase()) ||
      (bills.length === 1 ? bills[0] : null);
    const value = amount ?? exact?.amount;
    if (books && !value)
      return { ok: false, error: `How much was paid for ${name}? The books need the amount.` };
    const said = { name, ...(amount === undefined ? {} : { amount }), ...(day ? { day } : {}) };
    return asks(
      ask("done", `${RADAR}#bill_paid`, said),
      ...(books
        ? [
            ask(
              "noted",
              "tools/productivity/money-desk#add_expense",
              {
                text: `${value} ${exact?.name || name}`,
                payee: exact?.name || name,
                ...(day ? { day } : {}),
              },
              true,
            ),
          ]
        : []),
    );
  }
  const noted = !given.noted
    ? ""
    : given.noted.ok
      ? " It is in your books too."
      : ` It is not in your books: ${given.noted.error}`;
  return { ok: true, answer: `${given.done.answer}${noted}` };
}

const pass = (action, extra = () => ({})) =>
  function through(_tools, { name, given }) {
    if (!given) return asks(ask("done", `${RADAR}#${action}`, { name }));
    return { ok: true, answer: given.done.answer, ...extra(given.done) };
  };

function selfTest() {
  const last = Date.UTC(2027, 2, 31);
  const days = daysOf({ due: "2027-01-31", dayOfMonth: 31, every: "month" }, last);
  if (days.join() !== "2027-01-31,2027-02-28,2027-03-31")
    throw new Error(`the days are wrong: ${days}`);
  const seen = overview(
    { now: () => new Date(2027, 0, 1) },
    {
      days: 60,
      given: {
        due: {
          bills: [
            {
              name: "Rent",
              amount: 9000,
              due: "2027-01-05",
              dayOfMonth: 5,
              every: "month",
              daysLeft: 4,
            },
          ],
        },
        costs: { ok: true, bills: [{}], perYear: 108000, perMonth: 9000 },
      },
    },
  );
  if (seen.week !== 9000 || seen.month !== 9000 || seen.months.length !== 2)
    throw new Error(`the sums are wrong: ${JSON.stringify(seen)}`);
  return { ok: true };
}

module.exports = {
  overview,
  add,
  paid,
  history: pass("bill_history", (done) => ({ paid: done.paid || [] })),
  remove: pass("remove_bill"),
  selfTest,
};
