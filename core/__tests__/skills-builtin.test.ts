/**
 * The built-in skills with a job of their own (money, papers, work, home, site), each through the real runtime: its own
 * examples, values worked out by hand or by a second way here, wrong and missing input, the dated rules, and every id
 * the small skills had before. Offline, and no line depends on today: the day is given.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { joinCapabilityRun } from "../../src/lib/friday/brain/capability-results";

type Any = any;
const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const skills = require("../../electron/skills.cjs") as Any;
const runtime = require("../../electron/skill-runtime.cjs") as Any;
const lifecycle = require("../../electron/tool-lifecycle.cjs") as Any;

const METHODS = [
  "itr-prep-india",
  "capital-gains-india",
  "freelancer-tax-gst",
  "salary-slip-explainer",
  "offer-comparison-india",
  "loan-prepay-advisor",
  "family-budget-reset",
  "insurance-policy-reader",
  "cyber-fraud-first-hour",
  "consumer-complaint",
  "rti-writer",
  "rent-agreement-review",
  "contract-redflags",
  "govt-form-helper",
  "exam-form-photo-kit",
  "job-application-kit",
  "mock-interview",
  "lesson-from-chapter",
  "message-writer",
  "business-papers",
  "site-papers",
];
const CALCULATORS = [
  "site-quantity-estimator",
  "market-study",
  "kitchen-helper",
  "home-planner",
  "wellbeing-planner",
  "code-review",
  "code-change-kit",
  "meeting-notes",
];
const ALL = [...METHODS, ...CALCULATORS];
const folder = (id: string) => path.join(ROOT, "skills", "custom", id);
const manifest = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(folder(id), "skill.json"), "utf8")) as Any;

let root = "";
let roots: Any;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-skills-builtin-"));
  roots = { appRoot: ROOT, workspaceRoot: root };
  vi.spyOn(require("../../electron/sandbox-engines.cjs"), "ensureSelected").mockResolvedValue({
    id: "process",
    isolated: false,
  });
});
afterAll(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const invoke = (id: string, input: Any) => skills.invoke(roots, id, input, {}) as Promise<Any>;
/** What the arithmetic of a method makes of a request, on a fixed day. */
const worked = async (id: string, input: Any, today = "2026-12-26") => {
  const run = await invoke(id, {
    today,
    ...(typeof input === "string" ? { prompt: input } : input),
  });
  expect(run, `${id}: ${run.error}`).toMatchObject({ ok: true, kind: "instructions" });
  return run.value.computed as { ok: boolean; result: Any; needs?: string };
};
const script = (id: string, name: string, input: Any) =>
  invoke(id, { script: name, args: [JSON.stringify(input)] });

describe("every one of them", () => {
  it.each(ALL)("%s passes its own check, examples and all", async (id) => {
    const pack = lifecycle.loadPack(folder(id), "skills");
    const result = await runtime.checkPack(pack, { root });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    const all = result.checks.map((check: Any) => check.detail).join(" ");
    expect(all).not.toMatch(/Not in the skill/);
    for (const one of runtime.scriptsOf(pack.files)) expect(one.risk, one.path).toBe("safe");
  });

  it("a method says how: steps, checks, and evals; a calculator has typed inputs and examples", () => {
    for (const id of METHODS) {
      const text = fs.readFileSync(path.join(folder(id), "SKILL.md"), "utf8");
      expect(text, id).toMatch(/^## Steps/m);
      expect(text, id).toMatch(/^## Checks/m);
      expect(text.match(/^- \[ \] /gm)!.length, id).toBeGreaterThanOrEqual(3);
      expect(manifest(id).evals.length, id).toBeGreaterThanOrEqual(3);
    }
    for (const id of CALCULATORS) {
      expect(Object.keys(manifest(id).params.properties).length, id).toBeGreaterThan(1);
      expect(manifest(id).examples.length, id).toBeGreaterThan(0);
    }
  });

  it("each tool a method names is there, and one that promises to stay on this PC is private", () => {
    const { items } = require("../../electron/capabilities.cjs").list({
      appRoot: ROOT,
      workspaceRoot: null,
    }) as Any;
    for (const id of METHODS) {
      const text = fs.readFileSync(path.join(folder(id), "SKILL.md"), "utf8");
      const named = /^allowed-tools: (.+)$/m.exec(text)?.[1]!.split(" ") ?? [];
      expect(manifest(id).allowedTools ?? [], id).toEqual(named);
      for (const tool of named) {
        const [kit, action] = tool.split("#");
        const found = items.find((one: Any) => one.id === kit);
        expect(
          found?.actions.some((one: Any) => one.name === action),
          `${id}: ${tool}`,
        ).toBe(true);
      }
      if (/stays on this PC/.test(text)) expect(manifest(id).private, id).toBe(true);
    }
  });

  it("shared files are the same in every skill that carries them", () => {
    const copies = new Map<string, Set<string>>();
    for (const id of ALL)
      for (const place of ["scripts", "lib", "references"]) {
        const dir = path.join(folder(id), place);
        for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : [])
          if (
            /^(?:words|parts|pay|clauses|tax-table)\.mjs$|^(?:india-tax|pay-rules)\.json$/.test(
              name,
            )
          ) {
            const text = fs.readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n");
            copies.set(name, (copies.get(name) ?? new Set()).add(text));
          }
      }
    expect(copies.size).toBe(7);
    for (const [name, versions] of copies) expect(versions.size, name).toBe(1);
  });

  it("every dated rule has a start, an end or an open end, and says when it was checked", () => {
    const tables = METHODS.flatMap((id) => {
      const dir = path.join(folder(id), "references");
      return fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .filter((name) => name.endsWith(".json"))
            .map((name) => path.join(dir, name))
        : [];
    });
    expect(tables.length).toBeGreaterThan(8);
    for (const file of tables) {
      const table = JSON.parse(fs.readFileSync(file, "utf8")) as Any;
      expect(table.checkedAt, file).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const text = JSON.stringify(table);
      if (!file.endsWith("sizes.json")) expect(text, file).toMatch(/"from":"\d{4}-\d{2}-\d{2}"/);
      expect(text, file).toMatch(/https?:\/\/|Act \d{4}/);
    }
  });

  it("an old id still answers, with the part it was", async () => {
    const rows = ALL.flatMap((id) => (manifest(id).replaces ?? []).map((old: string) => [old, id]));
    expect(rows.length).toBeGreaterThan(100);
    for (const [old, id] of rows) {
      expect(skills.find(roots, old)?.id, old).toBe(id);
      expect(skills.find(roots, old.split("/").pop())?.id, old).toBe(id);
      expect(fs.existsSync(path.join(ROOT, old)), old).toBe(false);
    }
    expect(
      (await invoke("mkt-risk-reward", { entry: 100, stop: 95, target: 115 })).value,
    ).toMatchObject({ part: "risk-reward", ratio: 3 });
    expect((await invoke("con-waste-factor", { netQty: 100, wastePct: 10 })).value).toMatchObject({
      part: "waste",
      gross: 110,
    });
    expect((await invoke("hlt-hydration-plan", { kg: 70 })).value).toMatchObject({
      part: "water",
      litres: 2.45,
    });
    expect(
      (await invoke("code-semver-bump", { version: "1.2.3", text: "fix typo" })).value,
    ).toMatchObject({ next: "1.2.4" });
    expect((await invoke("hom-packing-list", { nights: 3, climate: "rain" })).value.answer).toMatch(
      /rain jacket/,
    );
    expect((await invoke("ckn-yield-split", { servings: 12, people: 5 })).value).toMatchObject({
      each: 2.4,
    });
    expect(
      (await invoke("com-email-draft", { prompt: "mail to my landlord about the leaking tap" }))
        .value,
    ).toMatchObject({ kind: "instructions", name: "Message writer" });
  });

  it("the owner's switch of the old ones holds: all off is off, one on is on", () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), "friday-skill-switch-"));
    try {
      const file = path.join(own, "config", "capabilities.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const old = manifest("kitchen-helper").replaces as string[];
      const at = { appRoot: ROOT, workspaceRoot: own };
      const state = (value: Any) => {
        fs.writeFileSync(file, JSON.stringify(value));
        require("../../electron/capabilities.cjs").invalidate?.();
        return skills.find(at, "kitchen-helper").enabled;
      };
      expect(state(Object.fromEntries(old.map((id) => [id, false])))).toBe(false);
      expect(state({ [old[0]!]: false })).toBe(true);
      expect(state({ "skills/custom/kitchen-helper": false })).toBe(false);
    } finally {
      fs.rmSync(own, { recursive: true, force: true });
    }
  });

  it("nothing given is never an answer, and never the request again", async () => {
    for (const id of CALCULATORS) {
      const run = await invoke(id, { prompt: "please help me with this thing" });
      expect(run.ok, id).toBe(false);
      expect(run.error.length, id).toBeGreaterThan(15);
    }
    for (const id of METHODS.filter(
      (one) =>
        manifest(one).compute && one !== "cyber-fraud-first-hour" && one !== "consumer-complaint",
    )) {
      const done = await worked(id, "please help me with this thing");
      expect(done.ok, id).toBe(false);
      expect(done.needs, id).toMatch(/I need|There/);
    }
    const mail = await invoke("message-writer", {
      prompt: "write a mail to my landlord about a leaking tap",
    });
    expect(JSON.stringify(mail.value)).not.toContain(
      "write a mail to my landlord about a leaking tap",
    );
  }, 60_000);
});

describe("money and tax", () => {
  /** The same slabs worked out another way: every rupee band by itself. */
  const slab = (income: number, bands: [number, number, number][]) =>
    bands.reduce(
      (sum, [from, to, rate]) => sum + Math.max(0, Math.min(income, to) - from) * rate,
      0,
    );
  const NEW: [number, number, number][] = [
    [4e5, 8e5, 0.05],
    [8e5, 12e5, 0.1],
    [12e5, 16e5, 0.15],
    [16e5, 20e5, 0.2],
    [20e5, 24e5, 0.25],
    [24e5, Infinity, 0.3],
  ];

  it("income tax by the year that is named, with rebate, marginal relief and surcharge", async () => {
    const tax = async (salary: number, year: string) =>
      (await worked("itr-prep-india", { salary, year })).result;
    for (const salary of [1500000, 2000000, 2500000, 4000000]) {
      const got = await tax(salary, "2026-27");
      const own = Math.round((slab(salary - 75000, NEW) * 1.04) / 10) * 10;
      expect(got.newRegime.taxWithCess, String(salary)).toBe(own);
      expect(got.answer).toContain("tax year 2026-27");
    }
    expect((await tax(1275000, "2025-26")).newRegime.taxWithCess).toBe(0);
    // Ten thousand above the free limit costs those ten thousand and the cess, not sixty thousand.
    expect((await tax(1285000, "2025-26")).newRegime.taxWithCess).toBe(10400);
    // FY 2024-25 had other slabs: 5% of 4 lakh, 10% of 3 lakh, 15% of 2 lakh, 20% of 2.25 lakh.
    expect((await tax(1500000, "2024-25")).newRegime.taxWithCess).toBe(Math.round(125000 * 1.04));
    const high = await tax(6000000, "2025-26");
    expect(high.newRegime.taxWithCess).toBe(
      Math.round((slab(5925000, NEW) * 1.1 * 1.04) / 10) * 10,
    );
  });

  it("the return: last year by itself, the form, and what a missed date means", async () => {
    const july = await worked(
      "itr-prep-india",
      "ITR bharna hai, salary 14 lakh, 80C 1.5 lakh, tds 90000",
      "2026-07-01",
    );
    expect(july.result).toMatchObject({
      year: "FY 2025-26 (AY 2026-27)",
      form: "ITR-1",
      newRegime: { taxWithCess: 81900 },
    });
    expect(july.result.answer).toMatch(/Due 31 Jul 2026/);
    const late = await worked(
      "itr-prep-india",
      { salary: 1000000, deductions: 700000, prompt: "itr bharna hai" },
      "2026-12-01",
    );
    expect(late.result.cheaper).toBe("new");
    expect(late.result.answer).toMatch(/only the new regime is open now|is over/);
    expect(
      (await worked("itr-prep-india", { salary: 900000, otherCapitalGains: true })).result.form,
    ).toBe("ITR-2");
    expect(
      (await worked("itr-prep-india", { businessProfit: 900000, business: true })).result.form,
    ).toBe("ITR-3");
    const match = await script("itr-prep-india", "scripts/mismatch.mjs", {
      mine: "SBI interest 12000",
      theirs: "SBI interest 12500\nHDFC dividend 900",
    });
    expect(JSON.parse(match.value.output).answer).toMatch(
      /2 of 2 lines do not match: sbi interest ₹12,000 against ₹12,500; .*₹900 is in AIS/,
    );
  });

  it("capital gains: first in first out, a day decides long or short, and property both ways", async () => {
    const csv =
      "symbol,trade_date,trade_type,quantity,price\nINFY,2023-01-10,buy,100,1400\nINFY,2025-01-05,buy,50,1900\nINFY,2025-06-10,sell,120,1600";
    const { result } = await worked("capital-gains-india", { trades: csv });
    // 100 at +200 held above a year, 20 at -300 held five months; 30 stay.
    expect(result.years).toEqual([
      expect.objectContaining({ year: "2025-26", longTerm: 20000, shortTerm: -6000, tax: 0 }),
    ]);
    expect(result).toMatchObject({ totalGain: 14000, stillHeld: [{ name: "INFY", qty: 30 }] });
    const big = (
      await worked("capital-gains-india", {
        trades: "2024-01-01, ABC, buy, 1000, 100\n2025-05-02, ABC, sell, 1000, 400",
      })
    ).result;
    expect(big.years[0]).toMatchObject({ longTerm: 300000, taxableLongTerm: 175000, tax: 21875 });
    // Exactly twelve months is still short; the next day is long.
    const edge = async (day: string) =>
      (
        await worked("capital-gains-india", {
          trades: `2025-01-10, X, buy, 1, 100\n${day}, X, sell, 1, 200`,
        })
      ).result.sales[0].term;
    expect(await edge("2026-01-10")).toBe("short");
    expect(await edge("2026-01-11")).toBe("long");
    const flat = (
      await worked(
        "capital-gains-india",
        "flat bought for 25 lakh on 10/06/2010 and sold for 90 lakh on 03/05/2026",
      )
    ).result;
    const indexed = (9000000 - (2500000 * 384) / 167) * 0.2;
    expect(flat.options.map((one: Any) => Math.round(one.tax))).toEqual([
      812500,
      Math.round(indexed),
    ]);
    expect((await worked("capital-gains-india", "flat sold for 90 lakh")).needs).toMatch(
      /bought for/,
    );
  });

  it("freelancer: the option, the limits of goods and services, and the advance tax plan", async () => {
    const small = (
      await worked(
        "freelancer-tax-gst",
        "freelance receipts 18 lakh, expenses 4 lakh",
        "2026-05-01",
      )
    ).result;
    expect(small).toMatchObject({
      cheaperWay: "presumptive",
      gst: { needed: false, limit: 2000000 },
      presumptive: { profit: 900000, tax: 0 },
    });
    const real = (
      await worked(
        "freelancer-tax-gst",
        { receipts: 4000000, expenses: 3000000, year: "2026-27" },
        "2026-05-01",
      )
    ).result;
    expect(real).toMatchObject({ cheaperWay: "real", gst: { needed: true } });
    const four = (
      await worked(
        "freelancer-tax-gst",
        { receipts: 5000000, expenses: 2600000, year: "2026-27" },
        "2026-07-01",
      )
    ).result;
    expect(four.advanceTax.map((one: Any) => one.due)).toEqual([
      "2026-06-15",
      "2026-09-15",
      "2026-12-15",
      "2027-03-15",
    ]);
    expect(four.advanceTax.reduce((sum: number, one: Any) => sum + one.amount, 0)).toBe(
      four.realAccounts.tax,
    );
    expect(
      (await worked("freelancer-tax-gst", "I sell goods to other states, turnover 5 lakh")).result
        .gst.needed,
    ).toBe(true);
  });

  it("salary: the PF ceiling and the wage rule follow the month of the slip", async () => {
    const slip = { basic: 40000, hra: 16000, special: 34000, professionalTax: 200, tds: 3500 };
    const before = (
      await worked("salary-slip-explainer", { ...slip, pf: 1800, net: 84500, month: "2026-08" })
    ).result;
    expect(before).toMatchObject({ gross: 90000, inHand: 84500, wagesForPf: 45000 });
    expect(before.flags.join(" ")).toMatch(/legal ceiling of ₹15,000/);
    const after = (
      await worked("salary-slip-explainer", { ...slip, pf: 1800, net: 84000, month: "2026-11" })
    ).result;
    expect(after.flags.join(" ")).toMatch(/₹3,000 is due/);
    expect(after.flags.join(" ")).toMatch(/₹500 is not explained/);
    const ctc = (
      await worked("salary-slip-explainer", "12 lakh ctc me in hand kitna", "2026-10-01")
    ).result;
    // 12 lakh, basic 6 lakh: 36,000 PF of the employer and 28,860 gratuity inside, 36,000 own PF, 2,500 tax of the state.
    expect(ctc.inHandYear).toBe(1200000 - 36000 - 28860 - 36000 - 2500);
    expect(ctc.assumed.length).toBeGreaterThan(3);
  });

  it("two offers: what is left after living costs, and the variable part apart", async () => {
    const { result } = await worked(
      "offer-comparison-india",
      "TCS 12 lakh vs Infosys 14 lakh with 2 lakh variable, rent 18000",
      "2026-10-01",
    );
    expect(result.offers.map((one: Any) => [one.name, one.ctc, one.livingCost])).toEqual([
      ["TCS", 1200000, 0],
      ["INFOSYS", 1400000, 216000],
    ]);
    expect(result.better).toBe("TCS");
    expect((await worked("offer-comparison-india", "kaunsa offer lu")).needs).toMatch(
      /both offers/,
    );
  });

  it("a loan paid down month by month gives what the formula gives", async () => {
    const { result } = await worked(
      "loan-prepay-advisor",
      "home loan 30 lakh at 8.5% for 20 years, extra 2 lakh prepay karu ya 10% return pe invest",
    );
    const r = 0.085 / 12;
    const emi = (3000000 * r) / (1 - (1 + r) ** -240);
    expect(result.asItIs.emi).toBeCloseTo(emi, 1);
    expect(result.asItIs.interest).toBeCloseTo(emi * 240 - 3000000, -1);
    expect(result.keepEmi.months).toBe(
      Math.ceil(-Math.log(1 - (2800000 * r) / emi) / Math.log(1 + r)),
    );
    expect(result.keepEmi.saved).toBeGreaterThan(result.lowerEmi.saved);
    expect(result.invest.atOldEndIfInvested).toBeCloseTo(200000 * 1.1 ** 20, -1);
    expect(
      (await worked("loan-prepay-advisor", { outstanding: 1000000, rate: 12, emi: 9000 })).needs,
    ).toMatch(/does not even cover/);
    expect(
      (
        await worked("loan-prepay-advisor", {
          outstanding: 100000,
          rate: 12,
          yearsLeft: 1,
          lump: 100000,
        })
      ).needs,
    ).toMatch(/covers the whole loan/);
  });

  it("a statement: every line in one head, the sums tie, income is no spending", async () => {
    const statement =
      "Date,Narration,Debit,Credit\n03/10/2026,UPI-SWIGGY,450,\n05/10/2026,NETFLIX,649,\n06/10/2026,RENT OCT,18000,\n01/10/2026,SALARY,,80000\n05/11/2026,NETFLIX,649,\n06/11/2026,RENT NOV,18000,\n01/11/2026,SALARY,,80000";
    const { result } = await worked("family-budget-reset", { statement });
    expect(result).toMatchObject({
      total: 37748,
      months: 2,
      perMonth: 18874,
      check: { ties: true, linesRead: 5 },
    });
    expect(result.leaks[0]).toMatchObject({ what: "netflix", perMonth: 649 });
    expect(result.savedNow).toBe(80000 - 18874);
  });
});

describe("papers and complaints", () => {
  it("a policy is quoted with its page, and the cut for the room is worked out", async () => {
    const policy =
      "Page 4\n3.1 Pre-existing diseases shall be covered after 48 months of continuous cover.\n3.2 Room rent is limited to 1% of the sum insured per day.\nPage 7\n5. Co-payment of 20% applies above age 60.";
    const { result } = await worked("insurance-policy-reader", { policy });
    const point = (name: string) => result.clauses.find((one: Any) => one.point === name);
    expect(point("Pre-existing disease")).toMatchObject({ state: "red", quotes: [{ page: 4 }] });
    expect(point("Co-payment").quotes[0]).toMatchObject({
      page: 7,
      quote: "Co-payment of 20% applies above age 60.",
    });
    expect(point("Claim path").state).toBe("missing");
    const bill = (
      await worked("insurance-policy-reader", {
        bill: 400000,
        sumInsured: 500000,
        roomLimitPercent: 1,
        roomPerDay: 8000,
        copayPercent: 10,
      })
    ).result;
    expect(bill.insurerPays).toBe(400000 * (5000 / 8000) * 0.9);
  });

  it("fraud: the bank's deadline follows the day of the payment, and nothing is claimed for him", async () => {
    // 24 Dec 2026 is a Thursday; the 26th is a fourth Saturday, the 27th a Sunday.
    const old = (
      await worked(
        "cyber-fraud-first-hour",
        { amount: 25000, day: "2026-12-24", way: "UPI" },
        "2026-12-24",
      )
    ).result;
    expect(old).toMatchObject({
      deadline: "2026-12-29",
      rule: { name: "RBI circular of 6 July 2017" },
    });
    expect(old.steps[0]).toMatch(/1930/);
    const fresh = (
      await worked("cyber-fraud-first-hour", "upi se 25000 kat gaye abhi", "2027-01-04")
    ).result;
    expect(fresh.deadline).toBe("2027-01-09");
    expect(fresh.letter).toContain("[Only if it is true: I shared no OTP");
    expect(
      (await worked("cyber-fraud-first-hour", "maine otp de diya aur 40000 kat gaye")).result
        .yourPosition,
    ).toMatch(/bears the loss until/);
  });

  it("a complaint goes where the amount paid belongs, with its last day", async () => {
    const at = async (paid: number) =>
      (await worked("consumer-complaint", { paid, day: "2026-09-10" })).result;
    expect(await at(45000)).toMatchObject({
      commission: "District Commission",
      fee: 0,
      lastDay: "2028-09-10",
    });
    expect(await at(5000001)).toMatchObject({ commission: "State Commission", fee: 2000 });
    expect(await at(25000000)).toMatchObject({ commission: "National Commission" });
    expect((await at(45000)).letter).toContain("10 Jan 2027");
  });

  it("an RTI asks for records, never for reasons, and counts the appeal", async () => {
    const { result } = await worked(
      "rti-writer",
      "RTI likho: why was the road work in ward 12 stopped; amount spent on street lights since April 2025",
    );
    expect(result.letter).toMatch(
      /1\. Certified copies of the note sheets.*the road work in ward 12 stopped/,
    );
    expect(result.letter).toMatch(/2\. Amount spent on street lights/);
    expect(result.letter).not.toMatch(/\bwhy\b/i);
    const appeal = (await worked("rti-writer", "RTI filed on 05/11/2026, jawab nahi aaya")).result;
    expect(appeal).toMatchObject({ answerDue: "2026-12-05", firstAppealBy: "2027-01-04" });
  });

  it("a lease and a contract: red only with a quote, missing is said as missing", async () => {
    const lease = (
      await worked("rent-agreement-review", {
        agreement:
          "1. The Licensee pays a monthly rent of Rs. 22,000 by the 5th.\n2. The owner may enter the flat at any time.\n3. Either side may give one month's notice.",
      })
    ).result;
    const red = lease.points.filter((one: Any) => one.state === "red");
    expect(red.map((one: Any) => one.point)).toEqual(["Entry of the owner"]);
    expect(red[0].quotes[0]).toMatchObject({
      line: 2,
      quote: "The owner may enter the flat at any time.",
    });
    expect(lease.points.find((one: Any) => one.point === "Deposit").state).toBe("missing");
    expect(
      (await worked("rent-agreement-review", "kiraya 22000, 3 months deposit, brokerage 22000"))
        .result.moveIn,
    ).toBe(110000);
    const contract = (
      await worked("contract-redflags", {
        contract:
          "2. Payment within 90 days of invoice.\n3. All intellectual property vests in the Company upon creation.\n5. The Company may terminate at any time without notice.",
      })
    ).result;
    expect(
      contract.points.filter((one: Any) => one.state === "red").map((one: Any) => one.point),
    ).toEqual(["Payment day", "Rights in the work", "Ending it"]);
    const late = (
      await worked("contract-redflags", {
        amount: 120000,
        accepted: "2026-09-01",
        agreedDays: 60,
        bankRate: 5.5,
      })
    ).result;
    expect(late.due).toBe("2026-10-16");
  });

  it("forms and photos: the right list, an end date that is told, and a file that is measured", async () => {
    const papers = (
      await worked("govt-form-helper", { prompt: "passport banwana hai", have: ["Aadhaar"] })
    ).result;
    expect(papers.papers.map((one: Any) => one.have)).toEqual([
      true,
      false,
      false,
      // The copies of these papers are no paper he could lack.
      undefined,
    ]);
    expect(
      (await worked("govt-form-helper", "aadhaar me address badalna hai", "2027-08-01")).result
        .answer,
    ).toMatch(/valid until 14 Jun 2027/);
    const crop = (
      await worked("exam-form-photo-kit", "SSC form ke liye photo 50kb, meri photo 3000x4000")
    ).result;
    expect(crop.target).toMatchObject({ width: 200, height: 230, minKB: 20, maxKB: 50 });
    expect(crop.crop.width / crop.crop.height).toBeCloseTo(200 / 230, 3);
    const bad = (
      await worked("exam-form-photo-kit", {
        exam: "ssc",
        what: "photo",
        finalBytes: 51201,
        finalWidth: 200,
        finalHeight: 230,
      })
    ).result;
    expect(bad.ready).toBe(false);
  });
});

describe("work and study", () => {
  it("the gap between advert and resume shows the line that proves it", async () => {
    const { result } = await worked("job-application-kit", {
      job: "Accounts executive. Must know Tally and GST returns. Excel required.",
      resume:
        "Accountant.\nFiled GST returns for 14 clients every month.\nresponsible for billing in Tally",
    });
    expect(result.missing).toEqual(["excel"]);
    expect(result.requirements.find((one: Any) => one.asks === "gst").proof).toMatch(/14 clients/);
    expect(result.weakLines).toEqual(["responsible for billing in Tally"]);
  });

  it("an interview is scored by the fixed weights", async () => {
    const run = await script("mock-interview", "scripts/score.mjs", {
      answers: [{ answersTheQuestion: 4, proof: 2, structure: 3, knowledge: 4, delivery: 3 }],
      lastScore: 58,
    });
    // 20 + 10 + 12 + 16 + 6
    expect(JSON.parse(run.value.output)).toMatchObject({
      score: 64,
      practise: [{ part: "proof from own work" }, { part: "clear order" }],
    });
    expect(
      (await script("mock-interview", "scripts/score.mjs", { answers: [{ proof: 9 }] })).error,
    ).toMatch(/from 0 to 5/);
  });

  it("a card that quotes what the chapter does not say, or the wrong page, is caught", async () => {
    const text = `Page 12\n${"Plants make food in sunlight from water and air every day. ".repeat(4)}\nPage 13\n${"Cells set energy free from that food by day and by night. ".repeat(4)}`;
    const { result } = await worked("lesson-from-chapter", {
      text,
      check: [
        { quote: "energy free from that food", page: 13 },
        { quote: "Plants make food", page: 13 },
        { quote: "Plants sleep", page: 12 },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.quotes.map((one: Any) => one.problem ?? "holds")).toEqual([
      "holds",
      "it stands on page 12",
      "these words are not in the chapter",
    ]);
  });

  it("a message is checked for blanks, a wish and a real day; a change and a phase plan add up", async () => {
    const check = await script("message-writer", "scripts/check.mjs", {
      kind: "email",
      draft: "Subject: Tap\nPlease send somebody soon. [name]",
    });
    expect(JSON.parse(check.value.output).toFix.map((one: Any) => one.what)).toEqual(
      expect.arrayContaining(["open blank [name]", "no real date"]),
    );
    const plan = (await worked("site-papers", { weeks: 24, floors: 2, start: "2027-01-04" }))
      .result;
    expect(plan.phases.at(-1).to).toBe("2027-06-20");
    plan.phases
      .slice(1)
      .forEach((one: Any, at: number) => expect(one.from > plan.phases[at].to).toBe(true));
  });

  it("notes become decisions, tasks and questions in three languages, in the words that were said", async () => {
    const run = await invoke("meeting-notes", {
      text: "Ravi: I will send the quote by Friday.\nWe decided to go with vendor A.\nAsha to book the hall on 12/01/2027.\nMeena kal tak drawing bhejegi.\nWho pays the advance?\nरवि कल तक रिपोर्ट भेजेगा।",
    });
    expect(run.value.actions.map((one: Any) => [one.owner, one.due])).toEqual([
      ["Ravi", "Friday"],
      ["Asha", "12/01/2027"],
      ["Meena", "kal"],
      ["रवि", "कल"],
    ]);
    expect(run.value).toMatchObject({
      decisions: ["We decided to go with vendor A."],
      questions: ["Who pays the advance?"],
    });
  });
});

describe("the calculators", () => {
  const value = async (id: string, prompt: string) => {
    const run = await invoke(id, { prompt });
    expect(run.error, prompt).toBeUndefined();
    return run.value as Any;
  };

  it("site quantities from feet, inches and metres", async () => {
    const id = "site-quantity-estimator";
    const slab = await value(id, "20 x 15 ft slab, 5 inch thick, kitna cement lagega");
    expect(slab.volume).toBeCloseTo(20 * 15 * (5 / 12) * 0.0283168, 2);
    expect(slab.cementBags).toBe(Math.ceil((slab.orderVolume * 1.54) / 5.5 / 0.035));
    expect((await value(id, "3 मीटर ऊँचाई की सीढ़ी")).risers).toBe(18);
    expect((await value(id, "24 bars of 12 mm, 6 m each")).weightKg).toBeCloseTo(
      (144 * 144) / 162,
      2,
    );
    expect((await value(id, "tiles for 12 x 10 ft, tile 600 x 600 mm")).count).toBe(
      Math.ceil((11.148 / 0.36) * 1.1),
    );
    expect((await value(id, "cut list 900 x 4, 600 x 3 from stock 2400")).boardCount).toBe(3);
    const none = await invoke(id, { prompt: "stairs" });
    expect(none).toMatchObject({ ok: false, needsInput: ["totalRise"] });
  });

  it("market numbers: Wilder's RSI against a second way, and no value without its inputs", async () => {
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61,
      46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64, 46.21,
    ];
    const moves = closes.slice(1).map((one, at) => one - closes[at]!);
    const smooth = (list: number[]) =>
      list
        .slice(14)
        .reduce(
          (held, one) => held + (one - held) / 14,
          list.slice(0, 14).reduce((a, b) => a + b, 0) / 14,
        );
    const [up, down] = [
      smooth(moves.map((one) => Math.max(0, one))),
      smooth(moves.map((one) => Math.max(0, -one))),
    ];
    const run = await invoke("market-study", { part: "rsi", closes });
    expect(run.value.rsi).toBeCloseTo((100 * up) / (up + down), 1);
    expect(
      (await value("market-study", "max drawdown: 100 120 90 110 80 130")).maxDrawdownPct,
    ).toBeCloseTo(33.33, 2);
    expect(
      (await value("market-study", "position size capital 5 lakh risk 1% entry 250 stop 240"))
        .units,
    ).toBe(500);
    expect(
      (await invoke("market-study", { prompt: "position size entry 250" })).needsInput,
    ).toEqual(["capital", "riskPct", "stop"]);
    expect((await invoke("market-study", { entry: 100, stop: 95, target: 90 })).error).toMatch(
      /same side/,
    );
  });

  it("kitchen, home and body", async () => {
    expect(
      (
        await value(
          "kitchen-helper",
          "4 logon ki recipe 10 logon ke liye: 1 kg chicken, 2 cup curd",
        )
      ).items,
    ).toMatchObject([{ now: 2500 }, { now: 5 }]);
    expect(
      (await value("kitchen-helper", "grocery list: 2 onions, 200 g paneer, 1 onion, 300 g paneer"))
        .answer,
    ).toMatch(/3 onion, 500 g paneer/);
    const split = await value(
      "home-planner",
      "envelopes for 60000: rent 18000, food 20%, travel, savings 20%",
    );
    expect(split.rows.map((one: Any) => one.amount)).toEqual([18000, 12000, 18000, 12000]);
    const chores = await value(
      "home-planner",
      "chore roster for Asha, Ravi and Meena: dishes daily, laundry, bathroom, bins",
    );
    const loads = Object.values(chores.load) as number[];
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
    expect((await value("wellbeing-planner", "sleep 6, 7, 5.5, 8, 6")).debt).toBe(7.5);
    expect(
      (await value("wellbeing-planner", "chest pain since morning, bad sleep")).answer,
    ).toMatch(/112 or 108/);
  });

  it("code: findings with their line, only the new lines of a diff, and no secret repeated", async () => {
    const secret = ["hunter2", "hunter2"].join("");
    const run = await invoke("code-review", {
      code: `const password = "${secret}";\nfor (const id of ids) {\n  const row = await db.query("select a from t where id = " + id);\n}\ntry { go(); } catch (e) {}`,
    });
    expect(run.value.findings.map((one: Any) => [one.rule, one.line])).toEqual(
      expect.arrayContaining([
        ["hardcoded-secret", 1],
        ["sql-injection", 3],
        ["query-in-loop", 3],
        ["empty-catch", 5],
      ]),
    );
    expect(JSON.stringify(run.value)).not.toContain(secret);
    const diff = await invoke("code-review", {
      code: "diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -10,2 +10,3 @@\n eval(old)\n+eval(fresh)\n b();",
    });
    expect(diff.value.findings.map((one: Any) => one.line)).toEqual([11]);
    expect(
      (await value("code-change-kit", "next version after 2.1.0: breaking: rename field id")).next,
    ).toBe("3.0.0");
    expect(
      (await value("code-change-kit", "commit message: fixed the crash on empty cart")).message,
    ).toBe("fix: fix the crash on empty cart");
  });
});

describe("in the turn", () => {
  it("the method and its numbers reach the model, and a private result keeps the turn on this PC", async () => {
    const run = await invoke("loan-prepay-advisor", {
      prompt: "loan 10 lakh 9% 10 years, extra 1 lakh",
    });
    const joined = joinCapabilityRun("skill", {
      ...run,
      name: "Loan prepay advisor",
      detail: "",
    } as Any);
    expect(joined.evidence).toMatch(/<<<METHOD[\s\S]*METHOD>>>[\s\S]*<<<COMPUTED\nPay ₹1,00,000/);
    expect(joined.sensitive).toBe(false);
    const missing = await invoke("loan-prepay-advisor", { prompt: "loan prepay karu?" });
    expect(
      joinCapabilityRun("skill", { ...missing, name: "Loan", detail: "" } as Any).evidence,
    ).toMatch(/has not calculated anything yet: I need the loan amount/);
    const own = await invoke("family-budget-reset", {
      statement: "2026-10-03 Swiggy 450\n2026-10-05 Netflix 649\n2026-10-06 Rent 18000",
    });
    expect(
      joinCapabilityRun("skill", { ...own, name: "Family budget reset", detail: "" } as Any)
        .sensitive,
    ).toBe(true);
  });
});
