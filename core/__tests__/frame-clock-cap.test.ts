/**
 * The shared frame clock's ceilings: a decorative job follows the hardware profile's cap and the unfocused ceiling, a
 * job with its own `maxHz` keeps it, and every other job (the samplers that measure the page, the voice level) runs on
 * every frame. Driven by a simulated clock, so it holds on any machine.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  onVisibleFrame,
  pumpFrameClock,
  resetFrameClock,
  setFrameCap,
  setFrameCeiling,
} from "../../src/lib/friday/frame-clock";
import { fpsReading, frameStats, sampleFrameGaps } from "../../src/lib/friday/frame-budget";

afterEach(() => resetFrameClock());

/** Pumps one second of a display at `hz` and returns how many frames each job saw. */
function oneSecond(hz: number, start = 1000): void {
  const gap = 1000 / hz;
  for (let i = 1; i <= hz; i++) pumpFrameClock(start + i * gap);
}

describe("frame ceilings", () => {
  it("draws a 30 Hz job at about 30 Hz on a simulated 240 Hz display, and an uncapped job on every frame", () => {
    let capped = 0;
    let free = 0;
    onVisibleFrame(() => (capped += 1), { maxHz: 30 });
    onVisibleFrame(() => (free += 1));
    oneSecond(240);
    expect(free).toBe(240);
    expect(capped).toBeGreaterThanOrEqual(29);
    expect(capped).toBeLessThanOrEqual(31);
  });

  it("never skips a job whose ceiling equals the display's own rate", () => {
    let frames = 0;
    onVisibleFrame(() => (frames += 1), { maxHz: 60 });
    oneSecond(60);
    expect(frames).toBe(60);
  });

  it("applies the profile cap and the unfocused ceiling only to decorative jobs", () => {
    let decorative = 0;
    let own = 0;
    let free = 0;
    onVisibleFrame(() => (decorative += 1), { decorative: true });
    onVisibleFrame(() => (own += 1), { maxHz: 120 });
    onVisibleFrame(() => (free += 1));
    setFrameCap(60);
    oneSecond(240);
    expect(free).toBe(240);
    expect(own).toBeGreaterThanOrEqual(119);
    expect(own).toBeLessThanOrEqual(121);
    expect(decorative).toBeGreaterThanOrEqual(59);
    expect(decorative).toBeLessThanOrEqual(61);

    decorative = 0;
    free = 0;
    setFrameCeiling(20);
    oneSecond(240, 5000);
    expect(free).toBe(240);
    expect(decorative).toBeGreaterThanOrEqual(19);
    expect(decorative).toBeLessThanOrEqual(21);

    decorative = 0;
    setFrameCeiling(0);
    setFrameCap(0);
    oneSecond(240, 9000);
    expect(decorative).toBe(240);
  });

  it("treats a missing, zero or malformed ceiling as none", () => {
    let frames = 0;
    onVisibleFrame(() => (frames += 1), { decorative: true, maxHz: Number.NaN });
    setFrameCap(Number.NaN);
    setFrameCeiling(-5);
    oneSecond(144);
    expect(frames).toBe(144);
  });

  it("keeps the samplers that measure the page uncapped, even under a ceiling", async () => {
    setFrameCap(30);
    setFrameCeiling(10);
    let release: (() => void) | null = null;
    const gaps = sampleFrameGaps(2000, { setTimer: (fn) => (release = fn) });
    oneSecond(240);
    (release as (() => void) | null)?.();
    const measured = await gaps;
    expect(measured.length).toBe(239);
    // The FPS chip reads this same window: the frames really drawn, not the decorative cap.
    const reading = fpsReading(frameStats(measured, { steady: true }), 0, 1, 30);
    expect(reading?.fps).toBeGreaterThanOrEqual(230);
    expect(reading?.displayHz).toBeGreaterThanOrEqual(230);
    expect(reading?.tone).toBe("good");
    expect(reading?.capHz).toBe(30);
  });

  it("lets a job that left stop being called in the same frame", () => {
    let second = 0;
    let off: () => void = () => undefined;
    onVisibleFrame(() => off());
    off = onVisibleFrame(() => (second += 1));
    pumpFrameClock(16);
    expect(second).toBe(0);
  });
});

describe("who follows the ceilings", () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");

  it("the character is the decorative job, and the samplers and the voice level ask for no ceiling", () => {
    expect(read("src/lib/friday/character/rig.ts")).toMatch(/\{ decorative: true \}/);
    expect(read("src/lib/friday/frame-budget.ts")).toMatch(/deps\.onFrame \?\? onVisibleFrame;/);
    expect(read("src/lib/friday/character/speech-audio.ts")).toContain("onVisibleFrame(loop)");
  });

  it("the character stage takes the lower quality and the pixel ratio from the hardware profile", () => {
    const stage = read("src/components/friday/character/CharacterStage.tsx");
    expect(stage).toContain("lowerQuality(settings?.quality");
    expect(stage).toContain("canvasPixelRatio(");
    expect(stage).toContain("gpuStatus");
  });
});
