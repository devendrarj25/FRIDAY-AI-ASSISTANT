/**
 * A crashed speech worker is repaired by its machine cause (electron/voice-worker.cjs exitCause) and the CUDA block
 * (electron/stt.cjs cudaBlocked), never by reading its sentences: the CUDA runtime libraries are repaired before the
 * engine and only a repair that worked clears the block; the renderer reads the worker's codes first; the Intent card,
 * the tray and Voice diagnostics show no raw worker text and call a normal idle worker warming up.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyVoiceFault,
  earStatusFault,
  earWaitVerdict,
  healFault,
  isEarIdleStatus,
} from "../../src/lib/friday/voice-heal";
import { liveDefects } from "../../src/lib/friday/voice-readiness";
import { earIntentLine, listeningStatus } from "../../src/lib/friday/voice-health";
import { intentStatusLine } from "../../src/lib/friday/use-friday-live";
import { speechWorkerRows } from "../../src/lib/friday/voice-diagnostics-rows";
import { plannedEarSize } from "../../src/components/friday/ear-fault-panel-model";
import { failureCause } from "../../src/lib/friday/voice-recovery";

const read = (rel: string) => readFileSync(join(__dirname, "..", "..", rel), "utf8");
const require_ = createRequire(import.meta.url);

type RepairResult = {
  ok: boolean;
  steps: Array<{ id: string; ok: boolean; skipped: boolean; error: string; note?: string }>;
};

describe("electron/voice-repair.cjs repairs by the worker's codes", () => {
  const { repairVoice } = require_("../../electron/voice-repair.cjs") as {
    repairVoice: (
      request: { steps: string[] },
      deps: Record<string, unknown>,
    ) => Promise<RepairResult>;
  };
  const deps = (
    log: string[],
    codes: { blocked?: string; cause?: string },
    cudaLibs?: () => Promise<{ ok: boolean; error?: string }>,
  ) => ({
    stt: {
      cudaBlocked: () => codes.blocked || "",
      lastExitCause: () => codes.cause || "",
      clearCudaBlock: () => log.push("clear-block"),
      install: async (options: { keepCudaBlock?: boolean }) => {
        log.push(options.keepCudaBlock ? "install:keep-block" : "install");
        return { ok: true };
      },
      repairWeights: async () => ({ ok: true }),
    },
    neuralVoice: { status: async () => ({ available: true }), install: async () => ({ ok: true }) },
    ...(cudaLibs ? { cudaLibs } : {}),
    verify: async () => ({ ok: true }),
  });

  it("a CUDA block repairs the CUDA libraries first, clears the block, then installs the engine", async () => {
    const log: string[] = [];
    const result = await repairVoice(
      { steps: ["engine"] },
      deps(log, { blocked: "Could not locate cudnn_ops64_9.dll" }, async () => {
        log.push("cuda-libs");
        return { ok: true };
      }),
    );
    expect(log).toEqual(["cuda-libs", "clear-block", "install"]);
    expect(result.ok).toBe(true);
  });

  it("a crash with the cuda-libs cause and no block yet is repaired the same way", async () => {
    const log: string[] = [];
    await repairVoice(
      { steps: ["engine"] },
      deps(log, { cause: "cuda-libs" }, async () => {
        log.push("cuda-libs");
        return { ok: true };
      }),
    );
    expect(log).toEqual(["cuda-libs", "clear-block", "install"]);
  });

  it("a failed CUDA library repair keeps the block (speech stays on the CPU) and says why on the step", async () => {
    const log: string[] = [];
    const result = await repairVoice(
      { steps: ["engine"] },
      deps(log, { blocked: "cuDNN 9 did not load" }, async () => {
        log.push("cuda-libs");
        return { ok: false, error: "no network" };
      }),
    );
    expect(log).toEqual(["cuda-libs", "install:keep-block"]);
    expect(log).not.toContain("clear-block");
    expect(result.steps[0]).toMatchObject({ id: "engine", ok: true });
    expect(result.steps[0]?.note).toContain("speech stays on the CPU");
    expect(result.steps[0]?.note).toContain("no network");
  });

  it("no block and no CUDA cause: the CUDA libraries are not touched", async () => {
    const log: string[] = [];
    await repairVoice(
      { steps: ["engine"] },
      deps(log, { cause: "missing-module" }, async () => {
        log.push("cuda-libs");
        return { ok: true };
      }),
    );
    expect(log).toEqual(["install"]);
  });

  it("main wires the CUDA libraries through the Install Manager row and its gate", () => {
    const main = read("electron/main.cjs");
    const at = main.indexOf('ipcMain.handle("voice:repair"');
    const body = main.slice(at, at + 1600);
    expect(body).toContain("cudaLibs: async () =>");
    expect(body).toContain('const id = "CUDA runtime libraries";');
    expect(body).toContain('await gatedToolJob({ id, action: "repair" })');
    expect(body).toContain("toolchain.runJob(");
  });

  it("stt.cjs exposes the crash code and keeps the block when the repair asks for it", () => {
    const stt = read("electron/stt.cjs");
    expect(stt).toMatch(
      /function lastExitCause\(\) \{\s*return lastLocalLayers\.worker === "crashed"/,
    );
    expect(stt).toContain("if (options.keepCudaBlock !== true) clearCudaBlock();");
    const exported = require_("../../electron/stt.cjs") as { lastExitCause: () => string };
    expect(typeof exported.lastExitCause).toBe("function");
  });
});

describe("voice-heal reads the status codes before any sentence", () => {
  const base = { ready: false, engine: "faster-whisper", dependency: "ready" };

  it("idle, loading and unloaded workers are idle; crashed, failed or unknown are not", () => {
    expect(isEarIdleStatus({ ...base, worker: "stopped", inference: "unverified" })).toBe(true);
    expect(isEarIdleStatus({ ...base, worker: "ready", inference: "unverified" })).toBe(true);
    expect(isEarIdleStatus({ ...base, loading: { stage: "model", elapsedMs: 4000 } })).toBe(true);
    expect(isEarIdleStatus({ ...base, worker: "crashed", inference: "failed" })).toBe(false);
    expect(isEarIdleStatus({ ...base, worker: "stopped", inference: "failed" })).toBe(false);
    expect(isEarIdleStatus({ ...base, dependency: "missing", worker: "stopped" })).toBe(false);
    expect(isEarIdleStatus({ ...base, engine: "whisper.cpp", worker: "stopped" })).toBe(false);
    expect(isEarIdleStatus({ ...base })).toBe(false);
    expect(isEarIdleStatus({ ...base, ready: true, worker: "stopped" })).toBe(false);
    expect(isEarIdleStatus(null)).toBe(false);
  });

  it("a crash is repaired by its cause, with or without a CUDA block", () => {
    const crashed = { ...base, worker: "crashed", inference: "failed" };
    for (const cudaBlocked of ["cuDNN", ""])
      expect(earStatusFault({ ...crashed, exitCause: "cuda-libs", cudaBlocked })).toEqual({
        fault: "stt-dependency-incompatible",
        repair: "engine",
        idle: false,
      });
    expect(earStatusFault({ ...crashed, exitCause: "missing-module" })?.repair).toBe("engine");
    expect(earStatusFault({ ...crashed, exitCause: "memory" })).toMatchObject({
      fault: "stt-engine-crash",
      repair: "smaller-size",
    });
    expect(earStatusFault({ ...crashed, exitCause: "python" })?.repair).toBe("worker");
    expect(earStatusFault({ ...crashed })?.repair).toBe("worker");
  });

  it("the whisper.cpp fallback (Python's engine cannot run) repairs the engine; idle and missing are decided too", () => {
    expect(earStatusFault({ ...base, engine: "whisper.cpp", worker: "stopped" })).toMatchObject({
      fault: "stt-dependency-incompatible",
      repair: "engine",
    });
    expect(earStatusFault({ ...base, worker: "stopped", inference: "unverified" })).toMatchObject({
      fault: "none",
      idle: true,
    });
    expect(earStatusFault({ ...base, dependency: "missing" })).toMatchObject({
      fault: "stt-model-missing",
      repair: "engine",
    });
    expect(earStatusFault({ ...base, ready: true })?.repair).toBe("none");
    // Codes that decide nothing hand the decision back to the words.
    expect(earStatusFault({ ...base, worker: "stopped", inference: "failed" })).toBeNull();
    expect(earStatusFault(null)).toBeNull();
  });

  it("the whisper.cpp fallback sentence is the engine's fault, so Fix voice repairs the engine", () => {
    const line =
      "The speech engine in Python cannot run (No module named numpy), so the FRIDAY Ear fallback (whisper.cpp, base) hears instead until Fix voice repairs it.";
    expect(classifyVoiceFault(line)).toBe("stt-dependency-incompatible");
    expect(healFault(line)).toBe("stt-dependency-incompatible");
  });
});

describe("the self-check's speech defect follows the codes", () => {
  const facts = {
    micReady: true,
    micError: null,
    sttReady: false,
    sttError: "STT worker exited (code 3221225477): Could not locate cudnn_ops64_9.dll",
    ttsEngine: "sapi",
    ttsError: null,
  };
  const speech = (codes: Record<string, unknown> | null) =>
    liveDefects({ ...facts, sttCodes: codes }).find((d) => d.id === "speech");

  it("a CUDA crash is the speech engine step (the main process repairs the CUDA libraries in it)", () => {
    const defect = speech({
      engine: "faster-whisper",
      dependency: "ready",
      worker: "crashed",
      inference: "failed",
      exitCause: "cuda-libs",
    });
    expect(defect).toMatchObject({
      step: "engine",
      fixable: true,
      fault: "stt-dependency-incompatible",
    });
  });

  it("running out of memory is not a button: the detail names the smaller installed size", () => {
    const defect = speech({ dependency: "ready", worker: "crashed", exitCause: "memory" });
    expect(defect).toMatchObject({ step: "none", fixable: false, fault: "stt-engine-crash" });
    expect(defect?.detail).toContain("use a smaller installed size");
  });

  it("an unknown crash starts the worker again; with no codes the words still decide", () => {
    expect(speech({ dependency: "ready", worker: "crashed", exitCause: "unknown" })).toMatchObject({
      step: "stt-worker",
      fixable: true,
    });
    expect(speech(null)).toMatchObject({ step: "stt-worker", fault: "stt-engine-crash" });
  });
});

describe("the Intent card and the tray carry no raw worker text", () => {
  const raw = "STT worker exited (code 1, signal null) — not running yet";

  it("not ready is one plain line, a normal idle worker is warming up", () => {
    expect(earIntentLine("STT worker exited (code 1, signal SIGSEGV)")).toBe(
      "speech recognition not ready",
    );
    expect(
      earIntentLine("The speech worker is not running yet; it starts when listening starts."),
    ).toBe("speech recognition warming up");
    for (const reason of [raw, "code 1, signal 9", "not verified", ""]) {
      const line = intentStatusLine({
        voice: "unavailable",
        paused: false,
        micAvailable: true,
        sttReason: reason,
      });
      expect(line).not.toBe("");
      expect(line).not.toContain("code 1, signal");
      expect(line).not.toContain("not running yet");
      expect(line).not.toContain("(");
    }
  });

  it("an unavailable ear whose reason is idle reads as warming up on every surface, a real fault stays not ready", () => {
    const ear = {
      state: "unavailable" as const,
      rung: "local" as const,
      cause: "ear-missing" as const,
      reason: "",
      percent: null,
      nextTryS: null,
    };
    const input = { active: true, paused: false, muted: false, micAvailable: true, ear };
    const idle = listeningStatus({
      ...input,
      sttReason: "The speech model is loading (4 s).",
    });
    expect(idle.key).toBe("ear-preparing");
    expect(idle.intent).toBe("speech recognition warming up");
    expect(idle.tray).toBe("FRIDAY — speech recognition warming up");
    expect(idle.fix).toBe(false);
    expect(idle.needsYou).toBe(false);
    // A worker that is not loading (unloaded while idle, or not started yet) is resting: no "getting ready" spinner
    // stays on screen while nothing loads; the microphone listens and the ear loads on the next utterance.
    for (const reason of [
      "The speech model is not loaded (it unloads when idle); it loads again when listening starts.",
      "The speech worker is not running yet; it starts when listening starts.",
    ]) {
      const resting = listeningStatus({ ...input, sttReason: reason });
      expect(resting.key).toBe("listening");
      expect(resting.chip).toBeNull();
      expect(resting.coming).toBe(false);
      expect(resting.fix).toBe(false);
      expect(resting.needsYou).toBe(false);
      expect(resting.intent).not.toContain("not ready");
    }
    // A resting worker is no fault, so no repair starts it: Auto warms it again itself (a bounded number of times in a
    // row), instead of leaving "not running yet" with Fix voice on screen (the owner's run of 2026-12-20).
    const am = read("src/lib/friday/assistant-mode.ts");
    expect(am).toMatch(/const EAR_RESTING_RETRIES = 3;/);
    // The resting retries are capped only when main reports nothing more (voice-heal earWaitVerdict): a load main
    // reports is waited for without a cap, and neither path reports a failure.
    expect(am).toMatch(
      /const verdict = earWaitVerdict\(\s*state,\s*restingReason,\s*this\.earRestingTries,\s*EAR_RESTING_RETRIES,?\s*\);\s*if \(verdict !== "fail"\) \{[\s\S]{0,600}?if \(verdict === "rest"\) this\.earRestingTries \+= 1;[\s\S]{0,400}?this\.waitForEar\(\);/,
    );
    expect(
      earWaitVerdict({ worker: "stopped", dependency: "ready" }, "not running yet", 2, 3),
    ).toBe("rest");
    expect(
      earWaitVerdict({ worker: "stopped", dependency: "ready" }, "not running yet", 3, 3),
    ).toBe("fail");
    expect(am).toMatch(/this\.earRestingTries = 0;\s*this\.stopWakeOnly\(\);/);
    const crash = listeningStatus({
      ...input,
      ear: { ...ear, cause: "ear-worker-crash" as const },
      sttReason: raw,
    });
    expect(crash.key).toBe("ear-unavailable");
    expect(crash.intent).toBe("speech recognition not ready");
    expect(crash.tray).toBe("FRIDAY — speech recognition not ready");
    expect(crash.intent).not.toContain("code 1");
  });

  it("an ear fault is its own spoken cause", () => {
    expect(failureCause("STT worker exited (code 1): Could not locate cudnn_ops64_9.dll")).toBe(
      "ear",
    );
    expect(failureCause("The microphone is busy: another app is holding it.")).toBe("busy");
  });
});

describe("Voice diagnostics and the ear panel show the codes", () => {
  const budget = {
    ok: true,
    profile: "balanced",
    sttSize: "large-v3-turbo",
    sttDevice: "cuda",
    maxResidentModels: 2,
    speechBudgetGb: 4,
    idleUnloadMs: 600000,
    notes: [],
  };

  it("a CUDA block is a plain GPU speech row (not red), and a crash names its cause in red", () => {
    const rows = speechWorkerRows({
      phase: "ready",
      cache: null,
      budget,
      crash: { cause: "cuda-libs", line: "Could not locate cudnn_ops64_9.dll" },
      cudaBlocked: "Could not locate cudnn_ops64_9.dll",
    });
    const gpu = rows.find((row) => row.label === "GPU speech");
    expect(gpu?.value).toContain("off for now, speech runs on the CPU");
    expect(gpu?.value).toContain("Fix voice repairs the CUDA runtime libraries");
    expect(gpu?.bad).toBeUndefined();
    const crash = rows.find((row) => row.label === "speech worker stopped by");
    expect(crash).toEqual({
      label: "speech worker stopped by",
      value: "cuda-libs · Could not locate cudnn_ops64_9.dll",
      bad: true,
    });
    const clean = speechWorkerRows({ phase: "ready", cache: null, budget });
    expect(clean.find((row) => row.label === "speech worker stopped by")).toBeUndefined();
    expect(clean.find((row) => row.label === "GPU speech")?.value).toContain("on the GPU");
  });

  it("VoiceDiagnostics passes the worker's own codes to the rows", () => {
    const src = read("src/components/friday/VoiceDiagnostics.tsx");
    expect(src).toContain("crash: status?.exitCause");
    expect(src).toContain('cudaBlocked: status?.cudaBlocked || ""');
  });

  it("the ear panel's planned size is the owner's choice, else this PC's plan, else base", () => {
    expect(plannedEarSize("small", "large-v3-turbo")).toBe("small");
    expect(plannedEarSize("auto", "large-v3-turbo")).toBe("large-v3-turbo");
    expect(plannedEarSize("auto", "")).toBe("base");
    expect(plannedEarSize(undefined, null)).toBe("base");
    const panel = read("src/components/friday/EarFaultPanel.tsx");
    expect(panel).toContain("plannedSize: plannedEarSize(voice.sttSize, budgetSize)");
    expect(panel).toContain("desktopApi()?.voiceBudget?.()");
    expect(panel).not.toContain('"auto" ? "base"');
  });

  it("the Auto bar's error chip is neutral for a line no fault class names", () => {
    const src = read("src/components/friday/AutoMode.tsx");
    expect(src).toContain('const errorFault = voice.error ? healFault(voice.error) : "none";');
    expect(src).toMatch(
      /errorFault === "none"\s*\? "border-primary\/30 bg-primary\/5 text-primary"\s*: "border-destructive\/40 bg-destructive\/10 text-destructive"/,
    );
  });
});
