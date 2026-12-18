/**
 * The listening plan's clean-up reaches the final reader (renderer -> main -> kernel), and the setup and Doctor labels
 * say what the voice packages do. Unit and source pins only: no worker, no model, no microphone.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const stack = req("../../scripts/voice-stack.cjs");
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

describe("the transcribe request carries the plan's clean-up", () => {
  it("clamps the named engine: an engine or off passes, a stored rnnoise is gtcrn, anything else asks nothing", () => {
    expect(stt.cleanDenoiseAsk("gtcrn")).toBe("gtcrn");
    expect(stt.cleanDenoiseAsk(" DPDFNET2 ")).toBe("dpdfnet2");
    expect(stt.cleanDenoiseAsk("off")).toBe("off");
    expect(stt.cleanDenoiseAsk("rnnoise")).toBe("gtcrn");
    expect(stt.cleanDenoiseAsk("")).toBe("");
    expect(stt.cleanDenoiseAsk("deepfilter9")).toBe("");
    expect(stt.cleanDenoiseAsk(undefined)).toBe("");
    expect(stt.cleanDenoiseAsk({ engine: "gtcrn" })).toBe("");
  });

  it("the renderer sends the plan's engine with each transcribe request, and main passes it on to the kernel worker", () => {
    expect(read("src/lib/friday/voice-stt.ts")).toMatch(/const denoise = audioPlan\.denoise\(\);/);
    expect(read("src/lib/friday/voice-stt.ts")).toMatch(
      /\.\.\.\(denoise \? \{ denoise \} : \{\}\)/,
    );
    expect(read("electron/stt.cjs")).toMatch(/\.\.\.\(denoise \? \{ denoise \} : \{\}\)/);
    expect(read("kernel/stt.py")).toMatch(/"denoise": req\.get\("denoise"\)/);
  });

  it("the mic test and the warm-up read with the plan's clean-up too, so they test the path a real turn takes", () => {
    for (const file of ["src/lib/friday/assistant-mode.ts", "src/lib/friday/voice-prewarm.ts"]) {
      const source = read(file);
      expect(source).toMatch(/const denoise = audioPlan\.denoise\(\);/);
      expect(source).toMatch(/\.\.\.\(denoise \? \{ denoise \} : \{\}\)/);
    }
  });

  it("the final reader's clean-up stays after the gain lift and obeys the request", () => {
    const source = read("kernel/stt.py");
    const body = source.slice(source.indexOf("def prepare_audio"));
    expect(body.indexOf("normalize_gain")).toBeGreaterThan(-1);
    expect(body.indexOf("normalize_gain")).toBeLessThan(body.indexOf("denoise_pcm"));
    expect(body).toMatch(/denoise == "off"|wanted == "off"/);
  });
});

describe("setup and Doctor say what the voice packages do", () => {
  const setup = read("scripts/setup-python.cjs");

  it("labels the wake word package and the audio device package as installed, not used yet", () => {
    expect(setup).toMatch(/"pymicro-wakeword": "wake word: installed, not used yet/);
    expect(setup).toMatch(/installed, not used yet \(the app captures in the renderer\)/);
  });

  it("says the kernel echo canceller only measures and the live path is the browser plus the renderer canceller", () => {
    expect(
      setup.match(/measure-only in the kernel; live echo control is the browser's AEC3/g)?.length,
    ).toBe(2);
  });

  it("Doctor lists the live echo path and the wake word path as INFO rows that never fail", () => {
    const rows = stack.languageRows({
      onDisk: new Set<string>(),
      view: stack.planView({ required: [], skipped: [] }, null),
      mods: {},
      packagesRequired: true,
      moonshine: { ready: false },
      env: {},
      hasPython: true,
    }) as { name: string; state: string; detail: string; decision?: boolean }[];
    const echo = rows.find((r) => r.name === "echo control, live path (all languages)");
    const wake = rows.find((r) => r.name === "wake word (all languages)");
    expect(echo?.state).toBe("INFO");
    expect(echo?.detail).toContain("only measures");
    expect(echo?.detail).toContain("AEC3");
    expect(wake?.state).toBe("INFO");
    expect(wake?.detail).toContain("installed, not used yet");
    expect(wake?.detail).toContain("matched on the transcript");
  });

  it("the voice runtime requirement file labels the same two packages the same way", () => {
    const text = read("kernel/requirements-capabilities.txt");
    expect(text).toMatch(/not used yet/i);
    expect(text).toMatch(/measure-only/i);
  });
});
