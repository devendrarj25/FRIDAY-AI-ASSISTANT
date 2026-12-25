/**
 * The voice check's hearing rows: espeak advice never fails, the live clean-up chain is its own row that is never
 * required, every row names the model, device, language, how sure and the gain, and a check made while the live ear is
 * loading loads nothing and spawns no test process beside it.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const verify = require_("../../electron/voice-verify.cjs") as {
  hearingRow: (row: Record<string, unknown>, engine: string) => Record<string, unknown>;
};
const source = readFileSync(
  path.resolve(import.meta.dirname, "../../electron/voice-verify.cjs"),
  "utf8",
);

describe("the hearing rows of the voice check", () => {
  it("a heard row names the model, device, language with its probability, the logprob and the gain", () => {
    const row = verify.hearingRow(
      {
        level: 0.5,
        ok: true,
        text: "Friday what time is it",
        ms: 640,
        model: "large-v3-turbo",
        device: "cuda",
        language: "en",
        languageProbability: 0.97,
        avgLogprob: -0.21,
        gainDb: 0,
      },
      "friday-voice",
    );
    expect(row["required"]).toBe(true);
    expect(row["ok"]).toBe(true);
    expect(row["detail"]).toContain(
      "large-v3-turbo on cuda · language en 0.97 · avg logprob -0.21 · gain 0.0 dB",
    );
  });

  it("an espeak clip that was not heard is advice: never a failure, never required", () => {
    const row = verify.hearingRow(
      { level: 0.5, ok: false, advice: true, text: "fry day", dropCode: "misheard" },
      "espeak-ng",
    );
    expect(row["ok"]).toBe(true);
    expect(row["required"]).toBe(false);
    expect(row["advice"]).toBe(true);
    expect(String(row["detail"])).toMatch(/^advice \(robotic test voice\): misheard/);
  });

  it("a real voice that is misheard still fails at the normal level", () => {
    const row = verify.hearingRow(
      { level: 0.5, ok: false, text: "fry day", dropCode: "misheard" },
      "windows-sapi",
    );
    expect(row["ok"]).toBe(false);
    expect(row["required"]).toBe(true);
  });

  it("the process test passes the voice folder and renders the chain row as not required", () => {
    expect(source).toContain(
      '...(env?.FRIDAY_VOICE_DIR ? ["--voice-dir", String(env.FRIDAY_VOICE_DIR)] : [])',
    );
    expect(source).toMatch(/id: "hearing-chain",[\s\S]{0,160}required: false/);
  });

  it("the silent loopback reads the English phrase locked to English", () => {
    expect(source).toMatch(/language: "en",\s*\/\/[^\n]*\n\s*lock: "en",/);
  });

  it("a check while the live ear loads loads no model and reads 'skipped: speech model loading (stage, s)'", () => {
    expect(source).toContain('if (loading && typeof loading === "object") loadModel = false;');
    expect(source).toContain(
      "const loop = resident && !loading ? await loopbackHearing(live) : null;",
    );
    expect(source).toContain("speech model loading (");
    const main = readFileSync(path.resolve(import.meta.dirname, "../../electron/main.cjs"), "utf8");
    expect(main).toMatch(/if \(stt\.loadingNow\?\.\(\)\) \{[\s\S]{0,200}loading = \{ stage:/);
    expect(main).toContain("...(loading ? { loadModel: false, loading } : {}),");
    expect(main).toContain("cudaBlocked: Boolean(stt.cudaBlocked?.()),");
  });
});
