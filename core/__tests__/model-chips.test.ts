/**
 * The model chip vocabulary: the same fact is always the same words, icon and
 * tone. A paid or unknown-cost model is never called free, a model that cannot
 * answer is never Ready, and every chip carries a label as well as a tone.
 */
import { describe, expect, it } from "vitest";
import {
  MODEL_STATE_LABELS,
  STALE_PROOF_DAYS,
  cachedAgeLabel,
  chipsForRegistryModel,
  costChip,
  fitChip,
  fitFromSupport,
  placeChip,
  rowChips,
  stateChip,
  waitLabel,
} from "../../src/lib/friday/model-chips";
import type { RegistryModel } from "../../src/lib/friday/model-registry";

const TONES = new Set(["primary", "accent", "warning", "magenta", "destructive", "muted"]);
const DAY = 86_400_000;

describe("place", () => {
  it("says This PC, Cloud, or who hosts it", () => {
    expect(placeChip("local").label).toBe("This PC");
    expect(placeChip("cloud").label).toBe("Cloud");
    const hosted = placeChip("cloud", { hostedBy: "Groq" });
    expect(hosted.label).toBe("Hosted by Groq");
    expect(hosted.reason).toMatch(/leaves this PC/);
    expect(hosted.tone).toBe("warning");
  });
});

describe("cost", () => {
  it("a local model is Free, a proven-free cloud model is Free", () => {
    expect(costChip({ access: "local" }).label).toBe("Free");
    expect(costChip({ access: "free" }).label).toBe("Free");
  });

  it("a paid model is Paid and an unproven one is Cost unknown, never Free", () => {
    expect(costChip({ access: "paid" })).toMatchObject({ label: "Paid", tone: "warning" });
    const unknown = costChip({ access: "unknown" });
    expect(unknown.label).toBe("Cost unknown");
    expect(unknown.reason).toMatch(/treats it as paid/);
    for (const access of ["paid", "unknown"] as const) {
      expect(costChip({ access, cached: true, cachedAgeMs: 10 * DAY }).label).not.toBe("Free");
    }
  });

  it("a cached free proof stays Free, shows its age, and warns only when it is old", () => {
    const fresh = costChip({ access: "free", cached: true, cachedAgeMs: 5 * 3_600_000 });
    expect(fresh.label).toBe("Free");
    expect(fresh.detail).toBe("(cached 5h)");
    expect(fresh.tone).toBe("accent");
    const stale = costChip({ access: "free", cached: true, cachedAgeMs: STALE_PROOF_DAYS * DAY });
    expect(stale.label).toBe("Free");
    expect(stale.tone).toBe("warning");
    expect(stale.text).toBe("Free (cached 3d)");
    expect(stale.reason).toMatch(/never billed/);
  });

  it("reads an age the way a person does", () => {
    expect(cachedAgeLabel(0)).toBe("today");
    expect(cachedAgeLabel(30 * 60_000)).toBe("today");
    expect(cachedAgeLabel(5 * 3_600_000)).toBe("5h");
    expect(cachedAgeLabel(2 * DAY + 3_600_000)).toBe("2d");
    expect(cachedAgeLabel(Number.NaN)).toBe("today");
    expect(cachedAgeLabel(-5)).toBe("today");
  });
});

describe("fit", () => {
  it("maps a support level to a chip, and gives no chip for Unknown", () => {
    expect(fitFromSupport("Optimal")).toBe("fits");
    expect(fitFromSupport("Supported")).toBe("fits");
    expect(fitFromSupport("Tight")).toBe("slow");
    expect(fitFromSupport("CPU only")).toBe("slow");
    expect(fitFromSupport("Unsupported")).toBe("wont-fit");
    expect(fitFromSupport("Unknown")).toBeNull();
  });

  it("names the sizes when it knows them", () => {
    const chip = fitChip("slow", { needGb: 9.46, haveGb: 6 });
    expect(chip.label).toBe("May be slow");
    expect(chip.reason).toContain("9.5 GB");
    expect(chip.reason).toContain("6 GB");
    expect(fitChip("wont-fit").tone).toBe("destructive");
    expect(fitChip("wont-fit").reason).toMatch(/still try/);
    expect(fitChip("fits").label).toBe("Fits");
  });
});

describe("state", () => {
  it("covers every label of the vocabulary", () => {
    const seen = new Set<string>([
      stateChip({ active: true }).label,
      stateChip({}).label,
      stateChip({ needsKey: true }).label,
      stateChip({ installed: false }).label,
      stateChip({ downloading: true }).label,
      stateChip({ coolingDown: true }).label,
      stateChip({ rateLimited: true }).label,
      stateChip({ quarantined: true }).label,
      stateChip({ recovering: true }).label,
      stateChip({ blockedReason: "Privacy rule." }).label,
      stateChip({ wired: false }).label,
      stateChip({ retiring: true }).label,
      stateChip({ updateAvailable: true }).label,
      stateChip({ allowedWaitingForPaid: true }).label,
    ]);
    expect([...seen].sort()).toEqual([...MODEL_STATE_LABELS].sort());
  });

  it("every chip has a label, a text, an icon, a known tone", () => {
    const inputs = [
      {},
      { active: true },
      { needsKey: true },
      { installed: false },
      { coolingDown: true, cooldownUntil: 100_000, now: 0 },
      { ready: false },
    ];
    for (const input of inputs) {
      const chip = stateChip(input);
      expect(chip.label.length).toBeGreaterThan(0);
      expect(chip.text.startsWith(chip.label)).toBe(true);
      expect(chip.icon.length).toBeGreaterThan(0);
      expect(TONES.has(chip.tone)).toBe(true);
    }
  });

  it("puts what stops a model before what is good", () => {
    expect(stateChip({ active: true, coolingDown: true }).label).toBe("Cooling down");
    expect(stateChip({ active: true, quarantined: true }).label).toBe("Quarantined");
    expect(stateChip({ active: true, blockedReason: "x" }).label).toBe("Blocked");
    expect(stateChip({ active: true, needsKey: true }).label).toBe("Needs key");
    expect(stateChip({ active: true, installed: false }).label).toBe("Not installed");
    expect(stateChip({ quarantined: true, coolingDown: true }).label).toBe("Quarantined");
    expect(stateChip({ rateLimited: true, coolingDown: true }).label).toBe("Rate limited");
    expect(stateChip({ active: true, ready: false }).label).toBe("Active");
    expect(stateChip({ ready: false }).label).toBe("Blocked");
    expect(stateChip({ ready: false }).tone).toBe("muted");
  });

  it("shows how long a cooldown has left", () => {
    expect(stateChip({ coolingDown: true, cooldownUntil: 3 * 60_000, now: 0 }).text).toBe(
      "Cooling down 3 min",
    );
    expect(stateChip({ rateLimited: true, cooldownUntil: 40_000, now: 0 }).detail).toBe("40 s");
    expect(waitLabel(0)).toBe("1 s");
    expect(waitLabel(120_000)).toBe("2 min");
    expect(waitLabel(3 * 3_600_000)).toBe("3 h");
  });

  it("states a stopped runner and a paid wait in words the owner can act on", () => {
    expect(stateChip({ runnerStopped: true }).reason).toMatch(/Local tab/);
    expect(stateChip({ allowedWaitingForPaid: true }).reason).toMatch(/Limits tab/);
    expect(stateChip({ needsKey: true }).reason).toMatch(/Cloud tab/);
    expect(stateChip({ retiring: true, successor: "Model B" }).reason).toContain("Model B");
  });
});

describe("a row", () => {
  it("is usable only when Ready or Active, and then has no reason line", () => {
    const ok = rowChips({ place: "local", access: "local", state: { ready: true } });
    expect(ok.usable).toBe(true);
    expect(ok.reasonLine).toBe("");
    const stopped = rowChips({ place: "cloud", access: "free", state: { needsKey: true } });
    expect(stopped.usable).toBe(false);
    expect(stopped.reasonLine).toBe(stopped.state.reason);
    expect(stopped.reasonLine.length).toBeGreaterThan(0);
  });

  it("carries a fit chip only when one is given", () => {
    const none = rowChips({ place: "local", access: "local", state: {} });
    expect(none.fit).toBeNull();
    const some = rowChips({
      place: "local",
      access: "local",
      fit: { kind: "fits" },
      state: {},
    });
    expect(some.fit?.label).toBe("Fits");
  });
});

describe("a registry row", () => {
  const base = {
    id: "gemini:flash",
    label: "Gemini Flash",
    type: "cloud",
    access: "free",
    available: true,
    eligible: true,
    coolingDown: false,
    visibility: "show",
  } as unknown as RegistryModel;
  const withState = (over: Partial<RegistryModel>) => ({ ...base, ...over }) as RegistryModel;

  it("a live free cloud row is Cloud, Free, Ready", () => {
    const chips = chipsForRegistryModel(base);
    expect(chips.place.label).toBe("Cloud");
    expect(chips.cost.label).toBe("Free");
    expect(chips.state.label).toBe("Ready");
    expect(chips.usable).toBe(true);
  });

  it("the active row says Active", () => {
    expect(chipsForRegistryModel(base, { active: true }).state.label).toBe("Active");
  });

  it("a cloud row with no key says Needs key, a local row not on disk says Not installed", () => {
    expect(chipsForRegistryModel(withState({ available: false })).state.label).toBe("Needs key");
    const local = withState({ type: "local", available: false, access: "free" });
    expect(chipsForRegistryModel(local).state.label).toBe("Not installed");
    expect(chipsForRegistryModel(local).cost.label).toBe("Free");
  });

  it("a rate limit and a plain cooldown read differently", () => {
    const limited = withState({ coolingDown: true, healthCategory: "rate_limited" } as never);
    const cooling = withState({ coolingDown: true, healthCategory: "timeout" } as never);
    expect(chipsForRegistryModel(limited).state.label).toBe("Rate limited");
    expect(chipsForRegistryModel(cooling).state.label).toBe("Cooling down");
  });

  it("a paid row hidden by the billing firewall waits for paid access, and is not Free", () => {
    const paid = withState({ access: "paid", visibility: "hide" } as never);
    const chips = chipsForRegistryModel(paid);
    expect(chips.cost.label).toBe("Paid");
    expect(chips.state.label).toBe("Allowed - waiting for paid access");
    expect(chips.usable).toBe(false);
  });

  it("an invalid key or a billing refusal is Blocked with the router's own reason", () => {
    const blocked = withState({
      healthCategory: "invalid_key",
      reason: "The key was refused.",
    } as never);
    const chips = chipsForRegistryModel(blocked);
    expect(chips.state.label).toBe("Blocked");
    expect(chips.reasonLine).toBe("The key was refused.");
  });
});
