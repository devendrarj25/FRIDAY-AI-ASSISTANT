// FRIDAY · tools/data/mutual-funds · lib/returns
//
// The arithmetic of a NAV history (rows of { date, nav }, oldest first): what a period returned, the yearly rate of
// dated payments (XIRR), and a SIP replayed on the real NAVs. A period over a year is told as a yearly rate (CAGR), a
// shorter one as the plain change, which is how fund houses must show them.
const { addMonths, daysBetween } = require("../../../math/math-units/lib/days.cjs");

const YEAR = 365;
/** The longest a NAV may be older than the day asked for (long holidays). */
const NEAR_DAYS = 10;
const PERIODS = [
  ["1 month", 1],
  ["3 months", 3],
  ["6 months", 6],
  ["1 year", 12],
  ["3 years", 36],
  ["5 years", 60],
  ["10 years", 120],
];
const pct = (n) => Math.round(n * 1e4) / 100;

/** The first index whose date is on or after the day (rows.length when none is). */
function indexFrom(rows, day) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].date < day) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The last NAV on or before the day, when it is near enough to stand for it. */
function navOn(rows, day) {
  let index = indexFrom(rows, day);
  if (index >= rows.length || rows[index].date !== day) index -= 1;
  const row = rows[index];
  return row && daysBetween(row.date, day) <= NEAR_DAYS ? row : null;
}

/**
 * The last day the NAV jumped four times or more between two days: a new face value, not a gain. Nothing is counted
 * across it.
 */
function jumpIn(rows) {
  for (let i = rows.length - 1; i > 0; i -= 1) {
    const ratio = rows[i].nav / rows[i - 1].nav;
    if (ratio >= 4 || ratio <= 0.25) return rows[i].date;
  }
  return null;
}

function between(first, last) {
  const days = daysBetween(first.date, last.date);
  const total = last.nav / first.nav - 1;
  const yearly = days >= YEAR ? (last.nav / first.nav) ** (YEAR / days) - 1 : null;
  return {
    from: first.date,
    to: last.date,
    fromNav: first.nav,
    toNav: last.nav,
    changePct: pct(total),
    ...(yearly === null ? {} : { yearlyPct: pct(yearly) }),
  };
}

/** Every usual period that the history covers, and since its start: `{ rows, asOf, jump, sinceStart }`. */
function periodReturns(history) {
  const jump = jumpIn(history);
  const usable = jump ? history.slice(indexFrom(history, jump)) : history;
  const last = usable.at(-1);
  const rows = [];
  for (const [label, months] of PERIODS) {
    const first = navOn(usable, addMonths(last.date, -months));
    if (first && first.date < last.date) rows.push({ period: label, ...between(first, last) });
  }
  return {
    rows,
    asOf: last.date,
    jump,
    sinceStart: usable.length > 1 ? between(usable[0], last) : null,
  };
}

/**
 * The yearly rate at which dated payments (negative) and receipts (positive) are worth nothing: XIRR, or null when
 * there is none (all of one sign, or everything on one day).
 */
function xirr(flows) {
  if (!flows.some((f) => f.amount > 0) || !flows.some((f) => f.amount < 0)) return null;
  const start = flows.reduce((first, f) => (f.date < first ? f.date : first), flows[0].date);
  const timed = flows.map((f) => ({ amount: f.amount, years: daysBetween(start, f.date) / YEAR }));
  if (timed.every((f) => f.years === 0)) return null;
  const worth = (rate) => timed.reduce((sum, f) => sum + f.amount / (1 + rate) ** f.years, 0);
  let low = -0.9999;
  let high = 1;
  while (Math.sign(worth(low)) === Math.sign(worth(high))) {
    high *= 4;
    if (high > 1e6) return null;
  }
  const side = Math.sign(worth(low));
  for (let i = 0; i < 200 && high - low > 1e-10; i += 1) {
    const mid = (low + high) / 2;
    if (Math.sign(worth(mid)) === side) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

const units3 = (n) => Math.floor(n * 1000 + 1e-6) / 1000;
const rupees = (n) => Math.round(n * 100) / 100;

/**
 * A SIP on the real NAVs: every month from `since` to `until` the instalment buys at the first NAV on or after its
 * day, in units of three decimals, and grows by `stepUpPct` each year.
 */
function sipOn(history, { monthly, since, until, stepUpPct = 0 }) {
  const end = navOn(history, until) || history.at(-1);
  const flows = [];
  let units = 0;
  let invested = 0;
  for (let i = 0; ; i += 1) {
    const due = addMonths(since, i);
    if (due > end.date) break;
    const row = history[indexFrom(history, due)];
    // An instalment on the very last day has earned nothing and is left out.
    if (!row || row.date >= end.date) break;
    const amount = rupees(monthly * (1 + stepUpPct / 100) ** Math.floor(i / 12));
    units += units3(amount / row.nav);
    invested += amount;
    flows.push({ date: row.date, amount: -amount });
  }
  if (!flows.length) return null;
  const value = units * end.nav;
  const rate = xirr([...flows, { date: end.date, amount: value }]);
  const first = history[indexFrom(history, flows[0].date)];
  return {
    instalments: flows.length,
    from: flows[0].date,
    to: end.date,
    invested: rupees(invested),
    units: Math.round(units * 1000) / 1000,
    value: rupees(value),
    gain: rupees(value - invested),
    gainPct: pct(value / invested - 1),
    // A yearly rate of a few weeks says nothing.
    ...(rate !== null && daysBetween(flows[0].date, end.date) >= YEAR
      ? { xirrPct: pct(rate) }
      : {}),
    allAtOnce: rupees((invested / first.nav) * end.nav),
  };
}

module.exports = { navOn, indexFrom, jumpIn, between, periodReturns, xirr, sipOn, units3, rupees };
