// FRIDAY · tools/math/math-units · lib/rates
//
// Currency reference rates from Frankfurter v2 (central banks and other official publishers, no key), cached for six
// hours and marked "cached" when the network is down. They are daily reference rates, not the price a bank or a card
// gives: every answer says so. A v2 answer is a list of { date, base, quote, rate }. The coin prices toolkit reads its
// rupee history here too.
const { today, daysBetween, readDay, readSpan, thin } = require("./days.cjs");

const FRANKFURTER = "https://api.frankfurter.dev/v2";
const RATE_TTL = 6 * 60 * 60 * 1000;
const SOURCE = "Frankfurter (central-bank reference rates)";
const CODE = /^[A-Z]{3}$/;
const POINTS = 60;
/** Said first when every currency is listed; the rest follow by their code. */
const MAIN = ["USD", "INR", "EUR", "GBP", "AED", "JPY", "AUD", "CAD", "SGD", "CNY"];

/** Everyday names of the common currencies, so "dollar" and "रुपये" work as well as USD and INR. */
const NAMES = [
  ["USD", /^(?:us )?dollars?$|^\$$|^डॉलर$/iu],
  ["INR", /^(?:indian )?(?:rupees?|rupay[ae]|rupaiy[ae]|rs\.?)$|^₹$|^रुप(?:ये|ए|या)$/iu],
  ["EUR", /^euros?$|^€$|^यूरो$/iu],
  ["GBP", /^(?:british )?pounds?$|^£$|^पाउंड$/iu],
  ["JPY", /^(?:japanese )?yen$|^¥$|^येन$/iu],
  ["AED", /^(?:uae )?dirhams?$|^दिरहम$/iu],
  ["CNY", /^(?:chinese )?yuan$|^युआन$/iu],
  ["SAR", /^(?:saudi )?riyals?$|^रियाल$/iu],
  ["AUD", /^australian dollars?$/iu],
  ["CAD", /^canadian dollars?$/iu],
  ["SGD", /^singapore dollars?$/iu],
];
function codeOf(value) {
  const text = String(value == null ? "" : value)
    .trim()
    .replace(/\s+/g, " ");
  if (CODE.test(text.toUpperCase())) return text.toUpperCase();
  const named = NAMES.find(([, re]) => re.test(text));
  return named ? named[0] : "";
}

const tidy = (n, places) => Number(n.toFixed(places));
/** Enough digits to be useful: 92.23, 0.010843, 1.0709. */
const show = (n) => String(Math.abs(n) >= 1 ? tidy(n, 4) : Number(n.toPrecision(5)));

function createRates(net, deps = {}) {
  const now = deps.now || Date.now;
  const day = () => today(now());
  const old = (res) =>
    res.stale ? { stale: true, note: "Offline: this is the last rate I had." } : {};
  const noRate = (from, to) => ({
    ok: false,
    error: `Frankfurter has no rate for ${from} to ${to}.`,
  });

  async function currency(input) {
    const amount = Number(input.amount);
    if (input.amount == null || !Number.isFinite(amount))
      return { ok: false, error: "Give the amount." };
    const from = codeOf(input.from);
    const to = codeOf(input.to);
    if (!from || !to)
      return { ok: false, error: "Use three-letter currency codes, like USD and INR." };
    let on = null;
    if (input.date) {
      on = readDay(input.date, day());
      if (!on)
        return {
          ok: false,
          error: `“${input.date}” is not a day I can read. Give it like 2024-03-31.`,
        };
      if (on > day())
        return { ok: false, error: `${on} is in the future, and nobody knows that rate yet.` };
      if (on === day()) on = null;
    }
    if (from === to)
      return {
        ok: true,
        amount,
        from,
        to,
        rate: 1,
        result: amount,
        answer: `${amount} ${from} = ${amount} ${to}.`,
      };
    const url = `${FRANKFURTER}/rate/${from}/${to}${on ? `?date=${on}` : ""}`;
    const res = await net.getJson(url, { ttlMs: RATE_TTL });
    if (!res.ok) return res.status === 404 || res.status === 422 ? noRate(from, to) : res;
    const rate = Number(res.body && res.body.rate);
    if (!(rate > 0)) return { ok: false, error: "Frankfurter did not give a rate." };
    const result = tidy(amount * rate, 4);
    return {
      ok: true,
      amount,
      from,
      to,
      rate,
      result,
      date: res.body.date || null,
      cached: Boolean(res.cached),
      ...old(res),
      source: SOURCE,
      answer: `${amount.toLocaleString("en-IN")} ${from} ≈ ${result.toLocaleString("en-IN")} ${to} (1 ${from} = ${rate} ${to}, reference rate of ${res.body.date || "today"}${res.cached ? ", cached" : ""}).`,
    };
  }

  async function rates(input) {
    const base = codeOf(input.base || "EUR");
    if (!base) return { ok: false, error: "Use a three-letter currency code." };
    const asked = Array.isArray(input.symbols) ? input.symbols : [];
    const symbols = asked.map(codeOf).filter(Boolean).slice(0, 40);
    if (asked.length && !symbols.length)
      return { ok: false, error: "Use three-letter currency codes, like USD and INR." };
    const url = `${FRANKFURTER}/rates?base=${base}${symbols.length ? `&quotes=${symbols.join(",")}` : ""}`;
    const res = await net.getJson(url, { ttlMs: RATE_TTL });
    if (!res.ok)
      return res.status === 422 || res.status === 404
        ? {
            ok: false,
            error: `Frankfurter does not know one of these: ${[base, ...symbols].join(", ")}.`,
          }
        : res;
    const table = {};
    const dates = {};
    const place = (code) => (MAIN.includes(code) ? MAIN.indexOf(code) : MAIN.length);
    const rows = (Array.isArray(res.body) ? res.body : []).filter(
      (row) => row && row.quote && row.quote !== base && Number(row.rate) > 0,
    );
    if (!symbols.length) rows.sort((a, b) => place(a.quote) - place(b.quote));
    for (const row of rows) {
      table[row.quote] = Number(row.rate);
      dates[row.quote] = row.date || null;
    }
    const listed = Object.entries(table);
    if (!listed.length) return { ok: false, error: `Frankfurter gave no rates for ${base}.` };
    const days = [...new Set(Object.values(dates).filter(Boolean))].sort();
    const date = days.at(-1) || null;
    return {
      ok: true,
      base,
      date,
      rates: table,
      // Publishers do not all update on the same day: an older rate keeps its own date.
      ...(days.length > 1 && symbols.length
        ? { olderDates: Object.fromEntries(Object.entries(dates).filter(([, d]) => d !== date)) }
        : {}),
      cached: Boolean(res.cached),
      ...old(res),
      source: SOURCE,
      answer: `1 ${base} = ${listed
        .slice(0, 8)
        .map(([q, r]) => `${r} ${q}`)
        .join(
          ", ",
        )}${listed.length > 8 ? ` and ${listed.length - 8} more` : ""}${date ? ` (reference rates of ${date})` : ""}.`,
    };
  }

  /** Every daily rate of one pair between two days: `{ ok, rows: [{ date, rate }], cached, stale? }`. */
  async function daily(from, to, since, until) {
    const url = `${FRANKFURTER}/rates?base=${from}&quotes=${to}&from=${since}&to=${until}`;
    // A span that ends today keeps one copy by its length, so tomorrow offline still has it.
    const length = daysBetween(since, until);
    const res = await net.getJson(url, {
      ttlMs: RATE_TTL,
      ...(until === day() ? { cacheKey: `rates:${from}:${to}:${length}` } : {}),
    });
    if (!res.ok) return res.status === 404 || res.status === 422 ? noRate(from, to) : res;
    const rows = (Array.isArray(res.body) ? res.body : [])
      .filter(
        (row) =>
          row &&
          row.quote === to &&
          Number(row.rate) > 0 &&
          /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
          row.date >= since &&
          row.date <= until,
      )
      .map((row) => ({ date: row.date, rate: Number(row.rate) }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    return { ok: true, rows, cached: Boolean(res.cached), ...(res.stale ? { stale: true } : {}) };
  }

  async function history(input) {
    const from = codeOf(input.from || "USD");
    const to = codeOf(input.to || "INR");
    if (!from || !to)
      return { ok: false, error: "Use three-letter currency codes, like USD and INR." };
    if (from === to) return { ok: false, error: "Give two different currencies." };
    const span = readSpan(input, day());
    if (span.error) return { ok: false, error: span.error };
    const got = await daily(from, to, span.from, span.to);
    if (!got.ok) return got;
    const { rows } = got;
    if (rows.length < 2)
      return {
        ok: false,
        error: `Frankfurter has no ${from} to ${to} rates between ${span.from} and ${span.to}.`,
      };
    const first = rows[0];
    const last = rows.at(-1);
    const high = rows.reduce((a, b) => (b.rate > a.rate ? b : a));
    const low = rows.reduce((a, b) => (b.rate < a.rate ? b : a));
    const average = Number(
      (rows.reduce((sum, row) => sum + row.rate, 0) / rows.length).toPrecision(8),
    );
    const changePct = tidy((last.rate / first.rate - 1) * 100, 2);
    // The history of a currency may begin later than the day asked for.
    const late = Date.parse(first.date) - Date.parse(span.from) > 10 * 86_400_000;
    const move =
      changePct === 0 ? "no change" : `${changePct > 0 ? "up" : "down"} ${Math.abs(changePct)}%`;
    return {
      ok: true,
      from,
      to,
      since: first.date,
      until: last.date,
      start: first.rate,
      end: last.rate,
      changePct,
      high,
      low,
      average,
      days: rows.length,
      points: thin(rows, POINTS),
      cached: got.cached,
      ...(late
        ? { note: `The rates begin on ${first.date}.` }
        : got.stale
          ? { note: "Offline: this is the last copy I had." }
          : {}),
      ...(got.stale ? { stale: true } : {}),
      source: SOURCE,
      answer:
        `1 ${from} went from ${show(first.rate)} ${to} (${first.date}) to ${show(last.rate)} ${to} (${last.date}): ${move}. ` +
        `Highest ${show(high.rate)} on ${high.date}, lowest ${show(low.rate)} on ${low.date}, average ${show(average)}. ` +
        `Daily reference rates, not live market prices.${late ? ` The rates begin on ${first.date}.` : ""}${got.stale ? " Offline: this is the last copy I had." : ""}`,
    };
  }

  return { currency, rates, history, daily };
}

module.exports = { createRates, codeOf, FRANKFURTER, SOURCE };
