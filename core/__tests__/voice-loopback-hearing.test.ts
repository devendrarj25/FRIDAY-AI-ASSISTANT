/**
 * The voice check no longer turns a hearing ear off: the quiet hearing levels are advice, the check can ask the
 * speech worker that is already loaded (a silent loopback of the local voice's own clip: no microphone, no speaker,
 * no second model load) and the process-based tests run on the same device the live worker uses.
 * Fakes only: no Python, no model, no audio device, no Windows.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const verify = req("../../electron/voice-verify.cjs");
const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** Two seconds of a 220 Hz tone as 16-bit mono PCM at 24 kHz. */
function tone(rate = 24000, seconds = 2): Buffer {
  const count = rate * seconds;
  const pcm = Buffer.alloc(count * 2);
  for (let at = 0; at < count; at += 1) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * at) / rate) * 12000), at * 2);
  }
  return pcm;
}

const PHRASE = "Friday what time is it";

describe("which hearing levels decide whether the ear works", () => {
  it("only the normal level (peak 0.5) is required; the two quiet ones are advice", () => {
    expect(verify.levelRequired(0.5)).toBe(true);
    expect(verify.levelRequired(0.05)).toBe(false);
    expect(verify.levelRequired(0.008)).toBe(false);
  });

  it("the process-based rows use the same rule and keep their ids", () => {
    const src = read("electron/voice-verify.cjs");
    expect(src).toMatch(/id: `hearing-level-\$\{row\.level\}`/);
    expect(src).toMatch(/required: levelRequired\(row\.level\)/);
    expect(src).not.toMatch(/required: true,\s*detail: row\.ok/);
  });
});

describe("the silent loopback through the running engine", () => {
  it("speaks into memory, scales the clip to each level and asks the live ear three times", async () => {
    const asked: Array<Record<string, unknown>> = [];
    const spoke: Array<Record<string, unknown>> = [];
    const loop = await verify.loopbackHearing({
      speakPcm: async (request: Record<string, unknown>) => {
        spoke.push(request);
        return { ok: true, pcm: tone(), sampleRate: 24000 };
      },
      transcribe: async (request: Record<string, unknown>) => {
        asked.push(request);
        return { ok: true, text: PHRASE, engine: "faster-whisper" };
      },
    });
    expect(spoke).toHaveLength(1);
    expect(asked).toHaveLength(3);
    // No microphone and no speaker: the live worker is asked with a provisional, local-only decode.
    for (const request of asked) {
      expect(request).toMatchObject({ localOnly: true, provisional: true, mime: "audio/wav" });
    }
    const rows = verify.loopbackRows(loop);
    expect(rows.map((row: { id: string }) => row.id)).toEqual([
      "hearing-level-0.5",
      "hearing-level-0.05",
      "hearing-level-0.008",
    ]);
    expect(rows.map((row: { required: boolean }) => row.required)).toEqual([true, false, false]);
    expect(rows.every((row: { ok: boolean }) => row.ok)).toBe(true);
  });

  it("hands over a 16 kHz mono WAV whose loudest sample sits at the level", async () => {
    const peaks: number[] = [];
    await verify.loopbackHearing({
      speakPcm: async () => ({ ok: true, pcm: tone(22050), sampleRate: 22050 }),
      transcribe: async (request: { audioBytes: Buffer }) => {
        const wav = Buffer.from(request.audioBytes);
        expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
        expect(wav.readUInt32LE(24)).toBe(16000);
        expect(wav.readUInt16LE(22)).toBe(1);
        let top = 0;
        for (let at = 44; at + 1 < wav.length; at += 2)
          top = Math.max(top, Math.abs(wav.readInt16LE(at)));
        peaks.push(top / 32767);
        return { ok: true, text: PHRASE };
      },
    });
    expect(peaks[0]).toBeCloseTo(0.5, 2);
    expect(peaks[1]).toBeCloseTo(0.05, 2);
    expect(peaks[2]).toBeCloseTo(0.008, 2);
  });

  it("a missed quiet level is advice: the required level still passes", async () => {
    let calls = 0;
    const loop = await verify.loopbackHearing({
      speakPcm: async () => ({ ok: true, pcm: tone(), sampleRate: 24000 }),
      transcribe: async (_request: unknown) => {
        calls += 1;
        return calls === 1 ? { ok: true, text: PHRASE } : { ok: true, text: "" };
      },
    });
    const rows = verify.loopbackRows(loop);
    const required = rows.filter((row: { required: boolean }) => row.required);
    expect(required.every((row: { ok: boolean }) => row.ok)).toBe(true);
    expect(rows[2].ok).toBe(false);
    expect(rows[2].detail).toMatch(/empty|nothing heard/);
  });

  it("says the real cause when the engine answers with an error", async () => {
    const loop = await verify.loopbackHearing({
      speakPcm: async () => ({ ok: true, pcm: tone(), sampleRate: 24000 }),
      transcribe: async () => ({
        ok: false,
        reason: "engine-failed",
        sttClass: "cuda-library-missing",
        error: "cublas64_12.dll was not found",
      }),
    });
    const [first] = verify.loopbackRows(loop);
    expect(first.ok).toBe(false);
    expect(first.required).toBe(true);
    expect(first.detail).toMatch(/cuda-library-missing: cublas64_12\.dll was not found/);
  });

  it("no voice audio is a visible skip, never a pass; a busy engine is reported as busy", async () => {
    const noVoice = await verify.loopbackHearing({
      speakPcm: async () => ({ ok: false, reason: "local neural voice is not installed" }),
      transcribe: async () => ({ ok: true, text: PHRASE }),
    });
    expect(noVoice).toEqual({ skipped: "local neural voice is not installed" });
    const busy = await verify.loopbackHearing({
      speakPcm: async () => ({ ok: true, pcm: tone(), sampleRate: 24000 }),
      transcribe: async () => ({
        ok: false,
        reason: "busy",
        error: "A transcription is already running.",
      }),
    });
    expect(busy).toMatchObject({ busy: true });
    expect(await verify.loopbackHearing({})).toBeNull();
  });
});

describe("what the check loads", () => {
  it("a resident ear is asked, not loaded again; the process tests get the live worker's device", () => {
    const src = read("electron/voice-verify.cjs");
    expect(src).toMatch(/live\.resident\(\)/);
    expect(src).toMatch(/\} else if \(resident\) \{[\s\S]*?is loaded in the running speech engine/);
    expect(src).toMatch(/sttEnv\(size, prepared, gpuEnv\)/);
    expect(src).not.toMatch(/sttEnv\(size, prepared\)\)/);
    expect(src).toMatch(/!loadModel && !resident/);
    const main = read("electron/main.cjs");
    expect(main).toMatch(/gpuEnv: stt\.speechGpuEnv\(\)/);
    expect(main).toMatch(/resident: stt\.residentEar/);
  });

  it("the env carries the card choice and the model, and still works without a plan", () => {
    expect(verify.sttEnv("small", { ok: true, dir: "/w/small" }, { FRIDAY_GPU: "1" })).toEqual({
      FRIDAY_GPU: "1",
      FRIDAY_STT_MODEL: "small",
      FRIDAY_STT_MODEL_PATH: "/w/small",
    });
    expect(verify.sttEnv("base", null)).toEqual({ FRIDAY_STT_MODEL: "base" });
  });
});
