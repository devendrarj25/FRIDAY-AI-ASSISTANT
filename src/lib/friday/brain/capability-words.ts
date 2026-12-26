/**
 * FRIDAY · the six kinds of capability, in words
 *
 * What each kind is called in an answer, where its page is, and how the owner names it in English, Hinglish and Hindi.
 * Small and free of imports, so the first bundle can ask "does this line speak of a skill, a plugin, an agent …".
 */

export type CapabilityKindTree =
  "tools" | "skills" | "plugins" | "agents" | "workflows" | "modules";

export const CAPABILITY_TREES: readonly CapabilityKindTree[] = [
  "tools",
  "skills",
  "plugins",
  "agents",
  "workflows",
  "modules",
];

export type CapabilityWords = {
  /** "tool" */
  one: string;
  /** "a tool", "an agent" */
  a: string;
  /** "tools" */
  many: string;
  /** "Tools page" */
  page: string;
  /** "/tools" */
  route: string;
};

const words = (one: string, a: string): CapabilityWords => ({
  one,
  a: `${a} ${one}`,
  many: `${one}s`,
  page: `${one[0]!.toUpperCase()}${one.slice(1)}s page`,
  route: `/${one}s`,
});

export const CAPABILITY_WORDS: Record<CapabilityKindTree, CapabilityWords> = {
  tools: words("tool", "a"),
  skills: words("skill", "a"),
  plugins: words("plugin", "a"),
  agents: words("agent", "an"),
  workflows: words("workflow", "a"),
  modules: words("module", "a"),
};

/** The kind of a capability id ("skills/custom/swot" is a skill). A bare name is read as a tool. */
export function treeOf(id: string): CapabilityKindTree {
  const first = String(id ?? "").split("/")[0] as CapabilityKindTree;
  return CAPABILITY_TREES.includes(first) ? first : "tools";
}

/** The page of one capability, opened at that item. */
export const capabilityRoute = (id: string): string =>
  `${CAPABILITY_WORDS[treeOf(id)].route}?item=${encodeURIComponent(id)}`;

/** How each kind is said, in Latin and in Devanagari letters. */
const SAID: Record<CapabilityKindTree, string> = {
  tools: "tools?|toolkits?|टूल्स|टूलों|टूलकिट|टूल|औज़ारों|औजारों|औज़ार|औजार",
  skills: "skills?|स्किल्स|स्किलों|स्किल|स्कील",
  plugins: "plug-?ins?|प्लगइन्स|प्लगइन|प्लग-इन|प्लग इन|प्लगिन्स|प्लगिन",
  agents: "agents?|एजेंट्स|एजेंटों|एजेंट|एजेन्ट|एजंट",
  workflows: "work[- ]?flows?|वर्कफ़्लोज़|वर्कफ़्लो|वर्कफ्लोज|वर्कफ्लो|वर्क फ़्लो|वर्क फ्लो",
  modules: "modules?|मॉड्यूल्स|मॉड्यूल|मोड्यूल|माड्यूल|मॉड्युल",
};

const bounded = (source: string, flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${source})(?![\\p{L}\\p{M}\\p{N}_])`, flags);

/** Any of the six kinds is named. */
export const CAPABILITY_NAME_WORDS = bounded(Object.values(SAID).join("|"), "iu");

/**
 * An order or a question about one part of FRIDAY by its full name alone: "disable Folder look", "Folder look fail kyun
 * hua". Only a first look: the names decide (tool-manager.ts `withKindWord`), so talk about anything else goes on.
 */
export const NAMED_ORDER =
  /^\s*(?:(?:please|friday|can you|could you)[\s,]+)*(?:turn (?:on|off)|switch (?:on|off)|enable|disable|activate|deactivate|run|test|delete|remove|uninstall|roll ?back|why (?:did|is|does|has)|what(?:'s| is| does)|when did)\s|\s(?:(?:ko|ka|ki|ke|wala)\s+)?(?:on|off|band|chalu|shuru|test|delete|remove|hata|hatao|chalao|chala|fail|kab\s+chal[ai]|kya\s+kart[ai]|history|versions?|purane\s+version)(?:\s+(?:\S+\s*){0,4})?[?.!।\s]*$|(?:बंद|चालू|चलाओ|हटाओ|टेस्ट|फेल|क्या\s+करत[ाी]|इतिहास)/iu;

const EACH = CAPABILITY_TREES.map((tree) => ({ tree, said: bounded(SAID[tree], "giu") }));

const HEAD = CAPABILITY_TREES.map((tree) => ({
  tree,
  head: new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])(?:${Object.values(SAID).join("|")})\\s+(?:${SAID[tree]})(?![\\p{L}\\p{M}\\p{N}_])`,
    "iu",
  ),
}));

/** "The math tools skill" is a skill: of two kinds side by side the second is what is meant. */
export const headKind = (line: string): CapabilityKindTree | undefined =>
  HEAD.find(({ head }) => head.test(line))?.tree;

/** The kinds a line names, in the order they are said, each once. */
export function kindsNamed(line: string): CapabilityKindTree[] {
  const text = String(line ?? "");
  return EACH.flatMap(({ tree, said }) => {
    const at = text.search(new RegExp(said.source, "iu"));
    return at < 0 ? [] : [{ tree, at }];
  })
    .sort((a, b) => a.at - b.at)
    .map((row) => row.tree);
}

/**
 * The line with one kind's words written as "tool", so one grammar reads all six; the word tool of the line itself is
 * kept aside. `back` returns the owner's own words to a part of the sentence.
 */
export function asToolLine(
  line: string,
  tree: CapabilityKindTree,
): { text: string; back: (part: string) => string } {
  if (tree === "tools") return { text: line, back: (part) => part };
  const { one, many } = CAPABILITY_WORDS[tree];
  const own = EACH.find((row) => row.tree === tree)!.said;
  const tools = EACH[0]!.said;
  const plural = (word: string) => (/s$/i.test(word) || /(?:्स|ों|ज़|ज)$/u.test(word) ? "s" : "");
  const text = String(line ?? "")
    .replace(tools, (word) => `utensil${plural(word)}`)
    .replace(own, (word) => `tool${plural(word)}`);
  return {
    text,
    back: (part) =>
      part
        .replace(/\btool(s?)\b/gi, (_all, s: string) => (s ? many : one))
        .replace(/\butensil(s?)\b/gi, "tool$1"),
  };
}

/** A name as part of a pattern. */
export const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An answer written about tools, said about another kind. `keep` are names, ids and the owner's own words: they stay
 * as they are ("the Text Toolkit helper skill").
 */
export function reword(
  text: string,
  tree: CapabilityKindTree,
  keep: readonly string[] = [],
): string {
  if (tree === "tools" || !text) return text;
  const { one, a, many, page } = CAPABILITY_WORDS[tree];
  const title = (word: string) => word[0]!.toUpperCase() + word.slice(1);
  const kept: string[] = [];
  const names = [...new Set(keep)]
    .filter((name) => /\btool/i.test(name))
    .sort((x, y) => y.length - x.length);
  let out = text;
  if (names.length)
    out = out.replace(new RegExp(names.map(escaped).join("|"), "g"), (name) => {
      kept.push(name);
      return `⟦${kept.length - 1}⟧`;
    });
  out = out
    .replace(/\bTools page\b/g, page)
    .replace(/\b(a|A)n? tool(?:kit)?\b(?!s)/g, (_all, article: string) =>
      article === "A" ? title(a) : a,
    )
    .replace(/\btool(?:kit)?\(s\)/g, `${one}(s)`)
    .replace(/\btool(?:kit)?s\b/g, many)
    .replace(/\btool(?:kit)?\b/g, one)
    .replace(/\bTool(?:kit)?s\b/g, title(many))
    .replace(/\bTool(?:kit)?\b/g, title(one));
  return out.replace(/⟦(\d+)⟧/g, (_all, at: string) => kept[Number(at)]!);
}
