/**
 * Renderer startup and steady-state cost guarantees: one stylesheet on desktop, no permanent animation frame for the
 * FPS chip, lazy schema compile, no per-node backdrop blur, stable vendor chunks, hoisted formatters.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  FPS_PAUSE_MS,
  FPS_WINDOW_MS,
  frameClockJobCount,
  pumpFrameClock,
  resetFrameClock,
  setFrameClockHidden,
  startFpsSampler,
} from "../../src/lib/friday/frame-clock";
import { validateGraphText } from "../../src/lib/friday/flow-codec";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

afterEach(() => resetFrameClock());

describe("one stylesheet on desktop", () => {
  it("links the app stylesheet from the root route only for the web shell", () => {
    const rootRoute = read("src/routes/__root.tsx");
    expect(rootRoute).toMatch(
      /\.\.\.\(DESKTOP_SHELL \? \[\] : \[\{ rel: "stylesheet", href: appCss \}\]\)/,
    );
    expect(rootRoute.indexOf("const DESKTOP_SHELL")).toBeLessThan(
      rootRoute.indexOf("createRootRouteWithContext<"),
    );
    expect(read("src/renderer/main.tsx")).toContain('import "@/styles.css"');
  });
});

describe("the FPS chip", () => {
  it("measures in short windows and leaves the frame clock idle between them", () => {
    setFrameClockHidden(() => false);
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const readings: number[] = [];
    const stop = startFpsSampler(
      (fps) => readings.push(fps),
      (fn, ms) => timers.push({ fn, ms }),
      () => undefined,
    );
    expect(frameClockJobCount()).toBe(1);
    for (let t = 0; t <= FPS_WINDOW_MS + 100; t += 1000 / 60) pumpFrameClock(t);
    expect(readings).toHaveLength(1);
    expect(readings[0]).toBeGreaterThanOrEqual(55);
    expect(readings[0]).toBeLessThanOrEqual(61);
    expect(frameClockJobCount()).toBe(0);
    expect(timers.at(-1)?.ms).toBe(FPS_PAUSE_MS);
    timers.at(-1)?.fn();
    expect(frameClockJobCount()).toBe(1);
    stop();
    expect(frameClockJobCount()).toBe(0);
  });

  it("no longer holds a permanent animation frame in the title strip", () => {
    const strip = read("src/components/friday/TitleStrip.tsx");
    expect(strip).toContain("startFpsSampler");
    expect(strip).not.toContain("onVisibleFrame");
  });
});

describe("startup micro costs", () => {
  it("compiles the flow schema on first use, not at import", () => {
    const codec = read("src/lib/friday/flow-codec.ts");
    expect(codec).not.toMatch(/^const ajv = new Ajv/m);
    expect(codec).not.toMatch(/^const validateShape = ajv\.compile/m);
    expect(validateGraphText("{").ok).toBe(false);
    expect(
      validateGraphText(JSON.stringify({ version: 1, id: "a", title: "t", nodes: [], edges: [] }))
        .ok,
    ).toBe(true);
    const bad = validateGraphText(JSON.stringify({ version: 2, id: "a" }));
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
  });

  it("builds each clock formatter once and the intensifier pattern once", () => {
    for (const file of ["src/lib/friday/doctor-engine.ts", "src/lib/friday/models-engine.ts"]) {
      const text = read(file);
      expect(text).toContain("const CLOCK_FORMAT = new Intl.DateTimeFormat");
      expect(text).not.toContain("toLocaleTimeString");
    }
    expect(read("src/lib/friday/brain/affect.ts")).not.toContain("lower.match(new RegExp(");
  });
});

describe("render cost", () => {
  it("keeps the neural nodes off the backdrop-filter path", () => {
    expect(read("src/components/friday/NeuralCircuit.tsx")).not.toContain("backdrop-blur");
  });

  it("groups the first-screen vendors into stable chunks", () => {
    const cfg = read("vite.electron.config.ts");
    const groups = read("scripts/renderer-chunks.cjs");
    expect(cfg).toContain("codeSplitting");
    expect(cfg).toContain("VENDOR_CHUNK_GROUPS");
    expect(cfg).toContain("scripts/renderer-chunks.cjs");
    expect(groups).toContain("vendor-react");
    expect(groups).toContain("vendor-router");
  });
});
