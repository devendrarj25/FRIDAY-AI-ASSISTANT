/**
 * The ten agents that go through folders (agents/core): each has a whole manifest and ships off, plan() and a dry run
 * only look, and what they find on a folder made for the test is what is in it. Removing, moving and copying are held
 * to their rules in agent-file-safety.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const ROOT = path.resolve(__dirname, "../..");
const CORE = path.join(ROOT, "agents", "core");
const require_ = createRequire(import.meta.url);
// Every agent answers its own shape; each test pins the fields it reads.
type Json = Record<string, any>;
type Agent = {
  plan: (input?: Json, ctx?: Json) => Promise<Json>;
  run: (input?: Json, ctx?: Json) => Promise<Json>;
};
const capabilities = require_("../../electron/capabilities.cjs") as {
  list: (roots: object) => { items: Json[] };
};
const agents = require_("../../electron/agents.cjs") as {
  plan: (roots: object, id: string, input: Json, ctx: Json) => Promise<Json>;
};
const { execFileSync } = require_("node:child_process") as typeof import("node:child_process");
const slugs = fs
  .readdirSync(CORE, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== "shared")
  .map((entry) => entry.name);
const load = (slug: string) => require_(path.join(CORE, slug, "index.cjs")) as Agent;
const DAY = 86_400_000;

let folder = "";
const put = (name: string, body: string | Buffer = name, daysOld = 0) => {
  const file = path.join(folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  if (daysOld) {
    const at = new Date(Date.now() - daysOld * DAY);
    fs.utimesSync(file, at, at);
  }
  return file;
};
const snapshot = () =>
  (fs.readdirSync(folder, { recursive: true }) as string[]).map(String).sort().join("\n");
beforeEach(() => void (folder = makeTemp("friday-agent-catalog-")));
afterEach(() => removeTemp(folder));

describe("the shipped file agents", () => {
  it("are ten, off, with a whole manifest and words in three scripts", () => {
    expect(slugs.sort()).toEqual([
      "downloads-cleanup",
      "duplicate-file-cleaner",
      "folder-backup-copier",
      "folder-growth-keeper",
      "folder-report",
      "junk-cleaner",
      "loose-file-sorter",
      "photo-year-sorter",
      "project-checkup",
      "safety-checkup",
    ]);
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    for (const slug of slugs) {
      const item = items.find((row) => row["id"] === `agents/core/${slug}`)!;
      expect(item, slug).toMatchObject({ tree: "agents", enabled: false, origin: "app" });
      expect(item["approvalPrompt"].length, slug).toBeGreaterThan(20);
      expect(item["phrases"].length, slug).toBeGreaterThanOrEqual(3);
      expect(item["phrases"].join(" "), slug).toMatch(/[\u0900-\u097f]/);
      expect(["safe", "write"], slug).toContain(item["risk"]);
    }
  });

  it("keeps agents/custom free for the owner", () => {
    // Git keeps nothing there, so in a fresh clone the folder is not even there.
    const at = path.join(ROOT, "agents", "custom");
    const custom = fs.existsSync(at) ? fs.readdirSync(at, { withFileTypes: true }) : [];
    expect(custom.filter((entry) => entry.isDirectory())).toEqual([]);
  });

  it("look without a change, refuse to act without the yes, and say when a folder is not there", async () => {
    put("a.pdf", "x", 400);
    put("b.pdf", "x", 400);
    put("old.tmp", "x", 400);
    put("IMG_20240131.jpg", "x", 400);
    fs.mkdirSync(path.join(folder, "empty"));
    const before = snapshot();
    for (const slug of slugs) {
      const seen = await load(slug).plan({ folder });
      expect(seen["ok"], `${slug}: ${String(seen["error"])}`).toBe(true);
      expect(seen["summary"], slug).toMatch(/\.$/);
      expect((await load(slug).run({ folder }))["dryRun"], slug).toBe(true);
      const unasked = await load(slug).run({ folder, dryRun: false });
      expect(unasked["dryRun"], slug).toBe(true);
      const gone = await load(slug).plan({ folder: path.join(folder, "gone") });
      expect(gone, slug).toMatchObject({ ok: false });
      expect(gone["error"], slug).toMatch(/no folder/i);
    }
    expect(snapshot()).toBe(before);
  });

  it("a report never waits for a yes, so an idle look files nothing", async () => {
    put("NIT tender 1.pdf");
    for (const slug of ["folder-report", "project-checkup", "safety-checkup"])
      expect((await load(slug).plan({ folder }))["actionable"], slug).toBe(false);
  });

  it("an old id runs the agent that took it over", async () => {
    const file = put("old.tmp", "x", 400);
    const seen = await agents.plan(
      { appRoot: ROOT, workspaceRoot: null },
      "agents/core/temp-file-cleanup",
      { folder },
      { allowDisabled: true },
    );
    expect(seen["ok"]).toBe(true);
    expect(seen["value"].candidates.map((row: Json) => row["path"])).toEqual([file]);
  });
});

describe("folder report", () => {
  const report = (input: Json = {}) => load("folder-report").plan({ folder, ...input });
  const group = (value: Json, name: string) =>
    value["groups"].find((row: Json) => row["name"] === name)?.count ?? 0;

  it("groups files by what they are for, and is not fooled by a word inside a word", async () => {
    for (const name of [
      "NIT tender 12.pdf",
      "BOQ site A.xlsx",
      "RA bill 03.pdf",
      "work-order-WO-12.pdf",
      "NDA Asha.docx",
      "GST invoice 7.pdf",
      "invoice 8.pdf",
      "plan Rev-B.dwg",
      "united notes.pdf",
      "IMG-20240101-WA0001.jpg",
      "ledger.sqlite",
      "dump.sql",
      "song.mp3",
      "clip.mp4",
      "setup.iso",
      "चालान बिल.pdf",
    ])
      put(name);
    const value = await report();
    const counts = {
      Tenders: 1,
      "BOQ and estimates": 1,
      "RA bills": 1,
      "Work orders": 1,
      Contracts: 1,
      "Invoices and bills": 4,
      "GST papers": 1,
      Drawings: 1,
      "WhatsApp pictures": 1,
      Databases: 1,
      "Database dumps": 1,
      "Music and sound": 1,
      Videos: 1,
      "Disk images": 1,
      PDFs: 7,
    };
    expect(
      Object.fromEntries(Object.keys(counts).map((name) => [name, group(value, name)])),
    ).toEqual(counts);
    expect(value["scanned"]).toBe(16);
  });

  it("names what needs care, with today given from outside", async () => {
    put("tender last date 05-01-2027.pdf");
    put("bill due 2027-01-20.pdf");
    put("Copy of report FINAL (2).docx");
    put("site.zip");
    put("signed.zip");
    put("signed.zip.sha256");
    put("backup/old.txt", "x", 400);
    const value = await report({ now: new Date(2027, 0, 15, 9).getTime() });
    const care = Object.fromEntries(
      value["care"].map((row: Json) => [row["title"], row["files"].map((f: Json) => f["name"])]),
    );
    expect(value["today"]).toBe("2027-01-15");
    expect(care["The day in the name is over"]).toEqual(["tender last date 05-01-2027.pdf"]);
    expect(care["Untidy names"]).toEqual(["Copy of report FINAL (2).docx"]);
    expect(care["Archives without a checksum beside them"]).toEqual(["site.zip"]);
    expect(care["Backup folders with nothing new"]).toEqual(["backup"]);
    const later = await report({ now: new Date(2027, 0, 25, 9).getTime() });
    expect(later["care"][0].count).toBe(2);
  });

  it("adds up only columns of numbers, and reads words, links and events", async () => {
    const amounts = [1500, 2400.5, 100000];
    put(
      "ledger.csv",
      `item,amount,invoice no,note\ncement,"1,500",11,paid\nsteel,2400.50,12,\nland,"₹1,00,000",13,due\n`,
    );
    put("mixed.csv", "name,value\na,12\nb,twelve\n");
    put("notes.md", "Visit https://example.com/tender and https://example.com/tender again");
    put(
      "meet.ics",
      "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20270120T090000Z\r\nSUMMARY:Site\r\n  visit\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20260101\r\nSUMMARY:Past\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
    );
    const value = await report({ now: new Date(2027, 0, 15).getTime() });
    expect(value["totals"]).toEqual([
      {
        file: "ledger.csv",
        columns: [{ column: "amount", total: amounts.reduce((sum, n) => sum + n, 0) }],
      },
    ]);
    expect(value["links"]).toEqual({ count: 1, first: ["https://example.com/tender"] });
    expect(value["events"]).toEqual([{ date: "2027-01-20", title: "Site visit" }]);
  });
});

describe("the other reports", () => {
  it.skipIf(!hasCommand("git"))(
    "project checkup names what is missing, never a value",
    async () => {
      const secret = ["sk", "live", "never-shown"].join("_");
      put("shop/package.json", JSON.stringify({ name: "shop", scripts: { start: "node ." } }));
      put("shop/.env", `API_KEY=${secret}\n`);
      put("shop/.env.example", "API_KEY=\nDB_URL=\n");
      put("shop/Dockerfile", "FROM node");
      put("shop/src/index.js", "// TODO: total\n// FIXME: tax\n");
      put("shop/src/big.js", Buffer.alloc(300 * 1024, 97));
      put("shop/node_modules/left/index.js", Buffer.alloc(2048));
      put("plain/readme.txt");
      execFileSync("git", ["init", "-q", "-b", "work", path.join(folder, "shop")], {
        windowsHide: true,
      });
      const value = await load("project-checkup").plan({ folder });
      expect(value["projects"]).toHaveLength(1);
      const [shop] = value["projects"];
      expect(shop).toMatchObject({ name: "shop", kind: "Node.js", branch: "work", todo: 2 });
      const problems = shop.problems.join("\n");
      for (const line of [
        /not in \.gitignore/,
        /no README/,
        /no licence/,
        /no lock file/,
        /\.dockerignore/,
        /\.env lacks DB_URL/,
        /1 very large source file: big\.js/,
        /no test script/,
        /not committed/,
      ])
        expect(problems).toMatch(line);
      expect(shop.heavy).toEqual([{ name: "node_modules", size: "2 KB" }]);
      expect(JSON.stringify(value)).not.toContain(secret);
      put("plain/more.txt");
      const none = await load("project-checkup").plan({ folder: path.join(folder, "plain") });
      expect(none["summary"]).toMatch(/^No software project/);
    },
  );

  it("safety checkup finds keys and disguised files by name, and never says what is in them", async () => {
    const inside = ["the", "secret", "itself"].join("-");
    put("Downloads/invoice.pdf.exe", "MZ");
    put("Downloads/setup.exe", "MZ");
    put("Downloads/id_rsa", inside);
    put("Downloads/passwords.txt", inside);
    put("Downloads/.env", `KEY=${inside}`);
    put("Downloads/.env.example", "KEY=");
    put("Downloads/run.bat", "x");
    put("Downloads/holiday.jpg", "x");
    put(".ssh/id_ed25519.pub", "ssh-ed25519 AAAA owner");
    put(
      ".config/google-chrome/Default/Extensions/abc/1.0/manifest.json",
      '{"name":"__MSG_app__","default_locale":"en"}',
    );
    put(
      ".config/google-chrome/Default/Extensions/abc/1.0/_locales/en/messages.json",
      '{"App":{"message":"Page reader"}}',
    );
    const value = await load("safety-checkup").plan({ home: folder });
    const found = Object.fromEntries(
      value["findings"].map((row: Json) => [
        row["title"],
        row["files"].map((file: string) => path.basename(file)),
      ]),
    );
    expect(found["Files that hide what they are"]).toEqual(["invoice.pdf.exe"]);
    expect(found["Private keys outside their folder"]).toEqual(["id_rsa"]);
    expect(found["Files that sound like passwords or keys"]).toEqual(["passwords.txt"]);
    expect(found[".env files with settings"]).toEqual([".env"]);
    expect(found["Scripts that run when opened"]).toEqual(["run.bat"]);
    expect(value["programs"]).toEqual({ count: 1, names: ["setup.exe"] });
    expect(value["publicKeys"]).toEqual([{ name: "id_ed25519.pub", kind: "ssh-ed25519" }]);
    if (process.platform !== "win32")
      expect(value["extensions"]).toMatchObject([{ browser: "Chrome", name: "Page reader" }]);
    expect(JSON.stringify(value)).not.toContain(inside);
  });
});

describe("the agents that change something", () => {
  it("junk cleaner says why each row is on the list and leaves the owner's files", async () => {
    put("old.tmp", "x", 40);
    put("new.tmp", "x");
    put("app.log.1", "x", 40);
    put("a.js.orig", "x", 40);
    put("report.pdf", "x", 400);
    put("lib/__pycache__/a.cpython-312.pyc", "12345");
    put("web/coverage/lcov.info", "123");
    put("coverage/my insurance.pdf", "mine", 400);
    put("empty.bin", "", 40);
    fs.mkdirSync(path.join(folder, "hollow"));
    const value = await load("junk-cleaner").plan({ folder, olderThanDays: 14 });
    const rows = Object.fromEntries(
      value["candidates"].map((row: Json) => [
        path.relative(folder, row["path"]).replace(/\\/g, "/"),
        row["reason"],
      ]),
    );
    expect(rows).toEqual({
      "old.tmp": "temporary file",
      "app.log.1": "old log",
      "a.js.orig": "merge leftover",
      "lib/__pycache__": "compiled Python folder",
      "web/coverage": "test coverage report folder",
      "empty.bin": "empty file",
      hollow: "empty folder",
    });
    expect(value["reclaimBytes"]).toBe(1 + 1 + 1 + 5 + 3);
  });

  it("photo year sorter takes the year from the name before the file's own day", async () => {
    put("IMG_20190704_1200.jpg");
    put("IMG-20210101-WA0001.jpg");
    const plain = put("beach.png", "x", 800);
    put("notes.txt");
    const value = await load("photo-year-sorter").plan({ folder });
    const year = String(fs.statSync(plain).mtime.getFullYear());
    expect(value["years"]).toEqual({ 2019: 1, 2021: 1, [year]: 1 });
  });

  it("the backup copier refuses to copy a folder into itself, or half of a large one", async () => {
    put("a.txt");
    const agent = load("folder-backup-copier");
    expect(await agent.plan({ folder, dest: path.join(folder, "copy") })).toMatchObject({
      ok: false,
    });
    for (let n = 0; n < 401; n += 1) put(`many/${n}.txt`, "x");
    const big = await agent.plan({ folder });
    expect(big["error"]).toMatch(/400 files/);
  });

  it("growth keeper compares with the figures it wrote down", async () => {
    put("a.txt", "12345");
    const agent = load("folder-growth-keeper");
    expect((await agent.plan({ folder }))["summary"]).toMatch(/no earlier figure/);
    const first = await agent.run({ folder, dryRun: false, approved: true });
    expect(first["wrote"]).toBe(path.join(folder, ".friday-folder-growth.json"));
    put("b.txt", "1234567");
    const next = await agent.plan({ folder });
    expect(next["change"]).toEqual({ files: 1, bytes: 7 });
    expect(next["summary"]).toMatch(/\+1 file, \+7 B/);
  });
});
