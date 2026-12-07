/**
 * Q6: the environment check does not count a planned skip as broken, and the repair runs only the phases that are broken.
 * `check-environment.cjs` has a top-level return and cannot be required, so the rules live in doctor-probes.cjs and the
 * script is pinned by its source. The table prints only what needs a look, and never cuts a word.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");

type Row = Record<string, unknown>;
const row = (over: Row): Row => ({
  name: "x",
  ok: false,
  required: true,
  group: "local-models",
  ...over,
});

describe("an intentional row is never a problem", () => {
  it("is in no bucket of classifyChecks, so it is neither MISSING, NOTICE nor warned", () => {
    const list = [
      row({ name: "core", intentional: true }),
      row({ name: "real" }),
      row({ name: "warn", required: false, warn: true }),
    ];
    const out = probes.classifyChecks(list);
    expect(out.notices.map((c: Row) => c["name"])).toEqual(["real"]);
    expect(out.warned.map((c: Row) => c["name"])).toEqual(["warn"]);
    expect(out.blockers).toEqual([]);
    expect(
      probes.environmentExitCode([row({ intentional: true })], { strict: true, noticesFail: true }),
    ).toBe(0);
  });

  it("isIntentional reads the flag and nothing else", () => {
    expect(probes.isIntentional(row({ intentional: true }))).toBe(true);
    expect(probes.isIntentional(row({}))).toBe(false);
    expect(probes.isIntentional(null)).toBe(false);
  });
});

describe("the repair runs only the broken phases", () => {
  const phases = (rows: Row[], extra = {}) =>
    probes.modelRepair(rows, { supportsPhase: true, ...extra });

  it("maps a broken row to its phase by its phase field or its id", () => {
    expect(probes.repairPhaseOf(row({ phase: "voice-packs" }))).toBe("voice-packs");
    expect(probes.repairPhaseOf(row({ name: "Chat model in Ollama: qwen3.5:4b" }))).toBe(
      "ollama-models",
    );
    expect(probes.repairPhaseOf(row({ noticeId: "llamacpp-runtime" }))).toBe("engines");
    expect(probes.repairPhaseOf(row({ noticeId: "stt-small" }))).toBe("voice-models");
    expect(probes.repairPhaseOf(row({ noticeId: "vad-silero" }))).toBe("voice-packs");
    expect(probes.repairPhaseOf(row({ noticeId: "bge-m3" }))).toBe("local-models");
    expect(probes.repairPhaseOf(row({ noticeId: "something-new" }))).toBe("");
    // the rows the fix engine places by their stable id
    expect(probes.repairPhaseOf(row({ id: "ollama-running" }))).toBe("service");
    expect(probes.repairPhaseOf(row({ id: "disk" }))).toBe("owner");
    expect(probes.repairPhaseOf(row({ id: "port-kernel" }))).toBe("owner");
    expect(probes.repairPhaseOf(row({ id: "node" }))).toBe("toolchain");
    expect(probes.repairPhaseOf(row({ phase: "toolkit" }))).toBe("toolkit");
    // The GPU libraries are the gpu-libs phase (setup step 5), not runtimes: a CUDA or GPU ONNX row repairs there.
    expect(probes.repairPhaseOf(row({ name: "CUDA 12 libraries (cuBLAS, cuDNN)" }))).toBe(
      "gpu-libs",
    );
    expect(probes.repairPhaseOf(row({ name: "CUDA 13 libraries" }))).toBe("gpu-libs");
    for (const noticeId of [
      "cuda-libs",
      "cuda13-libs",
      "package:cuda13-libs",
      "package:onnxruntime-gpu",
      "package:onnxruntime-directml",
      "gpu-smoke",
    ])
      expect(probes.repairPhaseOf(row({ noticeId })), noticeId).toBe("gpu-libs");
    expect(probes.envPhaseOf({ name: "ONNX Runtime build (cpu, gpu, directml)" })).toBe("gpu-libs");
    expect(probes.envPhaseOf({ name: "CUDA 12 libraries (cuBLAS, cuDNN)" })).toBe("gpu-libs");
    expect(probes.phaseCommand("gpu-libs")).toBe("node scripts/setup-python.cjs --phase gpu-libs");
    // Doctor has no weights phase any more: a stray weights id is placed by no repair phase.
    expect(probes.repairPhaseOf(row({ noticeId: "weights-brain" }))).toBe("");
  });

  it("passes the canonical phases in order, once each, and skips an intentional row", () => {
    const out = phases([
      row({ noticeId: "stt-small" }),
      row({ name: "Chat model in Ollama: qwen3.5:4b" }),
      row({ noticeId: "stt-tiny" }),
      row({ noticeId: "friday-core-e4b", intentional: true }),
    ]);
    expect(out.args).toEqual(["--phase", "ollama-models,voice-models"]);
    expect(out.broken).toHaveLength(3);
  });

  it("a broken Python package adds the runtimes phase in front; an unknown row means all phases (no flag)", () => {
    expect(phases([row({ noticeId: "stt-small" })], { pythonBroken: true }).args).toEqual([
      "--phase",
      "runtimes,voice-models",
    ]);
    expect(phases([], { pythonBroken: true }).args).toEqual(["--phase", "runtimes"]);
    expect(phases([row({ noticeId: "something-new" })]).args).toEqual([]);
  });

  it("without --phase support in setup-python.cjs the call has no flag (the whole block, as before)", () => {
    expect(
      probes.modelRepair([row({ noticeId: "stt-small" })], { supportsPhase: false }).args,
    ).toEqual([]);
    expect(probes.setupPythonSupportsPhase('const a = argv.includes("--phase");')).toBe(true);
    expect(probes.setupPythonSupportsPhase("no flags here")).toBe(false);
  });

  it("is wired in the script: the repair uses the probe, never the old unconditional call", () => {
    expect(src).toContain("probes.pythonRepairStep(");
    expect(readFileSync(path.join(root, "scripts/doctor-probes.cjs"), "utf8")).toContain(
      "modelRepair(brokenModels",
    );
    expect(src).toContain("probes.setupPythonSupportsPhase(");
    expect(src).toMatch(
      /c\.group === "local-models" &&\s*!c\.ok &&\s*c\.required &&\s*!probes\.isIntentional\(c\)/,
    );
  });
});

describe("the table prints what needs a look", () => {
  it("--summary prints only the rows that are not PASS or INFO, then one count line", () => {
    expect(src).toContain("FRIDAY_VERBOSE");
    expect(src).toMatch(/environment check: all \$\{checks.length\} components pass/);
    expect(src).toMatch(/needsLook|rowsShown|visible/);
  });

  it("clipWords never cuts a word and a clipped value ends at a word boundary", () => {
    const text = "ctranslate2==4.9.0 from config/wheelhouse.lock.json (the locked wheel is 4.9.0)";
    for (const n of [20, 30, 41, 60]) {
      const out = probes.clipWords(text, n) as string;
      expect(out.length).toBeLessThanOrEqual(n);
      const body = out.replace(/…$/, "");
      expect(text.startsWith(body)).toBe(true);
      expect(text[body.length] === " " || body === text).toBe(true);
    }
  });
});

/**
 * G13 and Decision A: every model the plan left out are INFO, never a
 * notice, a warning or a repair; a model the plan DOES want and that is absent stays a NOTICE.
 */
describe("a model the plan left out is INFO; a model it wants and that is absent is a NOTICE", () => {
  const TURBO = "it needs 3 GB of video memory, this GPU has 2 GB";
  const record = (rows: Row[]) => ({ schema: 1, table: rows });
  const skippedRow = (choice: string, why: string): Row => ({ item: "Skipped", choice, why });

  it("planSkipMap reads the recorded Skipped rows, the live plan and the live voice plan, the record first", () => {
    const map = probes.planSkipMap({
      record: record([
        skippedRow("large-v3-turbo", TURBO),
        { item: "Voice", choice: "small int8 on the CPU", why: "profile cpu" },
        { item: "x", state: "skipped-by-plan", id: "stt-medium", reason: "not enough memory" },
      ]),
      planData: {
        skipped: [
          { id: "large-v3-turbo", reason: "a later reading" },
          { id: "stt-base", reason: "live" },
        ],
      },
      voicePlan: {
        blocked: [{ id: "large-v3", reason: "needs 6 GB of video memory" }],
        items: [
          { id: "supertonic-3", state: "download", reason: "" },
          { id: "hindi-ear", state: "skipped", reason: "no room" },
        ],
        streamEar: { id: "stream-ear-nemotron", state: "skipped", reason: "lite profile" },
      },
    });
    expect(Object.fromEntries(map)).toEqual({
      "large-v3-turbo": TURBO,
      "stt-medium": "not enough memory",
      "stt-base": "live",
      "large-v3": "needs 6 GB of video memory",
      "hindi-ear": "no room",
      "stream-ear-nemotron": "lite profile",
    });
    expect(probes.planSkipMap({}).size).toBe(0);
    expect(probes.planSkipMap({ record: { table: "x" }, planData: null }).size).toBe(0);
  });

  it("the row text of a model this PC does not get is its reason alone, never missing, in no notice bucket", () => {
    expect(probes.planSkippedFound(TURBO)).toBe(TURBO);
    expect(probes.planSkippedFound(TURBO)).not.toMatch(/skipp/i);
    const info = row({
      name: "Speech model: large-v3-turbo (big, fast)",
      noticeId: "stt-large-v3-turbo",
      ok: true,
      info: true,
      intentional: true,
      required: false,
      found: probes.planSkippedFound(TURBO),
    });
    expect(info["found"]).not.toMatch(/missing/);
    const out = probes.classifyChecks([info]);
    expect([out.blockers, out.notices, out.warned]).toEqual([[], [], []]);
  });

  it("owner-PC fixture: turbo skipped by the plan, no FRIDAY weight row at all: zero notices, zero repair", () => {
    const rows: Row[] = [
      row({
        name: "Speech model: large-v3-turbo (big, fast)",
        noticeId: "stt-large-v3-turbo",
        ok: true,
        info: true,
        intentional: true,
        required: false,
        found: probes.planSkippedFound(TURBO),
      }),
    ];
    const out = probes.classifyChecks(rows);
    expect([out.blockers, out.notices, out.warned]).toEqual([[], [], []]);
    expect(probes.environmentExitCode(rows, { strict: true, noticesFail: true })).toBe(0);
    expect(probes.environmentCounts(rows)).toMatchObject({ ready: 0, open: 0 });
    // The same filter check-environment.cjs applies to find what the repair phases must run for.
    const brokenModels = rows.filter(
      (c) => c["group"] === "local-models" && !c["ok"] && c["required"] && !probes.isIntentional(c),
    );
    expect(brokenModels).toEqual([]);
    expect(
      probes.pythonRepairStep({ brokenPython: [], brokenModels, win: true, supportsPhase: true }),
    ).toBeNull();
  });

  it("a speech model the plan wants and that is absent stays a NOTICE and still runs the voice-models phase", () => {
    const wanted = row({
      name: "Speech model: base (fast listening)",
      noticeId: "stt-base",
      found: "missing",
    });
    const map = probes.planSkipMap({ record: record([skippedRow("large-v3-turbo", TURBO)]) });
    expect(map.has("stt-base")).toBe(false);
    expect(probes.classifyChecks([wanted]).notices).toEqual([wanted]);
    expect(
      probes.pythonRepairStep({ brokenModels: [wanted], win: true, supportsPhase: true }),
    ).toMatchObject({ count: 1, phases: ["voice-models"] });
  });

  it("is wired in the script: the recorded plan and the live voice plan decide, and the INFO row clears its old notice", () => {
    expect(src).toContain("probes.planSkipMap(");
    expect(src).toMatch(/runtime",\s*"setup-plan\.json"/);
    expect(src).toMatch(/voice-weights\.cjs"\)\.voiceInstallPlan\(/);
    expect(src).toMatch(/neededJobs\.delete\(jobIdOfSkipped\(id\)\)/);
    expect(src).toMatch(
      /noticeId: id,\s*required: false,[\s\S]{0,250}probes\.planSkippedFound\(reason\)/,
    );
    expect(src).toMatch(
      /noticeId: job\.id,\s*required: false,[\s\S]{0,250}probes\.planSkippedFound\(/,
    );
  });
});

describe("the recorded plan is what the environment check follows (a real run on a temp folder)", () => {
  it("reads the recorded decision for large-v3-turbo (its reason is in the plan record) and prints no row for it, and no FRIDAY Core, recall or weights row at all", () => {
    const home = mkdtempSync(path.join(tmpdir(), "friday-g13-"));
    try {
      mkdirSync(path.join(home, "runtime"), { recursive: true });
      writeFileSync(
        path.join(home, "runtime", "setup-plan.json"),
        JSON.stringify({
          schema: 1,
          decisions: [
            {
              id: "large-v3-turbo",
              role: "listening",
              reason: "it needs 3 GB of video memory, this GPU has 2 GB",
            },
          ],
        }),
      );
      const out = spawnSync(
        process.execPath,
        [path.join(root, "scripts/check-environment.cjs"), "--in-setup"],
        {
          encoding: "utf8",
          timeout: 170000,
          env: { ...process.env, FRIDAY_WORKSPACE_ROOT: home, CI: "", GITHUB_ACTIONS: "" },
        },
      );
      const text = `${out.stdout}`;
      // a decision about something this PC does not get is data: no INFO, SKIPPED, NOTICE or MISSING row names it
      expect(text).not.toMatch(/large-v3-turbo/);
      expect(text).not.toMatch(/\b(skipp?ed|optional|offered|on demand|left out)\b/i);
      expect(text).not.toMatch(
        /FRIDAY (Core|Recall|Brain|Memory|Voice)( weights| embedder| vision)/,
      );
      expect(text).not.toMatch(/(NOTICE|MISSING|WARN)\s+FRIDAY (Core|Recall|Brain|Memory|Voice)/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 180_000);
});
