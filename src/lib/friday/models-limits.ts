/**
 * FRIDAY · what the Models page Limits tab shows and says (pure).
 *
 * The Limits tab is the one home of the firewalls and the cost rules. It owns no rule: the privacy and billing
 * firewalls live in the main process (`electron/billing-policy.cjs`, `electron/model-router.cjs`), and this file only
 * reads the state they expose and turns it into plain words. Privacy is shown as two read-outs because it is two
 * settings: chat privacy comes from the quality target, voice privacy from the voice preferences. Nothing here can
 * switch privacy off or write a paid flag.
 */
import type { BillingState, KnowledgeStatusRow, ModelBudget } from "./desktop";
import { cachedAgeLabel } from "./model-chips";
import { providerById } from "./model-catalog";
import type { RegistryModel, UsagePolicy } from "./model-registry";
import { cloudRows, isOwnerDeclared, rowUsable, rowVisibility } from "./models-cloud";
import type { VoiceCloudPrefs } from "./voice-engine/voice-cloud-settings";

type Tone = "primary" | "accent" | "warning" | "magenta" | "destructive" | "muted";

/* ----------------------------------------------------------------- privacy */

export type PrivacyReadout = {
  label: string;
  /** Short value for the pill: "Standard", "Private", "Privacy mode off". */
  value: string;
  on: boolean;
  tone: Tone;
  /** One sentence that says where the setting lives. */
  note: string;
};

/** Chat privacy: derived from the quality target alone. Private keeps every chat turn on this PC. */
export function chatPrivacy(qualityTarget: string): PrivacyReadout {
  const on = qualityTarget === "private";
  return {
    label: "Chat",
    value: on ? "Private" : "Standard",
    on,
    tone: on ? "primary" : "muted",
    note: on
      ? "Quality target is Private: every chat turn stays on this PC."
      : "Quality target is not Private. Sensitive content still stays on this PC.",
  };
}

/** Voice privacy: `preferences.voice.privacyMode`. On means cloud speech stays off. */
export function voicePrivacy(privacyMode: boolean): PrivacyReadout {
  return {
    label: "Voice",
    value: privacyMode ? "Privacy mode on" : "Privacy mode off",
    on: privacyMode,
    tone: privacyMode ? "primary" : "muted",
    note: privacyMode
      ? "Cloud speech stays off. Voice privacy is a Settings > Voice choice."
      : "Voice privacy is a Settings > Voice choice.",
  };
}

export type Refused = { count: number; names: string[]; reason: string };

/**
 * The cloud models that are refused because of privacy right now. Only the Private quality target refuses cloud models
 * (it keeps the whole chat turn on this PC), and it refuses the ones that would otherwise be listed. The count is
 * what the router's own rows say, never a guess.
 */
export function refusedByPrivacy(models: readonly RegistryModel[], qualityTarget: string): Refused {
  if (qualityTarget !== "private") {
    return { count: 0, names: [], reason: "" };
  }
  const rows = cloudRows(models).filter((row) => rowVisibility(row) !== "hide");
  return {
    count: rows.length,
    names: rows.map((row) => row.choiceLabel || row.modelName || row.id),
    reason: "The Private quality target keeps every chat turn on this PC.",
  };
}

export const SENSITIVE_RULE = "SENSITIVE content never goes to a cloud model, search or connector.";
export const LOCAL_ALWAYS_RULE = "Models on this PC stay available, online or offline.";

/* ----------------------------------------------------------------- billing */

export type PaidView = {
  /** Paid models may answer: access or a live grant, and the kill switch is off. */
  open: boolean;
  kill: boolean;
  grantLive: boolean;
  /** "No grant is active." or "A 1-hour grant ends at 14:05." */
  grantLine: string;
};

/** Whether a grant still counts: always, or a session grant before its end, or a one-request grant not yet spent. */
export function grantIsLive(billing: BillingState, now: number): boolean {
  if (billing.grantScope === "off") return false;
  if (billing.grantScope === "session") return billing.grantUntil > now;
  return true;
}

export function paidView(billing: BillingState, now: number): PaidView {
  const grantLive = grantIsLive(billing, now);
  const kill = billing.killSwitch;
  const open = !kill && (billing.paidAccess || grantLive);
  let grantLine = "No grant is active.";
  if (kill) grantLine = "The kill switch is on, so no grant can be active.";
  else if (grantLive && billing.grantScope === "session") {
    grantLine = `A 1-hour grant ends at ${new Date(billing.grantUntil).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })}.`;
  } else if (grantLive && billing.grantScope === "request")
    grantLine = "A one-request grant is waiting to be used.";
  else if (grantLive) grantLine = "A standing grant is active.";
  return { open, kill, grantLive, grantLine };
}

export type VoicePaidView = { value: string; on: boolean; line: string };

/** Voice paid use: read-only here. The allowance and the approval live in Settings > Voice. */
export function voicePaidView(
  cloud: Pick<VoiceCloudPrefs, "paidAllowed" | "paidApproved">,
): VoicePaidView {
  if (cloud.paidAllowed && cloud.paidApproved) {
    return { value: "On", on: true, line: "Allowed and approved in Settings > Voice." };
  }
  if (cloud.paidAllowed) {
    return {
      value: "Allowed, not approved",
      on: false,
      line: "Allowed, but not approved yet. The approval lives in Settings > Voice.",
    };
  }
  return {
    value: "Off",
    on: false,
    line: "Off. Read-only here; the approval lives in Settings > Voice.",
  };
}

export type BudgetRead = ModelBudget;

/** What he typed as a cap: an amount, null for none (empty), undefined for something that is no amount. */
export function capAmount(text: string): number | null | undefined {
  const value = text.trim().replace(/^\$\s*/, "");
  if (!value) return null;
  return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : undefined;
}

export const capText = (cap: number | null | undefined): string =>
  typeof cap === "number" ? String(cap) : "";

const dollars = (value: number) =>
  `$${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;

/** What the main process counted, in plain words; nothing before it has been read. */
export function spentLines(budget: BudgetRead | null): string[] {
  if (typeof budget?.spentDayUsd !== "number" || typeof budget.spentMonthUsd !== "number")
    return [];
  const unpriced = budget.unpricedMonth ?? 0;
  return [
    `Spent today: ${dollars(budget.spentDayUsd)}. This month: ${dollars(budget.spentMonthUsd)}.`,
    ...(unpriced > 0
      ? [
          `Not in this sum: ${unpriced} paid ${unpriced === 1 ? "call" : "calls"} this month with no price FRIDAY can read.`,
        ]
      : []),
  ];
}

export type BudgetView = { value: string; tone: Tone; line: string; warn: boolean };

/** The budget in words: the router's own verdict, so the page never invents a figure. */
export function budgetView(budget: BudgetRead | null, desktop: boolean): BudgetView {
  if (!desktop) {
    return {
      value: "Unknown",
      tone: "muted",
      line: "The budget is read by the FRIDAY desktop app.",
      warn: false,
    };
  }
  if (!budget) {
    return { value: "Reading", tone: "muted", line: "Reading the budget...", warn: false };
  }
  if (!budget.configured) {
    return {
      value: "No cap set",
      tone: "muted",
      line: "No spending cap is set. Paid answers are limited by Paid AI access, the 1-hour grant and the kill switch.",
      warn: false,
    };
  }
  if (!budget.allows) {
    return {
      value: "Cap reached",
      tone: "destructive",
      line: `Paid answers are stopped: ${budget.reason}.`,
      warn: true,
    };
  }
  return {
    value: "Within cap",
    tone: "accent",
    line: "A spending cap is set. A paid call that would pass it is refused.",
    warn: false,
  };
}

/** The Limits tab's warning dot: the reason when paid is on, the kill switch is on, or the budget is spent. */
export function limitsWarning(
  billing: BillingState,
  budget: BudgetRead | null,
  now: number,
): string | undefined {
  if (billing.killSwitch) return "Emergency kill switch is on";
  if (paidView(billing, now).open) return "Paid access is on";
  if (budget && budget.configured && !budget.allows) return "The spending cap is reached";
  return undefined;
}

/* ------------------------------------------------------------ cost policy */

export type PolicyChoice = { key: UsagePolicy; label: string; hint: string };

/**
 * The cost policies the router stores. `Balanced` and `Quality first` are names in the router's cost vocabulary that map
 * onto the same stored values as `Free first` and `Paid`, so they are not separate choices here: a choice that read back
 * as another one would be a dead control.
 */
export const COST_POLICY_CHOICES: readonly PolicyChoice[] = [
  {
    key: "free-only",
    label: "Free only",
    hint: "Only models with official free proof, and models on this PC, may answer.",
  },
  {
    key: "free-preferred",
    label: "Free first",
    hint: "Use a proven-free model when one can answer, then others the firewalls allow.",
  },
  {
    key: "allow-paid",
    label: "Paid",
    hint: "Paid models may answer when Paid AI access is on; your spending cap still stops them.",
  },
  {
    key: "paid-only",
    label: "Paid only",
    hint: "Only paid models answer. Free and local models are skipped.",
  },
] as const;

export const POLICY_ALIAS_NOTE =
  "Balanced follows Free first and Quality first follows Paid: the router keeps these four policies. Paid values still need Paid AI access.";

export function policyLabel(policy: string): string {
  return COST_POLICY_CHOICES.find((c) => c.key === policy)?.label ?? "Free first";
}

/** When the stored policy and the one enforced now differ, say why (paid access off collapses a paid policy). */
export function policyEffectNote(requested: string, effective: string): string {
  if (requested === effective) return "";
  return `You chose ${policyLabel(requested)}, but FRIDAY applies ${policyLabel(effective)} now: paid access is off or a rule limits it.`;
}

/* ---------------------------------------------------------- pricing evidence */

export type EvidenceRow = {
  id: string;
  name: string;
  state: KnowledgeStatusRow["state"];
  verdict: string;
  tone: Tone;
  source: string;
  checked: string;
};

const VERDICT: Record<KnowledgeStatusRow["state"], { text: string; tone: Tone }> = {
  fresh: { text: "Official proof", tone: "accent" },
  cached: { text: "Cached", tone: "warning" },
  "no-proof": { text: "No proof", tone: "muted" },
};

/** One row per pricing source: who it is for, what it proves, where it came from and how old the copy is. */
export function evidenceRows(rows: readonly KnowledgeStatusRow[]): EvidenceRow[] {
  return rows.map((row) => {
    const verdict = VERDICT[row.state] ?? VERDICT["no-proof"];
    const name = providerById.get(row.id as never)?.name ?? row.sourceName ?? row.id;
    return {
      id: row.id,
      name,
      state: row.state,
      verdict: verdict.text,
      tone: verdict.tone,
      source: row.basis || row.sourceName || row.source,
      checked:
        row.ageMs === null || row.ageMs === undefined
          ? "never"
          : cachedAgeLabel(row.ageMs) === "today"
            ? "today"
            : `${cachedAgeLabel(row.ageMs)} old`,
    };
  });
}

/** "5 sources, 2 cached." for the block's one-line state. */
export function evidenceSummary(rows: readonly KnowledgeStatusRow[]): string {
  if (rows.length === 0) return "";
  const cached = rows.filter((row) => row.state === "cached").length;
  const none = rows.filter((row) => row.state === "no-proof").length;
  return `${rows.length} sources, ${cached} cached, ${none} with no proof`;
}

/* --------------------------------------------------------- owner decisions */

export type Decision = {
  providerId: string;
  name: string;
  free: RegistryModel[];
  paid: RegistryModel[];
};

/**
 * What the owner declared, from the router's own access records: a model is owner-declared when its price evidence
 * came from the owner's word (Treat key as free tier, Mark this model free). Read-only here; the declaration is made
 * and removed on the provider card in Cloud > All cloud providers.
 */
export function ownerDecisions(models: readonly RegistryModel[]): Decision[] {
  const byProvider = new Map<string, RegistryModel[]>();
  for (const row of cloudRows(models)) {
    if (!isOwnerDeclared(row)) continue;
    byProvider.set(row.providerId, [...(byProvider.get(row.providerId) ?? []), row]);
  }
  return [...byProvider.entries()].map(([providerId, rows]) => ({
    providerId,
    name: rows[0]?.providerName || providerById.get(providerId as never)?.name || providerId,
    free: rows.filter((row) => row.access === "free"),
    paid: rows.filter((row) => row.access !== "free"),
  }));
}

/** Models a capability check may use: official-free proof and able to answer now. */
export const verifyTargets = (models: readonly RegistryModel[]): RegistryModel[] =>
  cloudRows(models).filter((row) => row.access === "free" && rowUsable(row));
