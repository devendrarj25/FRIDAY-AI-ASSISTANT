/**
 * The methods and calculators FRIDAY ships in skills: every one of them passes its own check in the real sandbox, is found
 * from ordinary sentences in three scripts, leaves talk alone, says what is missing instead of inventing it, and the old
 * small skills it took over still answer by their old ids. The expected numbers were worked out apart from the skills.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chooseSkills, type SkillRow } from "../../src/lib/friday/brain/skill-router";
import { nearSkills, sureNear } from "../../src/lib/friday/brain/skill-match";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

// The skills answer in many shapes; the tests read them freely.
type Any = any;
const load = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const SKILLS = path.join(ROOT, "skills");
const skills = load("../../electron/skills.cjs") as Any;
const runtime = load("../../electron/skill-runtime.cjs") as Any;
const lifecycle = load("../../electron/tool-lifecycle.cjs") as Any;
const standard = load("../../electron/skill-standard.cjs") as Any;

const METHODS = [
  "doubt-solver-steps",
  "answer-writing-coach",
  "exam-war-plan",
  "research-paper-reader",
  "literature-review",
  "presentation-builder",
  "spreadsheet-detective",
  "data-story",
  "bug-hunter",
  "repo-onboarding",
  "api-builder",
  "release-checklist",
  "youtube-video-kit",
  "shorts-from-long",
  "hindi-hinglish-writer",
  "negotiation-coach",
  "trip-planner-india",
  "health-report-explainer",
  "writing-coach",
  "decision-coach",
  "risk-review",
  "goal-planner",
  "digital-safety-check",
];
const CALCULATORS = [
  "off-action-tracker",
  "off-agenda-builder",
  "rsn-weighted-score",
  "rsn-eisenhower",
  "sec-backup-321",
  "trv-phrase-card",
];
const CORE = readdirSync(path.join(SKILLS, "core")).filter((name) => !name.includes("."));
const folderOf = (id: string) => path.join(SKILLS, CORE.includes(id) ? "core" : "custom", id);
const manifestOf = (id: string) =>
  JSON.parse(readFileSync(path.join(folderOf(id), "skill.json"), "utf8")) as Any;

let workspace = "";
beforeAll(() => {
  workspace = makeTemp("skills-methods-");
});
afterAll(() => removeTemp(workspace));
const roots = () => ({ appRoot: ROOT, workspaceRoot: workspace });
const call = (id: string, input: Record<string, unknown>) =>
  skills.invoke(roots(), id, input, {}) as Promise<Any>;
/** What the script of a method made of the input. */
const computed = async (id: string, input: Record<string, unknown>) => {
  const done = await call(id, input);
  expect(done.ok, `${id}: ${done.error}`).toBe(true);
  expect(done.value.kind).toBe("instructions");
  return done.value.computed as { ok: boolean; result?: Any; needs?: string };
};

describe("what ships", () => {
  it.each([...METHODS, ...CALCULATORS, ...CORE])(
    "%s passes its own check in the sandbox",
    async (id) => {
      const pack = lifecycle.loadPack(folderOf(id), "skills");
      const result = await runtime.checkPack(pack, { root: workspace });
      expect(result.checks.filter((check: Any) => !check.ok)).toEqual([]);
      expect(result.ok).toBe(true);
      const manifest = manifestOf(id);
      expect(manifest.examples.length).toBeGreaterThan(0);
      const hindi = manifest.phrases.filter((one: string) => /[\u0900-\u097f]/.test(one));
      expect(hindi.length).toBeGreaterThanOrEqual(3);
      expect(manifest.phrases.length - hindi.length).toBeGreaterThanOrEqual(6);
      for (const [name, field] of Object.entries(manifest.params.properties))
        expect((field as Any).description, `${id}.${name}`).toMatch(/\S{2}/);
    },
    60_000,
  );

  it("each method is a proper SKILL.md that one turn can hold, with checks, and points only at files that are there", () => {
    const actions = new Set<string>();
    for (const group of readdirSync(path.join(ROOT, "tools")))
      for (const file of existsSync(path.join(ROOT, "tools", group)) && !group.includes(".")
        ? readdirSync(path.join(ROOT, "tools", group))
        : []) {
        const at = path.join(ROOT, "tools", group, file, "tool.json");
        if (existsSync(at))
          for (const name of Object.keys(JSON.parse(readFileSync(at, "utf8")).actions ?? {}))
            actions.add(`tools/${group}/${file}#${name}`);
      }
    for (const id of METHODS) {
      const parsed = standard.parseSkillMd(
        readFileSync(path.join(folderOf(id), "SKILL.md"), "utf8"),
      );
      expect(parsed.errors.concat(parsed.warnings), id).toEqual([]);
      expect(parsed.name).toBe(id);
      expect(parsed.description, id).toMatch(/Use when/);
      expect(parsed.tokens, id).toBeLessThan(standard.TURN_TOKENS);
      expect(parsed.body, id).toMatch(/^## Checks/m);
      for (const file of standard.linkedFiles(parsed.body))
        expect(existsSync(path.join(folderOf(id), file)), `${id}: ${file}`).toBe(true);
      expect(
        parsed.allowedTools.filter((tool: string) => !actions.has(tool)),
        id,
      ).toEqual([]);
      const manifest = manifestOf(id);
      if (manifest.compute) expect(parsed.body, id).toContain(manifest.compute);
    }
  });

  it("the shared readers are the same file in every skill", () => {
    for (const name of ["words.mjs", "pasted.mjs", "table.mjs"]) {
      const copies = METHODS.map((id) => path.join(folderOf(id), "scripts", name)).filter(
        existsSync,
      );
      expect(copies.length).toBeGreaterThan(1);
      expect(new Set(copies.map((file) => readFileSync(file, "utf8"))).size, name).toBe(1);
    }
  });
});

describe("the arithmetic of the methods", () => {
  it("checks a worked answer by putting it back", async () => {
    const right = await computed("doubt-solver-steps", {
      equation: "v^2 = u^2 + 2*a*s",
      values: { v: 20, u: 0, a: 2, s: 100 },
    });
    expect(right.result.equation.holds).toBe(true);
    const wrong = await computed("doubt-solver-steps", {
      equation: "x^2-5x+6=0",
      values: { x: 4 },
    });
    expect(wrong.result).toMatchObject({ equation: { left: 2, right: 0, holds: false } });
    // d/dx sin x at 60 degrees is half of pi/180.
    const slope = await computed("doubt-solver-steps", {
      derivative: { of: "sin(x)", at: 60 },
      degrees: true,
    });
    expect(slope.result.value).toBeCloseTo(0.0087266, 6);
    const double = await computed("doubt-solver-steps", { prompt: "solve (x-2)^2 = 0 with steps" });
    expect(double.result.roots).toEqual([2]);
    expect((await computed("doubt-solver-steps", { prompt: "a train doubt" })).ok).toBe(false);
    expect((await computed("doubt-solver-steps", { expression: "2(3+1" })).needs).toMatch(
      /bracket/,
    );
  }, 60_000);

  it("plans only the hours there are", async () => {
    const plan = await computed("exam-war-plan", {
      today: "2027-01-01",
      exam: "2027-01-21",
      hoursPerDay: 4,
      restDays: ["Sunday"],
      topics: [
        { name: "Polity", hours: 12, weight: 3 },
        { name: "Economy", hours: 10, weight: 2 },
      ],
    });
    const { days } = plan.result;
    // 20 days less the Sundays 3, 10 and 17 January.
    expect(days).toHaveLength(17);
    expect(days.some((one: Any) => one.day === "Sunday")).toBe(false);
    const learnt = (name: string) =>
      days
        .flatMap((one: Any) => one.learn)
        .filter((one: Any) => one.topic === name)
        .reduce((sum: number, one: Any) => sum + one.hours, 0);
    expect(learnt("Polity")).toBeCloseTo(12, 5);
    expect(learnt("Economy")).toBeCloseTo(10, 5);
    for (const one of days)
      expect(
        one.learn.reduce((sum: number, part: Any) => sum + part.hours, 0) + one.revisionHours,
      ).toBeCloseTo(4, 1);
    const said = await computed("exam-war-plan", {
      today: "2026-12-26",
      prompt: "exam on 15 Feb, 4 hours a day, topics: Polity 30h, Economy 20h, Maps",
    });
    expect(said.result).toMatchObject({ fits: true, daysToExam: 51 });
    expect(said.result.topics.map((one: Any) => one.name)).toEqual(["Polity", "Economy", "Maps"]);
    expect((await computed("exam-war-plan", { prompt: "exam plan banao" })).needs).toMatch(/date/);
    expect(
      (
        await computed("exam-war-plan", {
          today: "2027-01-01",
          exam: "2026-01-01",
          hoursPerDay: 2,
          topics: ["A"],
        })
      ).needs,
    ).toMatch(/not after/);
  }, 60_000);

  it("finds the total that left out numbers kept as text, and gives a corrected copy", async () => {
    const { result } = await computed("spreadsheet-detective", {
      prompt:
        "is excel ka total galat kyun hai\nItem,Date,Amount\nPen,13/02/2026,100\nInk,01/02/2026,₹300\nTotal,,100",
    });
    expect(result.totals).toEqual([
      { line: 4, column: "Amount", written: 100, right: 400, ok: false },
    ]);
    expect(result.answer).toMatch(/left out exactly the numbers kept as text/);
    expect(result.corrected).toBe(
      "Item,Date,Amount\nPen,2026-02-13,100\nInk,2026-02-01,300\nTotal,,400",
    );
    const clean = await computed("spreadsheet-detective", { csv: "a,b\nx,1\ny,2\nTotal,3" });
    expect(clean.result.problems).toEqual([]);
    expect((await computed("spreadsheet-detective", { prompt: "sheet galat hai" })).ok).toBe(false);
  }, 60_000);

  it("a story quotes sums it worked out, and warns about few rows", async () => {
    const { result } = await computed("data-story", {
      csv: "Month,City,Sales\nJan 2026,Jaipur,100\nJan 2026,Pune,25\nFeb 2026,Jaipur,120\nFeb 2026,Pune,30\nMar 2026,Jaipur,150\nMar 2026,Pune,50\nTotal,,475",
    });
    expect(result.rows).toBe(6);
    const change = result.findings.find((one: Any) => one.kind === "change");
    expect(change.points.map((one: Any) => one.value)).toEqual([125, 150, 200]);
    const share = result.findings.find((one: Any) => one.kind === "share");
    // 370 of 475
    expect(share.groups[0]).toEqual({ name: "Jaipur", value: 370, percent: 77.9 });
    expect(result.caveats.join(" ")).toMatch(/Only 6 rows.*1 total row/);
  }, 60_000);

  it("recomputes an effect: risks, odds of chance and the size of a difference", async () => {
    const risk = await computed("research-paper-reader", {
      prompt: "2 of 1000 against 4 of 1000",
    });
    expect(risk.result).toMatchObject({ ratio: 0.5, difference: -0.002, oneInHowMany: 500 });
    expect(risk.result.answer).toMatch(/may be chance/);
    const means = await computed("research-paper-reader", {
      means: { a: { mean: 52, sd: 10, n: 40 }, b: { mean: 47, sd: 11, n: 38 } },
    });
    expect(means.result.t).toBeCloseTo(5 / Math.sqrt(100 / 40 + 121 / 38), 3);
    expect(means.result.p).toBeCloseTo(0.0394, 3);
  }, 60_000);

  it("counts a review so that the numbers add up, and names lines without a source", async () => {
    const { result } = await computed("literature-review", {
      papers: [
        { title: "Phones in class", authors: ["A Sharma"], year: 2024, doi: "10.1000/ABC" },
        { title: "PHONES in class", doi: "https://doi.org/10.1000/abc" },
        { title: "Slates", include: false, reason: "too old" },
      ],
    });
    expect(result.counts).toMatchObject({
      found: 3,
      duplicates: 1,
      screened: 2,
      excluded: 1,
      included: 1,
    });
    expect(result.references).toEqual([
      "A Sharma (2024). Phones in class. https://doi.org/10.1000/abc",
    ]);
    expect(result.emptyCells).toEqual(["Sharma 2024: method, sample, finding, limit"]);
  }, 60_000);

  it("halves a search and refuses one that cannot be halved", async () => {
    const list = Array.from({ length: 100 }, (_, at) => `v${at}`);
    const results: Record<string, string> = { v0: "good", v99: "bad" };
    let tries = 0;
    for (; tries < 10; tries += 1) {
      const { result } = await computed("bug-hunter", { list, results });
      if (result.found) {
        expect(result.found).toBe("v37");
        break;
      }
      results[result.next] = Number(result.next.slice(1)) >= 37 ? "bad" : "good";
    }
    expect(tries).toBeLessThanOrEqual(7);
    expect(
      (await computed("bug-hunter", { list: ["a", "b"], results: { a: "bad", b: "good" } })).needs,
    ).toMatch(/comes and goes/);
  }, 120_000);

  it("reads manifests, contracts and commits without running anything", async () => {
    const repo = await computed("repo-onboarding", {
      files: {
        "package.json": '{"scripts":{"dev":"vite","postinstall":"node setup.js"}}',
        "requirements.txt": "pytest\nflask",
        "app.py": "",
      },
    });
    expect(repo.result.parts.map((one: Any) => [one.start, one.test])).toEqual([
      ["npm run dev", null],
      ["python app.py", "pytest"],
    ]);
    expect(repo.result.warnings[0]).toMatch(/node setup\.js.*postinstall/);
    const api = await computed("api-builder", {
      endpoints: [
        { method: "GET", path: "/orders", summary: "All", auth: true, responses: { "200": {} } },
      ],
    });
    expect(api.result.problems).toEqual([
      "GET /orders: 401 (no sign-in) is missing.",
      expect.stringMatching(/list without a limit/),
    ]);
    const release = await computed("release-checklist", {
      prompt: "release notes after 0.4.2\nfix: a total\nfeat(api)!: new shape\nupdate stuff",
    });
    expect(release.result).toMatchObject({ next: "0.5.0", unreadable: ["update stuff"] });
    expect((await computed("release-checklist", { prompt: "release karna hai" })).ok).toBe(false);
  }, 60_000);

  it("holds a video, a talk and clips against their limits", async () => {
    const kit = await computed("youtube-video-kit", {
      prompt: "check these chapters\n0:00 Start\n0:05 Middle",
    });
    expect(kit.result.notes).toEqual([
      expect.stringMatching(/at least three/),
      expect.stringMatching(/shorter than 10/),
    ]);
    const deck = await computed("presentation-builder", {
      minutes: 1,
      slides: [
        { title: "We save ₹4 lakh a year", notes: Array(200).fill("word").join(" ") },
        { title: "Results", notes: "ok" },
        { title: "Say yes by Friday", notes: "ok" },
      ],
    });
    // 202 words at 130 a minute
    expect(deck.result.seconds).toBeGreaterThan(90);
    expect(deck.result.answer).toMatch(/more than the 1 minutes.*|“Results” is a label/);
    const cue = (at: number, from: number, text: string) =>
      `${at}\n00:00:${String(from).padStart(2, "0")},000 --> 00:00:${String(from + 9).padStart(2, "0")},000\n${text}\n`;
    const clips = await computed("shorts-from-long", {
      srt: [
        cue(1, 0, "So that was the old way."),
        cue(2, 10, "Why do 9 of 10 shops lose money?"),
        cue(3, 20, "They never count the stock."),
        cue(4, 30, "And we go on."),
      ].join("\n"),
      count: 1,
      max: 30,
    });
    expect(clips.result.clips[0]).toMatchObject({ from: 10, to: 29 });
    expect((await computed("shorts-from-long", { prompt: "is video se shorts banao" })).ok).toBe(
      false,
    );
  }, 60_000);

  it("hears mixed address and wrong verbs in Hindi, and lets right Hindi pass", async () => {
    const bad = await computed("hindi-hinglish-writer", {
      text: "आप कब आओगे | कृप्या बताएं। तुम ठीक हो?",
    });
    expect(bad.result.you).toEqual(["tum", "aap"]);
    expect(bad.result.fixed).toBe("आप कब आओगे। कृपया बताएं। तुम ठीक हो?");
    for (const text of [
      "आप कल सुबह दस बजे आ जाइए। आपका काम तैयार है।",
      "मैं जानता हूँ कि वह अच्छा है। हम आपके साथ हैं।",
      "Aap kal aa jaiye, main do baje tak hoon. Aap ka kaam ho gaya hai.",
    ])
      expect((await computed("hindi-hinglish-writer", { text })).result.notes, text).toEqual([]);
  }, 60_000);

  it("gives the numbers of a negotiation and never a step past the last amount", async () => {
    const { result } = await computed("negotiation-coach", {
      prompt: "salary badhwani hai, abhi 8 lakh milta hai, 12 lakh chahiye, 9 lakh se kam nahi",
    });
    expect(result).toMatchObject({ side: "seller", target: 1200000, walkAway: 900000 });
    expect(Math.min(...result.steps)).toBeGreaterThan(900000);
    expect(result.changePercent.target).toBe(50);
    expect((await computed("negotiation-coach", { prompt: "rent kam karwana hai" })).ok).toBe(
      false,
    );
  }, 60_000);

  it("keeps closed places out of a day and adds up the trip", async () => {
    const { result } = await computed("trip-planner-india", {
      start: "2027-01-08",
      days: 2,
      people: 2,
      base: "City",
      places: [
        {
          name: "Tomb",
          hours: 2,
          opens: "06:00",
          closes: "18:00",
          closedOn: ["Friday"],
          ticket: 50,
        },
        { name: "Fort", hours: 2, opens: "09:00", closes: "18:00", ticket: 35 },
      ],
      perDay: { stay: 2000, food: 500, local: 300 },
    });
    expect(result.plan[0]).toMatchObject({ weekday: "Friday" });
    expect(result.plan[0].stops.map((one: Any) => one.place)).toEqual(["Fort"]);
    expect(result.plan[1].stops.map((one: Any) => one.place)).toEqual(["Tomb"]);
    // 1 night 2000, food 2 × 2 × 500, local 2 × 300, tickets 2 × 85
    expect(result.cost.total).toBe(2000 + 2000 + 600 + 170);
    expect((await computed("trip-planner-india", { prompt: "Jaipur ghumne ka plan" })).ok).toBe(
      false,
    );
  }, 60_000);

  it("a lab value is judged only by the range on the report, and the report is private", async () => {
    const done = await call("health-report-explainer", {
      prompt:
        "meri blood report samjhao\nAge: 45 Years\nHemoglobin 10.2 g/dL 13.0 - 17.0\nPlatelets 1,20,000 /cumm 1,50,000 - 4,50,000\nT3 1.2 ng/mL 0.8 to 2.0\nVitamin B12 210 pg/mL",
    });
    expect(done.private).toBe(true);
    const { result } = done.value.computed;
    expect(result.outside).toEqual(["Hemoglobin", "Platelets"]);
    expect(result.notJudged).toEqual(["Vitamin B12"]);
    expect(result.values.map((one: Any) => one.test)).not.toContain("Age");
    expect(result.answer).toMatch(/no diagnosis/);
  }, 60_000);

  it("ranks risks, measures goals, and sees a number that an edit lost", async () => {
    const risks = await computed("risk-review", {
      prompt: "risk list\nLate | 4 | 3 | second vendor\nRain | 4 | 5",
    });
    expect(risks.result.rows.map((one: Any) => one.score)).toEqual([20, 12]);
    expect(risks.result.withoutAction).toEqual(["Rain"]);
    const goal = await computed("goal-planner", {
      today: "2027-02-01",
      results: [
        { name: "Customers", start: 10, now: 16, target: 40, from: "2027-01-01", by: "2027-03-31" },
      ],
    });
    // 24 left in 58 days; 6 in 31 days so far
    expect(goal.result.results[0]).toMatchObject({
      neededPerWeek: 2.9,
      paceAWeek: 1.35,
      endsAt: 27.23,
    });
    const edit = await computed("writing-coach", {
      before: "In order to win 25 clients we need 3 calls.",
      after: "To win 25 clients we need calls.",
    });
    expect(edit.result.lost).toEqual(["3"]);
    const marks = await computed("answer-writing-coach", {
      answer: "One two three.",
      rubric: [{ part: "A", max: 2, given: 3 }],
    });
    expect(marks.needs).toMatch(/0 to its maximum/);
  }, 60_000);
});

describe("the calculators", () => {
  it("reads who, when and how far out of notes", async () => {
    const { value } = await call("off-action-tracker", {
      today: "2026-12-26",
      prompt:
        "in tasks ka tracker banao:\nAsha will send the quote by Friday\nFix the printer @Ravi 20/12/2026\nMeena: pay rent done\nbook hall",
    });
    expect(value.rows.map((row: Any) => [row.owner, row.due, row.status])).toEqual([
      ["Ravi", "2026-12-20", "late"],
      ["Asha", "2027-01-01", "open"],
      [null, null, "open"],
      ["Meena", null, "done"],
    ]);
  });

  it("an agenda uses exactly the minutes there are", async () => {
    for (const minutes of [20, 45, 60, 90]) {
      const { value } = await call("off-agenda-builder", {
        minutes,
        text: "approve budget\noffice move\nsales update\nhiring (5 min)",
      });
      expect(value.rows.reduce((sum: number, row: Any) => sum + row.minutes, 0)).toBe(minutes);
      expect(value.rows.find((row: Any) => row.topic === "hiring").minutes).toBe(5);
    }
    const short = await call("off-agenda-builder", { minutes: 5, text: "a\nb\nc\nd" });
    expect(short).toMatchObject({ ok: false, needsInput: ["minutes"] });
  });

  it("scores options, and the weight it names really turns the result", async () => {
    const text = (home: number) =>
      `weights: pay 5, growth 4, home ${home}\nPune: pay 8, growth 9, home 3\nJaipur: pay 6, growth 5, home 9`;
    const first = await call("rsn-weighted-score", { text: text(3) });
    expect(first.value.ranked.map((row: Any) => row.total)).toEqual([85, 77]);
    const turn = first.value.turns.find((row: Any) => row.criterion === "home").to;
    const second = await call("rsn-weighted-score", { text: text(turn + 0.1) });
    expect(second.value.ranked[0].option).toBe("Jaipur");
    // The older four-part lines still work.
    const old = await call("rsn-weighted-score", { text: "A, pay, 2, 5\nB, pay, 2, 7" });
    expect(old.value.ranked[0]).toMatchObject({ option: "B", total: 14 });
  });

  it("asks for what is missing instead of making it up", async () => {
    for (const [id, input, need] of [
      ["off-action-tracker", { prompt: "action tracker banao" }, "text"],
      ["off-agenda-builder", { prompt: "agenda banao: budget, hiring" }, "minutes"],
      ["rsn-weighted-score", { prompt: "score my options" }, "text"],
      ["rsn-eisenhower", { prompt: "sort my tasks" }, "text"],
      ["sec-backup-321", { prompt: "check my backup" }, "text"],
      ["trv-phrase-card", { prompt: "phrase card" }, "lang"],
      ["fin-invest-tax", { prompt: "income tax kitna lagega" }, "income"],
      ["dev-decode-tools", { prompt: "sha256 of this text" }, "text"],
      ["saf-password-check", { prompt: "mera password kitna strong hai" }, "password"],
      ["saf-link-check", { prompt: "is this message a scam" }, "text"],
    ] as const) {
      const done = await call(id, input);
      expect(done.ok, id).toBe(false);
      expect(done.needsInput, id).toEqual([need]);
    }
  }, 60_000);
});

describe("the core skills lead with what was asked", () => {
  const year = new Date().getFullYear();
  it.each([
    ["cal-date-time", "working days between 2026-12-01 and 2026-12-31", /^23 working day/],
    ["cal-date-time", "1 dec 2026 se 31 dec 2026 tak kitne working days", /^23 working day/],
    ["cal-date-time", `1 jan ${year} se 25 dec ${year} tak kitne din hai`, /^35[89] day/],
    ["cal-date-time", "1 जनवरी 2027 से 15 मार्च 2027 तक कितने दिन", /^73 day/],
    ["cal-date-time", "meri umar batao 15-08-1990", /years.*Born on a Wednesday/],
    ["dev-encode-tools", "base64 encode hello world", /^aGVsbG8gd29ybGQ=$/],
    ["dev-encode-tools", "hello ko base64 karo", /^aGVsbG8=$/],
    [
      "dev-decode-tools",
      "sha256 of hello",
      /2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824/,
    ],
    [
      "dev-decode-tools",
      "naya uuid banao",
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ],
    ["dat-table-tools", "csv to json\na,b\n1,2", /from csv to json/],
    ["dat-table-tools", "3 day moving average of 3, 5, 8, 10", /5\.3333, 7\.6667/],
    ["saf-password-check", "mera password kitna strong hai abc123", /^very weak/],
    ["ops-convert", "5 km me kitne miles hote hain", /3\.106856/],
    ["ops-convert", "2 cups to ml", /473\.17647/],
    ["life-calc", "3 km paidal kitna time", /36 minutes/],
    [
      "saf-link-check",
      "ye message fraud hai kya: Aapka KYC expire ho gaya, OTP batao warna account block",
      /very likely a fraud/,
    ],
  ])("%s: %s", async (id, prompt, answer) => {
    const done = await call(id, { prompt });
    expect(done.ok, String(done.error)).toBe(true);
    expect(done.value.answer).toMatch(answer);
  });

  it("income tax names the year it used and follows the date", async () => {
    const tax = async (input: Record<string, unknown>) =>
      (await call("fin-invest-tax", input)).value;
    // 14.25 lakh taxable: 20000 + 40000 + 33750 = 93750, and 4% cess.
    for (const said of ["tax year 2026-27", "FY 2025-26", "AY 2026-27"])
      expect(
        (await tax({ prompt: `income tax on 15 lakh salary for ${said}` })).newRegime.totalWithCess,
      ).toBe(97500);
    // 2024-25: 20000 + 30000 + 30000 + 45000 = 125000.
    const old = await tax({ prompt: "income tax on 15 lakh salary FY 2024-25" });
    expect(old).toMatchObject({ financialYear: "2024-25", newRegime: { totalWithCess: 130000 } });
    const by = (today: string) =>
      tax({ prompt: "income tax on 15 lakh salary", part: "income-tax-india", today });
    expect((await by("2026-03-31")).financialYear).toBe("2025-26");
    expect((await by("2026-04-01")).financialYear).toBe("2026-27");
    expect((await by("2031-05-01")).answer).toMatch(/no rules for 2031-32 yet/);
    // Just above the rebate the tax is never more than the rupees above it.
    expect(
      (await tax({ prompt: "income tax on 13 lakh salary FY 2025-26" })).newRegime.taxBeforeCess,
    ).toBe(25000);
    // Above 50 lakh: 21.3 lakh of slab tax and 10% surcharge... 80 lakh: 3 lakh + 30% of 56 lakh = 19.8 lakh, plus 10%.
    expect(
      (await tax({ prompt: "income tax on 80 lakh business income FY 2025-26" })).newRegime
        .taxBeforeCess,
    ).toBe(2178000);
    expect((await call("fin-invest-tax", { prompt: "income tax on 15 lakh FY 2019-20" })).ok).toBe(
      false,
    );
  }, 60_000);

  it("a regex is explained and tried, and a wrong one refused", async () => {
    const { value } = await call("dev-text-tools", {
      part: "code-regex-explain",
      pattern: "^[A-Z]{5}\\d{4}[A-Z]$",
      sample: "ACUPA7085R",
    });
    expect(value).toMatchObject({ matched: true, found: "ACUPA7085R" });
    expect(value.steps.map((one: Any) => one.repeat ?? "")).toEqual([
      "",
      "exactly 5 times",
      "exactly 4 times",
      "",
      "",
    ]);
    expect((await call("dev-text-tools", { part: "code-regex-explain", pattern: "(" })).ok).toBe(
      false,
    );
  });
});

describe("the core skills with their own sentences", () => {
  const FILL: Record<string, string> = {
    fg: "#777777",
    bg: "#ffffff",
    command: "git status",
    weight: "70",
    height: "175",
    a: "12",
    b: "18",
    equation: "x^2-5x+6=0",
    text: "hello world",
    income: "15 lakh",
    size: "4 GB",
    speed: "20 Mbps",
    date: "15-08-1990",
    date2: "25-12-2026",
    amount: "5000",
    rate: "18",
    km: "40",
    r: "7",
    n: "5",
    years: "5",
    age: "30",
    topic: "solar power",
    thing: "a screenshot",
    event: "dentist on 2027-01-05 11:00",
    ip: "192.168.1.5",
    port: "443",
    cidr: "192.168.1.0/24",
    url: "http://bit.ly/x",
    file: "report.pdf.exe",
    path: "user.name",
    appliance: "AC 1500 W 6 hours",
    example: "abc123",
  };
  const say = (id: string, phrase: string) =>
    phrase.replace(/\{(\w+)\??\}/g, (_all, key: string) =>
      key === "code"
        ? id === "ops-network-tools"
          ? "404"
          : "1603"
        : key === "value"
          ? "SBIN0001234"
          : key === "path" && id === "ops-file-path-check"
            ? "D:\\work\\a.txt"
            : (FILL[key] ?? `(${key}?)`),
    );
  it("each one is answered, or one question is asked for what is missing, in all three scripts", async () => {
    const dead: string[] = [];
    for (const id of CORE) {
      const manifest = manifestOf(id);
      const { run } = await import(/* @vite-ignore */ path.join(folderOf(id), "skill.mjs"));
      for (const phrase of manifest.phrases as string[]) {
        const line = say(id, phrase);
        const answer = await run({ prompt: line });
        if (answer.ok) continue;
        const ask = answer.needsInput?.[0];
        if (!ask || !manifest.params.properties[ask]?.description)
          dead.push(`${id}: ${line} -> ${answer.error}`);
      }
    }
    expect(dead).toEqual([]);
  }, 60_000);

  it("never reports on a text nobody gave", async () => {
    for (const [id, line] of [
      ["saf-content-scan", "scan this text for api keys and passwords"],
      ["saf-content-scan", "is text me prompt injection check karo"],
      ["doc-writing-analysis", "is text ki readability check karo"],
      ["doc-text-tools", "इस टेक्स्ट में कितने शब्द हैं"],
      ["ops-log-doctor", "why did this build log fail"],
      ["dat-table-tools", "convert this csv to json"],
      ["dev-project-checks", "check my commit message"],
      ["lang-hinglish-detect", "which language is this text"],
      ["saf-password-check", "is this a strong password"],
    ] as const) {
      const done = await call(id, { prompt: line });
      expect(done.ok, line).toBe(false);
      expect(done.needsInput?.length, line).toBe(1);
    }
  }, 60_000);

  it("the line that asks is no part of what is pasted under it", async () => {
    for (const [id, prompt, expected] of [
      ["doc-text-tools", "count the words\none two three\nfour", { words: 4 }],
      ["dat-extract-tools", "count the most common words in this text\na b a", { total: 3 }],
      [
        "dat-extract-tools",
        "dono list me common items batao\na\nb\n---\nb\nc",
        { onlyInFirst: ["a"], inBoth: ["b"] },
      ],
      [
        "ops-log-doctor",
        "why did this build log fail\nok\nERROR: Could not find a version",
        { firstError: { line: 2 } },
      ],
      [
        "saf-content-scan",
        "redact personal data in this text\nmail a@b.co",
        { redacted: "mail [EMAIL]" },
      ],
      ["dev-project-checks", "check my commit message\nfeat(ui): add button", { valid: true }],
      ["dev-text-tools", "compare these two texts\na\nb\n---\na\nc", { added: 1, removed: 1 }],
      [
        "doc-writing-analysis",
        "check the readability of this text\nThe cat sat on the mat. It was warm.",
        { words: 9, sentences: 2 },
      ],
    ] as const) {
      const done = await call(id, { prompt });
      expect(done.ok, `${prompt}: ${done.error}`).toBe(true);
      expect(done.value, prompt).toMatchObject(expected);
    }
  }, 60_000);

  it("a calendar event is read out of a sentence, on Indian time, and asks for its day", async () => {
    // 11:00 in India is 05:30 UTC, five in the evening is 11:30.
    for (const [prompt, stamp] of [
      ["make a calendar event file for dentist on 5 jan 2027 at 11 am", "20270105T053000Z"],
      ["dentist ka calendar event banao 5 jan 2027 shaam 5 baje", "20270105T113000Z"],
      ["डेंटिस्ट का कैलेंडर इवेंट बनाओ 5 जनवरी 2027 शाम 5 बजे", "20270105T113000Z"],
    ]) {
      const done = await call("cal-planner", { prompt });
      expect(done.value?.ics, `${prompt}: ${done.error}`).toContain(`DTSTART:${stamp}`);
    }
    expect(
      (
        await call("cal-planner", {
          part: "cal-ics-event",
          prompt: "calendar event for my exam tomorrow",
          today: "2026-12-31",
        })
      ).value.ics,
    ).toContain("DTSTART;VALUE=DATE:20270101");
    expect(
      await call("cal-planner", { prompt: "make a calendar event file for dentist" }),
    ).toMatchObject({ ok: false, needsInput: ["start"] });
  });

  it("a bill is split between names, and the paise add up", async () => {
    const done = await call("in-finance-calc", { prompt: "split 2401 among Asha, Ravi and Meena" });
    expect(done.value.shares).toEqual([
      { name: "Asha", pays: 800.34 },
      { name: "Ravi", pays: 800.33 },
      { name: "Meena", pays: 800.33 },
    ]);
    const rate = await call("in-finance-calc", { prompt: "5000 लोन की ईएमआई बताओ" });
    expect(rate).toMatchObject({ ok: false, needsInput: ["rate", "years"] });
  });
});

describe("the skills they took over", () => {
  const owners = [...METHODS, ...CALCULATORS, ...CORE].map(manifestOf).filter((one) => one.aliases);
  const old = owners.flatMap((one) => one.aliases.map((id: string) => [id, one.id] as const));

  it("no old folder is left beside its new home, and each old id has one", () => {
    expect(old.length).toBeGreaterThan(70);
    expect(new Set(old.map(([id]) => id)).size).toBe(old.length);
    for (const [id] of old) expect(existsSync(path.join(ROOT, id)), id).toBe(false);
  });

  it("every old id opens the skill that does its work now, by its short and its full name", () => {
    for (const [id, home] of old) {
      expect(skills.find(roots(), id)?.id, id).toBe(home);
      expect(skills.find(roots(), id.split("/").pop())?.id, id).toBe(home);
    }
  });

  it.each([
    ["dat-column-summary", { text: "4, 8, 15" }, { sum: 27, mean: 9, median: 8 }],
    ["dat-dedupe-keys", { text: "a b a" }, { duplicates: [{ key: "a", count: 2 }] }],
    [
      "dat-histogram-bins",
      { text: "1 2 3 10", bins: 3 },
      { bins: [{ count: 3 }, { count: 0 }, { count: 1 }] },
    ],
    [
      "dat-join-keys",
      { left: "a b", right: "b c" },
      { both: ["b"], onlyLeft: ["a"], onlyRight: ["c"] },
    ],
    ["dat-missing-report", { text: "a,b\n1,\n2,3" }, { rows: 2 }],
    [
      "dat-moving-average",
      { text: "3 5 8 10", window: 2 },
      { averages: [{ value: 4 }, { value: 6.5 }, { value: 9 }] },
    ],
    ["dat-outlier-z", { text: "1 1 1 1 1 1 1 1 1 20" }, { flags: [{ value: 20, z: 3 }] }],
    [
      "dat-percent-change",
      { text: "100 150 75" },
      { changes: [{ percent: 50 }, { percent: -50 }] },
    ],
    ["dat-schema-infer", { text: "a,b\n1,x" }, { columnCount: 2 }],
    ["dat-json-keys", { text: '{"a":{"b":1}}' }, { paths: ["a.b"] }],
    ["mkt-cagr", { startValue: 100, endValue: 200, years: 5 }, { cagrPercent: 14.87 }],
    ["mkt-compound-growth", { principal: 1000, ratePct: 10, years: 2 }, { final: 1210 }],
    ["con-unit-convert", { value: 1, from: "m3", to: "ft3" }, { result: 35.314667 }],
    ["hom-unit-kitchen", { value: 3, from: "tsp", to: "tbsp" }, { result: 1 }],
    ["code-regex-explain", { pattern: "\\d+", sample: "a12" }, { found: "12" }],
    ["off-table-markdown", { text: "a,b\n1,2" }, { to: "markdown" }],
    ["off-checklist-from-text", { text: "milk, eggs" }, { items: ["milk", "eggs"] }],
    [
      "off-filename-slug",
      { text: "My Report: May?", ext: "pdf" },
      { filename: "my-report-may.pdf" },
    ],
    ["wrt-cliche-hunt", { text: "At the end of the day it works." }, { count: 1 }],
    ["wrt-quote-list", { text: 'He said "go now" and left.' }, { count: 1 }],
    ["wrt-reading-grade", { text: "The cat sat on the mat. It was warm." }, { sentences: 2 }],
    ["rsn-timebox-plan", { text: "write\nmail", minutes: 30 }, { totalFocused: 60 }],
    ["std-pomodoro", { minutes: 60 }, { focusBlocks: 2 }],
    [
      "std-spaced-rep",
      { text: "Optics", start: "2027-01-01" },
      {
        schedule: [
          { item: "Optics", reviews: ["2027-01-02", "2027-01-04", "2027-01-08", "2027-01-22"] },
        ],
      },
    ],
    ["trv-city-hours", { km: 5 }, { minutes: 60, withBuffer: 72 }],
    ["trv-daily-budget", { amount: 9000, days: 3 }, { daily: 3000 }],
    ["trv-tip-table", { amount: 500 }, { amount: 500 }],
    [
      "trv-weight-pack",
      { text: "shoes: 900g\nlaptop 1.8kg", capGrams: 2000 },
      { totalGrams: 2700, over: true },
    ],
    [
      "trv-timezone-span",
      { text: "tokyo", date: "2027-01-01" },
      { rows: [{ utcOffsetHours: 9, fromIndia: 3.5 }] },
    ],
    [
      "rsn-tradeoff-table",
      { text: "A: x 5\nB: x 7" },
      { ranked: [{ option: "B" }, { option: "A" }] },
    ],
    [
      "sec-phishing-flags",
      { text: "Lottery! Pay the processing fee to 9876543210" },
      { verdict: "very likely a fraud" },
    ],
  ] as [string, Record<string, unknown>, Record<string, unknown>][])(
    "%s still does its work with its old inputs",
    async (id, input, expected) => {
      const done = await call(id, input);
      expect(done.ok, String(done.error)).toBe(true);
      expect(done.value).toMatchObject(expected);
    },
  );

  it("the owner's switch of an old one holds for the new one", () => {
    const own = makeTemp("skills-switch-");
    try {
      const at = { appRoot: ROOT, workspaceRoot: own };
      expect(skills.find(at, "digital-safety-check").enabled).toBe(true);
      // What a workspace of before holds: a switch for each of the small ones.
      mkdirSync(path.join(own, "config"), { recursive: true });
      writeFileSync(
        path.join(own, "config", "capabilities.json"),
        JSON.stringify(
          Object.fromEntries(
            manifestOf("digital-safety-check").aliases.map((id: string) => [id, false]),
          ),
        ),
      );
      expect(skills.find(at, "digital-safety-check").enabled).toBe(false);
      expect(skills.find(at, "decision-coach").enabled).toBe(true);
    } finally {
      removeTemp(own);
    }
  });
});

describe("chat finds them and leaves talk alone", () => {
  let rows: SkillRow[] = [];
  beforeAll(() => {
    rows = skills.list({ appRoot: ROOT, workspaceRoot: null }).skills;
  });
  const picked = (say: string): string[] => {
    const chosen = chooseSkills(say, rows).map((row) => row.id);
    if (chosen.length) return chosen;
    const near = sureNear(nearSkills(say, rows));
    return near ? [near.id] : [];
  };
  const FILL: Record<string, string> = {
    minutes: "30",
    days: "3",
    place: "Jaipur",
    exam: "UPSC",
    n: "5",
    date: "15-08-1990",
    date2: "25-12-2026",
    amount: "5000",
    rate: "18",
    km: "40",
    language: "Tamil",
    topic: "solar power",
    version: "1.4.2",
    marks: "10",
    fg: "#777777",
    bg: "#ffffff",
    command: "git status",
    weight: "70",
    height: "175",
    a: "12",
    b: "18",
    text: "hello world",
    code: "1603",
    years: "5",
    income: "15 lakh",
    size: "4 GB",
    speed: "20 Mbps",
    equation: "x^2-5x+6=0",
  };
  const asSaid = (phrase: string) =>
    phrase.replace(/\{(\w+)\}/g, (_, slot: string) => FILL[slot] ?? "meeting plan");

  it("from each of their own sentences in three scripts", () => {
    const missed: string[] = [];
    for (const id of [...METHODS, ...CALCULATORS, ...CORE])
      for (const phrase of manifestOf(id).phrases) {
        const say = asSaid(phrase);
        if (!picked(say).includes(id)) missed.push(`${id}: ${say} → ${picked(say)}`);
      }
    expect(missed).toEqual([]);
  });

  it.each([
    ["mera excel ka total match nahi ho raha hai", "spreadsheet-detective"],
    ["plan a 3 day trip to Jaipur for two people", "trip-planner-india"],
    ["Jaipur ghumne ka plan banao 3 din ka", "trip-planner-india"],
    ["meri blood report samjhao please", "health-report-explainer"],
    ["mujhe salary badhwani hai kaise baat karu boss se", "negotiation-coach"],
    ["what can go wrong with my shop opening", "risk-review"],
    ["make a pitch deck for the bank", "presentation-builder"],
    ["UPSC exam ka timetable banao", "exam-war-plan"],
    ["is lambe video se shorts banao", "shorts-from-long"],
    ["do a swot of my shop", "goal-planner"],
    ["इस एक्सेल का टोटल गलत क्यों है", "spreadsheet-detective"],
  ])("%s → %s", (say, id) => {
    expect(picked(say)).toContain(id);
  });

  it("talk starts none of them", () => {
    const TALK = [
      "good morning",
      "thank you so much",
      "I had a long day at the office",
      "my brother is visiting us this weekend",
      "the exam went well today",
      "we had fun on our trip last year",
      "she got a raise yesterday",
      "the presentation was boring",
      "my phone battery is low",
      "I feel tired and a bit sad",
      "that movie had a great story",
      "the doctor was very kind",
      "he negotiated for hours and got nothing",
      "I don't like spreadsheets",
      "what is the capital of France",
      "tell me a joke about cats",
      "play some old songs",
      "aaj bahut thak gaya hu",
      "kal party me maza aaya",
      "mera dost Pune me rehta hai",
      "barish ho rahi hai bahar",
      "khana bahut achha tha",
      "exam khatam ho gaya finally",
      "boss ne aaj daant diya",
      "video dekh kar so gaya",
      "आज बहुत गर्मी है",
      "मेरा भाई कल आ रहा है",
      "खाना अच्छा था",
      "यह फिल्म मुझे पसंद आई",
      "मैं बहुत खुश हूँ आज",
    ];
    const own = new Set([...METHODS, ...CALCULATORS, ...CORE]);
    const wrong = TALK.flatMap((say) => {
      const hit = picked(say).filter((id) => own.has(id));
      return hit.length ? [`${say} → ${hit}`] : [];
    });
    expect(wrong).toEqual([]);
  });

  it("no two skills carry the same name", () => {
    const names = rows.map((row) => row.name.toLowerCase());
    expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([]);
  });
});
