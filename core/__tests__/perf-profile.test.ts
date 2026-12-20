/**
 * The hardware profile (electron/perf-profile.cjs): one pure answer for how much decoration a PC carries. Synthetic PCs
 * only: no real card, display, battery or date. The same inputs always give the same answer.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Profile = {
  tier: string;
  frameCapHz: number;
  dprCap: number;
  id: string;
  reason: string;
  blur: unknown;
  floor: unknown;
  character: unknown;
  displayHz: number;
};

const pp = require_("../../electron/perf-profile.cjs") as {
  profileFor: (input?: Record<string, unknown>) => Profile;
  overrideFrom: (env: Record<string, string>) => string;
  displayFacts: (display: unknown) => Record<string, number>;
  sameProfile: (a: unknown, b: unknown) => boolean;
  TIERS: string[];
};

const SHAPE = [
  "blur",
  "character",
  "displayHz",
  "dprCap",
  "floor",
  "frameCapHz",
  "id",
  "reason",
  "tier",
] as const;

const hw = { accelerated: true, discrete: true };
const panel = (refreshRate: number, width = 1920, height = 1080, scaleFactor = 1) => ({
  displayFrequency: refreshRate,
  scaleFactor,
  size: { width, height },
});

describe("the profile shape", () => {
  it("has exactly the agreed fields, and is frozen", () => {
    const p = pp.profileFor({ cores: 8, ramGb: 16, gpu: hw });
    expect(Object.keys(p).sort()).toEqual([...SHAPE]);
    expect(Object.isFrozen(p)).toBe(true);
  });

  it("no facts at all is measured: the full tier, nothing capped, the page measures as before", () => {
    for (const input of [
      undefined,
      {},
      { tier: "T1" },
      { gpu: null, display: null, power: null },
    ]) {
      expect(pp.profileFor(input)).toEqual({
        id: "measured",
        tier: "full",
        floor: "full",
        frameCapHz: 0,
        blur: "full",
        dprCap: 0,
        character: "high",
        reason: "measured",
        displayHz: 0,
      });
    }
  });

  it("a scheduler tier with no other fact at all never demotes (T0 from an unread probe is unknown)", () => {
    expect(pp.profileFor({ tier: "T0" }).tier).toBe("full");
  });
});

describe("the synthetic PCs", () => {
  it("2 cores, 4 GB, CPU only: lean, no blur, small canvas, 30 frames, a low-cost character", () => {
    const p = pp.profileFor({
      tier: "T0",
      cores: 2,
      ramGb: 4,
      gpu: { accelerated: true },
      display: panel(60),
    });
    expect(p).toMatchObject({
      id: "weak-cpu",
      tier: "lean",
      floor: "full",
      frameCapHz: 30,
      blur: "off",
      dprCap: 1,
      character: "battery",
      reason: "2 processor cores",
    });
  });

  it("4 cores, 8 GB, shared graphics at 1366 by 768: balanced with reduced blur, and it may climb back", () => {
    const p = pp.profileFor({
      tier: "T0",
      cores: 4,
      ramGb: 8,
      gpu: { accelerated: true, discrete: false },
      display: panel(60, 1366, 768),
    });
    expect(p).toMatchObject({
      id: "few-cores",
      tier: "balanced",
      floor: "full",
      frameCapHz: 60,
      blur: "reduced",
      dprCap: 1.5,
      character: "balanced",
    });
  });

  it("12 cores, 16 GB, a discrete card at 240 Hz: the full look, the decorative frames capped at 144", () => {
    const p = pp.profileFor({
      tier: "T2",
      cores: 12,
      ramGb: 16,
      gpu: hw,
      display: panel(240, 2560, 1440),
    });
    expect(p).toMatchObject({
      id: "high",
      tier: "full",
      floor: "full",
      frameCapHz: 144,
      blur: "full",
      dprCap: 0,
      character: "high",
      reason: "graphics card in use",
    });
  });

  it("a 144 Hz or slower panel on a strong PC is not capped at all", () => {
    for (const hz of [30, 60, 120, 144]) {
      expect(pp.profileFor({ cores: 12, ramGb: 32, gpu: hw, display: panel(hz) }).frameCapHz).toBe(
        0,
      );
    }
  });

  it("a 4K display on shared graphics caps the canvas ratio; a discrete or unknown card never does", () => {
    const dense = panel(60, 1920, 1080, 2);
    expect(
      pp.profileFor({
        cores: 8,
        ramGb: 16,
        gpu: { accelerated: true, discrete: false },
        display: dense,
      }).dprCap,
    ).toBe(1.5);
    expect(pp.profileFor({ cores: 8, ramGb: 16, gpu: hw, display: dense }).dprCap).toBe(0);
    expect(
      pp.profileFor({ cores: 8, ramGb: 16, gpu: { accelerated: true }, display: dense }).dprCap,
    ).toBe(0);
    expect(pp.profileFor({ cores: 8, ramGb: 16, display: dense }).dprCap).toBe(0);
  });
});

describe("a window drawn in software", () => {
  it("is lean, floor lean, whatever the cores and memory: it never climbs back", () => {
    const p = pp.profileFor({ cores: 16, ramGb: 64, gpu: { accelerated: false } });
    expect(p).toMatchObject({
      id: "software",
      tier: "lean",
      floor: "lean",
      blur: "off",
      dprCap: 1,
      character: "battery",
      reason: "graphics card not used",
    });
    expect(pp.profileFor({ rendering: { software: true, reason: "software-render" } }).id).toBe(
      "software",
    );
  });

  it("a driver fault keeps its own id and the page's own words", () => {
    const fromRendering = pp.profileFor({ rendering: { software: true, reason: "driver-fault" } });
    expect(fromRendering).toMatchObject({
      id: "driver-fault",
      floor: "lean",
      reason: "software graphics after a driver fault",
    });
    const fromReport = pp.profileFor({ gpu: { accelerated: false, guardSoftwareMode: true } });
    expect(fromReport.id).toBe("driver-fault");
  });

  it("the owner's graphics Off is named as that", () => {
    const p = pp.profileFor({ rendering: { software: true, reason: "owner-off" } });
    expect(p).toMatchObject({
      id: "graphics-off",
      tier: "lean",
      reason: "graphics acceleration is off",
    });
  });

  it("an unreported card (accelerated null) is not software", () => {
    expect(pp.profileFor({ cores: 8, gpu: { accelerated: null } }).tier).toBe("full");
  });
});

describe("power", () => {
  it("battery saver starts balanced; a Windows speed limit under 75 percent does too", () => {
    expect(pp.profileFor({ cores: 8, power: { saver: true } })).toMatchObject({
      id: "battery-saver",
      tier: "balanced",
      floor: "full",
      reason: "battery saver",
    });
    expect(pp.profileFor({ cores: 8, power: { speedLimit: 50 } })).toMatchObject({
      id: "speed-limit",
      tier: "balanced",
    });
    expect(pp.profileFor({ cores: 8, power: { speedLimit: 100 } }).tier).toBe("full");
    expect(pp.profileFor({ cores: 8, power: { speedLimit: 0 } }).tier).toBe("full");
  });

  it("on battery the full look stays, the frames and the character run lighter", () => {
    const p = pp.profileFor({
      cores: 8,
      ramGb: 16,
      gpu: hw,
      power: { onBattery: true },
      display: panel(240),
    });
    expect(p).toMatchObject({
      id: "battery",
      tier: "full",
      blur: "full",
      frameCapHz: 60,
      character: "balanced",
      reason: "on battery",
    });
    const plugged = pp.profileFor({ cores: 8, ramGb: 16, gpu: hw, power: { onBattery: false } });
    expect(plugged.id).toBe("standard");
    expect(plugged.frameCapHz).toBe(0);
  });

  it("on battery never lifts a weaker PC: the lower cap and the worse reason stay", () => {
    const p = pp.profileFor({ cores: 2, power: { onBattery: true } });
    expect(p).toMatchObject({ id: "weak-cpu", tier: "lean", frameCapHz: 30, character: "battery" });
  });
});

describe("the override", () => {
  it("FRIDAY_PERF_PROFILE pins the tier, even on a PC that would pick another", () => {
    for (const tier of pp.TIERS) {
      const p = pp.profileFor({
        cores: 2,
        gpu: { accelerated: false },
        env: { FRIDAY_PERF_PROFILE: tier },
      });
      expect(p).toMatchObject({ id: "override", tier, floor: tier });
      expect(p.reason).toContain(tier);
    }
  });

  it("is case-insensitive, and anything but a tier name is ignored", () => {
    expect(pp.overrideFrom({ FRIDAY_PERF_PROFILE: " LEAN " })).toBe("lean");
    for (const word of ["", "auto", "max", "1"]) {
      expect(pp.overrideFrom({ FRIDAY_PERF_PROFILE: word })).toBe("");
    }
    expect(pp.profileFor({ cores: 2, env: { FRIDAY_PERF_PROFILE: "auto" } }).id).toBe("weak-cpu");
    expect(pp.overrideFrom({})).toBe("");
  });
});

describe("stability", () => {
  // TIERS is ordered full, balanced, lean: a higher rank is a weaker tier.
  const rank = (tier: unknown) => pp.TIERS.indexOf(String(tier));

  it("the same facts give the same answer, and sameProfile sees it", () => {
    const input = {
      tier: "T1",
      cores: 6,
      ramGb: 16,
      gpu: hw,
      display: panel(144),
      power: { onBattery: true },
    };
    const a = pp.profileFor(input);
    const b = pp.profileFor({ ...input });
    expect(b).toEqual(a);
    expect(pp.sameProfile(a, b)).toBe(true);
    expect(pp.sameProfile(a, pp.profileFor({ ...input, power: { onBattery: false } }))).toBe(false);
    expect(pp.sameProfile(null, null)).toBe(true);
    expect(pp.sameProfile(a, null)).toBe(false);
    // Moving the window to another panel is a new answer even when nothing else changed.
    expect(pp.sameProfile(a, pp.profileFor({ ...input, display: panel(60) }))).toBe(false);
  });

  it("carries the panel's own refresh rate for the FPS chip, 0 when unknown", () => {
    expect(pp.profileFor({ gpu: hw, display: panel(240) }).displayHz).toBe(240);
    expect(pp.profileFor({ gpu: hw, display: panel(59.94) }).displayHz).toBe(60);
    expect(pp.profileFor({ gpu: hw }).displayHz).toBe(0);
  });

  it("more cores or more memory never lands on a lower tier", () => {
    const cores = [1, 2, 3, 4, 5, 8, 16, 32];
    const memory = [2, 4, 6, 8, 16, 32, 64];
    for (const ramGb of memory) {
      let last = Infinity;
      for (const c of cores) {
        const now = rank(pp.profileFor({ cores: c, ramGb }).tier);
        expect(now).toBeLessThanOrEqual(last);
        last = now;
      }
    }
    for (const c of cores) {
      let last = Infinity;
      for (const ramGb of memory) {
        const now = rank(pp.profileFor({ cores: c, ramGb }).tier);
        expect(now).toBeLessThanOrEqual(last);
        last = now;
      }
    }
  });

  it("a missing fact does not change an answer the known facts decide", () => {
    const known = pp.profileFor({ cores: 8, ramGb: 16, gpu: hw });
    expect(
      pp.profileFor({ cores: 8, ramGb: 16, gpu: hw, display: null, power: undefined }).tier,
    ).toBe(known.tier);
    expect(
      pp.profileFor({ cores: Number.NaN, ramGb: -3, display: { displayFrequency: "x" } }).id,
    ).toBe("measured");
  });

  it("reads an Electron display, and a bare facts object, the same way", () => {
    expect(pp.displayFacts(panel(165, 2560, 1440, 1.25))).toEqual({
      refreshRate: 165,
      scaleFactor: 1.25,
      width: 2560,
      height: 1440,
    });
    expect(pp.displayFacts(pp.displayFacts(panel(165, 2560, 1440, 1.25)))).toEqual(
      pp.displayFacts(panel(165, 2560, 1440, 1.25)),
    );
    expect(pp.displayFacts(null)).toEqual({ refreshRate: 0, scaleFactor: 0, width: 0, height: 0 });
  });
});
