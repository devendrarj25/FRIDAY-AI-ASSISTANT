/**
 * FRIDAY · commands about the rule book
 *
 * "Add a rule: keep mails short", "coding ke liye ek rule banao ki pehle test likho", "नियम 3 बंद करो", "which rules
 * apply to fix this bug": one phrase becomes one `RuleCommand`, or null when it is about other rules (of a game, of GST,
 * of a firewall). A question changes nothing, and neither does a line that says not to. rule-manager.ts carries it out.
 */
import { RULE_APPS } from "./rule-match";
import type { RuleScope, RuleWork } from "./rule-scope";

/** `own`: counted among his own rules ("pehla rule"), never the built-in ones before them. */
export type RuleTarget = { number: number; own?: true } | { words: string };
export type RuleListFilter = "" | "on" | "off" | "waiting" | "mine";

export type RuleCommand =
  | { kind: "list"; filter: RuleListFilter; scope?: RuleScope }
  | { kind: "used" }
  | { kind: "test"; line: string; target?: RuleTarget }
  | { kind: "create"; text: string; scope?: RuleScope; relevant?: boolean }
  | { kind: "create-ask"; scope?: RuleScope }
  | { kind: "describe"; target: RuleTarget }
  | { kind: "enable" | "disable" | "remove" | "approve"; target: RuleTarget }
  | { kind: "disable-all" }
  | { kind: "enable-all" }
  | { kind: "change"; target: RuleTarget; text: string }
  | { kind: "scope"; target: RuleTarget; scope: RuleScope }
  | { kind: "when"; target: RuleTarget; when: "always" | "relevant" }
  | { kind: "move"; target: RuleTarget; to: "first" | "last" | "up" | "down" }
  | { kind: "ready"; scope?: RuleScope }
  | { kind: "take"; name: string }
  | { kind: "open" };

/** The owner's open projects, so "in the project Shop app" finds one. */
export type KnownProjects = readonly { id: string; name: string }[];

const RULE = "(?:rule|rool|niyam|रूल|नियम)";
const RULES = "(?:rules|rule ?books?|rool|niyam(?:on)?|रूल्स|रूल|नियमों|नियम)";
const rx = (source: string) =>
  new RegExp(
    source
      .replace(/RULES/g, RULES)
      .replace(/RULE/g, RULE)
      .replace(/ \?/g, "\\s*")
      .replace(/ /g, "\\s+"),
    "iu",
  );
const LEAD =
  /^(?:(?:please|plz|pls|friday|hey|ok(?:ay)?|suno|zara|kripya|कृपया|सुनो|ज़रा|फ्राइडे|फ़्राइडे|can you|could you|i want you to)[\s,]+)+/iu;

const WORK_NAMES: readonly [RuleWork, RegExp][] = (
  [
    ["coding", "cod(?:e|ing)|programming|कोडिंग|कोड"],
    ["writing", "writing|letters?|likhne|likhai|लिखने|लेखन"],
    ["messages", "e-?mails?|mails?|messages?|whats ?app messages?|ईमेल|मेल|मैसेज|संदेश"],
    ["money", "money|accounts?|accounting|gst|bills?|hisab|paise|paisa|पैसे|पैसों|हिसाब|जीएसटी"],
    ["study", "study|studies|learning|padhai|पढ़ाई|पढाई"],
    ["research", "research|शोध"],
    ["files", "files?|folders?|फ़ाइलों|फाइलों|फ़ाइल|फाइल"],
    ["meetings", "meetings?|calls?|मीटिंग"],
    ["planning", "planning|plans?|योजना"],
    ["design", "design|pictures?|images?|डिज़ाइन|डिजाइन"],
    ["pc", "(?:my |this |the )?(?:pc|computer|laptop)|कंप्यूटर|लैपटॉप"],
    ["spoken", "auto mode|voice|spoken (?:replies|answers)|bolte waqt|आवाज़|ऑटो मोड"],
  ] as const
).map(([key, words]) => [key, new RegExp(`^(?:${words})$`, "iu")]);

const tidy = (text: string) =>
  text
    .trim()
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, "")
    .trim();

/** A place as it is said: a kind of work, an app, a project, or everywhere. Null when it is none of them. */
export function placeSaid(said: string, projects: KnownProjects = []): RuleScope | null {
  const name = tidy(said)
    .replace(/^(?:the|my|mere|मेरे)\s+/iu, "")
    .replace(/[\s.!?।]+$/u, "");
  if (!name) return null;
  if (
    /^(?:everywhere|every ?thing|all(?: work)?|har jagah|sab jagah|sabhi|sab|हर जगह|सब जगह|सब)$/iu.test(
      name,
    )
  )
    return { kind: "everywhere" };
  const work = WORK_NAMES.find(([, words]) => words.test(name));
  if (work) return { kind: "work", work: work[0] };
  const low = name.toLowerCase();
  const app = RULE_APPS.find((row) => row.name.toLowerCase() === low || row.also.includes(low));
  if (app) return { kind: "app", name: app.name };
  const bare = low.replace(/^(?:project|प्रोजेक्ट)\s+/u, "").replace(/\s+(?:project|प्रोजेक्ट)$/u, "");
  const project = projects.find((row) => row.name.toLowerCase() === bare);
  return project ? { kind: "project", id: project.id, name: project.name } : null;
}

/** "In Excel give the formula", "coding ke liye …": the place a rule names at its start. The words stay as they are. */
function placeAtStart(text: string, projects: KnownProjects): RuleScope | null {
  const en =
    /^(?:for|in|while|when)\s+(.{2,60}?)(?:\s*[,:]|\s+(?=always|never|do|don'?t|use|give|write|keep|show|say|make|only)\b)/iu.exec(
      text,
    );
  const hi =
    /^(.{2,60}?)\s+(?:ke\s+liye|ke\s+time|karte\s+(?:waqt|time)|me|mein|के\s+लिए|करते\s+समय|में)(?=[\s,:])/iu.exec(
      text,
    );
  for (const said of [en?.[1], hi?.[1]]) {
    const place = said ? placeSaid(said, projects) : null;
    if (place && place.kind !== "everywhere") return place;
  }
  return null;
}

/** "Pehla rule", "the second rule", "तीसरा नियम". */
const PLACES = [
  "first|1st|pehl[aie]|pahl[aie]|पहल[ाेी]",
  "second|2nd|dusr[aie]|doosr[aie]|दूसर[ाेी]",
  "third|3rd|teesr[aie]|tisr[aie]|तीसर[ाेी]",
  "fourth|4th|chauth[aie]|चौथ[ाेी]",
  "fifth|5th|paanchv[aie]|panchv[aie]|पाँचव[ाेी]ं?|पांचव[ाेी]ं?",
].map((words) => new RegExp(`^(?:${words})$`, "iu"));

/** "3", "no. 3", "number 3", "#3", "pehla", or the words of a rule. */
function targetOf(said: string): RuleTarget | null {
  const text = tidy(said)
    .replace(/^(?:the|my|your|that|this|mera|meri|mere|wo|woh|ye|yeh|मेरा|मेरे|वो|यह|ये)\s+/iu, "")
    .replace(/^(?:about|on|for|with|for the|saying)\s+/iu, "")
    .replace(/\s+(?:wala|wali|waala|vala|ka|ke|ko|वाला|वाले|का|को)$/iu, "")
    .replace(/[\s?.!।]+$/u, "")
    .trim();
  const place = PLACES.findIndex((words) => words.test(text));
  if (place >= 0) return { number: place + 1, own: true };
  const number = /^(?:no\.?|number|num|#|नंबर)?\s*(\d{1,3}|[०-९]{1,3})$/iu.exec(text);
  if (number)
    return {
      number: Number(number[1]!.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x966))),
    };
  return text.length >= 2 ? { words: tidy(text) } : null;
}

/** The rule a line is about, said before or after the word rule ("rule 3", "the emoji rule", "emoji wala niyam"). */
function targetIn(before: string | undefined, after: string | undefined): RuleTarget | null {
  const late = after?.trim() ? targetOf(after) : null;
  if (late) return late;
  return before?.trim() ? targetOf(before) : null;
}

const OFF_EN = "(?:turn|switch) off|disable|deactivate|pause|stop using|stop";
const ON_EN = "(?:turn|switch) on|enable|activate|resume";
const REMOVE_EN = "delete|remove|drop|forget";
const DO = "(?:karo|kar do|kar dijiye|kijiye|kar|करो|कर दो|कीजिए|कर दीजिए|do|दो)?";
const OFF_HI = `(?:band|off|disable|बंद|बन्द|ऑफ) ?${DO}`;
const ON_HI = `(?:(?:wapas|phir se|dobara|वापस|फिर से) )?(?:chalu|shuru|on|enable|wapas chalu|चालू|शुरू|ऑन) ?${DO}`;
const REMOVE_HI = `(?:hatao|hata do|hata|delete|mitao|mita do|हटाओ|हटा दो|मिटाओ|मिटा दो|डिलीट) ?${DO}`;

const NOT =
  /(?:\b(?:don'?t|do not|never)\s+(?:turn|switch|delete|remove|add|make|change|disable|enable)\b|\bmat\s+(?:kar|hata|bana|mita)|मत\s+(?:कर|हटा|बना|मिटा))/iu;
/** "GST rules", "the rules of chess", "firewall rule", "a formatting rule in Excel": rules of something else. */
const OTHER_RULES = rx(
  "(?:gst|tax|traffic|cricket|football|chess|game|grammar|firewall|exam|school|college|visa|railway|bank|rbi|company|office|housing|css|eslint|lint|routing|mail|outlook|inbox|formatting|validation|workflow|plugin|business|trading|golden|thumb|जीएसटी|ट्रैफिक|क्रिकेट|बैंक|स्कूल) RULES|RULES? (?:of|for playing|in (?:cricket|chess|football|outlook|gmail)) |rule (?:of (?:thumb|law|three|thirds)|based)|(?:cricket|chess|gst|traffic|शतरंज|क्रिकेट) (?:ke|ka|के|का) RULES",
);

type Read = (line: string, projects: KnownProjects) => RuleCommand | null;
const match = (
  source: string,
  make: (hit: RegExpExecArray, projects: KnownProjects) => RuleCommand | null,
): Read => {
  const pattern = rx(source);
  return (line, projects) => {
    const hit = pattern.exec(line);
    return hit ? make(hit, projects) : null;
  };
};

const withTarget =
  (kind: "enable" | "disable" | "remove" | "approve" | "describe", before = 1, after = 2) =>
  (hit: RegExpExecArray): RuleCommand | null => {
    const target = targetIn(hit[before], hit[after]);
    return target ? { kind, target } : null;
  };

/** The words of a new rule, with the place they name. */
function created(
  text: string,
  scope: RuleScope | null,
  projects: KnownProjects,
): RuleCommand | null {
  const words = tidy(text).replace(/\s+/g, " ");
  if (!words) return { kind: "create-ask", ...(scope ? { scope } : {}) };
  const place = scope ?? placeAtStart(words, projects);
  return { kind: "create", text: words, ...(place ? { scope: place } : {}) };
}

const PLACE = "(?: (?:only |just |sirf )?(?:for|in|about) (?<place>.{2,60}?))?";
const END = "[\\s?.!।]*$";

/** Read in this order: what only looks first, then what changes one rule, then a new rule. */
const READS: readonly Read[] = [
  // which rules were used
  match(
    `^(?:which|what|kaun(?: ?kaun)? ?(?:sa|si|se)|konse|कौन(?: कौन)? ?(?:सा|सी|से)) RULES? (?:did you (?:use|follow|apply)|were (?:used|applied)|(?:tumne |aapne )?(?:use|follow|apply|istemal|laga(?:ye|ya)|lage) ?(?:kiye|kiya|hue)?|(?:तुमने |आपने )?(?:इस्तेमाल किए|लगाए|लगे|माने))(?: (?:for|in|just|last|on) .{0,40})?${END}`,
    () => ({ kind: "used" }),
  ),
  // which rules would hold for a sentence
  match(
    "^(?:test|try|check) (?:my |the |your )?RULE (?:no\\.? |number |#)?(\\d{1,3}|[०-९]{1,3}) (?:on|with|for|against|par|pe|पर)[: ]\\s*(.+)$",
    (hit) => {
      const target = targetOf(hit[1]!);
      return target ? { kind: "test", line: tidy(hit[2]!), target } : null;
    },
  ),
  match(
    "^(?:test|try|check) (?:my |the |your |all )*RULES (?:on|with|for|against|par|pe|पर)[: ]\\s*(.+)$",
    (hit) => ({ kind: "test", line: tidy(hit[1]!) }),
  ),
  match(
    "^(?:which|what|kaun(?: ?kaun)? ?(?:sa|si|se)|konse|कौन(?: कौन)? ?(?:सा|सी|से)) (?:of (?:my|your) )?RULES? (?:would |will |do |does )?(?:apply|hold|fit|count|lagenge|lagega|lagte hain|लगेंगे|लगेगा|लगते हैं)(?: (?:to|for|on|when i say))?[: ]\\s*(.+)$",
    (hit) => ({ kind: "test", line: tidy(hit[1]!) }),
  ),
  match(
    `^(.+?) (?:par|pe|ke liye|पर|के लिए) (?:kaun(?: ?kaun)? ?(?:sa|si|se)|konse|कौन(?: कौन)? ?(?:सा|सी|से)) RULES? (?:lagenge|lagega|lagte hain|लगेंगे|लगेगा|लगते हैं)${END}`,
    (hit) => ({ kind: "test", line: tidy(hit[1]!) }),
  ),
  // ready made
  match(
    `^(?:(?:show|list|see|give|open)(?: me)?|what are) (?:the |your |all )*(?:ready-? ?made|built-? ?in|suggested|sample) RULES${PLACE}${END}`,
    (hit, projects) => ready(hit, projects),
  ),
  match(
    `^(?:suggest|recommend|propose)(?: me)? (?:some |a few |good |new |useful )*RULES?${PLACE}${END}`,
    (hit, projects) => ready(hit, projects),
  ),
  match(
    `^(?:(?<place>.{2,40}?) (?:ke liye|के लिए) )?(?:kuch |kuchh |कुछ )?(?:achhe |acche |ready-? ?made |अच्छे |तैयार )(?:se )?RULES (?:batao|dikhao|suggest karo|do|बताओ|दिखाओ|सुझाओ|दो)${END}`,
    (hit, projects) => ready(hit, projects),
  ),
  match(
    `^(?:add|take|use|turn on) (?:the |a )?(?:ready-? ?made|built-? ?in|suggested) RULE[: ]\\s*(.+?)${END}`,
    (hit) => ({ kind: "take", name: tidy(hit[1]!) }),
  ),
  match(
    `^(?:ready-? ?made|तैयार) RULE (.+?) (?:add|jod|laga|जोड़|लगा)(?: ?(?:karo|kar do|do|o|ो|ओ| दो))?${END}`,
    (hit) => ({ kind: "take", name: tidy(hit[1]!) }),
  ),
  // open
  match(
    `^(?:open|go to|take me to) (?:my |your |the )*RULES(?: (?:page|tab|section))?${END}`,
    () => ({ kind: "open" }),
  ),
  match(
    `^(?:mer[eia] |apne |मेरे |अपने )?RULES (?:page |tab )?(?:kholo|khol do|खोलो|खोल दो)${END}`,
    () => ({
      kind: "open",
    }),
  ),
  // list
  match(
    `^(?:(?:show|list|read|tell|give)(?: me)?(?: out)? |what are |see )(?:all |of |my |your |own |the )*(?<state>on|active|off|disabled|paused|waiting)? ?RULES${PLACE}${END}`,
    (hit, projects) => listed(hit, projects),
  ),
  match(
    `^(?:what|which|how many) (?<state>on|active|off|disabled|paused|waiting)? ?RULES (?:do (?:you|i) (?:follow|have|obey|go by|use)|are (?:there|you following|(?<now>on|off|active|waiting))|(?:are )?(?:in|on) (?:your|my|the) rule ?book)${PLACE}${END}`,
    (hit, projects) => listed(hit, projects),
  ),
  match(
    `^(?:mer[eia] |apn[eia] |tumhar[eia] |aapk[eia] |saar[eia] |sab |sabhi |मेरे |अपने |तुम्हारे |आपके |सारे |सब |सभी )+(?<state>band|off|chalu|on|बंद|चालू)? ?RULES (?:kya hain?|kya kya hain?|dikhao|dikha do|batao|bata do|sunao|kitne hain?|क्या हैं?|क्या क्या हैं?|दिखाओ|दिखा दो|बताओ|सुनाओ|कितने हैं)${END}`,
    (hit, projects) => listed(hit, projects),
  ),
  match(
    `^(?:tum |aap |तुम |आप )?(?:kaun(?: ?kaun)? ?(?:sa|si|se)|konse|kitne|कौन(?: कौन)? ?(?:से|सा)|कितने) (?<state>band|chalu|बंद|चालू)? ?RULES (?:hain?|follow karti ho|follow karte ho|maanti ho|manti ho|हैं?|मानती हो|फॉलो करती हो)${END}`,
    (hit, projects) => listed(hit, projects),
  ),
  match(
    `^(?:mer[eia] |apn[eia] |my |मेरे |अपने )(?:(?:saar[eia]|sab|sabhi|own) )?RULES(?: (?:list|ki list))?${END}`,
    () => ({ kind: "list", filter: "mine" }),
  ),
  match(
    `^(?:abhi |फ़िलहाल |अभी )?(?:kaun(?: ?kaun)? ?(?:sa|si|se)|konse|kitne|कौन(?: कौन)? ?(?:से|सा)|कितने) (?:RULES|RULE) (?:abhi |filhaal |अभी )?(?:chal rah[aei]|lag rah[aei]|lage(?: hue)?|laagu|on|chalu|चल रहे|लग रहे|लागू|चालू|ऑन) (?:hain?|हैं?)${END}`,
    () => ({ kind: "list", filter: "on" }),
  ),
  match(`^RULES (?:dikhao|dikha do|batao|list|दिखाओ|दिखा दो|बताओ)${END}`, () => ({
    kind: "list",
    filter: "",
  })),
  // one rule: what it says, why
  match(
    `^(?:what (?:does|is|was)|explain|read|show(?: me)?|why (?:is|does|did|was|doesn'?t|didn'?t)) (?:the |my |your )?RULE (?:no\\.? |number |#)?(\\d{1,3})\\b.*$`,
    (hit) => describe(hit[1]),
  ),
  match(
    `^RULE (?:no\\.? |number |#|नंबर )?(\\d{1,3}|[०-९]{1,3}) (?:kya (?:hai|kehta hai|bolta hai)|kyu?n .{0,40}|batao|sunao|dikhao|क्या (?:है|कहता है)|क्यों .{0,40}|बताओ|सुनाओ|दिखाओ)${END}`,
    (hit) => describe(hit[1]),
  ),
  match(
    `^(?:which|what|kaun ?sa|konsa|कौन सा) RULE (?:is|comes|hai|है) ?(?:the )?(?:first|on top|at the top|sabse upar|sabse pehle|सबसे ऊपर|सबसे पहले)${END}|^(?:sabse (?:upar|pehle)|सबसे (?:ऊपर|पहले)) (?:kaun ?sa|konsa|कौन सा) RULE (?:hai|है)${END}`,
    () => describe("1"),
  ),
  match(
    `^(?:are you|do you|did you) (?:following|follow|using|use|keeping|keep) (?:all )?(?:of )?my RULES${END}|^(?:kya )?(?:tum |aap )?mere RULES (?:maan|follow kar) rah[aei] ho${END}`,
    () => ({ kind: "list", filter: "mine" }),
  ),
  // the order
  match(
    `^(?:move|put|bring|take) (?:the |my )?(.*?) ?RULE (.*?) ?(?:to (?:the )?|at (?:the )?)?(top|first|up|higher|bottom|last|down|lower)(?: place)?${END}`,
    (hit) => moved(targetIn(hit[1], hit[2]), hit[3]!),
  ),
  match(
    `^(.*?) ?RULE (?:no\\.? |number |#|नंबर )?(\\d{1,3}|[०-९]{1,3})? ?(?:ko |को )?(sabse upar|sabse pehle|upar|sabse neeche|sabse niche|neeche|niche|सबसे ऊपर|सबसे पहले|ऊपर|सबसे नीचे|नीचे) (?:karo|kar do|rakho|rakh do|lao|करो|कर दो|रखो|रख दो|लाओ)${END}`,
    (hit) => moved(targetIn(hit[1], hit[2]), hit[3]!),
  ),
  // where and when it holds
  match(
    `^(?:make|use|apply|keep|limit|set) (?:the |my )?(.*?) ?RULE (.*?) ?(?:only |just )?(?:for|in|to|when|while)(?: working (?:in|on))? (.{2,60}?)(?: only)?${END}`,
    (hit, projects) => placed(targetIn(hit[1], hit[2]), hit[3]!, projects),
  ),
  match(
    `^(?:make|use|apply|keep|set) (?:the |my )?(.*?) ?RULE (.*?) ?(everywhere|always|only when (?:it is |it'?s )?(?:relevant|needed|it fits))${END}`,
    (hit, projects) => placed(targetIn(hit[1], hit[2]), hit[3]!, projects),
  ),
  match(
    `^(.*?) ?RULE (?:no\\.? |number |#|नंबर )?(\\d{1,3}|[०-९]{1,3})? ?(?:ko |को )?(?:sirf |bas |सिर्फ़ |सिर्फ |बस )(.{2,60}?) (?:ke liye|me|mein|par|के लिए|में|पर)(?: (?:karo|kar do|rakho|lagao|laga do|करो|कर दो|रखो|लगाओ|लगा दो))?${END}`,
    (hit, projects) => placed(targetIn(hit[1], hit[2]), hit[3]!, projects),
  ),
  match(
    `^(.*?) ?RULE (?:no\\.? |number |#|नंबर )?(\\d{1,3}|[०-९]{1,3})? ?(?:ko |को )?(har jagah|sab jagah|hamesha|हर जगह|हमेशा|zarurat par|ज़रूरत पर|जरूरत पर) (?:karo|kar do|lagao|laga do|rakho|करो|कर दो|लगाओ|लगा दो|रखो)${END}`,
    (hit, projects) => placed(targetIn(hit[1], hit[2]), hit[3]!, projects),
  ),
  // new words for a rule
  match(
    "^(?:change|edit|rewrite|update|replace) (?:the |my )?RULE (?:no\\.? |number |#)?(\\d{1,3}) (?:to|with|into|as)[: ]\\s*(.+)$",
    (hit) => changed(hit[1]!, hit[2]!),
  ),
  match(
    `^(?:change|edit|rewrite|update|replace) (?:the |my )?(.+?) RULE (?:to|with|into|as)[: ]\\s*(.+)$`,
    (hit) => changed(hit[1]!, hit[2]!),
  ),
  match(
    "^RULE (?:no\\.? |number |#|नंबर )?(\\d{1,3}|[०-९]{1,3}) (?:ko |को )?(?:badlo|badal do|badal kar|badal ke|change karo|बदलो|बदल दो|बदल कर|बदलकर)\\s*[:,-]?\\s*(.+?)(?: (?:kar do|karo|कर दो|करो))?$",
    (hit) => changed(hit[1]!, hit[2]!),
  ),
  // all of them
  match(
    `^(?:${OFF_EN}) (?:all|every) (?:of |my |the |your )*RULES?${END}|^(?:mere |apne |मेरे |अपने )?(?:saare|sab|sabhi|सारे|सब|सभी) RULES ${OFF_HI}${END}`,
    () => ({ kind: "disable-all" }),
  ),
  match(
    `^(?:${ON_EN}) (?:all|every) (?:of |my |the |your )*RULES?${END}|^(?:mere |apne |मेरे |अपने )?(?:saare|sab|sabhi|सारे|सब|सभी) RULES ${ON_HI}${END}`,
    () => ({ kind: "enable-all" }),
  ),
  // a yes to a rule FRIDAY proposed
  match(
    `^(?:approve|accept|say yes to|allow) (?:the |your |that )?(.*?) ?RULE ?(.*?)${END}`,
    withTarget("approve"),
  ),
  match(
    `^(.*?) ?RULE (.*?) ?(?:ko |को )?(?:approve|manzoor|मंज़ूर|मंजूर) ?${DO}${END}`,
    withTarget("approve"),
  ),
  // on, off, away
  match(`^(?:${OFF_EN}) (?:the |my |your )?(.*?) ?RULE ?(.*?)${END}`, withTarget("disable")),
  match(`^(?:${ON_EN}) (?:the |my |your )?(.*?) ?RULE ?(.*?)${END}`, withTarget("enable")),
  match(`^(?:${REMOVE_EN}) (?:the |my |your )?(.*?) ?RULE ?(.*?)${END}`, withTarget("remove")),
  match(`^(?:turn|switch) (?:the |my |your )?(.*?) ?RULE ?(.*?) off${END}`, withTarget("disable")),
  match(`^(?:turn|switch) (?:the |my |your )?(.*?) ?RULE ?(.*?) on${END}`, withTarget("enable")),
  match(`^(.*?) ?RULE (.*?) ?(?:ko |को )?${OFF_HI}${END}`, withTarget("disable")),
  match(`^(.*?) ?RULE (.*?) ?(?:ko |को )?${ON_HI}${END}`, withTarget("enable")),
  match(`^(.*?) ?RULE (.*?) ?(?:ko |को )?${REMOVE_HI}${END}`, withTarget("remove")),
  // a new one
  match(
    "^(?:add|make|create|write|set|save|note|remember|keep)(?: down| up)?(?: me)? (?:this |a |an |one |new |another |standing )*(?<head>.{2,40}? )?RULE(?: (?:for|in|only for|only in) (?<place>.{2,60}?))?\\s*(?::|,| - |–|—| that | to | saying | ki | कि )\\s*(?<text>.*)$",
    (hit, projects) => fresh(hit, projects),
  ),
  match(
    "^(?:my |a |new |mera |naya |मेरा |नया )*(?:new |naya |नया )RULE\\s*[:,–—-]\\s*(?<text>.+)$",
    (hit, projects) => fresh(hit, projects),
  ),
  match("^RULE\\s*[:–—]\\s*(?<text>.+)$", (hit, projects) => fresh(hit, projects)),
  match("^make it (?:a|your|my) RULE (?:that|to|:)\\s*(?<text>.+)$", (hit, projects) =>
    fresh(hit, projects),
  ),
  match(
    `^(?:add|put|save) (?:this )?(?:to|in|into) (?:your|my|the) (?:RULES)\\s*[:,–—-]\\s*(?<text>.+)$`,
    (hit, projects) => fresh(hit, projects),
  ),
  match(
    `^(?:add|put|save) (?<text>.{8,}?) (?:to|in|into) (?:your|my|the) RULES${END}`,
    (hit, projects) => fresh(hit, projects),
  ),
  match(
    "^(?:(?<place>.{2,60}?) (?:ke liye|me|mein|के लिए|में) )?(?:mere liye |apne liye |मेरे लिए |अपने लिए )?(?:ek |ek naya |naya |ye |yeh |एक |एक नया |नया |ये |यह )*RULE (?:bana(?: ?o| ?do| ?lo| ?dijiye)?|banao|add (?:karo|kar do|kar lo)|jodo|jod do|likh lo|likho|yaad rakho|rakho|set karo|बनाओ|बना दो|बना लो|जोड़ो|जोड़ दो|लिखो|लिख लो|याद रखो|रखो)\\s*(?::|,|-|–|—|ki |ke |कि |के |$)\\s*(?<text>.*)$",
    (hit, projects) => fresh(hit, projects),
  ),
  match(
    `^(?<text>.{8,}?)[,.;।:]?\\s+(?:ye|yeh|is ko|isko|ise|ye ek|yeh ek|ये|यह|इसको|इसे)(?: ek| एक)? RULE (?:banao|bana do|bana lo|add karo|yaad rakho|बनाओ|बना दो|बना लो|याद रखो)${END}`,
    (hit, projects) => fresh(hit, projects),
  ),
  match(
    `^(?<text>.{8,}?)[,.;:]?\\s+(?:and |please )?(?:make|keep|save|add|note|remember) (?:it|this|that)(?: as)? (?:a |my |your )?(?:new |standing )?RULE${END}`,
    (hit, projects) => fresh(hit, projects),
  ),
  match(
    `^(?:add|make|create|write|new) (?:me )?(?:a |an |one |new |another |standing )*RULE${END}`,
    () => ({
      kind: "create-ask",
    }),
  ),
];

function ready(hit: RegExpExecArray, projects: KnownProjects): RuleCommand | null {
  const said = hit.groups?.["place"];
  const scope = said ? placeSaid(said, projects) : null;
  if (said && !scope) return null;
  return { kind: "ready", ...(scope ? { scope } : {}) };
}

function listed(hit: RegExpExecArray, projects: KnownProjects): RuleCommand | null {
  const said = hit.groups?.["place"];
  const scope = said ? placeSaid(said, projects) : null;
  // "What are the rules" in the middle of a talk is about that talk.
  if ((said && !scope) || /^what are (?:the |all )*\S+[\s?.!]*$/i.test(hit[0])) return null;
  const state = (hit.groups?.["state"] ?? hit.groups?.["now"] ?? "").toLowerCase();
  const filter: RuleListFilter = /^(?:on|active|chalu|चालू)$/.test(state)
    ? "on"
    : /^(?:off|disabled|paused|band|बंद)$/.test(state)
      ? "off"
      : state === "waiting"
        ? "waiting"
        : // "My rules" are the ones he wrote; "your rules" are all she follows.
          /\bmy own\b|^(?:show|list|read)(?: me)? my\b|^(?:mer[eia]|मेरे)\s/iu.test(hit[0])
          ? "mine"
          : "";
  return { kind: "list", filter, ...(scope ? { scope } : {}) };
}

function describe(said: string | undefined): RuleCommand | null {
  const target = said ? targetOf(said) : null;
  return target ? { kind: "describe", target } : null;
}

function changed(said: string, text: string): RuleCommand | null {
  const target = targetOf(said);
  const words = tidy(text);
  return target && words ? { kind: "change", target, text: words } : null;
}

function moved(target: RuleTarget | null, said: string): RuleCommand | null {
  if (!target) return null;
  const word = said.toLowerCase();
  const to = /^(?:top|first|sabse upar|sabse pehle|सबसे ऊपर|सबसे पहले)$/u.test(word)
    ? "first"
    : /^(?:bottom|last|sabse n|सबसे न)/u.test(word)
      ? "last"
      : /^(?:up|higher|upar|ऊपर)$/u.test(word)
        ? "up"
        : "down";
  return { kind: "move", target, to };
}

function placed(
  target: RuleTarget | null,
  said: string,
  projects: KnownProjects,
): RuleCommand | null {
  if (!target) return null;
  if (/^(?:always|hamesha|हमेशा)$/iu.test(said)) return { kind: "when", target, when: "always" };
  if (
    /^(?:only when|zarurat|ज़रूरत|जरूरत|(?:it is |it'?s )?(?:relevant|needed)$|it fits$)/iu.test(said)
  )
    return { kind: "when", target, when: "relevant" };
  const scope = placeSaid(said, projects);
  return scope ? { kind: "scope", target, scope } : null;
}

function fresh(hit: RegExpExecArray, projects: KnownProjects): RuleCommand | null {
  const head = (hit.groups?.["head"] ?? "").trim();
  const said = hit.groups?.["place"] ?? head;
  const scope = said ? placeSaid(said, projects) : null;
  // "Add a firewall rule: …", "ek formatting rule banao" are rules of something else.
  if (said && !scope) return null;
  return created(hit.groups?.["text"] ?? "", scope, projects);
}

/** One command out of a line, or null when it is not about the rule book. Pure. */
export function parseRuleCommand(prompt: string, projects: KnownProjects = []): RuleCommand | null {
  const line = prompt.replace(/\s+/g, " ").trim().replace(LEAD, "");
  if (!line || line.length > 1200) return null;
  for (const read of READS) {
    const command = read(line, projects);
    if (!command) continue;
    const makes = command.kind === "create" || command.kind === "change" || command.kind === "test";
    // The words of a new rule may say "never" or name GST; the command before them may not.
    if (!makes && (OTHER_RULES.test(line) || NOT.test(line))) return null;
    if (
      makes &&
      (OTHER_RULES.test(line.split(/[:,]|\bthat\b|\bki\b|कि/u)[0]!) ||
        /^(?:don'?t|do not)\b/iu.test(line))
    )
      return null;
    return command;
  }
  return null;
}
