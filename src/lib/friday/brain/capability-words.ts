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

/** One kind is named, by any of its words. */
export const kindSaid = (tree: CapabilityKindTree): RegExp => bounded(SAID[tree], "iu");

/** Any of the six kinds is named. */
export const CAPABILITY_NAME_WORDS = bounded(Object.values(SAID).join("|"), "iu");

/**
 * An order or a question about one part of FRIDAY by its full name alone: "disable Folder look", "Folder look fail kyun
 * hua". Only a first look: the names decide (tool-manager.ts `withKindWord`), so talk about anything else goes on.
 */
export const NAMED_ORDER =
  /^\s*(?:(?:please|friday|can you|could you)[\s,]+)*(?:turn (?:on|off)|switch (?:on|off)|enable|disable|activate|deactivate|run|open|schedule|test|delete|remove|uninstall|roll ?back|why (?:did|is|does|has)|what(?:'s| is| does)|when did)\s|\s(?:(?:ko|ka|ki|ke|wala)\s+)?(?:on|off|band|chalu|shuru|test|delete|remove|hata|hatao|chalao|chala|kholo|khol\s+do|fail|kab\s+chal[ai]|kya\s+kart[ai]|history|versions?|purane\s+version)(?:\s+(?:\S+\s*){0,4})?[?.!।\s]*$|(?:बंद|चालू|चलाओ|खोलो|हटाओ|टेस्ट|फेल|क्या\s+करत[ाी]|इतिहास)/iu;

/** "मासिक बिल वर्कफ़्लो चलाओ", "weather tool chalu karo": one of FRIDAY's own parts is started, never a program. */
export const OWN_PART_START = new RegExp(
  `^\\s*(?:${Object.values(SAID).join("|")})\\s+\\S+|(?<![\\p{L}\\p{M}\\p{N}_])(?:${Object.values(SAID).join("|")})\\s+(?:ko\\s+|को\\s+)?(?:chalu(?!\\S)|shuru(?!\\S)|chalao|chala\\s+do|चालू|शुरू|चलाओ|चला\\s+दो)`,
  "iu",
);

/** "What can you do for my gst work", "gst ke liye kya kya kar sakti ho", "जीएसटी में क्या मदद कर सकती हो". */
const HELP_WITH = [
  /^\s*(?:friday[,\s]+)?(?:what|which\s+things)\s+(?:all\s+)?can\s+you\s+do\s+(?:for|about|with|in)\s+(.{2,80}?)[\s?.!]*$/iu,
  /^\s*(?:friday[,\s]+)?(?:how|what)\s+can\s+you\s+help\s+(?:me\s+)?(?:with|in|about)\s+(.{2,80}?)[\s?.!]*$/iu,
  /^\s*(?:friday[,\s]+)?(.{2,60}?)\s+(?:ke\s+liye|me(?:in)?|ke\s+(?:kaam|baare)\s+me(?:in)?)\s+(?:tum\s+|aap\s+|meri\s+)?kya(?:\s+kya)?\s+(?:madad\s+)?kar\s+(?:sakt[aei]|sakte)\s+ho[\s?.!]*$/iu,
  /^\s*(?:friday[,\s]+)?(.{2,60}?)\s+(?:के\s+लिए|में|के\s+काम\s+में)\s+(?:तुम\s+|आप\s+|मेरी\s+)?क्या(?:\s+क्या)?\s+(?:मदद\s+)?कर\s+सक(?:ती|ते|ता)\s+हो[\s?.!।]*$/iu,
];
/** "What did you do today", "aaj kya kya kiya", "आज तुमने क्या किया": what FRIDAY did, from her own records. */
export const DAY_ASK =
  /^\s*(?:friday[,\s]+)?(?:aaj\s+kya(?:\s+kya)?\s+chala(?:\s+(?:hai|tha))?|आज\s+क्या(?:\s+क्या)?\s+चला(?:\s+है)?|what\s+(?:all\s+)?(?:did|have)\s+you\s+(?:do|done)\s+(?:for\s+me\s+)?today|(?:tumne\s+|aapne\s+|tune\s+)?aaj\s+(?:tumne\s+|aapne\s+)?kya(?:\s+kya)?\s+(?:kaam\s+)?kiya(?:\s+hai)?|(?:तुमने\s+|आपने\s+)?आज\s+(?:तुमने\s+|आपने\s+)?क्या(?:\s+क्या)?\s+(?:काम\s+)?किया(?:\s+है)?)[\s?.!।]*$/iu;

/** "What can you do", "tum mere liye kya kya kar sakti ho", "kitni capabilities hai": asked of all of her at once. */
export const ABLE_ASK =
  /^\s*(?:friday[,\s]+)?(?:what\s+(?:all\s+)?can\s+you\s+do(?:\s+for\s+me)?|(?:(?:tum|aap|tu)\s+)?(?:(?:mere|hamare)\s+liye\s+)?(?:aur\s+)?kya(?:\s+kya)?\s+kar\s+sakt[aei]\s+(?:ho|hai)(?:\s+(?:tum|aap|friday))?|(?:total\s+)?(?:how\s+many|kitni|kitne)\s+(?:capabilities|capability|features?)(?:\s+(?:do\s+you\s+have|are\s+there|hai|hain|total|tumhare\s+paas|tumme|in\s+total|kul))*|(?:(?:तुम|आप)\s+)?(?:(?:मेरे|हमारे)\s+लिए\s+)?क्या(?:\s+क्या)?\s+कर\s+सक(?:ती|ते|ता)\s+(?:हो|हैं)(?:\s+(?:तुम|आप))?)[\s?.!।]*$/iu;
/** "What broke today", "aaj kya fail hua". */
export const BROKE_ASK =
  /^\s*(?:friday[,\s]+)?(?:what(?:\s+all)?\s+(?:broke|failed|did\s+not\s+work|didn'?t\s+work|went\s+wrong)(?:\s+today)?|(?:aaj\s+)?kya(?:\s+kya)?\s+(?:fail|kharab|toot\S*|gadbad)\s+(?:hua|hui|hue|gaya|gayi)(?:\s+(?:hai|aaj))*|(?:आज\s+)?क्या(?:\s+क्या)?\s+(?:फेल|फ़ेल|खराब|ख़राब)\s+हुआ(?:\s+है)?)[\s?.!।]*$/iu;
/** "Kuch bhi band hai kya", "is anything switched off". */
export const OFF_ASK =
  /^\s*(?:friday[,\s]+)?(?:(?:is|are)\s+(?:anything|any\s+of\s+your\s+parts)\s+(?:switched\s+|turned\s+)?off|what(?:\s+all)?\s+is\s+(?:switched\s+|turned\s+)?off|(?:kya\s+)?(?:kuch|koi\s+cheez|kya(?:\s+kya)?)\s+(?:bhi\s+)?(?:band|off)\s+(?:pad[aei]\s+)?(?:hai|hain)(?:\s+kya)?|(?:क्या\s+)?(?:कुछ|क्या(?:\s+क्या)?)\s+(?:भी\s+)?बंद\s+है(?:\s+क्या)?)[\s?.!।]*$/iu;
/** "Where do I see what you did", "show all activity": the place of it. */
export const WHERE_ACTIVITY =
  /^\s*(?:friday[,\s]+)?(?:where\s+(?:do|can)\s+i\s+(?:see|find|check)\s+(?:what\s+(?:you|friday)\s+(?:did|have\s+done|has\s+done|do|does)|(?:your|friday'?s|the|all)\s+(?:activity|history))|(?:show|open)\s+(?:me\s+)?all\s+(?:the\s+|your\s+)?activity|(?:tumne|aapne|friday\s+ne)\s+kya(?:\s+kya)?\s+kiya\s+(?:ye\s+|wo\s+)?(?:kahan|kaha|kidhar)\s+(?:dekhu\S*|dikhega|dikhta\s+hai|milega)|(?:saari|sari|sab)\s+activity\s+(?:dikhao|kholo))[\s?.!।]*$/iu;
/** Asked of all kinds at once: none of them is named, so no kind's own grammar reads it. */
export const asksOfAll = (line: string): boolean =>
  [DAY_ASK, ABLE_ASK, BROKE_ASK, OFF_ASK, WHERE_ACTIVITY].some((pattern) => pattern.test(line));

/** A line that may order one of her own pages open (page-order.ts reads which). */
export const OPENS_PAGE =
  /^\s*(?:(?:please|friday|zara)[\s,]+)*(?:open|show|go\s+to|take\s+me\s+to|switch\s+to|jump\s+to)\s|(?:\s(?:kholo|khol\s*do|open\s+kar\s*(?:o|do)|(?:dikhao|dikha\s*do|par\s+(?:jao|chalo|le\s*chalo)))|\s(?:खोलो|खोल\s*दो|दिखाओ|दिखा\s*दो|पर\s+(?:जाओ|चलो)))[\s.!।]*$|^\s*(?:\S+\s+){1,5}(?:page|section|tab|पेज|सेक्शन|टैब)[\s.!।]*$/iu;

/** "Money Keeper ko mat chalao", "don't run the backup": the owner says what is not to be started. */
export const saysNotTo = (line: string): boolean =>
  /(?:^|[\s,])(?:mat\s+(?:chala|chalu|shuru|run|start|kholo|khol)\S*|(?:chala|chalu|shuru|run|start|khol)\S*(?:\s+kar\S*)?\s+(?:mat|nahi)\b|(?:don'?t|do\s+not|never)\s+(?:run|start|launch|trigger|use))|मत\s+(?:चला|चालू|शुरू|खोल)|(?:चलाना|खोलना)\s+(?:मत|नहीं)/iu.test(
    line,
  );

/** What a line that only switches off, stops or takes away asks for. */
export type OffOrder = { does: "disable" | "stop" | "remove"; object: string };

const OFF_FIRST: [RegExp, OffOrder["does"]][] = [
  [/^(?:turn|switch)(?:ing)?\s+off\s+(.+)$/iu, "disable"],
  [/^(?:turn|switch)\s+(.+?)\s+off$/iu, "disable"],
  [/^(?:disable|deactivate)\s+(.+)$/iu, "disable"],
  [/^(?:stop|halt|cancel|end|kill|abort|quit|close|terminate|pause|shut\s+down)\s+(.+)$/iu, "stop"],
  [/^(?:remove|uninstall|delete|get\s+rid\s+of|take\s+away)\s+(.+)$/iu, "remove"],
  [
    /^(?:band|bandh|off|disable|deactivate|बंद|बन्द|ऑफ|ऑफ़)\s+(?:kar\S*(?:\s+(?:do|dena|dijiye))?|कर\S*(?:\s+(?:दो|देना|दीजिए))?)\s+(.+)$/iu,
    "disable",
  ],
  [/^(?:rok\s*(?:o|do|dena)|रोको|रोक\s*(?:दो|देना))\s+(.+)$/iu, "stop"],
  [/^(?:hatao|hata\s*(?:do|dena)|हटाओ|हटा\s*(?:दो|देना))\s+(.+)$/iu, "remove"],
];
const DO =
  "(?:\\s+(?:kar\\S*(?:\\s+(?:do|dena|dijiye|dijie))?|kijiye|kijie|कर\\S*(?:\\s+(?:दो|देना|दीजिए|दीजिये))?|कीजिए))?";
const OFF_LAST: [RegExp, OffOrder["does"]][] = [
  [
    new RegExp(
      `^(.+?)\\s+(?:(?:ko|को)\\s+)?(?:off|band|bandh|disable|deactivate|बंद|बन्द|ऑफ|ऑफ़|डिसेबल)${DO}$`,
      "iu",
    ),
    "disable",
  ],
  [
    new RegExp(
      `^(.+?)\\s+(?:(?:ko|को)\\s+)?(?:rok\\s*(?:o|do|dena)|रोको|रोक\\s*(?:दो|देना)|(?:stop|cancel|स्टॉप|कैंसल)${DO})$`,
      "iu",
    ),
    "stop",
  ],
  [
    new RegExp(
      `^(.+?)\\s+(?:(?:ko|को)\\s+)?(?:hatao|hata\\s*(?:do|dena)|हटाओ|हटा\\s*(?:दो|देना)|(?:delete|remove|uninstall|डिलीट|रिमूव|अनइंस्टॉल)${DO})$`,
      "iu",
    ),
    "remove",
  ],
];
const ALL_SAID = Object.values(SAID).join("|");

/**
 * "Turn off workflows/saved/meal-week-plan", "Money Keeper band karo", "मासिक बिल हटा दो": an order that switches off,
 * stops or takes away, and what it names. Null for every other line, a question and a refusal among them.
 */
export function offOrder(line: string): OffOrder | null {
  const said = String(line ?? "")
    .replace(/[’]/g, "'")
    .replace(/[\s?.!।,]+$/u, "")
    .replace(
      /^(?:\s*(?:(?:please|pls|plz|friday|फ्राइडे|फ़्राइडे|hey|ok|okay|zara|ज़रा|just|kindly|abhi|अभी|(?:can|could|will|would)\s+you)(?=[\s,])[\s,]*))+/iu,
      "",
    )
    .replace(
      /(?:[\s,]+(?:please|pls|plz|friday|now|right\s+now|for\s+now|abhi|अभी|completely|immediately|turant|तुरंत))+$/iu,
      "",
    )
    .trim();
  if (!said || said.length > 300 || /\n/.test(said)) return null;
  if (
    /^(?:why|is|are|was|were|does|did|do|how|when|what|which|who|where|if|kya|agar|क्या|क्यों|don'?t|never)(?=\s)|(?:^|\s)(?:mat|nahi|nahin|kyun|kyu|kaise|मत|नहीं|क्यों|कैसे)(?=\s|$)/iu.test(
      said,
    )
  )
    return null;
  for (const [pattern, does] of [...OFF_FIRST, ...OFF_LAST]) {
    const object = pattern
      .exec(said)?.[1]
      ?.replace(/^(?:(?:the|my|your|this|that|mera|meri|mere|apna|apni|apne|मेरा|मेरी|मेरे)\s+)+/iu, "")
      .replace(/^["'`“”]+|["'`“”]+$/gu, "")
      .replace(/\s+(?:ko|को)$/iu, "")
      .trim();
    if (object) return { does, object };
  }
  return null;
}

const NOT = "(?:don'?t|do\\s+not|never|please\\s+don'?t)\\s+(?:ever\\s+)?";
const refusals = (clause: string): RegExp[] =>
  [
    `${NOT}(?:turn|switch)\\s+(?!(?:on|off)\\s)(${clause}?)\\s+(?:on|off)(?=\\s|$)`,
    `${NOT}(?:(?:run|start|launch|trigger|use|open|enable|disable|activate|deactivate|stop|cancel|remove|delete|uninstall)(?:ing)?|(?:turn|switch)\\s+(?:on|off))\\s+(${clause})`,
    `(?:^|[,;!?\\n।])\\s*(${clause}?)\\s+(?:(?:ko|को|abhi|अभी|kabhi|कभी)\\s+)*(?:(?:on|off|band|chalu|shuru|enable|disable|stop|run|start|बंद|चालू|शुरू)\\s+)?(?:mat|मत)\\s+(?:chala|chalu|shuru|run|start|khol|kar|band|rok|hata|use|चला|चालू|शुरू|खोल|कर|बंद|रोक|हटा)`,
    `(?:^|[,;!?\\n।])\\s*(${clause}?)\\s+(?:(?:ko|को)\\s+)?(?:chala|chalu|shuru|run|start|khol|चला|चालू|शुरू|खोल)\\S*(?:\\s+(?:kar|कर)\\S*)?\\s+(?:mat|nahi|मत|नहीं)(?=[\\s,;.!?।]|$)`,
  ].map((source) => new RegExp(source, "iu"));
/** The second reads a name that holds a comma ("Math, Units & Currency"). */
const REFUSED = [refusals("[^,;!?\\n।]+"), refusals("[^;!?\\n।]+")];
/** "X mat chalao", "don't run X", "X band mat karo": what the owner says to leave as it is. */
function refusedIn(line: string): string[] {
  const said = String(line ?? "").replace(/’/g, "'");
  if (said.length > 300) return [];
  return REFUSED.flatMap((patterns) => {
    const object = patterns.map((pattern) => pattern.exec(said)?.[1]).find(Boolean);
    return object ? [object] : [];
  });
}
/** The line says not to start what it names so: "Run code safely skill mat chalao" is no order to run it. */
export const refuses = (line: string, target: string): boolean =>
  refusedIn(line)
    .slice(0, 1)
    .some((object) => ` ${oneSpelling(object)} `.includes(` ${oneSpelling(target)} `));
/** "Stop running X", "X chalana band karo", "please X", "my X": X alone. */
const partIn = (object: string): string =>
  object
    .replace(
      /^\s*(?:(?:friday|please|the|my|your|mera|meri|mere|apna|apni|apne|running|using|मेरा|मेरी|मेरे)[\s,]+)+/iu,
      "",
    )
    .replace(/(?:\s+(?:ko|को|chalana|chalane|चलाना|चलाने|now|abhi|yet|please|again|phir))+$/iu, "")
    .replace(/[\s.]+$/u, "")
    .trim();

/** One spelling of an id or a name: "Weekly meal plan", "weekly-meal-plan" and "the weekly meal plan workflow" are one. */
export const oneSpelling = (text: string): string =>
  text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[-_#/\\:.,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const KIND_ROUND = new RegExp(`^(?:(?:${ALL_SAID})\\s+)|(?:\\s+(?:${ALL_SAID}))$`, "giu");
const bareSpelling = (text: string): string =>
  oneSpelling(text.replace(/[-_]+/g, " ").trim().replace(KIND_ROUND, ""));

type NamedPart = { id: string; name?: string; aliases?: unknown };
const oldIds = (aliases: unknown): string[] =>
  (Array.isArray(aliases)
    ? aliases
    : aliases && typeof aliases === "object"
      ? Object.keys(aliases)
      : []
  ).filter((id): id is string => typeof id === "string" && id.includes("/"));

/** Every way one part is named outright: its id and its old ones, with and without their folders, and its name. */
export function namesOfPart(item: NamedPart): Set<string> {
  const ids = [item.id, ...oldIds(item.aliases)];
  return new Set(
    [
      ...ids.map(oneSpelling),
      // "saved/meal-week-plan", "meal-week-plan", "workflows/meal-week-plan"
      ...ids.flatMap((id) => {
        const parts = id.split("/").filter(Boolean);
        return [
          oneSpelling(parts.slice(1).join(" ")),
          oneSpelling(parts.at(-1)!),
          oneSpelling(`${parts[0]} ${parts.at(-1)}`),
        ];
      }),
      ...(item.name ? [oneSpelling(item.name), bareSpelling(item.name)] : []),
    ]
      // "FRIDAY Insight band karo", "My week in review": the word in front may be the call or the owner's own "my".
      .flatMap((name) => [name, name.replace(/^(?:friday|my|the) (?=\S)/, "")])
      .filter(Boolean),
  );
}

/** The name of a toolkit's action that ends something ("stop the radio" is the radio's own). */
export const ENDS_ITSELF = /^(?:stop|cancel|close|end|pause|off|turn_off)(?:_|$)/;

/** The object of an order is this part and nothing else. */
export function isNamedBy(object: string, item: NamedPart): boolean {
  const names = namesOfPart(item);
  return [oneSpelling(object), bareSpelling(object)].some((said) => names.has(said));
}

/** The things an order lists: "Focus block and Money Keeper". The whole comes first: a name may hold an "and". */
export const listedIn = (object: string): string[] => [
  object,
  ...object.split(/\s*,\s*(?:and\s+|aur\s+|और\s+)?|\s+(?:and|aur|और)\s+/iu).filter(Boolean),
];

/**
 * Which parts a line forbids to start: an order to switch off, stop or remove, or to leave alone ("X mat chalao"), never
 * runs the part it names, whatever else its words resemble. Quick for every other line. A name of one word is an everyday word too ("stop the radio"),
 * so for a toolkit the caller decides which of its actions may answer.
 */
export function notToRun(
  line: string,
  { exactly = false }: { exactly?: boolean } = {},
): (item: NamedPart) => boolean {
  const order = offOrder(line);
  const named = order ? [order.object] : refusedIn(line);
  if (!named.length) return () => false;
  const said = [...new Set(named.flatMap((one) => [...listedIn(one), ...listedIn(partIn(one))]))];
  const whole = ` ${oneSpelling(named[0]!)} `;
  return (item) =>
    said.some((object) => isNamedBy(object, item)) ||
    (!exactly &&
      [item.name ?? "", item.id, ...oldIds(item.aliases)]
        .map(oneSpelling)
        .some((name) => name.includes(" ") && whole.includes(` ${name} `)));
}

const NOBODY = /^(?:me|us|you|it|this|that|yourself|mere|mujhe|hamare|मेरे|हमारे)$/iu;
/** The subject the owner asks help with, or "" when the line is another one. */
export function helpSubject(line: string): string {
  for (const pattern of HELP_WITH) {
    const subject = pattern
      .exec(line)?.[1]
      ?.replace(/^(?:my|our|the|mere|meri|mera|apne|मेरे|मेरी|मेरा)\s+/iu, "")
      .trim();
    if (subject) return NOBODY.test(subject) ? "" : subject;
  }
  return "";
}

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
