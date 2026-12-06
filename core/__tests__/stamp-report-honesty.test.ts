/**
 * Stamp and report honesty (W7): only the stage that did the work leaves its stamp, the toolchain verdict comes from the
 * tally and the notice count, a repeat run keeps what the first run recorded, the closing table claims only recorded
 * numbers, the lock and pin files are part of a stamp's identity, and no printed word names a skipped, optional or offered
 * item. Temp folders and fixed clocks only. Windows output is unverified (Linux unit tests).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const stamps: any = require_("../../scripts/verified-stamp.cjs");
const notices: any = require_("../../scripts/setup-notices.cjs");
const prefetch: any = require_("../../scripts/prefetch-models.cjs");
const pipeline: any = require_("../../scripts/build-pipeline.cjs");
const voiceStack: any = require_("../../scripts/voice-stack.cjs");

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-honesty-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const MIN = 60_000;
const NOW = Date.parse("2026-12-06T10:00:00Z");

describe("the toolchain stamp (H5, H6)", () => {
  it("the build writes no toolchain stamp when an open toolchain notice exists", () => {
    const recorded: string[] = [];
    const run = (open: boolean) =>
      pipeline.ensureToolchain(temp(), { PATH: "C:\\bin" }, "win32", {
        run: () => ({ status: 0 }),
        readPath: () => "",
        log: () => {},
        openToolchainNotices: () => open,
        stamps: {
          verifiedMinutes: () => 360,
          fresh: () => null,
          record: (name: string) => {
            recorded.push(name);
            return true;
          },
          stageLine: () => "",
        },
      });
    run(true);
    expect(recorded).toEqual([]);
    run(false);
    expect(recorded).toEqual(["toolchain"]);
  });

  it("TOOLCHAIN PASS is built from the tally and prints only when the notice count did not grow", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1).toContain("$toolchainOpen = $script:NoticeCount - $toolchainNotices");
    expect(ps1).toMatch(/if \(\$toolchainOpen -le 0\) \{ "TOOLCHAIN PASS - /);
    expect(ps1).toContain("$($script:ToolsInstalled) installed, $($script:ToolsKept) kept");
    expect(ps1).toMatch(/else \{ "TOOLCHAIN NOTICE - \$toolchainOpen item\(s\) open/);
    // The hard-coded tool list is gone: the line names what the stage counted, not a promise.
    expect(ps1).not.toContain("Tesseract and the Visual C++ runtime are ready");
    const raw = readFileSync(path.join(root, "scripts/setup-windows.ps1"));
    expect([...raw].every((byte) => byte < 128)).toBe(true);
    expect(raw.toString("latin1").replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});

describe("lock and pin files are part of a stamp (H19)", () => {
  it("a changed lock file or pin changes the fingerprint of its stage, and no other stage's", () => {
    const repo = temp();
    mkdirSync(path.join(repo, "config"));
    writeFileSync(path.join(repo, "package-lock.json"), '{"a":1}');
    writeFileSync(path.join(repo, "config", "toolchain-versions.json"), '{"n":1}');
    writeFileSync(path.join(repo, "config", "version-caps.json"), "{}");
    writeFileSync(path.join(repo, "config", "toolchain-manifest.json"), "{}");
    const before = Object.fromEntries(
      ["node-deps", "toolchain", "exe-packs", "voice-models"].map((name) => [
        name,
        stamps.stageFingerprint(name, { repo }),
      ]),
    );
    writeFileSync(path.join(repo, "package-lock.json"), '{"a":2}');
    expect(stamps.stageFingerprint("node-deps", { repo })).not.toBe(before["node-deps"]);
    expect(stamps.stageFingerprint("toolchain", { repo })).toBe(before["toolchain"]);
    writeFileSync(path.join(repo, "config", "toolchain-versions.json"), '{"n":2}');
    expect(stamps.stageFingerprint("toolchain", { repo })).not.toBe(before["toolchain"]);
    expect(stamps.stageFingerprint("exe-packs", { repo })).not.toBe(before["exe-packs"]);
    expect(stamps.stageFingerprint("voice-models", { repo })).toBe(before["voice-models"]);
  });

  it("the three stages name their inputs, and a stamp of another fingerprint is not fresh", () => {
    expect(Object.keys(stamps.STAGE_INPUTS).sort()).toEqual([
      "exe-packs",
      "node-deps",
      "toolchain",
    ]);
    const dir = temp();
    stamps.record("node-deps", { root: dir, now: NOW, fingerprint: "aaaa" });
    expect(
      stamps.fresh("node-deps", 60, { root: dir, now: NOW + MIN, fingerprint: "aaaa" }),
    ).toBeTruthy();
    expect(
      stamps.fresh("node-deps", 60, { root: dir, now: NOW + MIN, fingerprint: "bbbb" }),
    ).toBeNull();
    // The default fingerprint is the stage's own (hardware plus lock file): a stamp recorded with a made-up one is not it.
    expect(stamps.fresh("node-deps", 60, { root: dir, now: NOW + MIN })).toBeNull();
    stamps.record("node-deps", { root: dir, now: NOW });
    expect(stamps.fresh("node-deps", 60, { root: dir, now: NOW + MIN })).toBeTruthy();
  });
});

describe("a repeat run keeps what the first run recorded (H13)", () => {
  it("a fresh phase stamp carries its counts and skipped rows into the tally", async () => {
    const dir = temp();
    const first = prefetch.phaseStamps(dir, {
      env: {},
      stamps: { now: NOW, by: "setup" },
      pc: null,
      presence: async () => ({ ok: true, count: 3 }),
      noticeIds: () => [],
    });
    first.settle("voice-models", [
      { id: "a", ok: true, downloaded: true },
      { id: "b", ok: true },
      { id: "c", ok: true, skipped: true, reason: "needs 6 GB of video memory" },
    ]);
    const again = prefetch.phaseStamps(dir, {
      env: {},
      stamps: { now: NOW + MIN },
      pc: null,
      presence: async () => ({ ok: true, count: 3 }),
      noticeIds: () => [],
    });
    const lineOut = await again.fresh("voice-models");
    expect(lineOut).toContain("voice-models");
    const tally = stamps.readTally({ root: dir })["voice-models"];
    expect(tally.counts.skipped).toBe(1);
    expect(tally.skipped).toEqual([{ item: "c", reason: "needs 6 GB of video memory" }]);
  });

  it("a package that is missing after the install is counted failed, not skipped", () => {
    const setup = read("scripts/setup-python.cjs");
    expect(setup).toMatch(/failed: done\.missing,\s*bytes: installedBytes,/);
    expect(setup).not.toMatch(/skipped: done\.missing/);
  });
});

describe("the closing table claims only recorded numbers (H12)", () => {
  const stage = (model: any, name: RegExp) => model.stages.find((s: any) => name.test(s.name));

  it("kept is the recorded count or 0, never a made-up 1", () => {
    const model = notices.resultModel({
      now: NOW,
      earlier: {
        toolchain: { at: new Date(NOW - 5 * MIN).toISOString(), by: "setup" },
        "node-deps": {
          at: new Date(NOW - 5 * MIN).toISOString(),
          by: "setup",
          counts: { installed: 0, kept: 4, skipped: 0 },
        },
      },
    });
    expect(stage(model, /^Toolchain/).kept).toBe(0);
    expect(stage(model, /Node/).kept).toBe(4);
  });

  it("a stage with no record in a run that did not stop reads no record, not skipped", () => {
    const model = notices.resultModel({ now: NOW });
    for (const row of model.stages) {
      expect(row.noRecord).toBe(true);
      expect(row.skipped).toBe(0);
    }
    expect(model.totals.skipped).toBe(0);
    expect(model.totals.noRecord).toBe(model.stages.length);
    const lines: string[] = notices.resultTable({ now: NOW, width: 78 });
    // The table prints zeros and no word for it (the record says `no record`, the table never says skipped).
    expect(lines.join("\n")).not.toMatch(/SKIPPED|NO RECORD/);
    expect(model.reasons.filter((reason: any) => reason.state === "NO RECORD")).toHaveLength(
      model.stages.length,
    );
    // No reason of the model carries the offered flag any more.
    expect(model.reasons.some((reason: any) => "offered" in reason)).toBe(false);
  });

  it("the run floor is the run record's startedAt: an earlier run's tally does not count", () => {
    const dir = temp();
    mkdirSync(path.join(dir, "runtime"), { recursive: true });
    const started = new Date(NOW - 10 * MIN).toISOString();
    writeFileSync(
      path.join(dir, "runtime", "run-state.json"),
      JSON.stringify({
        schema: 1,
        runId: "setup-test-1",
        by: "setup",
        startedAt: started,
        steps: {},
      }),
    );
    stamps.tally(
      "agent-tools",
      { installed: 9, kept: 9, bytes: 99 },
      { root: dir, now: NOW - 3 * 3600_000 },
    );
    stamps.tally(
      "runtimes",
      { installed: 1, kept: 2, bytes: 5 },
      { root: dir, now: NOW - 2 * MIN },
    );
    expect(stamps.runStartedAt({ root: dir, env: {} })).toBe(Date.parse(started));
    const run = notices.resultTotals({ root: dir, env: {}, now: NOW });
    expect(run.done).toBe(1);
    expect(run.kept).toBe(2);
  });

  it("isRealFailure reads the state and intentional fields, never the words of the reason", () => {
    const base = { id: "model:x", kind: "model", label: "x" };
    expect(notices.isRealFailure({ ...base, reason: "skipped: needs a bigger card" })).toBe(true);
    expect(notices.isRealFailure({ ...base, reason: "optional, off by default" })).toBe(true);
    expect(notices.isRealFailure({ ...base, reason: "x", state: "skipped" })).toBe(false);
    expect(notices.isRealFailure({ ...base, reason: "x", intentional: true })).toBe(false);
    expect(notices.isRealFailure({ ...base, reason: "x", state: "failed" })).toBe(true);
  });

  it("no pointer line is printed that names nothing", () => {
    expect(read("scripts/setup-notices.cjs")).not.toContain("Add more later in Install Manager");
  });
});

describe("output is hidden by a field, never by its words (H14)", () => {
  it("a voice-stack row marked decision is not printed or counted; a warning in the old words is shown", () => {
    const rows = [
      { layer: "disk", name: "p", state: "PASS", detail: "on disk" },
      { layer: "disk", name: "q", state: "INFO", detail: "needs 6 GB", decision: true },
      { layer: "disk", name: "w", state: "WARN", detail: "optional file skipped, damaged" },
    ];
    const text: string = voiceStack.stackLines(rows, { width: 81 }).join("\n");
    expect(text).not.toMatch(/\bq\b.*needs 6 GB/);
    expect(text).toMatch(/NOTICE\s+w\s/);
    expect(text).toContain("2 rows: 1 kept, 0 failed, 1 notice");
  });

  it("the voice plan names its decision lines as data, and the model step filters on them", () => {
    expect(read("scripts/prefetch-models.cjs")).toContain("new Set(voicePlan.decisionLines || [])");
    expect(read("scripts/prefetch-models.cjs")).not.toMatch(
      /skipp\?ed\|optional\|offered\|on demand\|left out\|turned off/,
    );
    expect(read("scripts/voice-stack.cjs")).not.toContain("DECISION_TEXT");
    expect(read("electron/voice-weights.cjs")).toContain("decisionLines");
  });
});

describe("the printed words name the recorded fact (H15)", () => {
  const gone = [
    [
      "scripts/prefetch-models.cjs",
      [
        "llama.cpp optional",
        "INFO     optional:",
        "optional, setup goes on. Finish it with",
        "optional, setup goes on`",
        "Candidates skipped",
        "${consoleTable.formatBytes(optional)} optional)",
      ],
    ],
    ["scripts/prefetch-toolkit.cjs", ["tool prefetch skipped"]],
    [
      "scripts/setup-python.cjs",
      [
        "voice check skipped",
        "pymupdf is optional",
        "left out of the capability install",
        "not installed (optional",
        "proof: skipped",
      ],
    ],
    [
      "scripts/voice-stack.cjs",
      [
        "(optional fallback",
        "not installed (optional)",
        '"optional Hindi',
        '"optional light Hindi',
      ],
    ],
    ["electron/setup-plan.cjs", ["optional speech model, on demand"]],
  ] as const;
  it.each(gone)(
    "%s prints none of the old skipped, optional or offered phrases",
    (file, phrases) => {
      const text = read(file);
      for (const phrase of phrases) expect(text).not.toContain(phrase);
    },
  );

  it("the closing table's reasons carry no offered flag and the default reason names a fact", () => {
    const text = read("scripts/setup-notices.cjs");
    expect(text).not.toContain("offered: true");
    expect(text).not.toContain("left out on purpose");
  });
});
