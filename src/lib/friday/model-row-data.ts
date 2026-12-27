/**
 * FRIDAY · the data of one Models page row and of its Details drawer (pure).
 *
 * The shared `ModelRow` (src/components/friday/models/ModelRow.tsx) only draws; this file decides what it draws, from
 * state the app already holds: a live registry row (a chat model the router can use, local or cloud) or a catalogue
 * row (a model on this PC). It never calls the router, never selects a model and never reads a firewall: the chips
 * come from `model-chips.ts`, and the "Rules check" in the drawer only repeats what the two firewalls already decided
 * (the registry row's own visibility and reason, the paid access switch, the kill switch and the Private target).
 *
 * Capabilities carry where each one came from: `declared` (the engine or provider said so), `curated` (a reviewed
 * list), `inferred` (a guess from the name), `measured` (read on this PC) or `unknown`. A guess never reads as a fact.
 */
import {
  chipsForRegistryModel,
  fitChip,
  fitFromSupport,
  rowChips,
  type FitKind,
  type ModelChip,
  type RowChips,
} from "./model-chips";
import {
  checkSupport,
  type ModelSpec,
  type SupportCheck,
  type SystemProfile,
} from "./model-catalog";
import type { RegistryModel } from "./model-registry";

/* ------------------------------------------------------------ capabilities */

export type CapabilitySource = "declared" | "curated" | "inferred" | "measured" | "unknown";

/** The badge text of a source. Local models say "engine", hosted ones say "provider". */
export function capabilitySourceLabel(source: CapabilitySource, place: "local" | "cloud"): string {
  switch (source) {
    case "declared":
      return place === "local" ? "declared by the engine" : "declared by the provider";
    case "curated":
      return "curated list";
    case "inferred":
      return "inferred from the name";
    case "measured":
      return "measured";
    default:
      return "source not known";
  }
}

/** What the router's capability record calls a source -> the badge vocabulary. */
export function capabilitySourceOf(raw: unknown): CapabilitySource {
  switch (String(raw ?? "")) {
    case "declared":
      return "declared";
    case "registry":
    case "registry-default":
    case "curated":
      return "curated";
    case "inferred":
      return "inferred";
    case "measured":
      return "measured";
    default:
      return "unknown";
  }
}

export type CapabilityFact = {
  key: string;
  /** The short word chip ("Chat", "Vision"). */
  label: string;
  /** A plain sentence ("Answers chat turns"). */
  text: string;
  source: CapabilitySource;
};

const CAPABILITY_WORDS: Record<string, { label: string; text: string }> = {
  chat: { label: "Chat", text: "Answers chat turns" },
  vision: { label: "Vision", text: "Reads images in a turn" },
  tools: { label: "Tools", text: "Can call tools" },
  coding: { label: "Coding", text: "Preferred for code" },
  reasoning: { label: "Reasoning", text: "Thinks a problem through" },
  embeddings: { label: "Embedding", text: "Turns text into vectors for memory search" },
  audio: { label: "Audio", text: "Works with audio" },
  research: { label: "Research", text: "Suited to long research answers" },
  longContext: { label: "Long context", text: "Holds a long conversation (64k tokens or more)" },
  streaming: { label: "Streaming", text: "Sends its answer as it is written" },
};

/** The capabilities a router record marks true, each with its source badge. Unknown keys are ignored. */
export function capabilityFactsOf(capabilities: Record<string, unknown> | null | undefined) {
  const facts: CapabilityFact[] = [];
  if (!capabilities || typeof capabilities !== "object") return facts;
  const sources =
    capabilities["sources"] && typeof capabilities["sources"] === "object"
      ? (capabilities["sources"] as Record<string, unknown>)
      : {};
  for (const [key, word] of Object.entries(CAPABILITY_WORDS)) {
    if (capabilities[key] !== true) continue;
    facts.push({ key, ...word, source: capabilitySourceOf(sources[key]) });
  }
  return facts;
}

/* -------------------------------------------------------------- rules check */

export type RuleVerdict = {
  rule: "Privacy firewall" | "Billing firewall";
  allowed: boolean;
  reason: string;
};

/**
 * The two firewalls' verdict for one model, in words. It repeats what the router will decide; it does not decide.
 * `paidOpen` is paid access on and the kill switch off; `privateTarget` is the Private quality target.
 */
export function rulesCheck(input: {
  place: "local" | "cloud";
  access: "free" | "paid" | "unknown" | "local";
  paidOpen: boolean;
  killSwitch?: boolean | undefined;
  privateTarget?: boolean | undefined;
}): RuleVerdict[] {
  const privacy: RuleVerdict =
    input.place === "local"
      ? {
          rule: "Privacy firewall",
          allowed: true,
          reason: "Runs on this PC, so SENSITIVE content may use it.",
        }
      : input.privateTarget
        ? {
            rule: "Privacy firewall",
            allowed: false,
            reason: "The Private quality target keeps every turn on this PC.",
          }
        : {
            rule: "Privacy firewall",
            allowed: true,
            reason: "Allowed for ordinary turns. SENSITIVE content never goes to a cloud model.",
          };
  let billing: RuleVerdict;
  if (input.killSwitch) {
    billing = {
      rule: "Billing firewall",
      allowed: input.access === "local",
      reason:
        input.access === "local"
          ? "A model on this PC costs nothing."
          : "The emergency kill switch is on: no paid model can answer.",
    };
  } else if (input.access === "local") {
    billing = {
      rule: "Billing firewall",
      allowed: true,
      reason: "Runs on this PC, with no cost to track.",
    };
  } else if (input.access === "free") {
    billing = {
      rule: "Billing firewall",
      allowed: true,
      reason: "Official pricing shows it as free, with no cost to track.",
    };
  } else {
    billing = {
      rule: "Billing firewall",
      allowed: input.paidOpen,
      reason: input.paidOpen
        ? "Paid access is on for this model. A budget cap still applies."
        : input.access === "paid"
          ? "Paid access is off, so this model stays hidden from answers."
          : "No official proof of the price, so it is treated as paid and stays off until paid access is on.",
    };
  }
  return [privacy, billing];
}

/* --------------------------------------------------------------------- data */

export type ModelFact = { label: string; value: string };

export type ModelFitDetail = {
  kind: FitKind | null;
  chip: ModelChip | null;
  /** The sentence under the bar. */
  reason: string;
  needGb: number | null;
  haveGb: number | null;
  /** 0 to 100, how much of the memory it needs; null when either side is not known. */
  percent: number | null;
};

export type ModelDetail = {
  id: string;
  name: string;
  place: "local" | "cloud";
  chips: RowChips;
  /** The word chips next to the name. */
  words: string[];
  facts: ModelFact[];
  fit: ModelFitDetail | null;
  capabilities: CapabilityFact[];
  rules: RuleVerdict[];
  benchmark: { tokensPerSec: number; firstTokenMs: number; at: number } | null;
  usedByJob: string | null;
  lastUsedAt: number | null;
  /** True when its turns never leave this PC. */
  staysOnPc: boolean;
};

export type ModelRowData = {
  /** The id the favourite star, Hide and the row's callbacks use. */
  id: string;
  name: string;
  /** A short line under the name (provider, size), or empty. */
  hint: string;
  words: string[];
  chips: RowChips;
  /** This model answers chat now: the primary button says "In use". */
  inUse: boolean;
  detail: ModelDetail;
};

const dedupe = (words: readonly string[]) => [...new Set(words.filter(Boolean))];

const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;

/** "4.7 GB" / "32k" style facts that are not known say nothing rather than 0. */
const sizeText = (n: number | null | undefined) => (n && n > 0 ? gb(n) : "");
const ctxText = (k: number | null | undefined) => (k && k > 0 ? `up to ${Math.round(k)}k` : "");

export function modelNameOf(model: RegistryModel): string {
  return model.choiceLabel || model.displayName || model.modelName || model.label || model.id;
}

/** The fit detail for a catalogue model on this PC, or null for a hosted one or a PC that was not measured. */
export function fitDetailFor(
  spec: Pick<ModelSpec, "kind" | "sizeGb" | "ramGb" | "vramGb">,
  system: SystemProfile,
): ModelFitDetail | null {
  if (spec.kind === "cloud") return null;
  const support: SupportCheck = checkSupport(spec, system);
  const kind = fitFromSupport(support.level);
  const have = system.vramGb > 0 ? system.vramGb : null;
  const need = spec.vramGb > 0 ? spec.vramGb : null;
  const chip = kind
    ? fitChip(kind, {
        ...(need !== null ? { needGb: need } : {}),
        ...(have !== null ? { haveGb: have } : {}),
      })
    : null;
  return {
    kind,
    chip,
    reason: support.reason,
    needGb: need,
    haveGb: have,
    percent: need !== null && have !== null ? Math.min(100, Math.round((need / have) * 100)) : null,
  };
}

function registryFit(fit: RegistryRowContext["fit"]): ModelFitDetail | null {
  if (!fit) return null;
  const chip = fitChip(fit.kind, {
    ...(fit.needGb !== undefined ? { needGb: fit.needGb } : {}),
    ...(fit.haveGb !== undefined ? { haveGb: fit.haveGb } : {}),
  });
  return {
    kind: fit.kind,
    chip,
    reason: chip.reason,
    needGb: fit.needGb ?? null,
    haveGb: fit.haveGb ?? null,
    percent:
      fit.needGb && fit.haveGb ? Math.min(100, Math.round((fit.needGb / fit.haveGb) * 100)) : null,
  };
}

export type RegistryRowContext = {
  /** The one answering chat now. */
  active?: boolean;
  paidOpen?: boolean;
  killSwitch?: boolean;
  privateTarget?: boolean;
  fit?: { kind: FitKind; needGb?: number; haveGb?: number } | null;
  cached?: boolean;
  cachedAgeMs?: number;
  now?: number;
  allowedWaitingForPaid?: boolean;
  needsKey?: boolean;
  usedByJob?: string | null;
  lastUsedAt?: number | null;
  benchmark?: ModelDetail["benchmark"];
};

/** One row for a live registry model: the chat list, the Chat jobs and the Cloud allowlist read the same data. */
export function rowFromRegistryModel(
  model: RegistryModel,
  ctx: RegistryRowContext = {},
): ModelRowData {
  const chips = chipsForRegistryModel(model, {
    ...(ctx.active !== undefined ? { active: ctx.active } : {}),
    ...(ctx.allowedWaitingForPaid !== undefined
      ? { allowedWaitingForPaid: ctx.allowedWaitingForPaid }
      : {}),
    ...(ctx.needsKey !== undefined ? { needsKey: ctx.needsKey } : {}),
    ...(ctx.fit !== undefined ? { fit: ctx.fit } : {}),
    ...(ctx.cached !== undefined ? { cached: ctx.cached } : {}),
    ...(ctx.cachedAgeMs !== undefined ? { cachedAgeMs: ctx.cachedAgeMs } : {}),
    ...(ctx.now !== undefined ? { now: ctx.now } : {}),
  });
  const place = model.type;
  const caps = capabilityFactsOf(model.capabilities);
  const words = dedupe([
    "Chat",
    ...(model.role && model.role.toLowerCase() !== "chat"
      ? [model.role.charAt(0).toUpperCase() + model.role.slice(1)]
      : []),
    ...(model.supportsVision ? ["Vision"] : []),
    ...(model.supportsTools ? ["Tools"] : []),
  ]);
  const name = modelNameOf(model);
  const access = place === "local" ? "local" : model.access;
  const facts: ModelFact[] = [
    { label: "Size on disk", value: place === "local" ? sizeText(model.sizeGb) : "" },
    { label: "Context", value: ctxText(model.contextK) },
    { label: "Runs in", value: model.providerName || model.provider || "" },
    { label: "Where", value: place === "local" ? "This PC" : "Provider's servers" },
  ].filter((f) => f.value);
  return {
    id: model.id,
    name,
    hint: model.providerName || model.provider || "",
    words,
    chips,
    inUse: ctx.active === true,
    detail: {
      id: model.id,
      name,
      place,
      chips,
      words,
      facts,
      fit: registryFit(ctx.fit),
      capabilities: caps,
      rules: rulesCheck({
        place,
        access,
        paidOpen: ctx.paidOpen === true,
        killSwitch: ctx.killSwitch,
        privateTarget: ctx.privateTarget,
      }),
      benchmark: ctx.benchmark ?? null,
      usedByJob: ctx.usedByJob ?? null,
      lastUsedAt: ctx.lastUsedAt ?? null,
      staysOnPc: place === "local",
    },
  };
}

export type CatalogRowContext = {
  system: SystemProfile;
  /** `models.statusOf(id)`. */
  status: "Installed" | "Connected" | "Update available" | "Not installed" | "Available";
  /** A download or update of this model is running. */
  downloading?: boolean;
  /** It is loaded in a runtime now. */
  loaded?: boolean;
  /** It answers chat now. */
  active?: boolean;
  /** Its runner is stopped. */
  runnerStopped?: boolean;
  paidOpen?: boolean;
  killSwitch?: boolean;
  privateTarget?: boolean;
  usedByJob?: string | null;
  lastUsedAt?: number | null;
  benchmark?: ModelDetail["benchmark"];
  /** What the engine reports about the model's own capabilities, when it does. */
  engineCapabilities?: Record<string, unknown> | null;
};

const CATEGORY_WORD: Partial<Record<ModelSpec["category"], string>> = {
  Chat: "Chat",
  Reasoning: "Reasoning",
  Coding: "Coding",
  Vision: "Vision",
  Multimodal: "Vision",
  Image: "Image",
  "Speech to Text": "Ear",
  "Text to Speech": "Voice",
  Embedding: "Embedding",
  Reranking: "Reranking",
};

/** One row for a catalogue model (the installed list and the catalogue). */
export function rowFromCatalogModel(spec: ModelSpec, ctx: CatalogRowContext): ModelRowData {
  const place = spec.kind === "cloud" ? "cloud" : "local";
  const detailFit = fitDetailFor(spec, ctx.system);
  const chips = rowChips({
    place,
    access: place === "local" ? "local" : "unknown",
    fit: detailFit?.kind ? { kind: detailFit.kind } : null,
    state: {
      active: ctx.active === true,
      ...(place === "local" ? { installed: ctx.status !== "Not installed" } : {}),
      downloading: ctx.downloading === true,
      updateAvailable: ctx.status === "Update available",
      runnerStopped: ctx.runnerStopped === true,
      ready: true,
    },
  });
  const capWord = CATEGORY_WORD[spec.category] ?? spec.category;
  const words = dedupe([
    capWord,
    ...(spec.caps.includes("vision") ? ["Vision"] : []),
    ...(spec.caps.includes("tools") ? ["Tools"] : []),
    ...(spec.caps.includes("audio") ? ["Audio"] : []),
  ]);
  const engineFacts = capabilityFactsOf(ctx.engineCapabilities);
  // The static catalogue is a reviewed list; what the engine reports about the model wins where it says so.
  const curated: CapabilityFact[] = [
    ...(spec.category === "Chat" || spec.category === "Reasoning" || spec.category === "Coding"
      ? [{ key: "chat", ...CAPABILITY_WORDS["chat"]!, source: "curated" as const }]
      : []),
    ...(spec.category === "Coding"
      ? [{ key: "coding", ...CAPABILITY_WORDS["coding"]!, source: "curated" as const }]
      : []),
    ...(spec.category === "Reasoning"
      ? [{ key: "reasoning", ...CAPABILITY_WORDS["reasoning"]!, source: "curated" as const }]
      : []),
    ...(spec.category === "Embedding"
      ? [{ key: "embeddings", ...CAPABILITY_WORDS["embeddings"]!, source: "curated" as const }]
      : []),
    ...(spec.caps.includes("vision")
      ? [{ key: "vision", ...CAPABILITY_WORDS["vision"]!, source: "curated" as const }]
      : []),
    ...(spec.caps.includes("tools")
      ? [{ key: "tools", ...CAPABILITY_WORDS["tools"]!, source: "curated" as const }]
      : []),
    ...(spec.caps.includes("audio")
      ? [{ key: "audio", ...CAPABILITY_WORDS["audio"]!, source: "curated" as const }]
      : []),
  ];
  const byKey = new Map<string, CapabilityFact>();
  for (const fact of [...curated, ...engineFacts]) byKey.set(fact.key, fact);
  const facts: ModelFact[] = [
    { label: "Size on disk", value: place === "local" ? sizeText(spec.sizeGb) : "" },
    { label: "Parameters", value: spec.params || "" },
    { label: "Context", value: ctxText(spec.ctxK) },
    { label: "Format", value: [spec.format, spec.quant].filter(Boolean).join(" ") },
    { label: "Runs in", value: spec.provider },
    { label: "Licence", value: spec.license || "" },
  ].filter((f) => f.value);
  const access = place === "local" ? "local" : "unknown";
  return {
    id: spec.id,
    name: spec.name,
    hint: [
      spec.params && spec.params.toLowerCase() !== "hosted" ? spec.params : "",
      place === "local" ? sizeText(spec.sizeGb) : "hosted",
    ]
      .filter(Boolean)
      .join(" · "),
    words,
    chips,
    inUse: ctx.active === true,
    detail: {
      id: spec.id,
      name: spec.name,
      place,
      chips,
      words,
      facts,
      fit: detailFit,
      capabilities: [...byKey.values()],
      rules: rulesCheck({
        place,
        access,
        paidOpen: ctx.paidOpen === true,
        killSwitch: ctx.killSwitch,
        privateTarget: ctx.privateTarget,
      }),
      benchmark: ctx.benchmark ?? null,
      usedByJob: ctx.usedByJob ?? null,
      lastUsedAt: ctx.lastUsedAt ?? null,
      staysOnPc: place === "local",
    },
  };
}

/* --------------------------------------------------------------- the actions */

/** The primary button's word. `inUse` is the same button, shown pressed and inert. */
export type RowPrimaryKind = "use" | "download" | "update" | "load" | "connect";

export const PRIMARY_LABELS: Record<RowPrimaryKind, string> = {
  use: "Use",
  download: "Download",
  update: "Update",
  load: "Load",
  connect: "Connect",
};

/**
 * Which primary button a row gets, by the state chip: a model you cannot answer with yet offers the step that makes it
 * usable (Download, Update, Load, Connect), and a usable one offers Use. A state with no next step here (Blocked,
 * Cooling down, Quarantined) still says Use, so the choice is kept, and the button is disabled with the row's reason.
 */
export function primaryKindFor(chips: RowChips, opts: { loaded?: boolean } = {}): RowPrimaryKind {
  switch (chips.state.label) {
    case "Not installed":
      return "download";
    case "Update available":
      return "update";
    case "Needs key":
      return "connect";
    case "Ready":
    case "Active":
      return opts.loaded === false ? "load" : "use";
    default:
      return "use";
  }
}

/** The More menu's items, in order. `details` opens the drawer; the rest are the callbacks a tab passes. */
export const MORE_ACTIONS = [
  "test",
  "details",
  "load",
  "unload",
  "keep-loaded",
  "runner",
  "retry-runner",
  "benchmark",
  "official-source",
  "hide",
  "delete",
] as const;
export type MoreActionId = (typeof MORE_ACTIONS)[number];

export const MORE_ACTION_LABELS: Record<MoreActionId, string> = {
  test: "Test",
  details: "Details",
  load: "Load",
  unload: "Unload",
  "keep-loaded": "Keep loaded",
  runner: "Change runner",
  "retry-runner": "Try the main runner again",
  benchmark: "Benchmark",
  "official-source": "Official source",
  hide: "Hide",
  delete: "Delete",
};

/** Sort items into the menu's own order, whatever order a tab listed them in. */
export function orderMoreActions<T extends { id: MoreActionId }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => MORE_ACTIONS.indexOf(a.id) - MORE_ACTIONS.indexOf(b.id));
}
