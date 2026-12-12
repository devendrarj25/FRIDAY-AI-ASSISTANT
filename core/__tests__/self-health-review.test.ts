import { beforeEach, describe, expect, it } from "vitest";
import {
  autonomousCore,
  detectAwarenessDrift,
  REVIEW_EVERY_MS,
  type AwarenessSample,
  type ReviewHost,
  type ReviewMemory,
} from "../../src/lib/friday/self/autonomous-core";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { governance } from "../../src/lib/friday/self/governance";
import type { AtlasNotice } from "../../src/lib/friday/atlas-notices";

// 12 December 2026, 14:00 local time (outside the owner's quiet hours).
const NOW = new Date(2026, 11, 12, 14, 0, 0).getTime();

const sample = (over: Partial<AwarenessSample> = {}): AwarenessSample => ({
  gpus: ["Card A"],
  diskFreeGb: 200,
  battery: null,
  runners: [{ id: "ollama", name: "Ollama", installed: true, breaker: "closed" }],
  ...over,
});

function host(read: AwarenessSample, memory: ReviewMemory | null, clock = NOW) {
  const pushed: AtlasNotice[] = [];
  let stored = memory;
  const h: ReviewHost = {
    now: () => clock,
    sample: async () => read,
    patterns: () => [],
    offerable: async () => [],
    plannedDownloadGb: () => null,
    heavyRunPlanned: () => false,
    push: (notice) => pushed.push(notice),
    memory: { read: () => stored, write: (value) => (stored = value) },
  };
  return { h, pushed, saved: () => stored };
}

beforeEach(() => {
  autonomy.reset();
  governance.clearSettled();
  autonomousCore.setReviewHost(null);
});

describe("detectAwarenessDrift", () => {
  const before: ReviewMemory = { at: 0, gpus: ["Card A"], runners: ["ollama"] };

  it("reports nothing on the first look", () => {
    expect(detectAwarenessDrift(null, sample())).toEqual([]);
  });

  it("sees a new GPU, a lost GPU and a missing runner", () => {
    const found = detectAwarenessDrift(
      before,
      sample({
        gpus: ["Card B"],
        runners: [{ id: "ollama", name: "Ollama", installed: false, breaker: "closed" }],
      }),
    );
    expect(found.map((f) => f.id).sort()).toEqual([
      "gpu-added:Card B",
      "gpu-gone:Card A",
      "runner-missing:ollama",
    ]);
  });

  it("is quiet when nothing changed", () => {
    expect(detectAwarenessDrift(before, sample())).toEqual([]);
  });
});

describe("AutonomousCore.reviewSelf", () => {
  it("files a repair proposal for a missing runner when autonomy is on, and says it once", async () => {
    autonomy.update({ autonomyEnabled: true });
    const { h, pushed } = host(
      sample({ runners: [{ id: "ollama", name: "Ollama", installed: false, breaker: "closed" }] }),
      { at: NOW - REVIEW_EVERY_MS - 1, gpus: ["Card A"], runners: ["ollama"] },
    );
    autonomousCore.setReviewHost(h);
    const out = await autonomousCore.reviewSelf();
    expect(out.drift.map((d) => d.id)).toEqual(["runner-missing:ollama"]);
    expect(governance.get("gov:drift:runner-missing:ollama")).toBeTruthy();
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.id).toBe("anticipate:drift:runner-missing:ollama");
  });

  it("does not file a proposal while autonomy is off", async () => {
    autonomy.update({ autonomyEnabled: false });
    const { h } = host(
      sample({
        runners: [{ id: "llamacpp", name: "Llama runner", installed: false, breaker: "closed" }],
      }),
      { at: NOW - REVIEW_EVERY_MS - 1, gpus: ["Card A"], runners: ["llamacpp"] },
    );
    autonomousCore.setReviewHost(h);
    await autonomousCore.reviewSelf();
    expect(governance.get("gov:drift:runner-missing:llamacpp")).toBeUndefined();
  });

  it("honours Stop everything: no read, no proposal, no line", async () => {
    autonomy.update({ autonomyEnabled: true });
    autonomy.update({ halted: true });
    const { h, pushed, saved } = host(sample({ gpus: ["Card B"] }), {
      at: 0,
      gpus: ["Card A"],
      runners: [],
    });
    autonomousCore.setReviewHost(h);
    const out = await autonomousCore.reviewSelf(true);
    expect(out.skipped).toMatch(/Stop everything/);
    expect(pushed).toEqual([]);
    expect(saved()?.gpus).toEqual(["Card A"]);
  });

  it("looks again only after the spacing, unless forced", async () => {
    const { h } = host(sample(), { at: NOW - 1000, gpus: ["Card A"], runners: ["llamacpp"] });
    autonomousCore.setReviewHost(h);
    expect((await autonomousCore.reviewSelf()).skipped).toBe("reviewed recently");
    expect((await autonomousCore.reviewSelf(true)).skipped).toBe("");
  });

  it("keeps quiet under Ask every time even when something drifted", async () => {
    autonomy.update({ approvalLevel: "strict" });
    const { h, pushed, saved } = host(sample({ gpus: ["Card A", "Card B"] }), {
      at: 0,
      gpus: ["Card A"],
      runners: ["ollama"],
    });
    autonomousCore.setReviewHost(h);
    const out = await autonomousCore.reviewSelf();
    expect(out.drift.map((d) => d.id)).toEqual(["gpu-added:Card B"]);
    expect(pushed).toEqual([]);
    // The look is still remembered, so the drift is not re-found forever.
    expect(saved()?.gpus).toEqual(["Card A", "Card B"]);
  });
});
