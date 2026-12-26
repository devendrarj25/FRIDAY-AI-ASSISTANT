/**
 * Collections of the Library on a real disk: read, asked, refreshed when a file changes, private marks kept, refused
 * places, undo, save and load; the shipped guide and the ready-made ones; the toolkit an agent or a workflow asks.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;
const mod = require("../../electron/library-collections.cjs") as Any;
const runtime = require("../../electron/toolkit-runtime.cjs") as Any;
const extract = require("../../electron/document-extract.cjs") as Any;
const firewall = require("../../electron/privacy-firewall.cjs") as Any;
const paths = require("../../electron/friday-paths.cjs") as Any;
const library = require("../../electron/library.cjs") as Any;
const kit = require("../../tools/knowledge/collections/index.cjs") as Any;
const { STARTERS } = require("../../electron/collection-starters.cjs") as Any;

let base = "";
let root = "";
let docs = "";
let clock = 1_800_000_000_000;
let halted = false;
let web: Record<string, Any> = {};
let read: string[] = [];
let store: Any;

const make = () =>
  mod.createCollections({
    root: () => root,
    now: () => clock,
    halted: () => halted,
    library,
    extract: (payload: Any) => {
      read.push(payload.filename);
      return extract.extractAsync(payload);
    },
    page: async (url: string) => web[url] ?? { ok: false, error: "The page did not answer." },
    checkRead: (place: string) =>
      runtime.resolveRead(
        { folders: { workspace: root, read: [place], write: [], readOnly: [] } },
        path.isAbsolute(place) ? place : path.join(docs, place),
      ),
    sensitivePath: runtime.isSensitivePath,
    looksPrivate: (text: string) => firewall.classify(text).level === "sensitive",
    ownFolders: async () => [docs],
    guide: path.resolve(__dirname, "../../electron/collections-guide"),
  });
const write = (name: string, text: string) => {
  const file = path.join(docs, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const later = () => (clock += 10_000);
const texts = (found: Any) => found.passages.map((row: Any) => row.text).join("\n");
// A number that has the form of a tax id, put together here so the file holds none.
const taxId = ["ABCDE", "1234", "F"].join("");

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-collections-"));
  root = path.join(base, "FRIDAY");
  docs = path.join(base, "papers");
  fs.mkdirSync(root);
  fs.mkdirSync(docs);
  paths.setRoot(root);
  halted = false;
  web = {};
  read = [];
  clock = 1_800_000_000_000;
  store = make();
});
afterEach(() => {
  paths.setRoot(null);
  fs.rmSync(base, { recursive: true, force: true });
});

describe("collections on disk", () => {
  it("answers from a folder with the name of the file, and reads a changed, new or deleted file before it answers", async () => {
    const bill = write(
      "oct/electricity.txt",
      "Electricity bill for October. Amount due 2340 rupees.",
    );
    write("washing.md", "Washing machine. The warranty is two years from May.");
    const { item } = await store.change("create", { name: "Home papers", sources: [docs] });
    const first = await store.search("how much is the electricity bill", { ids: [item.id] });
    expect(first.passages[0]).toMatchObject({
      title: "electricity.txt",
      where: bill,
      private: false,
    });
    expect(first.passages[0].text).toContain("2340");

    write(
      "oct/electricity.txt",
      "Electricity bill for October, corrected. Amount due 1999 rupees.",
    );
    const water = write("water.txt", "Water bill. Amount due 120 rupees.");
    later();
    read = [];
    expect(texts(await store.search("electricity bill amount", { ids: [item.id] }))).toContain(
      "1999",
    );
    // Only what changed was read again.
    expect(read.sort()).toEqual(["electricity.txt", "water.txt"]);

    fs.rmSync(water);
    later();
    expect(texts(await store.search("water bill", { ids: [item.id] }))).not.toContain("120");
  });

  it("keeps a private mark, and finds private details by itself", async () => {
    write("plan.txt", "The kitchen plan has a blue door.");
    write("id.txt", `The kitchen builder's tax id is ${taxId}.`);
    const { item } = await store.change("create", { name: "House", sources: [docs] });
    const found = await store.search("kitchen", { ids: [item.id] });
    const mark = Object.fromEntries(found.passages.map((row: Any) => [row.title, row.private]));
    expect(mark).toEqual({ "plan.txt": false, "id.txt": true });

    const open = await store.search("kitchen", { ids: [item.id], private: false });
    expect(open.passages.map((row: Any) => row.title)).toEqual(["plan.txt"]);
    expect(open.heldBack).toBe(1);

    await store.change("mark", { id: item.id, source: item.sources[0].id, private: true });
    const marked = await store.search("kitchen", { ids: [item.id], private: false });
    expect(marked.passages).toEqual([]);
    expect(store.list().items.find((row: Any) => row.id === item.id).keepsLocal).toBe(true);
    await store.change("mark", { id: item.id, source: item.sources[0].id, private: false });
    await store.change("update", { id: item.id, private: true });
    expect((await store.search("blue door", { ids: [item.id] })).passages[0].private).toBe(true);
  });

  it("refuses credential files, FRIDAY's own stores, a whole drive and what it cannot read, and says why", async () => {
    const env = write(".env", "X=1");
    const film = write("film.mp4", "x");
    fs.mkdirSync(path.join(root, "memory"));
    const { item, refused } = await store.change("create", {
      name: "Mixed",
      sources: [
        env,
        film,
        path.join(root, "memory"),
        root,
        path.parse(root).root,
        path.join(docs, "missing.txt"),
        "https://user:word@example.com/",
      ],
    });
    expect(item.sources).toEqual([]);
    expect(refused).toHaveLength(7);
    expect(refused.every((row: Any) => row.error.length > 10)).toBe(true);
    // A credential file inside an allowed folder is passed over.
    write("note.txt", "A plain note.");
    await store.change("add", { id: item.id, sources: [docs] });
    await store.refresh({ id: item.id });
    expect(store.list().items.find((row: Any) => row.id === item.id).files).toBe(1);
  });

  it("does not follow a link out of the folder the owner chose", async (test) => {
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "the outside word is lantern");
    write("inside.txt", "the inside word is harbour");
    try {
      fs.symlinkSync(outside, path.join(docs, "link"), "junction");
    } catch {
      test.skip();
    }
    const { item } = await store.change("create", { name: "Links", sources: [docs] });
    expect(texts(await store.search("word", { ids: [item.id] }))).toContain("harbour");
    expect(texts(await store.search("lantern outside word", { ids: [item.id] }))).not.toContain(
      "lantern",
    );
  });

  it("reads a web page, keeps the last words when it stops answering, and reads nothing while stopped", async () => {
    const url = "https://example.com/rajma";
    web[url] = {
      ok: true,
      contentType: "text/html; charset=utf-8",
      text: "<html><head><title>Rajma masala</title><script>var x='hidden words'</script></head><body><p>Soak the beans for eight hours, then cook them with onion and tomato.</p></body></html>",
    };
    const { item } = await store.change("create", { name: "Recipes", sources: [url] });
    const found = await store.search("how long to soak the beans", { ids: [item.id] });
    expect(found.passages[0]).toMatchObject({ title: "Rajma masala", where: url, kind: "web" });
    expect(texts(found)).not.toContain("hidden words");
    expect(store.list().items.find((row: Any) => row.id === item.id).sources[0].title).toBe(
      "Rajma masala",
    );

    delete web[url];
    const again = await store.refresh({ id: item.id });
    expect(again.failed[0].error).toBe("The page did not answer.");
    expect(texts(await store.search("soak beans", { ids: [item.id] }))).toContain("eight hours");

    halted = true;
    web[url] = { ok: true, contentType: "text/html", text: "<p>changed</p>" };
    expect((await store.refresh({ id: item.id })).failed[0].error).toContain("Stop everything");
  });

  it("reads a Library file from the Library, follows its next version, and says when it is gone", async () => {
    const kept = library.ingest({ name: "lease.txt", text: "The notice period is two months." });
    const { item } = await store.change("create", { name: "Contracts", sources: [kept.item.id] });
    expect(item.sources[0]).toMatchObject({ kind: "library", title: "lease.txt" });
    expect(texts(await store.search("notice period", { ids: [item.id] }))).toContain("two months");
    library.ingest({
      id: kept.item.id,
      name: "lease.txt",
      text: "The notice period is now three months.",
    });
    later();
    expect(texts(await store.search("notice period", { ids: [item.id] }))).toContain(
      "three months",
    );
    library.remove(kept.item.id);
    later();
    const gone = await store.search("notice period", { ids: [item.id] });
    expect(gone.problems[0].error).toBe("It is no longer in the Library.");
  });

  it("searches only what was given to the one who asks", async () => {
    write("a/one.txt", "The launch code word is marigold.");
    write("b/two.txt", "The launch code word is lantern.");
    const a = (await store.change("create", { name: "A", sources: [path.join(docs, "a")] })).item;
    const b = (await store.change("create", { name: "B", sources: [path.join(docs, "b")] })).item;
    await store.change("give", { id: a.id, to: { kind: "chat" } });
    await store.change("give", {
      id: b.id,
      to: { kind: "agent", id: "agents/system/x", name: "X" },
    });
    expect(texts(await store.search("launch code word", { given: [{ kind: "chat" }] }))).toBe(
      "The launch code word is marigold.",
    );
    expect(
      texts(
        await store.search("launch code word", {
          given: [{ kind: "agent", id: "agents/system/x" }],
        }),
      ),
    ).toBe("The launch code word is lantern.");
    await store.change("take", { id: a.id, to: { kind: "chat" } });
    expect(
      (await store.search("launch code word", { given: [{ kind: "chat" }] })).passages,
    ).toEqual([]);
  });

  it("removes with a way back, and deletes the words that were read when the copy is forgotten", async () => {
    write("a.txt", "The gate code is on the blue card.");
    const { item } = await store.change("create", { name: "Gate", sources: [docs] });
    await store.search("gate", { ids: [item.id] });
    const words = path.join(root, "library", "collections");
    expect(fs.readdirSync(words).some((name) => name.includes(item.sources[0].id))).toBe(true);
    await store.change("remove", { id: item.id });
    expect(store.list().items.some((row: Any) => row.id === item.id)).toBe(false);
    expect((await store.change("restore", { id: item.id })).item.name).toBe("Gate");
    await store.change("remove", { id: item.id });
    await store.change("forget", { id: item.id });
    expect(fs.readdirSync(words).some((name) => name.includes(item.sources[0].id))).toBe(false);
    expect((await store.change("restore", { id: item.id })).ok).toBe(false);
    expect(fs.existsSync(path.join(docs, "a.txt"))).toBe(true);
  });

  it("saves the sets without their words and loads them on another PC, keeping marks and saying what is missing", async () => {
    write("a.txt", "one");
    const { item } = await store.change("create", { name: "Trip", private: true, sources: [docs] });
    await store.change("give", { id: item.id, to: { kind: "chat" } });
    const { data } = store.exportAll();
    expect(JSON.stringify(data)).not.toContain('"one"');
    root = path.join(base, "OTHER");
    fs.mkdirSync(root);
    paths.setRoot(root);
    store = make();
    const moved = JSON.parse(JSON.stringify(data));
    moved.items[0].sources.push({ kind: "file", ref: path.join(docs, "gone.txt") });
    moved.items[0].sources.push({ kind: "file", ref: path.join(docs, ".env") });
    const out = await store.importAll(moved);
    expect(out).toMatchObject({ ok: true, added: ["Trip"], kept: [] });
    expect(out.lost).toHaveLength(1);
    const back = store.list().items.find((row: Any) => row.name === "Trip");
    expect(back).toMatchObject({ private: true, given: [{ kind: "chat", id: "" }], problems: 1 });
    expect((await store.importAll(moved)).kept).toEqual(["Trip"]);
    expect((await store.importAll({ kind: "something else" })).ok).toBe(false);
    // A file that is no backup of his own gives itself to nobody.
    moved.items[0].name = "From a friend";
    expect((await store.importAll(moved, { given: false })).added).toEqual(["From a friend"]);
    expect(store.list().items.find((row: Any) => row.name === "From a friend").given).toEqual([]);
  });

  it("loses no change when many are made at once, and survives a damaged file", async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, at) => store.change("create", { name: `Set ${at}` })),
    );
    expect(store.list().items.filter((row: Any) => !row.builtIn)).toHaveLength(12);
    expect((await store.change("create", { name: "set 3" })).error).toContain("already");
    fs.writeFileSync(path.join(root, "library", "collections.json"), "{ half");
    expect(store.list().items.length).toBeGreaterThan(5);
  });

  it("finds files for a ready-made collection by name only", async () => {
    write("GSTR3B_April.pdf", "%PDF");
    write("holiday.txt", "sea");
    const { item } = await store.change("create", { starter: "gst-business" });
    expect(item).toMatchObject({ name: "GST and business papers", private: true });
    read = [];
    const { found } = await store.suggest({ id: item.id });
    expect(found.map((row: Any) => row.name)).toEqual(["GSTR3B_April.pdf"]);
    expect(read).toEqual([]);
  });
});

describe("what comes with the app", () => {
  it("ships a guide that answers in English and Hinglish, and can be hidden and shown again", async () => {
    const guide = store.list().items.find((row: Any) => row.builtIn);
    expect(guide.name).toBe("FRIDAY guide");
    const keep = await store.search("how do I keep a file on this PC only", { ids: [guide.id] });
    expect(keep.passages[0].title).toBe("privacy.txt");
    const backup = await store.search("backup kaise lete hain", { ids: [guide.id] });
    expect(backup.passages[0].title).toBe("backup.txt");
    expect((await store.change("update", { id: guide.id, name: "Mine" })).ok).toBe(false);
    await store.change("give", { id: guide.id, to: { kind: "chat" } });
    expect(
      (await store.search("collection undo", { given: [{ kind: "chat" }] })).passages.length,
    ).toBeGreaterThan(0);
    await store.change("remove", { id: guide.id });
    expect(store.list()).toMatchObject({ guideHidden: true });
    await store.change("restore", { id: guide.id });
    expect(store.list().items.some((row: Any) => row.builtIn)).toBe(true);
  });

  it("has twelve ready-made collections, each complete", () => {
    expect(STARTERS).toHaveLength(12);
    for (const row of STARTERS) {
      expect(row.belongs.length, row.id).toBeGreaterThan(1);
      expect(row.questions.length, row.id).toBeGreaterThan(1);
      expect(row.find.split(" ").length, row.id).toBeGreaterThan(5);
    }
  });
});

describe("the Collections toolkit", () => {
  const ask = (action: string, params: Any = {}) =>
    kit.run({ action, ...params }, { deps: { collections: store } });

  it("lists, names sources and answers, and leaves private words out", async () => {
    write("notes.txt", "The site meeting is on Friday at the north gate.");
    write("id.txt", `The site owner has the tax id ${taxId}.`);
    await store.change("create", { name: "Site", sources: [docs] });
    expect((await ask("list")).collections.map((row: Any) => row.name)).toEqual([
      "Site",
      "FRIDAY guide",
    ]);
    const found = await ask("search", { question: "when is the site meeting", collection: "site" });
    expect(found.passages[0]).toMatchObject({ file: "notes.txt", collection: "Site" });
    const held = await ask("search", { question: "site owner tax id", collection: "site" });
    expect(JSON.stringify(held)).not.toContain(taxId);
    expect(held.heldBack).toBe(1);
    expect((await ask("sources", { collection: "Site" })).sources).toHaveLength(1);
    expect((await ask("search", { question: "x", collection: "Nothing" })).error).toContain(
      "no collection",
    );
    expect((await ask("erase")).ok).toBe(false);
  });
});
