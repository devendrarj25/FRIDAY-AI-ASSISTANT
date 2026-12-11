/**
 * The closing table of `npm run setup` counts every item under the stage that owns it (an id to stage table, not a typed
 * chain), an optional or not-yet-published item is SKIPPED and never FAILED, the "SETUP PASS - N items failed" number is the
 * number of FAILED rows, the final check says what is true about the rows it leaves alone, and the "N item(s) open" line of
 * the steps prints when the count changes. Synthetic notice lists only: no network, no clock, no Windows.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const notices = require("../../scripts/setup-notices.cjs");
const models = require("../../scripts/prefetch-models.cjs");

const root = path.resolve(__dirname, "..", "..");
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-attribution-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

type Entry = Record<string, unknown>;
const item = (id: string, extra: Entry = {}): Entry => ({
  id,
  kind: id.split(":")[0],
  label: id,
  reason: "download failed: HTTP 503",
  ...extra,
});

// The failures of the evidence log: Maven and Gradle (agent tools), the Ollama answer check (chat models), four training
// kits, three optional voice files, and five voice rows of the final check.
const EVIDENCE: Entry[] = [
  item("tool:maven"),
  item("tool:gradle"),
  item("runtime:ollama-answers", { optional: true }),
  ...["brain", "voice", "vision", "lite"].map((name) =>
    item(`tool:training-friday-train-${name}`, { stage: 10 }),
  ),
  item("voice:denoise-gtcrn", { optional: true }),
  item("voice:lekhani-hi", { optional: true }),
  item("voice:hinglish-ear-pro", {
    optional: true,
    reason: "no pinned conversion is known for it",
  }),
  ...["a", "b", "c", "d", "e"].map((name) => item(`voice:speech-${name}`)),
];

// What the build or the app cannot work without: these two stay FAILED, everything above is installed later from FRIDAY.
const REQUIRED: Entry[] = [
  item("runtime:gpu-libs", { stage: 5, state: "failed" }),
  item("pack:doctor-packs-that-ship-inside-the-exe"),
];

const model = (list: Entry[]) => notices.resultModel({ notices: list, now: 0 });
const row = (m: { stages: Entry[] }, name: string) =>
  m.stages.find((stage) => stage["name"] === name) as Record<string, number>;

describe("every item is counted under the stage that owns it", () => {
  it("maps an agent tool to step 3, the toolchain to step 2, the GPU libraries to 5, the Ollama runtime to 6 and its answer check to 7", () => {
    const at = (id: string, kind = id.split(":")[0]) => notices.stageOf({ id, kind });
    expect(at("tool:maven")).toBe(3);
    expect(at("tool:agent-toolkit")).toBe(3);
    expect(at("tool:wsl")).toBe(3);
    for (const id of ["tool:git", "tool:FFmpeg", "tool:tesseract-ocr"]) expect(at(id), id).toBe(2);
    // Node.js and npm are step 1 (Node + Electron): stageOf asks the one place that decides, setup-categories.categoryOf.
    for (const id of ["tool:node-js", "tool:npm"]) expect(at(id), id).toBe(1);
    expect(at("runtime:gpu-libs")).toBe(5);
    expect(at("runtime:cuda-libs")).toBe(5);
    expect(at("runtime:ollama")).toBe(6);
    expect(at("runtime:llamacpp-gpu")).toBe(6);
    expect(at("runtime:ollama-answers")).toBe(7);
    expect(at("runtime:voice-runtimes")).toBe(4);
    expect(at("tool:training-friday-train-brain")).toBe(10);
    expect(at("other:training-kit-friday-train-brain")).toBe(10);
    expect(at("voice:kokoro")).toBe(8);
    expect(at("package:torch")).toBe(4);
    // a notice's own stage beats the table
    expect(notices.stageOf({ id: "tool:maven", kind: "tool", stage: 5 })).toBe(5);
  });

  it("the stage FAILED numbers add up to the FAILED rows below them", () => {
    const m = model([...EVIDENCE, ...REQUIRED]);
    const failedRows = m.reasons.filter((r: { state: string }) => r.state === "FAILED");
    expect(m.totals["failed"]).toBe(failedRows.length);
    expect(failedRows).toHaveLength(2);
    expect(row(m, "Toolchain")["failed"]).toBe(0);
    // the agent tools, the tuning kits and the voice rows are later installs: NOTICE, never FAILED
    expect(row(m, "Agent tools")["failed"]).toBe(0);
    expect(row(m, "Agent tools")["notices"]).toBe(2);
    expect(row(m, "Python packages and runtimes")["failed"]).toBe(0);
    expect(row(m, "Chat models (fast + best)")["failed"]).toBe(0);
    expect(row(m, "Tuning kits")["failed"]).toBe(0);
    expect(row(m, "Tuning kits")["notices"]).toBe(4);
    expect(row(m, "Voice packs and models")["failed"]).toBe(0);
    expect(row(m, "Voice packs and models")["notices"]).toBe(5);
    // the GPU libraries and the packs for the EXE are required: FAILED, on their own steps
    expect(row(m, "GPU libraries")["failed"]).toBe(1);
    expect(row(m, "Packs for the EXE")["failed"]).toBe(1);
    expect(m.totals["required"]).toBe(2);
    expect(m.totals["later"]).toBe(11);
    for (const stage of m.stages) {
      const rows = failedRows.filter((r: { at: number }) => r.at === stage.n);
      expect(stage["failed"], stage.name).toBe(rows.length);
    }
  });
});

describe("optional and unpublished items are SKIPPED, a required one stays FAILED", () => {
  it("never counts an optional item or a not-yet-published asset as a failure", () => {
    const m = model([...EVIDENCE, ...REQUIRED]);
    expect(m.totals["failed"]).toBe(2);
    const state = (label: string) =>
      m.reasons.find((r: { item: string }) => r.item === label)?.state;
    for (const id of ["voice:denoise-gtcrn", "voice:lekhani-hi", "voice:hinglish-ear-pro"])
      expect(state(id), id).toBe("SKIPPED");
    expect(state("runtime:ollama-answers")).toBe("SKIPPED");
    expect(state("tool:maven")).toBe("NOTICE");
    expect(state("voice:speech-a")).toBe("NOTICE");
    expect(state("runtime:gpu-libs")).toBe("FAILED");
    const unpublished = (reason: string) =>
      notices.isRealFailure({ id: "voice:x", kind: "voice", reason });
    expect(unpublished("the asset is not published yet")).toBe(false);
    expect(unpublished("no digest published for it")).toBe(false);
    expect(unpublished("HTTP 404")).toBe(true);
  });

  it("the model step marks a row that called itself optional as an optional notice", () => {
    expect(
      models.noticeOf({ id: "denoise-gtcrn", ok: false, error: "x", optional: true }),
    ).toMatchObject({
      optional: true,
    });
    expect(models.noticeOf({ id: "stt-small", ok: false, error: "x" })).not.toHaveProperty(
      "optional",
    );
  });

  it("the number of required items the setup closing prints is the number of FAILED rows of the table", () => {
    const dir = temp();
    for (const entry of [...EVIDENCE, ...REQUIRED])
      notices.recordNotice(entry, { root: dir, print: false });
    const lines: string[] = [];
    const options = { root: dir, env: {} };
    expect(notices.resultTotals(options)["failed"]).toBe(2);
    expect(notices.resultTotals(options)["required"]).toBe(2);
    for (const [count, expected] of [
      ["failed", "2"],
      ["required", "2"],
      ["later", "11"],
    ]) {
      lines.length = 0;
      notices.runCli(["--result", "setup", "--root", dir, "--count", count], {
        log: (l: string) => lines.push(l),
        env: {},
      });
      expect(lines, count).toEqual([expected]);
    }
    const table = (notices.resultLines(options) as string[]).join("\n");
    expect(table.match(/^FAILED\s/gm) ?? []).toHaveLength(2);
    expect(table.match(/^NOTICE\s/gm) ?? []).toHaveLength(11);
    expect(table).toContain("NOT READY FOR BUILD  2 required items open (listed above)");
  });
});

describe("the final check footer and the repeated count line", () => {
  it("the report-only final check says it installs nothing here, not that CI or offline skipped it", () => {
    const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
    expect(src).toContain("if (inSetup)");
    expect(src).toContain("report only: this final check installs nothing here");
    // the CI / offline sentence stays for a plain `npm run doctor` or `npm run check:env`
    expect(src).toContain("this run does not install it (hosted CI, FRIDAY_OFFLINE=1");
  });

  it("stageOf and the closing table's categoryOf are one answer: stageOf holds no table of its own", () => {
    const categories = require(path.join(root, "scripts/setup-categories.cjs"));
    for (const item of [
      { id: "tool:maven", kind: "tool" },
      { id: "tool:Tesseract OCR", kind: "tool" },
      { id: "runtime:ollama-answers", kind: "runtime" },
      { id: "package:onnxruntime-gpu", kind: "package" },
      { id: "voice:kokoro", kind: "voice" },
      { id: "model:qwen", kind: "model", stage: 6 },
      { id: "cuda-libs", phase: "gpu-libs" },
      {},
    ])
      expect(notices.stageOf(item), JSON.stringify(item)).toBe(categories.categoryOf(item));
    const source = readFileSync(path.join(root, "scripts/setup-notices.cjs"), "utf8");
    expect(source).not.toContain("ITEM_STAGE");
    expect(source).not.toContain("KIND_STAGE");
  });

  it("counts the notice ids a run really records, spaced or slugged, on the same step", () => {
    expect(notices.stageOf({ id: "tool:Tesseract OCR", kind: "tool" })).toBe(2);
    expect(notices.stageOf({ id: "tool:tesseract-ocr", kind: "tool" })).toBe(2);
    expect(notices.stageOf({ id: "tool:Node.js", kind: "tool" })).toBe(1);
    expect(notices.stageOf({ id: "tool:Node.js", kind: "tool" })).toBe(
      notices.stageOf({ id: "tool:node-js", kind: "tool" }),
    );
    expect(notices.stageOf({ id: "tool:Maven", kind: "tool" })).toBe(3);
  });

  it("a count memo of an older run that had the same list file name is not inherited", () => {
    const dir = temp();
    const file = path.join(dir, "friday-notice-list-setup-1.json");
    const env = { FRIDAY_NOTICE_LIST_FILE: file };
    writeFileSync(file, "[]");
    expect(notices.childSummaryLines(4, { env })).toHaveLength(1);
    expect(notices.childSummaryLines(4, { env })).toEqual([]);
    // an older run left "4@<its list file's creation time>": the same count in a new run still prints
    writeFileSync(`${file}.open`, "4@1");
    expect(notices.childSummaryLines(4, { env })).toHaveLength(1);
    const orphan = path.join(dir, "friday-notice-list-setup-99.json.open");
    writeFileSync(orphan, "3@1");
    notices.childSummaryLines(5, { env });
    expect(existsSync(orphan)).toBe(false);
  });

  it("prints the child count line when the count changes, not again for the same count", () => {
    const dir = temp();
    const file = path.join(dir, "list.json");
    const env = { FRIDAY_NOTICE_LIST_FILE: file };
    expect(notices.childSummaryLines(9, { env })).toEqual([
      "[FRIDAY] 9 item(s) open, listed at the end",
    ]);
    expect(notices.childSummaryLines(9, { env })).toEqual([]);
    expect(notices.childSummaryLines(9, { env })).toEqual([]);
    expect(notices.childSummaryLines(10, { env })).toEqual([
      "[FRIDAY] 10 item(s) open, listed at the end",
    ]);
    expect(notices.childSummaryLines(0, { env })).toEqual([]);
    // a step run alone (no shared file) always prints
    expect(notices.childSummaryLines(9, { env: {} })).toHaveLength(1);
    expect(notices.childSummaryLines(9, { env: {} })).toHaveLength(1);
    expect(existsSync(`${file}.open`)).toBe(true);
  });

  it("summaryLinesOnce of a child step prints the line once per count", () => {
    const dir = temp();
    const env = {
      FRIDAY_NOTICE_LIST_FILE: path.join(dir, "list.json"),
      FRIDAY_SUMMARY_OWNER: "setup",
    };
    const two = [item("model:a", { required: true }), item("model:b", { required: true })];
    const line = "[FRIDAY] 2 item(s) open, listed at the end";
    expect(notices.summaryLinesOnce(two, { env, owner: "" })).toEqual([line]);
    expect(notices.summaryLinesOnce(two, { env, owner: "" })).toEqual([]);
    expect(
      notices.summaryLinesOnce([...two, item("model:c", { required: true })], { env, owner: "" }),
    ).toEqual(["[FRIDAY] 3 item(s) open, listed at the end"]);
  });
});
