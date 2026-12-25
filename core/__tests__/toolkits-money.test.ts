// Mutual Funds, Crypto Prices, World Data, India Codes and the currency rate history. Network answers are saved, trimmed
// copies of real ones behind a fake fetch; the funds and their NAVs are invented (AMFI's list may not be re-published).
// The clock is fixed: 25 December 2026, 17:30 in India.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const FIX = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/toolkits/money-services.json"), "utf8"),
);
// Toolkit answers are loose JSON objects; the assertions below pin their shape.
type Any = any;
const runtimeModule = require_("../../electron/toolkit-runtime.cjs");
const { createGate } = require_("../../tools/knowledge/knowledge/lib/polite.cjs");
const days = require_("../../tools/math/math-units/lib/days.cjs");
const schemes = require_("../../tools/data/mutual-funds/lib/schemes.cjs");
const returns = require_("../../tools/data/mutual-funds/lib/returns.cjs");
const { navTtl } = require_("../../tools/data/mutual-funds/lib/mutual-funds.cjs");
const words = require_("../../tools/data/world-data/lib/words.cjs");
const { records, createBranches } = require_("../../tools/knowledge/india-codes/lib/branches.cjs");

const KITS: Record<string, string[]> = {
  "tools/data/mutual-funds": [
    "search",
    "nav",
    "history",
    "returns",
    "sip_backtest",
    "compare",
    "holdings_add",
    "holdings_list",
    "holdings_value",
    "holdings_remove",
  ],
  "tools/data/crypto-prices": ["price", "search", "history", "top"],
  "tools/data/world-data": [
    "indicator",
    "compare",
    "series",
    "find_indicator",
    "country_profile",
    "to_csv",
  ],
  "tools/knowledge/india-codes": [
    "ifsc",
    "find_branch",
    "download_branches",
    "pincode",
    "find_pincode",
    "validate",
  ],
};
const WRITES = ["holdings_add", "holdings_remove", "to_csv", "download_branches"];
const PRIVATE = ["holdings_add", "holdings_list", "holdings_value", "holdings_remove", "validate"];

const NOW = Date.parse("2026-12-25T12:00:00Z");
let tmp = "";
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-kits-money-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

type Reply = [body: unknown, status?: number];
type Route = [part: string, reply: unknown | ((url: URL) => Reply), status?: number];

/** One toolkit on fakes: the first route whose text is in the URL answers; `state.offline` cuts the network. */
function money(id: string, routes: Route[], extra: Any = {}) {
  const root = fs.mkdtempSync(path.join(tmp, "ws-"));
  const calls: string[] = [];
  const state = { offline: false, down: "", now: NOW };
  const runtime = runtimeModule.createRuntime({
    now: () => state.now,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: async (url: string) => {
      calls.push(String(url));
      if (state.offline || (state.down && String(url).includes(state.down)))
        throw new Error("getaddrinfo ENOTFOUND");
      const hit = routes.find(([part]) => String(url).includes(part));
      if (!hit) return new Response('{"message":"not found"}', { status: 404 });
      const [body, status = 200] =
        typeof hit[1] === "function"
          ? (hit[1] as (url: URL) => Reply)(new URL(String(url)))
          : [hit[1], hit[2]];
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    },
  });
  const deps: Any = {
    runtime,
    gate: createGate({
      now: () => state.now,
      sleep: async (ms: number) => {
        state.now += ms;
      },
    }),
    now: () => state.now,
    ...extra,
  };
  const kit = require_(path.join(ROOT, id, "index.cjs"));
  const run = (action: string, params: Record<string, unknown> = {}): Promise<Any> =>
    kit.run(
      { action, ...params },
      { root, folders: { workspace: root, read: [], write: [], readOnly: [] }, deps },
    );
  return { run, calls, state, root };
}

const manifest = (id: string): Any =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8"));

describe("manifests", () => {
  it("ship every action with an honest tier, phrases in three languages and privacy where it is due", () => {
    for (const [id, names] of Object.entries(KITS)) {
      const m = manifest(id);
      expect(Object.keys(m.actions), id).toEqual(names);
      expect(require_(path.join(ROOT, id, "index.cjs")).actions, id).toEqual(names);
      for (const [name, action] of Object.entries<Any>(m.actions)) {
        const where = `${id}#${name}`;
        expect(action.risk, where).toBe(WRITES.includes(name) ? "write" : "safe");
        expect(action.default, where).toBe(WRITES.includes(name) ? "ask" : "on");
        expect(Boolean(action.private), where).toBe(PRIVATE.includes(name));
        if (action.risk === "write") expect(action.approvalPrompt, where).toMatch(/Allow this\?$/);
        expect(action.phrases.length, where).toBeGreaterThanOrEqual(3);
        expect(
          action.phrases.some((text: string) => /[\u0900-\u097f]/.test(text)),
          where,
        ).toBe(true);
        for (const text of action.phrases)
          for (const [, param] of text.matchAll(/\{(\w+)\}/g))
            expect(action.params.properties, `${where} {${param}}`).toHaveProperty(param);
      }
    }
    // A checked PAN or GSTIN is masked wherever a call is shown.
    expect(manifest("tools/knowledge/india-codes").actions.validate.secretParams).toEqual([
      "value",
    ]);
    // Nothing in these toolkits can trade or pay.
    for (const id of ["tools/data/mutual-funds", "tools/data/crypto-prices"])
      expect(Object.keys(manifest(id).actions).join(" ")).not.toMatch(
        /buy|sell|order|pay|transfer/,
      );
  });
});

/* ------------------------------------------------------------------ days */

describe("days in words", () => {
  const now = "2026-12-25";
  it("reads exact days, months, years and lengths, and no impossible day", () => {
    expect(days.readDay("2024-03-31", now)).toBe("2024-03-31");
    expect(days.readDay("31-03-2024", now)).toBe("2024-03-31");
    expect(days.readDay("31 Mar 2024", now)).toBe("2024-03-31");
    expect(days.readDay("2024", now)).toBe("2024-01-01");
    expect(days.readDay("2024", now, { end: true })).toBe("2024-12-31");
    expect(days.readDay("feb 2024", now, { end: true })).toBe("2024-02-29");
    expect(days.readDay("3 years ago", now)).toBe("2023-12-25");
    expect(days.readDay("2023-02-29", now)).toBeNull();
    expect(days.readDay("someday", now)).toBeNull();
  });
  it("keeps month ends, and gives a span that never runs into the future", () => {
    expect(days.addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(days.addMonths("2024-03-31", -13)).toBe("2023-02-28");
    expect(days.readSpan({ years: 5 }, now)).toEqual({ from: "2021-12-25", to: now });
    expect(days.readSpan({ since: "2020", until: "2030" }, now)).toEqual({
      from: "2020-01-01",
      to: now,
    });
    expect(days.readSpan({ since: "2026-12-25" }, now).error).toMatch(/before/);
    expect(days.thin([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([1, 4, 7]);
    // The Indian day has begun while it is still yesterday in London.
    expect(days.today(Date.parse("2026-12-24T20:00:00Z"), "Asia/Kolkata")).toBe("2026-12-25");
  });
});

/* ------------------------------------------------------------------ currency */

describe("currency rates (Frankfurter v2)", () => {
  const routes: Route[] = [
    [
      "/v2/rate/USD/INR?date=2020-01-01",
      { date: "2020-01-01", base: "USD", quote: "INR", rate: 71.315 },
    ],
    ["quotes=XXY", { status: 422, message: "invalid currency: XXY" }, 422],
    ["from=1950", []],
    ["/v2/rates?base=USD&quotes=INR&from=", FIX.usdInr],
    [
      "/v2/rates?base=USD",
      [
        { date: "2026-12-25", base: "USD", quote: "AFN", rate: 67.2 },
        { date: "2026-12-25", base: "USD", quote: "INR", rate: 92.77 },
        { date: "2026-12-24", base: "USD", quote: "EUR", rate: 0.93 },
      ],
    ],
  ];
  it("shows how a rate moved, with the days of its highest and lowest", async () => {
    const { run, calls, state } = money("tools/math/math-units", routes);
    const got = await run("rate_history", { from: "dollar", to: "रुपये", days: 10 });
    expect(got).toMatchObject({
      ok: true,
      from: "USD",
      to: "INR",
      since: "2026-12-15",
      until: "2026-12-25",
      start: 92.03,
      end: 92.77,
      changePct: 0.8,
      high: { date: "2026-12-25", rate: 92.77 },
      low: { date: "2026-12-16", rate: 91.96 },
      days: 11,
    });
    expect(got.points).toHaveLength(11);
    expect(got.answer).toMatch(/reference rates, not live market prices/);
    expect(calls).toEqual([
      "https://api.frankfurter.dev/v2/rates?base=USD&quotes=INR&from=2026-12-15&to=2026-12-25",
    ]);
    // The next day without a network still has yesterday's copy, and says so.
    state.offline = true;
    state.now += 86_400_000;
    const old = await run("rate_history", { from: "USD", to: "INR", days: 10 });
    expect(old).toMatchObject({ ok: true, stale: true, since: "2026-12-16" });
    expect(old.answer).toMatch(/Offline/);
  });
  it("reads a past day, refuses the future, and says when there is no rate", async () => {
    const { run } = money("tools/math/math-units", routes);
    expect(
      await run("currency", { amount: 100, from: "USD", to: "INR", date: "2020-01-01" }),
    ).toMatchObject({ ok: true, rate: 71.315, result: 7131.5, date: "2020-01-01" });
    expect(
      await run("currency", { amount: 1, from: "USD", to: "INR", date: "2030-01-01" }),
    ).toMatchObject({ ok: false });
    expect(await run("rate_history", { from: "USD", to: "XXY" })).toMatchObject({
      ok: false,
      error: "Frankfurter has no rate for USD to XXY.",
    });
    expect((await run("rate_history", { since: "1950", until: "1960" })).error).toMatch(
      /has no USD to INR/,
    );
    expect((await run("rate_history", { from: "USD", to: "dollars" })).ok).toBe(false);
    expect((await run("rate_history", { from: "sheep" })).error).toMatch(/three-letter/);
  });
  it("names the main currencies first when all are listed", async () => {
    const { run } = money("tools/math/math-units", routes);
    const got = await run("rates", { base: "USD" });
    expect(Object.keys(got.rates)).toEqual(["INR", "EUR", "AFN"]);
    expect(got.date).toBe("2026-12-25");
    const two = await run("rates", { base: "USD", symbols: ["INR", "EUR"] });
    expect(two.olderDates).toEqual({ EUR: "2026-12-24" });
    expect((await run("rates", { base: "USD", symbols: ["XXY"] })).error).toMatch(/does not know/);
  });
});

/* ------------------------------------------------------------------ mutual funds */

const HEAD =
  "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date";
const AMFI = [
  HEAD,
  " ",
  "Open Ended Schemes(Equity Scheme - Flexi Cap Fund)",
  " ",
  "Neem Mutual Fund",
  " ",
  "900001;INF000A01011;-;Neem Flexi Cap Fund;Direct Plan;Growth Option;31.5000;24-Dec-2026",
  "900002;INF000A01029;INF000A01037;Neem Flexi Cap Fund;Direct Plan;Monthly IDCW Payout;15.0000;24-Dec-2026",
  "900003;INF000A01045;-;Neem Flexi Cap Fund;Regular Plan;Growth;28.0000;24-Dec-2026",
  "900010;INF000A01052;-;Neemrana Flexi Cap Fund;Direct Plan;Growth;11.0000;24-Dec-2026",
  "Open Ended Schemes(Equity Scheme - Large Cap Fund)",
  "Peepal Mutual Fund",
  "900004;INF000B01019;-;Peepal Large Cap Fund (erstwhile Banyan Bluechip Fund);Direct Plan;Growth;50.0000;24-Dec-2026",
  "900005;INF000B01027;-;Peepal Nifty Smallcap 250 Index Fund - Direct Plan - Growth;;;20.0000;24-Dec-2026",
  "900006;INF000B01035;-;Peepal Fixed Term Series 9;;;12.0000;02-Jul-2018",
  "900007;INF000B01043;-;Peepal Broken Fund;Direct Plan;Growth;N.A.;24-Dec-2026",
].join("\r\n");

/** Invented NAVs on every weekday from `from` to `to`: `start` growing by `rate` a year. */
function navs(from: string, to: string, start: number, rate: number) {
  const rows: { date: string; nav: number }[] = [];
  for (let day = from; day <= to; day = days.addDays(day, 1)) {
    const week = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (week === 0 || week === 6) continue;
    rows.push({ date: day, nav: start * (1 + rate) ** (days.daysBetween(from, day) / 365) });
  }
  return rows;
}
const SERIES: Record<string, { name: string; rows: { date: string; nav: number }[] }> = {
  "900001": {
    name: "Neem Flexi Cap Fund - Direct Plan - Growth",
    rows: navs("2015-01-01", "2026-12-23", 10, 0.1),
  },
  "900004": {
    name: "Peepal Large Cap Fund - Direct Plan - Growth",
    rows: navs("2022-01-03", "2026-12-24", 40, 0.05),
  },
};
const iso = (day: string) => day.split("-").reverse().join("-");
function mfapi(url: URL): Reply {
  const code = url.pathname.split("/").pop()!;
  const found = SERIES[code];
  const from = url.searchParams.get("startDate") ?? "0";
  const to = url.searchParams.get("endDate") ?? "9";
  return [
    {
      meta: { scheme_name: found?.name ?? "", scheme_category: "", fund_house: "" },
      data: (found?.rows ?? [])
        .filter((row) => row.date >= from && row.date <= to)
        .map((row) => ({ date: iso(row.date), nav: row.nav.toFixed(4) }))
        .reverse(),
      status: "SUCCESS",
    },
  ];
}
const FUNDS: Route[] = [
  ["NAVAll.txt", AMFI],
  ["/mf/search", [{ schemeCode: 900001, schemeName: SERIES["900001"]!.name }]],
  ["/mf/", mfapi],
];

describe("the fund list", () => {
  it("is read by its header, whatever the order of the columns", () => {
    const list = schemes.parseNavAll(AMFI);
    expect(list.date).toBe("2026-12-24");
    expect(list.rows).toHaveLength(7);
    expect(list.rows[1]).toMatchObject({
      code: 900002,
      fund: "Neem Flexi Cap Fund",
      plan: "direct",
      option: "idcw",
      category: "Equity Scheme - Flexi Cap Fund",
      house: "Neem Mutual Fund",
      isins: ["INF000A01029", "INF000A01037"],
      nav: 15,
      closed: false,
    });
    expect(list.rows[4]).toMatchObject({
      fund: "Peepal Large Cap Fund",
      was: "Banyan Bluechip Fund",
    });
    expect(list.rows[5]).toMatchObject({
      fund: "Peepal Nifty Smallcap 250 Index Fund",
      plan: "direct",
    });
    expect(list.rows[6].closed).toBe(true);
    const old = schemes.parseNavAll(
      "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date\n1;INF000A01011;-;Neem Gold Fund - Regular Plan - Growth;5.5;24-Dec-2026",
    );
    expect(old.rows[0]).toMatchObject({
      fund: "Neem Gold Fund",
      plan: "regular",
      option: "growth",
      nav: 5.5,
    });
    expect(schemes.parseNavAll("<html>Maintenance</html>")).toBeNull();
  });
  it("keeps a copy only until the next NAVs come out", () => {
    const at = (time: string) => navTtl(Date.parse(`2026-12-25T${time}+05:30`)) / 60_000;
    expect(at("19:30:00")).toBe(570);
    expect(at("21:20:00")).toBe(20);
    expect(at("23:45:00")).toBe(45);
    expect(at("22:00:00")).toBe(1);
  });
});

describe("mutual funds", () => {
  const ID = "tools/data/mutual-funds";
  it("finds a fund as people name it, and says which scheme it took", async () => {
    const { run } = money(ID, FUNDS);
    const got = await run("nav", { fund: "neem flexicap" });
    expect(got).toMatchObject({
      ok: true,
      code: 900001,
      nav: 31.5,
      date: "2026-12-24",
      previousDate: "2026-12-23",
      official: true,
      source: "AMFI",
    });
    expect(got.answer).toMatch(/I took the direct plan and the growth option/);
    expect(await run("nav", { fund: "neem flexi cap regular" })).toMatchObject({
      code: 900003,
      nav: 28,
    });
    expect(await run("nav", { fund: "INF000A01037" })).toMatchObject({ code: 900002 });
    expect(await run("nav", { fund: "900003" })).toMatchObject({ code: 900003 });
    // Renamed funds answer to their old name.
    expect(await run("nav", { fund: "banyan bluechip" })).toMatchObject({ code: 900004 });
    expect(await run("nav", { fund: "peepal bluechip" })).toMatchObject({ code: 900004 });
    const many = await run("nav", { fund: "flexi cap" });
    expect(many).toMatchObject({ ok: false, needsChoice: true });
    expect(many.choices.map((c: Any) => c.code)).toEqual([900001, 900010]);
    expect(await run("nav", { fund: "mango fund" })).toMatchObject({ ok: false, notFound: true });
    expect((await run("nav", { fund: "peepal large cap", plan: "regular" })).error).toMatch(
      /no regular plan/,
    );
  });
  it("gives the NAV of a past day, and AMFI's figure when the two differ", async () => {
    const { run } = money(ID, FUNDS);
    // A Sunday: the NAV of the Friday before.
    const past = await run("nav", { fund: "900001", date: "2024-03-31" });
    expect(past).toMatchObject({ ok: true, date: "2024-03-29", official: false });
    expect((await run("nav", { fund: "900001", date: "2030-01-01" })).error).toMatch(/future/);
    const differs = await run("nav", { fund: "900004" });
    expect(differs).toMatchObject({ nav: 50, official: true });
    expect(differs.note).toMatch(
      /MFapi\.in shows 50\.9899 for that day; the figure here is AMFI's/,
    );
  });
  it("searches by name, one line for each fund, closed ones only when asked", async () => {
    const { run } = money(ID, FUNDS);
    const got = await run("search", { query: "flexi cap" });
    expect(got.funds.map((f: Any) => [f.code, f.schemes])).toEqual([
      [900001, 3],
      [900010, 1],
    ]);
    expect((await run("search", { query: "small cap index" })).funds[0].code).toBe(900005);
    expect(await run("search", { query: "fixed term" })).toMatchObject({
      ok: false,
      notFound: true,
    });
    expect((await run("search", { query: "fixed term", closed: true })).funds[0].closed).toBe(true);
    expect((await run("search", { query: "fund" })).ok).toBe(false);
  });
  it("works out the usual returns: yearly from one year on, the plain change below it", async () => {
    const { run } = money(ID, FUNDS);
    const got = await run("returns", { fund: "peepal large cap" });
    const by = Object.fromEntries(got.returns.map((r: Any) => [r.period, r]));
    expect(Object.keys(by)).toEqual(["1 month", "3 months", "6 months", "1 year", "3 years"]);
    expect(by["3 years"].yearlyPct).toBeCloseTo(5, 1);
    expect(by["6 months"].yearlyPct).toBeUndefined();
    expect(got.answer).toMatch(/not advice; past returns do not promise future returns/);
    const idcw = await run("returns", { fund: "900002" });
    expect(idcw).toMatchObject({ ok: false });
  });
  it("shows a history and says when the fund is younger than asked", async () => {
    const { run } = money(ID, FUNDS);
    const got = await run("history", { fund: "peepal large cap", years: 10 });
    expect(got).toMatchObject({ ok: true, from: "2022-01-03", to: "2026-12-24", fromNav: 40 });
    expect(got.points.length).toBeLessThanOrEqual(40);
    expect(got.notes[0]).toBe("Its NAVs begin on 2022-01-03.");
    expect((await run("history", { fund: "900004", since: "2010", until: "2012" })).error).toMatch(
      /has them from 2022-01-03/,
    );
  });
  it("replays a SIP on the real NAVs, with a step-up", async () => {
    const { run } = money(ID, FUNDS);
    const got = await run("sip_backtest", { fund: "neem flexi cap", monthly: 5000, years: 5 });
    expect(got).toMatchObject({ ok: true, instalments: 60, invested: 300_000, from: "2021-12-27" });
    expect(got.xirrPct).toBeGreaterThan(9);
    expect(got.xirrPct).toBeLessThan(11);
    expect(got.allAtOnce).toBeGreaterThan(got.value);
    const up = await run("sip_backtest", {
      fund: "neem flexi cap",
      monthly: 1000,
      years: 2,
      stepUpPct: 10,
    });
    expect(up.invested).toBe(12 * 1000 + 12 * 1100);
    expect((await run("sip_backtest", { fund: "neem flexi cap" })).ok).toBe(false);
    const young = await run("sip_backtest", {
      fund: "peepal large cap",
      monthly: 1000,
      since: "2015",
    });
    expect(young.answer).toMatch(/begin on 2022-01-03, so the SIP begins there/);
  });
  it("compares funds up to the same last day", async () => {
    const { run } = money(ID, FUNDS);
    const got = await run("compare", { fund: "neem flexi cap", other: "peepal large cap" });
    expect(got).toMatchObject({ ok: true, since: "2022-01-03", until: "2026-12-24" });
    expect(got.table.at(-1).period).toBe("3 years");
    expect(got.answer).toMatch(/Neem Flexi Cap Fund, Direct plan, Growth did best/);
    expect(got.answer).toMatch(/different categories/);
    expect((await run("compare", { fund: "900001", other: "neem flexi cap" })).error).toMatch(
      /same scheme/,
    );
    expect((await run("compare", { fund: "900001", other: "mango" })).fund).toBe("mango");
  });
  it("answers from MFapi when AMFI is away, and from an old copy when everything is", async () => {
    const { run, state } = money(ID, FUNDS);
    state.down = "amfiindia";
    expect(await run("nav", { fund: "neem flexi cap" })).toMatchObject({
      ok: true,
      date: "2026-12-23",
      official: false,
      source: "MFapi.in",
    });
    state.down = "";
    expect((await run("nav", { fund: "neem flexi cap" })).official).toBe(true);
    state.offline = true;
    state.now += 3 * 86_400_000;
    const old = await run("nav", { fund: "neem flexi cap" });
    expect(old).toMatchObject({ ok: true, date: "2026-12-24", stale: true });
    expect(old.answer).toMatch(/Offline/);
    expect((await run("returns", { fund: "900004" })).ok).toBe(false);
  });
  it("keeps the owner's holdings on this PC and values them", async () => {
    const { run, root } = money(ID, FUNDS);
    expect(await run("holdings_list")).toMatchObject({ ok: true, holdings: [] });
    const bought = await run("holdings_add", {
      fund: "peepal large cap",
      amount: 10_000,
      date: "2024-01-06",
    });
    // A Saturday: the units come from the NAV of the Monday after.
    expect(bought).toMatchObject({ ok: true, entry: { date: "2024-01-08", amount: 10_000 } });
    expect(bought.entry.units).toBeCloseTo(10_000 / bought.navUsed, 2);
    await run("holdings_add", { fund: "900001", units: 100, amount: 2000, date: "2025-06-02" });
    const worth = await run("holdings_value");
    expect(worth.total.value).toBeCloseTo(100 * 31.5 + bought.entry.units * 50, 1);
    expect(worth.total.gain).toBeCloseTo(worth.total.value - 12_000, 1);
    expect(worth.total.xirrPct).toBeGreaterThan(0);
    const file = JSON.parse(
      fs.readFileSync(path.join(root, "memory/mutual-funds.private.json"), "utf8"),
    );
    expect(file.entries).toHaveLength(2);
    expect((await run("holdings_add", { fund: "900001", kind: "sell", units: 500 })).error).toMatch(
      /You have 100 units/,
    );
    expect(
      await run("holdings_add", {
        fund: "900001",
        kind: "sell",
        units: 40,
        amount: 1200,
        date: "2026-06-01",
      }),
    ).toMatchObject({ ok: true, unitsNow: 60 });
    expect((await run("holdings_value")).total).toMatchObject({ paid: 12_000, received: 1200 });
    // The purchase cannot go while the sale leans on it.
    const list = await run("holdings_list");
    const first = list.holdings.find((h: Any) => h.code === 900001).entries[0];
    expect((await run("holdings_remove", { id: first.id })).error).toMatch(/Remove the sale first/);
    expect(await run("holdings_remove", { fund: "neem flexi cap" })).toMatchObject({
      needsChoice: true,
    });
    expect(
      (await run("holdings_remove", { fund: "neem flexi cap", all: true })).removed,
    ).toHaveLength(2);
    expect((await run("holdings_list")).holdings).toHaveLength(1);
    expect(await run("holdings_remove", { fund: "neem" })).toMatchObject({
      ok: false,
      notFound: true,
    });
  });
  it("writes nothing when a tool test tries its example", async () => {
    const { run, root, calls } = money(ID, FUNDS);
    const example = manifest(ID).actions.holdings_add.example;
    expect(await run("holdings_add", { ...example, probe: true })).toMatchObject({ probe: true });
    expect(await run("holdings_remove", { id: "mf-1", probe: true })).toMatchObject({
      probe: true,
    });
    const codes = money("tools/knowledge/india-codes", []);
    expect(await codes.run("download_branches", { probe: true })).toMatchObject({ probe: true });
    expect([...calls, ...codes.calls]).toEqual([]);
    expect(fs.existsSync(path.join(root, "memory"))).toBe(false);
  });
  it("asks for what a holding needs and never replaces a damaged list", async () => {
    const { run, root } = money(ID, FUNDS);
    expect((await run("holdings_add", { fund: "900001" })).error).toMatch(/how many units/);
    expect((await run("holdings_add", { fund: "900001", amount: 500 })).error).toMatch(
      /the day it was bought/,
    );
    expect((await run("holdings_add", { fund: "900001", units: -1 })).ok).toBe(false);
    const plain = await run("holdings_add", { fund: "900001", units: 10 });
    expect(plain.answer).toMatch(/Without the amount paid I cannot tell the gain/);
    const worth = await run("holdings_value");
    expect(worth.total).toEqual({ value: 315 });
    const file = path.join(root, "memory/mutual-funds.private.json");
    fs.writeFileSync(file, "{ broken");
    fs.rmSync(`${file}.bak`, { force: true });
    expect((await run("holdings_add", { fund: "900001", units: 1 })).ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
  });
});

describe("the arithmetic of returns", () => {
  it("finds the yearly rate of dated payments", () => {
    expect(
      returns.xirr([
        { date: "2024-01-01", amount: -1000 },
        { date: "2025-12-31", amount: 1210 },
      ]),
    ).toBeCloseTo(0.1, 6);
    // Spreadsheet programs document this one: 37.336 %.
    expect(
      returns.xirr([
        { date: "2008-01-01", amount: -10000 },
        { date: "2008-03-01", amount: 2750 },
        { date: "2008-10-30", amount: 4250 },
        { date: "2009-02-15", amount: 3250 },
        { date: "2009-04-01", amount: 2750 },
      ]),
    ).toBeCloseTo(0.373362535, 6);
    expect(
      returns.xirr([
        { date: "2024-01-01", amount: -1000 },
        { date: "2024-12-31", amount: 400 },
      ]),
    ).toBeCloseTo(-0.6, 3);
    expect(returns.xirr([{ date: "2024-01-01", amount: -5 }])).toBeNull();
  });
  it("counts nothing across a new face value", () => {
    const rows = [
      { date: "2024-01-01", nav: 10 },
      { date: "2024-06-03", nav: 1005 },
      { date: "2025-06-03", nav: 1105.5 },
    ];
    expect(returns.jumpIn(rows)).toBe("2024-06-03");
    const made = returns.periodReturns(rows);
    expect(made.sinceStart).toMatchObject({ from: "2024-06-03", changePct: 10, yearlyPct: 10 });
  });
});

/* ------------------------------------------------------------------ crypto */

describe("crypto prices", () => {
  const ID = "tools/data/crypto-prices";
  const routes: Route[] = [
    ["/tickers/btc-bitcoin?", FIX.coinTop[0]],
    ["/tickers/eth-ethereum/historical", FIX.coinHistory],
    ["/tickers/ada-cardano-token?", { error: "id not found" }, 404],
    ["/tickers?limit=100", FIX.coinTop],
    ["/search/?q=cardano", FIX.coinSearch],
    ["/search/", { currencies: [] }],
    ["frankfurter", FIX.usdInr],
  ];
  it("tells a price in both currencies with its time, and the worth of an amount", async () => {
    const { run, calls, state } = money(ID, routes);
    const got = await run("price", { coin: "bitcoin" });
    expect(got).toMatchObject({ ok: true, id: "btc-bitcoin", usd: 49718.4, inr: 4617317.61 });
    expect(got.answer).toMatch(/₹46,17,318 \(\$49,718\).*Not financial advice/);
    expect(calls).toEqual(["https://api.coinpaprika.com/v1/tickers/btc-bitcoin?quotes=USD,INR"]);
    const half = await run("price", { coinName: "बिटकॉइन", amount: 0.5, currency: "inr" });
    expect(half.worth.inr).toBeCloseTo(2308658.8, 0);
    expect(half.answer).not.toContain("$");
    expect(calls).toHaveLength(1);
    // After a minute the price is asked again; without a network the last one is told as old.
    state.now += 61_000;
    state.offline = true;
    const old = await run("price", { coin: "btc" });
    expect(old).toMatchObject({ ok: true, stale: true });
    expect(old.answer).toMatch(/Offline: this is the last price I had/);
  });
  it("takes the ranked coin of a shared name, and asks when none is meant exactly", async () => {
    const { run, calls } = money(ID, routes);
    const found = await run("search", { query: "cardano" });
    expect(found.coins[0]).toMatchObject({ id: "ada-cardano", rank: 22 });
    await run("price", { coinName: "Cardano Token" });
    expect(calls.at(-1)).toContain("/tickers/ada-cardano-token?");
    expect(await run("price", { coinName: "carda" })).toMatchObject({ ok: false, notFound: true });
    expect(await run("price", {})).toMatchObject({ ok: false });
    expect((await run("price", { coinName: "ada-cardano-token" })).error).toMatch(/knows no coin/);
  });
  it("shows the history in rupees at each day's rate, or in dollars when there is none", async () => {
    const { run, state } = money(ID, routes);
    const got = await run("history", { coin: "ethereum", days: 5 });
    expect(got).toMatchObject({ ok: true, currency: "INR", days: 5, since: "2026-12-20" });
    expect(got.start).toBeCloseTo(1547.32 * 92.24, 1);
    expect(got.end).toBeCloseTo(1552.94 * 92.75, 1);
    expect(got.answer).toMatch(/^Ethereum \(ETH\)/);
    state.now += 7 * 3_600_000;
    state.down = "frankfurter";
    const other = money(ID, routes);
    other.state.down = "frankfurter";
    const usd = await other.run("history", { coin: "ethereum", days: 5 });
    expect(usd).toMatchObject({ currency: "USD", start: 1547.32 });
    expect(usd.notes[0]).toMatch(/in dollars/);
  });
  it("asks for no more than the free year, and tells its limit in plain words", async () => {
    const { run, calls } = money(ID, routes);
    const got = await run("history", { coin: "eth", since: "2020", currency: "usd" });
    expect(calls[0]).toContain("start=2025-12-26&end=2026-12-26");
    expect(got.notes[0]).toMatch(/one year/);
    expect((await run("history", { coin: "eth", since: "2020", until: "2021" })).error).toMatch(
      /one year/,
    );
    const limited = money(ID, [["coinpaprika", { error: "limits were reached" }, 402]]);
    expect(await limited.run("top")).toMatchObject({ ok: false, rateLimited: true });
  });
  it("lists the largest coins, gainers and losers", async () => {
    const { run } = money(ID, routes);
    expect((await run("top", { count: 2 })).coins.map((c: Any) => c.symbol)).toEqual([
      "BTC",
      "ETH",
    ]);
    expect((await run("top", { by: "gainers", count: 1 })).coins[0].symbol).toBe("BTC");
    expect((await run("top", { by: "losers" })).error).toMatch(/None of the 100/);
  });
});

/* ------------------------------------------------------------------ world data */

describe("world data", () => {
  const ID = "tools/data/world-data";
  const routes: Route[] = [
    ["/indicator/NY.GDP.MKTP.CD?format=json&per_page=50", FIX.wbSource],
    ["/country/IN;CN/indicator/SP.POP.TOTL", FIX.wbPopTwo],
    ["/country/IN;CN/indicator/NY.GDP.MKTP.CD", FIX.wbGdpSeries],
    ["/country/IN/indicator/SP.DYN.LE00.IN", FIX.wbLifeAll],
    ["/country/IN/indicator/NY.GDP.MKTP.CD", FIX.wbGdpLatest],
    ["/country/TW/", FIX.wbNone],
    ["/country/JP/indicator/", FIX.wbProfile],
    ["/country/JP?", FIX.wbJapan],
    ["/sources/2/indicators", FIX.wbList],
    ["/country/ZZZ/", FIX.wbError],
  ];
  it("knows countries by name, code and nickname, in English and Hindi", () => {
    for (const [said, code] of [
      ["India", "IN"],
      ["भारत", "IN"],
      ["जापान", "JP"],
      ["USA", "US"],
      ["United Kingdom", "GB"],
      ["uk", "GB"],
      ["Côte d’Ivoire", "CI"],
      ["Germany", "DE"],
      ["DEU", "DEU"],
      ["world", "1W"],
      ["European Union", "EU"],
    ])
      expect(words.countryCode(said), said).toBe(code);
    expect(words.countryCode("Narnia")).toBeNull();
    expect(words.countryCode("in my kitchen")).toBeNull();
    expect(words.knownIndicator("mehngai").code).toBe("FP.CPI.TOTL.ZG");
    expect(words.knownIndicator("जनसंख्या").code).toBe("SP.POP.TOTL");
    const codes = words.INDICATORS.map((row: Any) => row.code);
    expect(new Set(codes).size).toBe(codes.length);
    // Every figure the manifest lists is one the table knows.
    for (const figure of manifest(ID).actions.indicator.params.properties.figure.enum)
      expect(words.knownIndicator(figure), figure).not.toBeNull();
  });
  it("tells a figure with its year and where it comes from", async () => {
    const { run, calls } = money(ID, routes);
    const got = await run("indicator", { figure: "gdp" });
    expect(got).toMatchObject({ ok: true, country: "India", year: 2025, text: "$3.91 trillion" });
    expect(got.source).toMatch(/^World Bank \(Country official statistics/);
    expect(got.source).not.toMatch(/uri|publisher/);
    expect(calls[0]).toContain("mrnev=1");
    expect(await run("indicator", { figure: "inflation", country: "Taiwan" })).toMatchObject({
      ok: false,
      notFound: true,
    });
    expect((await run("indicator", { figure: "gdp", country: "Narnia" })).error).toMatch(
      /do not know/,
    );
    expect((await run("indicator", { figure: "population", country: "ZZZ" })).error).toMatch(
      /did not accept/,
    );
    expect(await run("indicator", {})).toMatchObject({ ok: false });
  });
  it("never takes a year that was not asked for", async () => {
    const { run } = money(ID, routes);
    // The service answers with every year when it does not like the ones asked for.
    expect(await run("indicator", { figure: "life expectancy", year: 1900 })).toMatchObject({
      ok: false,
    });
    expect(await run("indicator", { figure: "life expectancy", year: 2021 })).toMatchObject({
      year: 2021,
      value: 67.282,
    });
  });
  it("ranks countries and gives the numbers ready for a chart", async () => {
    const { run } = money(ID, routes);
    const got = await run("compare", { figure: "population", country: "India", other: "china" });
    expect(got.rows.map((r: Any) => r.country)).toEqual(["India", "China"]);
    expect(got.answer).toMatch(/146\.39 crore \(1\.46 billion\) \(2025\).*1\.04 times/);
    expect(got.data).toEqual({
      labels: ["India", "China"],
      series: [{ name: "Population", values: [1463865525, 1406585000] }],
    });
    expect((await run("compare", { figure: "gdp", country: "India", other: "भारत" })).ok).toBe(
      false,
    );
  });
  it("shows a series: a growth rate for amounts, none for years of life", async () => {
    const { run } = money(ID, routes);
    const gdp = await run("series", {
      figure: "gdp",
      country: "India",
      other: "China",
      fromYear: 2020,
    });
    expect(gdp.data.labels).toEqual(["2020", "2021", "2022", "2023", "2024", "2025"]);
    expect(gdp.countries.find((c: Any) => c.country === "India")).toMatchObject({
      first: { year: 2020 },
      last: { year: 2025 },
      yearlyPct: 7.88,
    });
    const life = await run("series", { figure: "life expectancy", fromYear: 2020 });
    // 2025 has no figure yet, so the series ends in 2024.
    expect(life.countries[0]).toMatchObject({ last: { year: 2024 }, changePoints: 2.08 });
    expect(life.answer).not.toMatch(/% a year/);
    expect((await run("series", { figure: "gdp", fromYear: 2020, toYear: 2010 })).ok).toBe(false);
  });
  it("finds other figures by their words, and asks when several fit", async () => {
    const { run, state } = money(ID, routes);
    expect(
      (await run("find_indicator", { query: "renewable" })).indicators.map((r: Any) => r.code),
    ).toEqual(["EG.FEC.RNEW.ZS", "EG.ELC.RNEW.ZS"]);
    // "price" is not about rice.
    expect(
      (await run("find_indicator", { query: "rice" })).indicators.map((r: Any) => r.code),
    ).toEqual(["AG.YLD.CREL.KG"]);
    const ask = await run("indicator", { indicator: "suicide mortality" });
    expect(ask).toMatchObject({ ok: false, needsChoice: true });
    expect(await run("indicator", { indicator: "unicorns" })).toMatchObject({
      ok: false,
      notFound: true,
    });
    state.offline = true;
    state.now += 40 * 86_400_000;
    expect((await run("find_indicator", { query: "population" })).ok).toBe(true);
  });
  it("gives a profile of a country", async () => {
    const { run } = money(ID, routes);
    const got = await run("country_profile", { country: "जापान" });
    expect(got).toMatchObject({ country: "Japan", capital: "Tokyo", incomeLevel: "High income" });
    expect(got.figures.map((f: Any) => f.name)).toEqual(["Population", "GDP", "Life expectancy"]);
  });
  it("saves a CSV only in the approved folders and never over a file unasked", async () => {
    const { run, root } = money(ID, routes);
    const ask = { figure: "gdp", country: "India", other: "China", fromYear: 2020 };
    const got = await run("to_csv", ask);
    expect(got).toMatchObject({ ok: true, rows: 12 });
    expect(path.relative(root, got.file).split(path.sep)).toEqual([
      "exports",
      "gdp-in-cn-2020-2025.csv",
    ]);
    const text = fs.readFileSync(got.file, "utf8");
    expect(text.startsWith("\uFEFFcountry,iso3,year,indicator,code,value,source\r\n")).toBe(true);
    expect(text).toContain("India,IND,2025,GDP (current US$),NY.GDP.MKTP.CD,3908963178796.46,");
    expect((await run("to_csv", ask)).error).toMatch(/already exists/);
    expect((await run("to_csv", { ...ask, overwrite: true })).ok).toBe(true);
    expect((await run("to_csv", { ...ask, out: "gdp.exe" })).ok).toBe(false);
    const outside = path.join(tmp, "outside", "gdp.csv");
    expect((await run("to_csv", { ...ask, out: outside })).ok).toBe(false);
    expect(fs.existsSync(outside)).toBe(false);
  });
});

/* ------------------------------------------------------------------ India codes */

const CSV = [
  "BANK,IFSC,BRANCH,CENTRE,DISTRICT,STATE,ADDRESS,CONTACT,IMPS,RTGS,CITY,ISO3166,NEFT,MICR,UPI,SWIFT",
  'State Bank of India,SBIN0006912,"MALVIYA NAGAR, JAIPUR",JAIPUR,JAIPUR,RAJASTHAN,"CALGIRI ROAD, ""GATE 2""\nJAIPUR",,true,true,JAIPUR,IN-RJ,true,302002009,true,',
  "HDFC Bank,HDFC0000001,TULSIANI CHMBRS - NARIMAN PT,MUMBAI,MUMBAI,MAHARASHTRA,NARIMAN POINT MUMBAI,,true,true,MUMBAI,IN-MH,true,,true,",
  "State Bank of India,SBIN0000656,JAIPUR MAIN,JAIPUR,JAIPUR,RAJASTHAN,SANGANERI GATE,,true,true,JAIPUR,IN-RJ,true,302002002,false,",
  "Indian Bank,IDIB000J001,JAIPUR,JAIPUR,JAIPUR,RAJASTHAN,M I ROAD,,true,true,JAIPUR,IN-RJ,true,,true,",
  "Some Bank,BAD,X,X,X,X,X,,true,true,X,IN-RJ,true,,true,",
].join("\r\n");

describe("India codes", () => {
  const ID = "tools/knowledge/india-codes";
  const routes: Route[] = [
    ["ifsc.razorpay.com/SBIN0000691", FIX.ifsc],
    ["ifsc.razorpay.com", '"Not Found"', 404],
    ["IFSC.csv", CSV],
    ["/pincode/302001", FIX.pin],
    ["/pincode/", FIX.pinNone],
    ["/postoffice/Mansarovar", FIX.office],
    ["/postoffice/", FIX.pinNone],
    ["nominatim", FIX.pinMap],
  ];
  it("reads quoted cells with commas, quotes and line ends", () => {
    expect([...records('\uFEFFa,"b,1",\r\n"x ""y""\nz",,3')]).toEqual([
      ["a", "b,1", ""],
      ['x "y"\nz', "", "3"],
    ]);
  });
  it("looks a branch up in the service, and takes no account number", async () => {
    const { run, calls } = money(ID, routes);
    const got = await run("ifsc", { ifsc: "sbin0000691" });
    expect(got).toMatchObject({
      ok: true,
      bank: "State Bank of India",
      branch: "NEW DELHI MAIN BRANCH",
      payments: ["UPI", "IMPS", "NEFT", "RTGS"],
      source: "ifsc.razorpay.com",
    });
    expect(await run("ifsc", { ifsc: "SBIN0999999" })).toMatchObject({ ok: false, notFound: true });
    const sent = calls.length;
    expect((await run("ifsc", { ifsc: "12345678901" })).error).toMatch(/account numbers/);
    expect((await run("ifsc", { ifsc: "SBIN1000691" })).ok).toBe(false);
    expect(calls).toHaveLength(sent);
  });
  it("keeps the branch list, then answers offline and finds branches by place", async () => {
    const { run, state, root } = money(ID, routes, { leastBranches: 3 });
    expect(await run("find_branch", { place: "Jaipur" })).toMatchObject({
      ok: false,
      needsDownload: true,
    });
    expect(await run("download_branches")).toMatchObject({
      ok: true,
      count: 4,
      banks: 3,
      replaced: false,
    });
    state.offline = true;
    expect(await run("ifsc", { ifsc: "SBIN0006912" })).toMatchObject({
      ok: true,
      address: 'CALGIRI ROAD, "GATE 2" JAIPUR',
      micr: "302002009",
    });
    const sbi = await run("find_branch", { bank: "एसबीआई", place: "malviya nagar jaipur" });
    expect(sbi.branches.map((b: Any) => b.ifsc)).toEqual(["SBIN0006912"]);
    const all = await run("find_branch", { place: "Jaipur" });
    expect(all.branches.map((b: Any) => b.ifsc)).toEqual([
      "IDIB000J001",
      "SBIN0000656",
      "SBIN0006912",
    ]);
    expect((await run("find_branch", { bank: "hdfc bank", place: "mumbai" })).count).toBe(1);
    expect((await run("find_branch", { bank: "moon bank", place: "mumbai" })).error).toMatch(
      /do not know/,
    );
    // A newer list takes the place of the old file.
    state.offline = false;
    state.now += 1000;
    expect(await run("download_branches")).toMatchObject({ ok: true, replaced: true });
    expect(
      fs.readdirSync(path.join(root, "cache/india-codes")).filter((name) => name.endsWith(".tsv")),
    ).toHaveLength(1);
  });
  it("does not keep a list that is not whole", async () => {
    const { run, root } = money(ID, routes);
    expect((await run("download_branches")).error).toMatch(/only 4 branches/);
    expect(await createBranches(root).save("<html>", 1)).toMatchObject({ ok: false });
    expect(createBranches(root).index()).toBeNull();
  });
  it("tells the place of a PIN code, and the area when the service is down", async () => {
    const { run, state } = money(ID, routes);
    const got = await run("pincode", { pincode: "302 001" });
    expect(got).toMatchObject({ ok: true, district: "Jaipur", state: "Rajasthan" });
    expect(await run("pincode", { pincode: "999999" })).toMatchObject({
      ok: false,
      notFound: true,
    });
    expect((await run("pincode", { pincode: "012345" })).ok).toBe(false);
    const other = money(ID, routes);
    other.state.down = "postalpincode";
    expect(await other.run("pincode", { pincode: "302001" })).toMatchObject({
      ok: true,
      district: "Jaipur",
      offices: [],
      source: "OpenStreetMap contributors (ODbL)",
    });
    state.offline = true;
    state.now += 40 * 86_400_000;
    expect(await run("pincode", { pincode: "302001" })).toMatchObject({ ok: true, stale: true });
  });
  it("finds the PIN code of a place, without the words the service does not know", async () => {
    const { run, calls } = money(ID, routes);
    const got = await run("find_pincode", { area: "Mansarovar", state: "rajasthan" });
    expect(got.offices[0]).toMatchObject({ name: "Mansarovar", pincode: "302020" });
    expect((await run("find_pincode", { area: "Mansarovar", state: "Kerala" })).ok).toBe(false);
    await run("find_pincode", { area: "Lanka GPO" });
    expect(calls.slice(-2).map((url) => url.split("/").pop())).toEqual(["Lanka%20GPO", "Lanka"]);
  });
  it("checks a code here, keeps nothing and never repeats it", async () => {
    const { run, calls, root } = money(ID, routes);
    const cases: [string, Any][] = [
      ["27AAPFU0939F1ZV", { kind: "gstin", valid: true, state: "Maharashtra" }],
      ["27AAPFU0939F1ZW", { kind: "gstin", valid: false }],
      ["ABCPE1234F", { kind: "pan", valid: true, holder: "Individual" }],
      ["ABCXE1234F", { kind: "pan", valid: false }],
      ["asha.sample@okbank", { kind: "upi", valid: true }],
      ["asha@example.com", { kind: "upi", valid: false }],
      ["SBIN0000691", { kind: "ifsc", valid: true }],
      ["302001", { kind: "pincode", valid: true }],
    ];
    for (const [value, wanted] of cases) {
      const got = await run("validate", { value });
      expect(got, value).toMatchObject({ ok: true, ...wanted });
      expect(JSON.stringify(got), value).not.toContain(value);
    }
    expect(await run("validate", { value: "1234 5678 9012" })).toMatchObject({
      ok: false,
      refused: true,
    });
    expect((await run("validate", { value: "hello" })).ok).toBe(false);
    expect(calls).toEqual([]);
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

describe("names people really type", () => {
  it("takes Dividend Yield and Growth in a fund's own name for the name, not for an option", async () => {
    const list = [
      HEAD,
      "Open Ended Schemes(Equity Scheme - Dividend Yield Fund)",
      "Neem Mutual Fund",
      "910001;INF000A02011;-;Neem Dividend Yield Fund;Direct Plan;Growth;27.5000;24-Dec-2026",
      "910002;INF000A02029;-;Neem Dividend Yield Fund;Direct Plan;IDCW;22.3000;24-Dec-2026",
      "910003;INF000A02037;-;Neem Equity Savings Fund;Regular Plan;Growth;24.0000;24-Dec-2026",
      "910004;INF000A02045;-;Neem Growth Mid Cap Fund;Direct Plan;Growth;4883.4000;24-Dec-2026",
      "910005;INF000A02052;-;Neem Gilt Fund;Direct Plan;Growth;11.0000;24-Dec-2026",
    ].join("\n");
    const { run } = money("tools/data/mutual-funds", [
      ["NAVAll.txt", list],
      ["/mf/", mfapi],
    ]);
    for (const fund of ["Neem Dividend Yield Fund", "neem dividend yield direct growth"])
      expect(await run("nav", { fund }), fund).toMatchObject({ ok: true, code: 910001 });
    expect(await run("nav", { fund: "neem dividend yield idcw" })).toMatchObject({ code: 910002 });
    // Another fund is never passed off as the one asked for.
    expect(await run("nav", { fund: "Neem Regular Savings Fund" })).toMatchObject({
      ok: false,
      notFound: true,
    });
    expect(await run("nav", { fund: "Neem Growth Fund" })).toMatchObject({ code: 910004 });
    expect(await run("search", { query: "dividend yield" })).toMatchObject({ count: 1 });
  });
  it("reads no payout option out of a fund's own name", () => {
    expect(schemes.readName("Neem Stable Dividend 50 ETF").option).toBeNull();
    expect(schemes.readName("Neem 500 Dividend Leaders 50 ETF").option).toBeNull();
    expect(
      schemes.readName("Neem Dividend Yield Fund - Direct Plan - Dividend Payout"),
    ).toMatchObject({ plan: "direct", option: "idcw" });
    expect(schemes.readName("Neem Regular Savings Fund")).toMatchObject({ plan: null });
  });
  it("asks MFapi for the words as they are written", async () => {
    const { run, calls } = money("tools/data/mutual-funds", [["/mf/search", []]]);
    await run("search", { query: "Neem Dividend Yield Fund" });
    expect(calls.at(-1)).toContain("q=neem%20dividend%20yield");
  });
  it("lets a currency be named in words, as its schema says", () => {
    const { actions } = manifest("tools/math/math-units");
    for (const action of ["currency", "rates"])
      for (const [name, field] of Object.entries<Any>(actions[action].params.properties))
        if (["from", "to", "base"].includes(name))
          expect(field.maxLength, `${action}.${name}`).toBeGreaterThanOrEqual(20);
    expect(actions.rates.params.properties.symbols.items.maxLength).toBeGreaterThanOrEqual(20);
  });
  it("finds a coin whose name is written with a hyphen", async () => {
    const { run } = money("tools/data/crypto-prices", [
      ["/tickers/bch-bitcoin-cash?", { ...FIX.coinTop[0], id: "bch-bitcoin-cash" }],
      [
        "/search/?q=bitcoin%20cash",
        {
          currencies: [
            { id: "bch-bitcoin-cash", name: "Bitcoin Cash", symbol: "BCH", rank: 20, type: "coin" },
          ],
        },
      ],
    ]);
    expect(await run("price", { coinName: "bitcoin-cash" })).toMatchObject({
      ok: true,
      id: "bch-bitcoin-cash",
    });
  });
  it("reads PIN codes and places in Devanagari", async () => {
    const routes: Route[] = [
      ["IFSC.csv", CSV],
      ["/pincode/302001", FIX.pin],
      ["/postoffice/Jaipur", FIX.office],
      ["/postoffice/", FIX.pinNone],
      ["nominatim", [{ name: "Jaipur", display_name: "Jaipur, India", lat: "26.9", lon: "75.8" }]],
    ];
    const { run, state } = money("tools/knowledge/india-codes", routes, { leastBranches: 3 });
    expect(await run("pincode", { pincode: "३०२००१" })).toMatchObject({ ok: true });
    expect((await run("find_pincode", { area: "जयपुर" })).ok).toBe(true);
    await run("download_branches");
    expect((await run("find_branch", { place: "जयपुर" })).count).toBe(3);
    state.offline = true;
    expect((await run("find_branch", { place: "उदयपुर" })).error).toMatch(/English letters/);
  });
});
