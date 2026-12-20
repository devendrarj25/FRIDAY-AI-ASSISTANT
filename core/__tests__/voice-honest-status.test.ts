/**
 * The voice status tells one fact once, in plain words: a normal idle or warm-up state of the speech worker is not a
 * fault (no crash class, no red row, no repair), a download line is never the microphone's fault, a caption never
 * repeats a sentence or ends in "..", the wake fallback with no trained model is normal (not red, no folder path),
 * Cancel lives in one place, and a speaking failure never hides a hearing fault. Pure functions: no Python, no
 * microphone, no Windows.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyVoiceFault,
  healFault,
  isEarFault,
  isEarIdleReason,
  micFaultText,
} from "../../src/lib/friday/voice-heal";
import { liveDefects, planRepair } from "../../src/lib/friday/voice-readiness";
import {
  diagnoseVoice,
  problemLine,
  repairOutcomeLine,
  sttDiagnosticsValue,
  ttsDiagnosticsValue,
  type SelfCheckInput,
} from "../../src/lib/friday/voice-selfcheck";
import { wakeEngineDoctorRow, type WakeEngineStatus } from "../../src/lib/friday/wake-engine";
import {
  earPanelModel,
  type EarPanelInput,
} from "../../src/components/friday/ear-fault-panel-model";
import { deriveEarView } from "../../src/lib/friday/ear-status";
import { EAR_LINES } from "../../src/lib/friday/ear-lines";
import { failureCause, voiceFailureLine } from "../../src/lib/friday/voice-recovery";

const source = (file: string) => readFileSync(join(__dirname, "../..", file), "utf8");

const IDLE = [
  "The speech worker is not running yet; it starts when listening starts.",
  "The speech model is not loaded (it unloads when idle); it loads again when listening starts.",
  "The speech model is loading (4 s).",
  "The speech engine is still loading (95 s). The first start on this PC can take a few minutes.",
];

describe("a normal idle or warm-up state of the speech worker is not a fault", () => {
  for (const text of IDLE) {
    it(`"${text.slice(0, 44)}" is no fault class and no repair class`, () => {
      expect(isEarIdleReason(text)).toBe(true);
      expect(classifyVoiceFault(text)).toBe("none");
      expect(healFault(text)).toBe("none");
      expect(isEarFault(text)).toBe(false);
    });
  }

  it("a worker that really stopped or crashed is still a crash", () => {
    expect(classifyVoiceFault("STT worker exited (code 1, signal none)")).toBe("stt-engine-crash");
    expect(classifyVoiceFault("The speech worker stopped; it starts again on the next try.")).toBe(
      "stt-engine-crash",
    );
    expect(isEarFault("Voice worker exited (code 1, signal none)")).toBe(true);
    expect(healFault("The speech model could not load.")).toBe("stt-model-missing");
  });

  it("the short 'speech recognition not ready' line in every language is the ear, and restarts the worker", () => {
    for (const line of Object.values(EAR_LINES["not-ready"])) {
      expect(healFault(line)).toBe("stt-engine-crash");
      expect(healFault(`${line}.`)).toBe("stt-engine-crash");
    }
  });

  it("the voice self-check still restarts a worker that is not running while the voice wants it", () => {
    const [defect] = liveDefects({
      micReady: true,
      micError: null,
      sttReady: false,
      sttError: IDLE[0] as string,
      ttsEngine: "sapi",
      ttsError: null,
    });
    expect(defect).toMatchObject({ step: "stt-worker", fault: "stt-engine-crash" });
  });

  it("Voice diagnostics reads an idle worker as idle, a real fault as not verified", () => {
    const idle = sttDiagnosticsValue({
      engine: "faster-whisper",
      model: "small",
      ready: false,
      lastError: IDLE[0] as string,
    });
    expect(idle).toBe("faster-whisper · small · idle, loads when listening starts");
    expect(
      sttDiagnosticsValue({
        engine: "faster-whisper",
        model: "small",
        ready: false,
        lastError: "Voice worker exited (code 1)",
      }),
    ).toContain("not verified");
    expect(
      sttDiagnosticsValue({
        engine: "faster-whisper",
        model: "small",
        ready: true,
        lastLatencyMs: 420,
      }),
    ).toBe("faster-whisper · small · verified · 420ms");
    // The row is red only for a real fault (the same healFault rule the component uses).
    const diag = source("src/components/friday/VoiceDiagnostics.tsx");
    expect(diag).toContain('healFault(voice.stt.lastError || "") !== "none"');
  });
});

describe("only a microphone fault is handed to the microphone part", () => {
  it("download, speech and voice lines are not the microphone's", () => {
    for (const text of [
      "Model download ho raha hai. Listening rukegi tab tak.",
      "downloading",
      "The speech worker is not running yet; it starts when listening starts.",
      "Voice worker exited (code 1, signal none)",
      "voice output failed — no speech engine could speak the reply",
      "",
    ])
      expect(micFaultText(text)).toBeNull();
  });

  it("microphone lines keep their text", () => {
    for (const text of [
      "no working microphone",
      "Microphone permission denied",
      "no audio frames from the microphone",
      "The microphone is busy: another app is holding it",
      "the input level is too quiet",
    ])
      expect(micFaultText(text)).toBe(text);
  });

  it("a working microphone with a download line on screen is not reported broken", () => {
    const result = diagnoseVoice({
      micReady: true,
      micError: micFaultText("Model download ho raha hai. Listening rukegi tab tak."),
      sttReady: true,
      sttModel: "small",
      sttError: null,
      ttsEngine: "sapi",
      ttsError: null,
      wakeReady: false,
      wakeEngine: "transcript",
      probes: [],
    });
    expect(result.parts.find((part) => part.id === "microphone")?.ok).toBe(true);
  });

  it("assistant-mode reads the microphone part through the allowlist", () => {
    const am = source("src/lib/friday/assistant-mode.ts");
    expect(am).toContain("return micFaultText(fault);");
  });
});

describe("a caption says each sentence once, with one full stop", () => {
  const input = (sttError: string): SelfCheckInput => ({
    micReady: true,
    micError: null,
    sttReady: false,
    sttModel: "small",
    sttError,
    ttsEngine: "sapi",
    ttsError: null,
    wakeReady: false,
    wakeEngine: "transcript",
    probes: [],
  });

  it("a detail that ends in a full stop, measured again, is said once without '..'", () => {
    const detail = "The speech worker stopped; it starts again on the next try.";
    for (const register of ["en", "hinglish", "hi"] as const) {
      const line = problemLine(diagnoseVoice(input(detail)), register, {
        fixing: false,
        measured: detail,
        chance: () => 0,
      });
      expect(line).not.toContain("..");
      expect(line.match(/starts again on the next try/g)).toHaveLength(1);
    }
  });

  it("assistant-mode no longer passes the defect's own detail as the measurement", () => {
    const am = source("src/lib/friday/assistant-mode.ts");
    expect(am).not.toContain("measured: blocked.detail");
  });

  it("a repair outcome with a reason that ends in a full stop has no '..'", () => {
    const report = {
      steps: [{ label: "speech recognition", ok: false, skipped: false, error: "could not load." }],
      after: [{ label: "speech recognition", detail: "", fixable: true }],
      fixed: false,
    };
    for (const register of ["en", "hinglish", "hi"] as const) {
      const line = repairOutcomeLine(
        report,
        register,
        "The speech model is still loading (140 s).",
      );
      expect(line).not.toContain("..");
      expect(line).not.toContain(".)");
      expect(line).toContain("still loading (140 s)");
    }
    const fixed = repairOutcomeLine(
      {
        steps: [{ label: "speech recognition", ok: true, skipped: false, error: "" }],
        after: [],
        fixed: true,
      },
      "en",
      "Heard the probe clip in 420 ms.",
    );
    expect(fixed).toBe("Fixed: speech recognition. Heard the probe clip in 420 ms.");
  });
});

describe("the wake fallback with no trained model is normal", () => {
  const base: WakeEngineStatus = {
    engine: "transcript",
    installed: true,
    ready: false,
    model: null,
    modelDir: "D:\\FRIDAY-AI-ASSISTANT\\models\\wake",
    wakeWord: "friday",
    reason:
      "No wake model for \u201cfriday\u201d. Drop a trained friday.onnx into D:\\FRIDAY-AI-ASSISTANT\\models\\wake.",
  };

  it("no model is neither red nor a path", () => {
    const row = wakeEngineDoctorRow(base);
    expect(row.bad).toBe(false);
    expect(row.value).toBe("transcript fallback (normal: no trained wake model yet)");
    expect(row.value).not.toMatch(/[A-Za-z]:\\/);
    expect(wakeEngineDoctorRow({ ...base, installed: false, reason: null }).bad).toBe(false);
  });

  it("an installed model that failed or is damaged stays red, without the folder path", () => {
    const row = wakeEngineDoctorRow({
      ...base,
      model: "D:\\FRIDAY-AI-ASSISTANT\\models\\wake\\friday.onnx",
      reason:
        "the linear wake model could not be read from D:\\FRIDAY-AI-ASSISTANT\\models\\wake\\friday.onnx",
    });
    expect(row.bad).toBe(true);
    expect(row.value).not.toMatch(/[A-Za-z]:\\/);
    expect(row.value).toContain("the wake model folder");
  });

  it("a missing embedding model is still a defect", () => {
    const row = wakeEngineDoctorRow({
      ...base,
      reason: "the wake embedding model wake-embed.onnx is not installed in X; install it",
    });
    expect(row.bad).toBe(true);
    expect(row.value).toContain("embedding model not installed");
  });
});

describe("Cancel and the download progress live in one place", () => {
  const panel = (over: Partial<EarPanelInput>, download = true) =>
    earPanelModel({
      ear: download
        ? deriveEarView({ ready: false, download: { stage: "download", percent: 40 } })
        : deriveEarView({ ready: false, reason: "Voice worker exited (code 1)", needsYou: true }),
      active: true,
      repairRunning: true,
      canRepair: true,
      online: true,
      installedSizes: [],
      chosenSize: "auto",
      plannedSize: "small",
      ...over,
    });

  it("with the download chip on screen the panel shows no second progress row and no second Cancel", () => {
    expect(panel({ downloadShown: true })).toEqual({ page: "none" });
    const withSize = panel({ downloadShown: true, installedSizes: ["base"] });
    expect(withSize).toMatchObject({ page: "show", cancel: false, live: "" });
  });

  it("without the chip the panel keeps its own Cancel while a repair runs", () => {
    expect(panel({ downloadShown: false })).toMatchObject({ page: "show", cancel: true });
  });

  it("a fault panel shown beside the chip has no Cancel of its own", () => {
    expect(panel({ downloadShown: true }, false)).toMatchObject({ page: "show", cancel: false });
    expect(panel({ downloadShown: false }, false)).toMatchObject({ page: "show", cancel: true });
  });

  it("EarFaultPanel reads the chip from the download state", () => {
    const view = source("src/components/friday/EarFaultPanel.tsx");
    expect(view).toContain("downloadShown,");
    expect(view).toContain('state.download.stage !== "failed"');
  });
});

describe("a speaking failure and a hearing fault are both kept", () => {
  it("a crashed ear and a failed voice plan both repairs, the speaking one named as such", () => {
    const defects = liveDefects({
      micReady: true,
      micError: null,
      sttReady: false,
      sttError: "Voice worker exited (code 1, signal none)",
      ttsEngine: "none",
      ttsError: "no speech engine could speak the reply",
    });
    const plan = planRepair(defects);
    expect(plan.map((step) => step.id)).toEqual(["tts-engine", "stt-worker"]);
    expect(plan[0]?.label).toBe("speaking voice engine");
    expect(plan[1]?.label).toBe("speech recognition");
  });

  it("Voice diagnostics names why no voice could speak", () => {
    expect(
      ttsDiagnosticsValue({
        engine: "none",
        lastError: "no speech engine could speak the reply (Supertonic did not start).",
      }),
    ).toBe("NONE · no speech engine could speak the reply (Supertonic did not start)");
    expect(ttsDiagnosticsValue({ engine: null })).toBe("not used yet");
    expect(ttsDiagnosticsValue({ engine: "sapi", voice: "Heera" })).toBe("SAPI · Heera");
  });

  it("assistant-mode keeps a hearing fault on the error line when the voice fails, and says an ear fault as one", () => {
    const am = source("src/lib/friday/assistant-mode.ts");
    expect(am).toContain("this.showVoiceOutputFailure(noVoiceFailure(spoken, failureReason));");
    expect(am).not.toMatch(/this\.state\.error = noVoiceFailure\(/);
    // The ear fault is its own cause ("ear"), so it is said as the ear, never as "voice failed".
    expect(am).toContain("const cause = failureCause(message);");
    expect(am).toContain(
      "const spoken = voiceFailureLine(cause, this.spokenCauses.size + 1, lang);",
    );
    expect(failureCause("STT worker exited (code 1): Could not locate cudnn_ops64_9.dll")).toBe(
      "ear",
    );
    expect(failureCause("Speech recognition not ready")).toBe("ear");
    expect(
      failureCause("The speech worker is not running yet; it starts when listening starts."),
    ).toBe("voice");
    expect(voiceFailureLine("ear", 3, "en")).toBe(`${EAR_LINES["not-ready"].en}.`);
    // The wake-before-ready line is short; the raw worker words stay in Voice diagnostics.
    expect(am).not.toContain("`speech recognition not ready (${failure})`");
  });
});

describe("review: the honest wake row and the microphone part hold in every case", () => {
  const assistant = source("src/lib/friday/assistant-mode.ts");
  const base: WakeEngineStatus = {
    engine: "transcript",
    installed: true,
    ready: false,
    model: null,
    modelDir: null,
    wakeWord: "friday",
    reason: null,
  };

  it("a Windows folder with a space in it is scrubbed whole", () => {
    const row = wakeEngineDoctorRow({
      ...base,
      reason:
        "No wake model for \u201cfriday\u201d. Drop a trained friday.onnx into C:\\Users\\Dev Singh\\FRIDAY\\models\\wake.",
    });
    expect(row.bad).toBe(false);
    expect(row.value).not.toMatch(/Singh|Users/);
    const broken = wakeEngineDoctorRow({
      ...base,
      model: "C:\\Users\\Dev Singh\\FRIDAY\\models\\wake\\friday.onnx",
      reason: "the wake embedding model e.onnx is not the one this wake head was trained with",
    });
    expect(broken.bad).toBe(true);
  });

  it("a model that is only a candidate is not red, even when its notes say error", () => {
    const row = wakeEngineDoctorRow({
      ...base,
      model: "friday.onnx",
      reason:
        "the FRIDAY wake model is a candidate that has not met its held-out targets (false-accept error rate too high)",
    });
    expect(row.bad).toBe(false);
    expect(row.value).toContain("candidate");
  });

  it("a wake engine that cannot run at all is red, and an unknown reason is shown, not called normal", () => {
    expect(
      wakeEngineDoctorRow({
        ...base,
        installed: false,
        reason: "Python 3.12+ was not found — install it from Install Manager.",
      }).bad,
    ).toBe(true);
    expect(wakeEngineDoctorRow({ ...base, reason: "wake probe failed" }).bad).toBe(true);
    const odd = wakeEngineDoctorRow({ ...base, reason: "something new" });
    expect(odd.value).toContain("something new");
  });

  it("a ready model is named by its file, not its folder", () => {
    const row = wakeEngineDoctorRow({
      ...base,
      engine: "friday-embed",
      ready: true,
      model: "D:\\FRIDAY\\models\\wake\\friday.onnx",
    });
    expect(row).toEqual({ value: "friday-embed · friday.onnx", bad: false });
  });

  it("a microphone line in Hindi or Hinglish stays the microphone's", () => {
    expect(
      micFaultText("माइक्रोफ़ोन बंद है। Windows सेटिंग में अनुमति दें, फिर दोबारा कोशिश करें।"),
    ).not.toBeNull();
    expect(micFaultText("कोई माइक्रोफ़ोन नहीं मिला। एक लगाइए।")).not.toBeNull();
    expect(micFaultText("Koi microphone nahi mila. Ek laga do.")).not.toBeNull();
    expect(
      micFaultText(
        "बोली पहचानने वाला मॉडल अभी इस PC पर नहीं है। मैं उसे खुद ला रही हूँ; आप Retry भी दबा सकते हैं।",
      ),
    ).toBeNull();
  });

  it("assistant-mode keeps its own microphone line, marks the ear line, and ends a Hindi line with a danda", () => {
    expect(assistant).toMatch(
      /private micFaultOf\(fault: string\)[\s\S]{0,300}this\.micErrorLine && fault === this\.micErrorLine\) return fault;/,
    );
    expect(assistant).toMatch(
      /this\.state\.error = this\.state\.status;[\s\S]{0,200}this\.sttErrorLine = this\.state\.error;/,
    );
    // The spoken ear line ends with a danda in Hindi and a full stop otherwise (voice-recovery "ear" lines).
    for (const salt of [1, 2, 7]) {
      expect(voiceFailureLine("ear", salt, "hi")).toBe(`${EAR_LINES["not-ready"].hi}\u0964`);
      expect(voiceFailureLine("ear", salt, "hinglish")).toBe(`${EAR_LINES["not-ready"].hinglish}.`);
      expect(voiceFailureLine("ear", salt, "en")).toBe(`${EAR_LINES["not-ready"].en}.`);
    }
  });
});
