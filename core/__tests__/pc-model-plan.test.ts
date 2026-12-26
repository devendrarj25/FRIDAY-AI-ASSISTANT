/** The renderer's view of who speaks on this PC, and the one ask to load the chat model when he starts to type. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Plan = Record<string, unknown>;
let answer: Plan | Error = {};
const asked: unknown[] = [];

async function fresh() {
  vi.resetModules();
  vi.stubGlobal("window", {
    friday: {
      pcModelPlan: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
      prewarmModel: async (payload: unknown) => {
        asked.push(payload);
        return { status: "scheduled" };
      },
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  return import("../../src/lib/friday/pc-model-plan");
}

beforeEach(() => {
  asked.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

const speaks = (device: string, firstWordMs: number, inUse: string | null = "m:2b") => ({
  ok: true,
  voice: { planned: "m:2b", inUse, device, tokPerS: 12, firstWordMs, estimated: true, offer: null },
  chat: { planned: "m:9b", inUse: "m:9b", offer: null },
});

describe("a slow voice brain gets the brief prompt", () => {
  it.each([
    ["on the processor", speaks("cpu", 14_000), true],
    ["on the card", speaks("gpu", 700), false],
    ["split, but quick", speaks("hybrid", 1_600), false],
    ["split and slow", speaks("hybrid", 4_000), true],
    ["no local brain at all: the cloud answers", speaks("cpu", 14_000, null), false],
    ["not measured yet", { ok: false, reason: "x" }, false],
  ])("%s", async (_name, plan, slow) => {
    answer = plan;
    const { pcModelPlan } = await fresh();
    // Before the plan is known the normal prompt stands.
    expect(pcModelPlan.slowVoice()).toBe(false);
    await vi.waitFor(() => expect(pcModelPlan.getSnapshot()).toBeTruthy());
    expect(pcModelPlan.slowVoice()).toBe(slow);
  });

  it("a plan that cannot be read changes nothing", async () => {
    answer = new Error("no");
    const { pcModelPlan } = await fresh();
    await pcModelPlan.refresh();
    expect(pcModelPlan.getSnapshot()).toBeNull();
    expect(pcModelPlan.slowVoice()).toBe(false);
  });
});

describe("the cursor in the chat box", () => {
  it("asks once for a spell of typing, and names no model: the main process knows the right one", async () => {
    answer = speaks("gpu", 700);
    const { warmForTyping } = await fresh();
    expect(warmForTyping(1_000)).toBe(true);
    expect(warmForTyping(5_000)).toBe(false);
    expect(warmForTyping(62_000)).toBe(true);
    expect(asked).toEqual([{ trigger: "chat-focus" }, { trigger: "chat-focus" }]);
  });

  it("does nothing in the browser preview", async () => {
    vi.resetModules();
    vi.stubGlobal("window", undefined);
    const { warmForTyping } = await import("../../src/lib/friday/pc-model-plan");
    expect(warmForTyping(1)).toBe(false);
  });
});
