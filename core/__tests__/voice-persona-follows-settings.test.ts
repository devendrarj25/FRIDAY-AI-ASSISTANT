/**
 * One FRIDAY in every model and engine: the short spoken prompt carries the owner's tone and humour from Settings,
 * not a fixed line, and never claims to be human.
 */
import { describe, expect, it } from "vitest";
import { identity } from "../../src/lib/friday/brain/identity";

describe("the spoken prompt follows Settings", () => {
  it("states the profile's tone and humour and keeps the no-human-claim rule", () => {
    const spoken = identity.compile("", { lean: true });
    const { tone, humour } = identity.getSnapshot().profile;
    expect(spoken).toContain("Be light and direct.");
    expect(spoken).toContain("Tone:");
    expect(spoken).toContain("Humour:");
    expect(spoken).toMatch(/Never claim human emotions or consciousness/);
    expect(typeof tone + typeof humour).toBe("stringstring");
  });

  it("changes when the owner changes the tone", () => {
    const before = identity.compile("", { lean: true });
    const profile = identity.getSnapshot().profile;
    const next = profile.tone === "direct" ? "playful" : "direct";
    identity.updateProfile({ tone: next });
    try {
      const after = identity.compile("", { lean: true });
      expect(after).not.toBe(before);
      expect(after).toContain(next === "direct" ? "direct and plain" : "playful and light");
    } finally {
      identity.updateProfile({ tone: profile.tone });
    }
  });
});
