/**
 * The older toolkits as the owner uses them: Files, Web Research, Browser Pilot, Text Toolkit, Calculator & Time, Data
 * Toolkit, Git & Code, Archives, Charts, Spreadsheets and Media, with Hindi digits, Indian numbers and dates, files in
 * Windows encodings, addresses that lead home, and files that are already there. Everything runs on temp folders.
 */
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
// A toolkit answer is free-form JSON; the assertions below pin its shape.
type Result = any;
type Kit = { run: (input: Record<string, unknown>, ctx?: unknown) => Promise<Result> };
const kit = (id: string) => require_(path.join(ROOT, "tools", id, "index.cjs")) as Kit;
const { createRuntime } = require_("../../electron/toolkit-runtime.cjs");
const { locate, decodeText, encodeText } = require_("../../electron/workspace-file.cjs");

const temps: string[] = [];
function workspace(files: Record<string, string | Buffer> = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-older-")));
  temps.push(dir);
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
const read = (root: string, name: string) => fs.readFileSync(path.join(root, name), "utf8");
const utf16 = (text: string) => Buffer.from(`\uFEFF${text}`, "utf16le");

describe("workspace-file", () => {
  it("reads every encoding Windows writes and writes the same one back", () => {
    for (const [encoding, bytes] of [
      ["utf8", Buffer.from("नमस्ते café", "utf8")],
      ["utf8-bom", Buffer.from("\uFEFFनमस्ते café", "utf8")],
      ["utf16le", utf16("नमस्ते café")],
      ["utf16be", utf16("नमस्ते café").swap16()],
    ] as const) {
      expect(decodeText(bytes)).toEqual({ text: "नमस्ते café", encoding });
      expect(encodeText("नमस्ते café", encoding).equals(bytes), encoding).toBe(true);
    }
    const old = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80]);
    expect(decodeText(old)).toEqual({ text: "café €", encoding: "ansi" });
    expect(encodeText("café €", "ansi").equals(old)).toBe(true);
    expect(encodeText("नमस्ते", "ansi")).toBeNull();
    expect(decodeText(Buffer.from([1, 0, 2, 0, 0]))).toBeNull();
  });

  it("refuses files with keys and links that lead out", () => {
    const root = workspace({ ".env": "API_KEY=x", ".ssh/id_rsa": "x", "notes.txt": "x" });
    expect(locate(root, "notes.txt")).toMatchObject({ ok: true, relative: "notes.txt" });
    expect(locate(root, "new/later.txt")).toMatchObject({ ok: true });
    expect(locate(root, ".env")).toMatchObject({ ok: false, refused: true });
    expect(locate(root, ".ssh/id_rsa")).toMatchObject({ ok: false, refused: true });
    expect(locate(root, ".env", { keys: true })).toMatchObject({ ok: true });
    expect(locate(root, "../x").ok).toBe(false);
    const outside = workspace({ "secret.txt": "x" });
    try {
      fs.symlinkSync(outside, path.join(root, "link"), "junction");
    } catch {
      return; // no right to make a link here
    }
    expect(locate(root, "link/secret.txt")).toMatchObject({ ok: false });
  });
});

describe("Files", () => {
  const files = kit("filesystem/files");

  it("never shows what a file with keys holds, by reading, searching or replacing", async () => {
    const root = workspace({ "app/.env": "API_KEY=abc123", "app/readme.txt": "say abc123" });
    const call = (action: string, input: Record<string, unknown>) =>
      files.run({ action, root, ...input });
    expect(await call("read", { path: "app/.env" })).toMatchObject({ ok: false, refused: true });
    expect(await call("text_stats", { path: "app/.env" })).toMatchObject({ ok: false });
    expect(
      await call("replace", { path: "app/.env", find: "a", replace: "b", dryRun: false }),
    ).toMatchObject({ ok: false });
    const found = await call("search", { folder: ".", query: "abc123" });
    expect(found.hits.map((hit: Result) => hit.path)).toEqual(["app/readme.txt"]);
  });

  it("finds a file by its name, reads UTF-16 and long files, and says when it cut one", async () => {
    const root = workspace({
      "budget.xlsx": Buffer.from([80, 75, 0, 0]),
      "notes.txt": "x\nthe budget is due\n",
      "wide.txt": utf16("hello दुनिया\r\nदो\r\n"),
      "marked.json": '\uFEFF{"a":1}',
      "long.json": `[${"1,".repeat(120_000)}1]`,
      "deep.txt": `${"x\n".repeat(600_000)}needle`,
    });
    const call = (action: string, input: Record<string, unknown>) =>
      files.run({ action, root, ...input });
    expect((await call("search", { folder: ".", query: "Budget" })).hits).toEqual([
      { path: "budget.xlsx", match: "name", text: "budget.xlsx" },
      { path: "notes.txt", line: 2, text: "the budget is due" },
    ]);
    expect((await call("search", { folder: ".", query: "needle" })).hits).toHaveLength(1);
    expect((await call("search", { folder: ".", query: "दुनिया" })).hits[0].path).toBe("wide.txt");
    expect((await call("read", { path: "wide.txt" })).text).toBe("hello दुनिया\r\nदो\r\n");
    expect(await call("text_stats", { path: "wide.txt" })).toMatchObject({ ok: true, lines: 2 });
    expect(await call("read", { path: "marked.json", format: "json" })).toMatchObject({
      json: { a: 1 },
    });
    expect((await call("read", { path: "long.json", format: "json" })).json).toHaveLength(120_001);
    expect(await call("read", { path: "long.json", maxChars: 5 })).toMatchObject({
      text: "[1,1,",
      truncated: true,
    });
  });

  it("replaces text in the file's own encoding and line ends, with a copy of the old file", async () => {
    const old = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a, 0x61, 0x0d, 0x0a]); // café, a
    const root = workspace({ "ansi.txt": old });
    const call = (input: Record<string, unknown>) =>
      files.run({ action: "replace", root, path: "ansi.txt", ...input });
    expect(await call({ find: "a", replace: "b", dryRun: true })).toMatchObject({
      dryRun: true,
      replacements: 2,
    });
    expect(fs.readFileSync(path.join(root, "ansi.txt")).equals(old)).toBe(true);
    expect(await call({ find: "a", replace: "नया" })).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(root, "ansi.txt")).equals(old)).toBe(true);
    const done = await call({ find: "é\na", replace: "é\nb" });
    expect(done).toMatchObject({ ok: true, dryRun: false, replacements: 1 });
    expect(fs.readFileSync(path.join(root, "ansi.txt")).toString("latin1")).toBe("café\r\nb\r\n");
    expect(fs.readFileSync(path.join(root, done.backup)).equals(old)).toBe(true);
    expect(await call({ find: "nowhere", replace: "x" })).toMatchObject({
      ok: true,
      replacements: 0,
    });
  });

  it("sorts a folder of the workspace and never writes over a file", async () => {
    const root = workspace({
      "in/a.txt": "new",
      "in/b.jpg": "b",
      "in/documents/a.txt": "old",
      "top.txt": "x",
    });
    const call = (input: Record<string, unknown>) =>
      files.run({ action: "organize", root, ...input });
    expect(await call({ folder: "in", dryRun: true })).toMatchObject({ ok: true, dryRun: true });
    expect(read(root, "in/a.txt")).toBe("new");
    const blocked = await call({ folder: "in" });
    expect(blocked).toMatchObject({ ok: false });
    expect(blocked.error).toContain("already exists");
    expect(read(root, "in/documents/a.txt")).toBe("old");
    expect(read(root, "in/b.jpg")).toBe("b");
    fs.renameSync(path.join(root, "in/a.txt"), path.join(root, "in/c.txt"));
    expect(await call({ folder: "in" })).toMatchObject({ ok: true, dryRun: false });
    expect(read(root, "in/documents/c.txt")).toBe("new");
    expect(fs.existsSync(path.join(root, "in/images/b.jpg"))).toBe(true);
    // Not a folder of someone else, and not FRIDAY's own top folder.
    const outside = workspace({ "z.txt": "z" });
    expect((await call({ folder: outside })).ok).toBe(false);
    expect(fs.existsSync(path.join(outside, "z.txt"))).toBe(true);
    expect((await call({ folder: "." })).ok).toBe(false);
    expect(read(root, "top.txt")).toBe("x");
  });

  it("compares only files that could be copies", async () => {
    const root = workspace({ "a.txt": "same", "b/c.txt": "same", e1: "", e2: "", "d.txt": "diff" });
    const got = await files.run({ action: "find_duplicates", root, folder: "." });
    expect(got.duplicates.map((row: Result) => row.files)).toEqual([["a.txt", "b/c.txt"]]);
  });
});

describe("Web Research and Browser Pilot", () => {
  const page = async (body: (url: string) => Promise<void>) => {
    let asked = 0;
    const server = http.createServer((_req, res) => {
      asked += 1;
      res.end("the router's page");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    try {
      await body(`http://127.0.0.1:${typeof address === "object" ? address?.port : 0}/`);
    } finally {
      await new Promise((done) => server.close(done));
    }
    return asked;
  };

  it("never reads a page of this PC or the home network", async () => {
    const root = workspace();
    const asked = await page(async (url) => {
      for (const [id, action] of [
        ["browser/web", "preview"],
        ["browser/web", "extract_text"],
        ["browser/web", "extract_links"],
        ["browser/web", "download"],
        ["browser/browser-pilot", "open"],
        ["browser/browser-pilot", "live_open"],
        ["browser/browser-pilot", "screenshot"],
      ] as const) {
        const got = await kit(id).run({ action, url, root });
        expect(got.ok, `${id}#${action}`).toBe(false);
        expect(got.error, `${id}#${action}`).toMatch(/local network/);
        expect(JSON.stringify(got)).not.toContain("router's page");
      }
    });
    expect(asked).toBe(0);
    for (const url of ["file:///C:/Users/a/x.txt", "http://192.168.1.1/", "http://[::1]/"])
      expect((await kit("browser/browser-pilot").run({ action: "screenshot", url })).ok).toBe(
        false,
      );
  });

  it("does not hand on a page that redirected home, and completes an address without a scheme", async () => {
    const { readPublic, address } = require_("../../tools/browser/web/lib/public-page.cjs");
    const runtime = createRuntime({ lookup: async () => [{ address: "93.184.216.34" }] });
    expect(address("example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(address("http://example.com")).toBe("http://example.com");
    expect(address("file:///etc/passwd")).toBe("file:///etc/passwd");
    const home = await readPublic("example.com", { runtime }, async () => ({
      ok: true,
      url: "http://192.168.1.1/admin",
      text: "admin",
    }));
    expect(home).toMatchObject({ ok: false, blocked: true });
    expect(home.text).toBeUndefined();
    const fine = await readPublic("example.com", { runtime }, async (target: string) => ({
      ok: true,
      url: target,
      text: "hello",
    }));
    expect(fine).toMatchObject({ ok: true, url: "https://example.com", text: "hello" });
  });
});

describe("Calculator & Time", () => {
  const calc = kit("math/calc-time");
  const date = (op: string, text: string, more = {}) =>
    calc.run({ action: "date", op, text, ...more });

  it("adds numbers as India writes them", async () => {
    const sum = async (text: string) =>
      (await calc.run({ action: "calc", op: "sum", text })).sum as number;
    expect(await sum("₹1,500 and ₹2,500")).toBe(4000);
    expect(await sum("1,00,000 50,000")).toBe(150000);
    expect(await sum("१२ और ८")).toBe(20);
    expect(await sum("0.1, 0.2")).toBe(0.3);
    expect(await sum("1, 2, 3")).toBe(6);
    expect(await sum("10,20,30")).toBe(60);
    expect(await sum("[1.5, 2]")).toBe(3.5);
    expect(await calc.run({ action: "calc", op: "sum", text: "nothing" })).toMatchObject({
      ok: false,
    });
  });

  it("rounds half away from zero, with the text and the number agreeing", async () => {
    for (const [value, places, want, text] of [
      [-2.5, 0, -3, "-3"],
      [1.45, 1, 1.5, "1.5"],
      [1.005, 2, 1.01, "1.01"],
      [2, 2, 2, "2.00"],
      [1e21, 2, 1e21, (1e21).toFixed(2)],
    ] as const)
      expect(await calc.run({ action: "calc", op: "round", value, places })).toMatchObject({
        value: want,
        text,
      });
  });

  it("reads a date day first and never moves it", async () => {
    for (const [text, day, weekday] of [
      ["5/1/2027", "2027-01-05", "Tuesday"],
      ["31-12-2026", "2026-12-31", "Thursday"],
      ["2 jan 2027", "2027-01-02", "Saturday"],
      ["५ जनवरी 2027", "2027-01-05", "Tuesday"],
      ["2026-09-06", "2026-09-06", "Sunday"],
    ] as const)
      expect(await date("weekday", text), text).toMatchObject({ day, weekday });
    expect(await date("add_days", "2 jan 2027", { days: 30 })).toMatchObject({
      day: "2027-02-01",
      iso: "2027-02-01T00:00:00.000Z",
    });
    expect((await date("parse", "2026-09-06T10:30:00Z")).iso).toBe("2026-09-06T10:30:00.000Z");
    for (const bad of ["2026-02-30", "last monday", "call shop no 12", "every day"])
      expect(await date("parse", bad), bad).toMatchObject({ ok: false });
    const { readDate } = require_("../../tools/math/calc-time/lib/read-date.cjs");
    const now = new Date(2026, 11, 25, 13).getTime();
    expect(readDate("kal", now)).toMatchObject({ day: "2026-12-26" });
    expect(readDate("5 January", now)).toMatchObject({ day: "2027-01-05" });
  });

  it("tells the local time, not only UTC", async () => {
    const now = await calc.run({ action: "now" });
    expect(now.local).toBeTruthy();
    expect(now.timeZone).toBeTruthy();
  });
});

describe("Math", () => {
  const { evaluate } = require_("../../tools/math/math-units/lib/expr.cjs");
  it("reads percent, digits and words the way people write them", () => {
    for (const [text, value] of [
      ["15% of 2000", 300],
      ["2000 + 18%", 2360],
      ["2000 - 10% - 5%", 1710],
      ["10% + 5%", 0.15],
      ["100 + 50% * 2", 101],
      ["50% * 80", 40],
      ["10 % 4", 2],
      ["1,50,000*2", 300000],
      ["max(100,200)", 200],
      ["max(1,500, 7)", 500],
      ["pow(2,100) / pow(2,99)", 2],
      ["१२+३", 15],
      ["12 x 4", 48],
      ["10 lakh + 2 crore", 21000000],
      ["₹500 * 2", 1000],
    ] as const)
      expect(evaluate(text), text).toBeCloseTo(value, 9);
    for (const bad of ["1,5", "of 5", "lakh", "3 of 4", "constructor"])
      expect(() => evaluate(bad), bad).toThrow();
  });
});

describe("Text Toolkit", () => {
  const text = kit("text/text-toolkit");
  const call = (action: string, input: Record<string, unknown>) => text.run({ action, ...input });

  it("decodes honestly", async () => {
    const decode = (value: string, codec: string) => call("decode", { text: value, codec });
    expect(await decode("not base64!!", "base64")).toMatchObject({ ok: false });
    expect(await decode("/9j/4AAQ", "base64")).toMatchObject({ ok: false });
    expect(await decode("4KSo4KSuCg", "base64")).toMatchObject({ ok: true, text: "नम\n" });
    expect((await decode("&amp;lt; &#8377;500 &#x20B9; &copy; &what;", "html")).text).toBe(
      "&lt; ₹500 ₹ © &what;",
    );
    expect((await decode("%E0%A", "url")).error).toContain("%20");
    const quoted = await call("encode", { text: `<a b='c'>`, codec: "html" });
    expect((await decode(quoted.text, "html")).text).toBe(`<a b='c'>`);
  });

  it("pulls out whole numbers and whole addresses", async () => {
    expect(
      (await call("extract", { kind: "numbers", text: "₹1,50,000 on 2026-12-25, 10-20, at -5" }))
        .values,
    ).toEqual([150000, 2026, 12, 25, 10, 20, -5]);
    expect(
      (
        await call("extract", {
          kind: "urls",
          text: "https://a.org/Pen_(tool) (see https://b.com/x) https://c.com/हिंदी।",
        })
      ).urls,
    ).toEqual(["https://a.org/Pen_(tool)", "https://b.com/x", "https://c.com/हिंदी"]);
  });

  it("keeps lines, code and lists when it takes the marks out", async () => {
    const markdown =
      "# Title\r\n\r\nA *one* and __two__ and snake_case_name.\n\n- item\n- [x] done\n\n```js\nlet x = 1;\n```\n![logo](a.png)\n-5 degrees";
    expect((await call("strip", { kind: "markdown", text: markdown })).text).toBe(
      "Title\n\nA one and two and snake_case_name.\n\nitem\ndone\n\nlet x = 1;\nlogo\n-5 degrees",
    );
    expect(await call("lines", { op: "sort", text: "b\na\n" })).toMatchObject({
      text: "a\nb\n",
      count: 2,
    });
    expect(await call("count", { text: "a\nb\n" })).toMatchObject({ lines: 2 });
  });

  it("fills only what was given, and parses only what is there", async () => {
    expect(
      await call("template", {
        text: "hi {{constructor}} {{user.name}} {{नाम}}",
        values: { user: { name: "Asha" }, नाम: "रवि" },
      }),
    ).toMatchObject({ text: "hi {{constructor}} Asha रवि", missing: ["constructor"] });
    expect(
      (await call("query_parse", { text: "https://x.com/?a=1&toString=2&a=3#top" })).values,
    ).toEqual({ a: ["1", "3"], toString: "2" });
    expect((await call("query_parse", { text: "https://x.com/page" })).values).toEqual({});
  });
});

describe("Data Toolkit", () => {
  const data = kit("data/data-toolkit");
  it("reads paths with brackets and only what the JSON holds", async () => {
    const get = (path_: string) =>
      data.run({ action: "json", op: "get", text: '{"items":[{"t":null}],"n":1}', path: path_ });
    expect(await get("items[0].t")).toMatchObject({ found: true, value: null });
    expect(await get("items.0")).toMatchObject({ found: true });
    expect(await get("constructor.name")).toMatchObject({ found: false });
    expect(await get("n.toFixed")).toMatchObject({ found: false });
  });
  it("keeps commas in TSV cells, refuses to merge lists, and says when rows are missing", async () => {
    expect(
      (await data.run({ action: "tsv_preview", text: "name\tcity, state\nA\tJaipur, RJ\n" })).rows,
    ).toEqual([{ name: "A", "city, state": "Jaipur, RJ" }]);
    expect((await data.run({ action: "json_merge", base: "[1]", patch: "[2]" })).ok).toBe(false);
    expect(
      await data.run({ action: "ndjson_preview", text: '{"i":1}\n{"i":2}\n', limit: 1 }),
    ).toMatchObject({ count: 1, truncated: true });
    const whole = await data.run({ action: "ndjson_preview", text: '{"i":1}\n', limit: 1 });
    expect(whole.truncated).toBeUndefined();
  });
  it("opens a JSON file with a mark", async () => {
    const root = workspace({ "a.json": '\uFEFF{"a":1}', "b.json": "{a:1}" });
    expect(await data.run({ action: "json_file", root, path: "a.json" })).toMatchObject({
      value: { a: 1 },
    });
    expect((await data.run({ action: "json_file", root, path: "b.json" })).error).toContain(
      "b.json is not valid JSON",
    );
  });
});

describe.skipIf(!hasCommand("git"))("Git & Code", () => {
  const git = kit("developer/git-code");
  const READS = ["status", "diff", "log", "show", "branches", "remotes", "stashes"];

  it("never reports git's complaint as a stash, a remote or a success", async () => {
    const root = workspace();
    // A temp folder inside a checkout would find that repository instead.
    process.env["GIT_CEILING_DIRECTORIES"] = path.dirname(root);
    try {
      for (const action of [...READS, "changelog_draft"]) {
        const got = await git.run({ action, root });
        expect(got.ok, action).toBe(false);
        expect(got.error, action).toMatch(/not a Git repository/);
      }
    } finally {
      delete process.env["GIT_CEILING_DIRECTORIES"];
    }
  });

  it("shows Hindi file names, and runs no program a repository names", async () => {
    const root = workspace({ "नोट.txt": "एक\n" });
    const run = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], {
        cwd: root,
        stdio: "pipe",
      });
    run("init", "-q");
    expect((await git.run({ action: "log", root })).error).toMatch(/no commits yet/);
    expect((await git.run({ action: "status", root })).dirty).toEqual(["?? नोट.txt"]);
    run("add", ".");
    run("commit", "-q", "-m", "one");
    fs.writeFileSync(path.join(root, "नोट.txt"), "दो\n");
    const ran = path.join(root, "ran.txt").replace(/\\/g, "/");
    run("config", "diff.external", `sh -c "echo ran > '${ran}'" --`);
    run("config", "core.fsmonitor", `sh -c "echo ran > '${ran}'" --`);
    for (const action of READS) expect((await git.run({ action, root })).ok, action).toBe(true);
    expect((await git.run({ action: "diff", root })).output).toContain("+दो");
    expect(fs.existsSync(ran)).toBe(false);
    expect((await git.run({ action: "show", root, rev: "nope" })).error).toMatch(/no such commit/);
  });
});

describe("Archives, Dev Runner and Network Doctor", () => {
  it("say what is missing in words", async () => {
    const root = workspace({ "a.csv": "a,b\n1,2\n", "in/x.txt": "x" });
    const archives = kit("filesystem/archives");
    for (const archive of ["nope.zip", "in"]) {
      const got = await archives.run({ action: "extract", root, archive, dest: "out" });
      expect(got.error).toBe(`There is no archive ${archive}.`);
    }
    expect((await archives.run({ action: "list", root, archive: "a.csv" })).error).toMatch(
      /not a zip, tar or tar\.gz/,
    );
    expect((await kit("developer/dev-runner").run({ action: "npm_scripts", root })).error).toBe(
      "There is no package.json in the FRIDAY folder, so it has no npm scripts.",
    );
  });

  it("reads no variable that holds a password in an address", async () => {
    process.env["FRIDAY_TEST_DB"] = "postgres://owner:hidden@db.example/x";
    try {
      const got = await kit("system/system-monitor").run({
        action: "env_var",
        name: "FRIDAY_TEST_DB",
      });
      expect(got).toMatchObject({ ok: false, refused: true });
      expect(JSON.stringify(got)).not.toContain("hidden");
    } finally {
      delete process.env["FRIDAY_TEST_DB"];
    }
  });

  it("asks before it says FRIDAY is online", async () => {
    const status = require_("../../electron/net-status.cjs");
    const real = { snapshot: status.snapshot, check: status.check };
    status.snapshot = () => ({ online: true, at: 0, checkedAt: 0, detail: "not checked yet" });
    status.check = async () => ({ online: false, checkedAt: 5, detail: "no route", changed: true });
    try {
      expect(await kit("network/network-doctor").run({ action: "snapshot" })).toEqual({
        ok: true,
        online: false,
        checkedAt: 5,
        detail: "no route",
      });
    } finally {
      Object.assign(status, real);
    }
  });
});

describe("Charts and Spreadsheets", () => {
  const money = 'Name,Amount\r\nAsha,"₹1,50,000"\r\nRavi,"Rs. 2,500"\r\nDev,(300)\r\nरीना,१००\r\n';
  const ctx = (root: string) => ({
    root,
    folders: { workspace: root, read: [], write: [], readOnly: [] },
  });

  it("read money and Hindi digits as numbers, and name the cell that is none", async () => {
    const root = workspace({ "m.csv": money, "bad.csv": "Name,Amount\nA,soon\n" });
    const sheet = kit("documents/spreadsheets");
    expect(
      await sheet.run({ action: "stats", root, path: "m.csv", column: "Amount" }, ctx(root)),
    ).toMatchObject({ numeric: 4, sum: 152300 });
    const charts = kit("data/charts");
    const chart = (file: string, out: string) =>
      charts.run(
        { action: "chart_from_csv", root, path: file, x: "Name", y: ["Amount"], kind: "bar", out },
        ctx(root),
      );
    expect(await chart("m.csv", "m.svg")).toMatchObject({ ok: true, points: 4 });
    expect((await chart("bad.csv", "b.svg")).error).toContain('"soon"');
  });

  it("read and extend a CSV in the old Windows encoding without spoiling its letters", async () => {
    const root = workspace({ "old.csv": Buffer.from("n,a\r\ncaf\xe9,1\r\n", "latin1") });
    const sheet = kit("documents/spreadsheets");
    const got = await sheet.run({ action: "read", root, path: "old.csv" }, ctx(root));
    expect(got.rows).toEqual([["café", "1"]]);
    const add = (rows: unknown[][]) =>
      sheet.run({ action: "append_rows", root, path: "old.csv", rows }, ctx(root));
    expect((await add([["चाय", 2]])).ok).toBe(false);
    expect((await add([["thé", 2]])).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "old.csv")).toString("latin1")).toBe(
      "n,a\r\ncaf\xe9,1\r\nth\xe9,2\r\n",
    );
  });
});

describe("Audio & Video Studio", () => {
  it("refuses a time it cannot read instead of cutting from the start", () => {
    const A = require_("../../tools/media/av-studio/lib/args.cjs");
    expect(() => A.trimArgs("in.mp4", "out.mp4", { start: "soon" })).toThrow(/could not read/);
    expect(() => A.trimArgs("in.mp4", "out.mp4", { start: 0, end: "x" })).toThrow(/could not read/);
    expect(A.parseTime("90:00")).toBe(5400);
    expect(A.parseTime("1:75:00")).toBeNull();
  });

  it.skipIf(!hasCommand("ffmpeg") || !hasCommand("ffprobe", ["-version"]))(
    "refuses a cut that begins after the end",
    async () => {
      const root = workspace();
      fs.copyFileSync(path.join(ROOT, "resources/samples/clip.mp4"), path.join(root, "clip.mp4"));
      const studio = kit("media/av-studio");
      const ctx = { root, folders: { workspace: root, read: [], write: [], readOnly: [] } };
      for (const input of [
        { action: "trim", start: "0:10", end: "0:40" },
        { action: "gif", start: "0:05" },
      ]) {
        const got = await studio.run({ root, path: "clip.mp4", ...input }, ctx);
        expect(got).toMatchObject({ ok: false });
        expect(got.error).toMatch(/2 s long/);
      }
      expect(fs.readdirSync(root)).toEqual(["clip.mp4"]);
    },
  );
});

describe("Code & File Search, Backup, Weather and Language", () => {
  const ctx = (root: string, more = {}) => ({
    root,
    folders: { workspace: root, read: [], write: [], readOnly: [] },
    ...more,
  });
  const plain = createRuntime({ which: async () => null });

  it.each([
    ["the built-in reader", () => plain],
    ["ripgrep when it is here", () => null],
  ])("replaces across files in the encoding each one has, with %s", async (_name, runtime) => {
    const root = workspace({
      "a.md": Buffer.from("caf\xe9 colour\r\n", "latin1"),
      "b.md": utf16("नमस्ते colour"),
    });
    const search = require_("../../tools/filesystem/code-search/index.cjs");
    const call = (input: Record<string, unknown>) =>
      search.run({ root, ...input }, ctx(root), runtime());
    const change = { action: "replace", pattern: "colour", glob: "*.MD" };
    expect((await call({ ...change, glob: "a.md", replacement: "रंग" })).ok).toBe(false);
    expect(fs.readFileSync(path.join(root, "a.md")).toString("latin1")).toBe("café colour\r\n");
    expect((await call({ ...change, replacement: "color" })).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "a.md")).toString("latin1")).toBe("café color\r\n");
    const wide = fs.readFileSync(path.join(root, "b.md"));
    if (!wide.equals(utf16("नमस्ते colour"))) expect(wide.equals(utf16("नमस्ते color"))).toBe(true);
  });

  it.each([
    ["the built-in reader", () => plain],
    ["the programs that are here", () => null],
  ])("finds names in any case, and by a word of the name, with %s", async (_name, runtime) => {
    const root = workspace({ "IMG_1.JPG": "x", "Report-final.pdf": "x", "notes.txt": "x" });
    const search = require_("../../tools/filesystem/code-search/index.cjs");
    const files = async (glob: string) =>
      (await search.run({ action: "files", root, glob }, ctx(root), runtime())).paths;
    expect(await files("*.jpg")).toEqual(["IMG_1.JPG"]);
    expect(await files("report")).toEqual(["Report-final.pdf"]);
    expect(await files("notes.txt")).toEqual(["notes.txt"]);
  });

  it("never mirrors a folder without files over one that has some", async () => {
    const root = workspace({ "dst/keep.txt": "keep" });
    fs.mkdirSync(path.join(root, "src/inner"), { recursive: true });
    const backup = require_("../../tools/filesystem/backup-sync/index.cjs");
    const mirror = () =>
      backup.run({ action: "mirror", root, source: "src", dest: "dst" }, ctx(root), plain);
    expect((await mirror()).error).toMatch(/would delete everything in dst/);
    expect(read(root, "dst/keep.txt")).toBe("keep");
    fs.writeFileSync(path.join(root, "src/new.txt"), "new");
    expect(await mirror()).toMatchObject({ ok: true, copied: 1, removed: 1 });
  });

  it("asks for a Hindi place in Hindi", async () => {
    const urls: string[] = [];
    const runtime = createRuntime({
      lookup: async () => [{ address: "93.184.216.34" }],
      fetch: async (url: string) => {
        urls.push(String(url));
        return new Response('{"results":[]}', { headers: { "content-type": "application/json" } });
      },
    });
    const weather = kit("knowledge/weather");
    const root = workspace();
    await weather.run({ action: "geocode", name: "जयपुर" }, ctx(root, { deps: { runtime } }));
    await weather.run({ action: "geocode", name: "Jaipur" }, ctx(root, { deps: { runtime } }));
    expect(urls.map((url) => new URL(url).searchParams.get("language"))).toEqual(["hi", "en"]);
  });

  it("does not judge Hindi by an English word list, or name the language of a number", async () => {
    const root = workspace();
    const words = kit("knowledge/knowledge");
    for (const action of ["spell", "synonyms"])
      expect(await words.run({ action, word: "पानी" }, ctx(root))).toMatchObject({ ok: false });
    expect(
      await kit("productivity/language-studio").run({ action: "detect_language", text: "123" }),
    ).toMatchObject({ ok: false });
  });

  it("reads an old Markdown file with its letters", async () => {
    const root = workspace({ "a.md": Buffer.from("caf\xe9", "latin1") });
    const convert = require_("../../tools/documents/format-convert/index.cjs");
    expect(
      await convert.run({ action: "to_markdown", root, path: "a.md" }, ctx(root), plain),
    ).toMatchObject({ ok: true, markdown: "café" });
  });
});

describe("the whole catalogue", () => {
  it("asks with words that name what will happen: every blank is an input the action has", () => {
    const wrong: string[] = [];
    const groups = fs.readdirSync(path.join(ROOT, "tools"), { withFileTypes: true });
    for (const { name: group } of groups.filter((entry) => entry.isDirectory()))
      for (const slug of fs.readdirSync(path.join(ROOT, "tools", group))) {
        const file = path.join(ROOT, "tools", group, slug, "tool.json");
        if (!fs.existsSync(file)) continue;
        for (const [name, action] of Object.entries<Result>(
          JSON.parse(fs.readFileSync(file, "utf8")).actions,
        ))
          for (const text of [action.approvalPrompt || "", ...(action.phrases || [])])
            for (const [, blank] of String(text).matchAll(/\{(\w+)\}/g))
              if (!action.params.properties[blank!]) wrong.push(`${slug}#${name}: ${text}`);
      }
    expect(wrong).toEqual([]);
  });
});
