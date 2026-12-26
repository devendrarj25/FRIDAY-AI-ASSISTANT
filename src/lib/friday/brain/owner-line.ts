/**
 * FRIDAY · the owner's line, in the spelling her grammars read
 *
 * He types fast: "unit converter band kr do", "meri skils dikhao", "konsa tool", "turn of the invoice skill". Every
 * grammar of a section would have to know every one of these, and the ones that did not sent the order on as something
 * else. Here the small words of an order are written once, in one spelling; names, numbers and what he quotes or writes
 * behind a colon stay as they are. Pure, and running it twice changes nothing.
 */

/** Letters left out or swapped in the words an order is made of. No real English word stands on the left. */
const SLIPS: readonly [said: string, meant: string][] = [
  ["kr|krr", "kar"],
  ["kro|krro|karro", "karo"],
  ["krdo|kardo", "kar do"],
  ["krdena|kardena", "kar dena"],
  ["krna", "karna"],
  ["krta", "karta"],
  ["krti", "karti"],
  ["krte", "karte"],
  ["krke|kr ke", "karke"],
  ["krunga", "karunga"],
  ["bna", "bana"],
  ["bnao|bnaao", "banao"],
  ["bnado|banado", "bana do"],
  ["hta", "hata"],
  ["htao", "hatao"],
  ["hatado|htado", "hata do"],
  ["dikhado", "dikha do"],
  ["bta", "bata"],
  ["btao|btaao", "batao"],
  ["btado|batado", "bata do"],
  ["chla", "chala"],
  ["chlao", "chalao"],
  ["chlado|chalado", "chala do"],
  ["khl do|kholdo", "khol do"],
  ["rkh", "rakh"],
  ["rkho", "rakho"],
  ["lgao", "lagao"],
  ["lga", "laga"],
  ["gya", "gaya"],
  ["gyi", "gayi"],
  ["gye", "gaye"],
  ["nhi|nhin|nahii", "nahi"],
  ["mje|mjhe|muje", "mujhe"],
  ["konsa|kon sa|kounsa|kaun saa", "kaunsa"],
  ["konsi|kon si|kounsi", "kaunsi"],
  ["konse|kon se|kounse", "kaunse"],
  ["vo|voh", "wo"],
  ["skils|skilss|skiils|skillz", "skills"],
  ["skil|skiil", "skill"],
  ["agnt|agnet|ajent", "agent"],
  ["agnts|agnets|ajents", "agents"],
  ["plugn|pluggin|pluging|plugine|plug-in", "plugin"],
  ["plugns|pluggins|plugings|plugines|plug-ins", "plugins"],
  ["workflo|worklow|worflow|workfow|wrkflow|workflwo", "workflow"],
  ["workflos|worklows|worflows|workfows|wrkflows|workflwos", "workflows"],
  ["modul|moduel", "module"],
  ["moduls|moduels", "modules"],
  ["automaton|autmation|automtion|automaion", "automation"],
  ["automatons|autmations|automtions|automaions", "automations"],
  ["promt|promtp|prmpt", "prompt"],
  ["promts|prmpts", "prompts"],
  ["colection|collecton|collction", "collection"],
  ["colections|collectons|collctions", "collections"],
  ["projct|porject|prject|projet", "project"],
  ["projcts|porjects|prjects|projets", "projects"],
  ["remindar|remider", "reminder"],
  ["remindars|remiders", "reminders"],
  ["conector|connecter", "connector"],
  ["conectors|connecters", "connectors"],
  ["chanel", "channel"],
  ["chanels", "channels"],
  ["shedule|schdule|schedul", "schedule"],
  ["setings|settngs|settigs|settins", "settings"],
  ["seting|settng|settig", "setting"],
  ["chalu|chaalu|chaloo|challu", "chalu"],
];
const L = "[\\p{L}\\p{M}\\p{N}_]";
const whole = (source: string) => `(?<!${L}|[./\\\\@-])(?:${source})(?!${L}|[./\\\\@-](?=\\S))`;
const TABLE = new Map<string, string>();
for (const [said, meant] of SLIPS)
  for (const one of said.split("|")) if (one !== meant) TABLE.set(one, meant);
const SLIP = new RegExp(
  whole(
    [...TABLE.keys()]
      .sort((a, b) => b.length - a.length)
      .map((one) => one.replace(/ /g, "\\s+"))
      .join("|"),
  ),
  "giu",
);

/** "Switch of the light tool": the second f is missing. "Turn of the century" is no order. */
const OFF_WORD =
  /^(\s*(?:(?:please|friday|pls|plz)[\s,]+)*(?:turn|switch))\s+of\s+(?=(?:the|my|all|it|this|that|every)\b)(?!the\s+(?:century|year|season|screw|tide|month|events?)\b)/iu;
/** "Band pade hai" is "band hai". */
const LIES_OFF = /\b(band|off|on|chalu|kharab)\s+pad[aei]\b/giu;
/** "h" for "hai" at the end of what is asked. */
const HAI = /(?<=[\p{L}\p{M}]\s+)hy?(?=\s*(?:kya\s*)?[?.!।]*\s*$)/iu;

/** Where his own text begins: a quote, or what stands behind a colon. */
const own = (line: string): number => {
  const at = line.search(/["“”‘«`\n]|:(?!\/\/)/u);
  return at < 0 ? line.length : at;
};

/** The line with the slips of its order put right. A long text, code and quoted words come back untouched. */
export function ownerLine(text: string): string {
  const line = String(text ?? "");
  if (!line || line.length > 400) return line;
  const at = own(line);
  const order = line
    .slice(0, at)
    .replace(SLIP, (word) => TABLE.get(word.toLowerCase().replace(/\s+/g, " ")) ?? word)
    .replace(OFF_WORD, "$1 off ")
    .replace(LIES_OFF, "$1");
  return (at === line.length ? order.replace(HAI, "hai") : order) + line.slice(at);
}

/** What FRIDAY keeps under a name, as the owner calls it. */
export const NAMED_KIND =
  "(?:tools?|skills?|plugins?|agents?|workflows?|modules?|automations?|prompts?|packs?|collections?|projects?|rules?|channels?|connectors?|set ?ups?|reminders?|tasks?|टूल|स्किल|प्लगइन|एजेंट|वर्कफ़्लो|वर्कफ्लो|मॉड्यूल|ऑटोमेशन|प्रॉम्प्ट|पैक|कलेक्शन|प्रोजेक्ट|नियम|रूल|रिमाइंडर)";
const DO = "(?:\\s+(?:kar\\s*(?:o|do|dena)|karo|do|करो|कर\\s*दो))?";
const ACT = `(?:(?:band|chalu|shuru|on|off|start|stop|pause|resume|delete|remove|test|run|open|export|copy|update|check|बंद|चालू|शुरू|डिलीट)${DO}|hata\\s*o|hata\\s+do|chala\\s*o|chala\\s+do|khol\\s*o|khol\\s+do|dikha\\s*o|dikha\\s+do|rok\\s*o|rok\\s+do|हटाओ|हटा\\s*दो|चलाओ|चला\\s*दो|खोलो|दिखाओ|रोको)`;
const FIRST = new RegExp(
  `^(${ACT})\\s+((?!(?:kar|karo|do|the|my|a|an|all|it|this|that|please)\\b).{1,80}?\\s*${NAMED_KIND})$`,
  "iu",
);
const LAST = new RegExp(
  `^(${NAMED_KIND})\\s+((?:ko\\s+|ka\\s+|ki\\s+)?(?:${ACT}|(?:version|history|code)s?\\s+(?:dikhao|batao|दिखाओ)))\\s+((?!(?:page|section|tab|please|na|yaar|jo|that|ko|se|me|for|to|from|kar|karo|do|jisme|ki|ke|ka)\\b).{2,60}?)(\\s+(?:wal[aie]|वाल[ाीे]))?$`,
  "iu",
);
const ENGLISH =
  /^(?:open|run|start|stop|pause|resume|delete|remove|test|export|copy|update|check)$/i;

/**
 * The same order with its verb at the end, where a grammar of "X band karo" looks for it: "band kar do business pack",
 * "rule hata do Hindi wala", "project delete karo Ram Nagar ghar". Null when the line is not built that way.
 */
export function verbLast(line: string): string | null {
  const said = line.replace(/[\s.!।]+$/u, "").trim();
  if (said.length > 160 || /["“”:\n]/.test(said)) return null;
  const first = FIRST.exec(said);
  if (first && !ENGLISH.test(first[1]!)) return `${first[2]} ${first[1]}`;
  const last = LAST.exec(said);
  // "Module open karo" names nothing; "run tool now" is English.
  if (last && !ENGLISH.test(last[2]!)) return `${last[3]} ${last[1]} ${last[2]}`;
  return null;
}
