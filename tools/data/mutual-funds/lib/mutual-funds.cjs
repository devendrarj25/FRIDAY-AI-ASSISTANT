// FRIDAY · tools/data/mutual-funds · lib/mutual-funds
//
// The actions. The scheme list and today's NAVs come from AMFI, the industry body every fund reports to; the NAV history
// from MFapi.in, checked against AMFI's figure for the same day. AMFI's file is for personal use: this PC fetches it for
// its owner, keeps it only in the workspace cache, and it is never shipped with the app. The owner's holdings are in
// memory/mutual-funds.private.json and their answers are private. Nothing here can buy or sell.
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");
const { politely } = require("../../../knowledge/knowledge/lib/polite.cjs");
const { createStore, newId } = require("../../../productivity/snippets/lib/local-store.cjs");
const {
  today,
  addDays,
  daysBetween,
  readDay,
  readSpan,
  thin,
} = require("../../../math/math-units/lib/days.cjs");
const {
  parseNavAll,
  readName,
  dayIn,
  wordsOf,
  askedFor,
  written,
  named,
  labelOf,
} = require("./schemes.cjs");
const {
  navOn,
  indexFrom,
  jumpIn,
  between,
  periodReturns,
  xirr,
  sipOn,
  units3,
  rupees,
} = require("./returns.cjs");

const MFAPI = "https://api.mfapi.in/mf";
const AMFI = "https://portal.amfiindia.com/spages/NAVAll.txt";
const HOUR = 3_600_000;
const INDIA = "Asia/Kolkata";
const NOTE = "Information, not advice; past returns do not promise future returns.";
const IDCW_NOTE =
  "This is an IDCW option: money it paid out is not counted, so its real return was higher.";
const JUMP_NOTE = (day) =>
  `The NAV jumped on ${day}, most likely a new face value, so nothing is counted across that day.`;
const OFFLINE_NOTE = "Offline: this is the last copy I had.";
const POINTS = 40;
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const money = (n) =>
  `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: Math.abs(n) < 1000 ? 2 : 0 })}`;
const signed = (n) => `${n > 0 ? "+" : ""}${n}%`;

/**
 * How long a NAV copy stays good: until the next hour at which new NAVs appear. Funds report between 9 and 11 at night
 * in India, funds of funds by 10 in the morning.
 */
function navTtl(at) {
  const intoDay = (at + 5.5 * HOUR) % (24 * HOUR);
  const last = [23, 22, 21, 10, 0].find((hour) => intoDay >= hour * HOUR);
  return Math.max(60_000, intoDay - last * HOUR);
}

function create(deps = {}) {
  const now = deps.now || Date.now;
  const day = () => today(now(), INDIA);
  const net = politely(createNet({ ...deps, toolkit: "mutual-funds" }), deps);
  const store = createStore({
    root: deps.root,
    file: "mutual-funds.private.json",
    what: "mutual fund holdings",
    empty: () => ({ version: 1, entries: [] }),
  });

  /* ------------------------------------------------------------ sources */

  /** AMFI's list: `{ ok, rows, date, stale? }`. Read once for one call. */
  let amfiCall = null;
  function amfi() {
    amfiCall ??= net
      .getText(AMFI, {
        ttlMs: navTtl(now()),
        maxBytes: 12 * 1024 * 1024,
        timeoutMs: 45_000,
        remember: false,
      })
      .then((res) => {
        if (!res.ok) return res;
        const list = res.truncated ? null : parseNavAll(res.body);
        return list
          ? { ok: true, ...list, ...(res.stale ? { stale: true } : {}) }
          : fail("AMFI's list came in a form I cannot read.");
      });
    return amfiCall;
  }

  /**
   * NAV rows of one scheme from MFapi, oldest first: `{ ok, meta, rows, stale? }`. Without days it is the whole
   * history. The last days always share one cached copy, so an offline day still has the newest one.
   */
  async function history(code, from, to) {
    const span = from ? `?startDate=${from}&endDate=${to || day()}` : "";
    const res = await net.getJson(`${MFAPI}/${code}${span}`, {
      ttlMs: navTtl(now()),
      ...(from && (to || day()) >= day() ? { cacheKey: `recent:${code}` } : {}),
      timeoutMs: 30_000,
      remember: false,
    });
    if (!res.ok)
      return res.status === 404
        ? fail(`MFapi.in knows no scheme ${code}.`, { notFound: true })
        : res;
    const body = res.body && typeof res.body === "object" ? res.body : {};
    const byDay = new Map();
    for (const row of Array.isArray(body.data) ? body.data : []) {
      const date = dayIn(row && row.date);
      const nav = Number(row && row.nav);
      if (date && nav > 0) byDay.set(date, nav);
    }
    const rows = [...byDay]
      .map(([date, nav]) => ({ date, nav }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    return { ok: true, meta: body.meta || {}, rows, ...(res.stale ? { stale: true } : {}) };
  }

  const fromMeta = (meta, code) => ({
    code: Number(code),
    ...readName(meta.scheme_name),
    variant: "",
    category: String(meta.scheme_category || ""),
    house: String(meta.fund_house || ""),
    isins: [meta.isin_growth, meta.isin_div_reinvestment].filter(Boolean),
  });

  /** MFapi's own search, for when AMFI cannot be read (it also has funds closed long ago, at most 15 of them). */
  async function searchMfapi(words) {
    const query = written(words);
    const res = await net.getJson(`${MFAPI}/search?q=${encodeURIComponent(query)}`, {
      ttlMs: 24 * HOUR,
    });
    if (!res.ok) return res;
    const rows = (Array.isArray(res.body) ? res.body : [])
      .filter((row) => row && /^\d+$/.test(String(row.schemeCode)))
      .map((row) => ({
        ...fromMeta({ scheme_name: row.schemeName }, row.schemeCode),
        closed: false,
      }));
    return { ok: true, rows };
  }

  const pub = (row) => ({
    code: row.code,
    name: labelOf(row),
    ...(row.category ? { category: row.category } : {}),
    ...(row.house ? { house: row.house } : {}),
    ...(row.nav ? { nav: row.nav, date: row.date } : {}),
    ...(row.closed ? { closed: true } : {}),
  });

  /** Direct before regular and growth before the rest, exact names first. */
  const order = (a, b) =>
    Number(Boolean(a.row.closed)) - Number(Boolean(b.row.closed)) ||
    a.extra - b.extra ||
    a.row.fund.localeCompare(b.row.fund, "en") ||
    Number(a.row.plan !== "direct") - Number(b.row.plan !== "direct") ||
    Number(a.row.option !== "growth") - Number(b.row.option !== "growth") ||
    a.row.code - b.row.code;

  /**
   * The one scheme meant by a code, an ISIN or a name: `{ row, assumed? }` or `{ answer }`. Without a word about it the
   * direct plan with growth is taken, and the answer says so.
   */
  async function resolve(words, input = {}) {
    const text = String(words == null ? "" : words).trim();
    if (!text) return { answer: fail("Say which fund: its name, its AMFI code or its ISIN.") };
    const list = await amfi();
    if (/^\d{4,7}$/.test(text)) {
      const row = list.ok ? list.rows.find((r) => r.code === Number(text)) : null;
      if (row) return { row, list };
      const got = await history(text, addDays(day(), -15));
      if (!got.ok) return { answer: got };
      return got.meta.scheme_name
        ? { row: fromMeta(got.meta, text), list }
        : { answer: fail(`No fund has the code ${text}.`, { notFound: true }) };
    }
    if (/^INF[0-9A-Z]{9}$/i.test(text)) {
      if (!list.ok) return { answer: list };
      const row = list.rows.find((r) => r.isins.includes(text.toUpperCase()));
      return row
        ? { row, list }
        : { answer: fail(`No fund in AMFI's list has the ISIN ${text.toUpperCase()}.`) };
    }
    let rows = list.ok ? list.rows : null;
    if (!rows) {
      const found = await searchMfapi(text);
      if (!found.ok) return { answer: found };
      rows = found.rows;
    }
    let hits = named(rows, text);
    if (hits.some((hit) => !hit.row.closed)) hits = hits.filter((hit) => !hit.row.closed);
    if (!hits.length)
      return {
        answer: fail(
          `No fund matches “${text}”. Try the words of its name, like parag parikh flexi cap.`,
          {
            notFound: true,
          },
        ),
      };
    // The name said exactly wins over longer names that also hold the words.
    const least = Math.min(...hits.map((hit) => hit.extra));
    const funds = new Set(hits.map((hit) => hit.row.fund));
    if (funds.size > 1 && least === 0) hits = hits.filter((hit) => hit.extra === 0);
    const asked = askedFor(text);
    const plan = input.plan || asked.plan;
    const option = input.option || asked.option;
    const assumed = [];
    const narrow = (key, wanted, usual) => {
      const kept = hits.filter((hit) => hit.row[key] === (wanted || usual));
      if (kept.length) {
        if (!wanted && kept.length < hits.length)
          assumed.push(`${usual} ${key === "plan" ? "plan" : "option"}`);
        hits = kept;
      } else if (wanted) hits = [];
    };
    narrow("plan", plan, "direct");
    narrow("option", option, "growth");
    if (!hits.length)
      return {
        answer: fail(
          `“${text}” has no ${[plan && `${plan} plan`, option].filter(Boolean).join(", ")} scheme.`,
          { notFound: true },
        ),
      };
    if (hits.length > 1) {
      const choices = hits
        .sort(order)
        .slice(0, 8)
        .map((hit) => pub(hit.row));
      return {
        answer: fail(
          `${hits.length} schemes match “${text}”: ${choices.map((c) => `${c.name} (${c.code})`).join("; ")}${hits.length > choices.length ? "; and more" : ""}. Say the full name or the code.`,
          { needsChoice: true, choices },
        ),
      };
    }
    return {
      row: hits[0].row,
      list,
      ...(assumed.length ? { assumed: assumed.join(" and the ") } : {}),
    };
  }

  const assumedText = (got) => (got.assumed ? ` I took the ${got.assumed}.` : "");

  /** The whole usable history of a scheme, brought up to AMFI's latest NAV. */
  async function fullHistory(got) {
    const res = await history(got.row.code);
    if (!res.ok) return res;
    const rows = res.rows;
    if (!rows.length) return fail(`There is no NAV history for ${labelOf(got.row)}.`);
    // Only a NAV of the next days is appended; a gap would mean the two sources speak of different things.
    if (
      got.row.nav &&
      got.row.date > rows.at(-1).date &&
      daysBetween(rows.at(-1).date, got.row.date) <= 10
    )
      rows.push({ date: got.row.date, nav: got.row.nav });
    const stale = Boolean(res.stale || (got.list && got.list.stale));
    return { ok: true, rows, meta: res.meta, ...(stale ? { stale: true } : {}) };
  }

  /* ------------------------------------------------------------ actions */

  async function search(input) {
    const text = String(input.query || "").trim();
    const wanted = wordsOf(text);
    if (!wanted.length) return fail("Say the words of the fund's name, like nifty 50 index.");
    const list = await amfi();
    let source = "AMFI";
    let rows = list.ok ? list.rows : null;
    if (!rows) {
      const found = await searchMfapi(text);
      if (!found.ok) return found;
      rows = found.rows;
      source = "MFapi.in";
    }
    const asked = askedFor(text);
    const plan = input.plan || asked.plan;
    const option = input.option || asked.option;
    const fits = ({ row }) =>
      (!plan || row.plan === plan) &&
      (!option || row.option === option) &&
      (input.closed || !row.closed);
    let hits = named(rows, text).filter(fits);
    // "small cap funds": the category, when no name has the words.
    if (!hits.length)
      hits = rows
        .filter((row) => {
          const have = wordsOf(`${row.category} ${row.house}`);
          return wanted.every((word) => have.includes(word));
        })
        .map((row) => ({ row, extra: 0 }))
        .filter(fits);
    if (!hits.length)
      return fail(
        `No ${input.closed ? "" : "open "}fund matches “${text}”.${input.closed ? "" : " Ask for closed funds too if it is an old one."}`,
        { notFound: true },
      );
    hits.sort(order);
    // One line for each fund, its direct growth scheme first; every scheme when a plan or option is asked for.
    const funds = new Map();
    for (const { row } of hits) {
      const key = plan && option ? row.code : row.fund;
      const at = funds.get(key);
      if (at) at.schemes += 1;
      else funds.set(key, { ...pub(row), schemes: 1 });
    }
    const all = [...funds.values()];
    const shown = all.slice(0, input.limit || 10);
    return {
      ok: true,
      count: all.length,
      funds: shown,
      source,
      ...(list.stale ? { stale: true, note: OFFLINE_NOTE } : {}),
      answer: `${all.length} fund${all.length === 1 ? "" : "s"} match${all.length === 1 ? "es" : ""} “${text}”${all.length > shown.length ? `, the first ${shown.length}` : ""}: ${shown
        .map((f) => `${f.name} (${f.code}${f.nav ? `, NAV ₹${f.nav} on ${f.date}` : ""})`)
        .join("; ")}.${list.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  async function nav(input) {
    const got = await resolve(input.fund, input);
    if (got.answer) return got.answer;
    const { row } = got;
    let on = null;
    if (input.date) {
      on = readDay(input.date, day());
      if (!on) return fail(`“${input.date}” is not a day I can read. Give it like 2024-03-31.`);
      if (on > day()) return fail(`${on} is in the future.`);
    }
    const upTo = on || day();
    const res = await history(row.code, addDays(upTo, -15), addDays(upTo, on ? 0 : 5));
    const known = res.ok ? res.rows : [];
    // AMFI's figure is the official one: it replaces MFapi's for the same day and adds a newer day.
    let differs = null;
    if (!on && row.nav && (!known.length || row.date >= known.at(-1).date)) {
      const last = known.at(-1);
      if (last && last.date === row.date) {
        if (Math.abs(last.nav - row.nav) > 0.0002 * row.nav) differs = last.nav;
        last.nav = row.nav;
      } else known.push({ date: row.date, nav: row.nav });
    }
    const last = known.at(-1);
    if (!last)
      return res.ok
        ? fail(`There is no NAV for ${labelOf(row)} ${on ? `near ${on}` : "in the last days"}.`)
        : res;
    const before = known.at(-2);
    const change = before && last.nav / before.nav < 4 ? between(before, last).changePct : null;
    const stale = Boolean(got.list && got.list.stale) || (res.ok && Boolean(res.stale));
    return {
      ok: true,
      ...pub(row),
      nav: last.nav,
      date: last.date,
      ...(change === null ? {} : { changePct: change, previousDate: before.date }),
      official: Boolean(!on && row.nav && row.date === last.date),
      ...(differs === null
        ? {}
        : { note: `MFapi.in shows ${differs} for that day; the figure here is AMFI's.` }),
      ...(got.assumed ? { assumed: got.assumed } : {}),
      ...(stale ? { stale: true } : {}),
      source: !on && row.nav && row.date === last.date ? "AMFI" : "MFapi.in",
      answer:
        `${labelOf(row)}: NAV ₹${last.nav} on ${last.date}` +
        `${change === null ? "" : ` (${signed(change)} from ${before.date})`}.` +
        `${row.closed ? " This scheme no longer reports a NAV." : ""}${assumedText(got)}${stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  async function navHistory(input) {
    const got = await resolve(input.fund, input);
    if (got.answer) return got.answer;
    const span = readSpan(input, day());
    if (span.error) return fail(span.error);
    const full = await fullHistory(got);
    if (!full.ok) return full;
    let rows = full.rows.filter((row) => row.date >= span.from && row.date <= span.to);
    if (rows.length < 2)
      return fail(
        `${labelOf(got.row)} has no NAVs between ${span.from} and ${span.to}; it has them from ${full.rows[0].date} to ${full.rows.at(-1).date}.`,
      );
    const jump = jumpIn(rows);
    if (jump) rows = rows.slice(indexFrom(rows, jump));
    const first = rows[0];
    const last = rows.at(-1);
    const high = rows.reduce((a, b) => (b.nav > a.nav ? b : a));
    const low = rows.reduce((a, b) => (b.nav < a.nav ? b : a));
    const moved = between(first, last);
    const notes = [
      ...(jump ? [JUMP_NOTE(jump)] : []),
      ...(!jump && first.date === full.rows[0].date && daysBetween(span.from, first.date) > 10
        ? [`Its NAVs begin on ${first.date}.`]
        : []),
      ...(got.row.option === "idcw" ? [IDCW_NOTE] : []),
      ...(full.stale ? [OFFLINE_NOTE] : []),
    ];
    return {
      ok: true,
      ...pub(got.row),
      nav: last.nav,
      date: last.date,
      ...moved,
      high,
      low,
      count: rows.length,
      points: thin(rows, POINTS),
      ...(got.assumed ? { assumed: got.assumed } : {}),
      ...(full.stale ? { stale: true } : {}),
      ...(notes.length ? { notes } : {}),
      source: "MFapi.in",
      answer:
        `${labelOf(got.row)}: ₹${first.nav} on ${first.date}, ₹${last.nav} on ${last.date} (${signed(moved.changePct)}` +
        `${moved.yearlyPct === undefined ? "" : `, ${moved.yearlyPct}% a year`}). Highest ₹${high.nav} on ${high.date}, lowest ₹${low.nav} on ${low.date}.` +
        `${assumedText(got)}${notes.length ? ` ${notes.join(" ")}` : ""} ${NOTE}`,
    };
  }

  const said = (row) =>
    row.yearlyPct === undefined ? signed(row.changePct) : `${signed(row.yearlyPct)} a year`;

  async function returns(input) {
    const got = await resolve(input.fund, input);
    if (got.answer) return got.answer;
    const full = await fullHistory(got);
    if (!full.ok) return full;
    const made = periodReturns(full.rows);
    if (!made.sinceStart) return fail(`${labelOf(got.row)} has only one NAV so far.`);
    const notes = [
      ...(made.jump ? [JUMP_NOTE(made.jump)] : []),
      ...(got.row.option === "idcw" ? [IDCW_NOTE] : []),
      ...(got.row.closed ? ["This scheme no longer reports a NAV."] : []),
      ...(full.stale ? [OFFLINE_NOTE] : []),
    ];
    return {
      ok: true,
      ...pub(got.row),
      nav: full.rows.at(-1).nav,
      date: made.asOf,
      returns: made.rows,
      sinceStart: made.sinceStart,
      ...(got.assumed ? { assumed: got.assumed } : {}),
      ...(full.stale ? { stale: true } : {}),
      ...(notes.length ? { notes } : {}),
      source: "MFapi.in, AMFI",
      answer:
        `${labelOf(got.row)}, up to ${made.asOf}: ${made.rows.map((row) => `${row.period} ${said(row)}`).join(", ")}${made.rows.length ? ", " : ""}` +
        `since ${made.sinceStart.from} ${said(made.sinceStart)}.${assumedText(got)}${notes.length ? ` ${notes.join(" ")}` : ""} ${NOTE}`,
    };
  }

  async function backtest(input) {
    const monthly = Number(input.monthly);
    if (!(monthly >= 1)) return fail("Give the amount of each month, like 5000.");
    const got = await resolve(input.fund, input);
    if (got.answer) return got.answer;
    const span = readSpan(input, day(), { years: 5 });
    if (span.error) return fail(span.error);
    const full = await fullHistory(got);
    if (!full.ok) return full;
    const jump = jumpIn(full.rows);
    const rows = jump ? full.rows.slice(indexFrom(full.rows, jump)) : full.rows;
    const since = span.from < rows[0].date ? rows[0].date : span.from;
    const made = sipOn(rows, {
      monthly,
      since,
      until: span.to,
      stepUpPct: Number(input.stepUpPct) || 0,
    });
    if (!made)
      return fail(
        `${labelOf(got.row)} has no NAVs to buy at between ${span.from} and ${span.to}; it has them from ${rows[0].date} to ${rows.at(-1).date}.`,
      );
    const late = daysBetween(span.from, since) > 10;
    const notes = [
      ...(jump && span.from < jump ? [JUMP_NOTE(jump)] : []),
      ...(late && !(jump && span.from < jump)
        ? [`The fund's NAVs begin on ${since}, so the SIP begins there.`]
        : []),
      ...(got.row.option === "idcw" ? [IDCW_NOTE] : []),
      ...(full.stale ? [OFFLINE_NOTE] : []),
    ];
    return {
      ok: true,
      ...pub(got.row),
      monthly,
      ...(input.stepUpPct ? { stepUpPct: input.stepUpPct } : {}),
      ...made,
      ...(got.assumed ? { assumed: got.assumed } : {}),
      ...(full.stale ? { stale: true } : {}),
      ...(notes.length ? { notes } : {}),
      source: "MFapi.in, AMFI",
      answer:
        `A SIP of ${money(monthly)} a month in ${labelOf(got.row)} from ${made.from} to ${made.to}` +
        `${input.stepUpPct ? `, raised ${input.stepUpPct}% every year,` : ""}: ${made.instalments} instalments, ${money(made.invested)} put in, worth ${money(made.value)} ` +
        `(${made.gain >= 0 ? "gain" : "loss"} ${money(Math.abs(made.gain))}${made.xirrPct === undefined ? "" : `, ${made.xirrPct}% a year`}). ` +
        `The same money all at once on the first day would be ${money(made.allAtOnce)}. Stamp duty, exit load and tax are not counted.` +
        `${assumedText(got)}${notes.length ? ` ${notes.join(" ")}` : ""} ${NOTE}`,
    };
  }

  async function compare(input) {
    const asked = [
      ...new Set(
        [input.fund, input.other, ...(input.others || [])]
          .map((name) => String(name || "").trim())
          .filter(Boolean),
      ),
    ];
    if (asked.length < 2) return fail("Name at least two funds to compare.");
    if (asked.length > 5) return fail("Compare at most five funds at once.");
    const funds = [];
    for (const name of asked) {
      const got = await resolve(name, input);
      if (got.answer) return { ...got.answer, fund: name };
      if (funds.some((f) => f.got.row.code === got.row.code))
        return fail(
          `“${name}” and “${funds.find((f) => f.got.row.code === got.row.code).name}” are the same scheme.`,
        );
      const full = await fullHistory(got);
      if (!full.ok) return { ...full, fund: name };
      const jump = jumpIn(full.rows);
      funds.push({
        name,
        got,
        full,
        rows: jump ? full.rows.slice(indexFrom(full.rows, jump)) : full.rows,
      });
    }
    // Every fund is measured to the same last day, so none gains from a newer NAV.
    const until = funds.map((f) => f.rows.at(-1).date).sort()[0];
    const since = funds
      .map((f) => f.rows[0].date)
      .sort()
      .at(-1);
    if (since >= until)
      return fail("These funds never had a NAV in the same time, so they cannot be compared.");
    const rows = funds.map((f) => {
      const upTo = f.rows.slice(0, indexFrom(f.rows, addDays(until, 1)));
      const made = periodReturns(upTo);
      const start = navOn(upTo, since) || upTo[indexFrom(upTo, since)];
      return {
        ...pub(f.got.row),
        returns: made.rows,
        together: start && start.date < upTo.at(-1).date ? between(start, upTo.at(-1)) : null,
      };
    });
    const labels = [...new Set(rows.flatMap((row) => row.returns.map((r) => r.period)))].filter(
      (label) => rows.every((row) => row.returns.some((r) => r.period === label)),
    );
    const table = labels.map((period) => ({
      period,
      values: rows.map((row) => {
        const r = row.returns.find((x) => x.period === period);
        return r.yearlyPct === undefined ? r.changePct : r.yearlyPct;
      }),
      yearly: rows[0].returns.find((r) => r.period === period).yearlyPct !== undefined,
    }));
    const best = (values) => rows[values.indexOf(Math.max(...values))].name;
    const assumed = funds.some((f) => f.got.assumed);
    const notes = [
      ...(new Set(rows.map((row) => row.category).filter(Boolean)).size > 1
        ? ["They are of different categories, so they carry different risk."]
        : []),
      ...(funds.some((f) => f.got.row.option === "idcw")
        ? ["Money an IDCW option paid out is not counted."]
        : []),
      ...(assumed ? ["Where you did not say, I took the direct plan with growth."] : []),
      ...(funds.some((f) => f.full.stale) ? [OFFLINE_NOTE] : []),
    ];
    return {
      ok: true,
      until,
      since,
      funds: rows,
      table,
      ...(funds.some((f) => f.full.stale) ? { stale: true } : {}),
      ...(notes.length ? { notes } : {}),
      source: "MFapi.in, AMFI",
      answer:
        `Up to ${until}. ${rows.map((row, i) => `${row.name}: ${table.map((t) => `${t.period} ${signed(t.values[i])}${t.yearly ? " a year" : ""}`).join(", ") || "too new for the usual periods"}`).join(". ")}.` +
        `${table.length ? ` Over ${table.at(-1).period} ${best(table.at(-1).values)} did best.` : ""}` +
        `${notes.length ? ` ${notes.join(" ")}` : ""} ${NOTE}`,
    };
  }

  /* ------------------------------------------------------------ the owner's holdings */

  const lineOf = (entry) =>
    `${entry.kind === "sell" ? "sold" : "bought"} ${entry.units} units of ${entry.name}${entry.date ? ` on ${entry.date}` : ""}${entry.amount ? ` for ${money(entry.amount)}` : ""}`;

  /** The entries by scheme: units held, money in and out, and whether every entry has its day and amount. */
  function positions(entries) {
    const byCode = new Map();
    for (const entry of entries) {
      const at = byCode.get(entry.code) || {
        code: entry.code,
        name: entry.name,
        units: 0,
        paid: 0,
        received: 0,
        complete: true,
        amounts: true,
        entries: [],
      };
      const sell = entry.kind === "sell";
      at.units += sell ? -entry.units : entry.units;
      if (entry.amount) at[sell ? "received" : "paid"] += entry.amount;
      else at.amounts = false;
      if (!entry.date || !entry.amount) at.complete = false;
      at.entries.push(entry);
      byCode.set(entry.code, at);
    }
    return [...byCode.values()].map((at) => ({
      ...at,
      units: Math.round(at.units * 1000) / 1000,
      paid: rupees(at.paid),
      received: rupees(at.received),
    }));
  }

  async function holdingsAdd(input) {
    const amount = input.amount == null ? null : rupees(Number(input.amount));
    let units = input.units == null ? null : Math.round(Number(input.units) * 1000) / 1000;
    if (amount !== null && !(amount > 0)) return fail("The amount must be more than zero.");
    if (units !== null && !(units > 0)) return fail("The units must be more than zero.");
    if (units === null && amount === null)
      return fail("Say how many units, or the amount and the day it was bought.");
    let date = null;
    if (input.date) {
      date = readDay(input.date, day());
      if (!date) return fail(`“${input.date}” is not a day I can read. Give it like 2024-03-31.`);
      if (date > day()) return fail(`${date} is in the future.`);
    }
    if (units === null && !date)
      return fail("Say the day it was bought, so I can look up that day's NAV.");
    const kind = input.kind === "sell" ? "sell" : "buy";
    // A test of the tool with its example never writes into the owner's list.
    if (input.probe) return { ok: true, probe: true, would: "holdings_add", file: store.where };
    const got = await resolve(input.fund, input);
    if (got.answer) return got.answer;
    const { row } = got;
    let price = null;
    if (date && (units === null || amount === null)) {
      const res = await history(row.code, date, addDays(date, 10));
      price = res.ok ? res.rows[0] || null : null;
      if (!price && units === null)
        return res.ok
          ? fail(
              `There is no NAV for ${labelOf(row)} on or just after ${date}. Give the units instead.`,
            )
          : fail(
              `${res.error} Give the units to save it without the NAV.`,
              res.offline ? { offline: true } : {},
            );
    }
    if (units === null) units = units3(amount / price.nav);
    if (!(units > 0)) return fail("That amount buys less than a thousandth of a unit.");
    const worked = amount === null && price ? rupees(units * price.nav) : null;
    const entry = {
      id: newId("mf"),
      code: row.code,
      name: labelOf(row),
      kind,
      units,
      amount: amount ?? worked,
      date: price ? price.date : date,
      addedAt: new Date(now()).toISOString(),
    };
    return store.update((state) => {
      const held = positions(state.entries).find((p) => p.code === row.code);
      if (kind === "sell" && units > (held ? held.units : 0) + 1e-6)
        return fail(
          `You have ${held ? held.units : 0} units of ${entry.name} saved, so ${units} cannot be sold.`,
        );
      state.entries.push(entry);
      const left = positions(state.entries).find((p) => p.code === row.code);
      return {
        ok: true,
        entry,
        unitsNow: left.units,
        ...(price ? { navUsed: price.nav, navDate: price.date } : {}),
        answer:
          `Saved on this PC: ${lineOf(entry)}${price ? ` (NAV ₹${price.nav} of ${price.date}${amount !== null && input.units == null ? "; your statement may differ slightly for stamp duty" : ""})` : ""}. ` +
          `You now have ${left.units} units.${assumedText(got)}` +
          `${entry.amount ? "" : " Without the amount paid I cannot tell the gain."}`,
      };
    });
  }

  async function holdingsList() {
    const { entries } = store.read();
    if (!entries.length)
      return { ok: true, holdings: [], answer: "No mutual fund holdings are saved yet." };
    const holdings = positions(entries);
    return {
      ok: true,
      holdings,
      answer: `${holdings
        .map(
          (p) =>
            `${p.name}: ${p.units} units${p.amounts ? `, ${money(p.paid)} paid${p.received ? `, ${money(p.received)} received` : ""}` : ""}`,
        )
        .join("; ")}.`,
    };
  }

  async function holdingsValue() {
    const { entries } = store.read();
    if (!entries.length) return fail("No mutual fund holdings are saved yet. Add one first.");
    const all = positions(entries);
    const list = await amfi();
    const rows = [];
    const missing = [];
    let stale = Boolean(list.stale);
    for (const p of all) {
      let price = list.ok ? list.rows.find((row) => row.code === p.code) : null;
      if (!price && p.units > 0) {
        const res = await history(p.code, addDays(day(), -15));
        price = res.ok ? res.rows.at(-1) : null;
        if (res.ok && res.stale) stale = true;
      }
      if (!price && p.units > 0) {
        missing.push(p.name);
        continue;
      }
      const value = price ? rupees(p.units * price.nav) : 0;
      const gain = p.amounts ? rupees(value + p.received - p.paid) : null;
      rows.push({
        code: p.code,
        name: p.name,
        units: p.units,
        ...(price ? { nav: price.nav, date: price.date } : {}),
        value,
        ...(p.amounts ? { paid: p.paid, received: p.received, gain } : {}),
        flows: p.complete
          ? [
              ...p.entries.map((e) => ({
                date: e.date,
                amount: e.kind === "sell" ? e.amount : -e.amount,
              })),
              ...(value ? [{ date: price.date, amount: value }] : []),
            ]
          : null,
      });
    }
    if (!rows.length)
      return fail(`Today's NAVs could not be read${list.ok ? "" : `: ${list.error}`}`, {
        ...(list.offline ? { offline: true } : {}),
      });
    /** A yearly rate only over money that was in for a year or more on some part. */
    const rateOf = (flows) => {
      const days = flows.map((f) => f.date).sort();
      const rate = daysBetween(days[0], days.at(-1)) >= 365 ? xirr(flows) : null;
      return rate === null ? {} : { xirrPct: Math.round(rate * 1e4) / 100 };
    };
    const value = rupees(rows.reduce((sum, row) => sum + row.value, 0));
    const known = rows.every((row) => row.gain !== undefined);
    const paid = rupees(rows.reduce((sum, row) => sum + (row.paid || 0), 0));
    const received = rupees(rows.reduce((sum, row) => sum + (row.received || 0), 0));
    const gain = rupees(value + received - paid);
    const total = {
      value,
      ...(known
        ? { paid, received, gain, gainPct: paid ? Math.round((gain / paid) * 1e4) / 100 : 0 }
        : {}),
      ...(rows.every((row) => row.flows) ? rateOf(rows.flatMap((row) => row.flows)) : {}),
    };
    const holdings = rows.map(({ flows, ...row }) => ({ ...row, ...(flows ? rateOf(flows) : {}) }));
    const oldest = rows
      .map((row) => row.date)
      .filter(Boolean)
      .sort()[0];
    return {
      ok: true,
      total,
      holdings,
      ...(missing.length ? { missing } : {}),
      ...(stale ? { stale: true } : {}),
      answer:
        `Your mutual funds are worth ${money(value)}${oldest ? ` (NAVs of ${oldest}${rows.some((row) => row.date && row.date !== oldest) ? " or later" : ""})` : ""}` +
        `${known ? `: ${money(paid)} paid${received ? `, ${money(received)} received` : ""}, ${gain >= 0 ? "gain" : "loss"} ${money(Math.abs(gain))} (${signed(total.gainPct)})` : ""}` +
        `${total.xirrPct === undefined ? "" : `, ${total.xirrPct}% a year`}. ` +
        `${holdings.map((row) => `${row.name}: ${money(row.value)}`).join("; ")}.` +
        `${known ? "" : " The gain is left out because an amount paid is not saved."}` +
        `${missing.length ? ` No NAV was found for ${missing.join(", ")}, so it is not in the total.` : ""}${stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  async function holdingsRemove(input) {
    const id = String(input.id || "").trim();
    const words = String(input.fund || "").trim();
    if (!id && !words) return fail("Say which fund, or the id of the entry.");
    if (input.probe) return { ok: true, probe: true, would: "holdings_remove", file: store.where };
    return store.update((state) => {
      let gone;
      if (id) gone = state.entries.filter((entry) => entry.id === id);
      else {
        const wanted = wordsOf(words);
        const asked = askedFor(words);
        gone = state.entries.filter((entry) =>
          /^\d{4,7}$/.test(words)
            ? entry.code === Number(words)
            : wanted.length > 0 &&
              wanted.every((word) => wordsOf(entry.name).includes(word)) &&
              (!asked.plan || askedFor(entry.name).plan === asked.plan),
        );
      }
      if (!gone.length)
        return fail(id ? `No entry has the id ${id}.` : `No saved holding matches “${words}”.`, {
          notFound: true,
        });
      const codes = new Set(gone.map((entry) => entry.code));
      if (!id && (codes.size > 1 || (gone.length > 1 && !input.all)))
        return fail(
          `${gone.length} entries match: ${gone
            .slice(0, 10)
            .map((entry) => `${lineOf(entry)} (${entry.id})`)
            .join("; ")}. Give the id${codes.size > 1 ? "" : ", or say all of them"}.`,
          {
            needsChoice: true,
            choices: gone.slice(0, 10).map((entry) => ({ id: entry.id, name: lineOf(entry) })),
          },
        );
      const left = state.entries.filter((entry) => !gone.includes(entry));
      const short = positions(left).find((p) => p.units < -1e-6);
      if (short)
        return fail(
          `Without it more units of ${short.name} would be sold than bought. Remove the sale first.`,
        );
      state.entries = left;
      return {
        ok: true,
        removed: gone,
        answer: `Removed from the list on this PC: ${gone.map(lineOf).join("; ")}. The fund itself is not touched.`,
      };
    });
  }

  return {
    search,
    nav,
    history: navHistory,
    returns,
    sip_backtest: backtest,
    compare,
    holdings_add: holdingsAdd,
    holdings_list: holdingsList,
    holdings_value: holdingsValue,
    holdings_remove: holdingsRemove,
  };
}

module.exports = { create, navTtl };
