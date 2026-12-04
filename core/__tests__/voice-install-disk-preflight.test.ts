/**
 * The voice install plan checks the disk for the ESSENTIAL voice items (the two helpers, the primary ear, the voice) with
 * the same 1.3 times rule the downloads use. A disk that cannot carry them, or a volume that cannot be read, is a NOTICE
 * in the plan and never a stop: the essentials stay planned (they are tried, and the downloader refuses honestly).
 * Fake hardware and a fake disk only.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);

type Item = { id: string; state: string; bytes: number; reason: string };
type Plan = {
  items: Item[];
  downloadBytes: number;
  lines: string[];
  diskNotice: null | {
    state: "low" | "unknown";
    needBytes: number;
    freeBytes: number | null;
    text: string;
  };
};
const weights = require_("../../electron/voice-weights.cjs") as {
  voiceInstallPlan: (root: string, probe: unknown, deps?: Record<string, unknown>) => Plan;
};

const noGpu = { name: "", vramGb: 0, source: "none", cudaRuntimeReady: false };
const probe = { totalRamGb: 16, freeRamGb: 10, cpuThreads: 8, gpu: noGpu };
const root = "/friday-disk-preflight-root";
const base = { exists: () => false };
const disk = (free: number) => ({ ...base, statfs: () => ({ bavail: free, bsize: 1 }) });
// the two helpers, the primary ear and the voice: everything planned for download except the optional Hindi models
const essentialIds = (plan: Plan) =>
  plan.items.filter((i) => i.state === "download" && !i.id.startsWith("hindi-"));

describe("the essential voice items and the disk", () => {
  it("says nothing when the disk carries the essentials (1.3 times their bytes)", () => {
    const plan = weights.voiceInstallPlan(root, probe, disk(10 ** 12));
    expect(plan.diskNotice).toBeNull();
    expect(plan.lines.some((l) => l.includes("NOTICE"))).toBe(false);
  });

  it("is a NOTICE, with the bytes, when the disk is too small, and the essentials stay planned", () => {
    const plain = weights.voiceInstallPlan(root, probe, disk(10 ** 12));
    const need = essentialIds(plain).reduce((s, i) => s + i.bytes, 0);
    expect(need).toBeGreaterThan(0);
    const plan = weights.voiceInstallPlan(root, probe, disk(Math.floor(need * 1.1)));
    expect(plan.diskNotice?.state).toBe("low");
    expect(plan.diskNotice?.freeBytes).toBe(Math.floor(need * 1.1));
    expect(plan.diskNotice?.needBytes).toBeGreaterThan(0);
    expect(plan.lines.filter((l) => l.startsWith("[FRIDAY] NOTICE"))).toHaveLength(1);
    // never a stop: the essential items are still fetched
    expect(
      essentialIds(plan)
        .map((i) => i.id)
        .sort(),
    ).toEqual(
      essentialIds(plain)
        .map((i) => i.id)
        .sort(),
    );
  });

  it("reports an unreadable volume as unknown, never as room", () => {
    const plan = weights.voiceInstallPlan(root, probe, {
      ...base,
      statfs: () => {
        throw new Error("EIO");
      },
    });
    expect(plan.diskNotice?.state).toBe("unknown");
    expect(plan.diskNotice?.freeBytes).toBeNull();
    const notices = plan.lines.filter((l) => l.startsWith("[FRIDAY] NOTICE"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/could not be read/);
    expect(essentialIds(plan).length).toBeGreaterThan(0);
  });

  it("stays quiet when every essential item is already on disk", () => {
    const plan = weights.voiceInstallPlan(root, probe, {
      statfs: () => {
        throw new Error("EIO");
      },
      exists: () => true,
    });
    expect(plan.items.some((i) => i.state === "download")).toBe(false);
    expect(plan.diskNotice).toBeNull();
  });
});
