// @vitest-environment jsdom
/**
 * The shipped mini apps of the owner's day (money, bills, invoices, PC, study, meetings, videos, reading, sites, jobs,
 * papers), each through the real handler, gate, sandbox, tools, plugins and his real books on a throwaway workspace, with
 * right, wrong and missing input. The expected figures are worked out here.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { moduleBench, type ModuleBench } from "./helpers/module-bench";

const load = createRequire(import.meta.url);
let bench: ModuleBench;
beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  bench = await moduleBench();
}, 60_000);
afterAll(() => bench.close());

const open = async (id: string) => {
  await bench.on(id);
  bench.asked();
  return (action: string, args?: Record<string, unknown>) => bench.run(id, action, args);
};
const DAY = 86_400_000;
const day = (ahead: number) => {
  const at = new Date(Date.now() + ahead * DAY);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
};

describe("Hisab", () => {
  const id = "modules/automation/hisab";
  it("shows the one set of books: entries, budget, udhaar and what needs him", async () => {
    const run = await open(id);
    expect((await run("overview")).value.answer).toContain("No entry");
    for (const text of ["450 zomato dinner", "50 chai", "salary 20000 received"])
      expect((await run("add", { text })).ok).toBe(true);
    expect(bench.asked()).toHaveLength(3);
    await run("budget", { category: "food", amount: 400 });
    await run("udhaar", { person: "Ravi", amount: 2000 });
    await run("settle", { person: "Ravi", amount: 500 });
    const seen = await run("overview");
    expect(seen.value).toMatchObject({
      spent: 500,
      received: 20_000,
      left: 19_500,
      owedToMe: 1500,
    });
    expect(seen.value.look[0]).toMatchObject({ what: "food budget" });
    expect(seen.value.look[0].why).toContain("₹100");
    expect(seen.private).toBe(true);
    // It keeps no copy: the books are Money Desk's, and the module has no file of its own.
    expect(fs.existsSync(bench.file("data", "modules", "automation-hisab.json"))).toBe(false);
    const books = await bench.desk.friday.invokeToolPack("tools/productivity/money-desk#summary", {
      period: "month",
    });
    expect(books.value.expense).toBe(500);
  });

  it("brings a statement in once, and says what it does not understand", async () => {
    const run = await open(id);
    const date = day(0).split("-").reverse().join("/");
    bench.write(
      "bank.csv",
      `Date,Narration,Withdrawal,Deposit\n${date},UPI-PETROL PUMP,700,\n${date},REFUND,,100\n`,
    );
    const look = await run("statement_look", { path: "bank.csv" });
    expect(look.value).toMatchObject({ count: 2, spent: 700, received: 100 });
    expect((await run("find", { query: "petrol", period: "all" })).value.count).toBe(0);
    await run("statement", { path: "bank.csv" });
    await run("statement", { path: "bank.csv" });
    expect((await run("find", { query: "petrol", period: "all" })).value.count).toBe(1);
    expect((await run("add", { text: "dinner" })).error).toContain("amount");
    expect((await run("settle", { person: "Nobody" })).ok).toBe(false);
    expect(await run("add")).toMatchObject({ ok: false, needsInput: ["text"] });
  });
});

describe("Bills and Renewals", () => {
  const id = "modules/automation/bills-and-renewals";
  it("adds the months up, marks a bill as paid and writes it into the books on request", async () => {
    const run = await open(id);
    expect((await run("overview")).value.answer).toContain("add the first one");
    await run("add", { name: "Rent", amount: 9000, due: day(3), every: "month" });
    await run("add", {
      name: "Car insurance",
      amount: 12_000,
      due: day(200),
      every: "year",
      kind: "insurance",
    });
    const { value } = await run("overview", { days: 60 });
    expect(value).toMatchObject({ late: 0, week: 9000, perYear: 9000 * 12 + 12_000 });
    expect(value.months.reduce((sum: number, one: { amount: number }) => sum + one.amount, 0)).toBe(
      18_000,
    );
    expect(bench.asked()).toEqual([]);
    const paid = await run("paid", { name: "rent", books: true });
    expect(paid.value.answer).toContain("in your books too");
    expect(bench.asked()).toHaveLength(1);
    expect((await run("history", { name: "Rent" })).value.paid[0].amount).toBe(9000);
    expect((await run("overview", { days: 20 })).value.week).toBe(0);
    expect((await run("paid", { name: "water" })).error).toContain("water");
    // The page and the plugin show one list.
    const plugin = await bench.desk.friday.invokeToolPack(
      "plugins/installed/bill-radar#bill_costs",
      {},
    );
    expect(plugin.value.bills).toHaveLength(2);
  });

  it("puts a bill of the 31st on the last day of a short month", () => {
    const { overview } = load("../../modules/automation/bills-and-renewals/index.cjs");
    const bills = [
      {
        name: "Loan",
        amount: 1000,
        due: "2027-01-31",
        dayOfMonth: 31,
        every: "month",
        daysLeft: 30,
      },
    ];
    const seen = overview(
      { now: () => new Date(2027, 0, 1) },
      { days: 119, given: { due: { bills }, costs: { ok: false } } },
    );
    expect(seen.months.map((one: { month: string }) => one.month)).toEqual([
      "2027-01",
      "2027-02",
      "2027-03",
      "2027-04",
    ]);
  });
});

describe("Invoice and GST Register", () => {
  const id = "modules/automation/invoice-gst-register";
  // A made-up GSTIN; its last character is worked out below as the rule says.
  const gstin = (state: string) => {
    const letters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const body = `${state}AAAPA1234A1Z`;
    const sum = [...body].reduce((all, letter, i) => {
      const product = letters.indexOf(letter) * (i % 2 ? 2 : 1);
      return all + Math.floor(product / 36) + (product % 36);
    }, 0);
    return body + letters[(36 - (sum % 36)) % 36];
  };
  it("works out the month: sales, input tax and the difference, by head", async () => {
    const run = await open(id);
    expect((await run("document", { number: "INV-0001" })).error).toContain("no invoice");
    await run("invoice", { customer: "Example Traders", amount: 10_000, gstRate: 18, sent: true });
    await run("invoice", {
      customer: "Far Shop",
      amount: 1180,
      gstRate: 18,
      gstIncluded: true,
      interstate: true,
      sent: true,
    });
    await run("invoice", { customer: "Draft", amount: 5000, gstRate: 18 });
    expect(bench.asked()).toHaveLength(3);
    expect((await run("me", { name: "Example Works", gstin: gstin("08") })).ok).toBe(true);
    // Same state as mine: CGST and SGST. Another state is seen from the first two digits.
    await run("purchase", {
      supplier: "Cement House",
      amount: 1000,
      gstRate: 18,
      gstin: gstin("08"),
      number: "9",
    });
    await run("purchase", { supplier: "Far Steel", amount: 500, gstRate: 18, gstin: gstin("27") });
    await run("purchase", { supplier: "Tea stall", amount: 100, gstRate: 5 });
    expect(bench.asked()).toEqual([]);
    const { value } = await run("overview", { month: day(0).slice(0, 7) });
    expect(value).toMatchObject({
      sales: 11_000,
      outTax: 1980,
      inTax: 270,
      toPay: 1710,
      unpaid: 12_980,
    });
    expect(value.heads).toEqual([
      { name: "CGST", out: 900, in: 90, left: 810 },
      { name: "SGST", out: 900, in: 90, left: 810 },
      { name: "IGST", out: 180, in: 90, left: 90 },
    ]);
    expect(value.answer).toContain("1 draft is not counted");
    const again = await run("purchase", {
      supplier: "cement house",
      amount: 1,
      gstRate: 18,
      number: "9",
    });
    expect(again.error).toContain("already");
    const wrong = `${gstin("08").slice(0, 14)}${gstin("08").endsWith("0") ? "1" : "0"}`;
    expect(
      (await run("purchase", { supplier: "X", amount: 1, gstRate: 18, gstin: wrong })).error,
    ).toContain("not written correctly");
    expect((await run("overview", { month: "13/2026" })).error).toContain("2026-12");
    const lines = { number: "INV-0001", items: "Bricks, 1000, 7\nSand, 2, 1,500" };
    expect((await run("document_look", lines)).value.items).toHaveLength(2);
    expect((await run("document_look", { ...lines, items: "Bricks, 1, 7" })).error).toContain(
      "₹10,000",
    );
    expect((await run("document_look", { ...lines, items: "Bricks" })).error).toContain(
      "name, quantity, price",
    );
    await run("mark", { number: "INV-0001", op: "paid" });
    expect((await run("overview", { month: day(0).slice(0, 7) })).value.unpaid).toBe(1180);
  });

  it("says on a new invoice that the 12% and 28% rates have ended, and not on an old one", () => {
    const { invoice } = load("../../modules/automation/invoice-gst-register/index.cjs");
    const made = (gstRate: number, date: string) =>
      invoice({}, { gstRate, given: { done: { answer: "Registered.", invoice: { date } } } })
        .answer as string;
    expect(made(12, "2026-12-10")).toContain("ended on 22 September 2025");
    expect(made(28, "2026-12-10")).toContain("ended on 22 September 2025");
    expect(made(12, "2025-08-10")).toBe("Registered.");
    expect(made(18, "2026-12-10")).toBe("Registered.");
  });

  it("names the return days of a monthly and a quarterly filer, with the source and the year", () => {
    const { overview } = load("../../modules/automation/invoice-gst-register/index.cjs");
    const tools = { now: () => new Date(2027, 0, 12), data: { list: () => [] } };
    const dates = (filing: string) =>
      overview(tools, { filing, given: { list: { invoices: [] } } }).dates.map(
        (one: { day: string; what: string }) => `${one.day} ${one.what.slice(0, 25)}`,
      );
    expect(dates("monthly").slice(0, 2)).toEqual([
      "2027-01-20 GSTR-3B and its tax for D",
      "2027-02-11 GSTR-1 for January 2027",
    ]);
    expect(
      dates("quarterly")
        .slice(0, 2)
        .map((one: string) => one.slice(0, 17)),
    ).toEqual(["2027-01-13 GSTR-1", "2027-01-22 GSTR-3"]);
    expect(overview(tools, { given: { list: { invoices: [] } } }).answer).toMatch(
      /83\/2020.*checked \d{4}-/,
    );
  });
});

describe("PC Health", () => {
  const id = "modules/system/pc-health";
  it("never calls a check good that did not run, and explains a fix before it runs", async () => {
    const run = await open(id);
    const { value } = await run("overview");
    expect(value.checkedCount).toBeGreaterThan(0);
    for (const one of value.checks.filter((row: { state: string }) => row.state !== "checked"))
      expect(value.answer).toContain(one.check);
    expect(value.weeks.at(-1).score).toBe(value.score);
    expect(bench.asked()).toEqual([]);
    expect((await run("fix_look", { fix: "clear the DNS cache" })).value.answer).toContain(
      "Nothing has run",
    );
    bench.desk.answer = () => 1;
    expect((await run("fix", { fix: "clear the DNS cache" })).ok).toBe(false);
    bench.desk.answer = () => 0;
    expect(bench.asked().join()).toMatch(/DNS/);
    expect((await run("fix", { fix: "delete everything" })).ok).toBe(false);
  }, 180_000);
});

describe("Study Room", () => {
  const id = "modules/automation/study-room";
  it("plans the day from real cards and exams", async () => {
    const run = await open(id);
    await run("exam", { name: "Physics", date: day(20), hours: 10 });
    await run("cards", { deck: "Physics", lines: "Unit of force? = Newton\nWater - H2O" });
    await run("cards", { deck: "physics", lines: "Speed of light? = 3 lakh km/s" });
    const { value } = await run("overview");
    expect(value).toMatchObject({ due: 3, decks: [{ name: "Physics", cards: 3 }] });
    expect(value.plan.map((one: { name: string }) => one.name)).toEqual(["Study cards", "Physics"]);
    expect(value.minutes).toBe(value.plan[0].minutes + value.plan[1].minutes);
    expect((await run("due")).value.cards.every((one: { back: string }) => one.back === "")).toBe(
      true,
    );
    await run("grade", { card: "Unit of force?", grade: "good" });
    expect((await run("overview")).value.due).toBe(2);
    expect((await run("cards", { deck: "Physics", lines: "no mark here" })).error).toContain(
      "question = answer",
    );
    expect((await run("quiz", { deck: "Chemistry" })).ok).toBe(false);
    expect((await run("cards_look")).error).toContain("Paste your notes");
    await run("log", { minutes: 45, subject: "Physics" });
    expect((await run("overview")).value).toMatchObject({ done: 45, exams: [{ hours: 0.8 }] });
  });
});

describe("Meeting Room", () => {
  const id = "modules/communication/meeting-room";
  it("turns loose notes into actions by person, minutes and tasks", async () => {
    const run = await open(id);
    expect((await run("minutes")).ok).toBe(false);
    const text =
      "Decided to buy cement. Ravi to send the quote by Friday. I will call the architect. It rained.";
    const noted = await run("note", { about: "Site meeting", text });
    expect(noted.value.actions.map((one: { who: string }) => one.who)).toEqual(["Ravi", "Me"]);
    expect((await run("overview")).value).toMatchObject({ count: 1, openCount: 2, peopleCount: 2 });
    const minutes = (await run("minutes")).value.text as string;
    expect(minutes.indexOf("Decided")).toBeLessThan(minutes.indexOf("Discussed"));
    expect(minutes.match(/quote/g)).toHaveLength(1);
    bench.asked();
    expect((await run("tasks")).value.answer).toContain("2 tasks");
    expect(bench.asked()).toHaveLength(2);
    const tasks = await bench.desk.friday.invokeToolPack(
      "tools/productivity/task-planner#list_tasks",
      {},
    );
    expect(tasks.value.count).toBe(2);
    await run("done", { words: "quote" });
    expect((await run("overview")).value.openCount).toBe(1);
  });
});

describe("Creator Studio", () => {
  const id = "modules/automation/creator-studio";
  it("shows late and tight videos and checks what can be checked", async () => {
    const run = await open(id);
    await run("add", { title: "How I plan my week", date: day(2), stage: "script" });
    await run("add", { title: "Old promise", date: day(-3), stage: "edit" });
    const { value } = await run("overview");
    expect(value).toMatchObject({ inWork: 2, late: 1 });
    expect(value.videos[1].state).toBe("3 stages left, 2 days to go");
    await run("move", { title: "plan my week", stage: "ready" });
    expect((await run("overview")).value.ready).toBe(1);
    const check = await run("ready", {
      title: "How I plan my week in 10 minutes",
      chapters: "0:00 A\n0:30 B",
    });
    expect(check.value.answer).toContain("chapters");
    expect((await run("ready")).error).toContain("Give the video");
    expect((await run("move", { title: "nothing like it" })).ok).toBe(false);
  });
});

describe("Reading Desk", () => {
  const id = "modules/communication/reading-desk";
  it("saves a page, reads it offline, finds words in it and cites it", async () => {
    const run = await open(id);
    const body = "Solar power can run a house. ".repeat(60) + "Batteries keep power for the night.";
    bench.desk.web = (url) =>
      url.includes("example.com/solar")
        ? `<html><head><title>Solar at home</title></head><body><article><p>${body}</p></article></body></html>`
        : undefined;
    expect((await run("open")).error).toContain("Save a page");
    await run("save", { link: "https://example.com/solar" });
    bench.desk.web = () => undefined;
    const { value } = await run("overview");
    expect(value).toMatchObject({
      count: 1,
      items: [{ title: "Solar at home", site: "example.com" }],
    });
    expect((await run("open")).value.text).toContain("Solar power");
    expect((await run("find", { words: "batteries" })).value.found[0].text).toContain("Batteries");
    expect(
      (await run("cite", { what: "solar", kind: "saved page" })).value.citations[0].text,
    ).toContain("from https://example.com/solar");
    expect(await run("cite", { what: "10.1000/x" })).toMatchObject({ ok: false, offline: true });
    await run("done", { words: "solar" });
    expect((await run("overview", { feeds: false })).value.count).toBe(0);
  });
});

describe("Site Register", () => {
  const id = "modules/automation/site-register";
  it("measures work, bills it once with the deductions, and keeps the newest drawing", async () => {
    const run = await open(id);
    expect((await run("day", { site: "x", work: "y" })).error).toContain("Add it first");
    await run("project", {
      site: "Sharma house",
      client: "Mr Sharma",
      value: 351_000,
      retention: 5,
      tds: 1,
    });
    await run("day", { site: "sharma", work: "Footing", mason: 4, helper: 8 });
    await run("day", { site: "sharma", work: "Curing", problem: "cement late" });
    const report = (await run("report", { site: "sharma" })).value.text;
    expect(report).toContain("- Footing\n- Curing");
    expect(report).toContain("12 in all");
    expect((await run("bill_look", { site: "sharma" })).error).toContain("Nothing is measured");
    const footing = { site: "sharma", item: "RCC footing" };
    await run("measure", {
      ...footing,
      length: 1.5,
      width: 1.5,
      height: 0.4,
      number: 6,
      unit: "m3",
      rate: 6500,
    });
    expect((await run("measure", { ...footing, quantity: 1, unit: "kg" })).error).toContain("m3");
    expect((await run("measure", { ...footing, quantity: -9 })).error).toContain("5.4");
    // 5.4 m3 × ₹6,500 = ₹35,100; + 18% GST 6,318 − 5% 1,755 − 1% 351 = ₹39,312.
    const look = await run("bill_look", { site: "sharma" });
    expect(look.value.lines.map((one: { amount: number }) => one.amount)).toEqual([
      35_100, 6318, -1755, -351, 39_312,
    ]);
    bench.asked();
    expect((await run("bill", { site: "sharma" })).ok).toBe(true);
    expect(bench.asked()).toHaveLength(1);
    expect((await run("bill", { site: "sharma" })).error).toContain("billed already");
    expect((await run("overview")).value).toMatchObject({
      waiting: 39_312,
      held: 1755,
      labour: 12,
      sites: [{ progress: 10 }],
    });
    expect(
      (await run("received", { site: "sharma", bill: 1, amount: 39_000 })).value.answer,
    ).toContain("₹312 less");
    await run("drawing", { site: "sharma", number: "S-1", revision: "A" });
    await run("drawing", { site: "sharma", number: "S-1", revision: "R0" });
    expect(
      (await run("drawing", { site: "sharma", number: "s-1", revision: "A" })).error,
    ).toContain("not newer");
    expect((await run("day", { site: "sharma", work: "x", day: day(2) })).error).toContain(
      "still to come",
    );
  });
});

describe("Job Board", () => {
  const id = "modules/automation/job-board";
  it("finds the quiet ones, moves a stage and compares a CV with an advert", async () => {
    const run = await open(id);
    await run("add", { company: "Example Works", role: "Site engineer", day: day(-10) });
    await run("add", { company: "Sample Office", role: "Clerk", day: day(-1) });
    expect((await run("add", { company: "example works", role: "site engineer" })).error).toContain(
      "already",
    );
    expect((await run("overview")).value).toMatchObject({
      active: 2,
      quiet: 1,
      todo: [{ company: "Example Works" }],
    });
    for (const language of ["English", "Hinglish", "Hindi"])
      expect((await run("follow_up", { which: "example", language })).value.text).toContain(
        "Site engineer",
      );
    await run("move", { which: "example", stage: "interview", next: "Prepare", nextDay: day(3) });
    expect((await run("overview")).value.todo[0].when).toBe("in 3 days");
    expect((await run("move", { which: "example" })).error).toContain("what changed");
    expect((await run("follow_up", { which: "nobody" })).error).toContain("Example Works");
    bench.write(
      "cv.txt",
      "I planned concrete work with AutoCAD for many buildings in Pune and nearby.",
    );
    const fit = await run("fit", {
      cv: "cv.txt",
      advert: "AutoCAD, concrete, estimation, billing, planning, billing",
    });
    expect(fit.value).toMatchObject({
      percent: 60,
      have: 3,
      missing: [{ word: "billing", times: 2 }, { word: "estimation" }],
    });
  });
});

describe("Personal Papers", () => {
  const id = "modules/system/personal-papers";
  it("keeps the last four characters only, and says what ends", async () => {
    const run = await open(id);
    await run("add", {
      kind: "passport",
      number: "Z 123 9876",
      ends: day(100),
      place: "blue file",
    });
    await run("add", { kind: "passport", owner: "Asha", ends: day(-5) });
    await run("add", { kind: "PAN card" });
    const kept = fs.readFileSync(
      bench.file("data", "modules", "system-personal-papers.json"),
      "utf8",
    );
    expect(kept).toContain("9876");
    expect(kept).not.toMatch(/Z ?123/);
    const seen = await run("overview");
    expect(seen.private).toBe(true);
    // A passport is told early, although the owner asked for 90 days only.
    expect(seen.value).toMatchObject({ count: 3, over: 1, soon: 1, noPlace: 2 });
    expect((await run("where", { which: "my passport" })).value.answer).toContain("blue file");
    expect((await run("check", { job: "bank account" })).value.missing).toBe(0);
    expect((await run("check", { job: "home loan" })).value.needs[2].state).toBe(
      "not on your list",
    );
    bench.asked();
    expect((await run("remind", { which: "passport" })).value.answer).toContain(day(1));
    expect(bench.asked()).toHaveLength(1);
    expect((await run("remind", { which: "passport asha" })).error).toContain("over since");
    expect((await run("where", { which: "voter" })).error).toContain("passport");
    expect(await run("add")).toMatchObject({ ok: false, needsInput: ["kind"] });
    const cleared = await bench.desk.friday.changeModuleData(id, {
      op: "clear",
      collection: "papers",
    });
    expect(cleared.data.papers.rows).toEqual([]);
  });
});
