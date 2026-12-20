/**
 * Renderer startup and steady-state cost guarantees: one stylesheet on desktop, no permanent animation frame for the
 * FPS chip, lazy schema compile, no per-node backdrop blur, stable vendor chunks, hoisted formatters.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import * as frameClock from "../../src/lib/friday/frame-clock";
import {
  frameClockJobCount,
  pumpFrameClock,
  resetFrameClock,
  setFrameClockHidden,
} from "../../src/lib/friday/frame-clock";
import {
  getFrameReading,
  resetFrameReading,
  sampleFrameGaps,
  subscribeFrameReading,
} from "../../src/lib/friday/frame-budget";
import { installPerfGovernor } from "../../src/lib/friday/perf-governor";
import { validateGraphText } from "../../src/lib/friday/flow-codec";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

afterEach(() => {
  resetFrameClock();
  resetFrameReading();
});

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
  it("reads the governor's one frame sample, and nothing holds a frame between samples", async () => {
    setFrameClockHidden(() => false);
    const timers: Array<() => void> = [];
    let published = 0;
    const off = subscribeFrameReading(() => (published += 1));
    let t = 0;
    const stop = installPerfGovernor(
      {
        root: { classList: { add: () => undefined, remove: () => undefined }, dataset: {} },
        focused: () => true,
        visible: () => true,
        onFocusChange: () => () => undefined,
        onLongTask: () => () => undefined,
        // The real sampler on the shared frame clock, pumped at 60 Hz.
        sampleFrames: (ms) => {
          let release: (() => void) | null = null;
          const gaps = sampleFrameGaps(ms, { setTimer: (fn) => (release = fn) });
          expect(frameClockJobCount()).toBe(1);
          for (let i = 0; i < 120; i++) pumpFrameClock((t += 1000 / 60));
          (release as (() => void) | null)?.();
          return gaps;
        },
        setTimer: (fn: () => void) => {
          timers.push(fn);
          return 1;
        },
        clearTimer: () => undefined,
      },
      0,
    );
    // Before and between rounds the page holds no frame open for the chip.
    expect(frameClockJobCount()).toBe(0);
    timers.shift()?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(frameClockJobCount()).toBe(0);
    expect(published).toBe(1);
    expect(getFrameReading()).toMatchObject({ fps: 60, tone: "good" });
    stop();
    off();
  });

  it("no longer holds a frame of its own in the title strip or the frame clock", () => {
    const strip = read("src/components/friday/TitleStrip.tsx");
    expect(strip).toContain("subscribeFrameReading");
    expect(strip).not.toContain("startFpsSampler");
    expect(strip).not.toContain("onVisibleFrame");
    expect("startFpsSampler" in frameClock).toBe(false);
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
