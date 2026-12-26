/**
 * The skills of the marketplace: a built-in entry names something that really ships, and a real one installs, passes its
 * own check in the sandbox, gives the values worked out here by hand, and asks when a value is missing.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packsForTree } from "../../src/lib/friday/marketplace";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

// The skills answer in many shapes; the tests read them freely.
type Any = any;
const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const capabilities = require_("../../electron/capabilities.cjs") as Any;
const lifecycle = require_("../../electron/tool-lifecycle.cjs") as Any;
const runtime = require_("../../electron/skill-runtime.cjs") as Any;

const packs = packsForTree("skills");
const real = packs.filter((pack) => !pack.builtin);
let root = "";
const installed = new Map<string, Any>();
beforeAll(() => {
  root = makeTemp("market-skills-");
  for (const pack of real) {
    const done = capabilities.installPack({ appRoot: ROOT, workspaceRoot: root }, pack);
    expect(done.ok, `${pack.slug}: ${done.error}`).toBe(true);
    installed.set(pack.slug, lifecycle.loadPack(done.path, "skills", done.id));
  }
});
afterAll(() => removeTemp(root));

const run = async (slug: string, input: Record<string, unknown>) => {
  const done = await lifecycle.runPack({
    root,
    pack: installed.get(slug),
    calls: [{ name: "run", input, ctx: { action: "run" } }],
    timeoutMs: 30_000,
  });
  expect(done.ok, `${slug}: ${done.error}`).toBe(true);
  return done.result.results?.[0]?.value ?? done.result.value;
};

describe("built-in entries", () => {
  it("each names an item, and an action of it, that ships", () => {
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const lost = packs.flatMap((pack) => {
      if (!pack.builtin) return [];
      const [id, action] = pack.builtin.split("#");
      const item = items.find((one: Any) => one.id === id);
      const there = item && (!action || item.actions.some((one: Any) => one.name === action));
      return there ? [] : [`${pack.slug} → ${pack.builtin}`];
    });
    expect(lost).toEqual([]);
    for (const pack of packs)
      expect(Boolean(pack.builtin) !== Boolean(pack.code), pack.slug).toBe(true);
  });

  it("says the true tier of an action that writes or runs something", () => {
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    for (const pack of packs.filter((one) => one.builtin?.includes("#"))) {
      const [id, action] = pack.builtin!.split("#");
      const found = items
        .find((one: Any) => one.id === id)
        .actions.find((one: Any) => one.name === action);
      expect(pack.risk, pack.slug).toBe(found.risk);
    }
  });
});

describe("the skills it installs", () => {
  it("each passes its own examples, and has sentences in three scripts", async () => {
    expect(real.map((pack) => pack.slug).sort()).toEqual([
      "json.transform",
      "money.split",
      "text.translate-prep",
    ]);
    for (const [slug, pack] of installed) {
      const result = await runtime.checkPack(pack, { root });
      expect(
        result.checks.filter((check: Any) => !check.ok),
        slug,
      ).toEqual([]);
      expect(
        result.checks.some((check: Any) => /^Example/.test(check.name)),
        slug,
      ).toBe(true);
      const hindi = pack.manifest.phrases.filter((one: string) => /[\u0900-\u097f]/.test(one));
      expect(hindi.length, slug).toBeGreaterThanOrEqual(3);
      expect(pack.manifest.phrases.length - hindi.length, slug).toBeGreaterThanOrEqual(6);
      const empty = await run(slug, {});
      expect(empty, slug).toMatchObject({ ok: false });
      expect(empty.needsInput.length, slug).toBe(1);
    }
  }, 60_000);

  it("settles a trip to the paisa with the fewest payments", async () => {
    // 1500 between three is 500 each: Asha is 200 short, Kiran 500, Ravi 700 ahead.
    const trip = await run("money.split", {
      prompt: "Ravi paid 1,200 for the hotel, Asha 300, Kiran paid nothing",
    });
    expect(trip.transfers).toEqual([
      { from: "Kiran", to: "Ravi", amount: 500 },
      { from: "Asha", to: "Ravi", amount: 200 },
    ]);
    // 100 between three does not divide: the shares still add up to 100.
    const dinner = await run("money.split", { prompt: "split 100 among Ravi, Asha and Kiran" });
    expect(dinner.shares.map((one: Any) => one.share)).toEqual([33.34, 33.33, 33.33]);
    const bill = await run("money.split", { prompt: "dinner bill 2400 split between Ravi, Asha" });
    expect(bill.shares.map((one: Any) => one.share)).toEqual([1200, 1200]);
    const hindi = await run("money.split", { prompt: "रवि ने 600 दिए, आशा ने 0 दिए" });
    expect(hindi.transfers).toEqual([{ from: "आशा", to: "रवि", amount: 300 }]);
    const odd = await run("money.split", {
      payments: [
        { person: "A", amount: 100 },
        { person: "B", amount: 0 },
        { person: "C", amount: 0 },
      ],
    });
    expect(odd.people.reduce((sum: number, one: Any) => sum + one.balance * 100, 0)).toBeCloseTo(0);
    expect(
      await run("money.split", {
        payments: [
          { person: "A", amount: "many" },
          { person: "B", amount: 1 },
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(await run("money.split", { payments: [{ person: "A", amount: 50 }] })).toMatchObject({
      ok: false,
      needsInput: ["people"],
    });
  }, 60_000);

  it("picks nested fields and names the rows that lack one", async () => {
    const done = await run("json.transform", {
      data: [{ a: { b: [7, 8] } }, { a: null }],
      map: { second: "a.b.1" },
    });
    expect(done).toMatchObject({
      rows: [{ second: 8 }, { second: null }],
      missing: [{ place: "a.b.1", rows: 1, first: 2 }],
    });
    expect((await run("json.transform", { data: "{oops", map: { a: "b" } })).error).toMatch(/JSON/);
    expect(await run("json.transform", { data: "{}" })).toMatchObject({ needsInput: ["map"] });
  }, 60_000);

  it("cuts a text without losing a word, and never through a sentence that fits", async () => {
    const text = `${"यह एक वाक्य है। ".repeat(6)}\n\n${"word ".repeat(40)}end.`;
    const done = await run("text.translate-prep", { text, maxChars: 50 });
    const squeeze = (value: string) => value.replace(/\s+/g, " ").trim();
    expect(squeeze(done.segments.map((one: Any) => one.text).join(" "))).toBe(squeeze(text));
    expect(Math.max(...done.segments.map((one: Any) => one.text.length))).toBeLessThanOrEqual(50);
    for (const one of done.segments.filter((part: Any) => part.paragraph === 1))
      expect(one.text).toMatch(/।$/);
    expect(await run("text.translate-prep", { text: "x", maxChars: 3 })).toMatchObject({
      ok: false,
    });
  }, 60_000);
});
