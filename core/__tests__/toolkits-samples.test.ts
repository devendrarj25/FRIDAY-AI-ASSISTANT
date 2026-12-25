/**
 * Try on the Tools page: an example that names a file gets it from the shipped samples (resources/samples), copied into
 * the workspace once. Every safe desktop action whose example names a file runs here against those samples, so an example
 * can never again point at a file nobody has. A missing program, Python package or Windows itself is an honest answer; a
 * missing file is not.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");

type Result = Record<string, any>;
const samples = require_("../../electron/tool-samples.cjs") as {
  FOLDER: string;
  shippedFolder: () => string | null;
  sampleFiles: (from: string) => string[];
  mapExample: (example: unknown, files: string[]) => { input: Result; needed: string[] };
  prepareExample: (
    example: unknown,
    options: { root?: string; from?: string | null },
  ) => { ok: boolean; input: Result; copied: string[]; error?: string };
};
const runtime = require_("../../electron/toolkit-runtime.cjs") as {
  missingPythonModules: (mods: string[]) => Promise<string[] | null>;
};
const shipped = path.join(ROOT, "resources", samples.FOLDER);

type Row = { id: string; action: string; example: Result };
/** Every safe desktop action (a kernel one runs in the kernel) whose example names a sample. */
function rows(): Row[] {
  const files = samples.sampleFiles(shipped);
  const out: Row[] = [];
  const tools = path.join(ROOT, "tools");
  for (const group of fs.readdirSync(tools)) {
    const dir = path.join(tools, group);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const slug of fs.readdirSync(dir)) {
      const file = path.join(dir, slug, "tool.json");
      if (!fs.existsSync(file)) continue;
      const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as Result;
      for (const [action, spec] of Object.entries<Result>(manifest["actions"] || {})) {
        if (spec["risk"] !== "safe" || spec["kernelTool"] || !spec["example"]) continue;
        if (samples.mapExample(spec["example"], files).needed.length)
          out.push({ id: `${group}/${slug}`, action, example: spec["example"] });
      }
    }
  }
  return out;
}

const temps: string[] = [];
const temp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-samples-")));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

describe("sample files for Try", () => {
  it("ships a small set and finds it", () => {
    expect(samples.shippedFolder()).toBe(shipped);
    const files = samples.sampleFiles(shipped);
    for (const name of [
      "report.pdf",
      "budget.xlsx",
      "notes.docx",
      "shop.db",
      "photo.jpg",
      "pack.zip",
    ])
      expect(files).toContain(name);
    const bytes = files.reduce((sum, file) => sum + fs.statSync(path.join(shipped, file)).size, 0);
    expect(bytes).toBeLessThan(250_000);
  });

  it("moves only sample paths under samples/ and leaves everything else alone", () => {
    const files = ["report.pdf", "documents/plan.txt", "backup/documents/plan.txt"];
    expect(
      samples.mapExample(
        { path: "report.pdf", pages: "1-2", paths: ["report.pdf", "mine.pdf"], n: 3, ok: true },
        files,
      ),
    ).toEqual({
      input: {
        path: "samples/report.pdf",
        pages: "1-2",
        paths: ["samples/report.pdf", "mine.pdf"],
        n: 3,
        ok: true,
      },
      needed: ["report.pdf"],
    });
    expect(
      samples.mapExample({ source: "documents", dest: "backup/documents" }, files),
    ).toMatchObject({ input: { source: "samples/documents", dest: "samples/backup/documents" } });
    expect(samples.mapExample({ folder: "." }, files).input).toEqual({ folder: "samples" });
    expect(samples.mapExample({ text: "report" }, files)).toEqual({
      input: { text: "report" },
      needed: [],
    });
  });

  it("copies a sample once, never over the owner's file, and needs a workspace", () => {
    const root = temp();
    const first = samples.prepareExample({ path: "rows.csv" }, { root, from: shipped });
    expect(first).toMatchObject({
      ok: true,
      input: { path: "samples/rows.csv" },
      copied: ["samples/rows.csv"],
    });
    const file = path.join(root, "samples", "rows.csv");
    fs.writeFileSync(file, "mine\n1\n");
    expect(samples.prepareExample({ path: "rows.csv" }, { root, from: shipped }).copied).toEqual(
      [],
    );
    expect(fs.readFileSync(file, "utf8")).toBe("mine\n1\n");
    expect(samples.prepareExample({ path: "rows.csv" }, { from: shipped }).ok).toBe(false);
    expect(samples.prepareExample({ text: "hi" }, { from: shipped })).toEqual({
      ok: true,
      input: { text: "hi" },
      copied: [],
    });
  });
});

describe("every safe example that names a file runs on the samples", () => {
  const list = rows();
  let root = "";
  let noPython = true;
  beforeAll(async () => {
    root = temp();
    const missing = await runtime.missingPythonModules([
      "pypdfium2",
      "pdfplumber",
      "PIL",
      "rapidocr",
    ]);
    noPython = missing === null || missing.length > 0;
  }, 60_000);

  it("reaches Try through one channel of FRIDAY's own window", () => {
    const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
    expect(read("electron/main.cjs")).toMatch(
      /"toolpacks:example",\s*toolLifeHandler\(\(example\) =>\s*require\("\.\/tool-samples\.cjs"\)\.prepareExample\(example, \{ root: getWorkspaceRoot\(\) \}\)/,
    );
    expect(read("electron/preload.cjs")).toContain(
      'prepareToolExample: (example) => ipcRenderer.invoke("toolpacks:example", example || {})',
    );
  });

  it("covers the file toolkits", () => {
    expect(list.length).toBeGreaterThanOrEqual(35);
    const kits = new Set(list.map((row) => row.id));
    for (const id of [
      "documents/documents",
      "documents/pdf-studio",
      "documents/spreadsheets",
      "data/database",
      "filesystem/files",
      "filesystem/archives",
      "media/image-studio",
    ])
      expect([...kits]).toContain(id);
  });

  it.each(list.map((row) => [`${row.id}#${row.action}`, row] as const))(
    "%s",
    async (_name, row) => {
      const ready = samples.prepareExample(row.example, { root, from: shipped });
      expect(ready.ok, ready.error).toBe(true);
      const kit = require_(path.join(ROOT, "tools", row.id, "index.cjs")) as {
        run: (input: Result, ctx: Result) => Promise<Result>;
      };
      const answer = await kit.run(
        { ...ready.input, action: row.action, root },
        { root, folders: { workspace: root, read: [], write: [], readOnly: [] } },
      );
      const said = String(answer["error"] || "");
      const elsewhere =
        answer["needsInstall"] ||
        answer["needsPython"] ||
        answer["unsupported"] ||
        (noPython && /python|OCR/i.test(said));
      if (elsewhere) return;
      expect(answer["ok"], `${row.id}#${row.action}: ${said}`).toBe(true);
    },
    90_000,
  );
});
