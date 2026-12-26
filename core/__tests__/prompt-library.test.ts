/**
 * The prompt library in the Snippets toolkit, and the lists that ship: every prompt can really be filled, every pack
 * holds only what is really installed, files of other programs come in as this library's own, and a clipboard that
 * answers with a promise (as Electron's does) is waited for.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const REPO = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
type Any = any;
const { CATEGORIES, PROMPTS } = require_(
  "../../tools/productivity/snippets/lib/prompt-list.cjs",
) as {
  CATEGORIES: { key: string }[];
  PROMPTS: Any[];
};
const { create } = require_("../../tools/productivity/snippets/lib/snippets.cjs") as Any;
const { fieldsOf } = require_("../../tools/productivity/snippets/lib/template.cjs") as Any;

let root = "";
let board = "";
const kit = () =>
  create({
    root,
    now: () => 1_800_000_000_000,
    uuid: () => "id-1",
    clipboard: {
      readText: async () => board,
      writeText: async (text: string) => void (board = text),
    },
  });
const file = () => path.join(root, "memory", "snippets.private.json");
beforeEach(() => {
  root = makeTemp("friday-prompts-");
  board = "";
});
afterEach(() => removeTemp(root));

describe("the prompts that ship", () => {
  it("are about sixty, each with its word, its group and a name in three scripts", () => {
    expect(PROMPTS.length).toBeGreaterThanOrEqual(60);
    expect(new Set(PROMPTS.map((p) => p.keyword)).size).toBe(PROMPTS.length);
    const keys = new Set(CATEGORIES.map((c) => c.key));
    for (const prompt of PROMPTS) {
      expect(prompt.keyword, prompt.name).toMatch(/^[a-z][a-z-]+$/);
      expect(keys.has(prompt.category), prompt.keyword).toBe(true);
      expect(prompt.names[0], prompt.keyword).toMatch(/^[\x20-\x7e]+$/);
      expect(prompt.names[1], prompt.keyword).toMatch(/[\u0900-\u097f]/);
      expect(prompt.text.length, prompt.keyword).toBeGreaterThan(120);
      expect(fieldsOf(prompt.text).length, prompt.keyword).toBeLessThanOrEqual(6);
    }
    for (const { key } of CATEGORIES)
      expect(PROMPTS.filter((p) => p.category === key).length, key).toBeGreaterThanOrEqual(3);
  });

  it("can each be filled, and leave no open part", async () => {
    const { prompts } = kit();
    for (const prompt of PROMPTS) {
      const need = fieldsOf(prompt.text).filter((f: Any) => f.default === undefined);
      const bare = await prompts.fill({ id: prompt.id, hasText: true });
      expect(bare.ok, prompt.keyword).toBe(need.length === 0);
      const got = await prompts.fill({
        id: prompt.id,
        hasText: true,
        language: "hindi",
        fields: Object.fromEntries(need.map((f: Any) => [f.name, "X"])),
      });
      expect(got, prompt.keyword).toMatchObject({ ok: true });
      expect(got.text, prompt.keyword).not.toMatch(/[{}]/);
      expect(got.text).toMatch(/Answer in Hindi/);
    }
    // Filling writes nothing.
    expect(fs.existsSync(file())).toBe(false);
  });
});

describe("the toolkit's own actions", () => {
  it("list, find and fill the shipped ones for an agent or a workflow, and save his own", async () => {
    const own = kit();
    expect(await own.list({})).toMatchObject({ count: 0 });
    const study = await own.list({ kind: "prompt", tag: "study" });
    expect(study.count).toBe(PROMPTS.filter((p) => p.category === "study").length);
    expect((await own.find({ kind: "prompt", query: "tender" })).snippets[0].name).toBe(
      "Read a tender",
    );
    expect(await own.expand({ name: "payment-reminder" })).toMatchObject({
      ok: false,
      needsFields: ["customer", "amount", "due date"],
    });
    expect(
      await own.save({ kind: "prompt", name: "Weekly", text: "Weekly words for {field:team}." }),
    ).toMatchObject({ ok: true, answer: expect.stringMatching(/Saved the prompt/) });
    expect(own.prompts.library().prompts.find((p: Any) => p.name === "Weekly")).toMatchObject({
      kind: "prompt",
      keyword: "weekly",
      fields: [{ name: "team" }],
    });
    // His own of a name is meant before a shipped one.
    await own.save({ name: "Summary", text: "My own summary text." });
    expect(await own.expand({ name: "summary" })).toMatchObject({ text: "My own summary text." });
  });

  it("wait for a clipboard that answers later", async () => {
    const own = kit();
    board = "from the clipboard";
    await own.save({ name: "Paste", text: "Got: {clipboard}" });
    expect(await own.expand({ name: "Paste" })).toMatchObject({ text: "Got: from the clipboard" });
    expect(await own.copy({ name: "Paste" })).toMatchObject({ ok: true });
    expect(board).toBe("Got: from the clipboard");
  });
});

describe("his own prompts", () => {
  it("keep the words of chat free, take the next free word, and refuse a secret", () => {
    const { prompts } = kit();
    expect(prompts.save({ name: "Plan" })).toMatchObject({ ok: false });
    expect(prompts.save({ name: "A", keyword: "plan", text: "x y z" })).toMatchObject({
      ok: false,
    });
    expect(prompts.save({ name: "A", keyword: "/reply", text: "x y z" }).error).toMatch(
      /already used/,
    );
    expect(prompts.save({ name: "Reply", text: "Reply shortly." })).toMatchObject({
      keyword: "reply-2",
    });
    expect(prompts.save({ name: "साप्ताहिक मेल", text: "लिखो।" })).toMatchObject({
      keyword: "साप्ताहिक-मेल",
    });
    const secret = ["password", "hunter2!"].join(": ");
    expect(prompts.save({ name: "S", text: secret })).toMatchObject({ ok: false, refused: true });
    expect(fs.readFileSync(file(), "utf8")).not.toContain("hunter2");
  });

  it("a refused change leaves the prompt as it was", () => {
    const { prompts } = kit();
    const one = prompts.save({ name: "One", text: "First text." });
    prompts.save({ name: "Two", text: "Second text." });
    expect(prompts.save({ id: one.id, name: "Two", overwrite: true, text: "z" })).toMatchObject({
      ok: false,
      exists: true,
    });
    expect(prompts.save({ id: one.id, name: "One b", text: "" })).toMatchObject({ ok: false });
    expect(prompts.pick("One").row).toMatchObject({ id: one.id, text: "First text." });
  });

  it("come in from other programs' files, and go out in one that reads back", () => {
    const { prompts } = kit();
    const list = JSON.stringify([
      {
        command: "/standup",
        title: "Stand-up",
        content: "Words for {{team}} on {{CURRENT_DATE}}.",
      },
      { name: "Empty", text: "" },
    ]);
    expect(prompts.importText({ text: list, file: "list.json" })).toMatchObject({
      ok: true,
      added: 1,
      skipped: [{ name: "Empty" }],
    });
    expect(prompts.pick("standup").row.text).toBe("Words for {field:team} on {date}.");
    const md =
      "---\nname: release-note\ndescription: 'What is new'\n---\nWrite the notes of ${input:version}.\n";
    expect(prompts.importText({ text: md, file: "release-note.prompt.md" })).toMatchObject({
      added: 1,
    });
    expect(prompts.pick("release-note").row).toMatchObject({
      about: "What is new",
      text: "Write the notes of {field:version}.",
    });
    for (const junk of ["{ broken", "[]", "{}"])
      expect(prompts.importText({ text: junk, file: "x.json" }).ok, junk).toBe(false);

    const out = prompts.exportText();
    expect(out).toMatchObject({ ok: true, count: 2 });
    expect(prompts.importText({ text: out.text, file: "again.json" })).toMatchObject({ ok: false });
    expect(
      prompts.importText({ text: out.text, file: "again.json", overwrite: true }),
    ).toMatchObject({
      replaced: 2,
    });
    for (const { id } of prompts.library().prompts.filter((p: Any) => p.origin === "mine"))
      expect(prompts.remove(id).ok).toBe(true);
    expect(prompts.importText({ text: out.text, file: "again.json" })).toMatchObject({ added: 2 });
    expect(prompts.pick("standup").row).toMatchObject({ keyword: "standup", kind: "prompt" });
  });

  it("an older file without them is read as it is, and a damaged one is never replaced", () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const old = {
      version: 1,
      snippets: [{ id: "snip-1", name: "Address", text: "Main road" }],
      links: [],
    };
    fs.writeFileSync(file(), JSON.stringify(old));
    const { prompts } = kit();
    expect(prompts.library().prompts.find((p: Any) => p.id === "snip-1")).toMatchObject({
      kind: "text",
      origin: "mine",
    });
    expect(prompts.mark("friday/reply", { pinned: true })).toMatchObject({ ok: true });
    expect(prompts.library().prompts.find((p: Any) => p.id === "friday/reply").pinned).toBe(true);
    fs.rmSync(`${file()}.bak`, { force: true });
    fs.writeFileSync(file(), "{ broken");
    expect(() => prompts.save({ name: "New", text: "Text of it." })).toThrow(/cannot be read/);
    expect(fs.readFileSync(file(), "utf8")).toBe("{ broken");
  });
});

describe("the packs that ship", () => {
  it("hold only what is installed, of several kinds, and groups of prompts that exist", () => {
    const { PACKS } = require_("../../electron/capability-pack-list.cjs") as { PACKS: Any[] };
    const { items } = require_("../../electron/capabilities.cjs").list({
      appRoot: REPO,
      workspaceRoot: root,
    });
    const known = new Set(items.map((item: Any) => item.id));
    const groups = new Set(CATEGORIES.map((c) => c.key));
    expect(PACKS.map((pack) => pack.name)).toEqual([
      "Business and GST",
      "Developer",
      "Study",
      "Creator",
      "PC care",
      "Daily life",
      "Site and tender",
      "Travel",
    ]);
    for (const pack of PACKS) {
      expect(
        pack.items.filter((id: string) => !known.has(id)),
        pack.name,
      ).toEqual([]);
      expect(new Set(pack.items).size).toBe(pack.items.length);
      expect(new Set(pack.items.map((id: string) => id.split("/")[0])).size).toBeGreaterThanOrEqual(
        5,
      );
      expect(
        pack.prompts.every((key: string) => groups.has(key)),
        pack.name,
      ).toBe(true);
      // An action that ships off is his to turn on, never a pack's.
      expect(pack.items).not.toContain("tools/developer/shell");
      expect(pack.items).not.toContain("tools/automation/desktop-control");
    }
  }, 60_000);
});
