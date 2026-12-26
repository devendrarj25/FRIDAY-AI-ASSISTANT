/**
 * What the built-in skills, plugins and agents answer to the sentences of an ordinary day, in English, Hinglish and Hindi,
 * through their real runtimes. Every figure here was worked out by hand or stands in the source named beside it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pluginDesk, type PluginDesk } from "./helpers/shipped-plugins";
import { openAgentBench } from "./helpers/agent-bench";

const load = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
type Answer = Record<string, unknown> & {
  ok: boolean;
  answer?: string | undefined;
  error?: string | undefined;
};
const skills = load("../../electron/skills.cjs") as {
  invoke: (
    roots: object,
    id: string,
    input: object,
    ctx: object,
  ) => Promise<{ ok: boolean; error?: string; needsInput?: unknown; value?: unknown }>;
};
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "friday-content-"));
afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }));

async function call(id: string, input: object): Promise<Answer> {
  const run = await skills.invoke({ appRoot: ROOT, workspaceRoot: workspace }, id, input, {
    allowDisabled: true,
    trigger: "page",
  });
  const value = (run.value ?? {}) as Answer & { output?: string };
  if (typeof value.output === "string") {
    try {
      return { ...(JSON.parse(value.output) as Answer), ok: run.ok };
    } catch {
      return { ok: run.ok, answer: value.output, error: run.error };
    }
  }
  return { ...value, ok: run.ok, error: value.error ?? run.error };
}
const core = (id: string, prompt: string) => call(`skills/core/${id}`, { prompt });
const custom = (id: string, prompt: string) => call(`skills/custom/${id}`, { prompt });

/** [skill, what is said, what the answer must hold] */
const RIGHT: [string, string, RegExp][] = [
  // New regime, FY 2025-26: 12,25,000 taxable is ₹25,000 over the rebate, so the tax is that ₹25,000 and 4% cess.
  ["fin-invest-tax", "tax on 13 lakh salary FY 25-26", /26,000/],
  // 60 to 79 in the old regime: 3 lakh free, 10,000 + 1,00,000 on 10,00,000, and cess.
  [
    "fin-invest-tax",
    "senior citizen 65 pension 12 lakh 80C 1.5 lakh old regime FY 2025-26",
    /taxable 10,00,000, tax with cess 1,14,400[\s\S]*60 to 79/,
  ],
  [
    "fin-invest-tax",
    "12 lakh salary, 1.5 lakh in 80C and 25000 in 80D, old regime FY 2025-26",
    /1,75,000 of other deductions: taxable 9,75,000, tax with cess 1,11,800/,
  ],
  ["in-finance-calc", "EMI 40 lakh 8.4 25 years", /31,939\.97/],
  // Each of 24 instalments grows by 1.75% a quarter for the months that are left.
  ["in-finance-calc", "RD 5000 a month at 7% for 2 years", /1,29,099/],
  ["in-finance-calc", "SIP for 1 crore in 20 years at 12%", /10,008\.53 a month/],
  ["in-finance-calc", "पीपीएफ 1.5 लाख", /40,68,209/],
  ["in-finance-calc", "500 ka bill 4 logo me", /125\.00 each/],
  ["in-tax-invoice", "18% gst included 1180", /taxable ₹1,000\.00, GST ₹180\.00/],
  ["cal-date-time", "10:30 se 18:45 kitne ghante", /8 h 15 min/],
  ["cal-date-time", "is 2100 a leap year", /not a leap year/],
  ["cal-planner", "cron for every weekday at 9:30", /30 9 \* \* MON-FRI/],
  ["health-calc", "bmi 18 kg 110 cm 5 year child", /growth chart/],
  ["life-calc", "250 units ka bill 8 rupaye unit", /2000/],
  ["math-tools", "sin 30", /= 0\.5 \(angles in degrees\)/],
  ["math-tools", "15% of 1,50,000", /= 22500/],
  ["math-tools", "1,50,000 + 2,000", /= 152000/],
  ["math-tools", "औसत 4 8 15", /is 9 /],
  ["ops-convert", "1 tola in gram", /11\.66/],
  ["ops-convert", "5 feet 8 inch in cm", /172\.72/],
  ["ops-convert", "10 lakh in crore", /0\.1 crore/],
  [
    "saf-link-check",
    "ye message fraud hai kya? aapko 5000 cashback mila hai, turant UPI PIN dalo",
    /very likely a fraud/,
  ],
  ["saf-link-check", "is this safe https://incometax.gov.in.refund-claim.com", /high risk/],
];

/** [skill, what is said, the words of the refusal]: a refusal names the fault, never the insides of a skill. */
const WRONG: [string, string, RegExp][] = [
  ["cal-date-time", "31-02-2026 kaunsa din", /no such day as 31-02-2026/],
  ["cal-planner", "cron every 7 minutes", /cannot run every 7 minutes/],
  ["ops-convert", "5 bigha in acre", /bigha is not the same everywhere/],
  ["ops-convert", "100 usd in inr", /change every day/],
  ["ops-network-tools", "what is port 70000", /1 to 65535/],
  ["in-tax-invoice", "gst 18% on -500", /below zero/],
];

const CORE = fs
  .readdirSync(path.join(ROOT, "skills/core"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

describe("core skills", () => {
  it("answer the sentences of an ordinary day with the right figure", async () => {
    for (const [id, said, holds] of RIGHT) {
      const got = await core(id, said);
      expect(got.answer ?? got.error, `${id}: ${said}`).toMatch(holds);
      expect(got.ok, `${id}: ${said}`).toBe(true);
    }
  }, 120_000);

  it("say what is wrong with what they cannot do", async () => {
    for (const [id, said, holds] of WRONG) {
      const got = await core(id, said);
      expect(got.ok, `${id}: ${said}`).toBe(false);
      expect(got.error, `${id}: ${said}`).toMatch(holds);
    }
  }, 120_000);

  it("tell what they are for when nothing fits, without a word about their parts", async () => {
    for (const id of CORE) {
      const got = await core(id, "zzz");
      expect(got.error ?? got.answer ?? "", id).not.toMatch(
        /not for this request|Nothing in this request fits| \| /,
      );
    }
  }, 120_000);

  it("read a request of an agent like one of the owner", async () => {
    // The name of the agent is no value for a tool: a sentence without a commit is no bad commit message.
    const got = await call("skills/core/dev-project-checks", {
      prompt: "find the login bug",
      agent: "agents/system/software-engineer",
    });
    expect(got.ok).toBe(false);
    expect(got.answer ?? "").not.toMatch(/Not valid/);
  });
});

describe("custom skills", () => {
  it("answer short and mixed sentences too", async () => {
    // Four walls of 12 x 10 ft, 10 ft high: 440 sq ft = 40.88 m².
    expect((await custom("site-quantity-estimator", "paint for room 12x10x10 ft")).answer).toMatch(
      /40\.88 m²[\s\S]*four walls/,
    );
    expect(
      (await custom("site-quantity-estimator", "concrete slab 10 x 5 m 150 mm")).answer,
    ).toMatch(/7\.5 m³/);
    // 100 x 200 + 50 x 150 = 27,500 for 150 shares.
    expect(
      (await custom("market-study", "average price of 100 shares at 200, 50 shares at 150")).answer,
    ).toMatch(/183\.33/);
    expect((await custom("kitchen-helper", "adrak nahi hai kya dalu")).answer).toMatch(/saunth/);
    expect((await custom("wellbeing-planner", "mera jeene ka man nahi hai")).answer).toMatch(
      /14416/,
    );
  }, 60_000);

  it("the tax of one lot of shares is worked out from one sentence", async () => {
    const gains = async (prompt: string) => {
      const run = await call("skills/custom/capital-gains-india", {
        script: "scripts/gains.mjs",
        args: [JSON.stringify({ prompt })],
      });
      return run.answer ?? "";
    };
    // Held over 12 months: 1,50,000 less the free 1,25,000, at 12.5%.
    expect(await gains("bought shares 2 lakh on 01/05/2024 sold 3.5 lakh on 10/10/2025")).toMatch(
      /long-term ₹1,50,000, tax about ₹3,125/,
    );
    // Held four months: 20% of 20,000.
    expect(
      await gains("50000 ke share 01/08/2025 ko liye aur 70000 me 01/12/2025 ko beche"),
    ).toMatch(/short-term ₹20,000[\s\S]*tax about ₹4,000/);
  }, 60_000);

  it("a score outside of 1 to 10 is told, not counted", async () => {
    const got = await call("skills/custom/rsn-weighted-score", {
      criteria: [{ name: "price", weight: 1 }],
      options: [
        { name: "A", scores: { price: 40 } },
        { name: "B", scores: { price: 7 } },
      ],
    });
    expect(got.ok ? "" : got.error).toMatch(/1 to 10/);
  });
});

describe("plugins", () => {
  let desk: PluginDesk;
  beforeEach(() => {
    desk = pluginDesk();
  });
  afterEach(() => desk.close());

  it("Expense Catcher reads the messages that name no rupee and those in Hindi", async () => {
    desk.turnOn("expense-catcher");
    const year = new Date().getFullYear() - 1;
    const read = async (text: string) =>
      (await desk.say("expense-catcher", "read_payment", { text })).answer as string;
    expect(
      await read(
        `Dear UPI user A/C X1234 debited by 250.0 on date 24Dec${year % 100} trf to RAMESH KIRANA Refno 1234. -SBI`,
      ),
    ).toMatch(/₹250 to RAMESH KIRANA/);
    expect(
      await read("INR 12,500.00 credited to A/c XX1234 on 25-12-20 by NEFT from RAHUL SHARMA"),
    ).toMatch(/₹12,500 from RAHUL SHARMA/);
    expect(await read("आपके खाते से ₹300 डेबिट हुए")).toMatch(/₹300/);
    expect(await read("Your loan EMI of Rs 5000 is due on 5 Jan")).toMatch(/no finished payment/);
  });

  it("Meeting Mate finds who does what in Hinglish and Hindi, and takes no remark for a task", async () => {
    desk.turnOn("meeting-mate");
    const got = await desk.say("meeting-mate", "meeting_note", {
      text: "Raj BOQ bhejega Friday tak. कल सीमेंट का रेट पूछना है। Budget kam hai. Mausam accha tha.",
      about: "Site",
    });
    expect(got.answer).toContain("2 actions found");
  });

  it("a rule, a name and a watch that cannot work are told at once", async () => {
    for (const slug of ["download-sorter", "study-companion", "project-resume"]) desk.turnOn(slug);
    const rule = (into: string) =>
      desk.say("download-sorter", "download_rule", { words: "x", into });
    expect((await rule("..")).ok).toBe(false);
    expect((await rule("../../etc")).answer).toBe("Files with “x” go to etc.");
    await desk.say("study-companion", "add_exam", { name: "RPSC AEN", date: "2099-02-15" });
    expect((await desk.say("study-companion", "remove_exam", { name: "rpsc" })).answer).toMatch(
      /^RPSC AEN is off the list/,
    );
    expect((await desk.say("project-resume", "project_facts", {})).answer).not.toMatch(/licence/);
  });
});

describe("agents", () => {
  it("do what the sentence asks, and say so when nothing fits", async () => {
    const bench = openAgentBench(Date.UTC(2027, 0, 15, 4, 35));
    try {
      const note = await bench.run("money-keeper", "petrol 500 likho");
      expect(note.status).toBe("waiting");
      expect(note.waiting!.lines.join()).toContain("petrol 500");
      bench.calls.length = 0;
      await bench.run("money-keeper", "उधार दिखाओ");
      expect(bench.calls.map((row) => row.use)).toEqual(["productivity/money-desk#udhaar_balance"]);
      expect((await bench.run("software-engineer", "login bug dhundo")).report).toMatch(
        /none of its tools fits/,
      );
    } finally {
      bench.close();
    }
  }, 60_000);
});
