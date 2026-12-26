// @vitest-environment jsdom
/**
 * The shipped mini apps that work on files (Folder Studio, Backup Centre, Project Doctor, Data Workbench, Document Desk), each
 * action through the real handler, gate, sandbox and tools of FRIDAY on a throwaway workspace, with right, wrong and
 * missing input. The expected values are worked out here, not taken from the modules.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasManagedPython } from "./helpers/environment";
import { moduleBench, type ModuleBench } from "./helpers/module-bench";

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
const view = (answer: { views: { id: string }[] }, id: string) =>
  answer.views.find((one) => one.id === id) as never as {
    cells: string[][];
    tiles: { label: string; text: string }[];
    points: { label: string; value: number }[];
  };

describe("Folder Studio", () => {
  const id = "modules/system/folder-studio";
  it("adds a folder up, finds doubles and empty folders, and remembers the look", async () => {
    const run = await open(id);
    bench.write("shop/a.txt", "x".repeat(3000));
    bench.write("shop/old/b copy.txt", "x".repeat(3000));
    bench.write("shop/old/photo.jpg", "y".repeat(5000));
    fs.mkdirSync(bench.file("shop", "empty"));
    const seen = await run("scan", { folder: "shop" });
    expect(seen.value).toMatchObject({ bytes: 11_000, files: 3, folders: 2, emptyCount: 1 });
    expect(seen.value.kinds).toEqual([
      { kind: "Documents", files: 2, bytes: 6000 },
      { kind: "Photos", files: 1, bytes: 5000 },
    ]);
    expect(seen.value.topDirs).toEqual([{ dir: "old", files: 2, bytes: 8000 }]);
    expect(view(seen, "sum").tiles[0]).toMatchObject({ label: "Size", text: "10.7 KB" });
    bench.write("shop/new.txt", "z".repeat(500));
    expect((await run("scan", { folder: "shop" })).value.grown).toBe(500);
    const app = await bench.desk.friday.moduleReport(id);
    expect(app.data.scans.rows).toHaveLength(2);
    expect(app.views.find((one: { id: string }) => one.id === "seen").tiles[0].value).toBe(2);

    const doubles = await run("duplicates", { folder: "shop" });
    expect(doubles.value).toMatchObject({ groupCount: 1, extraCount: 1, wasted: 3000 });
    const empty = await run("find", { folder: "shop", kind: "empty folders" });
    expect(empty.value.found.map((one: { path: string }) => one.path)).toEqual(["empty"]);
    expect(bench.asked()).toEqual([]);
  });

  it("changes names only after a yes, and puts them back", async () => {
    const run = await open(id);
    bench.write("names/One Two.TXT", "1");
    bench.write("names/three.txt", "3");
    const rule = { folder: "names", change: "add text", prefix: "2026-", ext: "txt" };
    const look = await run("rename_look", rule);
    expect(look.value.changes).toContainEqual({ from: "three.txt", to: "2026-three.txt" });
    expect(bench.asked()).toEqual([]);
    expect(fs.readdirSync(bench.file("names")).sort()).toEqual(["One Two.TXT", "three.txt"]);
    expect((await run("rename", rule)).ok).toBe(true);
    expect(bench.asked()).toHaveLength(1);
    expect(fs.readdirSync(bench.file("names"))).toContain("2026-three.txt");
    expect((await run("undo_names")).ok).toBe(true);
    expect(fs.readdirSync(bench.file("names")).sort()).toEqual(["One Two.TXT", "three.txt"]);
    bench.desk.answer = () => 1;
    const refused = await run("rename", rule);
    bench.desk.answer = () => 0;
    expect(refused.ok).toBe(false);
    expect(fs.readdirSync(bench.file("names"))).toContain("three.txt");
    bench.asked();
  });

  it("says what is missing or wrong", async () => {
    const run = await open(id);
    expect(await run("scan")).toMatchObject({ ok: false, needsInput: ["folder"] });
    expect((await run("scan", { folder: "nowhere" })).error).toContain("not there");
    expect((await run("find", { folder: "shop", kind: "spaceships" })).ok).toBe(false);
    expect((await run("recycle_look", { paths: ["nope.txt"] })).error).toContain("nope.txt");
    expect((await run("rename_look", { folder: "names", change: "number them" })).error).toMatch(
      /new name/,
    );
  });

  it("finds broken text files", async () => {
    const run = await open(id);
    bench.write("text/mixed.md", "one\r\ntwo\n");
    bench.write("text/latin.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    bench.write("text/mark.csv", Buffer.from([0xef, 0xbb, 0xbf, 0x61]));
    bench.write("text/good.txt", "नमस्ते\n");
    const { value } = await run("text_check", { folder: "text" });
    expect(value).toMatchObject({ checked: 4, invalidCount: 1, mixedCount: 1, markCount: 1 });
  });
});

describe("Backup Centre", () => {
  const id = "modules/system/backup-centre";
  it("protects a folder, copies it, reads the copy back and brings it back elsewhere", async () => {
    const run = await open(id);
    bench.write("papers/a.txt", "one");
    bench.write("papers/sub/b.txt", "two");
    expect((await run("overview")).value).toMatchObject({ protected: 0, due: 0 });
    expect((await run("run")).error).toContain("Protect a folder");
    expect((await run("add", { source: "papers", dest: "papers/copy" })).error).toContain(
      "somewhere else",
    );
    expect((await run("add", { source: "papers", dest: "safe", name: "Papers" })).ok).toBe(true);
    const plan = await run("plan", { name: "papers" });
    expect(plan.value).toMatchObject({ toCopy: 2, bytes: 6 });
    expect(fs.existsSync(bench.file("safe"))).toBe(false);
    bench.asked();
    expect((await run("run")).value).toMatchObject({ copied: 2 });
    expect(bench.asked()).toHaveLength(1);
    expect(fs.readFileSync(bench.file("safe", "sub", "b.txt"), "utf8")).toBe("two");
    expect((await run("verify")).value).toMatchObject({ checked: 2, wrong: 0 });
    fs.writeFileSync(bench.file("safe", "a.txt"), "bad");
    const broken = await run("verify");
    expect(broken.value).toMatchObject({ matched: 1, wrong: 1 });
    expect((await run("overview")).value.folders[0].state).toBe("the copy is not complete");
    expect((await run("restore_look", { to: "papers/here" })).error).toContain("your own folder");
    expect((await run("restore", { to: "back" })).ok).toBe(true);
    expect(fs.readFileSync(bench.file("back", "sub", "b.txt"), "utf8")).toBe("two");
    expect((await run("run", { name: "photos" })).error).toContain("Papers");
  });

  it("seals a folder with the checksums any other program makes, and finds every change", async () => {
    const run = await open(id);
    const body = "sealed";
    bench.write("deeds/a.txt", body);
    bench.write("deeds/b.txt", "b");
    expect((await run("seal_check", { folder: "deeds" })).error).toContain("no seal");
    expect((await run("seal_look", { folder: "deeds" })).value.fileCount).toBe(2);
    expect(fs.existsSync(bench.file("deeds", ".friday-checksums.sha256"))).toBe(false);
    bench.asked();
    expect((await run("seal", { folder: "deeds" })).ok).toBe(true);
    expect(bench.asked()).toHaveLength(1);
    expect(fs.readFileSync(bench.file("deeds", ".friday-checksums.sha256"), "utf8")).toBe(
      ["a.txt", "b.txt"]
        .map(
          (name) =>
            `${createHash("sha256")
              .update(name === "a.txt" ? body : "b")
              .digest("hex")}  ${name}\n`,
        )
        .join(""),
    );
    bench.write("deeds/a.txt", "changed");
    fs.rmSync(bench.file("deeds", "b.txt"));
    bench.write("deeds/c.txt", "c");
    expect((await run("seal_check", { folder: "deeds" })).value).toMatchObject({
      changed: 1,
      missing: 1,
      added: 1,
      same: 0,
    });
  });

  it("keeps a journal in which a changed line shows", async () => {
    const run = await open(id);
    fs.mkdirSync(bench.file("log-book"));
    for (const line of ["Keys handed over", "चाबी वापस मिली"])
      expect((await run("journal_add", { folder: "log-book", line })).ok).toBe(true);
    expect((await run("journal_check", { folder: "log-book" })).value).toMatchObject({
      count: 2,
      good: true,
    });
    const file = bench.file("log-book", ".friday-hash-chain.ndjson");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("handed", "taken"));
    expect((await run("journal_check", { folder: "log-book" })).value.good).toBe(false);
    expect((await run("journal_add", { folder: "log-book", line: "x" })).ok).toBe(false);
  });
});

describe("Project Doctor", () => {
  const id = "modules/developer/project-doctor";
  it("scores a project, worst finding first, and reads each part", async () => {
    const run = await open(id);
    const p = (name: string, body: string) => bench.write(`app/${name}`, body);
    p("package.json", '{"name":"app","scripts":{"start":"node a.js","test":"vitest"}}');
    p(".env", "KEY=1\nEXTRA=2\n");
    p(".env.example", "KEY=\nMISSING=\n");
    p("Dockerfile", "FROM node:26\nEXPOSE 80 443\nUSER app\n");
    p(
      "pyproject.toml",
      '[project]\nname = "a"\ndependencies = ["requests>=2", "flask[async]==3.0"]\n',
    );
    p("src/a.test.ts", "// TODO: more cases\nconst todo = 1;\n");
    p("compose.yaml", 'services:\n  web:\n    image: nginx:1\n    ports:\n      - "8080:80"\n');
    p(
      "tsconfig.json",
      '{\n  // strict\n  "compilerOptions": { "strict": true, "paths": { "@/*": ["./src/*"] }, },\n}\n',
    );
    p(
      ".github/workflows/ci.yml",
      "name: CI\non:\n  push:\n    branches: [main]\n  pull_request:\n",
    );
    const { value } = await run("checkup", { folder: "app" });
    const lost = value.findings.reduce(
      (sum: number, one: { weight: number }) => sum + one.weight,
      0,
    );
    expect(value.score).toBe(100 - lost);
    expect(value.findings[0]).toMatchObject({ area: ".env", weight: 15 });
    expect(value.findings.map((one: { area: string }) => one.area)).toEqual(
      expect.arrayContaining(["README", "Licence", "Git"]),
    );
    expect(value.stack).toBe("Node, Python");
    expect(value.tests).toBe(1);
    const part = async (name: string) =>
      (await run("part", { folder: "app", part: name })).value.rows.map(
        (one: { name: string; value: unknown; note: string }) => [one.name, one.value, one.note],
      );
    expect(await part("Python packages")).toEqual([
      ["requests", ">=2", "pyproject.toml"],
      ["flask", "==3.0", "pyproject.toml"],
    ]);
    expect(await part("Docker Compose")).toEqual([["web", "nginx:1", "ports 8080:80"]]);
    expect(await part("GitHub workflows")).toEqual([
      ["ci.yml", "CI", "starts on push, pull_request"],
    ]);
    expect(await part("open notes")).toEqual([["src/a.test.ts:1", "TODO", "more cases"]]);
    expect(await part("env files")).toEqual(
      expect.arrayContaining([
        ["MISSING", "missing in .env", ""],
        ["EXTRA", "missing in the example", ""],
      ]),
    );
    // Names of settings only: a value of .env is never read out.
    expect(JSON.stringify(await part("env files"))).not.toContain("=1");
    expect((await part("Dockerfile"))[1]).toEqual(["runs as", "app", ""]);
    expect((await part("TypeScript settings"))[1]).toEqual(["short name @/*", "./src/*", ""]);
  });

  it("starts a new project after a yes, and says what is wrong", async () => {
    const run = await open(id);
    expect((await run("new_project", { name: "corner-shop", git: false })).ok).toBe(true);
    expect(bench.asked()).toHaveLength(1);
    expect(fs.existsSync(bench.file("projects", "corner-shop", "package.json"))).toBe(true);
    expect((await run("part", { part: "tests" })).error).toContain("which project");
    bench.write("broken/package.json", "{");
    expect((await run("part", { folder: "broken" })).error).toContain("cannot be read");
    expect((await run("checkup", { folder: "broken" })).value.findings[0].found).toContain(
      "package.json",
    );
    // No internet in this test: it is said, never read as "no flaw".
    bench.write(
      "locked/package-lock.json",
      '{"lockfileVersion":3,"packages":{"node_modules/a":{"version":"1.0.0"}}}',
    );
    expect(await run("flaws", { folder: "locked" })).toMatchObject({ ok: false, offline: true });
  });
});

describe("Data Workbench", () => {
  const id = "modules/developer/data-workbench";
  const SALES =
    'City;Amount;Day;password\nPune;"1,20,000";01/12/2026;abc\nGoa;50;05/12/2026;abc\nPune;30;03/01/2027;x\nPune;30;03/01/2027;x\n';
  it("reads an Indian CSV: rupees with commas, day first, doubles and hidden secrets", async () => {
    const run = await open(id);
    bench.write("sales.csv", SALES);
    const { value } = await run("open", { path: "sales.csv" });
    expect(value).toMatchObject({ rowCount: 4, columnCount: 4, doubles: 1, delimiter: ";" });
    expect(value.columns[1]).toMatchObject({ type: "number", sum: 120_110, largest: 120_000 });
    expect(value.columns[2]).toMatchObject({ smallest: "2026-12-01", largest: "2027-01-03" });
    expect(JSON.stringify(value)).not.toContain("abc");
    const groups = await run("group", { path: "sales.csv", by: "city", value: "amount" });
    expect(
      groups.value.groups.map((g: { group: string; result: number }) => [g.group, g.result]),
    ).toEqual([
      ["Pune", 120_060],
      ["Goa", 50],
    ]);
    const months = await run("group", { path: "sales.csv", by: "Day", value: "Amount" });
    expect(months.value.groups.map((g: { group: string }) => g.group)).toEqual([
      "2026-12",
      "2027-01",
    ]);
    const rows = await run("filter", {
      path: "sales.csv",
      column: "Day",
      is: "more than",
      value: "2026-12-31",
    });
    expect(rows.value.count).toBe(2);
    expect(
      (await run("filter", { path: "sales.csv", column: "Town", value: "x" })).error,
    ).toContain("City");
  });

  it.skipIf(!hasManagedPython("sqlite3"))("answers a question in SQL and only reads", async () => {
    const run = await open(id);
    bench.write("sales.csv", SALES);
    const sql = await run("ask", {
      path: "sales.csv",
      sql: "select count(*) as n from t",
      name: "How many",
    });
    expect(sql.value.sample).toEqual([{ n: 4 }]);
    expect((await run("ask", { path: "sales.csv", sql: "drop table t" })).ok).toBe(false);
    // A guessed table name is answered with the right one.
    expect((await run("ask", { path: "sales.csv", sql: "select * from data" })).error).toContain(
      "from t",
    );
  });

  it("opens every other kind it names as an outline, and calls a broken file broken", async () => {
    const run = await open(id);
    const outline = async (name: string, body: string | Buffer) => {
      bench.write(name, body);
      const answer = await run("open", { path: name });
      return answer.ok
        ? [answer.value.kind, ...answer.value.outline.map((one: { name: string }) => one.name)]
        : answer.error;
    };
    expect(await outline("a.json", '{"b":{"c":1},"token":"t-1"}')).toEqual([
      "JSON",
      "b",
      "b.c",
      "token",
    ]);
    expect(await outline("a.toml", "[tool]\nx = 1\n")).toEqual(["TOML", "tool", "tool.x"]);
    expect(await outline("a.yml", "a: 1\nb:\n  - c\n")).toEqual(["YAML", "a", "b"]);
    expect(await outline("a.ini", "[one]\nk = v\n")).toEqual(["Settings", "k"]);
    expect(
      await outline("a.md", "# One\n```\n# no\n```\n## Two [x](https://example.com/a)\n"),
    ).toEqual(["Markdown", "One", "Two [x](https://example.com/a)", "https://example.com/a"]);
    expect(
      await outline(
        "a.ics",
        "BEGIN:VEVENT\r\nSUMMARY:Tea\\, then talk\r\nDTSTART:20270105T100000\r\nEND:VEVENT\r\n",
      ),
    ).toEqual(["Calendar", "Tea, then talk"]);
    expect(await outline("a.log", "INFO up\nERROR disk full\n")).toEqual([
      "Log",
      "lines",
      "errors",
      "warnings",
      "information",
      "ERROR disk full",
    ]);
    expect(await outline("bad.json", "{")).toContain("broken");
    expect(await outline("bomb.xml", '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>')).toContain(
      "not opened",
    );
    expect(await outline("bad.zip", "no zip")).toContain("damaged");
  });

  it("compares tables by their first column, saves Excel and a chart after a yes", async () => {
    const run = await open(id);
    bench.write("old.csv", "id,v\n1,a\n2,b\n3,c\n");
    bench.write("new.csv", "id,v\n1,a\n2,x\n4,d\n");
    expect((await run("compare", { left: "old.csv", right: "new.csv" })).value).toMatchObject({
      added: 1,
      removed: 1,
      changed: 1,
    });
    bench.asked();
    const saved = await run("save", { path: "old.csv" });
    expect(bench.asked()).toHaveLength(1);
    expect(fs.existsSync(bench.file(...saved.value.file.split("/")))).toBe(true);
    const again = await run("open", { path: saved.value.file });
    expect(again.value).toMatchObject({ kind: "Excel", rowCount: 3, columnCount: 2 });
    const chart = await run("picture", { path: "sales.csv", by: "city", value: "amount" });
    expect(fs.readFileSync(path.resolve(bench.workspace, chart.value.file), "utf8")).toContain(
      "<svg",
    );
    bench.write("order.json", '{"b":1,"a":2}');
    expect((await run("json_look", { path: "order.json" })).value.changed).toBe(true);
    expect((await run("json_save", { path: "order.json" })).ok).toBe(true);
    expect(Object.keys(JSON.parse(fs.readFileSync(bench.file("order.json"), "utf8")))).toEqual([
      "a",
      "b",
    ]);
  });

  it("gathers links, styles and host names from a folder", async () => {
    const run = await open(id);
    bench.write("web/a.html", '<a href="https://example.com/x">x</a> https://example.com/x.');
    bench.write("web/a.css", ".btn:hover{width:.5em;background:url(a.png)} /* .no */ .card-1{}");
    bench.write("web/hosts", "127.0.0.1 localhost shop.local # .x\n");
    const names = async (what: string) =>
      (await run("gather", { folder: "web", what })).value.found.map(
        (one: { name: string }) => one.name,
      );
    expect(await names("links")).toEqual(["https://example.com/x"]);
    expect(await names("style names")).toEqual(["btn", "card-1"]);
    expect(await names("host names")).toEqual(["localhost", "shop.local"]);
  });
});

describe("Document Desk", () => {
  const id = "modules/automation/document-desk";
  it("makes a form photo of exactly the asked size, within both KB limits", async (context) => {
    const run = await open(id);
    fs.copyFileSync(
      path.resolve(__dirname, "../../modules/automation/document-desk/samples/face.png"),
      bench.file("face.png"),
    );
    const look = await run("form_photo_look", {
      path: "face.png",
      width: 3.5,
      height: 4.5,
      unit: "cm",
    });
    // The picture package belongs to FRIDAY's own Python, which a test machine may not have.
    if (!look.ok && /picture part/.test(look.error)) return context.skip();
    expect(look.value.to).toBe("413 × 531");
    const made = await run("form_photo", {
      path: "face.png",
      width: 200,
      height: 230,
      minKB: 20,
      maxKB: 50,
    });
    expect(bench.asked()).toHaveLength(1);
    const bytes = fs.readFileSync(bench.file(...made.value.file.split("/")));
    expect(bytes.length).toBeGreaterThanOrEqual(20 * 1024);
    expect(bytes.length).toBeLessThanOrEqual(50 * 1024);
    // The size as the JPEG itself says it, in its start-of-frame block.
    const frame = bytes.indexOf(Buffer.from([0xff, 0xc0]));
    expect([bytes.readUInt16BE(frame + 7), bytes.readUInt16BE(frame + 5)]).toEqual([200, 230]);
    const second = await run("form_photo", { path: "face.png", width: 200, height: 230 });
    expect(second.value.file).not.toBe(made.value.file);
    expect(
      (await run("form_photo", { path: "face.png", width: 5000, height: 5000, maxKB: 5 })).error,
    ).toContain("cannot be under 5 KB");
  });

  it("refuses the wrong files in plain words", async () => {
    const run = await open(id);
    bench.write("note.md", "# Note\n");
    expect((await run("join", { paths: ["note.md", "note.md"] })).error).toContain("no PDF");
    expect((await run("shrink", { path: "note.md" })).error).toContain("PDF or a picture");
    expect((await run("convert", { path: "note.md", to: "md" })).error).toContain("already");
    expect((await run("look", { path: "note.md" })).value.can).toHaveLength(3);
    expect(await run("read")).toMatchObject({ ok: false, needsInput: ["path"] });
    // No Pandoc here: the page gets what to install, not a made-up file.
    expect((await run("convert", { path: "note.md", to: "docx" })).needsInstall).toMatchObject({
      catalogId: "Pandoc",
    });
  });
});
