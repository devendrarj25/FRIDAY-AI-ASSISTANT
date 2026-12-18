/**
 * FRIDAY · what the Models page Cloud tab shows and says (pure).
 *
 * The Cloud tab draws from three owners and adds no fourth: the provider registry (`model-catalog.ts`, which says
 * who can be connected and how), the live provider state (`models-engine.ts`, which says whether a key was accepted)
 * and the live registry rows the router reads (`model-registry.ts`, which say which model may answer and why not).
 * This file only arranges what they say: one card per connected provider, the proven-free board, the allowlist
 * summary, the words for a model that waits for paid access, and the small runners behind "Refresh free list" and
 * "Test my free models".
 *
 * Nothing here decides what the router may use, writes a key, or turns paid access on. A key is never read: the
 * page only knows whether one is stored. The probes it runs go through the same main-process path the chat uses, so
 * the privacy and billing rules apply first, and only a model with official free proof is ever tested.
 */
import { providerById, UNSUPPORTED_CLOUD, type Provider } from "./model-catalog";
import { cachedAgeLabel, costChip, type ModelChip } from "./model-chips";
import type { ProviderChatProbe, ProviderProbe } from "./desktop";
import type { RegistryModel } from "./model-registry";
import { proofCacheOf } from "./models-chat";
import type { ProviderState } from "./models-engine";

/* ----------------------------------------------------------------- the rows */

/** What an older registry snapshot (no `visibility` field) means, so nothing here breaks on one. */
export function rowVisibility(model: RegistryModel): "show" | "disabled" | "hide" {
  if (model.visibility) return model.visibility;
  if (model.available && model.eligible) return "show";
  return model.coolingDown ? "disabled" : "hide";
}

/** The router says it can answer now (after the privacy and billing rules). */
export const rowUsable = (model: RegistryModel): boolean => rowVisibility(model) === "show";

export const cloudRows = (models: readonly RegistryModel[]): RegistryModel[] =>
  models.filter((model) => model.type === "cloud");

/** The registry's hide reasons that are the billing firewall at work. */
export type BillingReasonKind = "paid" | "unknown" | "stale" | "other";

export function billingReasonOf(reason: string | null | undefined): BillingReasonKind {
  const text = String(reason || "");
  if (text === "paid-off" || text === "paid-only") return "paid";
  if (text === "cost-unknown") return "unknown";
  if (text === "pricing-stale") return "stale";
  return "other";
}

/** A row the billing firewall keeps off until paid access is on (or until its price is proven). */
export const waitsForBilling = (model: RegistryModel): boolean =>
  rowVisibility(model) === "hide" && billingReasonOf(model.reason) !== "other";

type AccessEvidence = { source?: unknown; verification?: unknown };

function accessRecordOf(model: RegistryModel): {
  verification?: unknown;
  evidence?: AccessEvidence;
} {
  const record = (model as unknown as { accessRecord?: Record<string, unknown> }).accessRecord;
  const evidence = record?.["evidence"];
  return {
    verification: record?.["verification"],
    ...(evidence && typeof evidence === "object" ? { evidence: evidence as AccessEvidence } : {}),
  };
}

/** The owner declared this model free or paid (Treat key as free tier, Mark this model free). */
export const isOwnerDeclared = (model: RegistryModel): boolean =>
  accessRecordOf(model).evidence?.source === "owner_declared";

/** A live probe confirmed the model answers (the router's own VERIFIED stamp). */
export const isVerifiedRow = (model: RegistryModel): boolean =>
  accessRecordOf(model).verification === "VERIFIED";

/* -------------------------------------------------------------- the key cards */

export type CardState = "connected" | "checking" | "not-accepted" | "not-connected";

export type CloudCard = {
  id: string;
  name: string;
  docs: string;
  state: CardState;
  /** A key is stored on this PC. The key itself is never read. */
  keyStored: boolean;
  /** The provider accepted the key and answered its catalogue. */
  connected: boolean;
  /** A live probe confirmed at least one of its models answers. Never the same fact as `connected`. */
  verified: boolean;
  /** The provider's own words when the key was not accepted. */
  error: string | null;
  found: number;
  usable: number;
  /** Models that wait for paid access or for a proven price. */
  waiting: number;
  cost: ModelChip | null;
  line: string;
  unsupported: boolean;
  latencyMs: number | null;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function costOfProvider(rows: readonly RegistryModel[], usable: readonly RegistryModel[]) {
  const free = usable.find((row) => row.access === "free");
  if (free) return costChip({ access: "free", ...proofCacheOf(free) });
  if (rows.length === 0) return null;
  if (rows.some((row) => row.access === "paid")) return costChip({ access: "paid" });
  return costChip({ access: "unknown" });
}

/** One provider's card, from the registry entry, its live state and its registry rows. */
export function buildProviderCard(
  provider: Provider,
  ps: ProviderState | undefined,
  models: readonly RegistryModel[],
): CloudCard {
  const rows = models.filter((model) => model.type === "cloud" && model.providerId === provider.id);
  const usable = rows.filter(rowUsable);
  const waiting = rows.filter(waitsForBilling).length;
  const keyStored = Boolean(ps?.apiKey);
  const checking = Boolean(ps?.checking);
  const accepted = keyStored && !checking && ps?.online === true;
  const state: CardState = !keyStored
    ? "not-connected"
    : checking
      ? "checking"
      : accepted
        ? "connected"
        : "not-accepted";
  const found = Math.max(rows.length, accepted ? (ps?.models ?? 0) : 0);
  const freeUsable = usable.filter((row) => row.access === "free").length;
  let line: string;
  if (state === "not-connected") {
    line = "Add a key to use its models. FRIDAY works fully on this PC without it.";
  } else if (state === "checking") {
    line = "Checking the key with the provider...";
  } else if (state === "not-accepted") {
    line = ps?.error
      ? `Did not connect: ${ps.error}`
      : "Did not connect: the key was not accepted.";
  } else if (usable.length === 0) {
    line =
      found === 0
        ? "Connected, but it listed no models yet. Press Test to read the list again."
        : "Not used until paid access is on or you mark one model free.";
  } else {
    const paidWord = waiting > 0 ? `, ${waiting} need paid access` : "";
    line =
      freeUsable === usable.length
        ? `${plural(freeUsable, "free model")} usable${paidWord}.`
        : `${plural(usable.length, "model")} usable${paidWord}.`;
  }
  return {
    id: provider.id,
    name: provider.name,
    docs: provider.docs,
    state,
    keyStored,
    connected: accepted,
    verified: accepted && rows.some(isVerifiedRow),
    error: state === "not-accepted" ? (ps?.error ?? "The key was not accepted.") : null,
    found,
    usable: usable.length,
    waiting,
    cost: state === "connected" ? costOfProvider(rows, usable) : null,
    line,
    unsupported: UNSUPPORTED_CLOUD.has(provider.id),
    latencyMs: ps?.latencyMs ?? null,
  };
}

/**
 * The cards of the Cloud keys block: every provider that has a key stored or is being checked, in the registry's
 * order. A provider with no key has no card here (it is one line, "+ N more providers", and the Connect block).
 */
export function connectedCards(
  cloud: readonly Provider[],
  states: Readonly<Record<string, ProviderState | undefined>>,
  models: readonly RegistryModel[],
): CloudCard[] {
  return cloud
    .map((provider) => buildProviderCard(provider, states[provider.id], models))
    .filter((card) => card.state !== "not-connected");
}

/** "a" or "an" in front of a word, by its first letter ("an OpenAI key", "a Groq key", "an API key"). */
export const withArticle = (word: string): string =>
  `${/^[aeiou]/i.test(word.trim()) ? "an" : "a"} ${word}`;

/** "+ 23 more providers" for the link under the cards, or an empty string when every provider has a card. */
export function moreProvidersLine(totalProviders: number, shownCards: number): string {
  const rest = Math.max(0, totalProviders - shownCards);
  return rest > 0 ? `+ ${rest} more ${rest === 1 ? "provider" : "providers"}` : "";
}

/* ----------------------------------------------------------- the free board */

export type FreeGroup = { providerId: string; name: string; rows: RegistryModel[] };
export type NoFreeProvider = { providerId: string; name: string; found: number; unknown: number };

export type FreeBoard = {
  groups: FreeGroup[];
  /** Connected providers with no proven-free model: why none is offered. */
  without: NoFreeProvider[];
  /** The oldest cached proof, in milliseconds, or null when every proof is fresh. */
  oldestCachedMs: number | null;
  total: number;
};

const providerName = (id: string, row?: RegistryModel) =>
  row?.providerName || providerById.get(id as never)?.name || id;

/**
 * Proven-free cloud models, grouped by provider. A model is free only with official evidence (or the owner's own
 * declaration, which the cost chip says), and a row the billing firewall hides is never listed.
 * `connectedIds` are the providers with a stored key: one with no proven-free model says why none is offered.
 */
export function freeBoard(
  models: readonly RegistryModel[],
  connectedIds: readonly string[],
): FreeBoard {
  const cloud = cloudRows(models);
  const byProvider = new Map<string, RegistryModel[]>();
  for (const row of cloud) {
    if (row.access !== "free" || rowVisibility(row) === "hide") continue;
    byProvider.set(row.providerId, [...(byProvider.get(row.providerId) ?? []), row]);
  }
  const groups = [...byProvider.entries()].map<FreeGroup>(([id, rows]) => ({
    providerId: id,
    name: providerName(id, rows[0]),
    rows: [...rows].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
  }));
  const without = connectedIds
    .filter((id) => !byProvider.has(id))
    .map<NoFreeProvider>((id) => {
      const rows = cloud.filter((row) => row.providerId === id);
      return {
        providerId: id,
        name: providerName(id, rows[0]),
        found: rows.length,
        unknown: rows.filter((row) => row.access === "unknown").length,
      };
    });
  let oldest: number | null = null;
  for (const group of groups) {
    for (const row of group.rows) {
      const age = proofCacheOf(row).cachedAgeMs;
      if (typeof age === "number") oldest = Math.max(oldest ?? 0, age);
    }
  }
  return {
    groups,
    without,
    oldestCachedMs: oldest,
    total: groups.reduce((sum, group) => sum + group.rows.length, 0),
  };
}

/** "Pricing info is 2d old. Proven-free models stay free until the next refresh." or "" when nothing is cached. */
export function pricingAgeLine(oldestCachedMs: number | null): string {
  if (oldestCachedMs === null) return "";
  const age = cachedAgeLabel(oldestCachedMs);
  const how = age === "today" ? "from today" : `${age} old`;
  return `Pricing info is cached (${how}). Proven-free models stay free until the daily refresh replaces it.`;
}

/* ------------------------------------------------------ the allowlist summary */

export type AllowSaved = { saved: boolean; ids: readonly string[]; paidEnabled: boolean };

export type AllowSummary = {
  total: number;
  /** A list is saved: only these models may answer. Without one, every connected model the cost policy allows can. */
  restricted: boolean;
  allowed: number;
  usable: number;
  waiting: number;
  line: string;
};

export function allowSummary(
  models: readonly RegistryModel[],
  saved: AllowSaved | null,
): AllowSummary {
  const cloud = cloudRows(models);
  const restricted = Boolean(saved?.saved);
  const ids = new Set(saved?.ids ?? []);
  const chosen = restricted ? cloud.filter((row) => ids.has(row.id)) : cloud;
  const usable = chosen.filter(rowUsable).length;
  const waiting = chosen.filter(waitsForBilling).length;
  const line = restricted
    ? `${chosen.length} of ${cloud.length} allowed / ${usable} usable now / ${waiting} wait for paid access`
    : `No list saved: all ${cloud.length} / ${usable} usable now / ${waiting} wait for paid access`;
  return { total: cloud.length, restricted, allowed: chosen.length, usable, waiting, line };
}

export type WaitContext = { paidOpen: boolean; killSwitch: boolean; listPaidConfirmed: boolean };

/**
 * Why an allowed model that is not free cannot answer yet, in a sentence. Empty for a free model (nothing waits) and
 * for a model that is allowed and open. The words name the one thing the owner has to do, and where.
 */
export function waitingReason(model: RegistryModel, ctx: WaitContext): string {
  if (model.type !== "cloud" || model.access === "free") return "";
  if (ctx.killSwitch) return "The emergency kill switch is on, so no paid model can answer.";
  if (!ctx.paidOpen) {
    return model.access === "unknown"
      ? "No price proof, so it waits for paid access (Limits tab) or until you mark it free."
      : "Paid access is off (Limits tab), so it waits.";
  }
  if (model.access === "paid" && !ctx.listPaidConfirmed) {
    return "Press Confirm paid, then Save selection, so this paid model can answer.";
  }
  return "";
}

/* -------------------------------------------------- Refresh free list (real) */

export type RefreshOutcome = { ok: boolean; text: string; changes: string[] };

type CatalogueBridge = {
  catalogueRefresh?: () => Promise<{
    refreshed?: boolean;
    plan?: { reason?: string };
    knowledge?: {
      skipped?: string | null;
      applied?: string[];
      kept?: Array<{ id?: string; reason?: string }>;
    };
  }>;
  catalogueStatus?: () => Promise<{ summary: string; changes: string[] } | null>;
};

/**
 * The real catalogue refresh: the main process re-reads the official pricing pages (never in privacy mode, and
 * keeping the last good copy when a page does not parse), then the status says what changed. Nothing here sends a
 * prompt or spends money.
 */
export async function refreshCatalogue(
  api: CatalogueBridge | null | undefined,
): Promise<RefreshOutcome> {
  if (!api?.catalogueRefresh) {
    return {
      ok: false,
      text: "Refreshing the free list runs in the FRIDAY desktop app. Nothing was changed.",
      changes: [],
    };
  }
  try {
    const refreshed = await api.catalogueRefresh();
    const row = await api.catalogueStatus?.();
    const summary = row?.summary || refreshed?.plan?.reason || "Catalogue refresh requested";
    const knowledge = refreshed?.knowledge;
    const pricing = knowledge?.skipped
      ? ` Pricing sources kept as cached (${knowledge.skipped}).`
      : knowledge?.applied?.length
        ? ` Pricing re-read for ${knowledge.applied.join(", ")}.`
        : knowledge?.kept?.length
          ? ` Pricing sources kept as cached (${knowledge.kept[0]?.reason || "no change"}).`
          : "";
    return {
      ok: true,
      text: `${summary}${pricing}`,
      changes: Array.isArray(row?.changes) ? row.changes : [],
    };
  } catch (error) {
    return {
      ok: false,
      text: `Refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      changes: [],
    };
  }
}

/* ------------------------------------------------ Test my free models (real) */

/** The most models one test run probes, so a long list never becomes a burst of requests. */
export const FREE_TEST_MAX = 8;

/**
 * Models that may be tested: cloud, official free proof, and able to answer now (the router's own verdict). A model that
 * is free only because the owner said so is not tested in a batch: a wrong declaration must not turn into a billed call.
 */
export const freeTestTargets = (models: readonly RegistryModel[]): RegistryModel[] =>
  cloudRows(models).filter(
    (row) => row.access === "free" && rowUsable(row) && !isOwnerDeclared(row),
  );

/**
 * Why the test cannot run right now, or an empty string when it can. Privacy first: the Private target (and Local only)
 * keep every request on this PC, so no cloud model is called, not even a one-word probe.
 */
export function freeTestRefusal(input: {
  desktop: boolean;
  qualityTarget: string;
  routeMode: string;
  targets: number;
}): string {
  if (!input.desktop) return "Testing runs in the FRIDAY desktop app. No model was called.";
  if (input.qualityTarget === "private") {
    return "The Private quality target keeps every request on this PC, so no cloud model was called.";
  }
  if (input.routeMode === "local-only") {
    return "Local only mode keeps every request on this PC, so no cloud model was called.";
  }
  if (input.targets === 0) {
    return "No proven-free cloud model can answer right now, so there is nothing to test. Connect a provider with a free tier.";
  }
  return "";
}

export type TestResult = { id: string; label: string; ok: boolean; line: string };

type ProbeBridge = {
  testModelProvider?: (
    id: string,
    apiKey?: string | null,
    options?: { chat?: boolean; modelId?: string } | null,
  ) => Promise<ProviderProbe | ProviderChatProbe>;
};

/** Provider id and model id of a registry row. The id after the first colon is the provider's own model id. */
export function splitModelId(model: Pick<RegistryModel, "id" | "providerId" | "providerModelId">) {
  const split = model.id.indexOf(":");
  return {
    provider: model.providerId || (split > 0 ? model.id.slice(0, split) : model.id),
    modelId: model.providerModelId || (split > 0 ? model.id.slice(split + 1) : model.id),
  };
}

export const modelLabelOf = (model: RegistryModel) =>
  model.choiceLabel || model.displayName || model.modelName || model.label || model.id;

function resultOf(
  model: RegistryModel,
  probe: ProviderProbe | ProviderChatProbe | undefined,
): TestResult {
  const label = modelLabelOf(model);
  if (!probe || !("category" in probe)) {
    return { id: model.id, label, ok: false, line: "The provider check returned nothing." };
  }
  const ms = probe.latencyMs ? ` in ${probe.latencyMs} ms` : "";
  return probe.ok
    ? { id: model.id, label, ok: true, line: `Answered${ms}` }
    : {
        id: model.id,
        label,
        ok: false,
        line: `Did not answer: ${probe.category}${probe.detail ? ` (${probe.detail})` : ""}`,
      };
}

/**
 * One tiny probe per proven-free model, one after another. Each call goes through the main-process chat probe, which
 * plans the route under the owner's policy first, so a model the router would hide is not called. No stored key is read
 * here (the main process resolves it), and the probe text is a fixed one-word ping.
 */
export async function runFreeTest(
  targets: readonly RegistryModel[],
  api: ProbeBridge | null | undefined,
  hooks: {
    onStep?: (done: number, total: number, label: string) => void;
    shouldStop?: () => boolean;
  } = {},
): Promise<{ results: TestResult[]; skipped: number; stopped: boolean }> {
  const list = targets.slice(0, FREE_TEST_MAX);
  const results: TestResult[] = [];
  let stopped = false;
  for (const [index, model] of list.entries()) {
    if (hooks.shouldStop?.()) {
      stopped = true;
      break;
    }
    hooks.onStep?.(index, list.length, modelLabelOf(model));
    const { provider, modelId } = splitModelId(model);
    try {
      const probe = await api?.testModelProvider?.(provider, null, { chat: true, modelId });
      results.push(resultOf(model, probe));
    } catch (error) {
      results.push({
        id: model.id,
        label: modelLabelOf(model),
        ok: false,
        line: `Did not answer: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  hooks.onStep?.(results.length, list.length, "");
  return { results, skipped: Math.max(0, targets.length - list.length), stopped };
}

/** "3 of 4 free models answered." plus what was left out. */
export function testSummary(run: {
  results: readonly TestResult[];
  skipped: number;
  stopped: boolean;
}): string {
  const ok = run.results.filter((r) => r.ok).length;
  const base = `${ok} of ${run.results.length} free ${run.results.length === 1 ? "model" : "models"} answered.`;
  const more =
    run.skipped > 0
      ? ` ${run.skipped} more were not tested (the limit is ${FREE_TEST_MAX} a run).`
      : "";
  return `${base}${more}${run.stopped ? " Stopped before the end." : ""}`;
}

/* ----------------------------------------------------------- the connect form */

export type ConnectForm = {
  needsKey: boolean;
  keyLabel: string;
  unsupported: boolean;
  /** "OpenAI-compatible API" and "API key": what the registry says about how this provider is reached. */
  how: string;
};

const TRANSPORT_WORDS: Record<Provider["transport"], string> = {
  openai: "OpenAI-compatible API",
  native: "its own native API",
  runtime: "a local runtime",
  integration: "an integration",
};

const AUTH_WORDS: Record<Provider["auth"], string> = {
  none: "no key",
  "api-key": "an API key",
  "cloud-iam": "cloud account credentials",
};

/** The connect form's shape for one provider, from the registry alone, so a new transport or auth kind slots in. */
export function connectFormFor(provider: Provider): ConnectForm {
  return {
    needsKey: provider.auth !== "none",
    keyLabel: provider.auth === "cloud-iam" ? "Access credentials" : "API key",
    unsupported: UNSUPPORTED_CLOUD.has(provider.id),
    how: `Reached through ${TRANSPORT_WORDS[provider.transport] ?? provider.transport} with ${AUTH_WORDS[provider.auth] ?? provider.auth}.`,
  };
}

/** The key state of one provider in words that never show the key. */
export function keyStatusWords(card: Pick<CloudCard, "state" | "keyStored" | "error">): string {
  if (card.state === "checking") return "Checking the key...";
  if (card.state === "not-accepted")
    return `Not accepted: ${card.error ?? "the provider refused it"}`;
  return card.keyStored ? "Stored on this PC. It is never shown." : "Not stored";
}
