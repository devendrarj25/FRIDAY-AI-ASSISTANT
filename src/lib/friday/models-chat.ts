/**
 * FRIDAY · what the Models page Chat tab shows and says (pure).
 *
 * The Chat tab draws from three owners and adds no fourth: the selection modes and their previews
 * (`model-modes.ts`), the live registry rows the router reads (`model-registry.ts`), and the job assignments
 * (`model-jobs.ts`, `models-engine.ts`). This file only arranges what they say: which registry rows the list may show
 * after the privacy and billing rules, which strategies a set of picks can really run, which models each job can be
 * given, and the plain sentences that keep the page honest about what will happen and what is not wired.
 *
 * Nothing here selects a model, writes a store or calls the router. The tab writes through `applySelectionMode`,
 * `pinManualModel`, `toggleMultiPick`, `setMultiStrategy` and `setManualFallbackPolicy` (model-modes.ts).
 */
import { registryRowMatches, type ModelSpec, type SystemProfile } from "./model-catalog";
import { fitDetailFor, rowFromRegistryModel, type ModelRowData } from "./model-row-data";
import { stateChip, type FitKind } from "./model-chips";
import { MODEL_JOBS, type ModelJob } from "./model-jobs";
import {
  STRATEGY_CAPABILITIES,
  type ModeResolution,
  type StrategyCapability,
  selectionMode,
} from "./model-modes";
import type { ModelLiveStatus } from "./desktop";
import {
  ROUTE_MODE_LABELS,
  ROUTE_STRATEGIES,
  type QualityTarget,
  type RegistryModel,
  type RouteMode,
  type RouteStrategy,
} from "./model-registry";

/* ------------------------------------------------------------- the model list */

/** The registry's hide reasons that are the billing firewall at work (cost, not what the model is). */
const BILLING_REASONS = {
  paid: ["paid-off", "paid-only"],
  unknown: ["cost-unknown"],
  stale: ["pricing-stale"],
} as const;

export type HiddenByRules = {
  /** Models the billing firewall keeps off until paid access is on, or until their price is proven. */
  total: number;
  paid: number;
  unknown: number;
  stale: number;
};

/** Plain words for a registry reason that explains a row which cannot answer. */
const REASON_WORDS: Record<string, string> = {
  "not-connected": "Its provider is not connected. Connect it in the Cloud tab.",
  retired: "The provider has retired this model.",
};

export type ChatListEntry = {
  model: RegistryModel;
  /** It can answer a chat turn now (after the privacy and billing rules). */
  usable: boolean;
  /** Why it cannot answer, in a sentence. Empty when it can. */
  reason: string;
  /** The Private quality target keeps it off: a cloud model while chat must stay on this PC. */
  privateBlocked: boolean;
};

export type ChatList = {
  entries: ChatListEntry[];
  /** How many entries can answer now. */
  usableCount: number;
  hidden: HiddenByRules;
};

const byPriority = (a: RegistryModel, b: RegistryModel) => (b.priority ?? 0) - (a.priority ?? 0);

/** What an older registry snapshot (no `visibility` field) means, so the list never breaks on one. */
function visibilityOf(model: RegistryModel): "show" | "disabled" | "hide" {
  if (model.visibility) return model.visibility;
  if (model.available && model.eligible) return "show";
  return model.coolingDown ? "disabled" : "hide";
}

const reasonKind = (reason: string | null | undefined): keyof typeof BILLING_REASONS | "other" => {
  const text = String(reason || "");
  for (const kind of ["paid", "unknown", "stale"] as const) {
    if ((BILLING_REASONS[kind] as readonly string[]).includes(text)) return kind;
  }
  return "other";
};

export const PRIVATE_TARGET_REASON =
  "The Private quality target keeps every chat turn on this PC, so no cloud model answers.";

/**
 * The rows the chat list may show, from the live registry rows.
 *
 *  - A row the router shows and can use is usable.
 *  - A row the router shows but cannot use now (cooling down, out of quota, not loaded) is listed with its reason.
 *  - A row the billing firewall hides is never listed, whatever the switch says: it is only counted, so the footer
 *    can say how many wait for paid access. No teaser row, no greyed copy.
 *  - A row hidden for another reason (a provider that is not connected, a retired model) is listed only when
 *    `showAll` is on, with its reason. A model that is not a chat model never is.
 *  - The Private quality target keeps cloud rows out of use: listed, not usable, with the reason.
 */
export function buildChatList(
  models: readonly RegistryModel[],
  options: { showAll?: boolean; privateTarget?: boolean } = {},
): ChatList {
  const entries: ChatListEntry[] = [];
  const hidden: HiddenByRules = { total: 0, paid: 0, unknown: 0, stale: 0 };
  for (const model of [...models].sort(byPriority)) {
    const visibility = visibilityOf(model);
    if (visibility === "hide") {
      const kind = reasonKind(model.reason);
      if (kind !== "other") {
        hidden.total += 1;
        hidden[kind] += 1;
        continue;
      }
      const words = REASON_WORDS[String(model.reason || "")];
      if (options.showAll && words) {
        entries.push({ model, usable: false, reason: words, privateBlocked: false });
      }
      continue;
    }
    if (visibility === "disabled") {
      entries.push({
        model,
        usable: false,
        reason: model.disabledReason || "It cannot answer right now.",
        privateBlocked: false,
      });
      continue;
    }
    if (options.privateTarget && model.type === "cloud") {
      entries.push({ model, usable: false, reason: PRIVATE_TARGET_REASON, privateBlocked: true });
      continue;
    }
    entries.push({ model, usable: true, reason: "", privateBlocked: false });
  }
  return { entries, usableCount: entries.filter((e) => e.usable).length, hidden };
}

export type PlaceFilter = "all" | "local" | "cloud";
export type CostFilter = "all" | "free";

/** Search, Place and Cost filters over the list. Local models cost nothing, so Free keeps them. */
export function filterChatList(
  entries: readonly ChatListEntry[],
  filters: { query?: string; place?: PlaceFilter; cost?: CostFilter },
): ChatListEntry[] {
  const query = (filters.query ?? "").trim().toLowerCase();
  return entries.filter(({ model }) => {
    if (filters.place === "local" && model.type !== "local") return false;
    if (filters.place === "cloud" && model.type !== "cloud") return false;
    if (filters.cost === "free" && model.type === "cloud" && model.access !== "free") return false;
    if (!query) return true;
    const text = `${model.choiceLabel || ""} ${model.label || ""} ${model.modelName || ""} ${
      model.providerName || model.provider || ""
    } ${(model.marks || []).join(" ")}`.toLowerCase();
    return query.split(/\s+/).every((word) => text.includes(word));
  });
}

/** "Hidden by rules (13): 13 paid models wait for paid access." Empty when nothing is hidden. */
export function hiddenByRulesLine(hidden: HiddenByRules): string {
  if (hidden.total <= 0) return "";
  const parts: string[] = [];
  if (hidden.paid) {
    parts.push(
      `${hidden.paid} paid ${hidden.paid === 1 ? "model waits" : "models wait"} for paid access`,
    );
  }
  if (hidden.unknown) {
    parts.push(
      `${hidden.unknown} with no price proof stay${hidden.unknown === 1 ? "s" : ""} off until paid access is on`,
    );
  }
  if (hidden.stale) {
    parts.push(
      `${hidden.stale} wait${hidden.stale === 1 ? "s" : ""} for fresh pricing info (refresh it in Limits)`,
    );
  }
  return `Hidden by rules (${hidden.total}): ${parts.join("; ")}.`;
}

/** The ids that answer chat now, so their rows say "In use": the first of the order, or all of a fan-out. */
export function inUseIds(resolution: ModeResolution | null): Set<string> {
  if (!resolution || resolution.order.length === 0) return new Set();
  if (resolution.fansOut) return new Set(resolution.order.map((step) => step.id));
  return new Set([resolution.order[0]!.id]);
}

/* ------------------------------------------------------ what a row's chips need */

/**
 * How well a model on this PC fits, for the row's fit chip. Only for a local model that has a catalogue entry and only
 * once the PC was measured: an unmeasured PC says nothing rather than guessing.
 */
export function fitForRegistryModel(
  model: Pick<RegistryModel, "id" | "type" | "modelName" | "providerModelId" | "providerId">,
  catalog: readonly ModelSpec[],
  system: SystemProfile,
): { kind: FitKind; needGb?: number; haveGb?: number } | null {
  if (model.type !== "local" || !system.probedAt) return null;
  const spec = catalog.find((entry) => entry.kind === "local" && registryRowMatches(entry, model));
  if (!spec) return null;
  const detail = fitDetailFor(spec, system);
  if (!detail?.kind) return null;
  return {
    kind: detail.kind,
    ...(detail.needGb !== null ? { needGb: detail.needGb } : {}),
    ...(detail.haveGb !== null ? { haveGb: detail.haveGb } : {}),
  };
}

/**
 * Whether a free proof is an older copy that the daily refresh has not replaced yet, and how old it is. Read from the
 * router's own access record on the row; a row without one says nothing (the chip then reads plain "Free").
 */
export function proofCacheOf(model: RegistryModel): { cached?: boolean; cachedAgeMs?: number } {
  const record = (model as unknown as { accessRecord?: { evidence?: Record<string, unknown> } })
    .accessRecord;
  const evidence = record?.evidence;
  if (!evidence || evidence["cached"] !== true) return {};
  const age = Number(evidence["cachedAgeMs"]);
  return { cached: true, ...(Number.isFinite(age) ? { cachedAgeMs: age } : {}) };
}

/** The row the shared `ModelRow` draws for one entry of the chat list. */
export function chatRowFor(
  entry: ChatListEntry,
  ctx: {
    /** It answers chat now: the row says "In use" and its state reads Active. */
    active: boolean;
    paidOpen: boolean;
    killSwitch: boolean;
    privateTarget: boolean;
    fit: { kind: FitKind; needGb?: number; haveGb?: number } | null;
    usedByJob: string | null;
    lastUsedAt: number | null;
  },
): ModelRowData {
  const proof = proofCacheOf(entry.model);
  const base = rowFromRegistryModel(entry.model, {
    active: ctx.active,
    paidOpen: ctx.paidOpen,
    killSwitch: ctx.killSwitch,
    privateTarget: ctx.privateTarget,
    fit: ctx.fit,
    usedByJob: ctx.usedByJob,
    lastUsedAt: ctx.lastUsedAt,
    ...(proof.cached ? { cached: true } : {}),
    ...(proof.cachedAgeMs !== undefined ? { cachedAgeMs: proof.cachedAgeMs } : {}),
  });
  if (entry.usable) return base;
  // The router's own words say why it cannot answer; a Private target says so in the state chip too.
  const chips = {
    ...base.chips,
    ...(entry.privateBlocked ? { state: stateChip({ blockedReason: entry.reason }) } : {}),
    usable: false,
    reasonLine: entry.reason || base.chips.reasonLine,
  };
  return { ...base, inUse: false, chips, detail: { ...base.detail, chips } };
}

/* -------------------------------------------------------------- the modes */

/** What the footer of the mode picker says a mode does with the list below it. */
export type ListSelection = "none" | "radio" | "checkbox";

/** How the list below lets the owner choose, from the mode's own pick rule (never a hand-written list). */
export function selectionForMode(mode: RouteMode): ListSelection {
  const picks = selectionMode(mode).picks;
  if (picks.use === "pin") return "radio";
  if (picks.use === "pool") return "checkbox";
  return "none";
}

/** True when the manual fallback policy is read: only a Manual pin has one. */
export const showsManualFallback = (mode: RouteMode): boolean => mode === "manual";

/** The short mode name the page uses in sentences ("Auto", "Local only"). */
export const modeWord = (mode: RouteMode): string =>
  selectionMode(mode).label || (ROUTE_MODE_LABELS[mode].split(" (")[0] ?? "Auto");

/* ------------------------------------------------------------ quality target */

/**
 * What each quality target does in the router (`qualityAdjustment` in electron/model-router.cjs): it only adds or
 * removes score between models that are already allowed, so no target lets a blocked model through. Private is the one
 * that changes who may answer: the router keeps the whole turn on this PC.
 */
export const QUALITY_TARGET_HINTS: Record<QualityTarget, string> = {
  balanced: "Today's order. No extra weight.",
  fastest: "Favours quick models and low latency.",
  "best-quality": "Favours reasoning and coding strength.",
  cheapest: "Favours free and local models and weighs paid ones down.",
  private: "Keeps every chat turn on this PC. No cloud model answers.",
  reliable: "Favours models that have been answering without failures.",
  "deep-reasoning": "Favours reasoning strength.",
  "research-grade": "Favours research-capable models with a long context.",
  "local-preferred": "Favours models on this PC.",
  "cloud-preferred": "Favours cloud models the rules allow.",
  diverse: "Spreads work across different models when several answer.",
};

/* ---------------------------------------------------------------- strategies */

export type StrategyChoice = {
  id: RouteStrategy;
  label: string;
  description: string;
  wired: boolean;
  wiredNote: string | null;
  minModels: number;
  /** Can be chosen now: a backend runs it and the picks are enough. */
  selectable: boolean;
  /** Why it cannot be chosen, in a few words, or an empty string. */
  reason: string;
};

const choiceOf = (cap: StrategyCapability, picks: number | null): StrategyChoice => {
  // Auto picks the models itself, so it never needs the owner's picks and can always be put back.
  const enough = picks === null || cap.id === "auto" || picks >= cap.minModels;
  const reason = !cap.wired
    ? "Not wired yet"
    : !enough
      ? `needs ${cap.minModels} ${cap.minModels === 1 ? "model" : "models"}`
      : "";
  return {
    id: cap.id,
    label: cap.label,
    description: cap.description,
    wired: cap.wired,
    wiredNote: cap.wiredNote,
    minModels: cap.minModels,
    selectable: cap.wired && enough,
    reason,
  };
};

/**
 * Every route strategy, in the registry's order, with whether a set of picks can run it. `picks` is how many models
 * are picked; pass null to ignore the count (the Routing & Modes select, which stores a strategy for any mode).
 * A strategy that no backend runs says "Not wired yet" and is never selectable.
 */
export function strategyChoices(picks: number | null): StrategyChoice[] {
  return ROUTE_STRATEGIES.map((id) => choiceOf(STRATEGY_CAPABILITIES[id], picks));
}

/** The stored strategy applies to every mode in the router, so a left-over one still shapes Auto and Hybrid. */
export function strategyScopeNote(mode: RouteMode, strategy: RouteStrategy): string {
  if (strategy === "auto") return "";
  const cap = STRATEGY_CAPABILITIES[strategy];
  if (mode === "multi") return "";
  return `The ${cap.label} strategy is stored for every mode, so it also shapes ${modeWord(mode)} turns. Set it to Auto to let FRIDAY choose.`;
}

/* ---------------------------------------------------------------------- jobs */

/** The jobs the Chat tab gives a quick chip: the chat group without Brain (Brain is the row above them). */
export const QUICK_JOBS: readonly ModelJob[] = MODEL_JOBS.filter(
  (job) => job.group === "chat" && job.id !== "brain",
);

/**
 * The catalogue models that can be given a job: the job's categories, its own id list when it has one, and only
 * a model that is on this PC or connected. The same rule the Task routing selects use, so a chip and a row agree.
 */
export function jobModelOptions(
  job: Pick<ModelJob, "accepts" | "only">,
  catalog: readonly ModelSpec[],
  statusOf: (id: string) => string,
): ModelSpec[] {
  return catalog.filter(
    (model) =>
      job.accepts.includes(model.category) &&
      (!job.only || job.only.includes(model.id)) &&
      statusOf(model.id) !== "Not installed" &&
      statusOf(model.id) !== "Available",
  );
}

/* ----------------------------------------------------------- last answered by */

const ANSWERED = new Set(["answered", "won", "ok", "success", "done"]);

export type LastAnswer = { label: string; latencyMs: number | null; at: number };

/** The newest routing decision that answered, with the model's display name. Null when none has yet. */
export function lastAnsweredBy(
  decisions: ModelLiveStatus["decisions"],
  nameOf: (id: string) => string,
): LastAnswer | null {
  for (let i = decisions.length - 1; i >= 0; i -= 1) {
    const d = decisions[i]!;
    if (ANSWERED.has(String(d.outcome || "").toLowerCase())) {
      return { label: nameOf(d.modelId), latencyMs: d.latencyMs ?? null, at: d.at };
    }
  }
  return null;
}

/** "2.1 s" or "340 ms". */
export function latencyWord(ms: number | null): string {
  if (!ms || ms <= 0) return "";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

/** "just now", "3 min ago", "2 h ago". */
export function agoWord(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

/* ------------------------------------------------------------ honest sentences */

/** How many ready models are cooling down, for the one warning line of the Brain row. */
export function coolingCount(models: readonly RegistryModel[]): number {
  return models.filter((m) => m.coolingDown && visibilityOf(m) !== "hide").length;
}

/** Wording for the unwired local answer choices, so a label never promises what nothing runs. */
export const NOT_WIRED = "Not wired yet";
