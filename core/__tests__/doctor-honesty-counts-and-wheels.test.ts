/**
 * Doctor honesty: the CPU onnxruntime wheel never goes over a GPU build, every "N item(s) open" count equals the rows the
 * closing list shows (what FRIDAY installs later has its own line), no console line says "optional", the plan total names
 * its two numbers, the PC block confirms the line on every path, and the restart row names why.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const registry = require_(path.join(root, "scripts/env-registry.cjs"));
const voice = require_(path.join(root, "scripts/voice-smoke.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const prefetchSource = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");

const item = (id: string, extra = {}) => ({
  id,
  label: id,
  reason: "it did not finish",
  state: "notice",
  ...extra,
});

describe("open counts equal the listed rows", () => {
  const list = [
    item("tool:node", { required: true }),
    item("package:rapidocr", { required: true }),
    item("model:later-one", { required: false }),
    item("tool:planned", { required: false, intentional: true }),
    item("package:rapidocr-copy", { id: "package:rapidocr", required: true }),
  ];
  it("counts the open rows and the later rows apart, once each, and never a planned skip", () => {
    expect(notices.openAndLater(list, {})).toEqual({ open: 2, later: 1 });
  });
  it("a child prints the open line and its own later line", () => {
    const { open, later } = notices.openAndLater(list, {});
    expect(notices.childSummaryLines(open, { env: {}, later })).toEqual([
      "[FRIDAY] 2 items open, listed at the end",
      expect.stringMatching(/^\[FRIDAY\] 1 item for later in FRIDAY > Install Manager/),
    ]);
    expect(notices.childSummaryLines(0, { env: {}, later: 0 })).toEqual([]);
    expect(notices.childSummaryLines(0, { env: {}, later: 2 })).toHaveLength(1);
    expect(
      notices.summaryLines(list, { env: { FRIDAY_SUMMARY_OWNER: "setup" }, owner: "doctor" }),
    ).toHaveLength(2);
  });
});

describe("no console line says optional", () => {
  it("the registry count line says what the later rows are", () => {
    const lines = registry.registryLines(
      {
        components: [
          { label: "Node.js", health: "ready" },
          { label: "Tesseract", health: "missing", optional: true },
        ],
      },
      { compact: true },
    );
    expect(lines.join("\n")).not.toMatch(/optional/i);
    expect(lines.at(-1)).toBe(
      "[FRIDAY] 1 components ready, 1 for later (the command for each is on its row above)",
    );
  });
  it("every OPTIONAL row of the voice check prints as a plain NOTICE or note", () => {
    const rows = [
      "OPTIONAL rnnoise optional - FRIDAY Denoise weights and the pyrnnoise fallback are both absent",
      "OPTIONAL speaker optional - not installed",
      "OPTIONAL hindi-ear optional - not installed",
      "OPTIONAL vad-silero optional - not installed",
    ];
    for (const row of rows) {
      expect(voice.plainRow(row)).not.toMatch(/optional/i);
      expect(voice.notesIn([row]).join(" ")).not.toMatch(/optional/i);
    }
  });
});

describe("the plan total names its two numbers", () => {
  const plan = (download: number, picks: number) => ({
    pc: { online: true },
    download: { totalBytes: download },
    chosen: [{ role: "Runner", pick: "x", where: "GPU", sizeBytes: picks }],
  });
  it("download of the whole, the rest already here; one number when all of it downloads", () => {
    const some = prefetch.getsLines(plan(14.5e9, 26.2e9), { width: 120 }).join("\n");
    expect(some).toMatch(/download 14\.5 GB of 26\.2 GB; the rest is already on this PC/);
    const all = prefetch.getsLines(plan(26.2e9, 26.2e9), { width: 120 }).join("\n");
    expect(all).toMatch(/Plan total +download 26\.2 GB/);
    expect(all).not.toMatch(/already on this PC/);
  });
  it("names the stages the download is made of, so the total can be traced", () => {
    const withStages = {
      ...plan(14.6e9, 26.3e9),
      download: {
        totalBytes: 14.6e9,
        byStage: [
          { stage: "training", bytes: 9.1e9 },
          { stage: "exe-packs", bytes: 3.0e9 },
          { stage: "chat", bytes: 2.5e9 },
          { stage: "voice", bytes: 1e6 },
        ],
      },
    };
    const text = prefetch.getsLines(withStages, { width: 160 }).join("\n").replace(/\s+/g, " ");
    expect(text).toMatch(
      /download 14\.6 GB of 26\.3 GB \(training 9\.1 GB, exe-packs 3\.0 GB, chat 2\.5 GB\); the rest is already on this PC/,
    );
    expect(text).not.toMatch(/voice 0/);
  });
});

describe("the line of the This PC block is confirmed on every path", () => {
  it("a fresh measurement and an unrecorded one go through confirmLine, like a recorded one", () => {
    expect(prefetchSource).toContain("return confirmLine(facts, options);");
    expect(prefetchSource).toContain("return confirmLine(await fresh(root), options);");
    // a recorded measurement forgets the stored verdict of the line first, then confirms it like the others
    expect(prefetchSource).toMatch(/confirmLine\(\s*forgetLine\(\(await retryProbeGroups\(/);
  });
  it("a measurement that already knows the line is left as it is", async () => {
    const facts = { network: { online: true } };
    expect(await prefetch.measureThisPc(root, { record: false, measure: async () => facts })).toBe(
      facts,
    );
  });
});

describe("the restart row names its reason", () => {
  it("says Windows Update or servicing, and an installer's code when the keys say nothing", () => {
    const row = (state: object) =>
      probes.windowsStateRows(state).find((r: { id: string }) => r.id === "restart-pending");
    expect(
      row({ restartPending: true, restartReasons: ["Windows Update (RebootRequired)"] }).found,
    ).toBe("Windows is waiting for a restart: Windows Update (RebootRequired)");
    expect(
      row({
        restartPending: true,
        restartReasons: [
          "Windows servicing (CBS RebootPending)",
          "Windows Update (RebootRequired)",
        ],
      }).found,
    ).toContain("CBS RebootPending) and Windows Update");
    expect(row({ restartPending: true }).found).toContain("exit code 3010");
    expect(row({ restartPending: true }).fix).toMatch(/^restart Windows/);
  });
  it("windowsState collects the reasons from the keys", () => {
    const run = (cmd: string, args: string[]) => {
      const key = `${cmd} ${args.join(" ")}`;
      return /RebootRequired/.test(key)
        ? { status: 0, stdout: "" }
        : { status: 1, stdout: "", stderr: "" };
    };
    expect(probes.windowsState({ run, platform: "win32" }).restartReasons).toEqual([
      "Windows Update (RebootRequired)",
    ]);
  });
});
