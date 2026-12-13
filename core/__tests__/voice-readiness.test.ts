import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatVoiceProbeReport } from "../../src/lib/friday/voice-doctor";
import { classifyVoiceFault, healFault } from "../../src/lib/friday/voice-heal";
import {
  MAIN_STEPS,
  assessVoice,
  faultIsFixable,
  isOptionalProbe,
  planRepair,
  probeDefects,
  runVoiceRepair,
  type ReadinessProbe,
  type RepairEvent,
  type VoiceDefect,
} from "../../src/lib/friday/voice-readiness";
import {
  cleanLine,
  diagnoseVoice,
  problemLine,
  repairOutcomeLine,
  type SelfCheckInput,
} from "../../src/lib/friday/voice-selfcheck";

const read = (rel: string) => readFileSync(join(__dirname, "..", "..", rel), "utf8");
const require_ = createRequire(import.meta.url);

const good: SelfCheckInput = {
  micReady: true,
  micError: null,
  sttReady: true,
  sttModel: "small",
  sttError: null,
  ttsEngine: "supertonic",
  ttsError: null,
  wakeReady: false,
  wakeEngine: "transcript",
  probes: [{ id: "stt-import", label: "import faster_whisper", ok: true, detail: "ok" }],
};

const probe = (id: string, over: Partial<ReadinessProbe> = {}): ReadinessProbe => ({
  id,
  label: id,
  ok: false,
  detail: "",
  ...over,
});

describe("optional parts are never faults", () => {
  it("an own ear that is not installed is fine", () => {
    const result = diagnoseVoice({
      ...good,
      probes: [
        probe("friday-ear-swift", { required: false, detail: "not installed" }),
        probe("friday-ear-quick", { required: false, detail: "could not open: low memory" }),
        probe("friday-ear-english", {
          required: false,
          detail: "the kernel did not list this ear",
        }),
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.defects).toEqual([]);
    expect(result.fixable).toBe(false);
  });

  it("the FRIDAY Runtime row not being ready is not a fault", () => {
    const rows = [
      probe("friday-runtime", { required: false, detail: "the runtime check timed out" }),
    ];
    expect(diagnoseVoice({ ...good, probes: rows }).ok).toBe(true);
    expect(assessVoice(rows).clean).toBe(true);
    expect(assessVoice(rows).optional).toHaveLength(1);
  });

  it("a row the voice works without reads as an optional extra in the report", () => {
    const report = formatVoiceProbeReport([
      { id: "friday-runtime", label: "FRIDAY Runtime", ok: false, required: false, detail: "no" },
      { id: "stt-model", label: "speech model loads", ok: false, detail: "no model" },
    ]);
    expect(report.checks[0]).toMatchObject({ optional: true, required: false });
    expect(report.checks[1]).toMatchObject({ optional: false, required: true });
    expect(isOptionalProbe(report.checks[0]!)).toBe(true);
  });

  it("optional installs are only offered, never planned unless the owner names them", () => {
    const rows = [probe("local-tts", { optional: true, installId: "supertonic-3" })];
    const assessed = assessVoice(rows);
    expect(assessed.optional[0]?.installId).toBe("supertonic-3");
    expect(planRepair(assessed.defects)).toEqual([]);
    expect(
      planRepair([], { optionalInstallIds: ["supertonic-3"] }).map((step) => step.installIds),
    ).toEqual([["supertonic-3"]]);
  });
});

describe("a real defect says what repair it needs", () => {
  it("a missing speech model is fixable with the weights step", () => {
    const [defect] = probeDefects([probe("stt-model", { detail: "no speech model is installed" })]);
    expect(defect).toMatchObject({
      id: "stt-model",
      kind: "install",
      step: "stt-weights",
      fixable: true,
      fault: "stt-model-missing",
    });
  });

  it("a missing engine hides the checks that only follow from it", () => {
    const defects = probeDefects([
      probe("stt-import", { detail: "No module named faster_whisper" }),
      probe("stt-model", { detail: "skipped" }),
      probe("stt-transcribe", { detail: "x" }),
      probe("hearing-level-0.1", { detail: "x" }),
      probe("tts-import", { detail: "No module named edge_tts" }),
      probe("tts-voice", { detail: "skipped" }),
    ]);
    expect(defects.map((defect) => defect.id)).toEqual(["stt-import", "tts-import"]);
    expect(defects.map((defect) => defect.step)).toEqual(["engine", "tts-engine"]);
  });

  it("a probe nobody knows how to mend is shown but offers no Fix", () => {
    const result = diagnoseVoice({
      ...good,
      probes: [probe("rnnoise", { detail: "denoiser missing" })],
    });
    expect(result.ok).toBe(false);
    expect(result.fixable).toBe(false);
  });

  it("free text no longer guesses a class", () => {
    expect(classifyVoiceFault("the speech engine is busy")).toBe("none");
    expect(healFault("something strange happened")).toBe("none");
    expect(healFault("speech model not verified")).toBe("stt-model-missing");
    expect(faultIsFixable("mic-no-device")).toBe(true);
    expect(faultIsFixable("vad-too-quiet")).toBe(false);
    expect(faultIsFixable("none")).toBe(false);
  });

  it("a live fault maps to the right kind of repair", () => {
    const mic = diagnoseVoice({ ...good, micReady: false, micError: "no working microphone" });
    expect(mic.defects[0]).toMatchObject({ kind: "reopen-mic", step: "mic", fixable: true });
    const tts = diagnoseVoice({ ...good, ttsEngine: "none" });
    expect(tts.defects[0]).toMatchObject({ step: "tts-engine", fixable: true });
    const perm = diagnoseVoice({
      ...good,
      micReady: false,
      micError: "microphone permission denied",
    });
    expect(perm.defects[0]).toMatchObject({ kind: "permission", fixable: true });
  });
});

describe("the sentences are built from the facts and never repeat", () => {
  const broken = diagnoseVoice({
    ...good,
    sttReady: false,
    sttError: "speech weights are not on disk",
    probes: [probe("stt-model", { detail: "speech weights are not on disk" })],
  });

  it("two runs never give the same line", () => {
    const lines = [0, 1, 2].map(() => problemLine(broken, "en", { fixing: true }));
    expect(new Set(lines).size).toBe(3);
  });

  it("names the defect, the step, its progress and the measured result", () => {
    const line = problemLine(broken, "en", {
      fixing: true,
      chance: () => 0,
      step: "downloading the speech model",
      progress: 42,
      measured: "small loaded in 420 ms",
    });
    expect(line).toMatch(/speech weights are not on disk/);
    expect(line).toMatch(/downloading the speech model 42%/);
    expect(line).toMatch(/small loaded in 420 ms/);
  });

  it("keeps paths and links out of what she says", () => {
    const line = problemLine(
      diagnoseVoice({
        ...good,
        probes: [
          probe("stt-model", { detail: "missing C:\\Users\\x\\cache\\stt and https://host/x" }),
        ],
      }),
      "en",
      { fixing: true, chance: () => 0 },
    );
    expect(line).not.toMatch(/C:\\|https?:/);
  });

  it("a clean check says so once, with facts, in each register", () => {
    expect(cleanLine("en", { sttModel: "small", ttsEngine: "supertonic", probes: 7 })).toBe(
      "Voice is fine: speech small, voice supertonic, 7 checks passed.",
    );
    expect(cleanLine("hinglish", { sttModel: "base" })).toMatch(/^Voice theek hai: speech base/);
    expect(cleanLine("en", { optionalMissing: 2 })).toMatch(/2 optional extras not installed/);
  });

  it("after a repair the line names the exact step that stayed blocked", () => {
    const line = repairOutcomeLine(
      {
        steps: [
          { label: "speech engine", ok: true, skipped: false, error: "" },
          { label: "speech model", ok: false, skipped: false, error: "offline" },
        ],
        after: [{ label: "speech model", detail: "offline", fixable: true }],
        fixed: false,
      },
      "en",
    );
    expect(line).toMatch(/^Still blocked: speech model \(offline\)\./);
    expect(line).toMatch(/Done and checked: speech engine/);
    expect(line).not.toMatch(/\[Fix voice\]/);
    expect(
      repairOutcomeLine(
        {
          steps: [{ label: "speech model", ok: true, skipped: false, error: "" }],
          after: [],
          fixed: true,
        },
        "en",
        "model loaded in 420ms",
      ),
    ).toBe("Fixed: speech model. model loaded in 420ms.");
  });

  it("the budget-spent lines name what is blocked, not a bare button", () => {
    const source = read("src/lib/friday/voice-heal.ts");
    expect(source).not.toContain("[Fix voice]");
  });
});

describe("a repair runs its steps in order, awaits each and ends with the check", () => {
  const defect = (id: string, step: VoiceDefect["step"], installId = ""): VoiceDefect => ({
    id,
    label: id,
    kind: "install",
    step,
    installId,
    detail: "",
    fixable: true,
    fault: "none",
  });

  it("plans in a fixed order whatever order the defects arrive in", () => {
    const plan = planRepair([
      defect("a", "stt-worker"),
      defect("b", "stt-weights"),
      defect("c", "engine"),
      defect("d", "tts-weights", "supertonic-3"),
      defect("e", "none"),
    ]);
    expect(plan.map((step) => step.id)).toEqual([
      "engine",
      "stt-weights",
      "tts-weights",
      "stt-worker",
    ]);
    expect(plan[2]?.installIds).toEqual(["supertonic-3"]);
    expect(MAIN_STEPS).toEqual(["engine", "tts-engine", "stt-weights"]);
  });

  it("waits for each step, skips what needs a failed step, and takes the state from the recheck", async () => {
    const order: string[] = [];
    const events: RepairEvent[] = [];
    const plan = planRepair([
      defect("a", "engine"),
      defect("b", "stt-weights"),
      defect("c", "tts-engine"),
    ]);
    const report = await runVoiceRepair(plan, {
      run: async (step) => {
        order.push(`run:${step.id}`);
        await Promise.resolve();
        return step.id === "engine" ? { ok: false, error: "pip failed" } : { ok: true };
      },
      recheck: async () => {
        order.push("recheck");
        return [defect("x", "engine")];
      },
      onEvent: (event) => events.push(event),
    });
    expect(order).toEqual(["run:engine", "run:tts-engine", "recheck"]);
    expect(report.steps.map((step) => [step.id, step.ok, step.skipped])).toEqual([
      ["engine", false, false],
      ["tts-engine", true, false],
      ["stt-weights", false, true],
    ]);
    expect(report.fixed).toBe(false);
    expect(report.remaining).toHaveLength(1);
    expect(events.some((event) => event.phase === "skipped")).toBe(true);
  });

  it("is fixed only when the check after it finds nothing, and never throws", async () => {
    const fixed = await runVoiceRepair(planRepair([defect("a", "engine")]), {
      run: async () => ({ ok: true }),
      recheck: async () => [],
    });
    expect(fixed.fixed).toBe(true);
    const thrown = await runVoiceRepair(planRepair([defect("a", "engine")]), {
      run: async () => {
        throw new Error("boom");
      },
      recheck: async () => {
        throw new Error("check broke");
      },
    });
    expect(thrown.steps[0]).toMatchObject({ ok: false, error: "boom" });
    expect(thrown.fixed).toBe(false);
  });
});

describe("the main-process repair (electron/voice-repair.cjs)", () => {
  const { repairVoice, plannedSteps } = require_("../../electron/voice-repair.cjs") as {
    repairVoice: (
      request: { steps: string[]; size?: string; upgrade?: boolean },
      deps: Record<string, unknown>,
    ) => Promise<{
      ok: boolean;
      steps: Array<{ id: string; ok: boolean; skipped: boolean; error: string }>;
      check: { ok: boolean } | null;
    }>;
    plannedSteps: (steps: unknown) => string[];
  };

  const deps = (log: string[], over: Record<string, unknown> = {}) => ({
    stt: {
      install: async () => {
        log.push("install");
        return { ok: true };
      },
      repairWeights: async (size: string) => {
        log.push(`weights:${size}`);
        return { ok: true };
      },
    },
    neuralVoice: {
      status: async () => ({ available: false }),
      install: async () => {
        log.push("tts");
        return { ok: true };
      },
    },
    progress: (payload: { status: string }) => log.push(`progress:${payload.status}`),
    verify: async () => {
      log.push("verify");
      return { ok: true };
    },
    ...over,
  });

  it("runs the steps in fixed order, awaits each, reports progress, and ends with the check", async () => {
    const log: string[] = [];
    const result = await repairVoice(
      { steps: ["stt-weights", "tts-engine", "engine", "bogus"], size: "small" },
      deps(log),
    );
    expect(log.filter((line) => !line.startsWith("progress"))).toEqual([
      "install",
      "tts",
      "weights:small",
      "verify",
    ]);
    expect(log.filter((line) => line.startsWith("progress"))).toHaveLength(3);
    expect(result.ok).toBe(true);
    expect(plannedSteps(["stt-weights", "engine"])).toEqual(["engine", "stt-weights"]);
  });

  it("does not fetch the weights when the engine could not be installed", async () => {
    const log: string[] = [];
    const result = await repairVoice(
      { steps: ["engine", "stt-weights"] },
      deps(log, {
        stt: {
          install: async () => ({ ok: false, error: "no pip" }),
          repairWeights: async () => {
            log.push("weights");
            return { ok: true };
          },
        },
      }),
    );
    expect(log).not.toContain("weights");
    expect(result.ok).toBe(false);
    expect(result.steps[1]).toMatchObject({ skipped: true, ok: false });
    expect(log).toContain("verify");
  });

  it("a second press while one runs joins it", async () => {
    const log: string[] = [];
    const first = repairVoice({ steps: ["engine"] }, deps(log));
    const second = repairVoice({ steps: ["engine"] }, deps(log));
    await Promise.all([first, second]);
    expect(log.filter((line) => line === "install")).toHaveLength(1);
  });
});

describe("source contracts", () => {
  it("the check never downloads or deletes: only `download` brings the downloader", () => {
    const source = read("electron/voice-verify.cjs");
    expect(source).toContain("download = false");
    expect(source).toContain(
      '? { downloadModel: require("./model-download.cjs").downloadModel, verify: "hash" }',
    );
    // No other place in the check names the downloader.
    expect(source.match(/model-download\.cjs/g)).toHaveLength(1);
    expect(source).not.toContain("removeBad");
    expect(source).toContain("searched: searchedFolders");
  });

  it("voice:verify awaits the staged assets first and never takes `download` from the window", () => {
    const main = read("electron/main.cjs");
    const at = main.indexOf("async function runVoiceVerify(payload)");
    const body = main.slice(at, at + 1400);
    expect(body.indexOf("adoptStagedDownloads")).toBeGreaterThan(-1);
    expect(body.indexOf("adoptStagedDownloads")).toBeLessThan(body.indexOf("verifyVoiceRuntime"));
    expect(body).toContain("download: _ignored");
  });

  it("voice:repair is wired through preload, the bridge types and the IPC budget table", () => {
    expect(read("electron/main.cjs")).toContain('ipcMain.handle("voice:repair"');
    expect(read("electron/preload.cjs")).toContain('ipcRenderer.invoke("voice:repair"');
    expect(read("electron/ipc-budget-table.cjs")).toContain('"voice:repair": "long-job"');
    expect(read("src/lib/friday/desktop.ts")).toContain("repairVoice?:");
  });

  it("Auto never fetches a speech size behind the installed one unless the owner asked for it", () => {
    const stt = read("electron/stt.cjs");
    expect(stt).toContain("const askedSizes = new Set()");
    expect(stt).toContain("async function repairWeights(size, onEvent)");
  });

  it("the discarded installs are gone: a repair is an awaited, re-checked run", () => {
    const source = read("src/lib/friday/assistant-mode.ts");
    expect(source).not.toMatch(/void desktop\(\)\?\.installStt/);
    expect(source).not.toContain("\\nFix voice");
    expect(source).toContain("await runVoiceRepair(plan");
    expect(source).toContain("const after = await this.diagnoseNow");
  });

  it("the Fix controls show only for a real, fixable defect", () => {
    const auto = read("src/components/friday/AutoMode.tsx");
    expect(auto).toContain("voice.repair.fixable || faultIsFixable(healFault(voice.error))");
    const diagnostics = read("src/components/friday/VoiceDiagnostics.tsx");
    expect(diagnostics).toContain("voice.repair.fixable ||");
    expect(diagnostics).toContain("Optional extra");
  });

  it("a wake word before the engine is ready is a warm-up, not an error", () => {
    const source = read("src/lib/friday/assistant-mode.ts");
    expect(source).toContain("private noteSpeechNotReady()");
    expect(source).toContain('"Speech recognition is warming up"');
  });
});
