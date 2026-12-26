/**
 * The agents that ship with FRIDAY do real jobs. Every one runs here through the real run (plan, act, check, report)
 * over the real toolkits and skills, without a model and with a scripted one, with a request it can do, one it cannot
 * and one that lacks something. What is compared was worked out by hand or by a second way. A Windows answer or a web
 * page stands in only where this machine has none.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentItem, AgentSpec } from "../../src/lib/friday/agent-runtime";
import { runAgentEvals } from "../../src/lib/friday/self/agent-evals";
import { listToolPacks } from "../../src/lib/friday/brain/tool-forge";
import { chooseCapability, type ChoosableItem } from "../../src/lib/friday/brain/capability-choice";
import { openAgentBench, type AgentBench } from "./helpers/agent-bench";
import { hasManagedPython } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const roots = { appRoot: ROOT, workspaceRoot: null };
type Item = AgentItem & {
  aliases: string[];
  replaces?: string[];
  phrases: string[];
  specErrors?: string[];
};
const agents = require_("../../electron/agents.cjs") as {
  list: (roots: object) => { agents: Item[] };
  find: (roots: object, id: string) => Item | null;
  checkPack: (pack: object, deps: object) => Promise<{ ok: boolean; error?: string }>;
};
const capabilities = require_("../../electron/capabilities.cjs") as {
  list: (roots: object) => { items: { id: string; tree: string; name: string }[] };
};
const manifestOf = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "manifest.json"), "utf8")) as Record<
    string,
    unknown
  >;
const listed = agents.list(roots).agents;
const goals = listed.filter((item) => item.kind === "goal");
const specOf = (item: Item) => item.spec as AgentSpec;

/** These toolkits work through FRIDAY's Python or a package of it: checked where it is, skipped visibly where it is not. */
const HAS_SLIDES = hasManagedPython("json");
const HAS_SQL = hasManagedPython("sqlite3");
const HAS_HOLIDAYS = hasManagedPython("holidays");

/** Friday 15 January 2027, 10:02. */
const NOW = new Date(2027, 0, 15, 10, 2).getTime();
let bench: AgentBench;
beforeEach(() => {
  bench = openAgentBench(NOW);
});
afterEach(() => bench.close());
const used = () => bench.calls.map((call) => call.use);

describe("what ships", () => {
  it("is eighteen specialists, a helper for everything else and the hidden checker", () => {
    expect(goals.map((item) => item.id.split("/").pop()).sort()).toEqual([
      "automation-builder",
      "checker",
      "chief-of-staff",
      "creator-producer",
      "data-analyst",
      "document-maker",
      "everyday-helper",
      "file-librarian",
      "job-hunter",
      "money-keeper",
      "paperwork-helper",
      "pc-mechanic",
      "repo-watcher",
      "researcher",
      "security-guard",
      "site-engineer",
      "software-engineer",
      "study-coach",
      "tax-clerk",
      "travel-planner",
    ]);
    expect(goals.every((item) => item.enabled && item.runnable && !item.specErrors)).toBe(true);
  });

  it.each(goals.map((item) => [item.id.split("/").pop()!, item] as const))(
    "%s says what it does, stays inside its tools and passes its own examples",
    async (_slug, item) => {
      const spec = specOf(item);
      const checked = await agents.checkPack(
        { manifest: manifestOf(item.id), files: [], entry: "" },
        { roots },
      );
      expect(checked.error).toBeUndefined();
      expect(spec.instructions.length).toBeGreaterThan(80);
      expect(spec.evals.length).toBe(5);
      const result = await runAgentEvals(spec, { id: item.id, name: item.name });
      expect(result.results.filter((row) => !row.ok)).toEqual([]);
    },
  );

  it("each is asked for in English, Hinglish and Hindi, three ways each", () => {
    for (const item of listed) {
      const hindi = item.phrases.filter((phrase) => /[\u0900-\u097f]/.test(phrase));
      expect(hindi.length, item.id).toBeGreaterThanOrEqual(3);
      expect(item.phrases.length - hindi.length, item.id).toBeGreaterThanOrEqual(6);
      expect(new Set(item.phrases).size, item.id).toBe(item.phrases.length);
    }
  });

  it("no agent may use a door it must not have", () => {
    for (const item of goals)
      for (const use of specOf(item).uses)
        expect(use.use, item.id).not.toMatch(
          /#(?:push|merge|pr_merge|run_workflow|powershell|cmd|workspace|kill|empty_all|empty_old|open_mail|draft_mail|port_check|delete|recycle)$/,
        );
  });

  it("one that can change something says so in its tier", () => {
    const items = capabilities.list(roots).items as unknown as {
      id: string;
      actions?: { name: string; risk: string }[];
    }[];
    for (const item of goals) {
      const changes = specOf(item).plan.some((step) => {
        const [id, action] = step.use.split("#");
        const kit = items.find((row) => row.id === id);
        return kit?.actions?.find((row) => row.name === action)?.risk === "write";
      });
      if (changes) expect(item.risk, item.id).toBe("write");
    }
  });

  it("has a name of its own among all kinds", () => {
    const mine = new Set(listed.map((item) => item.name.toLowerCase()));
    expect(mine.size).toBe(listed.length);
    const others = capabilities.list(roots).items.filter((item) => item.tree !== "agents");
    expect(others.filter((item) => mine.has(item.name.toLowerCase())).map((i) => i.id)).toEqual([]);
  });
});

describe("the ids of before", () => {
  const old = listed.flatMap((item) => item.aliases.map((alias) => [alias, item.id] as const));
  it("all 127 still answer, each by one agent", () => {
    expect(old.filter(([alias]) => alias.startsWith("agents/system/"))).toHaveLength(24);
    expect(old.filter(([alias]) => alias.startsWith("agents/core/"))).toHaveLength(97);
    // The six example agents of the first versions.
    expect(old.filter(([alias]) => alias.startsWith("agents/installed/"))).toHaveLength(6);
    expect(new Set(old.map(([alias]) => alias)).size).toBe(127);
    for (const [alias, id] of old) {
      expect(fs.existsSync(path.join(ROOT, alias)), alias).toBe(false);
      expect(agents.find(roots, alias)?.id, alias).toBe(id);
    }
  });

  it("a desk that was switched off stays off in the agent that took it over", () => {
    const file = bench.file("config/capabilities.json", "{}");
    const own = { appRoot: ROOT, workspaceRoot: bench.root };
    const switches = (record: object) => {
      fs.writeFileSync(file, JSON.stringify({ schema: 2, ...record }));
      (require_("../../electron/capabilities.cjs") as { resetIndex: () => void }).resetIndex();
      return (id: string) => agents.list(own).agents.find((item) => item.id === id)?.enabled;
    };
    const off = switches({ "agents/system/travel-desk": false, "agents/core/cache-trim": true });
    expect(off("agents/system/travel-planner")).toBe(false);
    expect(off("agents/core/junk-cleaner")).toBe(true);
    // One of three desks off is no word about the whole agent.
    expect(switches({ "agents/system/comms-desk": false })("agents/system/document-maker")).toBe(
      true,
    );
  });
});

describe("found by ordinary words", () => {
  const table = JSON.parse(
    fs.readFileSync(path.join(ROOT, "core/fixtures/capability-routing/agents.json"), "utf8"),
  ) as { requests: { say: string; pick?: string }[]; talk: string[] };
  const mine = new Set(goals.map((item) => item.id.split("/").pop()));
  const items = capabilities.list(roots).items as unknown as ChoosableItem[];

  it("beside everything else that ships, and never by talk", async () => {
    const tools = await listToolPacks();
    const best = (line: string) => chooseCapability(line, items, tools);
    const rows = table.requests.filter((row) => mine.has(row.pick));
    expect(rows.length).toBeGreaterThan(50);
    const wrong = rows.flatMap((row) => {
      const [first] = best(row.say);
      return first?.id === `agents/system/${row.pick}` ? [] : [`${row.say} → ${first?.id}`];
    });
    expect(wrong).toEqual([]);
    const picked = table.talk.flatMap((line) =>
      best(line)
        .filter((row) => row.tree === "agents")
        .map((row) => `${line} → ${row.id}`),
    );
    expect(picked).toEqual([]);
  }, 120_000);

  it("a desk of before answers to its name, and its name is no part of the work", async () => {
    const run = await bench.run("agents/system/math-desk", "use the math desk agent: 15% of 2400");
    expect(run).toMatchObject({ agentId: "agents/system/everyday-helper", goal: "15% of 2400" });
    expect(run.report).toMatch(/\b360\b/);
  });
});

describe("without a model", () => {
  it("Chief of Staff plans the day from the owner's own list", async () => {
    await bench.tool("tools/productivity/task-planner#add_task", {
      text: "call the client tomorrow at 11 am",
    });
    const run = await bench.run("chief-of-staff", "aaj kya karna hai");
    expect(run.status).toBe("done");
    expect(run.report).toMatch(/10:05-10:35 call the client/);
    const empty = await bench.run("chief-of-staff", "review my week");
    expect(empty.report).toMatch(/Mon 11 Jan to Sun 17 Jan/);
  });

  it("Chief of Staff writes a task only after the yes, and shows it in the list", async () => {
    const said = "add a task call Asha tomorrow at 11";
    const looked = await bench.run("chief-of-staff", said);
    expect(looked).toMatchObject({ status: "waiting" });
    expect(looked.waiting!.lines.join()).toContain("call Asha");
    expect(used()).toEqual([]);
    bench.yes = false;
    expect((await bench.run("chief-of-staff", said, "act")).status).toBe("failed");
    expect(used()).toEqual([]);
    bench.yes = true;
    const done = await bench.run("chief-of-staff", said, "act");
    expect(done.status).toBe("done");
    expect(done.report).toMatch(/1 tasks? open:.*call Asha/);
  });

  it("Researcher needs two sources, and says so when there is one", async () => {
    const page = (n: number) => ({ title: `Page ${n}`, url: `https://example.org/${n}` });
    bench.answers = {
      "browser/web#research": { ok: true, results: [page(1), page(2)], summary: "Two pages agree" },
      "knowledge/knowledge#search": { ok: true, summary: "Fly ash" },
    };
    const good = await bench.run("researcher", "fly ash bricks");
    expect(good.status).toBe("done");
    expect(good.evidence[0]!.text).toContain("https://example.org/2");
    bench.answers["browser/web#research"] = { ok: true, results: [page(1)], summary: "One page" };
    const thin = await bench.run("researcher", "fly ash bricks");
    expect(thin).toMatchObject({ status: "partial" });
    expect(thin.report).toContain("at least 2 expected");
    bench.answers["browser/web#research"] = { ok: false, error: "This PC is offline." };
    expect((await bench.run("researcher", "fly ash bricks")).report).toContain("offline");
  });

  it("Money Keeper adds up what is in the books, and keeps it from every model", async () => {
    let read = "";
    bench.model = (prompt) => ((read += prompt), '{"ok":true,"missing":[]}');
    const note = (text: string) =>
      bench.tool("tools/productivity/money-desk#add_expense", { text });
    await note("I spent 450 on groceries today");
    const done = await bench.run("money-keeper", "chai pe 60 rupaye kharch kiye", "act");
    expect(done).toMatchObject({ status: "done", private: true });
    const run = await bench.run("money-keeper", "where is my money going");
    expect(run.status).toBe("done");
    const value = (id: string) =>
      run.steps.find((step) => step.id === id)!.value as Record<string, unknown>;
    expect(value("month")["expense"]).toBe(450 + 60);
    const entries = value("entries")["entries"] as { amount: number }[];
    expect(entries.reduce((sum, row) => sum + row.amount, 0)).toBe(value("month")["expense"]);
    expect(run.report).not.toMatch(/510|450/);
    expect(read).toBe("");
  });

  it("Tax and GST Clerk names the year of its rule and gets the sums right", async () => {
    const tax = await bench.run("tax-clerk", "income tax on 15 lakh");
    expect(tax.status).toBe("done");
    // New regime of FY 2025-26: 15,00,000 less 75,000; 5% of 4 to 8, 10% of 8 to 12, 15% above; 4% cess.
    const taxable = 1_500_000 - 75_000;
    const due = Math.round((400_000 * 0.05 + 400_000 * 0.1 + (taxable - 1_200_000) * 0.15) * 1.04);
    expect(tax.report).toMatch(/20\d\d-\d\d/);
    expect(tax.report).toContain(due.toLocaleString("en-IN"));
    const gst = await bench.run("tax-clerk", "add gst 18% on 10000");
    expect(gst.report).toMatch(/11,800\.00/);
    const id = await bench.run("tax-clerk", "check gstin 27AAPFU0939F1ZX");
    expect(id.report).not.toMatch(/: valid/);
  });

  it("PC Mechanic measures, asks before it cleans, and measures again", async () => {
    let free = 4;
    const windows = {
      "filesystem/disk-analyzer#drives": () => ({
        ok: true,
        drives: [{ drive: "C:", freeGb: free }],
        summary: `C: ${free} GB free`,
      }),
      "filesystem/disk-analyzer#temp_report": { ok: true, summary: "9 GB of temporary files" },
      "filesystem/disk-analyzer#clean_temp": (args: Record<string, unknown>) => {
        expect(args).toEqual({ olderThanDays: 30 });
        free = 12;
        return { ok: true, recycled: 120, summary: "120 files went to the Recycle Bin" };
      },
      "system/task-manager#top": { ok: true, summary: "chrome 6 GB" },
    };
    bench.answers = windows;
    const slow = await bench.run("pc-mechanic", "mera pc slow hai dekho kya hua");
    expect(slow.status).toBe("done");
    expect(slow.report).toMatch(/4 GB free[\s\S]*chrome 6 GB/);
    expect(used()).not.toContain("filesystem/disk-analyzer#clean_temp");
    const said = "clean the temp files older than 30 days";
    expect((await bench.run("pc-mechanic", said)).status).toBe("waiting");
    expect(free).toBe(4);
    const clean = await bench.run("pc-mechanic", said, "act");
    expect(clean.status).toBe("done");
    expect(clean.report).toMatch(/4 GB free[\s\S]*120 files[\s\S]*12 GB free/);
    const log = await bench.run("pc-mechanic", "read this log: npm ERR! code ENOENT");
    expect(log.report).toMatch(/ENOENT/);
    expect(log.steps.filter((step) => step.state === "done")).toHaveLength(1);
  });

  it("File Librarian sorts after one yes, and every file is at its new place", async () => {
    for (const name of ["a.pdf", "photo.jpg", "song.mp3"]) bench.file(`In/${name}`, name);
    const folder = path.join(bench.root, "In");
    const looked = await bench.run("file-librarian", `organise ${folder}`);
    expect(looked.status).toBe("waiting");
    expect(fs.existsSync(path.join(folder, "a.pdf"))).toBe(true);
    const done = await bench.run("file-librarian", `organise ${folder}`, "act");
    expect(done.status).toBe("done");
    expect(bench.asked).toHaveLength(1);
    const moved = (
      done.steps.find((step) => step.id === "sort")!.value as {
        moved: { from: string; to: string }[];
      }
    ).moved;
    expect(moved).toHaveLength(3);
    for (const { from, to } of moved) {
      expect(fs.existsSync(path.join(folder, from))).toBe(false);
      expect(fs.readFileSync(path.join(folder, to), "utf8")).toBe(from);
    }
  });

  it("File Librarian finds copies and tenders, and says when a folder is not there", async () => {
    bench.file("In/a.pdf", "same");
    bench.file("In/deep/b.pdf", "same");
    bench.file("In/NIT tender 12.pdf", "other");
    const folder = path.join(bench.root, "In");
    const copies = await bench.run("file-librarian", `find duplicate files in ${folder}`);
    expect(copies.steps.find((step) => step.id === "copies")!.value).toMatchObject({
      duplicateGroups: 1,
    });
    const tenders = await bench.run("file-librarian", `tenders in ${folder}`);
    expect(tenders.steps.find((step) => step.id === "tenders")!.value).toMatchObject({ count: 1 });
    const gone = await bench.run("file-librarian", `what is in ${path.join(bench.root, "Gone")}`);
    expect(gone.status).toBe("failed");
  });

  it("Security Guard judges a file, a link and a message by evidence", async () => {
    const file = bench.file("d/invoice.pdf", "MZ this is a program");
    const bad = await bench.run("security-guard", `is this file safe to open ${file}`);
    expect(bad.status).toBe("done");
    expect(bad.steps[0]!.value).toMatchObject({ fitsItsEnding: false, runsCode: true });
    const link = await bench.run(
      "security-guard",
      "is the link http://paypa1-login.xyz/verify safe",
    );
    expect(link.report).toMatch(/high risk/);
    expect(used().some((use) => /web#|http/.test(use))).toBe(false);
    const gone = await bench.run("security-guard", `is this file safe ${file}.gone`);
    expect(gone.status).toBe("failed");
  });

  it.skipIf(!HAS_SLIDES)("Document Maker makes the deck and reads it back", async () => {
    const notes = bench.file(
      "d/notes.txt",
      "Site meeting 12 Dec.\nCement 40 bags came. Steel is late.\nNext: slab casting on Monday.\n",
    );
    const run = await bench.run("document-maker", `make a deck from ${notes}`, "act");
    expect(run.status).toBe("done");
    const file = (run.steps.find((step) => step.id === "deck")!.value as { file: string }).file;
    expect(fs.statSync(file).size).toBeGreaterThan(1000);
    expect(JSON.stringify(run.steps.find((step) => step.id === "deckback")!.value)).toContain(
      "slab casting",
    );
  });

  it.skipIf(!HAS_SQL)(
    "Data Analyst counts a sheet twice, and asks for one when none is named",
    async () => {
      const rows = [
        ["Pune", 100],
        ["Jaipur", 250],
        ["Pune", 50],
      ] as const;
      const file = bench.file(
        "d/sales.csv",
        `city,amount\n${rows.map((row) => row.join(",")).join("\n")}\n`,
      );
      const run = await bench.run("data-analyst", `analyse the sheet ${file}`);
      expect(run.status).toBe("done");
      const value = (id: string) => run.steps.find((step) => step.id === id)!.value;
      expect(value("count")).toMatchObject({ rows: [[rows.length]] });
      expect(value("rows")).toMatchObject({ totalRows: rows.length });
      expect(value("last")).toMatchObject({ sum: rows.reduce((sum, [, n]) => sum + n, 0) });
      expect(value("group")).toMatchObject({
        table: [
          { key: "Jaipur", value: 250 },
          { key: "Pune", value: 150 },
        ],
      });
      const asks = await bench.run("data-analyst", "what stands out in my data");
      expect(asks).toMatchObject({ status: "waiting", waiting: { reason: "input" } });
    },
  );

  it("Repo Watcher reads the owner's repository, and says when none is connected", async () => {
    expect((await bench.run("repo-watcher", "what is new in my repository")).status).toBe(
      "partial",
    );
    const seen: unknown[] = [];
    const answer = (summary: string) => (args: Record<string, unknown>) => {
      seen.push(args["repo"]);
      return { ok: true, summary };
    };
    bench.answers = {
      "developer/git-code#github_config": { ok: true, config: { repo: "asha/shop" } },
      "developer/github#prs": answer("#4 Faster cart"),
      "developer/github#issues": answer("no open issue"),
      "developer/github#runs": answer("the last run failed"),
      "developer/github#releases": answer("v1.2"),
    };
    const run = await bench.run("repo-watcher", "meri repo me kya naya hai");
    expect(run.status).toBe("done");
    expect(seen).toEqual(["asha/shop", "asha/shop", "asha/shop", "asha/shop"]);
    expect(run.report).toMatch(/#4 Faster cart[\s\S]*the last run failed/);
  });

  it("Study Coach shows what is due and drafts cards from a chapter", async () => {
    await bench.tool("tools/knowledge/study-cards#make_deck", {
      name: "Physics",
      cards: [{ front: "Unit of force", back: "newton" }],
    });
    const due = await bench.run("study-coach", "aaj kya padhna hai");
    expect(due.status).toBe("done");
    expect(due.report).toMatch(/1 card due[\s\S]*Unit of force/);
    const chapter = bench.file("d/force.txt", "Force is mass times acceleration. ".repeat(4));
    const texts: unknown[] = [];
    bench.answers["knowledge/study-cards#make_from_text"] = (args) => {
      texts.push(args["text"]);
      return { ok: true, summary: "2 cards drafted" };
    };
    const cards = await bench.run("study-coach", `make study cards from ${chapter}`);
    expect(cards.status).toBe("done");
    expect(String(texts[0])).toMatch(/^Force is mass/);
  });

  it("Travel Planner takes from and to out of the words, and never invents a place", async () => {
    const asked: unknown[] = [];
    bench.answers["knowledge/maps-routes#route"] = (args) => {
      asked.push(args);
      return args["to"] === "Xyzzy"
        ? { ok: false, error: "I know no place called Xyzzy." }
        : { ok: true, answer: "399 km, about 4 h 54 min" };
    };
    const run = await bench.run("travel-planner", "route from Jaipur to Udaipur");
    expect(run).toMatchObject({ status: "done", plannedBy: "words" });
    expect(asked).toEqual([{ from: "Jaipur", to: "Udaipur" }]);
    expect(run.report).toContain("399 km");
    const lost = await bench.run("travel-planner", "route from Jaipur to Xyzzy");
    expect(lost).toMatchObject({ status: "failed" });
    expect(lost.report).toContain("no place called Xyzzy");
  });

  it("Creator Producer checks the video, and changes nothing before the yes", async () => {
    bench.answers = {
      "media/av-studio#info": { ok: true, summary: "3 min 20 s" },
      "media/creator-kit#find_silence": { ok: true, count: 4, summary: "4 quiet parts" },
      "media/creator-kit#cut_silence": { ok: true, file: "D:/v/site-cut.mp4", summary: "cut" },
      "media/creator-kit#upload_check": { ok: true, summary: "Loudness is too low" },
    };
    const check = await bench.run("creator-producer", "get my video ready to upload D:/v/site.mp4");
    expect(check.report).toContain("too low");
    const cut = "cut the silences out of D:/v/site.mp4";
    expect((await bench.run("creator-producer", cut)).status).toBe("waiting");
    expect(used()).not.toContain("media/creator-kit#cut_silence");
    const done = await bench.run("creator-producer", cut, "act");
    expect(done.status).toBe("done");
    expect(bench.calls.at(-1)).toEqual({
      use: "media/av-studio#info",
      args: { path: "D:/v/site-cut.mp4" },
    });
    expect((await bench.run("creator-producer", "get my video ready")).status).toBe("waiting");
  });

  it("Site and Tender Engineer reads a BOQ and names a line that is there twice", async () => {
    const boq = bench.file(
      "d/boq.csv",
      "item,unit,qty\nPCC 1:4:8,cum,12\nBrick work,cum,30\nPCC 1:4:8,cum,12\n",
    );
    const run = await bench.run("site-engineer", `check this boq ${boq}`);
    expect(run.status).toBe("done");
    expect(run.steps.find((step) => step.id === "double")!.value).toMatchObject({ extraRows: 1 });
    const gone = await bench.run("site-engineer", `check this boq ${boq}.csv`);
    expect(gone.status).toBe("failed");
  });

  it("Job Hunter reads the resume and the job page the owner names", async () => {
    const resume = bench.file("d/cv.txt", "Site engineer, 5 years, two bridges, AutoCAD.");
    bench.answers["browser/web#extract_text"] = (args) => ({
      ok: true,
      text: `${args["url"]}: needs AutoCAD`,
    });
    const fit = await bench.run("job-hunter", `does my resume ${resume} fit`);
    expect(fit.report).toContain("two bridges");
    const job = await bench.run("job-hunter", "what does https://jobs.example.com/12 ask for");
    expect(job.report).toContain("https://jobs.example.com/12: needs AutoCAD");
    const blank = bench.file("d/blank.txt", "");
    expect((await bench.run("job-hunter", `does my resume ${blank} fit`)).status).not.toBe("done");
  });

  it("Paperwork Helper gives the method when no model can write, and does not call it a letter", async () => {
    const run = await bench.run("paperwork-helper", "write an rti application about the road");
    expect(run.status).toBe("partial");
    expect(run.steps.find((step) => step.id === "rti")!.state).toBe("failed");
    expect(run.steps.find((step) => step.id === "answer")!.state).toBe("done");
    bench.answers["productivity/language-studio#letter"] = (args) => {
      expect(JSON.stringify(args)).toContain("Right to Information Act, 2005");
      return { ok: true, text: "To the Public Information Officer ..." };
    };
    expect((await bench.run("paperwork-helper", "write an rti application")).status).toBe("done");
  });

  it("Automation Builder names what FRIDAY already has, and changes nothing", async () => {
    const run = await bench.run("automation-builder", "help me automate my monthly gst invoice");
    expect(run.status).toBe("done");
    expect(run.report).toMatch(/GST/);
    const curl = await bench.run("automation-builder", "curl https://api.example.com/x");
    expect(curl.steps.find((step) => step.id === "curl")!.value).toMatchObject({
      ran: false,
      request: { url: "https://api.example.com/x" },
    });
  });

  it.each([
    ["15% of 2400", /\b360\b/],
    ["EMI of 20 lakh at 8.5% for 20 years", /17,356\.46/],
    ["convert 5 feet to cm", /152\.4 cm/],
    ["bmi 70 kg 175 cm", new RegExp((70 / 1.75 ** 2).toFixed(1).replace(".", "\\."))],
  ])("Everyday Helper: %s", async (said, answer) => {
    const run = await bench.run("everyday-helper", said);
    expect(run.status).toBe("done");
    expect(run.report).toMatch(answer);
  });

  it.skipIf(!HAS_HOLIDAYS)("Everyday Helper: working days in a month with a holiday", async () => {
    // January 2026: 22 weekdays, and Republic Day is one of them.
    const run = await bench.run(
      "everyday-helper",
      "working days between 2026-01-01 and 2026-01-31",
    );
    expect(run.status).toBe("done");
    expect(run.report).toMatch(/\b21 working days/);
  });

  it("Checker passes what is there and fails what is not", async () => {
    const file = bench.file("d/report.txt", "Quarterly report");
    bench.answers["data/http-client#head"] = (args) =>
      String(args["url"]).includes("gone")
        ? { ok: false, error: "404 not found" }
        : { ok: true, status: 200 };
    expect((await bench.run("checker", `the report is saved as ${file}`)).status).toBe("done");
    expect((await bench.run("checker", `saved as ${file}.gone.txt`)).status).toBe("partial");
    expect((await bench.run("checker", "see https://example.com/gone")).status).toBe("partial");
    expect((await bench.run("checker", "see https://example.com/")).status).toBe("done");
  });
});

describe("with a model", () => {
  const steps = (...rows: object[]) => `\`\`\`json\n${JSON.stringify({ steps: rows })}\n\`\`\``;
  const isPlan = (system: string) => system.startsWith("You plan");
  const isCheck = (system: string) => system.startsWith("You check");

  it("Travel Planner joins the way, the weather and the holidays into one plan", async () => {
    bench.answers = {
      "knowledge/maps-routes#route": { ok: true, answer: "399 km, about 4 h 54 min" },
      "knowledge/weather#forecast": { ok: true, answer: "dry, 14 to 25 degrees" },
      ...(HAS_HOLIDAYS
        ? {}
        : { "time/holidays#next": { ok: true, answer: "Republic Day on 26 January" } }),
    };
    const route = "tools/knowledge/maps-routes#route";
    bench.model = (_prompt, system) =>
      isPlan(system)
        ? steps(
            { id: "way", use: route, args: { from: "Jaipur", to: "Udaipur" } },
            { id: "sky", use: "tools/knowledge/weather#forecast", args: { place: "Udaipur" } },
            { id: "days", use: "tools/time/holidays#next", args: { count: 2 } },
          )
        : isCheck(system)
          ? '{"ok":true,"missing":[]}'
          : "By car it is 399 km, about 4 h 54 min. The days are dry, 14 to 25 degrees.";
    const run = await bench.run("travel-planner", "plan 3 days in Udaipur from Jaipur");
    expect(run).toMatchObject({ status: "done", plannedBy: "model" });
    expect(run.report).toMatch(/^By car it is 399 km/);
    expect(used().sort()).toEqual([
      "knowledge/maps-routes#route",
      "knowledge/weather#forecast",
      "time/holidays#next",
    ]);
  });

  it("Software Engineer finds the place, shows the change and applies it after the yes", async () => {
    const file = bench.file(
      "shop/total.js",
      "export const total = (rows) => rows.reduce((a, b) => a - b, 0);\n",
    );
    const change = { pattern: "a - b", replacement: "a + b", path: path.join(bench.root, "shop") };
    const kit = "tools/filesystem/code-search";
    bench.model = (_prompt, system) =>
      isPlan(system)
        ? steps(
            { id: "place", use: `${kit}#grep`, args: { pattern: "a - b", path: change.path } },
            { id: "show", use: `${kit}#replace_preview`, args: change, after: ["place"] },
            { id: "fix", use: `${kit}#replace`, args: change, after: ["show"] },
          )
        : isCheck(system)
          ? '{"ok":true,"missing":[]}'
          : "The sum took away instead of adding.";
    const said = "fix the bug in my project: the total is negative";
    const looked = await bench.run("software-engineer", said);
    expect(looked).toMatchObject({ status: "waiting", plannedBy: "model" });
    expect(fs.readFileSync(file, "utf8")).toContain("a - b");
    const done = await bench.run("software-engineer", said, "act");
    expect(done.status).toBe("done");
    expect(fs.readFileSync(file, "utf8")).toContain("a + b");
  });

  it("a plan outside its tools is not run, and a number nobody found is not passed on", async () => {
    let plans = 0;
    bench.model = (_prompt, system) => {
      if (isPlan(system)) {
        plans += 1;
        return steps({ id: "a", use: "tools/developer/shell#cmd", args: { command: "dir" } });
      }
      return isCheck(system) ? '{"ok":true,"missing":[]}' : "The answer is 4711.";
    };
    const run = await bench.run("everyday-helper", "15% of 2400");
    expect(plans).toBe(2);
    expect(run).toMatchObject({ status: "done", plannedBy: "words" });
    expect(run.report).toMatch(/360/);
    expect(run.report).not.toContain("4711");
  });

  it("the second look can lower a verdict, never raise it", async () => {
    bench.answers = {
      "browser/web#research": { ok: true, results: [{}, {}], summary: "about cement" },
      "knowledge/knowledge#search": { ok: true, summary: "cement" },
    };
    bench.model = (_prompt, system) =>
      isCheck(system) ? '{"ok":false,"missing":["the price of steel"]}' : "About cement.";
    const run = await bench.run("researcher", "price of steel today");
    expect(run.status).toBe("partial");
    expect(run.checks.at(-1)).toMatchObject({ ok: false, detail: "the price of steel" });
  });
});
