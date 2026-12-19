/**
 * The closing of `npm run setup` for every kind of PC: the details block (this PC and its kind, what it got with the WHERE
 * column and sizes that add up, the download against the plan, the later items, the next command) sits between the tables and
 * the pinned closing lines, which stay last. Colour is added only on a real console and never changes a word. The plan comes
 * from the setup matrix fixtures; nothing runs on a real PC. Windows console colour is unverified.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";
import { base, igpu, noGpu, nvidia, other, type Facts } from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const setupPlan = require_(path.join(repo, "electron/setup-plan.cjs"));
const models = require_(path.join(repo, "scripts/prefetch-models.cjs"));
const notices = require_(path.join(repo, "scripts/setup-notices.cjs"));
const readiness = require_(path.join(repo, "scripts/setup-readiness.cjs"));
const table = require_(path.join(repo, "scripts/console-table.cjs"));
void base;

const GIB = 1024 ** 3;
const PIN = {
  kind: "pinned",
  version: "1",
  tag: "b1",
  assets: [
    {
      name: "llama-b1-bin-win-cpu-x64.zip",
      url: "https://example.invalid/x.zip",
      bytes: 1,
      sha256: "a".repeat(64),
    },
  ],
};
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function folderFor(facts: Facts) {
  const root = mkdtempSync(path.join(tmpdir(), "friday-closing-details-"));
  dirs.push(root);
  mkdirSync(path.join(root, "runtime"), { recursive: true });
  const plan = setupPlan.buildSetupPlan(facts, {
    llamaPin: PIN,
    root,
    exists: () => false,
    statfs: () => ({ bsize: 4096, bavail: Math.floor((300 * GIB) / 4096) }),
    installedModels: [],
  });
  models.writePlanRecord(root, plan, { env: {} });
  return { root, plan };
}

const render = (root: string, extra: { env?: Record<string, string> } = {}) =>
  notices.resultLines({
    root,
    env: { FRIDAY_COLUMNS: "100", ...(extra.env || {}) },
    details: true,
  }) as string[];

const PCS: [string, Facts, RegExp][] = [
  ["cpu only", noGpu(16), /^ {2}Type {4}CPU only/m],
  ["integrated graphics", igpu(16), /^ {2}Type {4}CPU only/m],
  ["nvidia 12 GB", nvidia(12, 11), /^ {2}Type {4}NVIDIA GPU/m],
  ["hybrid rtx 6 GB", nvidia(6, 5.5), /^ {2}Type {4}(hybrid|NVIDIA)/m],
  ["amd", other("amd", 8), /^ {2}Type {4}(AMD|hybrid)/m],
  ["intel arc", other("intel", 16), /^ {2}Type {4}(Intel|hybrid)/m],
];

describe("the details block of the closing, per kind of PC", () => {
  for (const [name, facts, type] of PCS) {
    it(`${name}: this PC, what it got with WHERE, rows that add up, then the pinned closing`, () => {
      const { root } = folderFor(facts);
      const lines = render(root, { env: { FRIDAY_PLAN_BYTES: String(2e9) } });
      const text = lines.join("\n");
      expect(text).toMatch(type);
      expect(text).toContain("What this PC got");
      expect(text).toMatch(/ROLE\s+PICK\s+WHERE\s+SIZE/);
      expect(text).toMatch(/Plan total/);
      expect(text).toContain("Download vs plan");
      expect(text).not.toMatch(/GiB|undefined|NaN|\[object/);
      // The pinned tail is unchanged by the details.
      expect(lines.at(-2)).toMatch(/^Downloaded this run /);
      expect(lines.at(-1)).toBe("READY TO BUILD  npm run build:win");
      expect(lines.every((l) => table.displayWidth(l) <= 101)).toBe(true);
    });
  }

  it("without `details` the output has no details block (the pinned tests stay as they are)", () => {
    const { root } = folderFor(nvidia(12, 11));
    const plain = notices.resultLines({ root, env: { FRIDAY_COLUMNS: "100" } }) as string[];
    expect(plain.join("\n")).not.toContain("What this PC got");
    expect(plain.join("\n")).not.toContain("Download vs plan");
  });

  it("a PC with no plan record prints no details block and still ends with the verdict", () => {
    const root = mkdtempSync(path.join(tmpdir(), "friday-closing-none-"));
    dirs.push(root);
    const lines = render(root);
    expect(lines.join("\n")).not.toContain("What this PC got");
    expect(lines.at(-1)).toBe("READY TO BUILD  npm run build:win");
  });

  it("says how the download compares with the plan", () => {
    const a = readiness.detailLines({ bytes: 2.2e9, planned: 4e9, width: 100 }).join("\n");
    expect(a).toContain(
      "Download vs plan 1.8 GB of the plan was already on this PC or waits for later",
    );
    const b = readiness.detailLines({ bytes: 4.01e9, planned: 4e9, width: 100 }).join("\n");
    expect(b).toContain("this run fetched what the plan said");
    const c = readiness.detailLines({ bytes: 5e9, planned: 4e9, width: 100 }).join("\n");
    expect(c).toContain("1.0 GB more than the plan");
  });

  it("a short download names the biggest plan stages (100 MB and over, biggest first)", () => {
    const record = {
      download: {
        byStage: [
          { stage: "llama", bytes: 0.3e9 },
          { stage: "chat", bytes: 10.0e9 },
          { stage: "voice", bytes: 0.05e9 },
          { stage: "training", bytes: 12.2e9 },
          { stage: "exe-packs", bytes: 0 },
        ],
      },
    };
    // only the "Download vs plan" line is read: the plan total row above it lists the stages already
    const line = (over: Record<string, unknown>) =>
      (
        readiness
          .detailLines({ record, planned: 22.55e9, width: 220, ...over })
          .join(" ")
          .replace(/\s+/g, " ")
          .split("Download vs plan")[1] ?? ""
      ).trim();
    const short = line({ bytes: 5e9 });
    expect(short).toContain("17.6 GB of the plan was already on this PC or waits for later");
    expect(short).toContain("training 12.2 GB, chat 10.0 GB, llama 300.0 MB");
    expect(short).not.toContain("voice");
    // a run that stopped keeps its sentence and names the stages too
    const stopped = line({ bytes: 5e9, stoppedAt: 3 });
    expect(stopped).toContain("setup stopped at step 3");
    expect(stopped).toContain("training 12.2 GB, chat 10.0 GB");
    // a run that fetched what the plan said, or more, names no stage
    expect(line({ bytes: 22.53e9 })).toBe("this run fetched what the plan said");
    expect(line({ bytes: 25e9 })).not.toContain("training");
    // no stage list: the old line, unchanged
    const none = readiness.detailLines({ bytes: 2.2e9, planned: 4e9, width: 100 }).join("\n");
    expect(none).toContain(
      "Download vs plan 1.8 GB of the plan was already on this PC or waits for later",
    );
  });

  it("a run that stopped says setup stopped at step N, never 'already on this PC'; a run that did not stop keeps the old sentences", () => {
    const stopped = readiness
      .detailLines({ bytes: 2.2e9, planned: 4e9, stoppedAt: 3, width: 100 })
      .join("\n");
    expect(stopped).toContain(
      "Download vs plan setup stopped at step 3, so 1.8 GB of the plan was not reached",
    );
    expect(stopped).not.toContain("already on this PC");
    // nothing short of the plan: the stop is not named
    const whole = readiness
      .detailLines({ bytes: 5e9, planned: 4e9, stoppedAt: 3, width: 100 })
      .join("\n");
    expect(whole).toContain("1.0 GB more than the plan");
    const clean = readiness.detailLines({ bytes: 2.2e9, planned: 4e9, width: 100 }).join("\n");
    expect(clean).toContain("1.8 GB of the plan was already on this PC or waits for later");
    // the closing lines pass the step the run stopped at, and the details read the same downloaded bytes as the closing line
    const source = readFileSync(path.join(repo, "scripts/setup-notices.cjs"), "utf8");
    expect(source).toMatch(
      /earlierBytes: earlierRunBytes\(\{ root: at, env, since: since \|\| "" \}\),\s*stoppedAt,/,
    );
    expect(source).toMatch(/bytes: downloaded,/);
    expect(source).toMatch(/closingLines\(\{[^}]*\bdownloaded \}\)/);
  });

  it("lists the later items under the Install Manager heading and a failed required item gets the next command", () => {
    const { root } = folderFor(nvidia(12, 11));
    notices.recordNotice(
      {
        id: "model:qwen3-30b",
        kind: "model",
        label: "Qwen3 30B local model",
        reason: "download failed: HTTP 503",
        state: "failed",
        stage: 7,
        installManagerId: "qwen3-30b",
      },
      { root, print: false },
    );
    notices.recordNotice(
      {
        id: "tool:nvidia-driver",
        kind: "tool",
        label: "NVIDIA driver update",
        reason: "needs a restart after the driver install",
        owner: true,
        repair: "restart Windows, then run npm run setup",
        stage: 2,
      },
      { root, print: false },
    );
    const lines = render(root);
    const text = lines.join("\n");
    expect(text).toContain("LATER, IN FRIDAY > Install Manager / Models");
    expect(text).toMatch(
      /LATER, IN FRIDAY > Install Manager \/ Models\n {2}1 item is listed as NOTICE above/,
    );
    // Each item is named once (in its step table), never again in the details.
    expect(text.match(/Qwen3 30B local model/g)).toHaveLength(1);
    expect(text).toContain("Next: fix the items marked FAILED or NEEDS YOU");
    expect(text.indexOf("Next: fix")).toBeLessThan(text.indexOf("NOT READY FOR BUILD"));
    expect(lines.at(-1)).toBe("Fix: NVIDIA driver update: restart Windows, then run npm run setup");
  });
});

describe("the kind of PC", () => {
  it("is named from the record: cpu, an NVIDIA card, a card with its chat on the CPU", () => {
    const kind = (facts: Facts) => readiness.pcKind(folderFor(facts).plan && models_record(facts));
    function models_record(facts: Facts) {
      const { plan } = folderFor(facts);
      return { pc: plan.pc, chosen: models.chosenOf ? models.chosenOf(plan) : plan.chosen };
    }
    expect(kind(noGpu(16)).kind).toBe("cpu");
    expect(kind(nvidia(12, 11)).kind).toBe("gpu");
    const silent = nvidia(8, 7, {
      cudaReady: false,
      cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
    });
    expect(["cpu-chat", "hybrid"]).toContain(kind(silent).kind);
  });
});

describe("colour on a real console, plain text everywhere else", () => {
  const strip = (t: string) => t.replace(/\x1b\[[0-9;]*m/g, "");
  it("changes no word, paints the verdict green or red and the states", () => {
    const { root } = folderFor(nvidia(12, 11));
    const plain = render(root);
    const painted = readiness.paintClosing(plain, { wanted: true }) as string[];
    expect(painted.map(strip)).toEqual(plain);
    const verdict = painted.at(-1) as string;
    expect(verdict).toBe("\x1b[1;32mREADY TO BUILD  npm run build:win\x1b[0m");
    expect(readiness.paintClosing(plain, { wanted: false })).toEqual(plain);
  });

  it("paints a failed required item red, a notice yellow, a clean step green", () => {
    const { root } = folderFor(nvidia(12, 11));
    notices.recordNotice(
      {
        id: "tool:git",
        kind: "tool",
        label: "Git",
        reason: "git was not found",
        owner: true,
        repair: "winget install Git.Git",
        stage: 2,
      },
      { root, print: false },
    );
    const painted = (readiness.paintClosing(render(root), { wanted: true }) as string[]).join("\n");
    expect(painted).toContain("\x1b[1;31mNOT READY FOR BUILD");
    expect(painted).toContain("\x1b[1;31mFix:\x1b[0m");
    expect(painted).toContain("\x1b[33mNEEDS YOU\x1b[0m");
    expect(painted).toContain("\x1b[1;36mThis PC\x1b[0m");
  });

  it("the CLI prints the details and plain words when the output is not a console", () => {
    const { root } = folderFor(other("amd", 8));
    const out: string[] = [];
    notices.runCli(["--result", "setup", "--root", root], {
      log: (t: string) => out.push(t),
      env: { NO_COLOR: "1", FRIDAY_COLUMNS: "100" },
    });
    expect(out.join("\n")).toContain("What this PC got");
    expect(out.join("\n")).not.toContain("\x1b[");
    expect(out.at(-1)).toBe("READY TO BUILD  npm run build:win");
  });
});

describe("a card whose driver did not report CUDA 12 waits for the driver before any large GPU download", () => {
  it("plans neither the CUDA llama.cpp build nor the brain training kit ahead of the driver", () => {
    const silent = nvidia(8, 7, {
      cudaReady: false,
      cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
    });
    const { plan } = folderFor(silent);
    expect(plan.llama.install?.backend).not.toBe("cuda");
    const kit = plan.optional.find((g: any) => g.id === "training-kit");
    const brain = (kit?.envs || []).find((e: any) => /brain$/.test(e.name));
    if (brain) {
      expect(brain.state).toBe("skipped-by-plan");
      expect(brain.reason).toMatch(/waits for a working NVIDIA driver/);
    }
    const ready = folderFor(nvidia(8, 7)).plan;
    const readyBrain = (ready.optional.find((g: any) => g.id === "training-kit")?.envs || []).find(
      (e: any) => /brain$/.test(e.name),
    );
    if (readyBrain)
      expect(readyBrain.reason ?? "").not.toMatch(/waits for a working NVIDIA driver/);
  });
});
