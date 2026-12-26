/**
 * FRIDAY · one choice between the kinds
 *
 * A request can fit a toolkit action, a plugin's tool, a skill, an agent, a workflow or a module. They are compared by
 * one score (tool-router.ts `scoreEntry`: the owner's words against an item's own phrases, names and keywords), so two
 * of them never answer the same line. An item the owner names outright wins; between equals the narrower kind does: an
 * action before a skill, a skill before a module, a workflow or an agent.
 */
import type { CapabilityItem, ToolActionInfo, ToolParamsSchema } from "../capability-trees";
import {
  CAPABILITY_TREES,
  CAPABILITY_WORDS,
  kindsNamed,
  notToRun,
  treeOf,
  type CapabilityKindTree,
} from "./capability-words";
import type { ToolPackManifest } from "./tool-forge";
import { MIN_SCORE, proposeAction, scoredActions } from "./tool-router";

export type CapabilityChoice = {
  tree: CapabilityKindTree;
  id: string;
  name: string;
  /** The toolkit's, plugin's or module's own action. */
  action?: string;
  /** 0.6 to 1. */
  score: number;
  /** The owner said its name. */
  named: boolean;
};

/** An item as the choice reads it: the listed fields, whatever their exact shape on this build. */
export type ChoosableItem = Pick<
  CapabilityItem,
  "id" | "tree" | "name" | "description" | "category" | "enabled" | "risk"
> &
  Partial<Omit<CapabilityItem, "aliases" | "actions">> & {
    aliases?: unknown;
    phrases?: unknown;
    keywords?: unknown;
    triggers?: unknown;
    actions?: unknown;
    runnable?: boolean;
    changedOnDisk?: boolean;
    draft?: boolean;
  };

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const tail = (id: string) => id.split("/").pop() ?? id;
const plain = (name: string) =>
  name
    .toLowerCase()
    .replace(/[-_#/›·:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const KIND_TAIL = /\s+(?:toolkit|tools?|skills?|plugins?|agents?|workflows?|modules?)$/;

/** Every name an item answers to: its name, its folder, and the ids it had before. */
export function namesOf(item: Pick<ChoosableItem, "id" | "name" | "aliases">): string[] {
  const old = Array.isArray(item.aliases)
    ? strings(item.aliases)
    : isRecord(item.aliases)
      ? Object.keys(item.aliases)
      : [];
  return [...new Set([item.name, tail(item.id), ...old.map(tail)].map(plain))]
    .map((name) => name.replace(KIND_TAIL, ""))
    .filter((name) => name.length >= 3);
}

const packs = new WeakMap<object, ToolPackManifest>();

/**
 * An item's phrases for the choice: what stands in the braces may be any words ("{folder} me mere bill dhundo"), so a
 * slot is no path, date or number here. Nothing is required: the run itself reads the words and asks for what is missing.
 */
function openPhrases(phrases: string[]): { phrases: string[]; params: ToolParamsSchema } {
  const open = phrases.map((phrase) => phrase.replace(/\{(\w+)\??\}/g, "{said_$1}"));
  const slots = open.flatMap((phrase) => [...phrase.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
  return {
    phrases: open,
    params: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: Object.fromEntries(slots.map((slot) => [slot, { type: "string" }])),
    } as ToolParamsSchema,
  };
}

/** One item of any other kind in the shape the router scores. */
export function choosablePack(item: ChoosableItem): ToolPackManifest {
  const known = packs.get(item);
  if (known) return known;
  const action = (name: string, facts: Record<string, unknown>): ToolActionInfo =>
    ({
      name,
      summary: String(facts["summary"] ?? item.summary ?? item.description ?? ""),
      risk: "safe",
      effectiveRisk: "safe",
      default: "on",
      sensitive: false,
      enabled: item.enabled && facts["enabled"] !== false,
      keywords: strings(facts["keywords"]),
      ...openPhrases(strings(facts["phrases"])),
    }) as unknown as ToolActionInfo;
  const listed: Record<string, unknown>[] = Array.isArray(item.actions)
    ? item.actions.filter(isRecord)
    : isRecord(item.actions)
      ? Object.entries(item.actions).map(([name, value]) => ({
          name,
          ...(isRecord(value) ? value : {}),
        }))
      : [];
  const own = listed.filter((row) => strings(row["phrases"]).length);
  const phrases = strings(item.phrases);
  const pack: ToolPackManifest = {
    id: item.id,
    name: item.name,
    description: item.description,
    category: item.category,
    permissions: item.permissions ?? [],
    // What the run may change is asked by the gate at the call; the choice only says what was meant.
    risk: "safe",
    inputs: item.inputs ?? [],
    enabled: item.enabled,
    keywords: strings(item.keywords),
    ...(item.runnable === false ? { runnable: false } : {}),
    actions: [
      action("run", { phrases, keywords: [...strings(item.keywords), ...strings(item.triggers)] }),
      ...own.map((row) => action(String(row["name"]), row)),
    ],
  };
  packs.set(item, pack);
  return pack;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The item whose name the owner says, with or without the word of its kind. */
export function namedItem(prompt: string, items: readonly ChoosableItem[]): ChoosableItem | null {
  const said = ` ${plain(prompt).replace(/[^\p{L}\p{M}\p{N}+#. ]+/gu, " ")} `;
  const kinds = kindsNamed(prompt);
  let best: { item: ChoosableItem; length: number } | null = null;
  for (const item of items) {
    const kind = kinds.includes(item.tree as CapabilityKindTree);
    const word = CAPABILITY_WORDS[item.tree as CapabilityKindTree]?.one;
    if (!word) continue;
    for (const name of namesOf(item)) {
      if (best && name.length <= best.length) continue;
      // Without the word of its kind only a name of three words or more is a name, and only of one that is on: "find
      // duplicate files" is also just what somebody wants.
      const at = new RegExp(
        kind
          ? `(?<=\\s)${escaped(name)}(?:\\s+(?:wala|wali))?\\s+${word}s?(?=\\s)|(?<=\\s)${word}\\s+${escaped(name)}(?=\\s)`
          : `(?<=\\s)${escaped(name)}(?=\\s)`,
        "u",
      );
      if ((kind || (item.enabled && name.split(" ").length >= 3)) && at.test(said))
        best = { item, length: name.length };
    }
  }
  return best?.item ?? null;
}

/** The narrower kind first, when two fit equally well. */
const EDGE: Record<CapabilityKindTree, number> = {
  tools: 0.06,
  plugins: 0.03,
  skills: 0.02,
  modules: 0.01,
  workflows: 0.01,
  agents: 0,
};

const usable = (item: ChoosableItem): boolean =>
  item.enabled && item.runnable !== false && !item.changedOnDisk && !item.draft;

/** The items that can run, as the router scores them: once per list that was read. */
const pools = new WeakMap<object, ToolPackManifest[]>();
function poolOf(items: readonly ChoosableItem[], others: ChoosableItem[]): ToolPackManifest[] {
  const known = pools.get(items);
  if (known) return known;
  const pool = others.filter(usable).map(choosablePack);
  pools.set(items, pool);
  return pool;
}

/**
 * What the request means, best first, at most one per item. `tools` is the toolkit catalogue, `items` the capability
 * index (or a part of it); items that are off are chosen only when they are named, so the answer can say they are off.
 */
export function chooseCapability(
  prompt: string,
  items: readonly ChoosableItem[],
  tools: ToolPackManifest[] = [],
): CapabilityChoice[] {
  const line = String(prompt ?? "").trim();
  if (!line) return [];
  const banned = notToRun(line);
  const others = items.filter(
    (item) => item.tree !== "tools" && CAPABILITY_TREES.includes(item.tree as CapabilityKindTree),
  );
  const name = namedItem(line, others);
  const named = name && !banned(name) ? name : null;
  const row = (
    item: { id: string; name: string; tree: CapabilityKindTree },
    score: number,
    isNamed: boolean,
    action?: string,
  ): CapabilityChoice => ({
    tree: item.tree,
    id: item.id,
    name: item.name,
    score,
    named: isNamed,
    ...(action && action !== "run" ? { action } : {}),
  });
  const found: (CapabilityChoice & { rank: number })[] = [];
  const add = (choice: CapabilityChoice) =>
    found.push({ ...choice, rank: choice.score + EDGE[choice.tree] });
  // An order that changes something ("delete old.csv") is a toolkit's as much as a question it answers.
  const kit = scoredActions(line, tools)[0] ?? proposeAction(line, tools)?.entry;
  if (kit && kit.score >= MIN_SCORE)
    add(
      row(
        // The catalogue may hold the tools of plugins too.
        { id: kit.tool.id, name: kit.tool.name, tree: treeOf(kit.tool.id) },
        kit.score,
        false,
        kit.action?.name,
      ),
    );
  const byId = new Map(others.map((item) => [item.id, item] as const));
  for (const pick of scoredActions(line, poolOf(items, others))) {
    const item = byId.get(pick.tool.id)!;
    if (item.id === named?.id || banned(item)) continue;
    // One topic word ("inflation", "birthday") is not a request: a sentence of its own is what says so here. Its own
    // kind's router still reads the looser words.
    if ((pick.close ?? 0) < MIN_SCORE) continue;
    add(
      row(
        { id: item.id, name: item.name, tree: item.tree as CapabilityKindTree },
        Math.min(1, pick.score),
        false,
        pick.action?.name,
      ),
    );
  }
  if (named)
    found.push({
      ...row({ id: named.id, name: named.name, tree: named.tree as CapabilityKindTree }, 1, true),
      // Named with the word of its kind it wins outright; without that word a sure toolkit action still goes first.
      rank: kindsNamed(line).includes(named.tree as CapabilityKindTree) ? 2 : 1.02,
    });
  return found.sort((a, b) => b.rank - a.rank).map(({ rank: _rank, ...choice }) => choice);
}

/** What an item that is off must score before it is offered: its own sentence, not a word of its subject. */
const OFFER_SCORE = 0.8;
const offPools = new WeakMap<object, ChoosableItem[]>();

/**
 * The item that is switched off and made for this line, or null. Asked only when nothing that is on took it: a module or a
 * plugin nobody switched on could otherwise never be found by what it does.
 */
export function chooseOff(
  prompt: string,
  items: readonly ChoosableItem[],
): CapabilityChoice | null {
  let off = offPools.get(items);
  if (!off) {
    off = items
      .filter((item) => !item.enabled && item.tree !== "tools")
      .map((item) => ({
        ...item,
        enabled: true,
        phrases: [...strings(item.phrases), ...strings(item.toolPhrases)],
      }))
      .filter(usable);
    offPools.set(items, off);
  }
  const best = chooseCapability(prompt, off)[0];
  return best && best.tree !== "workflows" && (best.named || best.score >= OFFER_SCORE)
    ? best
    : null;
}
