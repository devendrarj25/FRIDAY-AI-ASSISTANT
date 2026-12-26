// @vitest-environment jsdom
/**
 * The other buttons of the mini apps, through the real handler, gate, sandbox, tools and plugins: correcting, removing,
 * saving, archives, chapters and the invoice document. What needs Windows, FFmpeg or the Recycle Bin gets the
 * exact answer its tool gives there, and what is told to the owner is checked. Then every action of every app is called
 * with nothing and with nonsense: it asks, or it says plainly what is wrong.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { moduleBench, type ModuleBench } from "./helpers/module-bench";

const load = createRequire(import.meta.url);
const APP = path.resolve(__dirname, "../..");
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

describe("changes in the books and lists", () => {
  it("corrects and removes an entry, and saves the books as CSV", async () => {
    const run = await open("modules/automation/hisab");
    await run("add", { text: "450 zomato dinner" });
    expect((await run("correct", { entry: "zomato", amount: 460 })).value.answer).toContain("₹460");
    expect((await run("overview")).value.spent).toBe(460);
    bench.asked();
    const saved = await run("save", { what: "entries" });
    expect(bench.asked()).toHaveLength(1);
    const file = /to (.+\.csv)\.$/.exec(saved.value.answer)![1]!;
    expect(fs.readFileSync(path.resolve(bench.workspace, file), "utf8")).toMatch(
      /zomato.*460|460.*zomato/,
    );
    await run("correct", { entry: "zomato", remove: true });
    expect((await run("overview")).value.spent).toBe(0);
    expect((await run("correct", { entry: "zomato" })).ok).toBe(false);
  });

  it("takes a bill, a video, an exam and a backup off its list, and nothing else", async () => {
    const bills = await open("modules/automation/bills-and-renewals");
    await bills("add", { name: "Rent", amount: 9000, due: "2099-01-05" });
    await bills("add", { name: "Water", amount: 300, due: "2099-01-06" });
    await bills("remove", { name: "rent" });
    expect((await bills("overview")).value.watched).toBe(1);
    const videos = await open("modules/automation/creator-studio");
    await videos("add", { title: "Alpha one" });
    await videos("add", { title: "Beta two" });
    await videos("drop", { title: "alpha" });
    expect(
      (await videos("overview")).value.videos.map((one: { title: string }) => one.title),
    ).toEqual(["Beta two"]);
    const study = await open("modules/automation/study-room");
    await study("exam", { name: "Physics", date: "2099-02-10", hours: 10 });
    await study("exam_remove", { name: "physics" });
    expect((await study("overview")).value.exams).toEqual([]);
    const backup = await open("modules/system/backup-centre");
    bench.write("deeds/a.txt", "one");
    await backup("add", { source: "deeds", dest: "deeds-copy", name: "Deeds" });
    await backup("remove", { name: "Deeds" });
    expect((await backup("overview")).value.protected).toBe(0);
    const packed = (await backup("snapshot", { source: "deeds" })).value.answer as string;
    const archive = bench.file(...(/(backup\/\S+\.tar\.gz)/.exec(packed)![1] as string).split("/"));
    expect(zlib.gunzipSync(fs.readFileSync(archive)).toString("utf8")).toContain("a.txt");
  });

  it("gives the document writer his name, the lines and the GST of the register", async () => {
    const run = await open("modules/automation/invoice-gst-register");
    await run("invoice", { customer: "Example Traders", amount: 1000, gstRate: 18 });
    expect((await run("document", { number: "INV-0001" })).error).toContain("My business");
    await run("me", { name: "Example Works", address: "Pune" });
    bench.asked();
    // The kernel writes the Word file (kernel/office_tools.py, its own tests); here it is told what to write.
    const register = await bench.desk.friday.invokeToolPack(
      "tools/productivity/money-desk#invoice_list",
      {},
    );
    const { document } = load("../../modules/automation/invoice-gst-register/index.cjs");
    const business = [{ name: "Example Works", address: "Pune" }];
    const asked = document(
      { data: { list: () => business } },
      {
        number: "INV-0001",
        items: "Notebook, 10, 100",
        replace: true,
        given: { list: register.value },
      },
    ).calls[0];
    expect(asked).toMatchObject({
      tool: "tools/documents/documents#work",
      args: {
        op: "invoice",
        out: "exports/INV-0001.docx",
        overwrite: true,
        data: {
          from: "Example Works, Pune",
          to: "Example Traders",
          tax_percent: 18,
          items: [{ name: "Notebook", qty: 10, price: 100 }],
          notes: "CGST 9%: ₹90, SGST 9%: ₹90",
        },
      },
    });
    const tried = await run("document", { number: "INV-0001", items: "Notebook, 10, 100" });
    expect(tried.error).toContain("doc.work");
    expect(bench.asked()).toHaveLength(1);
  });

  it("reads the month in words, and shows last month until its return is due", () => {
    const { overview } = load("../../modules/automation/invoice-gst-register/index.cjs");
    const month = (said: string | undefined, now: Date) =>
      overview(
        { now: () => now, data: { list: () => [] } },
        { month: said, given: { list: { invoices: [] } } },
      ).month;
    expect(month(undefined, new Date(2027, 0, 20))).toBe("2026-12");
    expect(month(undefined, new Date(2027, 0, 21))).toBe("2027-01");
    const late = new Date(2027, 1, 25);
    for (const [said, want] of [
      ["November 2026", "2026-11"],
      ["nov", "2026-11"],
      ["january", "2027-01"],
      ["दिसंबर 2026", "2026-12"],
      ["last month", "2027-01"],
      ["pichle mahine", "2027-01"],
      ["इस महीने", "2027-02"],
      ["2026-04", "2026-04"],
    ] as const)
      expect(month(said, late), said).toBe(want);
    expect(month("sometime", late)).toBeUndefined();
  });
});

describe("what needs more than this machine", () => {
  const app = (id: string) => load(`../../modules/${id}/index.cjs`);

  it("asks the right tool and tells what it said", () => {
    const pc = app("system/pc-health");
    expect(pc.updates(null, {}).calls[0].tool).toBe("tools/system/packages#upgrades");
    const list = { ok: true, packages: [{ name: "Firefox", id: "Mozilla.Firefox" }] };
    expect(pc.updates(null, { given: { list } }).answer).toBe("1 program has an update.");
    const cleaned = {
      ok: true,
      recycled: 3,
      freed: "12 MB",
      note: "1 were in use and were left alone.",
    };
    expect(pc.fix(null, { fix: "clean the temp folder", given: { done: cleaned } }).answer).toBe(
      "3 old temp items (12 MB) went to the Recycle Bin. 1 were in use and were left alone.",
    );
    const video = app("automation/creator-studio");
    const said = {
      ok: true,
      ready: false,
      answer: "Not ready for shorts: Length: 3:20 is over 3 minutes.",
    };
    const checked = video.ready(null, { path: "a.mp4", target: "shorts", given: { file: said } });
    expect(checked.answer).toBe("Fix first: file.");
    expect(checked.checks[0].note).toContain("3:20");
    expect(video.clip(null, { path: "a.mp4", start: "0:05" }).calls[0]).toMatchObject({
      tool: "tools/media/creator-kit#vertical_clip",
      args: { path: "a.mp4", start: "0:05" },
    });
    const meeting = app("communication/meeting-room");
    expect(meeting.recording(null, { path: "a.m4a" }).calls[0].tool).toContain("write_down");
  });

  it("drafts chapters from captions", async () => {
    const run = await open("modules/automation/creator-studio");
    const line = (at: number, words: string) => {
      const t = (s: number) =>
        `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")},000`;
      return `${at / 20 + 1}\n${t(at)} --> ${t(at + 19)}\n${words}\n`;
    };
    const words = [
      "Welcome to the workshop",
      "Now we cut the wood",
      "Then sand every edge",
      "Glue the frame",
      "Paint it blue",
      "Goodbye and thanks",
    ];
    bench.write(
      "talk.srt",
      Array.from({ length: 30 }, (_none, i) => line(i * 20, words[Math.floor(i / 5)]!)).join("\n"),
    );
    const made = await run("chapters", { path: "talk.srt", count: 4 });
    expect(made.ok, made.error).toBe(true);
    expect(made.value.text.split("\n")[0]).toMatch(/^00:00 /);
    expect(made.value.text.split("\n").length).toBeGreaterThanOrEqual(3);
  });

  it("sends only the extra copies to the Recycle Bin, after a yes with their names", async () => {
    const run = await open("modules/system/folder-studio");
    bench.write("twins/a.txt", "x".repeat(3000));
    bench.write("twins/b.txt", "x".repeat(3000));
    fs.utimesSync(bench.file("twins", "a.txt"), 1_600_000_000, 1_600_000_000);
    const tried = await run("clear_doubles", { folder: "twins" });
    const [question] = bench.asked();
    expect(question).toContain("b.txt");
    expect(question).not.toContain("a.txt");
    // The bin itself is Electron's; without it nothing is deleted, and that is said.
    expect(tried.error).toContain("Recycle Bin");
    expect(fs.readdirSync(bench.file("twins"))).toEqual(["a.txt", "b.txt"]);
  });
});

describe("nothing and nonsense", () => {
  type Schema = { type: string; format?: string; enum?: unknown[]; default?: unknown };
  const nonsense = (schema: Schema) => {
    if (schema.enum) return "zzz";
    if (schema.type === "array") return ["zz qq"];
    if (schema.type === "boolean") return "zz";
    if (schema.type === "string") return schema.format === "date" ? "31/31/2026" : "zz qq";
    return -99_999_999_999;
  };
  const apps = ["automation", "communication", "developer", "system"].flatMap((segment) =>
    fs
      .readdirSync(path.join(APP, "modules", segment), { withFileTypes: true })
      .filter(
        (one) =>
          one.isDirectory() &&
          fs.existsSync(path.join(APP, "modules", segment, one.name, "manifest.json")),
      )
      .map((one) => `modules/${segment}/${one.name}`),
  );
  it.each(apps)(
    "%s",
    async (id) => {
      const { actions } = JSON.parse(
        fs.readFileSync(path.join(APP, ...id.split("/"), "manifest.json"), "utf8"),
      ) as {
        actions: Record<
          string,
          { params: { properties: Record<string, Schema>; required: string[] } }
        >;
      };
      const run = await open(id);
      // Whatever would change something is refused: nothing here is meant.
      bench.desk.answer = () => 1;
      try {
        for (const [name, action] of Object.entries(actions)) {
          const { properties } = action.params;
          const required = action.params.required.filter(
            (one) => properties[one]!.default === undefined,
          );
          const empty = await run(name, {});
          if (required.length) {
            expect(empty, name).toMatchObject({ ok: false, needsInput: required });
            expect(empty.error, name).toMatch(/Tell me/);
            expect(empty.error, name).not.toMatch(/the (?:which|what|for)\b/);
          }
          const wrong = await run(
            name,
            Object.fromEntries(
              Object.entries(properties).map(([key, one]) => [key, nonsense(one)]),
            ),
          );
          for (const answer of [empty, wrong]) {
            const said = String(answer.ok ? (answer.value.answer ?? "") : answer.error);
            expect(said.length, name).toBeGreaterThan(5);
            expect(said, name).not.toMatch(
              /undefined|NaN|\[object|Traceback|TypeError|at .+:\d+:\d+/,
            );
          }
        }
      } finally {
        bench.desk.answer = () => 0;
      }
    },
    120_000,
  );
});
