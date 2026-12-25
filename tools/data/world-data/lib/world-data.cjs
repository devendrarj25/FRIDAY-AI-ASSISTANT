// FRIDAY · tools/data/world-data · lib/world-data
//
// The actions over the World Bank's Indicators API (version 2, no key). An answer is a pair [about, rows]; an error is
// [{ message }], and a value may be null for a year nobody reported. Years are checked again here, because the service
// answers with every year when it does not like the ones asked for. Kept for a week; figures change a few times a year.
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");
const { politely, HOUR } = require("../../../knowledge/knowledge/lib/polite.cjs");
const { CODE, kindOf, knownIndicator, nearIndicators, countryCode, tidy } = require("./words.cjs");

const API = "https://api.worldbank.org/v2";
const DAY = 24 * HOUR;
const FIRST_YEAR = 1960;
const SOURCE = "World Bank";
const OFFLINE_NOTE = "Offline: this is the last copy I had.";
const PROFILE = [
  "SP.POP.TOTL",
  "NY.GDP.MKTP.CD",
  "NY.GDP.MKTP.KD.ZG",
  "NY.GDP.PCAP.CD",
  "FP.CPI.TOTL.ZG",
  "SL.UEM.TOTL.ZS",
  "SP.DYN.LE00.IN",
  "SE.ADT.LITR.ZS",
  "IT.NET.USER.ZS",
  "SP.URB.TOTL.IN.ZS",
  "AG.SRF.TOTL.K2",
  "EN.GHG.CO2.PC.CE.AR5",
];
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const clean = (text, most = 300) =>
  String(text == null ? "" : text)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, most);
const pct = (n) => Math.round(n * 1e4) / 100;

/** 3.91 trillion, 146.39 crore (1.46 billion), 2.4%, 72.0 years. */
function write(value, kind) {
  const size = Math.abs(value);
  const short = () => {
    for (const [least, word] of [
      [1e12, "trillion"],
      [1e9, "billion"],
      [1e6, "million"],
    ])
      if (size >= least) return `${(value / least).toFixed(2)} ${word}`;
    return value.toLocaleString("en-US", {
      maximumFractionDigits: size >= 1000 ? 0 : size >= 1 ? 2 : 4,
    });
  };
  if (kind === "percent") return `${value.toFixed(1)}%`;
  if (kind === "money") return `$${short()}`.replace("$-", "-$");
  if (kind === "years") return `${value.toFixed(1)} years`;
  if (kind === "count")
    return size >= 1e7 ? `${(value / 1e7).toFixed(2)} crore (${short()})` : short();
  return short();
}

function create(deps = {}) {
  const now = deps.now || Date.now;
  const thisYear = () => new Date(now()).getFullYear();
  const base = createNet({ ...deps, toolkit: "world-data" });
  const net = politely(base, deps);

  /** `[about, rows]` read as `{ ok, about, rows, stale? }`. */
  async function ask(path, query = {}, options = {}) {
    const params = Object.entries({ format: "json", per_page: 1000, ...query })
      .map(([key, value]) => `${key}=${value}`)
      .join("&");
    const send = () =>
      net.getJson(`${API}/${path}?${params}`, { ttlMs: 7 * DAY, timeoutMs: 20_000, ...options });
    let res = await send();
    // This service now and then never answers one request and answers the next at once.
    if (!res.ok && res.timedOut) res = await send();
    if (!res.ok) return res;
    const [about, rows] = Array.isArray(res.body) ? res.body : [];
    if (about && about.message) {
      const why = clean(about.message[0] && about.message[0].value, 160);
      return fail(`The World Bank did not accept this: ${why || "no reason given"}`, {
        refused: true,
      });
    }
    if (!about) return fail("The World Bank sent an answer I cannot read.");
    return {
      ok: true,
      about,
      rows: Array.isArray(rows) ? rows : [],
      ...(res.stale ? { stale: true } : {}),
    };
  }

  /** The World Development Indicators, the Bank's main collection: [{ code, name, about, source }]. */
  async function allIndicators() {
    const res = await ask(
      "sources/2/indicators",
      { per_page: 3000 },
      { ttlMs: 30 * DAY, maxBytes: 16 * 1024 * 1024, timeoutMs: 60_000, remember: false },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      rows: res.rows
        .filter((row) => row && CODE.test(String(row.id)))
        .map((row) => ({
          code: String(row.id),
          name: clean(row.name, 200),
          about: clean(row.sourceNote, 300),
          source: clean(row.sourceOrganization, 200),
        })),
    };
  }

  /** Indicators whose name has every word (then: whose description has), shortest name first. */
  async function lookFor(words) {
    const wanted = tidy(words).split(" ").filter(Boolean);
    if (!wanted.length) return { ok: true, found: [] };
    const near = nearIndicators(words).map(({ code, name }) => ({ code, name }));
    const list = await allIndicators();
    if (!list.ok) return near.length ? { ok: true, found: near, partly: true } : list;
    const has = (text) => {
      const said = tidy(text).split(" ");
      return wanted.every((word) => said.some((other) => other.startsWith(word)));
    };
    const byName = list.rows
      .filter((row) => has(row.name))
      .sort((a, b) => a.name.length - b.name.length);
    const more = byName.length ? byName : list.rows.filter((row) => has(row.about));
    const seen = new Set(near.map((row) => row.code));
    return {
      ok: true,
      found: [
        ...near.map((row) => ({ ...row, ...(list.rows.find((r) => r.code === row.code) || {}) })),
        ...more.filter((row) => !seen.has(row.code)),
      ],
    };
  }

  /** The indicator meant: `{ code, name, kind }` or `{ answer }` with what it could be. */
  async function indicatorOf(words) {
    const text = clean(words, 160);
    if (!text) return { answer: fail("Say which figure, like GDP, population or inflation.") };
    const known = knownIndicator(text);
    if (known) return known;
    if (CODE.test(text)) return { code: text, name: text, kind: "plain", bare: true };
    const got = await lookFor(text);
    if (!got.ok) return { answer: got };
    if (!got.found.length)
      return {
        answer: fail(`The World Bank has no figure called “${text}” that I can find.`, {
          notFound: true,
        }),
      };
    if (got.found.length === 1) {
      const [row] = got.found;
      return knownIndicator(row.code) || { code: row.code, name: row.name, kind: kindOf(row.name) };
    }
    const choices = got.found.slice(0, 6).map(({ code, name }) => ({ code, name }));
    return {
      answer: fail(
        `“${text}” could be: ${choices.map((c) => `${c.name} (${c.code})`).join("; ")}. Say one of them or its code.`,
        { needsChoice: true, choices },
      ),
    };
  }

  function countriesOf(names, { least = 1, most = 10 } = {}) {
    const codes = [];
    for (const name of names.map((n) => clean(n, 80)).filter(Boolean)) {
      const code = countryCode(name);
      if (!code)
        return {
          answer: fail(
            `I do not know the country “${name}”. These figures are for countries, not for states or cities.`,
          ),
        };
      if (!codes.includes(code)) codes.push(code);
    }
    if (codes.length < least)
      return {
        answer: fail(
          least > 1 ? `Name at least ${least} different countries.` : "Say which country.",
        ),
      };
    if (codes.length > most) return { answer: fail(`At most ${most} countries at once.`) };
    return { codes };
  }

  /** The years asked for: `{ from, to }` or `{ answer }`. */
  function yearsOf(input, usual) {
    const to = Math.min(input.toYear || thisYear(), thisYear());
    const from = input.fromYear || (input.years ? to - Math.round(input.years) : usual || to - 20);
    if (from >= to) return { answer: fail("The first year must be before the last year.") };
    return { from: Math.max(FIRST_YEAR, from), to };
  }

  /** The values with a number, oldest first: [{ country, iso3, year, value }]. */
  const valuesOf = (rows) =>
    rows
      .filter(
        (row) =>
          row &&
          typeof row.value === "number" &&
          Number.isFinite(row.value) &&
          /^\d{4}$/.test(String(row.date)),
      )
      .map((row) => ({
        code: String((row.indicator && row.indicator.id) || ""),
        indicator: clean(row.indicator && row.indicator.value, 200),
        id: String((row.country && row.country.id) || ""),
        iso3: String(row.countryiso3code || ""),
        country: clean(row.country && row.country.value, 100),
        year: Number(row.date),
        value: row.value,
      }))
      .sort((a, b) => a.year - b.year);

  /** Where the World Bank took the figure from; an answer without it is still an answer. */
  async function origin(code) {
    const res = await ask(`indicator/${code}`, { per_page: 50 }, { ttlMs: 30 * DAY });
    const row = res.ok ? res.rows[0] : null;
    // The first source named, without its web address and publisher notes.
    const first = clean(row && row.sourceOrganization, 2000).split(
      /;|,? (?:uri|publisher|note):/,
    )[0];
    return clean(first, 160).replace(/,$/, "");
  }

  const named = (figure, rows) =>
    figure.bare && rows[0] && rows[0].indicator
      ? { ...figure, name: rows[0].indicator, kind: kindOf(rows[0].indicator) }
      : figure;
  const sourceText = (from) => (from ? `World Bank (${from})` : SOURCE);
  const noData = (figure, what) =>
    fail(`The World Bank has no ${figure.name} figure for ${what}.`, { notFound: true });

  async function indicator(input) {
    const asked = await indicatorOf(input.indicator || input.figure);
    if (asked.answer) return asked.answer;
    const where = countriesOf([input.country || "India"]);
    if (where.answer) return where.answer;
    const [code] = where.codes;
    const year = input.year || null;
    const res = await ask(
      `country/${code}/indicator/${asked.code}`,
      year ? { date: `${year}:${year}` } : { mrnev: 1 },
    );
    if (!res.ok) return res;
    const row = valuesOf(res.rows)
      .filter((r) => !year || r.year === year)
      .at(-1);
    if (!row)
      return noData(asked, `${clean(input.country || "India", 80)}${year ? ` in ${year}` : ""}`);
    const figure = named(asked, [row]);
    const from = await origin(figure.code);
    return {
      ok: true,
      country: row.country,
      iso3: row.iso3,
      indicator: row.indicator,
      code: figure.code,
      year: row.year,
      value: row.value,
      text: write(row.value, figure.kind),
      updated: res.about.lastupdated || null,
      ...(res.stale ? { stale: true } : {}),
      source: sourceText(from),
      answer: `${figure.name} of ${row.country}: ${write(row.value, figure.kind)} in ${row.year}${year ? "" : ", the latest year there is"}. Source: ${sourceText(from)}.${res.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  async function compare(input) {
    const asked = await indicatorOf(input.indicator || input.figure);
    if (asked.answer) return asked.answer;
    const where = countriesOf([input.country, input.other, ...(input.others || [])], { least: 2 });
    if (where.answer) return where.answer;
    const year = input.year || null;
    const res = await ask(
      `country/${where.codes.join(";")}/indicator/${asked.code}`,
      year ? { date: `${year}:${year}` } : { mrnev: 1 },
    );
    if (!res.ok) return res;
    const rows = valuesOf(res.rows)
      .filter((row) => !year || row.year === year)
      .sort((a, b) => b.value - a.value);
    if (!rows.length) return noData(asked, `these countries${year ? ` in ${year}` : ""}`);
    const figure = named(asked, rows);
    const missing = where.codes.filter(
      (code) => !rows.some((row) => [row.id, row.iso3].includes(code)),
    );
    const years = new Set(rows.map((row) => row.year));
    const [first, second] = rows;
    const times =
      rows.length === 2 && second.value > 0 && figure.kind !== "percent"
        ? ` ${first.country} has ${(first.value / second.value).toFixed(first.value / second.value < 10 ? 2 : 0)} times as much.`
        : "";
    const from = await origin(figure.code);
    return {
      ok: true,
      indicator: rows[0].indicator,
      code: figure.code,
      rows: rows.map(({ country, iso3, year: on, value }) => ({
        country,
        iso3,
        year: on,
        value,
        text: write(value, figure.kind),
      })),
      data: {
        labels: rows.map((row) => row.country),
        series: [{ name: figure.name, values: rows.map((row) => row.value) }],
      },
      ...(missing.length ? { missing } : {}),
      ...(res.stale ? { stale: true } : {}),
      source: sourceText(from),
      answer:
        `${figure.name}: ${rows.map((row) => `${row.country} ${write(row.value, figure.kind)} (${row.year})`).join(", ")}.${times}` +
        `${years.size > 1 ? " The years differ, because not every country has reported yet." : ""}` +
        `${missing.length ? ` No figure for ${missing.join(", ")}.` : ""} Source: ${sourceText(from)}.${res.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  /** The yearly figures of some countries as one table, ready for a chart. */
  async function table(input, codes) {
    const asked = await indicatorOf(input.indicator || input.figure);
    if (asked.answer) return asked;
    const years = yearsOf(input);
    if (years.answer) return years;
    const res = await ask(`country/${codes.join(";")}/indicator/${asked.code}`, {
      date: `${years.from}:${years.to}`,
    });
    if (!res.ok) return { answer: res };
    const rows = valuesOf(res.rows).filter((row) => row.year >= years.from && row.year <= years.to);
    const figure = named(asked, rows);
    if (!rows.length)
      return {
        answer: noData(figure, `${codes.join(", ")} between ${years.from} and ${years.to}`),
      };
    return { figure, rows, years, stale: Boolean(res.stale) };
  }

  async function series(input) {
    const where = countriesOf([input.country || "India", input.other], { most: 2 });
    if (where.answer) return where.answer;
    const got = await table(input, where.codes);
    if (got.answer) return got.answer;
    const { figure, rows } = got;
    const labels = [...new Set(rows.map((row) => row.year))].sort((a, b) => a - b);
    const countries = [...new Set(rows.map((row) => row.country))];
    const lines = countries.map((country) => {
      const own = rows.filter((row) => row.country === country);
      const first = own[0];
      const last = own.at(-1);
      const span = last.year - first.year;
      // A share, a rate or an age moves in points; only an amount has a growth rate.
      const grows =
        !["percent", "years"].includes(figure.kind) &&
        first.value > 0 &&
        last.value > 0 &&
        span > 0;
      const yearly = grows ? pct((last.value / first.value) ** (1 / span) - 1) : null;
      return {
        country,
        first: { year: first.year, value: first.value },
        last: { year: last.year, value: last.value },
        ...(grows
          ? { changePct: pct(last.value / first.value - 1), yearlyPct: yearly }
          : { changePoints: Math.round((last.value - first.value) * 100) / 100 }),
        text:
          `${country}: ${write(first.value, figure.kind)} in ${first.year}, ${write(last.value, figure.kind)} in ${last.year}` +
          `${yearly === null ? "" : ` (${yearly > 0 ? "+" : ""}${yearly}% a year)`}`,
        points: own.map(({ year, value }) => ({ year, value })),
      };
    });
    const from = await origin(figure.code);
    return {
      ok: true,
      indicator: rows[0].indicator,
      code: figure.code,
      countries: lines,
      data: {
        labels: labels.map(String),
        series: countries.map((country) => ({
          name: country,
          values: labels.map(
            (year) =>
              rows.find((row) => row.country === country && row.year === year)?.value ?? null,
          ),
        })),
      },
      ...(got.stale ? { stale: true } : {}),
      source: sourceText(from),
      answer: `${figure.name}. ${lines.map((line) => line.text).join(". ")}. Source: ${sourceText(from)}.${got.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  async function find(input) {
    const got = await lookFor(input.query);
    if (!got.ok) return got;
    if (!got.found.length)
      return fail(`The World Bank has no figure with “${clean(input.query, 80)}” in it.`, {
        notFound: true,
      });
    const shown = got.found.slice(0, input.limit || 10);
    return {
      ok: true,
      count: got.found.length,
      indicators: shown,
      ...(got.partly
        ? { note: "The full list could not be read; these are the common ones." }
        : {}),
      source: SOURCE,
      answer: `${got.found.length} figure${got.found.length === 1 ? "" : "s"}${got.found.length > shown.length ? `, the first ${shown.length}` : ""}: ${shown.map((row) => `${row.name} (${row.code})`).join("; ")}.${got.partly ? " The full list could not be read; these are the common ones." : ""}`,
    };
  }

  async function profile(input) {
    const where = countriesOf([input.country || "India"]);
    if (where.answer) return where.answer;
    const [code] = where.codes;
    const about = await ask(`country/${code}`, {}, { ttlMs: 30 * DAY });
    if (!about.ok) return about;
    const got = await ask(`country/${code}/indicator/${PROFILE.join(";")}`, {
      source: 2,
      mrnev: 1,
    });
    if (!got.ok) return got;
    const rows = valuesOf(got.rows);
    if (!rows.length) return fail(`The World Bank has no figures for ${clean(input.country, 80)}.`);
    const row = about.rows[0] || {};
    const figures = PROFILE.map((id) => {
      const hit = rows.find((r) => r.code === id);
      const known = knownIndicator(id);
      return (
        hit && {
          code: id,
          name: known.name,
          year: hit.year,
          value: hit.value,
          text: write(hit.value, known.kind),
        }
      );
    }).filter(Boolean);
    const text = (part) => clean(part && part.value, 80);
    const group = text(row.region) === "Aggregates";
    const facts = group
      ? {}
      : {
          capital: clean(row.capitalCity, 80) || null,
          region: text(row.region) || null,
          incomeLevel: text(row.incomeLevel) || null,
        };
    const stale = Boolean(got.stale || about.stale);
    return {
      ok: true,
      country: clean(row.name, 100) || rows[0].country,
      iso3: rows[0].iso3,
      ...facts,
      figures,
      ...(stale ? { stale: true } : {}),
      source: SOURCE,
      answer:
        `${clean(row.name, 100) || rows[0].country}${facts.capital ? `, capital ${facts.capital}` : ""}${facts.region ? `, ${facts.region}` : ""}${facts.incomeLevel ? `, ${facts.incomeLevel.toLowerCase()}` : ""}. ` +
        `${figures.map((f) => `${f.name} ${f.text} (${f.year})`).join("; ")}. Source: ${SOURCE}.${stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  /** A text cell: quoted when needed, and never read as a formula by a spreadsheet. */
  const cell = (value) => {
    const text =
      typeof value === "number" ? String(value) : String(value).replace(/^(?=[=+\-@\t\r])/, "'");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };

  async function toCsv(input) {
    const where = countriesOf([input.country || "India", input.other, ...(input.others || [])], {
      most: 20,
    });
    if (where.answer) return where.answer;
    const got = await table(input, where.codes);
    if (got.answer) return got.answer;
    const { figure, rows } = got;
    const slug =
      `${figure.name}-${where.codes.length > 4 ? `${where.codes.length}-countries` : where.codes.join("-")}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 60);
    const target = String(input.out || `exports/${slug}-${rows[0].year}-${rows.at(-1).year}.csv`);
    if (!/\.csv$/i.test(target)) return fail("The file must end in .csv.");
    const file = base.resolve(target, { write: true });
    if (input.probe) return { ok: true, probe: true, would: "to_csv", file };
    const from = await origin(figure.code);
    const head = ["country", "iso3", "year", "indicator", "code", "value", "source"];
    const lines = [...rows]
      .sort((a, b) => a.country.localeCompare(b.country, "en") || a.year - b.year)
      .map((row) => [
        row.country,
        row.iso3,
        row.year,
        row.indicator,
        row.code || figure.code,
        row.value,
        sourceText(from),
      ]);
    // The mark at the start tells Excel that the names are UTF-8.
    const text = `\uFEFF${[head, ...lines].map((line) => line.map(cell).join(",")).join("\r\n")}\r\n`;
    base.write(file, text, { overwrite: Boolean(input.overwrite) });
    const found = new Set(rows.map((row) => row.country));
    return {
      ok: true,
      file,
      rows: lines.length,
      code: figure.code,
      countries: [...found],
      ...(got.stale ? { stale: true } : {}),
      source: sourceText(from),
      answer:
        `Saved ${lines.length} yearly figures of ${figure.name} for ${[...found].join(", ")} (${rows[0].year} to ${rows.at(-1).year}) in ${file}.` +
        `${found.size < where.codes.length ? " Some of the countries had no figure." : ""}${got.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  return {
    indicator,
    compare,
    series,
    find_indicator: find,
    country_profile: profile,
    to_csv: toCsv,
  };
}

module.exports = { create, write };
