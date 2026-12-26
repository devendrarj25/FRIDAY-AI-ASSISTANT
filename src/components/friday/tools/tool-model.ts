/**
 * The Tools page's view of a toolkit: one row per toolkit (`tools/<category>/<slug>`), each with its actions, their
 * effective risk, their default and whether the owner has them on. Everything here is pure, so the page, the bulk bar
 * and the details panel share one reading of `capabilities.list`, and the tests run it without a window.
 *
 * Enable keys follow the one store (`<workspace>/config/capabilities.json`): `<toolkitId>` for the whole toolkit and
 * `<toolkitId>#<action>` for one action. A pack that lists no actions (a v1 pack, or an older main process) reads as a
 * single action that is keyed by the toolkit id itself.
 */
import {
  maxRisk,
  normalizeToolActions,
  normalizeToolAliases,
  toolStateSummary,
  type CapabilityItem,
  type CapabilityStatus,
  type ToolActionDefault,
  type ToolActionInfo,
  type ToolParamsSchema,
  type ToolRisk,
} from "@/lib/friday/capability-trees";
import { meaningWords } from "@/lib/friday/brain/tool-phrases";
import agentToolkit from "../../../../config/agent-toolkit.json";

export type Tier = ToolRisk;
export type ActionDefault = ToolActionDefault;
export type ToolState = "on" | "partly" | "asks" | "off" | "failed";
export const maxTier = maxRisk;

/** One action as the page shows it: the listed action plus its enable key; `risk` is the gated (effective) tier. */
export interface ToolActionView extends Omit<ToolActionInfo, "risk" | "kernelTool"> {
  /** The enable key: `<toolkitId>#<action>`, or the toolkit id for a single-action pack. */
  key: string;
  /** The tier the call is gated at: the higher of the declared tier and the kernel tool's tier. */
  risk: Tier;
  declaredRisk: Tier;
  kernelTool: string;
  /** Output is shown to the owner only (the Test log and chat bubble), never to a model or a log. */
  private: boolean;
  /** Reaches the network: skipped when this PC is offline. */
  network: boolean;
  /** How the owner may ask for it (English, Hinglish, Devanagari); the first one seeds "Ask FRIDAY". */
  phrases: string[];
  /** Programs this action needs, each with its Install Manager row. */
  bins: ToolBinNeed[];
  /** Programs of which one is enough (`requires.anyBins`: Pandoc or LibreOffice). */
  anyBins: ToolBinNeed[];
  /** Platforms it runs on (empty: any). */
  platform: string[];
  /** Backed by a kernel tool whose tier the kernel has not reported yet: the tier shown is a placeholder. */
  tierPending: boolean;
}

/** One program an action or a toolkit needs, with its Install Manager catalogue row. */
export interface ToolBinNeed {
  bin: string;
  catalogId: string;
}

export interface ToolVerification {
  ok: boolean;
  error: string;
  at: number | null;
  /** What to do by hand when the check waits for a program or a package, in order. */
  steps: string[];
  /** The Install Manager row that check waits for, or "". */
  catalogId: string;
}

/** Where an added tool came from (set by main, never by the pack). */
export interface ToolSource {
  type: string;
  url: string;
  ref: string;
}

export interface ToolkitView {
  id: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  version: string;
  path: string;
  origin: "app" | "workspace";
  layer: CapabilityStatus | undefined;
  permissions: string[];
  requires: string[];
  approvalPrompt: string;
  keywords: string[];
  /** How the owner may ask for it, its own and its actions'. */
  phrases: string[];
  /** Legacy single-purpose ids that still resolve to this toolkit. */
  aliases: string[];
  actions: ToolActionView[];
  /** True when the pack listed no actions and one was made up from the pack itself (keyed by the toolkit id). */
  single: boolean;
  verification: ToolVerification | null;
  runnable: boolean;
  state: ToolState;
  /** False while the kernel has not reported its tool tiers yet (the first seconds after start). */
  kernelTiersKnown: boolean;
  /** True when a kernel-backed action still waits for the kernel's tier. */
  tierPending: boolean;
  /** Where an added tool came from; null for a shipped toolkit or an older pack. */
  source: ToolSource | null;
  /** The files of an added tool are not the ones that passed the sandbox test. */
  changedOnDisk: boolean;
  /** Why, in main's own words: the files changed, or an earlier FRIDAY checked the tool without a pin. */
  changedReason: string;
  /** An added tool with no code yet: nothing to run. */
  draft: boolean;
  /** The language an added tool is written in. */
  language: "js" | "python";
  /** Text in an added tool that reads like an instruction to FRIDAY; the owner looks at it before trusting the tool. */
  warnings: string[];
}

/** One switch change sent through `setCapabilitiesEnabled` (one batch IPC, one broadcast). */
export interface EnableChange {
  id: string;
  /** `null` (with `reset`) removes the switch: the toolkit and its actions follow their defaults again. */
  enabled: boolean | null;
  /** Only from the per-action switch after the owner confirmed: turns on an action whose default is off. */
  explicit?: boolean;
  /** Clears the toolkit's own switch and every action switch under it. */
  reset?: boolean;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
/** Words of a tool as they are drawn: marks that turn the reading direction could make a question say something else. */
const shownText = (value: unknown): string =>
  text(value).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Programs named by a v2 `requires.bins` list (or `requires.anyBins`, where one of them is enough). */
function binsOf(value: unknown, key: "bins" | "anyBins" = "bins"): ToolBinNeed[] {
  const map = record(value);
  const list = map ? map[key] : null;
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => {
      const row = record(entry);
      if (typeof entry === "string") return { bin: entry, catalogId: "" };
      return row ? { bin: text(row["bin"]), catalogId: text(row["catalogId"]) } : null;
    })
    .filter((need): need is ToolBinNeed => Boolean(need && need.bin));
}

/** A manifest's `requires` in words: a v1 list or map, or the v2 shape `{bins, python, platform, network}`. */
function requiresList(value: unknown): string[] {
  if (Array.isArray(value)) return strings(value);
  const map = record(value);
  if (!map) return [];
  const v2 = ["bins", "anyBins", "python", "platform", "network", "secrets"].some(
    (key) => key in map,
  );
  if (v2) {
    const named = (need: ToolBinNeed) =>
      need.catalogId && need.catalogId !== need.bin ? `${need.bin} (${need.catalogId})` : need.bin;
    const out = binsOf(map).map(named);
    const either = binsOf(map, "anyBins").map(named);
    if (either.length) out.push(either.join(" or "));
    for (const mod of strings(map["python"])) out.push(`Python ${mod}`);
    const platform = strings(map["platform"]);
    if (platform.length) out.push(platform.includes("win32") ? "Windows" : platform.join(", "));
    if (map["network"] === true) out.push("network");
    return out;
  }
  return Object.entries(map).map(([key, v]) =>
    typeof v === "string" || typeof v === "number" ? `${key} ${v}` : key,
  );
}

function verificationOf(value: unknown): ToolVerification | null {
  const v = record(value);
  if (!v || typeof v["ok"] !== "boolean") return null;
  const at = v["at"];
  const guide = record(v["guide"]);
  return {
    ok: v["ok"],
    error: text(v["error"]) || text(guide?.["reason"]),
    at: typeof at === "number" ? at : null,
    steps: strings(guide?.["steps"]),
    catalogId: text(guide?.["catalogId"]),
  };
}

function sourceOf(value: unknown): ToolSource | null {
  const row = record(value);
  const type = text(row?.["type"]);
  if (!row || !type) return null;
  return { type, url: text(row["url"]), ref: text(row["ref"]) };
}

/** The raw entry of one action as main sent it (an array entry or a map value), for the v2 flags. */
export function rawActionOf(raw: unknown, name: string): Record<string, unknown> {
  if (Array.isArray(raw)) {
    const hit = raw.find((entry) => {
      const row = record(entry);
      return row && String(row["name"] ?? row["id"] ?? row["action"] ?? "") === name;
    });
    return record(hit) ?? {};
  }
  return record(record(raw)?.[name]) ?? {};
}

const viewOf = (
  toolkitId: string,
  a: ToolActionInfo,
  toolkitPrompt: string,
  raw: Record<string, unknown>,
  kit: { requires: unknown; tiersKnown: boolean },
): ToolActionView => {
  // An action's own `requires` overrides the toolkit's for that action.
  const own = record(raw["requires"]);
  const requires = own ?? record(kit.requires) ?? {};
  const kernelTool = a.kernelTool ?? "";
  return {
    ...a,
    key: `${toolkitId}#${a.name}`,
    risk: a.effectiveRisk,
    declaredRisk: a.risk,
    kernelTool,
    summary: shownText(a.summary),
    approvalPrompt: shownText(a.approvalPrompt) || toolkitPrompt,
    private: raw["private"] === true,
    network: raw["network"] === true || requires["network"] === true,
    phrases: strings(raw["phrases"]).slice(0, 8),
    bins: binsOf(requires),
    anyBins: binsOf(requires, "anyBins"),
    platform: strings(requires["platform"]),
    tierPending: Boolean(kernelTool) && !kit.tiersKnown,
  };
};

/** The state pill: a failed sandbox check wins over the switches. */
export function stateOf(
  actions: ToolActionView[],
  verification: ToolVerification | null,
): ToolState {
  if (verification && !verification.ok) return "failed";
  return toolStateSummary(actions);
}

export const STATE_LABEL: Record<ToolState, string> = {
  on: "On",
  partly: "Partly on",
  asks: "Asks",
  off: "Off",
  failed: "Failed check",
};

/** The words of a toolkit's state pill: a tool with no code has not failed a check, it has nothing to check. Pure. */
export const statePill = (t: ToolkitView) =>
  t.draft
    ? { label: "No code yet", tone: "warning" as const }
    : t.changedOnDisk
      ? { label: "Changed on disk", tone: "destructive" as const }
      : { label: STATE_LABEL[t.state], tone: STATE_TONE[t.state] };

export const STATE_TONE: Record<
  ToolState,
  "accent" | "primary" | "warning" | "muted" | "destructive"
> = {
  on: "accent",
  partly: "primary",
  asks: "warning",
  off: "muted",
  failed: "destructive",
};

export const TIER_TONE: Record<Tier, "accent" | "warning" | "destructive"> = {
  safe: "accent",
  write: "warning",
  exec: "destructive",
};

/** One capability item of the tools tree, read as a toolkit. */
export function toolkitView(item: CapabilityItem): ToolkitView {
  const extra = item as unknown as Record<string, unknown>;
  const approvalPrompt = shownText(item.approvalPrompt);
  // Main says whether the kernel has reported its tiers; an older main says nothing, which reads as known.
  const kernelTiersKnown = extra["kernelTiersKnown"] !== false;
  const kit = { requires: extra["requires"], tiersKnown: kernelTiersKnown };
  let actions = normalizeToolActions(item.actions, item.enabled).map((a) =>
    viewOf(item.id, a, approvalPrompt, rawActionOf(item.actions, a.name), kit),
  );
  const single = actions.length === 0;
  if (single) {
    // An older main process or a v1 pack: one action, keyed by the toolkit id, in the pack's own state.
    const risk: Tier = item.risk === "safe" || item.risk === "write" ? item.risk : "exec";
    actions = [
      {
        name: "run",
        key: item.id,
        summary: item.summary || item.description,
        risk,
        declaredRisk: risk,
        effectiveRisk: risk,
        default: item.enabled ? (risk === "safe" ? "on" : "ask") : "off",
        sensitive: false,
        enabled: item.enabled,
        keywords: strings(extra["keywords"]),
        kernelTool: text(extra["kernelTool"]),
        mirrors: [],
        params: inputsSchema(item.inputs),
        example: null,
        approvalPrompt,
        private: false,
        network: (item.permissions || []).includes("network"),
        phrases: [],
        bins: binsOf(extra["requires"]),
        anyBins: binsOf(extra["requires"], "anyBins"),
        platform: strings(record(extra["requires"])?.["platform"]),
        tierPending: Boolean(text(extra["kernelTool"])) && !kernelTiersKnown,
      },
    ];
  }
  const verification = verificationOf(item.verification);
  const computed = stateOf(actions, verification);
  const state: ToolState =
    computed !== "failed" && item.stateSummary && !single ? item.stateSummary : computed;
  return {
    id: item.id,
    name: shownText(item.name) || item.id,
    summary: shownText(item.summary || item.description) || `${item.segment} tool`,
    description: shownText(item.description),
    category: item.category || item.segment,
    version: item.version || "",
    path: item.path || "",
    origin: item.origin,
    layer: item.status,
    permissions: item.permissions || [],
    requires: requiresList(extra["requires"]),
    approvalPrompt,
    keywords: strings(extra["keywords"]),
    phrases: [...new Set([...strings(extra["phrases"]), ...actions.flatMap((a) => a.phrases)])],
    aliases: Array.isArray(item.aliases)
      ? strings(item.aliases)
      : Object.keys(normalizeToolAliases(item.aliases)),
    actions,
    single,
    verification,
    runnable: extra["runnable"] !== false,
    state,
    kernelTiersKnown,
    tierPending: actions.some((a) => a.tierPending),
    source: sourceOf(extra["source"]),
    changedOnDisk: extra["changedOnDisk"] === true,
    changedReason: text(extra["changedReason"]),
    draft: extra["draft"] === true,
    language: extra["language"] === "python" ? "python" : "js",
    warnings: (Array.isArray(extra["warnings"]) ? extra["warnings"] : [])
      .map((entry) => {
        const row = record(entry);
        return row
          ? [text(row["text"]), text(row["reason"])].filter(Boolean).join(" — ")
          : text(entry);
      })
      .filter(Boolean),
  };
}

/** A v1 pack's `inputs` names as a loose schema, so Details can still list its parameters. */
function inputsSchema(inputs: string[] | undefined): ToolParamsSchema | null {
  if (!inputs?.length) return null;
  return {
    type: "object",
    properties: Object.fromEntries(inputs.map((n) => [n, { type: "string" }])),
  };
}

export const needsAttention = (t: ToolkitView) =>
  t.state === "failed" || !t.runnable || t.changedOnDisk || t.draft;

/** Status tabs: a toolkit can be both On (a safe action on) and Asks (a gated action on). */
export function matchesStatus(t: ToolkitView, status: string): boolean {
  switch (status) {
    case "on":
      return t.actions.some((a) => a.enabled && a.risk === "safe");
    case "asks":
      return t.actions.some((a) => a.enabled && a.risk !== "safe");
    case "off":
      return !t.actions.some((a) => a.enabled);
    case "attention":
      return needsAttention(t);
    default:
      return true;
  }
}

export function matchesRisk(t: ToolkitView, risk: string): boolean {
  return risk === "all" || t.actions.some((a) => a.risk === risk);
}

/** The words of a search that stand for a filter, so a view is one short word away. */
const SEARCH_FILTERS: Readonly<Record<string, (t: ToolkitView) => boolean>> = Object.freeze({
  "@mine": (t) => t.origin === "workspace",
  "@builtin": (t) => t.origin === "app",
  "@on": (t) => t.actions.some((a) => a.enabled),
  "@off": (t) => !t.actions.some((a) => a.enabled),
  "@failed": (t) => needsAttention(t),
});

/** A search split into its `@` filters and the words left. An unknown `@word` stays a word. Pure. */
function splitQuery(query: string): { filters: ((t: ToolkitView) => boolean)[]; needle: string } {
  const filters: ((t: ToolkitView) => boolean)[] = [];
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => {
      const filter = Object.hasOwn(SEARCH_FILTERS, word) ? SEARCH_FILTERS[word] : undefined;
      if (filter) filters.push(filter);
      return !filter;
    });
  return { filters, needle: words.join(" ") };
}

/** Letters and digits only, so "qrcode", "qr-code" and "QR code" are one name. */
const squeeze = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

/** What a search is compared with: the words as written, the same names without spaces, and what they mean. */
interface SearchText {
  plain: string[];
  squeezed: string;
  meaning: ReadonlySet<string>;
}

interface SearchIndex {
  /** The text the index was made from: a changed toolkit gets a new one. */
  source: string;
  kit: SearchText;
  actions: ReadonlyMap<string, SearchText>;
}

/** One index per toolkit: reading every example phrase again on each typed letter would hold the field up. */
const searchIndexes = new Map<string, SearchIndex>();

const DEVANAGARI = /[\u0900-\u097f]/;

function searchTextOf(names: string[], summary: string, phrases: string[]): SearchText {
  return {
    // A Devanagari phrase is there as written, so a word still being typed ("मौस") already finds it.
    plain: [...names, summary, ...phrases.filter((phrase) => DEVANAGARI.test(phrase))].map(
      (field) => field.toLowerCase(),
    ),
    squeezed: names.map(squeeze).join(" "),
    meaning: new Set([...names, ...phrases].flatMap((field) => meaningWords(field))),
  };
}

function searchIndexOf(t: ToolkitView): SearchIndex {
  const kitNames = [t.name, t.id, t.category, ...t.aliases, ...t.keywords];
  const source = JSON.stringify([
    kitNames,
    t.summary,
    t.phrases,
    t.actions.map((a) => [a.name, a.summary, a.keywords, a.phrases]),
  ]);
  const held = searchIndexes.get(t.id);
  if (held?.source === source) return held;
  const index: SearchIndex = {
    source,
    // An item without actions of its own is found by its phrases; a toolkit's phrases find the action they name.
    kit: searchTextOf(kitNames, t.summary, t.single ? t.phrases : []),
    actions: new Map(
      t.actions.map((a) => [
        a.key,
        searchTextOf([a.name, a.name.replace(/_/g, " "), ...a.keywords], a.summary, a.phrases),
      ]),
    ),
  };
  searchIndexes.set(t.id, index);
  return index;
}

/** Makes the indexes ahead of the first search, so the first letter typed does not wait for them. */
export const prepareSearch = (toolkits: readonly ToolkitView[]): void => {
  for (const t of toolkits) searchIndexOf(t);
};

/** The words of a search in the shared meaning the chat router uses ("आवाज़", "awaz" and "volume" are one word). */
const searchWords = (needle: string) =>
  meaningWords(needle).filter((word) => !word.startsWith("@"));

const saysPlainly = (text: SearchText, needle: string) => {
  if (text.plain.some((field) => field.includes(needle))) return true;
  const tight = squeeze(needle);
  return tight.length > 3 && text.squeezed.includes(tight);
};

/** Every word of the search is known here, by its meaning or as it is written. */
const saysAll = (words: string[], ...texts: SearchText[]) =>
  words.length > 0 &&
  words.every((word) =>
    texts.some(
      (text) => text.meaning.has(word) || text.plain.some((field) => field.includes(word)),
    ),
  );

/** The actions a search names (their name, summary, keywords or example phrases), in catalogue order. Pure. */
export function matchingActions(t: ToolkitView, query: string): ToolActionView[] {
  const { needle } = splitQuery(query);
  if (!needle || t.single) return [];
  const index = searchIndexOf(t);
  const plain = t.actions.filter((a) => saysPlainly(index.actions.get(a.key)!, needle));
  if (plain.length) return plain;
  const words = searchWords(needle);
  const said = t.actions.filter((a) => saysAll(words, index.actions.get(a.key)!));
  if (said.length) return said;
  // The toolkit's own name may carry one of the words ("pdf merge"), but never all of them.
  return saysAll(words, index.kit)
    ? []
    : t.actions.filter((a) => saysAll(words, index.actions.get(a.key)!, index.kit));
}

/**
 * Search in English, Hinglish or Devanagari: name, id, legacy aliases, action names, summaries, keywords and example
 * phrases, with the words in any order, and the `@mine`-style filters.
 */
export function matchesQuery(t: ToolkitView, query: string): boolean {
  const { filters, needle } = splitQuery(query);
  if (!filters.every((filter) => filter(t))) return false;
  if (!needle) return true;
  const { kit } = searchIndexOf(t);
  return (
    saysPlainly(kit, needle) ||
    saysAll(searchWords(needle), kit) ||
    matchingActions(t, query).length > 0
  );
}

export interface ToolCounts {
  toolkits: number;
  actions: number;
  on: number;
  asks: number;
  off: number;
  installed: number;
  attention: number;
}

export function countTools(toolkits: ToolkitView[]): ToolCounts {
  const actions = toolkits.flatMap((t) => t.actions);
  return {
    toolkits: toolkits.length,
    actions: actions.length,
    on: actions.filter((a) => a.enabled && a.risk === "safe").length,
    asks: actions.filter((a) => a.enabled && a.risk !== "safe").length,
    off: actions.filter((a) => !a.enabled).length,
    installed: toolkits.filter((t) => t.origin === "workspace").length,
    attention: toolkits.filter(needsAttention).length,
  };
}

export type BulkKind = "on-selected" | "off-selected" | "on-safe" | "off-all";

export interface GatedAction {
  toolkit: string;
  action: string;
  risk: Tier;
  prompt: string;
}

export interface BulkPlan {
  changes: EnableChange[];
  /** Write or exec actions this plan newly turns on: the owner confirms them first. */
  confirm: GatedAction[];
  /** Actions bulk "on" leaves alone because they are off by default (exec, sensitive, or added by you). */
  skipped: GatedAction[];
}

const gatedOf = (t: ToolkitView, a: ToolActionView): GatedAction => ({
  toolkit: t.name,
  action: t.single ? t.name : a.name,
  risk: a.risk,
  prompt: a.approvalPrompt || t.approvalPrompt,
});

/**
 * What a bulk switch changes. "On" turns on only actions that are on or ask by default; an action that is off by
 * default (exec, sensitive, a custom pack's) is never turned on in bulk, only from its own switch in Details. "On all
 * safe" leaves write and exec alone entirely. "Off" turns off every action that is on.
 */
export function planBulk(kind: BulkKind, toolkits: ToolkitView[]): BulkPlan {
  const changes: EnableChange[] = [];
  const confirm: GatedAction[] = [];
  const skipped: GatedAction[] = [];
  for (const t of toolkits) {
    for (const a of t.actions) {
      if (kind === "off-selected" || kind === "off-all") {
        if (a.enabled) changes.push({ id: a.key, enabled: false });
        continue;
      }
      if (a.enabled) continue;
      if (kind === "on-safe" && (a.risk !== "safe" || a.sensitive)) continue;
      if (a.default === "off" || a.sensitive) {
        skipped.push(gatedOf(t, a));
        continue;
      }
      changes.push({ id: a.key, enabled: true });
      if (a.risk !== "safe") confirm.push(gatedOf(t, a));
    }
  }
  return { changes, confirm, skipped };
}

/**
 * What a marketplace "Built in · Turn on" changes, by the same rule as the bulk switch: only actions that are on or ask
 * by default turn on, each by its own `<toolkit>#<action>` key, and every write or exec action among them (by its gated
 * tier, not the catalogue's label) is in `confirm`. Null when the toolkit or action is not listed (an older main).
 */
export function builtinPlan(target: string, toolkits: ToolkitView[] | undefined): BulkPlan | null {
  const [kitId, actionName] = target.split("#");
  // An item of another kind may have taken an older one over; the entry then means the one there is now.
  const kit =
    toolkits?.find((t) => t.id === kitId) ??
    (kitId!.startsWith("tools/") ? undefined : toolkits?.find((t) => t.aliases.includes(kitId!)));
  if (!kit) return null;
  if (!actionName) return planBulk("on-selected", [kit]);
  const action = kit.actions.find((a) => a.name === actionName);
  return action ? planBulk("on-selected", [{ ...kit, actions: [action] }]) : null;
}

/**
 * Restore defaults: every toolkit that ships with FRIDAY and its actions back to the shipped default (on and ask are
 * on; off is off). A pack you installed is left as it is: its sandbox check set its switches (safe actions on after a
 * pass), and its manifest default is always off, so "restoring" it would undo that check.
 */
export function planRestore(toolkits: ToolkitView[]): EnableChange[] {
  const changes: EnableChange[] = [];
  // One reset per shipped toolkit: its own switch and every action switch are removed, so each action follows its
  // default again (safe on, write ask, exec and sensitive off), and a later change of a default reaches it too.
  for (const t of toolkits) {
    if (t.origin !== "app") continue;
    changes.push({ id: t.id, enabled: null, reset: true });
  }
  return changes;
}

/** An added tool whose installed copy passed its sandbox test and is still the copy that passed. Pure. */
export const isVerifiedOwn = (t: ToolkitView): boolean =>
  t.origin === "workspace" && t.verification?.ok === true && !t.changedOnDisk && !t.draft;

/**
 * The row's own Turn on for a tool the owner added: every action of an added tool ships off, so the bulk rule leaves
 * them all alone. When its sandbox test passed, its safe, non-sensitive actions turn on, after the owner's yes; write,
 * exec and sensitive actions keep their own switch in Details. Null when the bulk rule applies. Pure.
 */
export function planOwnTurnOn(t: ToolkitView): BulkPlan | null {
  if (!isVerifiedOwn(t)) return null;
  const off = t.actions.filter((a) => !a.enabled);
  const safe = off.filter((a) => a.risk === "safe" && !a.sensitive && !a.tierPending);
  if (!safe.length) return null;
  return {
    changes: safe.map((a) => actionChange(a, true)),
    confirm: safe.map((a) => gatedOf(t, a)),
    skipped: off.filter((a) => !safe.includes(a)).map((a) => gatedOf(t, a)),
  };
}

/** The per-action switch: turning on an off-by-default action is explicit, and only after the owner's yes. */
export function actionChange(a: ToolActionView, next: boolean): EnableChange {
  return next && a.default === "off"
    ? { id: a.key, enabled: true, explicit: true }
    : { id: a.key, enabled: next };
}

/** Whether turning this action on needs the owner's confirmation first. */
export const confirmBeforeOn = (a: ToolActionView) =>
  a.risk !== "safe" || a.default === "off" || a.sensitive;

/** The policy choices a stored entry may hold: a stored allow never weakens a write or exec action. */
export function policyChoices(risk: Tier): ("default" | "allow" | "ask" | "deny")[] {
  return risk === "safe" ? ["default", "allow", "ask", "deny"] : ["default", "ask", "deny"];
}

/** The test box's starting text: the action's example, else its required keys with empty values. */
export function sampleArgs(a: ToolActionView | undefined): string {
  if (!a) return "";
  if (a.example) return JSON.stringify(a.example, null, 2);
  const props = a.params?.properties ?? {};
  const required = a.params?.required ?? Object.keys(props);
  const sample = Object.fromEntries(
    required.map((key) => [
      key,
      props[key]?.enum?.[0] ??
        (props[key]?.type === "number" || props[key]?.type === "integer"
          ? 0
          : props[key]?.type === "boolean"
            ? false
            : ""),
    ]),
  );
  return Object.keys(sample).length ? JSON.stringify(sample, null, 2) : "{}";
}

/** Parse the test box: a JSON object, else the text as `text`. */
export function parseArgs(
  raw: string,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, args: {} };
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const map = record(parsed);
      return map
        ? { ok: true, args: map }
        : { ok: false, error: "The test input must be a JSON object." };
    } catch (error) {
      return { ok: false, error: `The test input is not valid JSON: ${(error as Error).message}` };
    }
  }
  return { ok: true, args: { text: trimmed } };
}

/** The input a test run sends: the action name (unless the pack has a single made-up action) plus the arguments. */
export function testInput(
  t: ToolkitView,
  action: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return t.single ? { ...args } : { ...args, action };
}

/* ----------------------------------------------------------- custom tools (CustomToolDialog) */

export interface CustomActionDraft {
  /** The name this action has in the installed tool, when the draft edits one. */
  from?: string;
  name: string;
  summary: string;
  risk: Tier;
  params: string;
  example: string;
}

export type ToolLanguage = "js" | "python";

export interface CustomToolDraft {
  language: ToolLanguage;
  name: string;
  summary: string;
  network: boolean;
  actions: CustomActionDraft[];
  code: string;
}

export const DEFAULT_PARAMS = JSON.stringify(
  {
    type: "object",
    properties: { text: { type: "string" } },
    required: [],
    additionalProperties: false,
  },
  null,
  2,
);

export const CODE_TEMPLATE = `// input.action names the action; the other keys are its parameters.
module.exports.run = async (input) => {
  if (input.action === "shout") {
    return { ok: true, value: String(input.text || "").toUpperCase() };
  }
  return { ok: false, error: "Unknown action " + input.action };
};
`;

export const newAction = (name = "shout"): CustomActionDraft => ({
  name,
  summary: "",
  risk: "safe",
  params: DEFAULT_PARAMS,
  example: JSON.stringify({ text: "hello" }),
});

export const emptyDraft = (): CustomToolDraft => ({
  language: "js",
  name: "",
  summary: "",
  network: false,
  actions: [newAction()],
  code: CODE_TEMPLATE,
});

const SCHEMA_KEYWORDS = new Set([
  "type",
  "enum",
  "minimum",
  "maximum",
  "maxLength",
  "items",
  "properties",
  "required",
  "default",
  "description",
  "additionalProperties",
]);

/** A short, steady mark of a text (FNV-1a), so one name always gives one id. */
const markOf = (value: string): string => {
  let hash = 0x811c9dc5;
  for (const ch of value) hash = Math.imul(hash ^ (ch.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash.toString(36);
};

/** The folder name of a tool. A name in Devanagari (or another script) keeps its Latin part and gets a steady mark. */
export const slugOf = (name: string) => {
  const latin = name
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  const slug = latin
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  if (!/[^\p{ASCII}\p{P}\s]/u.test(latin)) return slug;
  return `${slug || "tool"}-${markOf(latin)}`;
};

function badKeyword(schema: unknown, at: string): string | null {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (!SCHEMA_KEYWORDS.has(key)) return `${at}: "${key}" is not allowed in a tool schema`;
    if (key === "properties" && value && typeof value === "object") {
      for (const [prop, sub] of Object.entries(value as Record<string, unknown>)) {
        const found = badKeyword(sub, `${at}.${prop}`);
        if (found) return found;
      }
    }
    if (key === "items") {
      const found = badKeyword(value, `${at}[]`);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The manifest a draft becomes, or the first thing wrong with it. Parameters must be a strict object schema
 * (`additionalProperties: false`, every required key listed), every example must parse, and every action starts off.
 * With `base` (the installed tool's id and manifest) the draft is an edit: the id, category and version stay, and what
 * the form does not show (private and secret flags, limits, phrases, keywords, needs) is carried over.
 */
export function buildCustomPack(
  draft: CustomToolDraft,
  base?: {
    id: string;
    manifest: Record<string, unknown>;
    files?: { path: string; content: string }[];
  },
): { ok: true; id: string; pack: Record<string, unknown> } | { ok: false; error: string } {
  const name = draft.name.trim();
  const [, baseSegment = "", baseSlug = ""] = (base?.id ?? "").split("/");
  const slug = baseSlug || slugOf(name);
  const segment = baseSegment || "custom";
  if (!name || !slug) return { ok: false, error: "Give the tool a name." };
  if (!draft.actions.length) return { ok: false, error: "Add at least one action." };
  const runs =
    draft.language === "python"
      ? /^(?:async\s+)?def\s+run\s*\(/m.test(draft.code)
      : /\brun\b/.test(draft.code) && /module\.exports|exports\./.test(draft.code);
  if (!runs)
    return {
      ok: false,
      error:
        draft.language === "python"
          ? "The code must define run(input)."
          : "The code must export run(input) with module.exports.",
    };
  const actions: Record<string, unknown> = {};
  let risk: Tier = "safe";
  for (const action of draft.actions) {
    const actionName = action.name.trim();
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(actionName)) {
      return {
        ok: false,
        error: `Action "${actionName || "(empty)"}": use lowercase letters, digits and _ and start with a letter.`,
      };
    }
    if (actions[actionName]) return { ok: false, error: `Action "${actionName}" is listed twice.` };
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(action.params || "{}") as Record<string, unknown>;
    } catch (error) {
      return {
        ok: false,
        error: `${actionName} parameters are not valid JSON: ${(error as Error).message}`,
      };
    }
    if (
      !params ||
      typeof params !== "object" ||
      Array.isArray(params) ||
      params["type"] !== "object"
    ) {
      return {
        ok: false,
        error: `${actionName} parameters must be a JSON schema with "type": "object".`,
      };
    }
    const keyword = badKeyword(params, actionName);
    if (keyword) return { ok: false, error: keyword };
    const props = (params["properties"] ?? {}) as Record<string, unknown>;
    const required = Array.isArray(params["required"]) ? (params["required"] as string[]) : [];
    const unknownRequired = required.find((key) => !(key in props));
    if (unknownRequired) {
      return {
        ok: false,
        error: `${actionName}: required "${unknownRequired}" is not one of its properties.`,
      };
    }
    let example: Record<string, unknown> = {};
    if (action.example.trim()) {
      try {
        example = JSON.parse(action.example) as Record<string, unknown>;
      } catch (error) {
        return {
          ok: false,
          error: `${actionName} example is not valid JSON: ${(error as Error).message}`,
        };
      }
      if (!example || typeof example !== "object" || Array.isArray(example)) {
        return { ok: false, error: `${actionName} example must be a JSON object.` };
      }
      const extra = Object.keys(example).find((key) => !(key in props));
      if (extra)
        return {
          ok: false,
          error: `${actionName} example uses "${extra}", which is not a parameter.`,
        };
    }
    risk = maxTier(risk, action.risk);
    const kept = rawActionOf(base?.manifest["actions"], action.from ?? actionName);
    actions[actionName] = {
      ...kept,
      summary: action.summary.trim() || actionName,
      risk: action.risk,
      default: "off",
      sensitive: kept["sensitive"] === true,
      params: { ...params, type: "object", additionalProperties: false, required },
      example,
    };
  }
  const id = `tools/${segment}/${slug}`;
  const kept = { ...base?.manifest };
  // Main writes these itself: where the tool came from, its test result and its install time are never sent back.
  for (const key of ["source", "provenance", "verification", "installedAt", "riskDerived", "files"])
    delete kept[key];
  const permissions = strings(kept["permissions"]).filter((p) => p !== "network");
  return {
    ok: true,
    id,
    pack: {
      ...kept,
      schema: 2,
      id: slug,
      slug,
      tree: "tools",
      segment,
      category: text(kept["category"]) || segment,
      name,
      version: text(kept["version"]) || "1.0.0",
      summary: draft.summary.trim() || name,
      description:
        text(kept["description"]) && text(kept["description"]) !== text(kept["summary"])
          ? text(kept["description"])
          : draft.summary.trim() || name,
      entry: draft.language === "python" ? "main.py" : "index.cjs",
      language: draft.language,
      enabled: false,
      permissions: draft.network ? [...permissions, "network"] : permissions,
      risk,
      keywords: strings(kept["keywords"]).length
        ? strings(kept["keywords"])
        : name.toLowerCase().split(/\s+/).filter(Boolean),
      approvalPrompt:
        text(kept["approvalPrompt"]) || `FRIDAY wants to run your tool “${name}”. Allow this?`,
      actions,
      code: draft.code,
      ...(base?.files?.length ? { files: base.files } : {}),
      author: text(kept["author"]) || "owner",
    },
  };
}

/* ----------------------------------------------------------- health, usage, runs, pins, settings */

/** One program a toolkit misses, with the Install Manager row that installs it. */
export interface ToolMissing {
  bin: string;
  catalogId: string;
  name: string;
}

/** What `toolpacks:health` says about one toolkit. */
export interface ToolHealth {
  ok: boolean;
  missing: ToolMissing[];
  python: string[];
  platformOk: boolean;
  network: boolean;
}

/** `toolpacks:health` as the page reads it: `{[id]: health}` or `{ok, health: {[id]: health}}`. Pure. */
export function normalizeHealth(raw: unknown): Record<string, ToolHealth> {
  const outer = record(raw);
  const map = record(outer?.["health"]) ?? record(outer?.["toolkits"]) ?? outer;
  const out: Record<string, ToolHealth> = {};
  if (!map) return out;
  for (const [id, value] of Object.entries(map)) {
    const row = record(value);
    if (!row || !id.startsWith("tools/")) continue;
    const missing = (Array.isArray(row["missing"]) ? row["missing"] : [])
      .map((entry) => {
        const m = record(entry);
        if (!m) return null;
        const bin = text(m["bin"]);
        const catalogId = text(m["catalogId"]);
        return { bin, catalogId, name: text(m["name"]) || catalogId || bin };
      })
      .filter((m): m is ToolMissing => Boolean(m && (m.bin || m.catalogId)));
    const python = strings(row["python"]);
    const platformOk = row["platformOk"] !== false;
    out[id] = {
      ok:
        typeof row["ok"] === "boolean"
          ? row["ok"]
          : !missing.length && !python.length && platformOk,
      missing,
      python,
      platformOk,
      network: row["network"] === true,
    };
  }
  return out;
}

export type HealthPill = {
  label: string;
  tone: "accent" | "warning" | "muted" | "destructive";
  /** Why, in a sentence (the pill's tooltip). */
  hint: string;
};

/** The Health column: Ready, Needs <dep>, Windows only or Offline. Null when health is not known (older main). Pure. */
export function healthPill(h: ToolHealth | undefined, online: boolean): HealthPill | null {
  if (!h) return null;
  if (!h.platformOk)
    return { label: "Windows only", tone: "muted", hint: "It runs on Windows only." };
  if (h.missing.length) {
    const first = h.missing[0]!;
    const more = h.missing.length > 1 ? ` +${h.missing.length - 1}` : "";
    return {
      label: `Needs ${first.name || first.bin}${more}`,
      tone: "warning",
      hint: `Install ${h.missing.map((m) => m.name || m.bin).join(", ")} from the Install Manager.`,
    };
  }
  if (h.python.length)
    return {
      label: `Needs ${h.python[0]}${h.python.length > 1 ? ` +${h.python.length - 1}` : ""}`,
      tone: "warning",
      hint: `Python packages missing: ${h.python.join(", ")}. Run Setup or Doctor to repair the kernel.`,
    };
  if (h.network && !online)
    return { label: "Offline", tone: "muted", hint: "It needs the network." };
  return { label: "Ready", tone: "accent", hint: "Everything it needs is on this PC." };
}

/** A toolkit that cannot run every action yet: a missing program, Python package or the wrong platform. Pure. */
export const needsSetup = (h: ToolHealth | undefined): boolean =>
  Boolean(h && (!h.platformOk || h.missing.length > 0 || h.python.length > 0));

/**
 * Whether a runtime row has an update: the Install Manager's own verdict, and only when the newest release is known (a
 * "—" is not a newer version). The counter, the row's button and what it queues all read this one answer. Pure.
 */
export const runtimeOutdated = (status: string, latest: string): boolean =>
  status === "Update available" && Boolean(latest) && latest !== "—";

/** The Install Manager rows a toolkit's missing programs name, once each. Pure. */
export const installTargets = (h: ToolHealth | undefined): ToolMissing[] => {
  const seen = new Set<string>();
  return (h?.missing ?? []).filter((m) => {
    if (!m.catalogId || seen.has(m.catalogId)) return false;
    seen.add(m.catalogId);
    return true;
  });
};

/** `config/agent-toolkit.json` id → the Install Manager package name (its `catalog` when that differs from the id). */
const CATALOG_PKG: ReadonlyMap<string, string> = new Map(
  [
    ...((agentToolkit as { prefetch?: unknown[] }).prefetch ?? []),
    ...((agentToolkit as { onDemand?: unknown[] }).onDemand ?? []),
  ]
    .map((row) => record(row))
    .filter((row): row is Record<string, unknown> => Boolean(row && text(row["id"])))
    .map((row) => [text(row["id"]), text(row["catalog"]) || text(row["id"])] as const),
);

/**
 * The Install Manager package a toolkit's `catalogId` names: rows such as `delta` are listed there as
 * `git-delta (diff viewer)`, so the queue and the deep link use that name. An unknown id is returned as it is. Pure.
 */
export const installPkgOf = (catalogId: string): string => CATALOG_PKG.get(catalogId) ?? catalogId;

/** The deep link that opens one catalogue row in the Install Manager (by its package name). Pure. */
export const installManagerLink = (catalogId: string) => ({
  to: "/install-manager" as const,
  search: { section: "catalog" as const, item: installPkgOf(catalogId) },
});

/** Usage of one toolkit or one action, from the run log (inputs and outputs are never kept there). */
export interface ToolUsageRow {
  runs: number;
  ok: number;
  lastAt: number | null;
  avgMs: number;
}

export interface ToolUsage {
  toolkits: Record<string, ToolUsageRow & { actions: Record<string, ToolUsageRow> }>;
  today: number;
}

const usageRow = (value: unknown): ToolUsageRow => {
  const row = record(value) ?? {};
  const num = (key: string) =>
    typeof row[key] === "number" && Number.isFinite(row[key]) ? (row[key] as number) : 0;
  const runs = num("runs");
  // `ok` may come as a count or as a percent (`okPct`).
  const ok = typeof row["ok"] === "number" ? num("ok") : Math.round((num("okPct") / 100) * runs);
  const last = row["lastAt"];
  return {
    runs,
    ok,
    lastAt: typeof last === "number" && last > 0 ? last : null,
    avgMs: Math.round(num("avgMs")),
  };
};

/** `toolpacks:usage` as the page reads it. Pure. */
export function normalizeUsage(raw: unknown): ToolUsage | null {
  const outer = record(raw);
  if (!outer) return null;
  const map = record(outer["toolkits"]) ?? record(outer["usage"]);
  if (!map) return null;
  const toolkits: ToolUsage["toolkits"] = {};
  for (const [id, value] of Object.entries(map)) {
    const actions: Record<string, ToolUsageRow> = {};
    for (const [name, a] of Object.entries(record(record(value)?.["actions"]) ?? {}))
      actions[name] = usageRow(a);
    toolkits[id] = { ...usageRow(value), actions };
  }
  const today = outer["today"] ?? outer["runsToday"];
  return { toolkits, today: typeof today === "number" ? today : 0 };
}

export type ReliabilityState = "ready" | "cooling" | "trial" | "new";

/** How one action has done lately, by its enable key (`toolpacks:usage` → `reliability`). */
export interface ToolReliability {
  state: ReliabilityState;
  failures: number;
  lastError: string;
  until: number | null;
}

/** The reliability map of `toolpacks:usage`; empty when main does not report it. Pure. */
export function normalizeReliability(raw: unknown): Record<string, ToolReliability> {
  const map = record(record(raw)?.["reliability"]);
  const out: Record<string, ToolReliability> = {};
  for (const [key, value] of Object.entries(map ?? {})) {
    const row = record(value);
    const state = row?.["state"];
    if (!row || (state !== "ready" && state !== "cooling" && state !== "trial" && state !== "new"))
      continue;
    const until = row["until"];
    out[key] = {
      state,
      failures: typeof row["failures"] === "number" ? row["failures"] : 0,
      lastError: text(row["lastError"]),
      until: typeof until === "number" && until > 0 ? until : null,
    };
  }
  return out;
}

/** The actions of a toolkit FRIDAY has paused after repeated failures. Pure. */
export const pausedActions = (
  t: ToolkitView,
  reliability: Record<string, ToolReliability>,
): ToolActionView[] => t.actions.filter((a) => reliability[a.key]?.state === "cooling");

export type AttentionFix = "test-again" | "write-code" | "read" | "install" | "doctor" | "reset";

/** One problem on the page, with the one step that settles it. */
export interface ToolAttentionItem {
  id: string;
  /** The toolkit it is about; "" for a program several toolkits wait for. */
  toolId: string;
  text: string;
  detail: string;
  fix: AttentionFix;
  tone: "destructive" | "warning";
  /** The program to install, for `install`. */
  missing?: ToolMissing;
}

/**
 * Everything on the page that needs the owner, worst first: a changed or failed tool, one with no code, an action
 * paused after failures, then each missing program once with the toolkits that wait for it. Only the wrong platform is
 * left out: nothing on this PC settles that. Pure.
 */
export function attentionItems(
  toolkits: readonly ToolkitView[],
  health: Record<string, ToolHealth>,
  reliability: Record<string, ToolReliability>,
  units = "toolkits",
): ToolAttentionItem[] {
  const out: ToolAttentionItem[] = [];
  const paused: ToolAttentionItem[] = [];
  const programs = new Map<string, { m: ToolMissing; names: string[] }>();
  const python: string[] = [];
  for (const t of toolkits) {
    if (t.changedOnDisk)
      out.push({
        id: `changed:${t.id}`,
        toolId: t.id,
        text: t.changedReason
          ? `${t.name}: test it again`
          : `${t.name}: its files changed since the sandbox test`,
        detail: t.changedReason || "It stays off until the changed files pass the test.",
        fix: "test-again",
        tone: "destructive",
      });
    else if (t.draft)
      out.push({
        id: `draft:${t.id}`,
        toolId: t.id,
        text: `${t.name} has no code yet`,
        detail: "Write its code in Details, then test it.",
        fix: "write-code",
        tone: "warning",
      });
    else if (t.state === "failed" || !t.runnable)
      out.push({
        id: `failed:${t.id}`,
        toolId: t.id,
        text: `${t.name} ${t.state === "failed" ? "failed its check" : "cannot be loaded"}`,
        detail: t.verification?.error ?? "",
        fix: "test-again",
        tone: "destructive",
      });
    if (t.warnings.length)
      out.push({
        id: `warning:${t.id}`,
        toolId: t.id,
        text: `${t.name} holds text that reads like an instruction`,
        detail: t.warnings[0] ?? "",
        fix: "read",
        tone: "warning",
      });
    const resting = pausedActions(t, reliability);
    if (resting.length)
      paused.push({
        id: `paused:${t.id}`,
        toolId: t.id,
        text: `${t.name}: ${resting.map((a) => a.name).join(", ")} paused after failures`,
        detail: reliability[resting[0]!.key]?.lastError ?? "",
        fix: "reset",
        tone: "warning",
      });
    const h = health[t.id];
    if (!h?.platformOk) continue;
    for (const m of installTargets(h)) {
      const row = programs.get(m.catalogId) ?? { m, names: [] };
      row.names.push(t.name);
      programs.set(m.catalogId, row);
    }
    if (h.python.length) python.push(t.name);
  }
  for (const { m, names } of programs.values())
    paused.push({
      id: `missing:${m.catalogId}`,
      toolId: "",
      text: `${names.length === 1 ? names[0] : `${names.length} ${units}`} need${names.length === 1 ? "s" : ""} ${m.name}`,
      detail: names.join(", "),
      fix: "install",
      tone: "warning",
      missing: m,
    });
  if (python.length)
    paused.push({
      id: "python",
      toolId: "",
      text: `${python.length === 1 ? `${python[0]} needs` : `${python.length} ${units} need`} Python packages`,
      detail: `${python.join(", ")}. Doctor repairs them.`,
      fix: "doctor",
      tone: "warning",
    });
  return [...out, ...paused];
}

/** What a tool may do, in plain words, from its permissions and the tier each action is gated at. Pure. */
export function permissionLines(tool: {
  /** It is one thing with no actions of its own, so none is named. */
  single?: boolean;
  permissions: readonly string[];
  actions: readonly { name: string; risk: Tier; network?: boolean; sensitive?: boolean }[];
}): string[] {
  const names = (tier: Tier) => tool.actions.filter((a) => a.risk === tier).map((a) => a.name);
  const listed = (all: string[]) =>
    all.length > 6 ? `${all.slice(0, 6).join(", ")} and ${all.length - 6} more` : all.join(", ");
  const what = (all: string[]) => (tool.single ? "" : `: ${listed(all)}`);
  const safe = names("safe");
  const write = names("write");
  const exec = names("exec");
  const network =
    tool.permissions.some((p) => /^(?:network|net|http|web)$/i.test(p)) ||
    tool.actions.some((a) => a.network);
  const secret = tool.actions.filter((a) => a.sensitive).map((a) => a.name);
  return [
    ...(safe.length ? [`Reads and answers without asking${what(safe)}.`] : []),
    ...(write.length ? [`Changes files or settings, and asks first${what(write)}.`] : []),
    ...(exec.length ? [`Runs programs or opens connections, and asks first${what(exec)}.`] : []),
    network ? "Can use the network." : "Does not use the network.",
    ...(secret.length ? [`Private output, shown only to you: ${listed(secret)}.`] : []),
  ];
}

/** One line of the run log (`toolpacks:runs`). */
export interface ToolRun {
  at: number;
  id: string;
  action: string;
  decision: string;
  ok: boolean;
  ms: number;
  error?: string | null;
  via?: string;
}

const startOfDay = (now: number) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Usage counted from the run lines the page already read: the fallback when main has no `toolpacks:usage`. Pure. */
export function usageFromRuns(runs: readonly ToolRun[], now: number): ToolUsage {
  const toolkits: ToolUsage["toolkits"] = {};
  const totals = new Map<string, number>();
  const add = (row: ToolUsageRow, run: ToolRun, key: string) => {
    row.runs += 1;
    if (run.ok) row.ok += 1;
    row.lastAt = Math.max(row.lastAt ?? 0, run.at) || null;
    totals.set(key, (totals.get(key) ?? 0) + (Number(run.ms) || 0));
    row.avgMs = Math.round((totals.get(key) ?? 0) / row.runs);
  };
  for (const run of runs) {
    if (!run.id) continue;
    const kit = (toolkits[run.id] ??= { runs: 0, ok: 0, lastAt: null, avgMs: 0, actions: {} });
    add(kit, run, run.id);
    const name = run.action || "run";
    const action = (kit.actions[name] ??= { runs: 0, ok: 0, lastAt: null, avgMs: 0 });
    add(action, run, `${run.id}#${name}`);
  }
  const from = startOfDay(now);
  return { toolkits, today: runs.filter((run) => run.at >= from).length };
}

const DECISION_WORDS: Readonly<Record<string, string>> = {
  allow: "allowed",
  asked: "asked you",
  ask: "asked you",
  deny: "denied",
  denied: "denied",
};

/** What the gate decided about a run, in plain words; "" when the log does not say. */
export const decisionWords = (decision: string): string => DECISION_WORDS[decision] ?? decision;

/** Who asked for a run, in plain words: another item by its name, a model, or an app connected through MCP. Pure. */
export function askerWords(via: string, nameOf: (id: string) => string): string {
  if (via === "model") return "asked by the model";
  if (via === "mcp") return "asked by a connected app";
  const name = nameOf(via) || (via.split("/").pop() ?? via).replace(/[-_]+/g, " ");
  return `asked by ${name}`;
}

/** How long a run took: "98 ms", "4.2 s", "3 min 5 s". */
export function tookWords(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds / 60} min`;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". Pure. */
export function relativeTime(at: number | null, now: number): string {
  if (!at) return "never";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export type RunFilter = "all" | "failed" | "asked" | "denied";

/** The Recent runs filters. Pure. */
export function matchesRunFilter(run: ToolRun, filter: string): boolean {
  if (filter === "failed") return !run.ok;
  if (filter === "asked") return run.decision === "asked" || run.decision === "ask";
  if (filter === "denied") return run.decision === "deny" || run.decision === "denied";
  return true;
}

export type ToolSort = "name" | "used" | "recent";

/** Pinned rows first, then by the chosen sort; ties keep the catalogue's order. Pure. */
export function sortToolkits(
  rows: readonly ToolkitView[],
  sort: string,
  usage: ToolUsage | null,
  pinned: ReadonlySet<string>,
): ToolkitView[] {
  const used = (t: ToolkitView) => usage?.toolkits[t.id]?.runs ?? 0;
  const last = (t: ToolkitView) => usage?.toolkits[t.id]?.lastAt ?? 0;
  return rows
    .map((t, index) => ({ t, index }))
    .sort((a, b) => {
      const pin = Number(pinned.has(b.t.id)) - Number(pinned.has(a.t.id));
      if (pin) return pin;
      if (sort === "used") return used(b.t) - used(a.t) || a.index - b.index;
      if (sort === "recent") return last(b.t) - last(a.t) || a.index - b.index;
      if (sort === "name") return a.t.name.localeCompare(b.t.name) || a.index - b.index;
      return a.index - b.index;
    })
    .map(({ t }) => t);
}

/** The words "Ask FRIDAY" puts in the chat box for a toolkit, or for one of its actions. Pure. */
export function askPrompt(t: ToolkitView, a?: ToolActionView): string {
  const action = a ?? t.actions.find((x) => x.enabled) ?? t.actions[0];
  if (a?.phrases[0]) return a.phrases[0];
  if (!action || t.single) return `What can ${t.name} do, and how do I use it?`;
  return `What can ${t.name} do, and how do I use ${action.name}?`;
}

/** The action-table chips: network, private, Windows only, needs <bin> (missing programs only when health is known). Pure. */
export function actionChips(a: ToolActionView, h: ToolHealth | undefined): string[] {
  const chips: string[] = [];
  if (a.network) chips.push("network");
  if (a.private) chips.push("private");
  if (a.platform.length && a.platform.every((p) => p === "win32")) chips.push("Windows only");
  const missing = new Set((h?.missing ?? []).map((m) => m.bin));
  for (const need of a.bins) {
    if (!h || missing.has(need.bin)) chips.push(`needs ${need.bin}`);
  }
  // Either one is enough: named only while none of them is here.
  const either = a.anyBins ?? [];
  if (either.length && (!h || either.every((need) => missing.has(need.bin))))
    chips.push(`needs ${either.map((need) => need.bin).join(" or ")}`);
  return chips;
}

/* Tool settings export and import: switches, permissions and pins, never secrets. */

export const TOOL_SETTINGS_KIND = "friday-tool-settings";

export type PolicyDecision = "allow" | "ask" | "deny";

export interface ToolSettingsFile {
  kind: typeof TOOL_SETTINGS_KIND;
  version: 1;
  exportedAt: string;
  /** `<toolkitId>#<action>` → on or off, only where it differs from the shipped default. */
  enabled: Record<string, boolean>;
  /** Stored Allow / Ask / Deny of tool actions. */
  policy: Record<string, PolicyDecision>;
  pinned: string[];
}

/** The file "Export settings" writes. Pure. */
export function buildSettingsExport(
  toolkits: readonly ToolkitView[],
  policy: Record<string, string>,
  pinned: readonly string[],
  now: number,
): ToolSettingsFile {
  const enabled: Record<string, boolean> = {};
  for (const t of toolkits)
    for (const a of t.actions) {
      const byDefault = a.default !== "off" && !a.sensitive;
      if (a.enabled !== byDefault) enabled[a.key] = a.enabled;
    }
  const toolPolicy: Record<string, PolicyDecision> = {};
  for (const [key, value] of Object.entries(policy)) {
    if (key.startsWith("tools/") && (value === "allow" || value === "ask" || value === "deny"))
      toolPolicy[key] = value;
  }
  return {
    kind: TOOL_SETTINGS_KIND,
    version: 1,
    exportedAt: new Date(now).toISOString(),
    enabled,
    policy: toolPolicy,
    pinned: [...pinned],
  };
}

/** Reads an imported file's text: the shape is checked, unknown keys are dropped. Pure. */
export function parseSettingsFile(
  raw: string,
): { ok: true; file: ToolSettingsFile } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `That file is not JSON: ${(error as Error).message}` };
  }
  const map = record(parsed);
  if (!map || map["kind"] !== TOOL_SETTINGS_KIND)
    return { ok: false, error: "That file is not a FRIDAY tool settings export." };
  const enabled: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(record(map["enabled"]) ?? {}))
    if (key.startsWith("tools/") && typeof value === "boolean") enabled[key] = value;
  const policy: Record<string, PolicyDecision> = {};
  for (const [key, value] of Object.entries(record(map["policy"]) ?? {}))
    if (key.startsWith("tools/") && (value === "allow" || value === "ask" || value === "deny"))
      policy[key] = value;
  const pinned = strings(map["pinned"]).filter((id) => id.startsWith("tools/"));
  return {
    ok: true,
    file: {
      kind: TOOL_SETTINGS_KIND,
      version: 1,
      exportedAt: text(map["exportedAt"]),
      enabled,
      policy,
      pinned,
    },
  };
}

export interface SettingsImportPlan {
  changes: EnableChange[];
  policy: { key: string; decision: PolicyDecision }[];
  pinned: string[];
  /** Write or exec actions the import turns on: listed in the confirmation. */
  gated: GatedAction[];
  /** What the import leaves alone, and why. */
  skipped: { key: string; reason: string }[];
  /** The diff in words, for the confirmation. */
  lines: string[];
}

/**
 * What an imported file changes on this PC. A switch that matches today is not sent. A sensitive action, an action
 * that is off by default (exec, a write action of a pack you added), an allow on a write or exec action and a key no toolkit here has
 * are skipped and listed: those need the per-action switch in Details. Pure.
 */
export function planSettingsImport(
  file: ToolSettingsFile,
  toolkits: readonly ToolkitView[],
  currentPolicy: Record<string, string>,
): SettingsImportPlan {
  const byKey = new Map<string, { t: ToolkitView; a: ToolActionView }>();
  for (const t of toolkits) for (const a of t.actions) byKey.set(a.key, { t, a });
  const changes: EnableChange[] = [];
  const gated: GatedAction[] = [];
  const skipped: { key: string; reason: string }[] = [];
  const lines: string[] = [];
  for (const [key, on] of Object.entries(file.enabled)) {
    const hit = byKey.get(key);
    if (!hit) {
      skipped.push({ key, reason: "no such tool action on this PC" });
      continue;
    }
    if (hit.a.enabled === on) continue;
    // A verified tool of your own ships every action off, so its safe switches may come back with the file.
    const ownSafe = isVerifiedOwn(hit.t) && hit.a.risk === "safe" && !hit.a.sensitive;
    if (on && !ownSafe && (hit.a.sensitive || hit.a.default === "off")) {
      skipped.push({
        key,
        reason: hit.a.sensitive
          ? "sensitive: turn it on from its own switch in Details"
          : "off by default: turn it on from its own switch in Details",
      });
      continue;
    }
    changes.push(actionChange(hit.a, on));
    lines.push(`${hit.t.name} · ${hit.a.name}: turn ${on ? "on" : "off"}`);
    if (on && hit.a.risk !== "safe") gated.push(gatedOf(hit.t, hit.a));
  }
  const policy: { key: string; decision: PolicyDecision }[] = [];
  for (const [key, decision] of Object.entries(file.policy)) {
    const hit = byKey.get(key);
    if (!hit) {
      skipped.push({ key, reason: "no such tool action on this PC" });
      continue;
    }
    if (decision === "allow" && (hit.a.risk !== "safe" || hit.a.sensitive)) {
      skipped.push({ key, reason: `a stored Allow never covers a ${hit.a.risk} action` });
      continue;
    }
    if (currentPolicy[key] === decision) continue;
    policy.push({ key, decision });
    lines.push(`${hit.t.name} · ${hit.a.name}: permission ${decision}`);
  }
  const known = new Set(toolkits.map((t) => t.id));
  const pinned = file.pinned.filter((id) => known.has(id));
  return { changes, policy, pinned, gated, skipped, lines };
}

/** One long job a toolkit keeps running (`electron/toolkit-jobs.cjs`): a timer, an alarm, a recording, a download. */
export interface ToolJob {
  id: string;
  toolkitId: string;
  kind: string;
  label: string;
  startedAt: number | null;
}

/** `toolpacks:jobs` (a list, or `{jobs}`) as rows. Pure. */
export function normalizeJobs(raw: unknown): ToolJob[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { jobs?: unknown }).jobs)
      ? (raw as { jobs: unknown[] }).jobs
      : [];
  const out: ToolJob[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const id = String(row["id"] ?? row["jobId"] ?? "");
    if (!id) continue;
    const started = row["startedAt"] ?? row["at"];
    out.push({
      id,
      toolkitId: String(row["toolkitId"] ?? ""),
      kind: String(row["kind"] ?? ""),
      label: String(row["label"] ?? row["kind"] ?? id),
      startedAt: typeof started === "number" ? started : null,
    });
  }
  return out;
}

/* Toolkit settings shown in Details (ToolkitSettingsFields.tsx). */

export type ToolkitSettings = {
  homeCity?: string;
  units?: "metric" | "imperial";
  language?: string;
  timeZone?: string;
  httpAllowLocal?: boolean;
};

/** Which settings each shipped toolkit reads (`ctx.services.settings.get`). */
export const TOOLKIT_SETTING_FIELDS: Readonly<Record<string, readonly (keyof ToolkitSettings)[]>> =
  Object.freeze({
    "tools/knowledge/weather": ["homeCity", "units"],
    "tools/time/holidays": ["homeCity"],
    "tools/knowledge/alerts": ["homeCity"],
    "tools/knowledge/maps-routes": ["homeCity"],
    "tools/knowledge/space": ["homeCity"],
    "tools/data/http-client": ["httpAllowLocal"],
  });
