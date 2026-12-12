import { beforeEach, describe, expect, it } from "vitest";
import {
  suggestDisabledCapabilities,
  type InstalledCapability,
} from "../../src/lib/friday/brain/capability-registry";
import {
  offerDisabledCapability,
  resetCapabilityOfferForTests,
} from "../../src/lib/friday/brain/core-brain";
import {
  familyOf,
  mayOffer,
  noteDecision,
  resetSuggestionFeedbackForTests,
} from "../../src/lib/friday/self/suggestion-feedback";
import { actionableContract, isPlanActionable } from "../../src/lib/friday/self/agent-scheduler";

const items: InstalledCapability[] = [
  {
    id: "skills/a",
    name: "Disk cleanup",
    description: "Clear temporary files and caches",
    risk: "safe",
    enabled: false,
  },
  {
    id: "skills/b",
    name: "Mail sender",
    description: "Send mail to contacts",
    risk: "exec",
    enabled: false,
  },
  {
    id: "skills/c",
    name: "Temp files report",
    description: "Report temporary files",
    risk: "safe",
    enabled: true,
  },
];

beforeEach(() => {
  resetCapabilityOfferForTests();
  resetSuggestionFeedbackForTests();
});

describe("suggestDisabledCapabilities", () => {
  it("offers only safe packs that are off and match the words", () => {
    const out = suggestDisabledCapabilities("please clear the temporary files", items);
    expect(out.map((o) => o.id)).toEqual(["skills/a"]);
  });

  it("never offers a pack that writes or runs something, or one that is already on", () => {
    expect(suggestDisabledCapabilities("send mail to contacts", items)).toEqual([]);
    expect(suggestDisabledCapabilities("report temporary files", items)).toEqual(
      suggestDisabledCapabilities("report temporary files", items).filter(
        (o) => o.id !== "skills/c",
      ),
    );
  });

  it("says nothing for words that match nothing", () => {
    expect(suggestDisabledCapabilities("what is the weather", items)).toEqual([]);
    expect(suggestDisabledCapabilities("", items)).toEqual([]);
  });
});

describe("the chat note", () => {
  it("is a note to mention it, not an action", async () => {
    const note = await offerDisabledCapability(
      "clear my temporary files now",
      "run-1",
      async () => items,
    );
    expect(note).toMatch(/Disk cleanup/);
    expect(note).toMatch(/do not turn it on yourself/);
  });

  it("stays silent for a short prompt, a miss and a muted kind", async () => {
    expect(await offerDisabledCapability("temp files", "r", async () => items)).toBe("");
    expect(await offerDisabledCapability("what is the weather today", "r", async () => items)).toBe(
      "",
    );
    resetCapabilityOfferForTests();
    for (let i = 0; i < 3; i += 1) noteDecision("capability", false, 1000);
    expect(mayOffer("capability", 2000)).toBe(false);
    expect(
      await offerDisabledCapability("clear my temporary files now", "r", async () => items, 2000),
    ).toBe("");
  });

  it("survives an index that cannot be read", async () => {
    const note = await offerDisabledCapability("clear my temporary files now", "r", async () => {
      throw new Error("no bridge");
    });
    expect(note).toBe("");
  });
});

describe("kinds and the agent contract", () => {
  it("files capability suggestions under their own kind", () => {
    expect(familyOf("capability-skills/a")).toBe("capability");
  });

  it("reads a declared actionable flag first and the older guesses only without one", () => {
    expect(actionableContract({ ok: true, actionable: false })).toBe("declared");
    expect(actionableContract({ ok: true, candidates: [{ name: "x" }] })).toBe("legacy");
    expect(isPlanActionable({ ok: true, actionable: false, candidates: [{ name: "x" }] })).toBe(
      false,
    );
    expect(isPlanActionable({ ok: true, candidates: [{ name: "x" }] })).toBe(true);
  });
});
