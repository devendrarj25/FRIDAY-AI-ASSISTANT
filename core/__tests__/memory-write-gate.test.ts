/**
 * The write gate decides store, ask or refuse for every candidate fact. The owner's dial sets how much is asked:
 * Ask every time confirms each; Balanced stores what the owner asked for or said plainly and asks for a guess, a
 * private fact or a weak read; Full stores everything that was not refused. Deleting and clearing always ask.
 */
import { describe, expect, it } from "vitest";

import type { MemoryCandidate } from "../../src/lib/friday/brain/memory-extract";
import { gateDelete, gateWrite } from "../../src/lib/friday/brain/memory-policy";
import type { PersonalSensitivity } from "../../src/lib/friday/self/memory-cues";

const base: MemoryCandidate = {
  text: "mujhe chai pasand hai",
  title: "Likes — chai",
  subject: "user",
  predicate: "likes",
  object: "chai",
  kind: "preference",
  durability: "durable",
  explicit: false,
  inferred: false,
  confidence: 0.8,
  importance: 0.6,
  sensitivity: "public",
  category: null,
  polarity: "positive",
  via: "rule",
};

const make = (patch: Partial<MemoryCandidate>): MemoryCandidate => ({ ...base, ...patch });
const open = {
  rememberChats: true,
  incognito: false,
  learningEnabled: true,
  learnVerifiedOnly: true,
};

type Kind = "explicit" | "stated" | "inferred";
const kinds: Record<Kind, Partial<MemoryCandidate>> = {
  explicit: { explicit: true, confidence: 0.9 },
  stated: {},
  inferred: { inferred: true, confidence: 0.6, via: "local-model" },
};
const sens: PersonalSensitivity[] = ["public", "personal", "sensitive"];

/** dial x kind x sensitivity, with a confident reading. */
const EXPECT: Record<string, Record<Kind, Record<PersonalSensitivity, string>>> = {
  strict: {
    explicit: { public: "ask", personal: "ask", sensitive: "ask" },
    stated: { public: "ask", personal: "ask", sensitive: "ask" },
    inferred: { public: "ask", personal: "ask", sensitive: "refuse" },
  },
  balanced: {
    explicit: { public: "store", personal: "store", sensitive: "ask" },
    stated: { public: "store", personal: "store", sensitive: "ask" },
    inferred: { public: "ask", personal: "ask", sensitive: "refuse" },
  },
  trusted: {
    explicit: { public: "store", personal: "store", sensitive: "ask" },
    stated: { public: "store", personal: "store", sensitive: "ask" },
    inferred: { public: "ask", personal: "ask", sensitive: "refuse" },
  },
  full: {
    explicit: { public: "store", personal: "store", sensitive: "store" },
    stated: { public: "store", personal: "store", sensitive: "store" },
    inferred: { public: "store", personal: "store", sensitive: "refuse" },
  },
};

describe("dial x how it was said x how private", () => {
  for (const [dial, byKind] of Object.entries(EXPECT)) {
    for (const [kind, bySens] of Object.entries(byKind) as [
      Kind,
      Record<PersonalSensitivity, string>,
    ][]) {
      for (const s of sens) {
        it(`${dial} / ${kind} / ${s} -> ${bySens[s]}`, () => {
          const verdict = gateWrite(make({ ...kinds[kind], sensitivity: s }), {
            ...open,
            dial: dial as "strict",
          });
          expect(verdict.action).toBe(bySens[s]);
          expect(verdict.reason.length).toBeGreaterThan(3);
        });
      }
    }
  }

  it("an ask carries the question in the owner's words and the tier it would be written to", () => {
    const verdict = gateWrite(make({ inferred: true, confidence: 0.6 }), {
      ...open,
      dial: "balanced",
    });
    expect(verdict).toMatchObject({ action: "ask", tier: "episodic" });
    expect(verdict.question).toContain("Main yeh yaad rakhun?");
    expect(verdict.question).toContain("mujhe chai pasand hai");
  });

  it("Balanced asks about a weak read and stores a confident one", () => {
    expect(gateWrite(make({ confidence: 0.5 }), { ...open, dial: "balanced" }).action).toBe("ask");
    expect(gateWrite(make({ confidence: 0.8 }), { ...open, dial: "balanced" }).action).toBe(
      "store",
    );
  });

  it("the owner's yes stores a candidate the dial would ask about", () => {
    expect(
      gateWrite(make({ sensitivity: "sensitive" }), { ...open, dial: "strict", confirmed: true }),
    ).toMatchObject({ action: "store" });
  });

  it("a guessed private fact is refused even after a yes: it is never inferred", () => {
    expect(
      gateWrite(make({ inferred: true, sensitivity: "sensitive" }), {
        ...open,
        dial: "full",
        confirmed: true,
      }).action,
    ).toBe("refuse");
  });
});

describe("what is refused whatever the dial says", () => {
  const dials = ["strict", "balanced", "full"] as const;

  it.each(dials)(
    "incognito, paused memory, credential-like text and outside words (%s)",
    (dial) => {
      expect(gateWrite(make({}), { ...open, dial, incognito: true }).action).toBe("refuse");
      expect(gateWrite(make({}), { ...open, dial, rememberChats: false }).action).toBe("refuse");
      const decoy = ["my pass", "word is hunter", "2"].join("");
      expect(gateWrite(make({ text: decoy }), { ...open, dial }).action).toBe("refuse");
      expect(gateWrite(make({ inferred: true }), { ...open, dial, tainted: true }).action).toBe(
        "refuse",
      );
    },
  );

  it("a one-off task nobody asked to keep is refused; an asked one is kept short", () => {
    expect(gateWrite(make({ durability: "one-off" }), { ...open, dial: "full" }).action).toBe(
      "refuse",
    );
    expect(
      gateWrite(make({ durability: "one-off", explicit: true }), { ...open, dial: "full" }),
    ).toMatchObject({ action: "store", tier: "temporary" });
  });

  it("learning off refuses a guess but never the owner's own words", () => {
    const off = { ...open, learningEnabled: false, dial: "full" as const };
    expect(gateWrite(make({ inferred: true }), off).action).toBe("refuse");
    expect(gateWrite(make({ explicit: true }), off).action).toBe("store");
    expect(gateWrite(make({}), off).action).toBe("store");
  });

  it("verified-only learning keeps a guess an episode, not a durable fact", () => {
    const verdict = gateWrite(make({ inferred: true }), { ...open, dial: "full" });
    expect(verdict.tier).toBe("episodic");
    expect(
      gateWrite(make({ inferred: true }), { ...open, dial: "full", learnVerifiedOnly: false }).tier,
    ).toBe("permanent");
  });

  it("a private fact is refused when the vault is not there", () => {
    expect(
      gateWrite(make({ sensitivity: "sensitive" }), { ...open, dial: "full", vaultReady: false })
        .action,
    ).toBe("refuse");
  });
});

describe("delete and clear", () => {
  it.each(["delete", "clear"] as const)("%s always needs the owner", (action) => {
    expect(gateDelete(action)).toMatchObject({ action: "ask" });
  });
});
