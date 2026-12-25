/**
 * The data and developer toolkits (round 2, group B): Database Explorer, Charts & Diagrams, Regex Lab,
 * Generators & Codes, HTTP API Client and GitHub. Each runs its real code; the PC (programs, Python, the network,
 * FRIDAY's services) is a test double handed in as `ctx.runtime` / `ctx.services`, except where the real thing is
 * on this machine (the kernel's Python for the SQLite helper), which runs for real and skips visibly elsewhere.
 */
import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const TOOLS = path.join(ROOT, "tools");

type Result = {
  ok?: boolean;
  error?: string;
  backup?: unknown;
  restore?: unknown;
  rows?: unknown;
  count?: unknown;
  matches?: unknown;
  pattern?: unknown;
  private?: unknown;
  password?: unknown;
  passphrase?: unknown;
  entropyBits?: number;
  poolSize?: number;
  verdict?: unknown;
  normalTextAA?: unknown;
  risk?: unknown;
  value?: unknown;
  [key: string]: unknown;
};
type Toolkit = {
  run: (input: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<Result>;
  actions: string[];
};
const load = <T = Toolkit>(rel: string) => require_(path.join(TOOLS, rel)) as T;

const database = load("data/database/index.cjs");
const charts = load("data/charts/index.cjs");
const regexLab = load<Toolkit & { LIMIT_MS: number }>("data/regex-lab/index.cjs");
const generators = load("data/generators/index.cjs");
const http = load<
  Toolkit & { savedRisk: (r: Record<string, unknown>) => string; SECRET_IDS: string[] }
>("data/http-client/index.cjs");
const github = load("developer/github/index.cjs");
const { chartSvg } = load<{ chartSvg: (k: string, d: unknown, o?: object) => string }>(
  "data/charts/lib/svg-chart.cjs",
);
const dotLib = load<{
  quote: (v: string) => string;
  flowchartDot: (steps: unknown, dir?: string) => string;
  mindmapDot: (topic: string, children: unknown) => string;
  dotArgs: (format: string, out: string, layout?: string) => string[];
}>("data/charts/lib/dot.cjs");
const { explain } = load<{
  explain: (p: string) => { steps: { token: string; text: string }[]; groups: number };
}>("data/regex-lab/lib/explain.cjs");
const { LIBRARY } = load<{
  LIBRARY: Record<string, { pattern: string; flags: string; match: string[]; noMatch: string[] }>;
}>("data/regex-lab/lib/pattern-library.cjs");
const { encode } = load<{
  encode: (
    t: string,
    o?: object,
  ) => { version: number; mask: number; size: number; modules: boolean[][] };
}>("data/generators/lib/qr-encode.cjs");
const barcodeLib = load<{
  barcode: (kind: string, text: string) => { text: string; check: number; modules: string };
  eanCheckDigit: (digits: string) => number;
}>("data/generators/lib/barcode.cjs");
const guard = load<{
  isPrivateAddress: (ip: string) => boolean;
  checkUrl: (url: string, o?: { allowLocal?: boolean }) => { ok: boolean; error?: string };
  guardedLookup: (o: {
    allowLocal?: boolean;
    port?: number;
    resolver: (h: string, o: object, cb: (e: Error | null, a?: unknown) => void) => void;
  }) => (h: string, o: object, cb: (e: Error | null, a?: unknown, f?: number) => void) => void;
}>("data/http-client/lib/guard.cjs");
const { parseCurl } = load<{
  parseCurl: (c: string) => {
    request: { method?: unknown; [key: string]: unknown };
    warnings: string[];
  };
}>("data/http-client/lib/curl.cjs");
const parse = load<Record<string, (v: unknown, w?: unknown) => Record<string, unknown> | string>>(
  "developer/github/lib/parse.cjs",
);
const realRuntime = require_(path.join(ROOT, "electron/toolkit-runtime.cjs")) as {
  createRuntime: (deps: Record<string, unknown>) => Record<string, unknown>;
};
const manifest = (rel: string) =>
  JSON.parse(fs.readFileSync(path.join(TOOLS, rel, "tool.json"), "utf8")) as {
    actions: Record<
      string,
      { risk: string; default: string; sensitive: boolean; private?: boolean }
    >;
    requires?: { secrets?: string[] };
  };

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "friday-gb-"));
}

/** The real runtime (folder rules, output paths) with the PC parts replaced by doubles. */
function runtimeWith(deps: Record<string, unknown> = {}) {
  return realRuntime.createRuntime({ which: async () => null, ...deps });
}
const ctxFor = (workspace: string, extra: Record<string, unknown> = {}) => ({
  folders: { workspace, read: [], write: [], readOnly: [] },
  ...extra,
});

/** The kernel virtual environment's Python, when this checkout has one. */
const VENV_PYTHON = [
  path.join(ROOT, ".venv", "bin", "python"),
  path.join(ROOT, ".venv", "Scripts", "python.exe"),
  path.join(ROOT, "runtime", ".venv", "bin", "python"),
].find((file) => fs.existsSync(file));

describe("Database Explorer", () => {
  it.skipIf(!VENV_PYTHON)(
    "keeps reads read-only and copies the database before a write",
    async () => {
      const ws = tempDir();
      try {
        const runtime = runtimeWith({ pythonExe: VENV_PYTHON });
        const ctx = ctxFor(ws, { runtime });
        const run = (input: Record<string, unknown>) => database.run({ ...input, root: ws }, ctx);
        expect((await run({ action: "create", path: "shop.db" })).ok).toBe(true);
        const made = await run({
          action: "execute",
          path: "shop.db",
          sql: "CREATE TABLE orders(id INTEGER PRIMARY KEY, total REAL)",
        });
        expect(made.ok).toBe(true);
        expect(fs.existsSync(String(made.backup))).toBe(true);
        const write = await run({
          action: "execute",
          path: "shop.db",
          sql: "INSERT INTO orders(total) VALUES (5)",
        });
        expect(write).toMatchObject({ ok: true, changes: 1 });
        // The copy was taken before the change: it still has no rows.
        const before = await run({
          action: "query",
          path: path.relative(ws, String(write.backup)),
          sql: "SELECT COUNT(*) FROM orders",
        });
        expect((before.rows as unknown[][])[0]![0]).toBe(0);
        expect(String(write.restore)).toContain(String(write.backup));
        // Reads cannot write, attach or run two statements.
        const insert = await run({
          action: "query",
          path: "shop.db",
          sql: "INSERT INTO orders(total) VALUES (1)",
        });
        expect(insert.ok).toBe(false);
        expect(
          (await run({ action: "query", path: "shop.db", sql: "ATTACH 'x.db' AS x" })).ok,
        ).toBe(false);
        expect(
          (await run({ action: "query", path: "shop.db", sql: "SELECT 1; SELECT 2" })).error,
        ).toMatch(/one statement/);
        // Outside the granted folders is refused before Python runs.
        expect((await run({ action: "tables", path: "/etc/hosts" })).ok).toBe(false);
        // A CSV is a table t.
        fs.writeFileSync(path.join(ws, "rows.csv"), "name,qty\nalpha,1\nbeta,5\n");
        const csv = await run({
          action: "csv_query",
          csvPath: "rows.csv",
          sql: "SELECT name FROM t WHERE qty > 2",
        });
        expect(csv.rows).toEqual([["beta"]]);
        // An export never replaces a file silently.
        expect(
          (
            await run({
              action: "export_csv",
              path: "shop.db",
              sql: "SELECT * FROM orders",
              out: "o.csv",
            })
          ).ok,
        ).toBe(true);
        const again = await run({
          action: "export_csv",
          path: "shop.db",
          sql: "SELECT 1",
          out: "o.csv",
        });
        expect(again).toMatchObject({ ok: false, exists: true });
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    },
  );

  it("sends every operation to the fixed helper with paths already checked", async () => {
    const ws = tempDir();
    const calls: { script: string; payload: Record<string, unknown> }[] = [];
    const runtime = {
      ...runtimeWith(),
      runPython: async (script: string, payload: Record<string, unknown>) => {
        calls.push({ script, payload });
        return { ok: true };
      },
    };
    try {
      await database.run(
        { action: "execute", path: "a.db", sql: "DELETE FROM t", root: ws },
        ctxFor(ws, { runtime }),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]!.script).toBe(path.join(TOOLS, "data/database/py/sqlite_ro.py"));
      expect(calls[0]!.payload).toEqual({
        op: "execute",
        path: path.join(ws, "a.db"),
        sql: "DELETE FROM t",
      });
      const outside = await database.run(
        { action: "execute", path: "/etc/x.db", sql: "x", root: ws },
        ctxFor(ws, { runtime }),
      );
      expect(outside.ok).toBe(false);
      expect(calls).toHaveLength(1);
      // A probe (the Tools page check) plans the write without running it, and says a backup comes first.
      const probe = await database.run(
        { action: "execute", path: "a.db", sql: "x", root: ws, probe: true },
        ctxFor(ws, { runtime }),
      );
      expect(probe).toMatchObject({ ok: true, probe: true, backupFirst: true });
      expect(calls).toHaveLength(1);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("Charts & Diagrams", () => {
  const data = {
    labels: ["<script>alert(1)</script>", "B & C"],
    series: [{ name: 'S "1"', values: [3, 7] }],
  };

  it("draws a chart with axes and a legend, and escapes every label", () => {
    for (const kind of ["bar", "line", "area", "scatter", "pie"]) {
      const svg = chartSvg(
        kind,
        { ...data, series: [...data.series, { name: "two", values: [1, 2] }] },
        { title: "<b>T</b>" },
      );
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg).not.toMatch(/<script|<b>/);
      expect(svg).toContain("&lt;script&gt;");
      expect(svg).toContain("B &amp; C");
      // A pie draws the first series, one slice per label; the others draw every series with a legend.
      if (kind !== "pie") {
        expect(svg).toMatch(/<line /);
        expect(svg).toContain(">two</text>");
      } else expect(svg).toContain("B &amp; C: 7 (70.0%)");
    }
    expect(() => chartSvg("radar", data)).toThrow(/kind/);
    expect(() =>
      chartSvg("bar", { labels: ["a"], series: [{ name: "x", values: ["nope"] }] }),
    ).toThrow(/not a number/);
    expect(() =>
      chartSvg("line", { labels: ["a"], series: [{ name: "x", values: [null] }] }),
    ).toThrow(/nothing to draw/);
  });

  it("quotes DOT labels and passes the source on stdin, never as an argument", () => {
    expect(dotLib.quote('a"b\\c\nd')).toBe('"a\\"b\\\\c\\nd"');
    const flow = dotLib.flowchartDot([
      { id: "a", label: 'Start"; x [shape=none', next: ["b"] },
      { id: "b", label: "Done?" },
    ]);
    expect(flow).toContain('"a" [label="Start\\"; x [shape=none"]');
    expect(flow).toMatch(/"b" \[label="Done\?", shape=diamond/);
    expect(() => dotLib.flowchartDot([{ id: "a", next: ["zz"] }])).toThrow(/unknown step/);
    expect(dotLib.mindmapDot("Root", { A: { B: {} }, C: ["d"] })).toMatch(
      /n0 -- n1;[\s\S]*n1 -- n2;/,
    );
    expect(dotLib.dotArgs("svg", "/x/out.svg", "twopi")).toEqual([
      "-Tsvg",
      "-Ktwopi",
      "-o",
      "/x/out.svg",
    ]);
    expect(() => dotLib.dotArgs("exe", "/x")).toThrow();
  });

  it("refuses DOT that reads files, says how to get Graphviz, and saves SVG when ImageMagick is missing", async () => {
    const ws = tempDir();
    const ran: {
      bin: string;
      args: string[];
      input?: string | undefined;
      env?: Record<string, string | undefined> | undefined;
    }[] = [];
    try {
      const runtime = runtimeWith({ which: async () => null });
      const ctx = ctxFor(ws, { runtime });
      for (const source of [
        'digraph { a [image="C:/secret.png"] }',
        'digraph { a [label=<<IMG SRC="x"/>>] }',
        'graph { "shapefile" = "x" }',
        // DOT joins quoted strings with + and continues one over a backslash-newline: both are undone first.
        'digraph { a ["ima" + "ge"="C:/secret.png"] }',
        'digraph { a ["ima\\\nge"="C:/secret.png"] }',
      ]) {
        const refused = await charts.run({ action: "dot", source, out: "x.svg", root: ws }, ctx);
        expect(refused.ok, source).toBe(false);
        expect(refused.error).toMatch(/names a file/);
      }
      const noDot = await charts.run(
        { action: "dot", source: "digraph { a -> b }", out: "ab.svg", root: ws },
        ctx,
      );
      expect(noDot).toMatchObject({
        ok: false,
        needsInstall: { catalogId: "Graphviz", bin: "dot" },
      });
      expect(noDot.error).toMatch(/Install Manager/);
      const png = await charts.run(
        { action: "chart", kind: "bar", data, out: "c.png", root: ws },
        ctx,
      );
      expect(png).toMatchObject({
        ok: true,
        format: "svg",
        needsInstall: { catalogId: "ImageMagick" },
      });
      expect(fs.existsSync(path.join(ws, "c.svg"))).toBe(true);
      // With Graphviz there, the DOT text goes in on stdin and the output path is the checked one.
      const withDot = {
        ...runtimeWith({ which: async (bin: string) => (bin === "dot" ? "/usr/bin/dot" : null) }),
        runBin: async (
          bin: string,
          args: string[],
          opts: { input?: string; env?: Record<string, string | undefined> },
        ) => {
          ran.push({ bin, args, input: opts.input, env: opts.env });
          fs.writeFileSync(args[args.length - 1]!, "<svg/>");
          return { ok: true, code: 0, stdout: "", stderr: "" };
        },
      };
      const drawn = await charts.run(
        {
          action: "flowchart",
          steps: [{ id: "a", label: "Go", next: [] }],
          out: "f.svg",
          root: ws,
        },
        ctxFor(ws, { runtime: withDot }),
      );
      expect(drawn).toMatchObject({ ok: true, format: "svg" });
      expect(ran[0]!.bin).toBe("dot");
      expect(ran[0]!.args).toEqual(["-Tsvg", "-o", path.join(ws, "f.svg")]);
      expect(ran[0]!.input).toMatch(/^digraph flow/);
      // Graphviz's own switch is on too: with SERVER_NAME set and no GV_FILE_PATH it loads no image or shape file.
      expect(ran[0]!.env?.["SERVER_NAME"]).toBeTruthy();
      expect(ran[0]!.env && "GV_FILE_PATH" in ran[0]!.env).toBe(false);
      // A file that exists is never replaced, and nothing leaves the workspace.
      expect(
        (await charts.run({ action: "chart", kind: "bar", data, out: "c.svg", root: ws }, ctx))
          .error,
      ).toMatch(/already exists/);
      expect(
        (await charts.run({ action: "chart", kind: "bar", data, out: "/etc/c.svg", root: ws }, ctx))
          .ok,
      ).toBe(false);
      const preview = await charts.run({ action: "preview_svg", kind: "pie", data, root: ws }, ctx);
      expect(preview).toMatchObject({ ok: true, mimeType: "image/svg+xml" });
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("Regex Lab", () => {
  it("stops catastrophic backtracking within the hard limit", async () => {
    const started = Date.now();
    const result = await regexLab.run({
      action: "test",
      pattern: "(a+)+$",
      text: `${"a".repeat(40)}!`,
    });
    expect(result).toMatchObject({ ok: false, timedOut: true });
    expect(Date.now() - started).toBeLessThan(regexLab.LIMIT_MS + 3000);
  }, 15000);

  it("tests, matches, replaces and splits in the worker", async () => {
    expect(
      await regexLab.run({ action: "test", pattern: "(?<y>\\d{4})-(\\d{2})", text: "on 2026-12" }),
    ).toMatchObject({
      ok: true,
      matches: true,
      index: 3,
      groups: ["2026", "12"],
      named: { y: "2026" },
    });
    const all = await regexLab.run({
      action: "match_all",
      pattern: "\\d+",
      text: "1 22 333",
      limit: 2,
    });
    expect(all).toMatchObject({ ok: true, count: 3, truncated: true });
    expect((all.matches as unknown[]).length).toBe(2);
    expect(
      await regexLab.run({
        action: "replace",
        pattern: "(?<u>\\w+)@(\\w+)",
        flags: "g",
        text: "a@b c@d",
        replacement: "$<u> at $2 ($&) $$",
      }),
    ).toMatchObject({ ok: true, result: "a at b (a@b) $ c at d (c@d) $", replaced: 2 });
    expect(
      await regexLab.run({ action: "split", pattern: "[,;]\\s*", text: "a, b;c" }),
    ).toMatchObject({ parts: ["a", "b", "c"] });
    expect((await regexLab.run({ action: "test", pattern: "(", text: "x" })).error).toMatch(
      /does not compile/,
    );
    expect((await regexLab.run({ action: "test", pattern: "a", flags: "gg", text: "a" })).ok).toBe(
      false,
    );
    expect(await regexLab.run({ action: "escape", text: "a.b(c)" })).toMatchObject({
      escaped: "a\\.b\\(c\\)",
    });
  });

  it("explains groups, classes, quantifiers and anchors", () => {
    const result = explain("^(?<year>\\d{4})-[A-Z]+?(?:x|y)*$");
    const text = result.steps.map((step) => `${step.token} ${step.text}`).join("\n");
    expect(result.groups).toBe(1);
    expect(text).toMatch(/year/);
    expect(text).toMatch(/digit/i);
    expect(text).toMatch(/4/);
    expect(text).toMatch(/A-Z|one of/i);
    expect(text).toMatch(/lazy|as few/i);
    expect(text).toMatch(/does not capture/i);
    expect(text).toMatch(/OR/);
    expect(text).toMatch(/zero or more/i);
    expect(text).toMatch(/start/i);
    expect(text).toMatch(/end/i);
  });

  it("ships a library whose patterns pass their own fixtures", async () => {
    for (const [kind, entry] of Object.entries(LIBRARY)) {
      const re = new RegExp(entry.pattern, entry.flags);
      for (const good of entry.match) expect(re.test(good), `${kind} ${good}`).toBe(true);
      for (const bad of entry.noMatch) expect(re.test(bad), `${kind} ${bad}`).toBe(false);
      expect((await regexLab.run({ action: "build", kind })).pattern).toBe(entry.pattern);
    }
  });
});

describe("Generators & Codes", () => {
  const fmtBits = (m: boolean[][]) =>
    [
      ...[0, 1, 2, 3, 4, 5, 7, 8].map((c) => m[8]![c]),
      ...[7, 5, 4, 3, 2, 1, 0].map((r) => m[r]![8]),
    ]
      .map((b) => (b ? 1 : 0))
      .join("");
  const hash = (m: boolean[][]) =>
    crypto
      .createHash("sha256")
      .update(m.map((row) => row.map((b) => (b ? 1 : 0)).join("")).join("\n"))
      .digest("hex");

  it("encodes QR codes with the standard format bits and a fixed matrix", () => {
    // Format information strings from ISO/IEC 18004 Table C.1 (level and mask), read from the top-left copy.
    const cases: [string, string, number | null, number | null, string, number, number][] = [
      ["HELLO WORLD", "Q", 1, 6, "010111011011010", 21, 6],
      ["https://example.com", "M", 2, 2, "101111001111100", 25, 2],
      ["FRIDAY", "H", null, null, "000100000111011", 21, 7],
    ];
    for (const [text, ecc, version, mask, bits, size, chosen] of cases) {
      const code = encode(text, { ecc, version, mask });
      expect(code.size, text).toBe(size);
      expect(code.mask, text).toBe(chosen);
      expect(fmtBits(code.modules), text).toBe(bits);
    }
    // These matrices were decoded back to their text by an independent QR reader when they were pinned.
    expect(hash(encode("HELLO WORLD", { ecc: "Q", version: 1, mask: 6 }).modules)).toBe(
      "bbe23bb8e3905587b437c783a3548876887c4c30a4b9a3da93b78a3731a27699",
    );
    expect(hash(encode("https://example.com", { ecc: "M", version: 2, mask: 2 }).modules)).toBe(
      "74d9360c7e51b43c69bef31f279072356f072b3f482fcbe6e62084c8d5797624",
    );
    expect(encode("x".repeat(2953), { ecc: "L" }).version).toBe(40);
    expect(() => encode("x".repeat(2954), { ecc: "L" })).toThrow(/too long/);
  });

  it("computes and checks EAN and UPC check digits", () => {
    expect(barcodeLib.eanCheckDigit("590123412345")).toBe(7);
    expect(barcodeLib.barcode("ean13", "590123412345")).toMatchObject({
      text: "5901234123457",
      check: 7,
    });
    expect(barcodeLib.barcode("upca", "03600029145")).toMatchObject({
      text: "036000291452",
      check: 2,
    });
    expect(() => barcodeLib.barcode("ean13", "4006381333932")).toThrow(/check digit/);
    const code128 = barcodeLib.barcode("code128", "FRIDAY-123");
    expect(code128.modules).toMatch(/^11010010000/); // START B
    expect(code128.modules.endsWith("1100011101011")).toBe(true); // STOP
  });

  it("makes passwords of the asked length and sets, with an honest entropy figure", async () => {
    for (let i = 0; i < 20; i += 1) {
      const result = await generators.run({
        action: "password",
        length: 24,
        sets: { symbols: false },
        avoidAmbiguous: true,
      });
      expect(result.private).toBe(true);
      const value = String(result.password);
      expect(value).toHaveLength(24);
      expect(value).toMatch(/^[a-zA-Z0-9]+$/);
      expect(value).toMatch(/[a-z]/);
      expect(value).toMatch(/[A-Z]/);
      expect(value).toMatch(/\d/);
      expect(value).not.toMatch(/[Il1O0o]/);
      expect(result.entropyBits).toBeCloseTo(24 * Math.log2(Number(result.poolSize)), 0);
    }
    const phrase = await generators.run({ action: "passphrase", words: 5, separator: " " });
    expect(String(phrase.passphrase).split(" ")).toHaveLength(5);
    expect(phrase.entropyBits).toBeCloseTo(5 * Math.log2(7776), 0);
    expect((await generators.run({ action: "strength", password: "password" })).verdict).toMatch(
      /weak/,
    );
  });

  it("keeps passwords private: the run says so and the run log never holds the value", async () => {
    const m = manifest("data/generators");
    for (const name of ["password", "passphrase", "strength"]) {
      expect(m.actions[name]!.private, name).toBe(true);
      expect(m.actions[name]!.risk, name).toBe("safe");
    }
    const tools = require_(path.join(ROOT, "electron/tools.cjs")) as {
      invoke: (r: object, id: string, input: object, ctx?: object) => Promise<Result>;
      recordRun: (root: string, entry: object) => boolean;
    };
    const ws = tempDir();
    try {
      const entries: Record<string, unknown>[] = [];
      const ran = await tools.invoke(
        { appRoot: ROOT, workspaceRoot: ws },
        "tools/data/generators#password",
        { length: 16 },
        {
          onRun: (entry: Record<string, unknown>) => entries.push(entry),
        },
      );
      expect(ran.ok).toBe(true);
      expect(ran.private).toBe(true);
      const secret = String((ran.value as { password?: string }).password);
      expect(secret).toHaveLength(16);
      expect(entries).toHaveLength(1);
      expect(entries[0]!["private"]).toBe(true);
      expect(JSON.stringify(entries[0])).not.toContain(secret);
      tools.recordRun(ws, { ...entries[0], error: secret, ok: false });
      const log = fs.readFileSync(path.join(ws, "logs", "tool-runs.jsonl"), "utf8");
      expect(log).not.toContain(secret);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("writes real PNG and SVG codes, and refuses to overwrite", async () => {
    const ws = tempDir();
    try {
      const ctx = ctxFor(ws, { runtime: runtimeWith() });
      const png = await generators.run(
        { action: "qr", text: "hello", format: "png", out: "q.png", root: ws },
        ctx,
      );
      expect(png).toMatchObject({ ok: true, format: "png", version: 1 });
      expect(fs.readFileSync(path.join(ws, "q.png")).subarray(1, 4).toString()).toBe("PNG");
      expect(
        (
          await generators.run(
            { action: "qr", text: "x", format: "png", out: "q.png", root: ws },
            ctx,
          )
        ).error,
      ).toMatch(/already exists/);
      const bar = await generators.run(
        { action: "barcode", text: "590123412345", kind: "ean13", out: "b.svg", root: ws },
        ctx,
      );
      expect(bar).toMatchObject({ ok: true, text: "5901234123457" });
      expect(fs.readFileSync(path.join(ws, "b.svg"), "utf8")).toContain(">5901234123457</text>");
      expect(
        (await generators.run({ action: "color", input: "#777777", background: "#ffffff" }))
          .normalTextAA,
      ).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("HTTP API Client", () => {
  it("blocks this PC, the LAN, cloud metadata and FRIDAY's own ports", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::7f00:1",
      "fec0::1",
      "2002:7f00:1::",
      "2002:a00:1::",
      "64:ff9b::a00:1",
    ])
      expect(guard.isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111", "2002:808:808::"])
      expect(guard.isPrivateAddress(ip), ip).toBe(false);
    for (const url of [
      "http://127.0.0.1/",
      "http://localhost:3000/",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/",
      "http://printer.local/",
    ])
      expect(guard.checkUrl(url).ok, url).toBe(false);
    expect(guard.checkUrl("http://127.0.0.1:3000/", { allowLocal: true }).ok).toBe(true);
    expect(guard.checkUrl("http://localhost:8765/", { allowLocal: true }).ok).toBe(false);
    expect(guard.checkUrl("file:///etc/passwd").ok).toBe(false);
    expect(guard.checkUrl("https://user:pw@example.com/").ok).toBe(false);
    expect(guard.checkUrl("https://example.com/").ok).toBe(true);
  });

  it("ends a request that trickles past the time limit", async () => {
    const http = await import("node:http");
    const { send } = require_("../../tools/data/http-client/lib/http.cjs");
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      const tick = setInterval(() => res.write("x"), 100);
      res.on("close", () => clearInterval(tick));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const { port } = server.address() as { port: number };
      const started = Date.now();
      const answer = await send({
        url: `http://127.0.0.1:${port}/`,
        allowLocal: true,
        timeoutMs: 800,
      });
      expect(answer.ok).toBe(false);
      expect(answer.error).toMatch(/No answer within/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("checks the address that is really connected to (no DNS rebinding)", async () => {
    const lookup = guard.guardedLookup({
      resolver: (_host, _opts, cb) =>
        cb(null, [
          { address: "93.184.216.34", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ]),
    });
    const error = await new Promise<Error | null>((resolve) =>
      lookup("rebind.example", {}, (e) => resolve(e)),
    );
    expect(String(error)).toMatch(/local address/);
    const fine = guard.guardedLookup({
      resolver: (_h, _o, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
    });
    const address = await new Promise<unknown>((resolve) =>
      fine("example.com", {}, (_e, a) => resolve(a)),
    );
    expect(address).toBe("93.184.216.34");
  });

  it("reads local access from the owner's toolkit setting, never from the input", async () => {
    const asked: string[] = [];
    const services = {
      settings: { get: (key: string) => (asked.push(key), key === "httpAllowLocal") },
    };
    const allowed = await http.run(
      { action: "get", url: "http://127.0.0.1:9/", probe: true },
      { services },
    );
    expect(allowed).toMatchObject({ ok: true, probe: true });
    expect(asked).toContain("httpAllowLocal");
    const refused = await http.run(
      { action: "get", url: "http://127.0.0.1:9/", allowLocal: true, probe: true },
      {},
    );
    expect(refused).toMatchObject({ ok: false, blocked: true });
  });

  it("injects a stored key through FRIDAY and never sees or returns it", async () => {
    const SECRET = "sk-test-0123456789";
    const sent: { id: string; url: string; opts: Record<string, unknown> }[] = [];
    const services = {
      secrets: {
        fetch: async (id: string, url: string, opts: Record<string, unknown>) => {
          sent.push({ id, url, opts });
          // What main does: the header is added there, and the value is cut from whatever comes back.
          const echoed = `{"auth":"Bearer ${SECRET}"}`.split(SECRET).join("[secret]");
          return {
            ok: true,
            status: 200,
            url,
            headers: { "content-type": "application/json" },
            text: echoed,
          };
        },
      },
    };
    const result = await http.run(
      {
        action: "request",
        method: "POST",
        url: "https://api.example.com/v1/items",
        json: { a: 1 },
        secretHeader: { name: "Authorization", secretId: "http.key1" },
      },
      { services },
    );
    expect(result).toMatchObject({
      ok: true,
      status: 200,
      secretHeader: "Authorization",
      json: { auth: "Bearer [secret]" },
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(sent[0]).toMatchObject({ id: "http.key1", url: "https://api.example.com/v1/items" });
    expect(sent[0]!.opts).toMatchObject({
      method: "POST",
      header: "Authorization",
      prefix: "Bearer",
      body: '{"a":1}',
    });
    expect(JSON.stringify(sent[0]!.opts)).not.toContain(SECRET);
    // A key is never put in a plain header, never sent over http, and the safe get never carries one.
    const plain = await http.run(
      {
        action: "request",
        method: "POST",
        url: "https://x.example/",
        headers: { Authorization: "Bearer x" },
      },
      { services },
    );
    expect(plain.error).toMatch(/Secrets Vault/);
    const insecure = await http.run(
      {
        action: "request",
        method: "GET",
        url: "http://x.example/",
        secretHeader: { name: "X-Api-Key", secretId: "http.key2" },
      },
      { services },
    );
    expect(insecure.error).toMatch(/https/);
    const viaGet = await http.run(
      {
        action: "get",
        url: "https://x.example/",
        secretHeader: { name: "X", secretId: "http.key1" },
      },
      { services },
    );
    expect(viaGet.error).toMatch(/asks first/);
    expect(
      (
        await http.run(
          { action: "request", method: "GET", url: "https://x.example/" },
          { services },
        )
      ).error,
    ).toMatch(/method must be/);
    expect(
      (
        await http.run(
          {
            action: "request",
            method: "POST",
            url: "https://x.example/",
            secretHeader: { name: "X", secretId: "anything" },
          },
          { services },
        )
      ).error,
    ).toMatch(/http\.key1/);
    expect(sent).toHaveLength(1);
    // The ids the toolkit may inject are exactly the ones its manifest declares.
    expect(manifest("data/http-client").requires?.secrets).toEqual(http.SECRET_IDS);
  });

  it("turns curl into a request without running it, leaving credentials out", () => {
    const { request, warnings } = parseCurl(
      `curl 'https://api.example.com/v1/x?a=1' -X POST -H 'Authorization: Bearer abc' -H 'Content-Type: application/json' --data-raw '{"k":1}' -u me:pw -b 'sid=1'`,
    );
    expect(request).toEqual({
      method: "POST",
      url: "https://api.example.com/v1/x",
      headers: { "Content-Type": "application/json" },
      query: { a: "1" },
      json: { k: 1 },
    });
    expect(JSON.stringify(request)).not.toMatch(/abc|me:pw|sid=1/);
    expect(warnings.join(" ")).toMatch(/Authorization[\s\S]*-u[\s\S]*Cookies/);
    expect(parseCurl("curl -G https://e.com/s -d q=friday").request).toMatchObject({
      method: "GET",
      query: { q: "friday" },
    });
    expect(parseCurl("curl -I https://e.com").request.method).toBe("HEAD");
    expect(() => parseCurl("wget https://e.com")).toThrow(/curl/);
  });

  it("runs a saved request as its method's own action, so a saved POST still asks", async () => {
    const ws = tempDir();
    try {
      const ctx = { toolkitId: "tools/data/http-client" };
      expect(
        (
          await http.run(
            {
              action: "save",
              name: "zen",
              request: { method: "GET", url: "https://e.com/zen" },
              root: ws,
            },
            ctx,
          )
        ).risk,
      ).toBe("safe");
      expect(
        (
          await http.run(
            {
              action: "save",
              name: "hook",
              request: { method: "POST", url: "https://e.com/hook", json: { a: 1 } },
              root: ws,
            },
            ctx,
          )
        ).risk,
      ).toBe("write");
      expect(
        http.savedRisk({ method: "GET", secretHeader: { name: "X", secretId: "http.key1" } }),
      ).toBe("write");
      const listed = await http.run({ action: "collections", root: ws }, ctx);
      expect(listed.count).toBe(2);
      const invoked: { id: string; args: Record<string, unknown> }[] = [];
      const services = {
        invoke: async (id: string, args: Record<string, unknown>) => {
          invoked.push({ id, args });
          return { ok: true, value: { ok: true, status: 200 } };
        },
      };
      expect(
        await http.run({ action: "run_saved", name: "hook", root: ws }, { ...ctx, services }),
      ).toMatchObject({
        ok: true,
        ranAs: "request",
        risk: "write",
      });
      expect(invoked[0]).toEqual({
        id: "tools/data/http-client#request",
        args: { url: "https://e.com/hook", method: "POST", json: { a: 1 } },
      });
      await http.run({ action: "run_saved", name: "zen", root: ws }, { ...ctx, services });
      expect(invoked[1]!.id).toBe("tools/data/http-client#get");
      // Without FRIDAY's gate (no services), a saved write is refused rather than sent.
      expect((await http.run({ action: "run_saved", name: "hook", root: ws }, ctx)).error).toMatch(
        /asks first/,
      );
      expect((await http.run({ action: "run_saved", name: "nope", root: ws }, ctx)).ok).toBe(false);
      const m = manifest("data/http-client");
      expect(m.actions["request"]).toMatchObject({ risk: "write", default: "ask" });
      expect(m.actions["get"]).toMatchObject({ risk: "safe", default: "on" });
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("GitHub", () => {
  it("keeps starting a workflow and merging sensitive and off; writes ask", () => {
    const m = manifest("developer/github");
    for (const name of ["run_workflow", "pr_merge"])
      expect(m.actions[name], name).toMatchObject({
        risk: "exec",
        default: "off",
        sensitive: true,
      });
    for (const name of ["issue_create", "issue_comment", "pr_create"])
      expect(m.actions[name], name).toMatchObject({
        risk: "write",
        default: "ask",
        sensitive: false,
      });
    expect(Object.values(m.actions).filter((a) => a.risk === "safe")).toHaveLength(10);
  });

  it("lists your repositories through the connector first, and the CLI otherwise", async () => {
    const connectorCalls: unknown[][] = [];
    const connected = {
      connectors: {
        call: async (...args: unknown[]) => {
          connectorCalls.push(args);
          return {
            ok: true,
            data: [{ full_name: "me/app", private: true, html_url: "https://github.com/me/app" }],
          };
        },
      },
    };
    const viaConnector = await github.run(
      { action: "repo" },
      { services: connected, runtime: runtimeWith() },
    );
    expect(viaConnector).toMatchObject({
      ok: true,
      via: "connector",
      repos: [{ name: "me/app", private: true }],
    });
    expect(connectorCalls[0]).toEqual(["github", "repos", { limit: 30 }]);

    const ghCalls: { bin: string; args: string[]; input?: string | undefined }[] = [];
    const runtime = {
      ...runtimeWith({ which: async (bin: string) => (bin === "gh" ? "/usr/bin/gh" : null) }),
      runBin: async (bin: string, args: string[], opts: { input?: string }) => {
        ghCalls.push({ bin, args, input: opts.input });
        const path_ = args[1]!;
        const body = path_.startsWith("user/repos")
          ? [{ full_name: "me/cli", html_url: "u" }]
          : path_.includes("/issues")
            ? { number: 7, title: "T", state: "open", user: { login: "me" }, html_url: "h" }
            : {};
        return { ok: true, code: 0, stdout: JSON.stringify(body), stderr: "" };
      },
    };
    const notConnected = {
      connectors: { call: async () => ({ ok: false, error: "GitHub is not connected." }) },
    };
    const viaCli = await github.run({ action: "repo" }, { services: notConnected, runtime });
    expect(viaCli).toMatchObject({ ok: true, via: "gh", repos: [{ name: "me/cli" }] });
    expect(ghCalls[0]!.args.slice(0, 4)).toEqual([
      "api",
      "user/repos?sort=updated&per_page=30",
      "--method",
      "GET",
    ]);
    // A write sends its body on stdin, never in the argument list.
    const created = await github.run(
      {
        action: "issue_create",
        repo: "https://github.com/me/cli.git",
        title: "Bug",
        body: "--help; rm -rf /",
      },
      { runtime },
    );
    expect(created).toMatchObject({ ok: true, via: "gh", created: { number: 7 } });
    const call = ghCalls[ghCalls.length - 1]!;
    expect(call.args).toContain("--input");
    expect(call.args.join(" ")).not.toContain("rm -rf");
    expect(JSON.parse(String(call.input))).toEqual({ title: "Bug", body: "--help; rm -rf /" });
    expect(call.args[1]).toBe("repos/me/cli/issues");
  });

  it("says how to get the GitHub CLI when it is missing, and refuses bad names", async () => {
    const missing = await github.run(
      { action: "issues", repo: "me/app" },
      { runtime: runtimeWith() },
    );
    expect(missing).toMatchObject({
      ok: false,
      needsInstall: { catalogId: "GitHub CLI", bin: "gh" },
    });
    expect(
      (await github.run({ action: "issues", repo: "not a repo" }, { runtime: runtimeWith() }))
        .error,
    ).toMatch(/owner\/name/);
    expect(
      (
        await github.run(
          { action: "pr_create", repo: "me/app", head: "--force", base: "main", title: "x" },
          { runtime: runtimeWith() },
        )
      ).error,
    ).toMatch(/branch/);
    expect(
      (
        await github.run(
          { action: "run_workflow", repo: "me/app", workflow: "../x", ref: "main" },
          { runtime: runtimeWith() },
        )
      ).ok,
    ).toBe(false);
  });

  it("reads the GitHub answers into short, useful fields", () => {
    expect(parse["repoName"]!("git@github.com:me/app.git")).toBe("me/app");
    expect(parse["repoName"]!("https://github.com/me/app/pull/3")).toBe("me/app");
    expect(parse["repoName"]!("../etc")).toBe("");
    expect(
      parse["pull"]!({
        number: 1,
        title: "t",
        state: "closed",
        merged_at: "x",
        head: { ref: "a" },
        base: { ref: "main" },
      }),
    ).toMatchObject({
      state: "merged",
      head: "a",
      base: "main",
    });
    expect(
      parse["checks"]!(
        {
          check_runs: [
            { name: "ci", status: "completed", conclusion: "success" },
            { name: "lint", status: "completed", conclusion: "failure" },
          ],
        },
        { statuses: [{ context: "deploy", state: "pending" }] },
      ),
    ).toMatchObject({ summary: "failing", total: 3, failed: 1, pending: 1 });
    expect(parse["checks"]!({ check_runs: [] }, null)).toMatchObject({ summary: "no checks" });
  });
});
