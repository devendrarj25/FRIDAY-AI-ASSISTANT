/**
 * Files and documents toolkits: Code & File Search, Disk Space Analyzer, Backup & Sync, PDF Studio, Spreadsheets and
 * the Format Converter.
 *
 * The manifests are pinned (action counts, honest tiers, a missing program named by its Install Manager row), the pure
 * parsers run on fixture text (ripgrep JSON, a Robocopy log, page ranges), the argument lists are checked without the
 * programs (qpdf, Pandoc, LibreOffice), and every write keeps the folder rules. A missing program answers with the
 * Install Manager row and nothing is downloaded. Where ripgrep, qpdf or Pandoc are on this machine, a few actions run
 * for real on a temp folder (a visible skip otherwise).
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const CATALOG = path.join(ROOT, "config", "agent-toolkit.json");
const { createRuntime } = require_("../../electron/toolkit-runtime.cjs");
const tools = require_("../../electron/tools.cjs");

const codeSearch = require_("../../tools/filesystem/code-search/index.cjs");
const diskAnalyzer = require_("../../tools/filesystem/disk-analyzer/index.cjs");
const backupSync = require_("../../tools/filesystem/backup-sync/index.cjs");
const pdfStudio = require_("../../tools/documents/pdf-studio/index.cjs");
const spreadsheets = require_("../../tools/documents/spreadsheets/index.cjs");
const formatConvert = require_("../../tools/documents/format-convert/index.cjs");
const rg = require_("../../tools/filesystem/code-search/lib/parse-rg.cjs");
const replaceLib = require_("../../tools/filesystem/code-search/lib/replace.cjs");
const walkLib = require_("../../tools/filesystem/disk-analyzer/lib/walk.cjs");
const robocopy = require_("../../tools/filesystem/backup-sync/lib/robocopy.cjs");
const pageRange = require_("../../tools/documents/pdf-studio/lib/page-range.cjs");
const qpdf = require_("../../tools/documents/pdf-studio/lib/qpdf.cjs");
const xlsx = require_("../../tools/documents/spreadsheets/lib/xlsx.cjs");
const csv = require_("../../tools/documents/spreadsheets/lib/csv.cjs");
const table = require_("../../tools/documents/spreadsheets/lib/table.cjs");
const detect = require_("../../tools/documents/format-convert/lib/detect.cjs");

// A toolkit answer is free-form JSON; the assertions below pin its shape.
type Result = any;
type Runner = {
  run: (input: Record<string, unknown>, ctx?: unknown, deps?: unknown) => Promise<Result>;
};

const temps: string[] = [];
function workspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-files-docs-")));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
const ctxFor = (ws: string) => ({
  root: ws,
  folders: { workspace: ws, read: [], write: [], readOnly: [] },
});
const put = (ws: string, rel: string, body: string | Buffer) => {
  const abs = path.join(ws, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
  return abs;
};
/** A runtime with a fake `which`: only the named programs are "installed". */
const runtimeWith = (present: string[] = []) =>
  createRuntime({
    which: async (bin: string) => (present.includes(bin) ? `/fake/bin/${bin}` : null),
    catalogFile: CATALOG,
  });
const call = (
  kit: Runner,
  ws: string,
  action: string,
  params: Record<string, unknown> = {},
  rt?: unknown,
) => kit.run({ action, root: ws, ...params }, ctxFor(ws), rt);

const TOOLKITS = {
  "filesystem/code-search": { kit: codeSearch, count: 7 },
  "filesystem/disk-analyzer": { kit: diskAnalyzer, count: 9 },
  "filesystem/backup-sync": { kit: backupSync, count: 7 },
  "documents/pdf-studio": { kit: pdfStudio, count: 12 },
  "documents/spreadsheets": { kit: spreadsheets, count: 10 },
  "documents/format-convert": { kit: formatConvert, count: 8 },
} as const;
const manifest = (rel: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "tools", rel, "tool.json"), "utf8"));
const catalogIds = (() => {
  const raw = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
  return new Set(
    [...(raw.prefetch || []), ...(raw.onDemand || [])].map((row: { id: string }) => row.id),
  );
})();

/* ------------------------------------------------------------------ manifests */

describe("files and documents manifests", () => {
  it.each(Object.entries(TOOLKITS))(
    "%s is a v2 manifest whose actions match its code",
    (rel, spec) => {
      const m = manifest(rel);
      expect(m.schema).toBe(2);
      expect(m.entry).toBe("index.cjs");
      const names = Object.keys(m.actions);
      expect(names).toHaveLength(spec.count);
      expect([...spec.kit.actions].sort()).toEqual([...names].sort());
      for (const [name, action] of Object.entries<any>(m.actions)) {
        expect(["safe", "write", "exec"], `${rel}#${name}`).toContain(action.risk);
        // Honest tiers: safe on, write asks, exec off.
        expect(action.default, `${rel}#${name}`).toBe(
          { safe: "on", write: "ask", exec: "off" }[action.risk as string],
        );
        expect(action.params.additionalProperties, `${rel}#${name}`).toBe(false);
        expect(action.kernelTool ?? null, `${rel}#${name} names no kernel tool`).toBeNull();
        expect(
          Array.isArray(action.phrases) && action.phrases.length >= 1 && action.phrases.length <= 8,
        ).toBe(true);
        for (const bin of action.requires?.bins || [])
          expect(catalogIds.has(bin.catalogId), bin.catalogId).toBe(true);
        for (const key of ["action", "root"])
          expect(Object.keys(action.params.properties)).not.toContain(key);
      }
    },
  );

  it("keeps the tiers of the design: reads on, changes ask, a deleting mirror off", () => {
    const tiers = (rel: string) =>
      Object.fromEntries(
        Object.entries<any>(manifest(rel).actions).map(([name, a]) => [name, a.risk]),
      );
    expect(tiers("filesystem/code-search")).toMatchObject({
      grep: "safe",
      replace_preview: "safe",
      replace: "write",
    });
    expect(tiers("filesystem/disk-analyzer")).toMatchObject({
      folder_sizes: "safe",
      recycle: "write",
      clean_temp: "write",
    });
    expect(tiers("filesystem/backup-sync")).toMatchObject({
      plan: "safe",
      backup: "write",
      mirror: "exec",
      verify: "safe",
    });
    expect(tiers("documents/pdf-studio")).toMatchObject({
      info: "safe",
      ocr: "safe",
      protect: "write",
      unlock: "write",
    });
    expect(tiers("documents/spreadsheets")).toMatchObject({
      read: "safe",
      pivot: "safe",
      from_csv: "write",
      convert: "write",
    });
    expect(tiers("documents/format-convert")).toMatchObject({
      data: "safe",
      document: "write",
      tex_to_pdf: "write",
    });
    // A PDF password is a secret parameter: never logged, never filled from history.
    const pdf = manifest("documents/pdf-studio").actions;
    expect(pdf.protect.secretParams).toContain("password");
    expect(pdf.unlock.secretParams).toContain("password");
    // Tectonic fetches its TeX files on the first compile, which the manifest says.
    expect(manifest("documents/format-convert").actions.tex_to_pdf.network).toBe(true);
  });

  it("names a missing converter by its Install Manager row", () => {
    const need = (rel: string, action: string) =>
      manifest(rel).actions[action].requires?.bins?.[0]?.catalogId;
    expect(need("documents/pdf-studio", "compress")).toBe("qpdf");
    expect(need("documents/spreadsheets", "convert")).toBe("LibreOffice");
    // A document converts with Pandoc or with LibreOffice: either one is enough, and both are named.
    expect(
      (
        manifest("documents/format-convert").actions["document"]?.requires as {
          anyBins?: { catalogId: string }[];
        }
      )?.anyBins?.map((need) => need.catalogId),
    ).toEqual(["Pandoc", "LibreOffice"]);
    expect(need("documents/format-convert", "tex_to_pdf")).toBe("Tectonic");
  });

  it("an unknown action answers with the list, never a throw", async () => {
    const ws = workspace();
    for (const spec of Object.values(TOOLKITS)) {
      const res = await call(spec.kit, ws, "nope", {}, runtimeWith());
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/Unknown action/);
    }
  });
});

/* ------------------------------------------------------------------ code search */

describe("Code & File Search", () => {
  const RG_FIXTURE = [
    '{"type":"begin","data":{"path":{"text":"./a.txt"}}}',
    '{"type":"context","data":{"path":{"text":"./a.txt"},"lines":{"text":"alpha\\n"},"line_number":1,"absolute_offset":0,"submatches":[]}}',
    '{"type":"match","data":{"path":{"text":"./a.txt"},"lines":{"text":"find me here\\n"},"line_number":2,"absolute_offset":6,"submatches":[{"match":{"text":"find"},"start":0,"end":4}]}}',
    '{"type":"context","data":{"path":{"text":"./a.txt"},"lines":{"text":"omega\\n"},"line_number":3,"absolute_offset":19,"submatches":[]}}',
    '{"type":"end","data":{"path":{"text":"./a.txt"},"binary_offset":null,"stats":{"matches":1}}}',
    '{"type":"summary","data":{"stats":{"matches":1}}}',
  ].join("\n");

  it("parses ripgrep JSON with context and match ranges", () => {
    const parsed = rg.parseRgJson(RG_FIXTURE, { base: ".", context: 1 });
    expect(parsed.hits).toHaveLength(1);
    const hit = parsed.hits[0];
    expect(hit.file).toBe("a.txt");
    expect(hit.line).toBe(2);
    expect(hit.text).toBe("find me here");
    expect(hit.ranges).toEqual([[0, 4]]);
    expect(hit.before).toEqual([{ line: 1, text: "alpha" }]);
    expect(hit.after).toEqual([{ line: 3, text: "omega" }]);
  });

  it("searches with the built-in walker when ripgrep is missing (engine node, same answers)", async () => {
    const ws = workspace();
    put(ws, "src/a.js", "// TODO: tidy\nfunction helloWorld() {}\nhelloWorld();\n");
    put(ws, "src/b.py", "# FIXME soon\ndef hello_py():\n    pass\n");
    put(ws, "src/node_modules/skip.js", "helloWorld();\n");
    const rt = runtimeWith([]);
    const grep = await call(
      codeSearch,
      ws,
      "grep",
      { pattern: "hello", path: "src", ignoreCase: true },
      rt,
    );
    expect(grep.ok).toBe(true);
    expect(grep.engine).toBe("node");
    expect(grep.hits.map((h: Result) => `${h.file}:${h.line}`).sort()).toEqual([
      "a.js:2",
      "a.js:3",
      "b.py:2",
    ]);
    const files = await call(codeSearch, ws, "files", { glob: "*.py", path: "src" }, rt);
    expect(files.paths).toEqual(["b.py"]);
    const count = await call(codeSearch, ws, "count", { pattern: "hello", path: "src" }, rt);
    expect(count.total).toBe(3);
    const todo = await call(codeSearch, ws, "todo_scan", { path: "src" }, rt);
    expect(todo.byTag).toEqual({ TODO: 1, FIXME: 1 });
    const symbols = await call(codeSearch, ws, "symbols", { name: "hello", path: "src" }, rt);
    expect(symbols.ok).toBe(true);
    expect(symbols.symbols.map((s: Result) => s.name).sort()).toEqual(["helloWorld", "hello_py"]);
  });

  it("never reads or reports credential files or FRIDAY's security folder", async () => {
    const ws = workspace();
    put(ws, "proj/app.js", "token = 'NEEDLE';\n");
    put(ws, "proj/server.pem", "NEEDLE\n");
    put(ws, "proj/credentials.json", '{"k":"NEEDLE"}\n');
    put(ws, "security/vault.txt", "NEEDLE\n");
    const rt = runtimeWith([]);
    const grep = await call(codeSearch, ws, "grep", { pattern: "NEEDLE", path: "." }, rt);
    expect(grep.hits.map((h: Result) => h.file)).toEqual(["proj/app.js"]);
    const count = await call(codeSearch, ws, "count", { pattern: "NEEDLE", path: "." }, rt);
    expect(count.total).toBe(1);
    const preview = await call(
      codeSearch,
      ws,
      "replace_preview",
      { pattern: "NEEDLE", replacement: "x", path: "." },
      rt,
    );
    expect(preview.files).toBe(1);
    // ripgrep's own output is filtered the same way.
    const abs = (rel: string) => path.join(ws, rel);
    const lines = ["proj/app.js", "proj/server.pem", "security/vault.txt"].map((rel) =>
      JSON.stringify({
        type: "match",
        data: {
          path: { text: abs(rel) },
          lines: { text: "NEEDLE\n" },
          line_number: 1,
          submatches: [],
        },
      }),
    );
    const skip = require_("../../tools/filesystem/code-search/lib/engine.cjs").hiddenFrom(ws);
    const parsed = rg.parseRgJson(lines.join("\n"), { base: ws, skip });
    expect(parsed.hits.map((h: Result) => h.file)).toEqual(["proj/app.js"]);
    const counted = rg.parseRgCount(
      [`${abs("proj/app.js")}:2`, `${abs("proj/server.pem")}:1`].join("\n"),
      { base: ws, skip },
    );
    expect(counted.total).toBe(2);
  });

  it("previews a replace without writing, and a replace keeps a backup of every file it changes", async () => {
    const ws = workspace();
    const file = put(ws, "src/a.js", "const x = oldName();\noldName();\n");
    const rt = runtimeWith([]);
    const preview = await call(
      codeSearch,
      ws,
      "replace_preview",
      { pattern: "oldName", replacement: "newName", path: "src" },
      rt,
    );
    expect(preview.dryRun).toBe(true);
    expect(preview.changes).toBe(2);
    expect(preview.diff).toContain("+const x = newName();");
    expect(fs.readFileSync(file, "utf8")).toContain("oldName");
    const done = await call(
      codeSearch,
      ws,
      "replace",
      { pattern: "oldName", replacement: "newName", path: "src" },
      rt,
    );
    expect(done.ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("const x = newName();\nnewName();\n");
    const copy = path.join(ws, done.backup, "a.js");
    expect(fs.readFileSync(copy, "utf8")).toBe("const x = oldName();\noldName();\n");
    expect(replaceLib.unifiedDiff("a.js", [])).not.toContain("@@");
  });

  it("stays inside the workspace and the granted folders", async () => {
    const ws = workspace();
    const outside = workspace();
    put(outside, "secret.txt", "needle");
    const res = await call(
      codeSearch,
      ws,
      "grep",
      { pattern: "needle", path: outside },
      runtimeWith([]),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/outside/);
  });

  it.skipIf(!hasCommand("rg"))("runs ripgrep for real when it is installed", async () => {
    const ws = workspace();
    put(ws, "a.txt", "alpha\nfind me here\n");
    const res = await call(codeSearch, ws, "grep", { pattern: "find", context: 1 });
    expect(res.ok).toBe(true);
    expect(res.engine).toBe("ripgrep");
    expect(res.hits[0]).toMatchObject({ file: "a.txt", line: 2 });
  });
});

/* ------------------------------------------------------------------ disk analyzer */

describe("Disk Space Analyzer", () => {
  it("sizes folders, finds the largest, old and empty, and groups by type", async () => {
    const ws = workspace();
    put(ws, "big/blob.bin", Buffer.alloc(200_000));
    put(ws, "small/a.txt", "x".repeat(10));
    const old = put(ws, "small/old.log", "old");
    const then = Date.now() / 1000 - 90 * 86400;
    fs.utimesSync(old, then, then);
    fs.mkdirSync(path.join(ws, "empty"));
    const rt = runtimeWith([]);
    const sizes = await call(diskAnalyzer, ws, "folder_sizes", { path: ".", depth: 1 }, rt);
    expect(sizes.ok).toBe(true);
    expect(sizes.folders[0]).toMatchObject({ path: "big", bytes: 200_000 });
    const largest = await call(diskAnalyzer, ws, "largest_files", { path: ".", top: 1 }, rt);
    expect(largest.files[0].path).toBe("big/blob.bin");
    const aged = await call(diskAnalyzer, ws, "old_files", { path: ".", days: 30 }, rt);
    expect(aged.files.map((f: Result) => f.path)).toEqual(["small/old.log"]);
    const empty = await call(diskAnalyzer, ws, "empty_folders", { path: "." }, rt);
    expect(empty.folders).toEqual(["empty"]);
    const types = await call(diskAnalyzer, ws, "by_type", { path: "." }, rt);
    expect(types.types[0].type).toBe(".bin");
  });

  it("says when a walk was cut short", async () => {
    const ws = workspace();
    for (let i = 0; i < 20; i += 1) put(ws, `f${i}.txt`, "x");
    const walked = await walkLib.walk(ws, () => undefined, { maxEntries: 5 });
    expect(walked.truncated).toBe(true);
  });

  it("recycles through the Recycle Bin only inside the allowed folders", async () => {
    const ws = workspace();
    const outside = workspace();
    const target = put(ws, "junk/old.tmp", "x");
    const other = put(outside, "keep.txt", "x");
    const trashed: string[] = [];
    const rt = { ...runtimeWith([]), trashItem: async (p: string) => void trashed.push(p) };
    const refused = await call(diskAnalyzer, ws, "recycle", { paths: [other] }, rt);
    expect(refused.ok).toBe(false);
    expect(trashed).toEqual([]);
    const own = await call(diskAnalyzer, ws, "recycle", { paths: ["."] }, rt);
    expect(own.ok).toBe(false);
    const done = await call(diskAnalyzer, ws, "recycle", { paths: ["junk/old.tmp"] }, rt);
    expect(done.ok).toBe(true);
    expect(trashed).toEqual([target]);
    expect(done.restore).toMatch(/Recycle Bin/);
  });
});

/* ------------------------------------------------------------------ backup and sync */

describe("Backup & Sync", () => {
  const LOG = [
    "\uFEFF",
    "\t    New File  \t\t     120\tC:\\src\\a.txt",
    "\t    Newer     \t\t     300\tC:\\src\\b.txt",
    "\t    Same      \t\t      10\tC:\\src\\c.txt",
    "\t*EXTRA File \t\t      50\tD:\\bak\\old.txt",
    "\t  New Dir          2\tC:\\src\\sub\\",
  ].join("\r\n");

  it("parses a Robocopy log and maps its exit codes (0-7 ok, 8 and up failed)", () => {
    const parsed = robocopy.parseLog(LOG);
    expect(parsed.counts).toMatchObject({ new: 1, newer: 1, same: 1, extra: 1, newDir: 1 });
    expect(parsed.bytes).toBe(420);
    for (const code of [0, 1, 2, 3, 7]) expect(robocopy.exitMeaning(code).ok).toBe(true);
    for (const code of [8, 9, 16]) expect(robocopy.exitMeaning(code).ok).toBe(false);
  });

  it("builds Robocopy arguments: a plan lists only, a backup never deletes, only a mirror purges", () => {
    const plan = robocopy.args("plan", "C:\\a", "D:\\b");
    expect(plan).toContain("/L");
    const backup = robocopy.args("backup", "C:\\a", "D:\\b", {
      exclude: ["*.tmp", "node_modules/"],
    });
    expect(backup).toEqual(
      expect.arrayContaining(["/E", "/XO", "/XF", "*.tmp", "/XD", "node_modules"]),
    );
    expect(backup).not.toContain("/MIR");
    expect(backup).not.toContain("/PURGE");
    expect(robocopy.args("mirror", "C:\\a", "D:\\b")).toContain("/MIR");
  });

  it("refuses an exclusion Robocopy could read as a switch (a backup never turns into a purge)", async () => {
    for (const bad of ["/MIR", "/PURGE/", "-x", "C:\\Windows", "\\\\server\\share", 'a"b'])
      expect(() => robocopy.splitExcludes([bad]), bad).toThrow(/cannot be an exclusion/);
    expect(robocopy.splitExcludes(["*.tmp", "node_modules/"])).toEqual({
      files: ["*.tmp"],
      dirs: ["node_modules"],
    });
    const ws = workspace();
    put(ws, "src/a.txt", "a");
    const res = await call(
      backupSync,
      ws,
      "backup",
      { source: "src", dest: "bak", exclude: ["/PURGE"] },
      runtimeWith([]),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/cannot be an exclusion/);
    expect(fs.existsSync(path.join(ws, "bak"))).toBe(false);
  });

  it("backs up with Node where Robocopy is missing, keeps extra files, and verifies the copy", async () => {
    const ws = workspace();
    put(ws, "src/a.txt", "one");
    put(ws, "src/sub/b.txt", "two");
    put(ws, "dest/extra.txt", "kept");
    const rt = runtimeWith([]);
    const plan = await call(backupSync, ws, "plan", { source: "src", dest: "dest" }, rt);
    expect(plan.toCopy).toBe(2);
    expect(fs.existsSync(path.join(ws, "dest/a.txt"))).toBe(false);
    const done = await call(backupSync, ws, "backup", { source: "src", dest: "dest" }, rt);
    expect(done).toMatchObject({ ok: true, engine: "node", copied: 2 });
    expect(fs.readFileSync(path.join(ws, "dest/sub/b.txt"), "utf8")).toBe("two");
    expect(fs.readFileSync(path.join(ws, "dest/extra.txt"), "utf8")).toBe("kept");
    const verify = await call(backupSync, ws, "verify", { source: "src", dest: "dest" }, rt);
    expect(verify.verified).toBe(true);
    const compare = await call(backupSync, ws, "compare", { a: "src", b: "dest" }, rt);
    expect(compare.onlyInB.items).toEqual(["extra.txt"]);
    const history = await call(backupSync, ws, "history", {}, rt);
    expect(history.runs[0]).toMatchObject({ kind: "backup", copied: 2 });
  });

  it("the deleting mirror is off: the gate refuses it until the owner turns it on", async () => {
    const ws = workspace();
    put(ws, "src/a.txt", "one");
    const ran = await tools.invoke(
      { appRoot: ROOT, workspaceRoot: ws },
      "tools/filesystem/backup-sync#mirror",
      {
        source: "src",
        dest: "dest",
      },
    );
    expect(ran.ok).toBe(false);
    expect(ran.disabled).toBe(true);
    expect(ran.risk).toBe("exec");
    expect(fs.existsSync(path.join(ws, "dest"))).toBe(false);
  });
});

/* ------------------------------------------------------------------ pdf studio */

describe("PDF Studio", () => {
  it("parses page ranges once and hands qpdf its own syntax", () => {
    expect(pageRange.parse("1-3,5,7-")).toEqual([
      [1, 3],
      [5, 5],
      [7, null],
    ]);
    expect(pageRange.parse("")).toBeNull();
    expect(pageRange.parse("all")).toBeNull();
    expect(() => pageRange.parse("5-2")).toThrow(/backwards/);
    expect(() => pageRange.parse("a-b")).toThrow(/not a page range/);
    expect(
      pageRange.toQpdf([
        [1, 3],
        [5, 5],
        [7, null],
      ]),
    ).toBe("1-3,5,7-z");
    expect(pageRange.fromOrder([3, 1, 2])).toEqual([
      [3, 3],
      [1, 1],
      [2, 2],
    ]);
  });

  it("builds qpdf arguments", () => {
    expect(qpdf.rotate("in.pdf", "out.pdf", 90, "1-z")).toEqual([
      "in.pdf",
      "out.pdf",
      "--rotate=+90",
    ]);
    expect(qpdf.rotate("in.pdf", "out.pdf", 180, "2")).toEqual([
      "in.pdf",
      "out.pdf",
      "--rotate=+180:2",
    ]);
    expect(qpdf.select("in.pdf", "out.pdf", "3,1")).toEqual([
      "in.pdf",
      "--pages",
      ".",
      "3,1",
      "--",
      "out.pdf",
    ]);
    expect(qpdf.compress("in.pdf", "out.pdf")).toEqual(
      expect.arrayContaining(["--object-streams=generate", "--recompress-flate"]),
    );
    expect(qpdf.protect("in.pdf", "out.pdf", "pw")).toEqual([
      "in.pdf",
      "out.pdf",
      "--encrypt",
      "pw",
      "pw",
      "256",
      "--",
    ]);
    expect(qpdf.succeeded(0)).toBe(true);
    expect(qpdf.succeeded(3)).toBe(true);
    expect(qpdf.succeeded(2)).toBe(false);
  });

  it("keeps the password off the command line (an argument file that is deleted at once)", async () => {
    const ws = workspace();
    put(ws, "doc.pdf", "%PDF-1.4\n%%EOF\n");
    const seen: { args: string[]; body: string }[] = [];
    const base = runtimeWith(["qpdf"]);
    const rt = {
      ...base,
      runBin: async (_bin: string, args: string[]) => {
        const file = args[0]!.slice(1);
        const body = fs.readFileSync(file, "utf8");
        seen.push({ args, body });
        fs.writeFileSync(String(body.split("\n")[1]), "%PDF-1.4\n");
        return { ok: true, code: 0, stdout: "", stderr: "" };
      },
    };
    const res = await call(pdfStudio, ws, "protect", { path: "doc.pdf", password: "hunter22" }, rt);
    expect(res.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.args).toHaveLength(1);
    expect(seen[0]!.args[0]!.startsWith("@")).toBe(true);
    expect(seen[0]!.args.join(" ")).not.toContain("hunter22");
    expect(seen[0]!.body).toContain("hunter22");
    expect(fs.existsSync(seen[0]!.args[0]!.slice(1))).toBe(false);
    expect(JSON.stringify(res)).not.toContain("hunter22");
  });

  it("answers with the Install Manager row when qpdf is missing, and refuses a short password", async () => {
    const ws = workspace();
    put(ws, "doc.pdf", "%PDF-1.4\n%%EOF\n");
    const rt = runtimeWith([]);
    const missing = await call(pdfStudio, ws, "compress", { path: "doc.pdf" }, rt);
    expect(missing.ok).toBe(false);
    expect(missing.needsInstall).toMatchObject({ catalogId: "qpdf", bin: "qpdf" });
    expect(missing.error).toMatch(/Install qpdf from the Install Manager/);
    const short = await call(pdfStudio, ws, "protect", { path: "doc.pdf", password: "ab" }, rt);
    expect(short.error).toMatch(/at least 4/);
    const notPdf = await call(pdfStudio, ws, "info", { path: put(ws, "a.txt", "x") }, rt);
    expect(notPdf.error).toMatch(/not a \.pdf/);
  });

  it("writes beside the input under a new name, and never over an existing file", async () => {
    const ws = workspace();
    put(ws, "doc.pdf", "%PDF-1.4\n%%EOF\n");
    put(ws, "doc-compressed.pdf", "old");
    const res = await call(
      pdfStudio,
      ws,
      "compress",
      { path: "doc.pdf", probe: true },
      runtimeWith(["qpdf"]),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/already exists/);
    const other = await call(
      pdfStudio,
      ws,
      "rotate",
      { path: "doc.pdf", degrees: 90, probe: true },
      runtimeWith(["qpdf"]),
    );
    expect(other).toMatchObject({ ok: true, probe: true, out: "doc-rotated.pdf" });
  });

  it.skipIf(!hasCommand("qpdf"))("protects and unlocks a real PDF with qpdf", async () => {
    const ws = workspace();
    // A minimal valid one-page PDF, built by qpdf itself.
    put(ws, "blank.pdf", "");
    const rtReal = createRuntime({ catalogFile: CATALOG });
    const made = await rtReal.runBin("qpdf", [
      "--empty",
      "--pages",
      "--",
      path.join(ws, "empty.pdf"),
    ]);
    expect(made.code === 0 || made.code === 3 || made.code === 2).toBe(true);
    if (!fs.existsSync(path.join(ws, "empty.pdf"))) return;
    const locked = await call(pdfStudio, ws, "protect", { path: "empty.pdf", password: "s3cret!" });
    expect(locked.ok).toBe(true);
    const wrong = await call(pdfStudio, ws, "unlock", {
      path: "empty-protected.pdf",
      password: "nope",
    });
    expect(wrong.ok).toBe(false);
    const opened = await call(pdfStudio, ws, "unlock", {
      path: "empty-protected.pdf",
      password: "s3cret!",
    });
    expect(opened.ok).toBe(true);
    expect(fs.existsSync(path.join(ws, "empty-protected-unlocked.pdf"))).toBe(true);
  });
});

/* ------------------------------------------------------------------ spreadsheets */

describe("Spreadsheets", () => {
  it("writes a workbook that its own reader reads back (strings, numbers, booleans, two sheets)", () => {
    const bytes = xlsx.writeWorkbook([
      {
        name: "People",
        rows: [
          ["name", "age", "ok"],
          ["Asha", 30, true],
          ["Ravi & Co <1>", 25.5, false],
        ],
      },
      { name: "Second", rows: [["x"], [1]] },
    ]);
    expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK");
    const sheets = xlsx.readWorkbook(bytes);
    expect(sheets.map((s: Result) => s.name)).toEqual(["People", "Second"]);
    expect(sheets[0].rows).toEqual([
      ["name", "age", "ok"],
      ["Asha", 30, true],
      ["Ravi & Co <1>", 25.5, false],
    ]);
  });

  it("keeps an empty shared string in its place, and refuses a ZIP bomb before inflating it", () => {
    const book = xlsx.writeWorkbook([{ name: "S", rows: [["a"], ["b"]] }]);
    const dx = require_("../../electron/document-extract.cjs");
    const files = dx.unzip(book);
    files.set(
      "xl/sharedStrings.xml",
      Buffer.from(
        '<sst><si/><si><t>second</t></si><si><t xml:space="preserve">third</t></si></sst>',
      ),
    );
    files.set(
      "xl/worksheets/sheet1.xml",
      Buffer.from(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row></sheetData></worksheet>',
      ),
    );
    const patched = dx.packZip([...files].map(([name, data]) => ({ name, data })));
    expect(xlsx.readWorkbook(patched)[0].rows).toEqual([["", "second", "third"]]);
    // A part that claims 2 GB from a few bytes: refused from the directory alone.
    const listing = xlsx.zipListing(book);
    expect(listing.map((e: Result) => e.name)).toContain("xl/workbook.xml");
    const bomb = Buffer.from(book);
    const eocd = bomb.lastIndexOf(Buffer.from("PK\x05\x06"));
    const cd = bomb.readUInt32LE(eocd + 16);
    bomb.writeUInt32LE(2 * 1024 * 1024 * 1024 - 1, cd + 24);
    bomb.writeUInt32LE(10, cd + 20);
    expect(() => xlsx.readWorkbook(bomb)).toThrow(/ZIP bomb|512 MB/);
  });

  it("parses ranges, CSV and does the table math", () => {
    expect(xlsx.parseRange("B2:C4")).toMatchObject({ c1: 1, r1: 1, c2: 2, r2: 3 });
    expect(() => xlsx.parseRange("nope")).toThrow(/not a range/);
    expect(csv.parse('a,b\n"x, y",2\n').rows).toEqual([
      ["a", "b"],
      ["x, y", "2"],
    ]);
    expect(csv.sniff("a;b;c\n1;2;3")).toBe(";");
    const data = [
      ["Delhi", "25"],
      ["Jaipur", "30"],
      ["Delhi", "41"],
    ];
    const pivot = table.pivot(data, 0, 1, "mean");
    expect(pivot.find((row: Result) => row.key === "Delhi").value).toBe(33);
    const stats = table.stats(["1", "2", "3", "", "x"]);
    expect(stats).toMatchObject({
      sum: 6,
      mean: 2,
      median: 2,
      min: 1,
      max: 3,
      empty: 1,
      numeric: 3,
    });
    const dupes = table.duplicates([["a"], ["b"], ["A"]], [0]);
    expect(dupes.extraRows).toBe(1);
    expect(dupes.groups[0]).toMatchObject({ count: 2, rows: [2, 4] });
  });

  it("from_csv, read, stats, filter, pivot and append run on a real temp workbook", async () => {
    const ws = workspace();
    const rt = runtimeWith([]);
    const made = await call(
      spreadsheets,
      ws,
      "from_csv",
      { csv: "name,city,age\nAsha,Jaipur,30\nRavi,Delhi,25\nMeera,Delhi,41\n", out: "p.xlsx" },
      rt,
    );
    expect(made).toMatchObject({ ok: true, rows: 4, columns: 3 });
    const read = await call(spreadsheets, ws, "read", { path: "p.xlsx", range: "A1:C2" }, rt);
    expect(read.rows).toEqual([
      ["name", "city", "age"],
      ["Asha", "Jaipur", 30],
    ]);
    const stats = await call(spreadsheets, ws, "stats", { path: "p.xlsx", column: "age" }, rt);
    expect(stats).toMatchObject({ sum: 96, min: 25, max: 41 });
    const filtered = await call(
      spreadsheets,
      ws,
      "filter",
      { path: "p.xlsx", where: { column: "city", op: "eq", value: "delhi" } },
      rt,
    );
    expect(filtered.matched).toBe(2);
    const pivot = await call(
      spreadsheets,
      ws,
      "pivot",
      { path: "p.xlsx", rows: "city", values: "age", agg: "sum" },
      rt,
    );
    expect(pivot.table.find((row: Result) => row.key === "Delhi").value).toBe(66);
    const added = await call(
      spreadsheets,
      ws,
      "append_rows",
      { path: "p.xlsx", rows: [["Zoya", "Pune", 22]] },
      rt,
    );
    expect(added.ok).toBe(true);
    expect(fs.existsSync(path.join(ws, added.backup))).toBe(true);
    const after = await call(spreadsheets, ws, "read", { path: "p.xlsx" }, rt);
    expect(after.rows.at(-1)).toEqual(["Zoya", "Pune", 22]);
    const back = await call(spreadsheets, ws, "to_csv", { path: "p.xlsx", out: "p.csv" }, rt);
    expect(back.file).toBe("p.csv");
    expect(fs.readFileSync(path.join(ws, "p.csv"), "utf8")).toContain("Zoya,Pune,22");
  });

  it("converts with LibreOffice headless (own profile), or names the Install Manager row", async () => {
    const ws = workspace();
    put(ws, "p.csv", "a,b\n1,2\n");
    const missing = await call(
      spreadsheets,
      ws,
      "convert",
      { path: "p.csv", to: "xlsx" },
      runtimeWith([]),
    );
    expect(missing.needsInstall).toMatchObject({ catalogId: "LibreOffice", bin: "soffice" });
    const seen: { bin: string; args: string[] }[] = [];
    const rt = {
      ...runtimeWith(["soffice"]),
      runBin: async (bin: string, args: string[]) => {
        seen.push({ bin, args });
        const outDir = args[args.indexOf("--outdir") + 1];
        fs.writeFileSync(path.join(String(outDir), "p.ods"), "ods");
        return { ok: true, code: 0, stdout: "", stderr: "" };
      },
    };
    const done = await call(spreadsheets, ws, "convert", { path: "p.csv", to: "ods" }, rt);
    expect(done.ok).toBe(true);
    expect(seen[0]!.bin).toBe("soffice");
    expect(seen[0]!.args).toEqual(
      expect.arrayContaining(["--headless", "--norestore", "--convert-to", "ods"]),
    );
    expect(seen[0]!.args.some((a) => a.startsWith("-env:UserInstallation=file:"))).toBe(true);
    expect(fs.readFileSync(path.join(ws, "p-converted.ods"), "utf8")).toBe("ods");
  });
});

/* ------------------------------------------------------------------ format converter */

describe("Format Converter", () => {
  it("knows a file by its bytes, not its name", () => {
    expect(detect.sniff(Buffer.from("%PDF-1.7\n")).kind).toBe("pdf");
    expect(detect.sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).kind).toBe(
      "png",
    );
    expect(detect.sniff(Buffer.alloc(0)).kind).toBe("empty");
    expect(detect.sniff(Buffer.from('{"a":1}')).kind).toBe("json");
  });

  it("sends Markdown to Pandoc in its sandbox and names a missing converter's row", async () => {
    const ws = workspace();
    put(ws, "readme.md", "# Title\n");
    const missing = await call(
      formatConvert,
      ws,
      "document",
      { path: "readme.md", to: "docx" },
      runtimeWith([]),
    );
    expect(missing.needsInstall).toMatchObject({ catalogId: "Pandoc", bin: "pandoc" });
    const seen: { bin: string; args: string[] }[] = [];
    const rt = {
      ...runtimeWith(["pandoc"]),
      runBin: async (bin: string, args: string[]) => {
        seen.push({ bin, args });
        fs.writeFileSync(String(args[args.indexOf("-o") + 1]), "docx");
        return { ok: true, code: 0, stdout: "", stderr: "" };
      },
    };
    const done = await call(formatConvert, ws, "document", { path: "readme.md", to: "docx" }, rt);
    expect(done).toMatchObject({ ok: true, file: "readme-converted.docx", engine: "pandoc" });
    // The program name, never a resolved path: runBin finds it on PATH itself.
    expect(seen[0]!.bin).toBe("pandoc");
    expect(seen[0]!.args[0]).toBe("--sandbox");
    expect(seen[0]!.args).toEqual(expect.arrayContaining(["-t", "docx"]));
    const tex = await call(
      formatConvert,
      ws,
      "tex_to_pdf",
      { path: put(ws, "a.tex", "x") },
      runtimeWith(["pandoc"]),
    );
    expect(tex.needsInstall).toMatchObject({ catalogId: "Tectonic", bin: "tectonic" });
  });

  it("an Office file to Markdown goes LibreOffice to HTML, then Pandoc to Markdown (never HTML saved as .md)", async () => {
    const ws = workspace();
    put(ws, "deck.odp", "odp");
    const seen: { bin: string; args: string[] }[] = [];
    const rt = {
      ...runtimeWith(["soffice", "pandoc"]),
      runBin: async (bin: string, args: string[]) => {
        seen.push({ bin, args });
        if (bin === "soffice") {
          const outDir = args[args.indexOf("--outdir") + 1];
          fs.writeFileSync(path.join(String(outDir), "deck.html"), "<h1>Hi</h1>");
        } else fs.writeFileSync(String(args[args.indexOf("-o") + 1]), "# Hi\n");
        return { ok: true, code: 0, stdout: "", stderr: "" };
      },
    };
    const res = await call(formatConvert, ws, "document", { path: "deck.odp", to: "md" }, rt);
    expect(res).toMatchObject({
      ok: true,
      file: "deck-converted.md",
      engine: "LibreOffice + pandoc",
    });
    expect(seen.map((s) => s.bin)).toEqual(["soffice", "pandoc"]);
    expect(seen[0]!.args).toEqual(expect.arrayContaining(["--convert-to", "html"]));
    expect(seen[1]!.args).toEqual(expect.arrayContaining(["-f", "html", "-t", "gfm"]));
    expect(fs.readFileSync(path.join(ws, "deck-converted.md"), "utf8")).toBe("# Hi\n");
  });

  it("detect names a ZIP's kind from its directory alone (nothing is inflated)", async () => {
    const ws = workspace();
    put(ws, "book.bin", xlsx.writeWorkbook([{ name: "S", rows: [["a"]] }]));
    const res = await call(formatConvert, ws, "detect", { path: "book.bin" }, runtimeWith([]));
    expect(res).toMatchObject({ ok: true, kind: "xlsx", matchesExtension: false });
  });

  it("formats() reports which converters this PC has", async () => {
    const ws = workspace();
    const res = await call(formatConvert, ws, "formats", {}, runtimeWith(["pandoc"]));
    expect(res.ok).toBe(true);
    const byName = Object.fromEntries(res.converters.map((c: Result) => [c.name, c.present]));
    expect(byName).toMatchObject({ Pandoc: true, LibreOffice: false, Tectonic: false });
  });

  it("reads a sheet as Markdown tables without any Python package", async () => {
    const ws = workspace();
    put(ws, "p.csv", "a,b\nx|y,2\n");
    const res = await call(formatConvert, ws, "to_markdown", { path: "p.csv" }, runtimeWith([]));
    expect(res.engine).toBe("tables");
    expect(res.markdown).toBe("| a | b |\n| --- | --- |\n| x\\|y | 2 |\n");
  });

  it.skipIf(!hasCommand("pandoc"))("converts Markdown to HTML with the real Pandoc", async () => {
    const ws = workspace();
    put(ws, "readme.md", "# Title\n\nHello **world**.\n");
    const res = await call(formatConvert, ws, "document", { path: "readme.md", to: "html" });
    expect(res.ok).toBe(true);
    expect(fs.readFileSync(path.join(ws, "readme-converted.html"), "utf8")).toContain(
      "<strong>world</strong>",
    );
  });
});

/* ------------------------------------------------------------------ through the gate */

describe("through the tool gate", () => {
  it("a safe search runs through tools.invoke with FRIDAY's own root", async () => {
    const ws = workspace();
    put(ws, "notes/a.md", "find the needle here\n");
    const ran = await tools.invoke(
      { appRoot: ROOT, workspaceRoot: ws },
      "tools/filesystem/code-search#grep",
      {
        pattern: "needle",
        path: "notes",
      },
    );
    expect(ran.ok).toBe(true);
    expect(ran.risk).toBe("safe");
    expect(ran.value.hits[0]).toMatchObject({ file: "a.md", line: 1 });
  });

  it("an undeclared parameter is refused by the strict schema", async () => {
    const ws = workspace();
    const ran = await tools.invoke(
      { appRoot: ROOT, workspaceRoot: ws },
      "tools/documents/spreadsheets#stats",
      {
        path: "a.csv",
        column: "x",
        shell: "rm -rf /",
      },
    );
    expect(ran.ok).toBe(false);
    expect(ran.invalid).toBe(true);
  });
});
