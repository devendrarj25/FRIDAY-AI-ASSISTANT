/**
 * The self-check says one honest, whole sentence (F13): a long detail is cut at the last whole word and ends in "…"
 * (the owner heard "a few minut"), the same slow load read twice with different seconds is one fact (he heard it
 * doubled), a repair that ends with the model still loading reports progress, never "Still blocked", and a check
 * while the ear gets ready finds no speech defect and offers no Fix.
 */
import { describe, expect, it } from "vitest";
import {
  diagnoseVoice,
  loadingProgressLine,
  plainDetail,
  repairOutcomeLine,
  type SelfCheckInput,
} from "../../src/lib/friday/voice-selfcheck";

describe("plainDetail", () => {
  it("cuts a long detail at the last whole word and marks the cut", () => {
    const long =
      "The speech engine is still starting after 205 s while the model loads from disk, which can take a few minutes on this PC";
    const out = plainDetail(long);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(91);
    const words = out.slice(0, -1).split(" ");
    // Every word kept is a whole word of the original.
    for (const word of words) expect(long.split(" ")).toContain(word);
    expect(out).not.toMatch(/minut…$/);
  });

  it("keeps a short detail whole, strips paths, URLs and the closing stop", () => {
    expect(plainDetail("model loaded.")).toBe("model loaded");
    expect(plainDetail("see C:\\Users\\x\\FRIDAY\\log.txt now")).toBe("see now");
    expect(plainDetail("open https://example.com/a for help")).toBe("open for help");
  });
});

describe("repairOutcomeLine dedupes a slow load read twice", () => {
  const report = {
    steps: [{ label: "restart the speech worker", ok: false, skipped: false, error: "" }],
    after: [{ label: "speech recognition", detail: "is loading (205 s)", fixable: true }],
    fixed: false,
  };

  it("says the load once when only its seconds changed", () => {
    const line = repairOutcomeLine(report, "en", "The speech model is still loading (223 s)");
    expect(line.match(/loading/g)?.length).toBe(1);
    expect(line).not.toMatch(/\.\./);
  });

  it("never gives a cut detail a second stop", () => {
    const line = repairOutcomeLine(
      {
        ...report,
        after: [{ label: "speech recognition", detail: "x ".repeat(80), fixable: true }],
      },
      "en",
      "",
    );
    expect(line).not.toMatch(/…\./);
  });
});

describe("loadingProgressLine", () => {
  it("names the engine, model, device, stage and seconds in every register", () => {
    const facts = { model: "large-v3-turbo", device: "cuda", stage: "loading", seconds: 12.4 };
    expect(loadingProgressLine("en", facts)).toBe(
      "Speech model still loading: faster-whisper large-v3-turbo, GPU, loading, 12 s.",
    );
    expect(loadingProgressLine("hinglish", facts)).toBe(
      "Speech model abhi load ho raha hai: faster-whisper large-v3-turbo, GPU, loading, 12 s.",
    );
    expect(loadingProgressLine("hi", facts)).toContain("faster-whisper large-v3-turbo, GPU");
  });

  it("names the slot holder while waiting, and leaves unknown facts out", () => {
    expect(
      loadingProgressLine("en", {
        stage: "waiting-slot",
        waitingFor: "qwen3:8b warm",
        device: "cpu",
      }),
    ).toBe("Speech model still loading: faster-whisper, CPU, waiting for qwen3:8b warm.");
    expect(loadingProgressLine("en", {})).toBe("Speech model still loading: faster-whisper.");
    expect(loadingProgressLine("en", {})).not.toMatch(/blocked/i);
  });
});

describe("diagnoseVoice while the ear gets ready", () => {
  const input: SelfCheckInput = {
    micReady: true,
    micError: null,
    sttReady: false,
    sttModel: "large-v3-turbo",
    sttError: "The speech model is loading (40 s)",
    sttCodes: { engine: "faster-whisper", stage: "loading", dependency: "ok" },
    ttsEngine: "supertonic",
    ttsError: null,
    wakeReady: false,
    wakeEngine: "transcript",
    probes: [],
  };

  it("reports progress: no speech defect, no Fix control", () => {
    const result = diagnoseVoice({ ...input, sttGettingReady: true });
    expect(result.gettingReady).toBe(true);
    expect(result.fixable).toBe(false);
    expect(result.defects).toEqual([]);
    expect(result.ok).toBe(true);
    const speech = result.parts.find((part) => part.id === "speech");
    expect(speech?.detail).toMatch(/^getting ready/);
    expect(speech?.optional).toBe(true);
  });

  it("a crash during the load is still a defect, whatever the caller says", () => {
    const result = diagnoseVoice({
      ...input,
      sttGettingReady: true,
      sttCodes: { engine: "faster-whisper", worker: "crashed", exitCause: "memory" },
      sttError: "speech worker crashed",
    });
    expect(result.gettingReady).toBeUndefined();
    expect(result.ok).toBe(false);
  });
});
