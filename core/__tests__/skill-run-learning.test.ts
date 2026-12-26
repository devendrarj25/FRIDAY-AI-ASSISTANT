/**
 * What a skill run teaches FRIDAY: one that worked or broke counts, one that never happened (the owner said no, it is
 * off, it changed on disk, a value was missing, Stop everything) does not. A skill of the owner's desk that main lists
 * too follows main's switch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = Record<string, unknown>;
const invoked: unknown[][] = [];
let answer: Answer = { ok: true };
const evaluate = vi.fn();

vi.mock("../../src/lib/friday/self/learning-engine", () => ({ learning: { evaluate } }));

beforeEach(() => {
  invoked.length = 0;
  evaluate.mockClear();
  vi.stubGlobal("window", {
    friday: {
      isDesktop: true,
      listSkills: async () => ({
        ok: true,
        skills: [{ id: "tender.read", name: "Tender reader", enabled: false }],
      }),
      invokeSkill: async (...args: unknown[]) => {
        invoked.push(args);
        return answer;
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const forge = () => import("../../src/lib/friday/brain/skill-forge");

describe("a skill run and what is learned from it", () => {
  it("counts a run that happened, and hands on who asked", async () => {
    const { invokeSkill } = await forge();
    answer = { ok: true, value: 1 };
    await invokeSkill("math-tools", { a: 1 }, { trigger: "chat" });
    expect(invoked[0]).toEqual(["math-tools", { a: 1 }, { trigger: "chat" }]);
    answer = { ok: false, error: "it broke" };
    await invokeSkill("math-tools");
    expect(evaluate.mock.calls.map(([row]) => row.success)).toEqual([true, false]);
  });

  it.each([
    { denied: true },
    { disabled: true },
    { changed: true },
    { refused: true },
    { halted: true },
    { needsInput: ["acre"] },
  ])("does not count one that never ran: %j", async (why) => {
    const { invokeSkill } = await forge();
    answer = { ok: false, error: "no", ...why };
    expect(await invokeSkill("math-tools")).toMatchObject(why);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("the switch of a desk skill that main lists is main's", async () => {
    const { invokeSkill, listSkills } = await forge();
    const rows = (await listSkills()).filter((row) => row.id === "tender.read");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.enabled).toBe(false);
    expect(await invokeSkill("tender.read", { prompt: "what is due" })).toMatchObject({
      ok: false,
      disabled: true,
    });
    expect(invoked).toEqual([]);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
