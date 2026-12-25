/**
 * Volume and brightness as a level or a step from where they are, dice and a coin, the time between two dates, and sheets that are
 * longer than FRIDAY reads: the numbers she answers with, and what she says when a number is only about a part.
 */
import { describe, expect, it, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
type Result = Record<string, unknown> & { ok?: boolean; error?: string; note?: string };
type Kit = {
  run: (input: Record<string, unknown>, ctx?: unknown, deps?: unknown) => Promise<Result>;
};
const kit = (id: string) => require_(path.join(ROOT, "tools", id, "index.cjs")) as Kit;

const temps: string[] = [];
const workspace = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-levels-")));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

describe("volume and brightness", () => {
  /** A PC with a volume and a brightness of its own, answering like the two fixed scripts. */
  const pc = (state: { volume: number; brightness: number; muted?: boolean }) => {
    const ops: string[] = [];
    const runtime = {
      runPowerShell: async (_script: string, p: { op: string; level: number }) => {
        ops.push(p.op);
        const sound = () => ({ level: state.volume, muted: Boolean(state.muted) });
        if (p.op === "get") return { ok: true, ...sound() };
        if (p.op === "set") {
          const previous = sound();
          state.volume = p.level;
          return { ok: true, previous, now: sound() };
        }
        if (p.op === "brightness_get") return { ok: true, level: state.brightness };
        const previous = state.brightness;
        state.brightness = p.level;
        return { ok: true, previous, level: p.level };
      },
    };
    const run = (action: string, input: Record<string, unknown> = {}) =>
      kit("system/windows-settings").run(
        { action, ...input },
        { deps: { runtime, platform: "win32", electron: null } },
      );
    return { run, ops, state };
  };

  it("moves from where it is, by ten or by the size that was said", async () => {
    const { run, ops, state } = pc({ volume: 42, brightness: 55 });
    expect(await run("set_volume", { change: "down" })).toMatchObject({
      ok: true,
      before: 42,
      after: 32,
      previous: { level: 42 },
    });
    expect(ops).toEqual(["get", "set"]);
    expect(await run("set_volume", { change: "up", by: 25 })).toMatchObject({
      before: 32,
      after: 57,
    });
    expect(await run("set_brightness", { change: "up" })).toMatchObject({ before: 55, after: 65 });
    expect(await run("set_brightness", { level: 30 })).toMatchObject({ before: 65, after: 30 });
    expect(state).toMatchObject({ volume: 57, brightness: 30 });
  });

  it("stops at 0 and 100, and says when there is nothing left to change", async () => {
    const { run, ops, state } = pc({ volume: 95, brightness: 4 });
    expect(await run("set_volume", { change: "up", by: 20 })).toMatchObject({ after: 100 });
    expect(await run("set_brightness", { change: "down" })).toMatchObject({ after: 0 });
    ops.length = 0;
    expect(await run("set_volume", { change: "up" })).toMatchObject({
      ok: true,
      unchanged: true,
      before: 100,
      after: 100,
      note: expect.stringContaining("already at 100"),
    });
    expect(ops).toEqual(["get"]);
    expect(state).toEqual({ volume: 100, brightness: 0 });
  });

  it("says that muted speakers stay silent, and guesses nothing", async () => {
    const muted = pc({ volume: 20, brightness: 50, muted: true });
    expect((await muted.run("set_volume", { change: "up" })).note).toContain("muted");
    const { run, ops } = pc({ volume: 50, brightness: 50 });
    for (const bad of [
      {},
      { level: 40, change: "up" },
      { level: 101 },
      { change: "louder" },
      { change: "up", by: 0 },
      { change: "up", by: 2.5 },
    ])
      expect(await run("set_volume", bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    expect(ops).toEqual([]);
    const silent = {
      runPowerShell: async () => ({ ok: false, error: "No playback device answered" }),
    };
    expect(
      await kit("system/windows-settings").run(
        { action: "set_volume", change: "up" },
        { deps: { runtime: silent, platform: "win32", electron: null } },
      ),
    ).toMatchObject({ ok: false, error: "No playback device answered" });
  });
});

describe("dice, a coin and the plain numbers", () => {
  const calc = kit("math/calc-time").run;

  it("rolls one to ten dice, each from 1 to 6, and adds them up", async () => {
    const seen = new Set<number>();
    for (let i = 0; i < 60; i += 1) {
      const got = await calc({ action: "dice", count: 10 });
      const dice = got["dice"] as number[];
      expect(dice).toHaveLength(10);
      dice.forEach((side) => seen.add(side));
      expect(got["total"]).toBe(dice.reduce((sum, side) => sum + side, 0));
    }
    // Six hundred throws show every side and nothing else.
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await calc({ action: "dice" }))["dice"]).toHaveLength(1);
    for (const count of [0, 11, 2.5, "many"])
      expect(await calc({ action: "dice", count }), String(count)).toMatchObject({
        ok: false,
        error: expect.stringContaining("1 to 10"),
      });
  });

  it("answers heads or tails", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const got = await calc({ action: "coin", count: 10 });
      const coins = got["coins"] as string[];
      coins.forEach((side) => seen.add(side));
      expect(got["heads"]).toBe(coins.filter((side) => side === "heads").length);
    }
    expect([...seen].sort()).toEqual(["heads", "tails"]);
    expect((await calc({ action: "coin" }))["answer"]).toMatch(/^(?:heads|tails)$/);
    expect(await calc({ action: "coin", count: 11 })).toMatchObject({ ok: false });
  });

  it("says both what 15 percent of 200 is and what part 15 is of 200", async () => {
    expect(await calc({ action: "calc", op: "percent", part: 15, whole: 200 })).toMatchObject({
      value: 30,
      percent: 7.5,
      answer: expect.stringContaining("15 percent of 200 is 30"),
    });
  });

  it("tells the day and the date with the time", async () => {
    const now = await calc({ action: "now" });
    expect(now["today"]).toMatch(/^\w+day,? \d{1,2} \w+ \d{4}$/);
    expect(String(now["time"])).toMatch(/\d/);
  });
});

describe("the time between two dates", () => {
  const { run } = require_(path.join(ROOT, "tools/math/calc-time/lib/days-between.cjs")) as {
    run: (input: Record<string, unknown>) => Promise<Result>;
  };
  const now = new Date(2026, 11, 25, 15).getTime();
  const between = (from?: string, to?: string) => run({ from, to, now });

  it("counts days, weeks and days, and years, months and days", async () => {
    expect(await between("5 January 2027", "20 March 2027")).toMatchObject({
      ok: true,
      from: "2027-01-05",
      to: "2027-03-20",
      days: 74,
      weeks: { weeks: 10, days: 4 },
      calendar: { years: 0, months: 2, days: 15 },
      answer: expect.stringContaining("74 days"),
    });
    expect(await between("2024-02-29", "2026-02-28")).toMatchObject({
      days: 730,
      calendar: { years: 2, months: 0, days: 0 },
    });
    expect(await between("2027-01-31", "2027-02-28")).toMatchObject({
      days: 28,
      calendar: { months: 1, days: 0 },
    });
    expect(await between("15/8/1947", "26/1/1950")).toMatchObject({ days: 895 });
    expect(await between("aaj", "5 मार्च 2027")).toMatchObject({ days: 70 });
    expect(await between("2027-01-05", "2027-01-05")).toMatchObject({ days: 0 });
    // The clocks change in between in many places; a day is still a day.
    expect(await between("2027-03-01", "2027-04-01")).toMatchObject({ days: 31 });
  });

  it("takes the year that fits the other date, and today for the side left out", async () => {
    expect(await between("20 December", "5 January")).toMatchObject({
      from: "2027-12-20",
      to: "2028-01-05",
      days: 16,
    });
    expect(await between("20 December 2025", "5/1")).toMatchObject({ to: "2026-01-05", days: 16 });
    expect(await between("20 December", "5 January 2027")).toMatchObject({ days: 16 });
    expect(await between(undefined, "5 January")).toMatchObject({ to: "2027-01-05", days: 11 });
    expect(await between("5 January")).toMatchObject({ from: "2026-01-05", days: 354 });
    expect(await between("2027-03-20", "2027-01-05")).toMatchObject({ days: 74, backwards: true });
  });

  it("refuses what is no date", async () => {
    for (const [from, to] of [
      [undefined, undefined],
      ["30 February 2027", "2027-03-05"],
      ["2027-03-05", "rahul"],
    ])
      expect(await between(from, to), `${from} ${to}`).toMatchObject({
        ok: false,
        error: expect.any(String),
      });
    const { run: calc } = kit("math/calc-time");
    expect(await calc({ action: "between", from: "2027-01-05", to: "2027-03-20" })).toMatchObject({
      days: 74,
    });
  });
});

describe("a sheet longer than FRIDAY reads", () => {
  const xlsx = require_(path.join(ROOT, "electron/xlsx-book.cjs")) as {
    readWorkbook: (bytes: Buffer, options?: { maxRows?: number }) => unknown[];
    writeWorkbook: (sheets: { name: string; rows: unknown[][] }[]) => Buffer;
  };
  const rt = require_(path.join(ROOT, "electron/toolkit-runtime.cjs")) as {
    createRuntime?: (options?: unknown) => unknown;
  };
  const ctxOf = (ws: string) => ({
    root: ws,
    folders: { workspace: ws, read: [], write: [], readOnly: [] },
  });
  afterEach(() => vi.restoreAllMocks());
  /** The reader as it is, with room for three rows instead of two lakh. */
  const shortReader = () => {
    const real = xlsx.readWorkbook;
    vi.spyOn(xlsx, "readWorkbook").mockImplementation((bytes) => real(bytes, { maxRows: 3 }));
  };
  const book = (rows: number) =>
    xlsx.writeWorkbook([
      {
        name: "Sales",
        rows: [["Item", "Qty"], ...Array.from({ length: rows }, (_, i) => [`a${i}`, 1])],
      },
    ]);

  it("says so in every answer that counts, filters, totals or copies it", async () => {
    const ws = workspace();
    fs.writeFileSync(path.join(ws, "long.xlsx"), book(6));
    fs.writeFileSync(path.join(ws, "short.xlsx"), book(2));
    shortReader();
    const run = (action: string, input: Record<string, unknown> = {}) =>
      kit("documents/spreadsheets").run(
        { action, path: "long.xlsx", ...input },
        ctxOf(ws),
        rt.createRuntime?.(),
      );
    for (const [action, input] of [
      ["sheets", {}],
      ["read", {}],
      ["read", { range: "A1:B2" }],
      ["stats", { column: "Qty" }],
      ["filter", { where: { column: "Qty", op: "eq", value: 1 } }],
      ["pivot", { rows: "Item", values: "Qty" }],
      ["dedupe_preview", {}],
      ["to_csv", {}],
    ] as const) {
      const got = await run(action, input);
      expect(got, action).toMatchObject({ ok: true });
      expect(got.note, action).toMatch(/Only the first 3 rows of “Sales” were read/);
      const whole = await run(action, { ...input, path: "short.xlsx" });
      expect(String(whole.note ?? ""), action).not.toMatch(/Only the first/);
    }
  });

  it("adds no rows to it, because the rest would be lost", async () => {
    const ws = workspace();
    const file = path.join(ws, "long.xlsx");
    fs.writeFileSync(file, book(6));
    const before = fs.readFileSync(file);
    shortReader();
    const got = await kit("documents/spreadsheets").run(
      { action: "append_rows", root: ws, path: "long.xlsx", rows: [["z", 9]] },
      ctxOf(ws),
      rt.createRuntime?.(),
    );
    expect(got).toMatchObject({ ok: false, error: expect.stringContaining("lose the rest") });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it("is named in the Markdown and in a statement's answer", async () => {
    const ws = workspace();
    fs.writeFileSync(path.join(ws, "long.xlsx"), book(5001));
    const lines = Array.from({ length: 5001 }, (_, i) => `r${i},1`);
    fs.writeFileSync(path.join(ws, "long.csv"), ["Item,Qty", ...lines].join("\n"));
    fs.writeFileSync(path.join(ws, "short.csv"), "Item,Qty\na,1\n");
    const convert = (name: string) =>
      kit("documents/format-convert").run(
        { action: "to_markdown", path: name },
        ctxOf(ws),
        rt.createRuntime?.(),
      );
    for (const name of ["long.xlsx", "long.csv"])
      expect(await convert(name), name).toMatchObject({
        ok: true,
        truncated: true,
        note: expect.stringMatching(/Only the first 5,000 rows/),
      });
    const short = await convert("short.csv");
    expect(short).toMatchObject({ ok: true, truncated: false });
    expect(short.note).toBeUndefined();

    fs.writeFileSync(
      path.join(ws, "bank.xlsx"),
      xlsx.writeWorkbook([
        {
          name: "Dec",
          rows: [
            ["Date", "Particulars", "Debit", "Credit"],
            ...[1, 2, 3, 4].map((day) => [`2026-12-0${day}`, "Tea", 10, ""]),
          ],
        },
      ]),
    );
    shortReader();
    const seen = await kit("productivity/money-desk").run(
      { action: "import_preview", path: "bank.xlsx" },
      { ...ctxOf(ws), services: {} },
    );
    expect(seen).toMatchObject({ ok: true, count: 2, spent: 20, truncated: true });
    expect(String(seen["answer"])).toMatch(/Only the first 3 rows of the file were read/);
  });
});

describe("the owner's own folders by name", () => {
  it("looks into the Downloads he allowed, not into a folder of that name in the FRIDAY folder", async () => {
    const ws = workspace();
    const home = workspace();
    const downloads = path.join(home, "Downloads");
    fs.mkdirSync(downloads);
    fs.writeFileSync(path.join(downloads, "Trip (2).jpg"), "x");
    const runtime = (
      require_(path.join(ROOT, "electron/toolkit-runtime.cjs")) as {
        createRuntime: () => unknown;
      }
    ).createRuntime();
    const ctx = {
      root: ws,
      runtime,
      deps: { runtime },
      folders: { workspace: ws, read: [downloads], write: [downloads], readOnly: [] },
    };
    const plan = await kit("filesystem/files").run(
      { action: "organize", root: ws, folder: "downloads", dryRun: true },
      ctx,
    );
    expect(plan).toMatchObject({ ok: true, dryRun: true, moved: [{ from: "Trip (2).jpg" }] });
    const names = await kit("filesystem/bulk-rename").run(
      { action: "preview", root: ws, folder: "downloads", rule: "clean_names" },
      ctx,
    );
    expect(names).toMatchObject({ ok: true });
    expect(JSON.stringify(names)).toContain("Trip (2).jpg");
    const big = await kit("filesystem/disk-analyzer").run(
      { action: "largest_files", root: ws, path: "downloads", minMB: 0 },
      ctx,
    );
    expect(JSON.stringify(big)).toContain("Trip (2).jpg");
    for (const [id, action, name] of [
      ["files", "organize", "folder"],
      ["bulk-rename", "from_exif", "folder"],
      ["disk-analyzer", "largest_files", "path"],
    ] as const) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(ROOT, "tools/filesystem", id, "tool.json"), "utf8"),
      );
      expect(manifest.actions[action].params.properties[name].description, id).toMatch(
        /\bDownloads, Documents, Desktop, Pictures, Videos and Music\b/,
      );
    }
  });
});
