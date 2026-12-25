/**
 * A loading or resting ear is never a failure (the owner's run of 2026-12-21: the strip turned red with VOICE ERROR,
 * a repair ran and a failure was spoken while the faster-whisper model was still loading).
 *
 * The renderer reads the main process's facts (stage, a load in flight, the package check not answered, an idle or
 * warm-up reason) through one test, `earGettingReady`, and one verdict, `earWaitVerdict`: wait, warm again a few
 * times, or fail. Only a real fault (a crash, a failed or stalled load, a missing package) fails. Pure helpers are
 * checked directly; the Auto wiring is read from the source.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EAR_READYING_STAGES,
  earGettingReady,
  earLoadingNow,
  earWaitVerdict,
  healFault,
  isEarIdleReason,
  isEarIdleStatus,
} from "../../src/lib/friday/voice-heal";
import { superviseVoice, STUCK_AFTER_MS } from "../../src/lib/friday/voice-supervisor";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("earGettingReady: the one test for an ear on its way", () => {
  it("is true for every readying stage main reports, and for the package check not answered yet", () => {
    for (const stage of ["starting", "waiting-slot", "loading", "warming", "resting"]) {
      expect(EAR_READYING_STAGES).toContain(stage);
      expect(earGettingReady({ engine: "faster-whisper", ready: false, stage })).toBe(true);
    }
    expect(earGettingReady({ engine: "faster-whisper", ready: false, dependency: "unknown" })).toBe(
      true,
    );
    expect(earGettingReady({ ready: false, loading: { stage: "model", elapsedMs: 1000 } })).toBe(
      true,
    );
  });

  it("reads the new idle and loading words of main (plan restart, check timeout, the load slot)", () => {
    for (const reason of [
      "Speech worker restarting on the cuda (plan changed)",
      "speech check timed out; trying again",
      "waiting for qwen3:8b warm to finish loading",
      "The speech model is loading (12 s)",
    ]) {
      expect(isEarIdleReason(reason)).toBe(true);
      expect(healFault(reason)).toBe("none");
      expect(earGettingReady({ engine: "faster-whisper", ready: false }, reason)).toBe(true);
    }
  });

  it("is false for a ready ear, a crash, a failed or stalled load and a missing package", () => {
    expect(earGettingReady({ ready: true, stage: "ready" })).toBe(false);
    expect(earGettingReady({ worker: "crashed", stage: "loading" })).toBe(false);
    expect(earGettingReady({ inference: "failed", stage: "loading" })).toBe(false);
    expect(earGettingReady({ stage: "failed" }, "is loading (300 s)")).toBe(false);
    expect(earGettingReady({ dependency: "missing", stage: "loading" })).toBe(false);
    expect(
      earGettingReady({ engine: "faster-whisper", ready: false }, "could not load the model"),
    ).toBe(false);
  });

  it("an older main that names a fallback rung as the engine is read by its words only", () => {
    expect(earGettingReady({ engine: "windows-speech", stage: "loading" }, "")).toBe(false);
    expect(earGettingReady({ engine: "windows-speech" }, "not running yet")).toBe(true);
  });

  it("a resting stage is getting ready but not loading now; a loading stage is both", () => {
    expect(earLoadingNow({ stage: "resting" })).toBe(false);
    expect(earLoadingNow({ stage: "loading" })).toBe(true);
    expect(earLoadingNow({ stage: "waiting-slot" })).toBe(true);
    expect(isEarIdleStatus({ stage: "warming", dependency: "ok" })).toBe(true);
    expect(isEarIdleStatus({ stage: "warming", dependency: "missing" })).toBe(false);
  });
});

describe("earWaitVerdict: wait, warm again, or fail", () => {
  it("waits with no cap while main reports the ear on its way, however many tries went by", () => {
    expect(earWaitVerdict({ stage: "loading" }, "", 99, 3)).toBe("wait");
    expect(earWaitVerdict({ stage: "starting" }, "", 99, 3)).toBe("wait");
    expect(earWaitVerdict({ stage: "waiting-slot" }, "", 99, 3)).toBe("wait");
    expect(earWaitVerdict({ stage: "warming" }, "", 99, 3)).toBe("wait");
    expect(
      earWaitVerdict(
        { stage: "resting", restarting: "Speech worker restarting on the GPU (plan changed)" },
        "",
        99,
        3,
      ),
    ).toBe("wait");
    expect(earWaitVerdict({ dependency: "unknown" }, "", 99, 3)).toBe("wait");
    expect(
      earWaitVerdict(
        { engine: "faster-whisper" },
        "Speech worker restarting on the cuda (plan changed)",
        99,
        3,
      ),
    ).toBe("wait");
  });

  it("warms a resting worker again a bounded number of times when main reports nothing more", () => {
    const resting = { engine: "faster-whisper", worker: "stopped", dependency: "ready" };
    expect(earWaitVerdict(resting, "not running yet", 0, 3)).toBe("rest");
    expect(earWaitVerdict(resting, "not running yet", 2, 3)).toBe("rest");
    expect(earWaitVerdict(resting, "not running yet", 3, 3)).toBe("fail");
  });

  it("a resting stage alone is warmed again a bounded number of times, never waited on for ever", () => {
    // main's "resting" is every ear that is neither loading nor failed (a model not on disk too): it is capped.
    expect(earWaitVerdict({ stage: "resting" }, "", 0, 3)).toBe("rest");
    expect(earWaitVerdict({ stage: "resting" }, "not running yet", 2, 3)).toBe("rest");
    expect(earWaitVerdict({ stage: "resting" }, "", 3, 3)).toBe("fail");
    expect(earWaitVerdict({ stage: "resting" }, "not running yet", 99, 3)).toBe("fail");
  });

  it("a resting worker that names a fault is not getting ready and fails at once", () => {
    const killed =
      "STT worker stopped: it missed its deadline (deadline); it starts again on the next try";
    expect(earGettingReady({ engine: "faster-whisper", stage: "resting" }, killed)).toBe(false);
    expect(earWaitVerdict({ engine: "faster-whisper", stage: "resting" }, killed, 0, 3)).toBe(
      "fail",
    );
    expect(
      earGettingReady({ engine: "faster-whisper", stage: "resting" }, "could not load the model"),
    ).toBe(false);
  });

  it("fails a real fault at once", () => {
    expect(earWaitVerdict({ worker: "crashed", exitCause: "cuda-libs" }, "", 0, 3)).toBe("fail");
    expect(earWaitVerdict({ dependency: "missing" }, "", 0, 3)).toBe("fail");
    expect(earWaitVerdict({ stage: "failed" }, "", 0, 3)).toBe("fail");
  });
});

describe("Auto never reports a loading or idle ear as a failure", () => {
  const am = source("src/lib/friday/assistant-mode.ts");

  it("the start branch for a waiting ear clears the error, waits and spends no repair", () => {
    const branch =
      /const verdict = earWaitVerdict\([^)]*\);\s*if \(verdict !== "fail"\) \{([\s\S]*?)return;\s*\}/.exec(
        am,
      )?.[1] ?? "";
    expect(branch).toContain('this.to("error")');
    expect(branch).toContain("this.state.error = null");
    expect(branch).toContain('this.line("preparing-model")');
    expect(branch).toContain("this.waitForEar()");
    expect(branch).toContain("this.armWakeOnly()");
    expect(branch).not.toContain("reportFailure");
    expect(branch).not.toContain("scheduleSttRecovery");
    expect(branch).not.toContain("speak(");
    // The reason comes from the faster-whisper facts, whatever rung the ladder named.
    expect(am).toContain("const restingReason = state.reason || sttNotReadyReason(state);");
  });

  it("an idle class during live Auto waits for the ear instead of being dropped", () => {
    expect(am).toMatch(
      /if \(named === "none"\) \{[\s\S]{0,400}?if \(this\.state\.mode === "auto" && isEarIdleReason\(reason\)\) this\.waitForEar\(\);\s*return;/,
    );
  });

  it("the supervisor is told the ear is getting ready, and the automatic check waits for it", () => {
    expect(am).toContain("earGettingReady: this.earGettingReadyNow(),");
    expect(am).toContain(
      "if (this.recognitionPending || this.earGettingReadyNow()) this.autoCheckWaiting = true;",
    );
    expect(am).toContain("if (this.autoCheckWaiting && !this.earGettingReadyNow()) {");
  });

  it("a repair that ends with the ear still loading reports progress and speaks no failure", () => {
    expect(am).toContain("const stillLoading = !report.fixed && this.earGettingReadyNow();");
    expect(am).toContain("? loadingProgressLine(register, {");
    expect(am).toContain("if (!stillLoading) this.speak(line, { keepWhileBooting: true });");
  });
});

describe("the supervisor leaves a slow first start alone", () => {
  const base = {
    mode: "auto" as const,
    paused: false,
    brainActive: false,
    speechQueued: false,
    speaking: false,
    downloading: false,
  };

  it("TRANSCRIBING and ERROR past their limits act, unless the ear is getting ready", () => {
    for (const state of ["TRANSCRIBING", "ERROR"] as const) {
      const ageMs = (STUCK_AFTER_MS[state] ?? 60_000) + 1000;
      expect(superviseVoice({ ...base, state, ageMs }).act).toBe(true);
      expect(superviseVoice({ ...base, state, ageMs, earGettingReady: true }).act).toBe(false);
    }
  });
});
