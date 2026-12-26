"use strict";
// Hisab: one page over the owner's own books. It keeps nothing itself; every entry is read and written by Money Desk.

const MONEY = "tools/productivity/money-desk";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const rupees = (value) =>
  `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(Math.abs(Number(value) || 0))}`;
const dayOf = (at) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const LABEL = {
  week: "this week",
  month: "this month",
  "last-month": "last month",
  year: "this year",
};

/** The same days one step before: 1 to 26 November against 1 to 26 December. The 31st meets the last day there is. */
function daysBefore(period, now) {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const until = (year, month) =>
    new Date(year, month, Math.min(d, new Date(year, month + 1, 0).getDate()));
  if (period === "month") return { from: dayOf(new Date(y, m - 1, 1)), to: dayOf(until(y, m - 1)) };
  if (period === "year") return { from: `${y - 1}-01-01`, to: dayOf(until(y - 1, m)) };
  return null;
}

const when = (days) =>
  days < 0
    ? `${-days} days late`
    : days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : `in ${days} days`;

function overview(tools, { period = "month", given }) {
  const now = tools.now ? tools.now() : new Date();
  const before = daysBefore(period, now);
  if (!given)
    return asks(
      ask("sum", `${MONEY}#summary`, { period }),
      ...(before ? [ask("last", `${MONEY}#summary`, before, true)] : []),
      ask("budgets", `${MONEY}#budget_status`, {}, true),
      ask("udhaar", `${MONEY}#udhaar_balance`, {}, true),
      ask("invoices", `${MONEY}#invoice_list`, { limit: 200 }, true),
      ask("bills", "plugins/installed/bill-radar#bills_due", { days: 15 }, true),
      ask("funds", "tools/data/mutual-funds#holdings_list", {}, true),
    );
  const today = dayOf(now);
  const { sum } = given;
  const list = (from, key) =>
    given[from]?.ok && Array.isArray(given[from][key]) ? given[from][key] : [];
  const budgets = list("budgets", "budgets");
  const people = list("udhaar", "people").map((one) => ({
    person: one.person,
    balance: Math.abs(one.balance),
    side: one.balance > 0 ? "owes you" : one.balance < 0 ? "you owe" : "settled",
    nextDue: one.nextDue || "",
  }));
  const bills = list("bills", "bills").map((one) => ({ ...one, when: when(one.daysLeft) }));
  const open = list("invoices", "invoices").filter((one) =>
    ["sent", "overdue"].includes(one.status),
  );
  const look = [
    ...budgets
      .filter((one) => one.over)
      .map((one) => ({
        what: `${one.category} budget`,
        why: `${rupees(one.spent - one.limit)} over the limit of ${rupees(one.limit)}`,
      })),
    ...budgets
      .filter((one) => !one.over && one.forecast > one.limit && period === "month")
      .map((one) => ({
        what: `${one.category} budget`,
        why: `at this pace ${rupees(one.forecast)} by month end, the limit is ${rupees(one.limit)}`,
      })),
    ...bills
      .filter((one) => one.daysLeft <= 3 && !one.autopay)
      .map((one) => ({
        what: one.name,
        why: `${one.amount ? `${rupees(one.amount)} ` : ""}due ${one.when}`,
      })),
    ...people
      .filter((one) => one.balance && one.nextDue && one.nextDue < today)
      .map((one) => ({
        what: `Udhaar, ${one.person}`,
        why: `${rupees(one.balance)} was due on ${one.nextDue}`,
      })),
    ...open
      .filter((one) => one.overdue)
      .map((one) => ({
        what: `Invoice ${one.number}`,
        why: `${one.customer} is late with ${rupees(one.total)}, due ${one.dueDate}`,
      })),
  ];
  const compared = given.last?.ok && given.last.count ? given.last.expense : null;
  const lines = [
    sum.count
      ? `${LABEL[period][0].toUpperCase()}${LABEL[period].slice(1)}: spent ${rupees(sum.expense)}, received ${rupees(sum.income)}, ${sum.net < 0 ? `${rupees(sum.net)} more out than in` : `${rupees(sum.net)} left`}.`
      : `No entry in the books for ${LABEL[period]}. Note one in plain words, or bring in a bank statement.`,
    ...(compared !== null && sum.count
      ? [
          `By this day last ${period} it was ${rupees(compared)}, so you are ${sum.expense === compared ? "level" : `${rupees(sum.expense - compared)} ${sum.expense > compared ? "above" : "below"}`}.`,
        ]
      : []),
    ...(look.length
      ? [
          `Needs you: ${look
            .slice(0, 3)
            .map((one) => `${one.what} (${one.why})`)
            .join("; ")}.`,
        ]
      : []),
  ];
  return {
    ok: true,
    answer: lines.join(" "),
    spent: sum.expense,
    received: sum.income,
    left: sum.net,
    before: compared,
    owedToMe: given.udhaar?.owedToMe ?? null,
    iOwe: given.udhaar?.iOwe ?? null,
    billsSoon: given.bills?.ok ? given.bills.total : null,
    openInvoices: given.invoices?.ok ? open.reduce((total, one) => total + one.total, 0) : null,
    look,
    categories: sum.byCategory || [],
    payees: (sum.topPayees || []).slice(0, 8),
    budgets,
    people,
    bills,
    funds: list("funds", "holdings").length,
  };
}

/** One entry of the books through Money Desk: the owner reads its own words back. */
const through = (action, shape = (args) => args) =>
  function pass(_tools, { given, ...args }) {
    if (!given) return asks(ask("done", `${MONEY}#${action}`, shape(args)));
    const { answer, ...rest } = given.done;
    return {
      ok: true,
      answer: answer || "It is in the books.",
      ...(action === "search_entries" || action === "import_preview" ? rest : {}),
    };
  };

function selfTest() {
  const now = new Date(2026, 11, 31);
  const range = daysBefore("month", now);
  if (range.from !== "2026-11-01" || range.to !== "2026-11-30")
    throw new Error(`the days of last month are wrong: ${JSON.stringify(range)}`);
  const seen = overview(
    { now: () => now },
    {
      given: {
        sum: {
          ok: true,
          count: 3,
          expense: 900,
          income: 500,
          net: -400,
          byCategory: [{ category: "food", spent: 900 }],
        },
        last: { ok: true, count: 1, expense: 700 },
        budgets: { ok: true, budgets: [{ category: "food", limit: 800, spent: 900, over: true }] },
        udhaar: {
          ok: true,
          people: [{ person: "Asha", balance: -300, nextDue: "2026-12-01" }],
          owedToMe: 0,
          iOwe: 300,
        },
        invoices: {
          ok: true,
          invoices: [
            {
              number: "7",
              customer: "Shop",
              total: 118,
              status: "sent",
              overdue: true,
              dueDate: "2026-12-02",
            },
          ],
        },
        bills: { ok: false, error: "off" },
      },
    },
  );
  if (
    seen.look.length !== 3 ||
    seen.openInvoices !== 118 ||
    seen.billsSoon !== null ||
    !seen.answer.includes("₹200 above")
  )
    throw new Error(`the overview is wrong: ${JSON.stringify(seen)}`);
  return { ok: true };
}

module.exports = {
  overview,
  add: through("add_expense"),
  udhaar: through("udhaar_add"),
  settle: through("udhaar_settle"),
  budget: through("budget_set"),
  find: through("search_entries", (args) => ({ limit: 200, ...args })),
  correct: through("fix_entry"),
  statement_look: through("import_preview"),
  statement: through("import_statement"),
  save: through("export_csv"),
  selfTest,
};
