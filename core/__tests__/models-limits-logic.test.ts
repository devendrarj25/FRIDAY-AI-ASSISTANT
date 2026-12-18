/**
 * What the Models page Limits tab shows and says, as pure logic (src/lib/friday/models-limits.ts): the two privacy
 * read-outs, the paid and grant words, the voice paid row, the budget verdict, the tab's warning dot, the cost policy
 * choices, the pricing evidence rows and the owner's free-tier decisions. No store, no network, no clock.
 */
import { describe, expect, it } from "vitest";
import type { BillingState } from "../../src/lib/friday/desktop";
import type { RegistryModel } from "../../src/lib/friday/model-registry";
import {
  COST_POLICY_CHOICES,
  chatPrivacy,
  evidenceRows,
  evidenceSummary,
  grantIsLive,
  limitsWarning,
  ownerDecisions,
  paidView,
  policyEffectNote,
  policyLabel,
  refusedByPrivacy,
  verifyTargets,
  voicePaidView,
  voicePrivacy,
  budgetView,
} from "../../src/lib/friday/models-limits";

const NOW = 1_800_000_000_000;
const bill = (over: Partial<BillingState> = {}): BillingState =>
  ({
    paidAccess: false,
    autoPaidUsage: false,
    killSwitch: false,
    grantScope: "off",
    grantUntil: 0,
    ...over,
  }) as BillingState;

const row = (id: string, over: Record<string, unknown> = {}): RegistryModel =>
  ({
    id,
    label: id,
    providerId: id.split(":")[0],
    providerName: id.split(":")[0],
    modelName: id.split(":")[1],
    choiceLabel: id.split(":")[1],
    type: "cloud",
    access: "free",
    visibility: "show",
    available: true,
    eligible: true,
    ...over,
  }) as unknown as RegistryModel;

describe("privacy read-outs are read-only facts", () => {
  it("chat privacy comes from the quality target alone", () => {
    expect(chatPrivacy("private")).toMatchObject({ label: "Chat", value: "Private", on: true });
    expect(chatPrivacy("balanced")).toMatchObject({ value: "Standard", on: false });
    expect(chatPrivacy("balanced").note).toContain("Sensitive content still stays on this PC");
  });

  it("voice privacy comes from the voice preference", () => {
    expect(voicePrivacy(true)).toMatchObject({
      label: "Voice",
      on: true,
      value: "Privacy mode on",
    });
    expect(voicePrivacy(false).on).toBe(false);
  });

  it("lists the cloud models the Private target refuses, and none otherwise", () => {
    const models = [
      row("gemini:flash"),
      row("openai:gpt", { visibility: "hide" }),
      row("ollama:l", { type: "local" }),
    ];
    expect(refusedByPrivacy(models, "balanced")).toMatchObject({ count: 0, names: [] });
    const refused = refusedByPrivacy(models, "private");
    expect(refused.count).toBe(1);
    expect(refused.names).toEqual(["flash"]);
    expect(refused.reason).toContain("Private");
  });
});

describe("billing words", () => {
  it("paid is open only with access or a live grant, and never with the kill switch", () => {
    expect(paidView(bill(), NOW).open).toBe(false);
    expect(paidView(bill({ paidAccess: true }), NOW).open).toBe(true);
    expect(paidView(bill({ paidAccess: true, killSwitch: true }), NOW)).toMatchObject({
      open: false,
      kill: true,
    });
    expect(paidView(bill({ grantScope: "session", grantUntil: NOW + 1000 }), NOW).open).toBe(true);
    expect(paidView(bill({ grantScope: "session", grantUntil: NOW - 1 }), NOW).open).toBe(false);
    expect(grantIsLive(bill({ grantScope: "always" }), NOW)).toBe(true);
  });

  it("describes the grant in a sentence", () => {
    expect(paidView(bill(), NOW).grantLine).toBe("No grant is active.");
    expect(paidView(bill({ killSwitch: true }), NOW).grantLine).toContain("kill switch");
    expect(paidView(bill({ grantScope: "request" }), NOW).grantLine).toContain("one-request");
    expect(
      paidView(bill({ grantScope: "session", grantUntil: NOW + 5000 }), NOW).grantLine,
    ).toContain("1-hour grant ends at");
  });

  it("shows voice paid use read-only", () => {
    expect(voicePaidView({ paidAllowed: false, paidApproved: false })).toMatchObject({
      value: "Off",
      on: false,
    });
    expect(voicePaidView({ paidAllowed: true, paidApproved: false }).value).toBe(
      "Allowed, not approved",
    );
    expect(voicePaidView({ paidAllowed: true, paidApproved: true })).toMatchObject({
      value: "On",
      on: true,
    });
  });

  it("reads only the router's verdict for the budget and never invents an amount", () => {
    expect(budgetView(null, false).value).toBe("Unknown");
    expect(budgetView(null, true).value).toBe("Reading");
    expect(budgetView({ allows: true, reason: "none", configured: false }, true).value).toBe(
      "No cap set",
    );
    expect(
      budgetView({ allows: false, reason: "cap spent", configured: true }, true),
    ).toMatchObject({ value: "Cap reached", warn: true });
    expect(budgetView({ allows: true, reason: "under cap", configured: true }, true).value).toBe(
      "Within cap",
    );
    for (const v of [
      budgetView(null, true),
      budgetView({ allows: true, reason: "x", configured: true }, true),
    ]) {
      expect(v.line).not.toMatch(/\$\s?\d/);
    }
  });

  it("raises the Limits dot for the kill switch, open paid access or a reached cap", () => {
    expect(limitsWarning(bill(), null, NOW)).toBeUndefined();
    expect(limitsWarning(bill({ killSwitch: true }), null, NOW)).toContain("kill switch");
    expect(limitsWarning(bill({ paidAccess: true }), null, NOW)).toBe("Paid access is on");
    expect(limitsWarning(bill(), { allows: false, reason: "r", configured: true }, NOW)).toContain(
      "cap",
    );
    expect(
      limitsWarning(bill(), { allows: false, reason: "r", configured: false }, NOW),
    ).toBeUndefined();
  });
});

describe("cost policy", () => {
  it("offers exactly the four policies the router stores, each with a hint", () => {
    expect(COST_POLICY_CHOICES.map((c) => c.key)).toEqual([
      "free-only",
      "free-preferred",
      "allow-paid",
      "paid-only",
    ]);
    for (const c of COST_POLICY_CHOICES) expect(c.hint.length).toBeGreaterThan(10);
    expect(policyLabel("allow-paid")).toBe("Paid");
    expect(policyLabel("nonsense")).toBe("Free first");
  });

  it("explains when the policy in force differs from the one chosen", () => {
    expect(policyEffectNote("allow-paid", "allow-paid")).toBe("");
    expect(policyEffectNote("allow-paid", "free-preferred")).toContain("applies Free first");
  });
});

describe("pricing evidence and owner decisions", () => {
  const knowledge = [
    {
      id: "gemini",
      source: "https://x",
      sourceName: "Gemini pricing",
      basis: "official page",
      checkedAt: 1,
      ageMs: 86_400_000,
      state: "cached" as const,
    },
    {
      id: "groq",
      source: "https://y",
      basis: "",
      checkedAt: 0,
      ageMs: null,
      state: "no-proof" as const,
    },
    {
      id: "openai",
      source: "https://z",
      basis: "official page",
      checkedAt: 1,
      ageMs: 1000,
      state: "fresh" as const,
    },
  ];

  it("turns each source into a verdict, where it came from and how old it is", () => {
    const rows = evidenceRows(knowledge);
    expect(rows.map((r) => r.verdict)).toEqual(["Cached", "No proof", "Official proof"]);
    expect(rows[1]!.checked).toBe("never");
    expect(rows[0]!.checked).toContain("old");
    expect(evidenceSummary(knowledge)).toBe("3 sources, 1 cached, 1 with no proof");
    expect(evidenceSummary([])).toBe("");
  });

  it("groups what the owner declared by provider, free and not free", () => {
    const declared = (id: string, access: string) =>
      row(id, { access, accessRecord: { evidence: { source: "owner_declared" } } });
    const models = [
      declared("groq:a", "free"),
      declared("groq:b", "paid"),
      row("gemini:flash"),
      declared("local:x", "free"),
    ];
    const out = ownerDecisions(models);
    expect(out.map((d) => d.providerId).sort()).toEqual(["groq", "local"]);
    const groq = out.find((d) => d.providerId === "groq")!;
    expect(groq.free).toHaveLength(1);
    expect(groq.paid).toHaveLength(1);
    expect(ownerDecisions([row("gemini:flash")])).toEqual([]);
  });

  it("checks capabilities only on a free-verified model that can answer", () => {
    const models = [
      row("gemini:flash"),
      row("openai:gpt", { access: "paid", visibility: "hide" }),
      row("g:cool", { visibility: "disabled" }),
    ];
    expect(verifyTargets(models).map((m) => m.id)).toEqual(["gemini:flash"]);
  });
});
