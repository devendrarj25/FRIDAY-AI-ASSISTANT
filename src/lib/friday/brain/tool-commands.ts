/**
 * FRIDAY · capability commands
 *
 * The one grammar of managing tools, skills, plugins, agents, workflows and modules in chat and voice: a phrase in
 * English, Hinglish or Hindi becomes one `ToolCommand`, or null when it is not about them. `parseToolCommand` reads the
 * word tool; `parseCapabilityCommand` reads any of the six kinds through the same rules. "Skill", "agent" and "module"
 * are everyday words too, so those kinds are read more strictly. tool-manager.ts carries the command out. Reading comes first: a
 * question ("why is the clipboard tool off", "clipboard tool band kyun hai") is only ever answered, never turned into
 * a switch, and a refusal ("don't turn off the shell tool", "shell tool band mat karo") changes nothing. Every
 * command names the word tool (or toolkit, टूल, औज़ार), so ordinary conversation never reaches a change.
 */

import {
  asToolLine,
  CAPABILITY_WORDS,
  headKind,
  kindSaid,
  kindsNamed,
  offOrder,
  refuses,
  type CapabilityKindTree,
} from "./capability-words";

export type ToolListFilter =
  | ""
  | "on"
  | "off"
  | "asks"
  | "safe"
  | "write"
  | "exec"
  | "installed"
  | "setup"
  | "broken"
  | "pinned"
  | "recommended"
  | string;

export type ToolPageSection = "tools" | "create" | "activity" | "runtimes";

export type ToolCommand =
  | { kind: "list"; filter: ToolListFilter }
  | { kind: "describe"; target: string }
  | { kind: "enable" | "disable"; target: string; action?: string; plural?: boolean }
  | { kind: "enable-category" | "disable-category"; category: string }
  | { kind: "enable-all"; scope: "safe" | "all" }
  | { kind: "disable-all" }
  | { kind: "run"; target: string; rest: string }
  | { kind: "create"; goal: string; force?: boolean }
  | { kind: "create-ask" }
  /** How the owner adds a tool of his own: said, nothing is opened. */
  | { kind: "create-help" }
  | { kind: "remove"; target: string }
  /** `soft`: the words may be about the world too, so it is answered only when FRIDAY has one. */
  | { kind: "can-do"; ask: string; explicit: boolean; soft?: boolean }
  | { kind: "health" }
  | { kind: "install-dep"; name: string }
  /** Is it on, why is it off, why did it fail: read only. */
  | { kind: "why"; target: string }
  /** Health, verification, needs and last run of one tool: read only. */
  | { kind: "check"; target: string }
  | { kind: "test"; target: string }
  | { kind: "repair"; target: string }
  | { kind: "repair-all" }
  /** Every missing program of one tool, or of all tools. */
  | { kind: "install-missing"; target?: string }
  | { kind: "install-tool"; target: string }
  | { kind: "import"; url?: string }
  | { kind: "pin" | "unpin"; target: string }
  | { kind: "history"; target?: string; today?: boolean; most?: boolean }
  | { kind: "failed"; today?: boolean }
  | { kind: "unused" }
  | { kind: "edit"; target: string; change: string }
  | { kind: "show-code"; target: string }
  | { kind: "versions"; target: string }
  | { kind: "rollback"; target: string; version?: string }
  | { kind: "export"; target: string }
  | { kind: "duplicate"; target: string; name?: string }
  | { kind: "update"; target: string; checkOnly?: boolean }
  /** Is there something newer for the ones the owner added. */
  | { kind: "update-all" }
  /** Forget its failures, and the built-in version back over a changed copy. */
  | { kind: "reset"; target: string }
  /** Take the last change back; read from the turn before, never from a line alone (brain-engine.ts). */
  | { kind: "undo" }
  /** End what is running: one, or all of this kind. */
  | { kind: "stop"; target?: string }
  /** What it would do, without doing it. */
  | { kind: "preview"; target: string; rest: string }
  /** When a workflow runs by itself; "on demand" ends that. */
  | { kind: "schedule"; target: string; when: string }
  /** What the plugins noticed. */
  | { kind: "insights" }
  | { kind: "forge-status" }
  | { kind: "open"; target?: string; section?: ToolPageSection };

/* ------------------------------------------------------------ one script */

/** A whole Devanagari word (JavaScript's \b does not know the script). */
const word = (source: string) =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${source})(?![\\p{L}\\p{M}])`, "gu");

/** Hindi words of a tool command in Roman letters, so one grammar reads all three ways of speaking. */
const DEVANAGARI: [RegExp, string][] = (
  [
    ["टूल्स|टूलों|औज़ारों|औजारों", "tools"],
    ["टूलकिट", "toolkit"],
    ["टूल|औज़ार|औजार", "tool"],
    ["कौन\\s*कौन\\s*से", "kaun kaun se"],
    ["कौन\\s*से", "kaun se"],
    ["कौन\\s*सा|कौन\\s*सी", "kaunsa"],
    ["कितने|कितनी", "kitne"],
    ["क्या", "kya"],
    ["क्यों|क्यूँ|क्यूं", "kyun"],
    ["कैसे", "kaise"],
    ["कब", "kab"],
    ["चालू", "chalu"],
    ["शुरू|शुरु", "shuru"],
    ["बंद|बन्द", "band"],
    ["ऑन", "on"],
    ["ऑफ़|ऑफ", "off"],
    ["हटा\\s*(?:दो|देना|दीजिए)", "hata do"],
    ["हटाओ", "hatao"],
    ["डिलीट", "delete"],
    ["कर\\s*(?:दो|देना|दीजिए)", "kar do"],
    ["करो|कीजिए|करें", "karo"],
    ["करना", "karna"],
    ["करता", "karta"],
    ["करती", "karti"],
    ["कर", "kar"],
    ["लिस्ट|सूची", "list"],
    ["दिखाओ|दिखाइए", "dikhao"],
    ["दिखा\\s*दो", "dikha do"],
    ["बताओ|बताइए", "batao"],
    ["बता\\s*दो", "bata do"],
    ["बनाओ|बनाइए", "banao"],
    ["बना\\s*दो", "bana do"],
    ["चलाओ", "chalao"],
    ["चला\\s*दो", "chala do"],
    ["खोलो", "kholo"],
    ["खोल\\s*दो", "khol do"],
    ["नया|नई|नए", "naya"],
    ["सारे|सभी|सब", "sab"],
    ["हैं", "hain"],
    ["है", "hai"],
    ["हो", "ho"],
    ["हुआ|हुई", "hua"],
    ["हुए", "hue"],
    ["रहा|रही", "raha"],
    ["रहे", "rahe"],
    ["नहीं", "nahi"],
    ["मत", "mat"],
    ["को", "ko"],
    ["जो", "jo"],
    ["के\\s*लिए", "ke liye"],
    ["का|की", "ka"],
    ["के", "ke"],
    ["में", "me"],
    ["से", "se"],
    ["पास", "paas"],
    ["मेरे|मेरा|मेरी", "mere"],
    ["तुम्हारे|तुम्हारा|आपके|आपका", "tumhare"],
    ["तुम", "tum"],
    ["आप", "aap"],
    ["सकती", "sakti"],
    ["सकते", "sakte"],
    ["सकता", "sakta"],
    ["सुरक्षित", "safe"],
    ["एक", "ek"],
    ["आज", "aaj"],
    ["ठीक|सही", "theek"],
    ["काम", "kaam"],
    ["खराब|ख़राब", "kharab"],
    ["फेल|फ़ेल", "fail"],
    ["टेस्ट", "test"],
    ["चेक|जांच|जाँच", "check"],
    ["रिपेयर", "repair"],
    ["पिन", "pin"],
    ["अनपिन", "unpin"],
    ["इंस्टॉल|इंस्टाल", "install"],
    ["अपडेट", "update"],
    ["एडिट", "edit"],
    ["बदलाव", "badlav"],
    ["बदलो|बदल\\s*दो", "badlo"],
    ["ताकि", "taaki"],
    ["पर", "par"],
    ["ले\\s*(?:जाओ|चलो|आओ)", "le jao"],
    ["लाओ|ला\\s*दो", "lao"],
    ["कोड", "code"],
    ["एक्सपोर्ट", "export"],
    ["कॉपी", "copy"],
    ["वापस", "wapas"],
    ["पुराना|पुराने|पिछले|पिछला", "purana"],
    ["वर्ज़न|वर्जन|वर्शन|वर्ज़न्स|वर्शन्स|संस्करण", "version"],
    ["इस्तेमाल|यूज़|यूज", "use"],
    ["इतिहास|हिस्ट्री", "history"],
    ["तैयार", "ready"],
    ["पेज", "page"],
    ["सेटअप", "setup"],
    ["चाहिए", "chahiye"],
    ["वाला|वाली|वाले", "wala"],
    ["वो|वह|उस", "wo"],
    ["यह|ये|इस", "ye"],
    ["गायब", "missing"],
    // Names of toolkits as they are said.
    ["मौसम", "mausam"],
    ["वेदर", "weather"],
    ["फाइलों|फ़ाइलों|फाइल्स|फ़ाइल्स|फाइलें|फ़ाइलें|फाइल|फ़ाइल", "files"],
    ["क्लिपबोर्ड", "clipboard"],
    ["कैलकुलेटर", "calculator"],
    ["नेटवर्क", "network"],
    ["पीडीएफ", "pdf"],
    ["सीएसवी", "csv"],
    ["ओसीआर", "ocr"],
    ["शेल", "shell"],
    ["टाइमर", "timers"],
    ["रिमाइंडर", "reminders"],
    ["प्रिंटर", "printers"],
    ["डाउनलोड", "downloads"],
    ["ब्राउज़र|ब्राउजर", "browser"],
    ["न्यूज़|न्यूज|खबरें|ख़बरें|खबर|ख़बर|समाचार", "news"],
    ["नोट्स|नोट", "notes"],
    ["टेक्स्ट", "text"],
    ["डेटाबेस|डाटाबेस", "database"],
    ["हिसाब", "hisab"],
    ["अनुवाद", "anuvad"],
    ["इमेज|फोटो|फ़ोटो", "image"],
  ] as [string, string][]
).map(([source, roman]) => [word(source), roman]);

const romanize = (prompt: string): string => {
  let text = String(prompt ?? "").replace(/[’]/g, "'");
  for (const [from, to] of DEVANAGARI) text = text.replace(from, to);
  // "nayi skill", "gunta wali skill": the word before the noun follows its gender, the rules read one form.
  text = text
    .replace(/\bnay[ie]\s+(?=(?:tools?|toolkits?)\b)/gi, "naya ")
    .replace(/\bwali\s+(?=(?:(?:ek|naya|nayi)\s+)*(?:tools?|toolkits?)\b)/gi, "wala ");
  return text.replace(/।/g, ".");
};

/** A command: "please", "friday" and "can you" say nothing about what to do. */
const normalize = (prompt: string): string =>
  romanize(prompt)
    // "turn the shell tool off" is "turn off the shell tool".
    .replace(
      /\b(turn|switch)\s+((?:(?!\b(?:on|off)\b)[^,;.])+?\b(?:tools?|toolkits?))\s+(on|off)\b/gi,
      "$1 $3 $2",
    )
    // Her name says nothing about what to do; the day does ("every friday", "friday ko", "friday se").
    .replace(
      /(?<!\b(?:every|each|on|next|this|last|by|till|until|har|agle|is)\s)\bfriday\b(?!\s+(?:ko|se|tak|evening|morning|night))/gi,
      " ",
    )
    .replace(/\b(?:please|(?:can|could|will|would) you|kindly|zara|na|plz|pls)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:.-]+/, "")
    // "turn on the tool called invoice total" is "turn on the invoice total tool".
    .replace(
      /^((?!create|make|build|write|forge)\w+(?:\s\w+)?)\s+(?:the|my)\s+(tool|toolkit)\s+(?:called|named)\s+(.{2,60}?)([\s.?!]*)$/i,
      "$1 the $3 $2$4",
    )
    .trim();

/** A question about what FRIDAY can do: "can you" is kept. */
const normalizeQuestion = (prompt: string): string =>
  romanize(prompt)
    .replace(/\b(?:please|friday|kindly|zara|plz|pls)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:.-]+/, "")
    .trim();

/* --------------------------------------------------------------- the words */

const TOOL = "(?:tools?|toolkits?)";
const TOOL_WORD = /\b(?:tools?|toolkits?)\b/i;
/** The owner's words for a tool, before the word tool. */
const X = "(?:the\\s+|my\\s+|your\\s+|this\\s+)?(.{2,60}?)";
/** "karo", "kar do", "kardo", "kar dena", "karna", "kijiye" after a Hinglish verb, or nothing. */
const KAR_SAID = "\\s+(?:kar\\s*(?:o|do|dena|dijiye|dijie|na|en|ein)?|kijiye|kijie)";
const KAR = `(?:${KAR_SAID})?`;
const re = (source: string) => new RegExp(source);

/** "can you …", "kya tum … kar sakti ho", "क्या तुम … कर सकती हो": a question about what FRIDAY can do. */
const CAN_DO_EXPLICIT = [
  // "what tool can convert pdf to word", "which tool is best for screen recording", "pdf ke liye kaunsa tool hai"
  /^(?:what|which)\s+tools?\s+(?:can|could|will)\s+(?!you\b|i\b|we\b|they\b|it\b)(.{3,200})$/i,
  /^(?:what|which)\s+tools?\s+(?:is|are)\s+(?:used|good|best|right|there|meant|made)\s+(?:for|to)\s+(.{3,200})$/i,
  /^(.{2,200}?)\s+(?:karne\s+)?ke\s+liye\s+(?:kaun\s*s[aei]|kons[aei]|kaunse|kya)\s+tools?(?:\s+(?:hai|hain|hoon|use\s+kar\w*|chahiye|sahi|theek|thik|best|behtar|badhiya|ach+h?[aei]|rahe?g[aei]|hog[aei]|chalega|chalegi|lagega))*$/i,
  // "kaunsa plugin mail ke liye hai", "konsa tool pdf ko chhota karta hai"
  /^(?:kaun\s*s[aei])\s+tools?\s+(.{2,200}?)\s+(?:karne\s+)?ke\s+liye(?:\s+(?:hai|hain|sahi|theek|best|ach+h?[aei]|rahe?g[aei]|use\s+kar\w*))*$/i,
  /^(?:kaun\s*s[aei])\s+tools?\s+(.{3,200}?\s+(?!chalta|hota|chalti|hoti|karta|milta|milti)\w{2,}t[aei]|.{2,200}?\s+(?!मिलत|होत|चलत)[\p{L}\p{M}]+त[ाीे]|.{3,200}?\s+(?:ko|se|me)\s+.{2,60}?\s+kart[aei]|(?!.*\b(?:kya|kaam|kam\s+kaam)\s+kart).{3,200}?\s+kart[aei]|.{3,200}?\s+kar\s+sakt[aei])\s+(?:hai|hain)$/iu,
  // "skill dikhao jo hisab kitab kare"
  /^(?:koi\s+)?tools?\s+(?:dikhao|batao|dhundo|dhoondo|do)\s+jo\s+(.{3,200})$/i,
  // "downloads saaf karne wala agent", "QR banane wala tool hai kya"
  /^(?!sabse\b)(?:koi\s+)?(.{3,200}?\s+\w+ne)\s+(?:ka|wal[aei])\s+(?:koi\s+)?tools?(?:\s+(?:hai|kya|hai\s+kya|batao|dhundo|kaun\s*s[aei]\s+hai))?$/i,
  // "calendar plugin dhundo", "recommend me skills for a small shop", "which agent works for exam prep"
  /^(?!.*\b(?:banao|bana do)\b)(.{2,80}?)\s+(?:wal[aei]\s+)?tools?\s+(?:dhundo|dhoondo|dhund\s+do|khojo|search\s+karo|find\s+karo)$/i,
  /^(?:recommend|suggest)\s+(?:me\s+)?(?:an?\s+|some\s+|any\s+|good\s+|best\s+|the\s+)*tools?\s+(?:for|to|that)\s+(?:an?\s+|my\s+|the\s+)?(.{2,200})$/i,
  /^(?:what|which)\s+tools?\s+(?:works?|helps?|fits?)\s+(?:best\s+|well\s+|me\s+)?(?:for|with|in|to)\s+(?:my\s+)?(.{2,200})$/i,
  /^(?:do you have|have you got|is there)\s+(?:an?|any)\s+(?:tool|toolkit)s?\s+(?:for|to|that|which|jo)\s+(.{3,200})$/i,
  /^(?:what|which)\s+tools?\s+(?:do\s+you\s+have|have\s+you\s+got|can\s+i\s+use)\s+(?:for|to)\s+(.{3,200})$/i,
  /^(?:koi|kya koi)\s+tool\s+hai\s+(?!kya\b|kharab)(?:jo|for|ke liye)?\s*(.{3,200}?)(?:\s+kar\s*(?:sake|sakta|sakti))?$/i,
  /^(?:find|get|show|give)\s+(?:me\s+)?an?\s+(?:tool|toolkit)\s+(?:for|to|that|which|jo)\s+(.{3,200})$/i,
  // "search my skills for git", "look for a workflow about bills"
  /^(?:search|look\s+through)\s+(?:the\s+|my\s+|your\s+|all\s+)*(?:tools|toolkits)\s+for\s+(.{2,200})$/i,
  /^(?:look|search)\s+for\s+(?:an?\s+|any\s+)?(?:tools?|toolkit)\s+(?:for|to|that|about)\s+(.{2,200})$/i,
  /^(?!.*\b(?:banao|bana do)\b)(.{3,200}?)\s+(?:ka|ke liye|wala)\s+(?:koi\s+)?tool\s+hai(?:\s+kya)?$/i,
  /^kya\s+(?:tum|aap|friday)\s+(.{3,200}?)\s+kar\s+(?:sakti|sakte|sakta)\s+ho$/i,
  /^kya\s+(?:tum|aap)\s+(.{3,200}?)\s+(?:kar\s+)?(?:sakti|sakte)\s+ho$/i,
];
/** "plugin update hai kya", "are there updates for my skills": looks, changes nothing. */
const UPDATE_ASK =
  /^(?:kya\s+)?(?:(?:mere|sab|koi|kisi)\s+)*tools?\s+(?:ka\s+|ke\s+|ki\s+|me\s+)?(?:koi\s+)?(?:naya\s+)?updates?\s+(?:hai|hain|aaya|aaye|available)(?:\s+(?:kya|hai|hain))*$|^(?:are|is)\s+there\s+(?:an?\s+|any\s+)?updates?\s+for\s+(?:my\s+|the\s+|your\s+|any\s+)?tools?$|^(?:check|look)\s+for\s+tools?\s+updates?$/i;
/** "how do I add my own tool", "apna tool kaise banau". */
const CREATE_HELP =
  /^how\s+(?:do|can|could|should|to)\s+(?:i\s+|we\s+)?(?:add|make|create|build|write|import|upload|install)\s+(?:(?:my|our|a|an|own|new|custom|another|tools?\s+of\s+my)\s+)+(?:tools?|toolkits?|own)(?:\s+here)?$|^(?:(?:apna|apne|naya|naye|khud\s+ka|mera)\s+)+tools?\s+(?:kaise|kese)\s+(?:bana|add|daal|dal|upload|import|jod)\w*(?:\s+\w+){0,2}$/i;
const CAN_DO_POLITE = /^(?:can|could|will|would)\s+you\s+(.{3,200})$/i;
const HEALTH_ASK =
  /^(?:is\s+(?:everything|all|anything)\s+(?:ok|okay|fine|alright|all right|working|wrong)\s+with\s+(?:my|your|the)\s+(?:tools?|toolkits?)|(?:are|is)\s+(?:all\s+)?(?:my|your|the|all)?\s*(?:tools?|toolkits?)\s+(?:ok|okay|fine|working|healthy|ready|alright|all right)|(?:check|test)\s+(?:all\s+)?(?:my|your|the|all)?\s*(?:tools?|toolkits?)(?:\s+health)?|(?:tools?|toolkits?)\s+(?:ka\s+|ki\s+)?(?:health|status|haal|halat)(?:\s+(?:check|batao|dikhao|kya hai|kaisa hai))?|(?:my|your|sab|saare|sare|mere)?\s*tools?\s+(?:theek|thik|sahi)\s+(?:hain|hai|chal rahe hain)|(?:kya\s+)?(?:sab|saare|sare|mere|tumhare)\s+tools?\s+(?:theek|thik|sahi|kaam kar rahe)\s*(?:hain|hai)?(?:\s+kya)?|(?:sab|saare|sare|sabhi|mere|apne)?\s*tools?\s+(?:ko\s+)?(?:check|test)\s+kar\s*(?:o|do|dena|na)?)$/i;
const INSTALL_DEP =
  /^(?:install|set up|setup)\s+(?:the\s+)?([\w.+-]{2,40})\s+(?:for|so)\s+(?:my|your|the)\s+tools?(?:\s+can run)?$|^(?:tools?\s+ke\s+liye\s+)([\w.+-]{2,40})\s+install\s+kar\s*(?:o|do|dena)$/i;

/** Words before "tool" that mean every tool, not one of them. */
const EVERY = /^(?:all|every|sab|sabhi|saare|sare|mere|apne|tumhare|my|your|the|these|ye)$/i;
/** Words before "tool" that are part of a question, never of a name. */
const ASKING = /^(?:kaun|kon|kaunsa|konsa|kaunse|konse|kitne|which|what|kya|koi|any|some)\b/i;

const ON_WORDS = /^(?:enable|activate|turn on|switch on|on|chalu|shuru)$/;

/** "the files tool" → "files". */
function cleanTarget(raw: string): string {
  return (
    raw
      .replace(/^(?:(?:the|my|your|this|a|an|ye|yeh|woh|wo|mera|mere|meri|custom)\s+)+/i, "")
      .replace(/\s+(?:tools?|toolkits?)$/i, "")
      // "weather wala tool"
      .replace(/\s+(?:wala|wali|wale)$/i, "")
      .replace(/["'`.!?,]+$/g, "")
      .replace(/^["'`]+/g, "")
      .trim()
  );
}

function cleanAction(raw: string | undefined): string | undefined {
  // "the Text Toolkit tool slug action": the word tool after a name that ends in toolkit is not the action's.
  const value = String(raw ?? "")
    .replace(/\s+action$/i, "")
    .replace(/^(?:(?:the|tool|toolkit)\s+)+/i, "")
    .trim();
  return value ? value : undefined;
}

function cleanGoal(raw: string): string {
  return raw
    .replace(/^["'“`]+|["'”`.!?]+$/g, "")
    .replace(/\s+karne$/i, " kare")
    .trim();
}

const STATE_WORDS: [RegExp, ToolListFilter][] = [
  [
    /\b(?:toot[aei]|broken|not working|aren't working|don't work|kharab|unhealthy|not ok(?:ay)?|kaam nahi\w*|nahi chal\w*)\b/,
    "broken",
  ],
  [/\b(?:setup|set up|missing|not ready|need(?:s)? (?:something|installing|a program))\b/, "setup"],
  [/\b(?:pinned|favou?rites?)\b/, "pinned"],
  [/\b(?:recommend(?:ed)?|suggested|salah)\b/, "recommended"],
];

function filterFrom(lower: string, only?: string): ToolListFilter {
  for (const [pattern, filter] of STATE_WORDS) if (pattern.test(lower)) return filter;
  if (/\b(?:on|enabled|active|chalu)\b/.test(lower) && !/\bturn on\b/.test(lower)) return "on";
  if (/\b(?:off|disabled|band)\b/.test(lower)) return "off";
  if (/\b(?:asks?|ask first|need approval)\b/.test(lower)) return "asks";
  if (/\bsafe\b/.test(lower)) return "safe";
  if (/\bwrite\b/.test(lower)) return "write";
  if (/\bexec\b/.test(lower)) return "exec";
  if (/\b(?:installed|custom|my own|added)\b/.test(lower)) return "installed";
  const fluff =
    /^(?:all|my|your|the|available|built|builtin|these|those|other|kaun|se|kaun se|kaunse|kitne|which|what|many|sab|sabhi|saare|sare|mere|meri|mera|tumhare|tumhari|apne|apni|ye|kuch|koi|tools?|toolkits?)$/;
  if (only) {
    for (const [pattern, filter] of STATE_WORDS) if (pattern.test(only)) return filter;
    if (/^(?:on|enabled|active|chalu)$/.test(only)) return "on";
    if (/^(?:off|disabled|band)$/.test(only)) return "off";
    if (!fluff.test(only)) return only;
  }
  return "";
}

/** A sentence that asks. It is answered or left to the conversation; it never switches, removes or changes. */
const QUESTION =
  /^(?:why|is|are|am|was|were|does|did|do|should|shall|has|have|had|when|how|what|which|who|where|if|kya|agar|kaun|kon|kaunsa|konsa|kaunse|kitne)\b|\b(?:kyun|kyu|kyon|kaise|kab|kya)\b/;
/** A refusal: "don't", "never", "mat", "nahi". */
const REFUSAL = /\b(?:don't|dont|do not|not|never|mat|nahi|nahin)\b/;

/* --------------------------------------------------------------- the parser */

/**
 * Phrase → command, or null. Every command needs the word tool, except a question about what FRIDAY can do; anything
 * that names no real tool is left to the conversation by `manageTools`.
 */
export function parseToolCommand(prompt: string): ToolCommand | null {
  const raw = String(prompt ?? "")
    .replace(/[?.!।]+\s*$/, "")
    .trim();
  if (!raw) return null;
  const asked = /[?？]\s*$/.test(String(prompt ?? ""));
  const roman = normalizeQuestion(raw);
  // "are my tools OK?", "tools theek hain?"
  if (HEALTH_ASK.test(roman)) return { kind: "health" };
  const missing = parseInstall(normalize(raw).toLowerCase());
  if (missing) return missing;
  const dep = INSTALL_DEP.exec(roman);
  if (dep) return { kind: "install-dep", name: (dep[1] ?? dep[2] ?? "").toLowerCase() };
  if (CREATE_HELP.test(roman)) return { kind: "create-help" };
  if (UPDATE_ASK.test(roman)) return { kind: "update-all" };
  for (const pattern of CAN_DO_EXPLICIT) {
    const m = pattern.exec(roman);
    if (!m?.[1]) continue;
    // "kya tum weather tool band kar sakti ho": a polite command, not a question about skills.
    const command = TOOL_WORD.test(m[1]) ? parseWords(`${m[1]} karo`, false) : null;
    if (command) return command;
    // "PDF ko chhota karta hai" is asked as the order is given.
    return {
      kind: "can-do",
      ask: m[1].trim().replace(/\s+kart[aei]$/i, " karo"),
      explicit: true,
    };
  }
  const polite = CAN_DO_POLITE.exec(roman);
  if (polite?.[1]) {
    const command = TOOL_WORD.test(polite[1]) ? parseWords(normalize(prompt), false) : null;
    if (command) return command;
    // "will you …" is a request in its own right; only "can you" also asks about an ability.
    if (
      /^(?:can|could)\b/i.test(roman) &&
      !/^(?:please\s+)?(?:turn|switch|enable|disable|run|list|show|tell)\b/i.test(polite[1])
    )
      return { kind: "can-do", ask: polite[1].trim(), explicit: false };
  }
  return parseWords(normalize(prompt), asked);
}

/** `text` keeps the owner's own letters; `asked` says the line ended in a question mark. */
function parseWords(text: string, asked: boolean): ToolCommand | null {
  if (!text || text.length > 600 || !TOOL_WORD.test(text)) return null;
  const lower = text
    .toLowerCase()
    .replace(/[?!.]+$/, "")
    .trim();
  /** A part of the sentence as the owner typed it (names, paths and code keep their case). */
  const own = (part: string): string => {
    const at = lower.lastIndexOf(part);
    return at >= 0 && text.length >= at + part.length ? text.slice(at, at + part.length) : part;
  };
  return (
    parseCreate(lower, own) ??
    parseRun(lower, own) ??
    parseReading(lower, asked) ??
    (QUESTION.test(lower) ? null : parseChange(lower, own))
  );
}

function parseCreate(line: string, own: (part: string) => string): ToolCommand | null {
  const force = /\b(?:anyway|phir bhi|fir bhi)\b/.test(line);
  const lower = line
    .replace(/^(?:mere\s+liye|hamare\s+liye|for\s+me)[\s,]+/, "")
    .replace(/\s*\b(?:anyway|phir bhi|fir bhi)\b/, "")
    .trim();
  const make = "^(?:create|make|build|write|forge)\\s+(?:me\\s+|us\\s+)?(?:a\\s+|an\\s+)?";
  const kind = "(?:(?:new|custom|small|simple|little)\\s+)*(?:tool|toolkit)";
  if (
    re(`${make}${kind}(?:\\s+for\\s+me)?$`).test(lower) ||
    /^(?:ek\s+)?(?:naya\s+)?tool\s+(?:banao|bana do|banana hai)$/.test(lower)
  )
    return { kind: "create-ask" };
  const m =
    re(`${make}${kind}\\s+(?:for\\s+me\\s+)?(?:that|to|which|for|jo)\\s+(.{3,300})$`).exec(lower) ??
    re(`${make}${kind}\\s*:?\\s*"(.{3,300})"$`).exec(lower) ??
    /^(?:ek\s+)?(?:naya\s+)?tool\s+(?:banao|bana do)\s+(?:jo|jisse|ke liye)\s+(.{3,300})$/.exec(
      lower,
    ) ??
    /^(.{3,300}?)\s+(?:ke liye|ka|ke|wala|wale)\s+(?:ek\s+)?(?:naya\s+)?tool\s+(?:banao|bana do)$/.exec(
      lower,
    ) ??
    /^(?:ek\s+)?naya\s+tool\s+(?:banao|bana do)\s+(.{3,300})$/.exec(lower) ??
    // "i need a tool that adds gst", "mujhe ek tool chahiye jo gst jode"
    re(
      `^i(?:'d)?\\s+(?:need|want|would like|like)\\s+(?:a\\s+|an\\s+)?${kind}\\s+(?:that|to|which|for|jo)\\s+(.{3,300})$`,
    ).exec(lower) ??
    /^(?:mujhe\s+)?(?:ek\s+)?(?:(?:naya|new)\s+)?tool\s+(?:chahiye|banana hai)\s+(?:jo|jisse)\s+(.{3,300})$/.exec(
      lower,
    ) ??
    // "workflow jo invoice folder check kare bana do"
    /^(?:mujhe\s+)?(?:ek\s+)?(?:(?:naya|new)\s+)?tool\s+jo\s+(.{3,300}?)[\s,]+(?:(?:wo|aisa)\s+)?(?:banao|bana\s+do|bana\s+dena|banana\s+hai|chahiye)$/.exec(
      lower,
    );
  if (!m) return null;
  const goal = cleanGoal(own(m[1]!));
  return goal.length >= 3 ? { kind: "create", goal, ...(force ? { force: true } : {}) } : null;
}

function parseRun(lower: string, own: (part: string) => string): ToolCommand | null {
  let m =
    /^(?:run|use|execute)\s+(?:the\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)(?:'s)?(?:\s+([\s\S]*))?$/.exec(
      lower,
    );
  if (!m && !QUESTION.test(lower) && !REFUSAL.test(lower))
    m =
      /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:se\s+|ka\s+)?([\s\S]*?)\s*(?:chalao|chala do|use karo|use kar do|run karo|run kar do)$/.exec(
        lower,
      );
  if (!m) return null;
  const target = cleanTarget(m[1]!);
  const rest = m[2]
    ? own(m[2])
        .trim()
        .replace(/^tool\s+/i, "")
    : "";
  return target ? { kind: "run", target, rest } : null;
}

/** "install missing tools", "install what the ocr tool needs", "ocr tool ke liye jo chahiye install karo". */
function parseInstall(lower: string): ToolCommand | null {
  if (!TOOL_WORD.test(lower) || QUESTION.test(lower) || REFUSAL.test(lower)) return null;
  const all =
    /^install\s+(?:all\s+)?(?:the\s+)?missing\s+(?:tools?|tool\s+(?:programs?|dependencies)|(?:programs?|things|dependencies)\s+for\s+(?:all\s+)?(?:my|your|the)\s+tools)$/.test(
      lower,
    ) ||
    /^install\s+(?:everything|whatever|what)\s+(?:all\s+)?(?:my|your|the)\s+tools\s+(?:need|are missing|require)$/.test(
      lower,
    ) ||
    /^(?:sab\s+|mere\s+)?(?:missing\s+tools?|tools?\s+ke\s+liye\s+jo\s+(?:bhi\s+)?(?:chahiye|missing hai))\s+(?:(?:wo|woh|vo)\s+)?install\s+kar\s*(?:o|do|dena)$/.test(
      lower,
    );
  if (all) return { kind: "install-missing" };
  const m =
    re(
      `^install\\s+(?:everything|whatever|what)\\s+${X}\\s+(?:tool|toolkit)\\s+(?:needs?|requires?|is missing)$`,
    ).exec(lower) ??
    re(
      `^install\\s+(?:the\\s+)?missing\\s+(?:programs?|things|dependencies)\\s+(?:for|of)\\s+${X}\\s+(?:tool|toolkit)$`,
    ).exec(lower) ??
    re(`^set\\s*up\\s+${X}\\s+(?:tool|toolkit)$`).exec(lower) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+ke\s+liye\s+jo\s+(?:bhi\s+)?(?:chahiye|missing hai)\s+(?:(?:wo|woh|vo)\s+)?install\s+kar\s*(?:o|do|dena)$/.exec(
      lower,
    );
  const target = m ? cleanTarget(m[1]!) : "";
  return target ? { kind: "install-missing", target } : null;
}

/** Everything that only reads. Questions stop here. */
function parseReading(lower: string, asked: boolean): ToolCommand | null {
  const today = /\b(?:today|aaj)\b/.test(lower);
  let m: RegExpExecArray | null;

  // "is my new tool ready", "naya tool ban gaya kya"
  if (
    /^(?:is|has)\s+(?:my|the|that)\s+(?:new\s+)?tool\s+(?:been\s+)?(?:ready|done|finished|written|built|made|created)(?:\s+(?:yet|now))?$/.test(
      lower,
    ) ||
    /^(?:what\s+happened\s+to|status\s+of|how\s+is)\s+(?:my|the)\s+new\s+tool(?:\s+(?:going|doing|coming along))?$/.test(
      lower,
    ) ||
    /^(?:my\s+)?new\s+tool\s+status$/.test(lower) ||
    /^(?:kya\s+)?(?:mera\s+|mere\s+|meri\s+)?(?:naya\s+)?tool\s+(?:ready\s+(?:hai|hua|ho gaya)|ban\s+(?:gaya|chuka))(?:\s+(?:hai|kya|hai kya))*$/.test(
      lower,
    )
  )
    return { kind: "forge-status" };

  // unused before history: "which tools did I not use" also says "use"
  if (
    /^(?:show\s+(?:me\s+)?|list\s+)?(?:the\s+|my\s+)?unused\s+tools?(?:\s+(?:dikhao|batao))?$/.test(
      lower,
    ) ||
    /^(?:what|which)\s+tools?\s+(?:did|do|have|has|are|is|am)\s+(?:(?:i|you|we)\s+)?(?:not|never|n't|unused)\b.*$/.test(
      lower,
    ) ||
    /^(?:what|which)\s+tools?\s+(?:haven't|didn't|don't)\s+(?:i|you|we)\b.*\bus(?:e|ed)\b.*$/.test(
      lower,
    ) ||
    /\b(?:kaun|kon)\S*\s+(?:(?:kaun|kon)\s+)?(?:s[aei]\s+)?tools?\s+(?:kabhi\s+)?use\s+(?:nahi|nahin)\b/.test(
      lower,
    )
  ) {
    if (!/\bnot\s+(?:working|ready|ok|okay)\b/.test(lower)) return { kind: "unused" };
  }

  // "which tool failed last", "kaunsa tool fail hua"
  if (
    /^(?:what|which)\s+tools?\s+(?:has\s+|have\s+|is\s+|are\s+|keeps?\s+)?(?:failed|failing|fail)\b.*$/.test(
      lower,
    ) ||
    /\b(?:kaun|kon)\S*\s+(?:(?:kaun|kon)\s+)?(?:s[aei]\s+)?tools?\s+(?:\w+\s+)?fail\b/.test(
      lower,
    ) ||
    /^(?:show\s+(?:me\s+)?|list\s+)?(?:the\s+|my\s+|all\s+)?(?:failed|failing)\s+tools?(?:\s+runs?)?(?:\s+(?:dikhao|batao|today|aaj))*$/.test(
      lower,
    ) ||
    /^(?:what|which)\s+tool\s+runs?\s+failed\b.*$/.test(lower) ||
    /^(?:what|which)\s+tools?\s+(?:has|have)?\s*(?:never|not)\s+worked$/.test(lower)
  )
    return { kind: "failed", ...(today ? { today } : {}) };
  // "why did that tool fail", "ye tool kyun fail hua": the one that failed last, named with its reason.
  if (
    /^why\s+(?:did|does|has|is|was|didn't|isn't|doesn't)\s+(?:that|this|the|the last)\s+tool\s+(?:not\s+)?(?:fail|failed|failing|work|working|run|stop|stopped)\b.*$/.test(
      lower,
    ) ||
    /^(?:ye|yeh|wo|woh|vo|last|pichla)\s+(?:wala\s+)?tool\s+(?:kyun|kyu|kyon)\s+(?:fail|nahi|nahin|band)\b.*$/.test(
      lower,
    )
  )
    return { kind: "failed" };

  // "show tool history", "weather tool history", "what tools did you use today", "most used tools"
  if (
    /^(?:what|which)\s+tools?\s+(?:did|have|has)\s+(?:you|i|we|friday)\s+(?:just\s+|last\s+)?(?:use|used|run|ran)\b.*$/.test(
      lower,
    ) ||
    // "Chalu hai" is a state and "chalega" is the future: neither is what ran.
    /\b(?:kaun|kon)\S*\s+(?:(?:kaun|kon)\s+)?(?:s[aei]\s+)?tools?\s+(?:use|istemal|istemaal|chal(?!u|e[gn]|na\b|\s+rah|t[aei]))\w*\b/.test(
      lower,
    ) ||
    /^(?:show\s+(?:me\s+)?)?(?:aaj\s+(?:ki\s+|ke\s+)?)?(?:the\s+|my\s+|your\s+|mere\s+)?tools?\s+(?:ki\s+|ka\s+|ke\s+)?(?:history|runs|activity|usage)(?:\s+(?:for\s+)?(?:today|aaj|dikhao|batao))*$/.test(
      lower,
    ) ||
    /^(?:show\s+(?:me\s+)?|list\s+)?(?:the\s+|my\s+|your\s+)?(?:recently|recent|last|most)\s+(?:used\s+)?tools?(?:\s+used)?(?:\s+(?:today|dikhao|batao))*$/.test(
      lower,
    )
  )
    return {
      kind: "history",
      ...(today ? { today } : {}),
      ...(/\b(?:most|sabse (?:zyada|jyada))\b/.test(lower) ? { most: true } : {}),
    };
  // "sabse zyada use hone wala tool", "last workflow run ka result kya tha", "what did the last workflow do"
  if (
    /^sabse\s+(?:zyada|jyada)\s+(?:use|chal|istemal)\w*(?:\s+(?:hone|hua|hue|kiya|kiye|kar\w*|jane))*\s*(?:wal[aei]|hue)?\s+tools?(?:\s+(?:kaun\s*s[aei]|kya|hai|hain|batao|dikhao))*$/.test(
      lower,
    )
  )
    return { kind: "history", most: true };
  if (
    /^(?:the\s+|my\s+|mere\s+)?(?:last|latest|pichl[aei]|purana|akhri|aakhri)\s+tool(?:\s+run)?\s+(?:ka\s+|ki\s+)?(?:result|natija|nateeja|output|status|report|kaisa|kya)\b.*$/.test(
      lower,
    ) ||
    /^(?:what|how)\s+(?:did|was|is)\s+(?:the\s+|my\s+)?(?:last|latest)\s+tool(?:\s+run)?\b.*$/.test(
      lower,
    )
  )
    return { kind: "history" };
  m =
    re(
      `^(?:show\\s+(?:me\\s+)?)?${X}\\s+(?:tool|toolkit)(?:'s)?\\s+(?:ka\\s+|ki\\s+)?(?:history|runs|activity|usage|last runs?)(?:\\s+(?:dikhao|batao))?$`,
    ).exec(lower) ??
    re(
      `^(?:show\\s+(?:me\\s+)?)?(?:the\\s+)?(?:history|runs|activity|last\\s+runs?)\\s+of\\s+${X}\\s+(?:tool|toolkit)$`,
    ).exec(lower);
  m ??=
    /^what\s+(?:did|has)\s+(?:the\s+|my\s+|your\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:do|done|run|return|answer)\b.*$/.exec(
      lower,
    );
  // "when did the csv cleaner tool last run", "csv cleaner tool last kab chala"
  m ??=
    /^when\s+(?:did|was)\s+(?:the\s+|my\s+|your\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:last\s+)?(?:run|ran|used|work)\b.*$/.exec(
      lower,
    ) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:(?:last|akhri|aakhri|pichhli)\s+(?:baar\s+|time\s+)?)?kab\s+chal[ai]\b.*$/.exec(
      lower,
    );
  if (m && cleanTarget(m[1]!)) return { kind: "history", target: cleanTarget(m[1]!) };

  // the code and the kept versions of one tool
  m =
    re(
      `^(?:show|view|read|see|open)\\s+(?:me\\s+)?(?:the\\s+)?(?:source\\s+)?(?:code|source)\\s+(?:of|for|in)\\s+${X}\\s+(?:tool|toolkit)$`,
    ).exec(lower) ??
    re(
      `^(?:show|view|read|see)\\s+(?:me\\s+)?${X}\\s+(?:tool|toolkit)(?:'s)?\\s+(?:source\\s+)?(?:code|source)$`,
    ).exec(lower) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:ka|ki)\s+(?:source\s+)?code\s+(?:dikhao|dikha do|batao|dekhna hai)$/.exec(
      lower,
    );
  if (m && cleanTarget(m[1]!)) return { kind: "show-code", target: cleanTarget(m[1]!) };
  m =
    re(
      `^(?:(?:show|list|what)\\s+(?:me\\s+)?(?:are\\s+)?)?(?:the\\s+)?(?:old\\s+|kept\\s+|previous\\s+)?versions\\s+(?:of|for)\\s+${X}\\s+(?:tool|toolkit)$`,
    ).exec(lower) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:ke|ka)\s+(?:purane\s+|purana\s+|sab\s+)?versions?\s+(?:dikhao|batao)$/.exec(
      lower,
    );
  if (m && cleanTarget(m[1]!)) return { kind: "versions", target: cleanTarget(m[1]!) };

  // "is there an update for the csv cleaner tool"
  m =
    re(
      `^(?:is\\s+there\\s+an?\\s+update|check\\s+(?:for\\s+)?(?:an?\\s+)?updates?)\\s+(?:for|of|to)\\s+${X}\\s+(?:tool|toolkit)$`,
    ).exec(lower) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:ka|me)\s+(?:koi\s+)?(?:naya\s+)?update\s+(?:hai|aaya)(?:\s+(?:kya|hai))*$/.exec(
      lower,
    );
  if (m && cleanTarget(m[1]!))
    return { kind: "update", target: cleanTarget(m[1]!), checkOnly: true };

  // the state of one tool
  const named = (target: string): string => {
    const name = cleanTarget(target);
    return !name || EVERY.test(name) || ASKING.test(name) ? "" : name;
  };
  m =
    re(
      `^what\\s+(?:does|do|did)\\s+${X}\\s+(?:tool|toolkit)\\s+(?:need|require|miss)s?\\b.*$`,
    ).exec(lower) ??
    re(
      `^(?:check|inspect|diagnose|examine)\\s+${X}\\s+(?:tool|toolkit)(?:'s)?(?:\\s+(?:health|status|condition))?$`,
    ).exec(lower) ??
    re(`^(?:status|health|condition)\\s+of\\s+${X}\\s+(?:tool|toolkit)$`).exec(lower) ??
    re(
      `^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:k[oai]\\s+)?(?:check|jaanch|janch)\\s+kar\\s*(?:o|do|dena|na)?$`,
    ).exec(lower) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:ka\s+|ki\s+)?(?:health|status|haal|halat)(?:\s+(?:dikhao|batao|kya hai|kaisa hai))?$/.exec(
      lower,
    ) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:ko|ke liye|ka)\s+kya\s+(?:kya\s+)?(?:chahiye|install)\b.*$/.exec(
      lower,
    );
  if (m && named(m[1]!)) return { kind: "check", target: named(m[1]!) };
  const aux =
    "(?:(?:is|are|was|were|did|does|do|has|have|can't|won't|isn't|doesn't|didn't|cannot)\\s+)?";
  m =
    re(
      `^what(?:'s|\\s+is|\\s+went|\\s+was)\\s+wrong\\s+with\\s+${X}\\s+(?:tool|toolkit)\\b.*$`,
    ).exec(lower) ??
    re(`^(?:why|how\\s+come)\\s+${aux}${X}\\s+(?:tool|toolkit)\\b.*$`).exec(lower) ??
    re(
      `^(?:is|are|was|were)\\s+${X}\\s+${TOOL}\\s+(?:switched\\s+|turned\\s+|still\\s+|not\\s+)*(?:on|off|enabled|disabled|active|working|broken|ready|ok|okay|fine|available|paused|failing|down)\\b.*$`,
    ).exec(lower) ??
    re(
      `^(?:does|did|has|do)\\s+${X}\\s+(?:tool|toolkit)\\s+(?:not\\s+|ever\\s+|still\\s+)*(?:work|run|fail|failed|exist|ask)\\b.*$`,
    ).exec(lower) ??
    /^(?:kya\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:abhi\s+|ab\s+)?(?:kyun|kyu|kyon)\b.*$/.exec(
      lower,
    ) ??
    /^(?:kyun|kyu|kyon)\s+(.{2,60}?)\s+(?:tool|toolkit)\b.*$/.exec(lower) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+ne\s+.*\b(?:fail|kyun|kyu|kyon)\b.*$/.exec(lower) ??
    /^(?:kya\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:abhi\s+|ab\s+|sahi\s+se\s+)?(?:on|off|chalu|band|theek|thik|sahi|kharab|kaam|ready|fail|chal)\b.*\b(?:hai|hain|hua|hui|raha|rahi|rahe|gaya|gayi|kya|kyun|kyu|kyon)\b.*$/.exec(
      lower,
    ) ??
    (asked || lower.startsWith("kya ")
      ? /^(?:kya\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:on|off|chalu|band|enabled|disabled|broken|ok|okay|ready)$/.exec(
          lower,
        )
      : null);
  if (m && named(m[1]!)) return { kind: "why", target: named(m[1]!) };

  // describe: what it does, what it may do, whether it is safe
  m =
    /^what\s+(?:all\s+)?(?:can|does|will)\s+(?:the\s+|your\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:do|handle|support)(?:\s+for\s+me)?$/.exec(
      lower,
    ) ??
    /^(?:what|which)\s+(?:permissions?|actions?|access|rights)\s+(?:does|do|has|did)\s+(?:the\s+|your\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)(?:\s+(?:have|need|use|get))?$/.exec(
      lower,
    ) ??
    /^is\s+(?:the\s+|your\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:safe|dangerous|risky)(?:\s+to\s+use)?$/.exec(
      lower,
    ) ??
    /^(?:kya\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:se\s+)?(?:safe\s+hai|(?:kya\s+)?kya\s+(?:kar\s*(?:sakt[aei]|t[aei])\s+hai|kar\s+sakte\s+hain|ho(?:ta|\s+sakta)\s+hai|kaam\s+kart[aei]\s+hai))$/.exec(
      lower,
    ) ??
    /^what(?:'s|\s+is)\s+the\s+(?:use|point|purpose|job|work)\s+of\s+(?:the\s+|your\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)$/.exec(
      lower,
    ) ??
    /^what(?:'s|\s+is)\s+(?:the\s+|your\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+(?:for|good\s+for|used\s+for)$/.exec(
      lower,
    ) ??
    /^(?:what does|what is|tell me about|explain|describe|details of|info on|how (?:do|can) i use|how to use)\s+(?:the\s+|your\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)(?:\s+do)?$/.exec(
      lower,
    ) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:kya kart[aei] (?:hai|hain)|kya hai|ke (?:bare|baare) (?:mein|me) (?:batao|bata do|kuch batao)|batao|(?:kis|kya)\s+(?:kaam|kam)\s+(?:ka|ki|ke|me|aata|aati|aate|karta|karti)(?:\s+(?:hai|hain|aata hai|aati hai))?|(?:kaise|kab)\s+use\s+(?:kar\w*|hota|hoti)(?:\s+hai)?)$/.exec(
      lower,
    ) ??
    // "Will that agent delete my files": what it may change, never an order to do it.
    /^kya\s+(?:ye\s+|wo\s+)?(.{2,60}?)\s+(?:tool|toolkit)\s+.{2,80}?\s+(?:\w+eg[aei]|\w+\s+deg[aei]|sakt[aei])(?:\s+hai)?$/.exec(
      lower,
    ) ??
    re(
      `^(?:will|would|could|can)\\s+${X}\\s+(?:tool|toolkit)\\s+(?:delete|change|remove|send|read|see|open|write|touch|move)\\b.*$`,
    ).exec(lower);
  if (m && named(m[1]!)) return { kind: "describe", target: named(m[1]!) };

  return parseList(lower);
}

function parseList(lower: string): ToolCommand | null {
  if (
    /^(?:which|what)\s+tools?\s+(?:did|have|do|are)\s+(?:i|we|you)\s+(?:have\s+)?pin(?:ned)?$|\btools?\s+pin\s+(?:kiye|kiya|kar\s+rakhe|hai|hain)\b/.test(
      lower,
    )
  )
    return { kind: "list", filter: "pinned" };
  // "what tools did I add", "maine kaun se tools banaye", "my own tools dikhao"
  if (
    /^(?:which|what|list|show)\s+(?:me\s+)?(?:the\s+|all\s+)?tools?\s+(?:that\s+)?(?:did|have|had)?\s*i\s+(?:have\s+|'ve\s+)?(?:add|added|make|made|create|created|import|imported|upload|uploaded|write|written|install)$|^(?:list|show|which are|what are)\s+(?:me\s+)?my\s+(?:own|custom|added)\s+tools$|^(?:mere|apne|maine|mene)\s+(?:khud\s+(?:ke\s+)?)?(?:banaye|banayi|add\s+kiye|daale|dale)\s+(?:hue\s+|hui\s+|gaye\s+)?tools?(?:\s+(?:dikhao|batao|dikha\s+do|bata\s+do|kaun\s*s[aei]|kaunse|hai|hain))*$|\btools?\s+(?:maine|mene)\s+(?:banaye|add|daale|dale|upload|import)\b|\b(?:maine|mene)\b.*\btools?\s+(?:banaye|add|daale|dale|upload|import)\b/.test(
      lower,
    )
  )
    return { kind: "list", filter: "installed" };
  // "which plugins are recommended", "recommended workflows kaunse hain", "which plugins do you recommend",
  // "what plugins should i turn on"
  if (
    /^(?:what|which)\s+tools?\s+(?:are\s+(?:recommended|suggested)|(?:do|would)\s+you\s+(?:recommend|suggest)|should\s+i\s+(?:use|turn\s+on|enable|switch\s+on|start\s+with))(?:\s+(?:first|now|here|to\s+start(?:\s+with)?))*$|^(?:(?:list|show)\s+(?:me\s+)?)?(?:the\s+|your\s+)?recommended\s+tools?(?:\s+(?:dikhao|batao|kaun\s*s[aei]|kaunse|kaunsi|kya|hai|hain|list))*$|\bkaun\s*s[aei]\s+tools?\s+(?:chalu|on|use)\s+kar(?:u|un|na|ni|ne)?\b[\w\s]{0,20}$/.test(
      lower,
    )
  )
    return { kind: "list", filter: "recommended" };
  let m = lower.match(
    /^(?:list|show|display|give me|show me|tell me)\s+(?:me\s+)?(?:all\s+|my\s+|your\s+|the\s+|installed\s+|available\s+)*(?:([\w-]+)\s+)?(?:tools|toolkits)((?:\s+(?:that|which|jo)\s+(?:are|is|hain|need|needs)|\s+you\s+(?:have|can use)|\s+needing)?(?:\s+(?:on|off|enabled|disabled|active|installed|available|asking|ask first|list|hain|setup|set up|broken|missing|not working|pinned))*)$/,
  );
  if (m) return { kind: "list", filter: filterFrom(`${m[1] ?? ""} ${m[2] ?? ""}`, m[1]) };
  m = lower.match(
    /^(?:what|which)\s+(?:([\w-]+)\s+)?(?:tools|toolkits)\s+(?:are|aren't|need|needs|don't|do not|have)\s+((?:not\s+|a\s+|still\s+)*(?:set\s?up|missing|broken|working|work|ready|pinned|ok|okay|something\s+(?:installed|missing)|installing))\b.*$/,
  );
  if (m) {
    const filter = filterFrom(lower.replace(/^.*?(?:tools|toolkits)\s+/, ""), m[1]);
    // "which tools are working": the ones that are not broken are the ones that are on.
    if (filter) return { kind: "list", filter };
    if (/\b(?:working|ready|ok|okay)$/.test(lower)) return { kind: "health" };
  }
  m = lower.match(
    /\b(?:what|which)\s+(?:([\w-]+)\s+)?(?:tools|toolkits)\s+(?:do you have|are (?:there|installed|on|off|enabled|disabled|available|active)|can you use|have you got|you have|do i have|have i got|i have)\b/,
  );
  if (m) return { kind: "list", filter: filterFrom(lower.replace(/^.*?tools/, ""), m[1]) };
  m = lower.match(
    /^(?:which|what)\s+(?:(?:one|ones|all)\s+)?of\s+(?:my|your|the|these)\s+(?:tools|toolkits)\s+(?:are|is|need|needs)\s+(.{2,40})$/,
  );
  if (m) {
    const filter = filterFrom(m[1]!);
    if (filter) return { kind: "list", filter };
  }
  m = lower.match(/\bhow many (?:([\w-]+)\s+)?(?:tools|toolkits)\b/);
  if (m) return { kind: "list", filter: filterFrom(lower.replace(/^.*?tools/, ""), m[1]) };
  m = lower.match(/\bkitn[ei]\s+(?:([\w-]+)\s+)?tools?\b(.*)$/);
  if (m) return { kind: "list", filter: filterFrom(m[2] ?? "", m[1]) };
  m = lower.match(/\b(?:kaun|kon)\s*(?:(?:kaun|kon)\s*)?s[aei]\s+(?:([\w-]+)\s+)?tools?\b(.*)$/);
  if (m) return { kind: "list", filter: filterFrom(m[2] ?? "", m[1]) };
  m = lower.match(
    /^(?:mujhe\s+)?(?:apne\s+|mere\s+|tumhare\s+)?(?:([\w-]+)\s+)?tools?\s+(?:ki\s+)?(?:list\s+)?(?:dikhao|batao|dikha do|bata do|dikhana)$/,
  );
  if (m) return { kind: "list", filter: filterFrom("", m[1]) };
  if (
    /^(?:the\s+|my\s+)?tools\s+(?:that|which)\s+(?:are|need|needs)\s+\S+(?:\s\S+)?$/.test(lower)
  ) {
    const filter = filterFrom(lower.replace(/^.*?\b(?:that|which)\s+/, ""));
    if (filter) return { kind: "list", filter };
  }
  // "aapki skills kya hain", "tools kaun kaun se hain"
  m =
    /^(?:tumhare|tumhari|aapke|aapki|mere|meri)\s+(?:paas\s+)?tools?\s+(?:kya(?:\s+kya)?|kaun(?:\s+kaun)?\s*s[aei]|kaunse|kaunsi|bata\w*)(?:\s+(?:hai|hain))?$/.exec(
      lower,
    ) ?? /^tools?\s+(?:kaun(?:\s+kaun)?\s*s[aei]|kaunse|kaunsi)\s+(?:hai|hain)$/.exec(lower);
  if (m) return { kind: "list", filter: "" };
  if (
    /^(?:what\s+are\s+(?:all\s+)?)?(?:your|my)\s+tools(?:\s+list)?$|^(?:(?:all|mere|meri|sab|sabhi|saare|sare)\s+)*tools?\s+(?:k[aei]\s+)?list(?:\s+(?:dikhao|dikha\s+do|batao|do))?$/.test(
      lower,
    )
  )
    return { kind: "list", filter: "" };
  // "plugins kitne on hai", "agents kaun kaun se band hain", "koi plugin kharab hai kya"
  m =
    /^(?:mere\s+|tumhare\s+|aapke\s+)?tools?\s+(?:kitn[aei]|kaun(?:\s+kaun)?\s*s[aei]|kaunse|kaunsi)\s+(.{2,30}?)\s+(?:hai|hain)$/.exec(
      lower,
    ) ??
    /^(?:kya\s+)?(?:koi|kuch|any)\s+(?:bhi\s+)?tools?\s+(.{2,30}?)(?:\s+(?:hai|hain|hua|hue|gaya|pada|kya))+$/.exec(
      lower,
    ) ??
    /^(?:is|are)\s+any\s+(?:of\s+(?:my|your|the)\s+)?tools?\s+(.{2,30})$/.exec(lower);
  if (m && filterFrom(m[1]!)) return { kind: "list", filter: filterFrom(m[1]!) };
  return null;
}

/** Everything that changes something, or opens something. Questions and refusals never get here. */
function parseChange(line: string, own: (part: string) => string): ToolCommand | null {
  let m: RegExpExecArray | null;
  const target = (raw: string | undefined) => {
    const name = cleanTarget(raw ?? "");
    return EVERY.test(name) ? "" : name;
  };

  // fix my tools; fix the weather tool; weather tool theek karo
  if (
    /^(?:fix|repair|heal)\s+(?:all\s+)?(?:the\s+|my\s+|your\s+)?(?:broken\s+|failing\s+)?tools$/.test(
      line,
    ) ||
    re(
      `^(?:(?:sab|saare|sare|sabhi|mere|kharab)\\s+){0,3}tools?\\s+(?:ko\\s+)?(?:theek|thik|sahi|fix|repair)${KAR}$`,
    ).test(line)
  )
    return { kind: "repair-all" };

  // edit an added tool: "change my csv cleaner tool to keep the header", "csv tool me tab support add karo"
  m =
    re(
      `^(?:edit|change|modify|improve|update|fix|make)\\s+(?:the\\s+|my\\s+)(.{2,60}?)\\s+(?:tool|toolkit)\\s*(?:to|so that|so it|and|:)\\s+(.{3,300})$`,
    ).exec(line) ??
    re(
      `^(?:edit|change|modify|improve)\\s+(.{2,60}?)\\s+(?:tool|toolkit)\\s*(?:to|so that|so it|:)\\s+(.{3,300})$`,
    ).exec(line) ??
    re(`^make\\s+(?:the\\s+|my\\s+)(.{2,60}?)\\s+(?:tool|toolkit)\\s+(.{3,300})$`).exec(line) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:(?:ko|me|mein)\s+)?(?:badlo|(?:badlav|change|edit|update)\s+kar\s*(?:o|do|dena))\s*,?\s+(?:ki|ka|taaki|taki|jisse|:)\s*(.{3,300})$/.exec(
      line,
    );
  if (m && target(m[1]))
    return { kind: "edit", target: target(m[1]), change: cleanGoal(own(m[2]!)) };
  m =
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:me|mein|mei)\s+(.{3,200}?\s+(?:add|jodo|jod do|badlo|change|hatao|hata do|theek)(?:\s+kar\s*(?:o|do|dena)?)?)$/.exec(
      line,
    );
  if (m && target(m[1]))
    return { kind: "edit", target: target(m[1]), change: cleanGoal(own(m[2]!)) };
  m =
    re(`^rename\\s+${X}\\s+(?:tool|toolkit)\\s+(?:to|as)\\s+(.{2,60})$`).exec(line) ??
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+ka\s+naam\s+(.{2,60}?)\s+(?:kar\s*(?:o|do|dena)|rakho|rakh do)$/.exec(
      line,
    );
  if (m && target(m[1]))
    return {
      kind: "edit",
      target: target(m[1]),
      change: `rename it to ${cleanGoal(own(m[2]!))}`,
    };
  m =
    re(`^(?:edit|change|modify|improve|rename)\\s+${X}\\s+(?:tool|toolkit)$`).exec(line) ??
    re(
      `^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:(?:ko|me|mein)\\s+)?(?:badlo|(?:edit|change|modify|badlav)${KAR_SAID})$`,
    ).exec(line);
  if (m && target(m[1])) return { kind: "edit", target: target(m[1]), change: "" };

  m =
    re(`^(?:fix|repair|heal)\\s+${X}\\s+(?:tool|toolkit)$`).exec(line) ??
    re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?(?:theek|thik|sahi|fix|repair)${KAR}$`).exec(
      line,
    );
  if (m && target(m[1])) return { kind: "repair", target: target(m[1]) };

  m =
    re(`^(?:re-?)?(?:test|verify|retry)\\s+${X}\\s+(?:tool|toolkit)(?:\\s+again)?$`).exec(line) ??
    re(
      `^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?(?:phir\\s+se\\s+|fir\\s+se\\s+|dobara\\s+)?(?:test|verify)${KAR}$`,
    ).exec(line);
  if (m && target(m[1])) return { kind: "test", target: target(m[1]) };

  m = re(
    `^(pin|unpin|favou?rite|unfavou?rite)\\s+${X}\\s+(?:tool|toolkit)(?:\\s+(?:to|at|on)\\s+(?:the\\s+)?top)?$`,
  ).exec(line);
  if (m && target(m[2]))
    return { kind: m[1]!.startsWith("un") ? "unpin" : "pin", target: target(m[2]) };
  m = re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?(pin|unpin)${KAR}$`).exec(line);
  if (m && target(m[1])) return { kind: m[2] === "unpin" ? "unpin" : "pin", target: target(m[1]) };

  // versions
  m =
    re(
      `^(?:roll\\s*back|revert|restore)\\s+${X}\\s+(?:tool|toolkit)(?:\\s+to\\s+(?:(?:the|its|an?)\\s+)?(?:previous|last|old|older|earlier)(?:\\s+(?:version|one))?|\\s+to\\s+(?:version\\s+)?v?([\\d.]+))?$`,
    ).exec(line) ??
    re(`^(?:bring|get|put)\\s+back\\s+${X}\\s+(?:tool|toolkit)$`).exec(line) ??
    re(`^(?:bring|get|put)\\s+${X}\\s+(?:tool|toolkit)\\s+back$`).exec(line) ??
    re(
      `^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+|ka\\s+)?(?:wapas\\s+)?(?:purane|purana|pichhle|pichle)\\s+versions?\\s+(?:par|pe)\\s+(?:wapas\\s+)?(?:le\\s*jao|le\\s+aao|lao|la\\s+do|kar\\s*(?:o|do|dena))$`,
    ).exec(line) ??
    re(
      `^undo\\s+(?:the\\s+)?last\\s+(?:change|edit|update)\\s+(?:to|of|on|in)\\s+${X}\\s+(?:tool|toolkit)$`,
    ).exec(line) ??
    re(
      `^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+|ka\\s+)?(?:roll\\s*back|revert|restore|wapas|pehle jaisa|purana(?:\\s+version)?(?:\\s+(?:wapas|restore))?)(?:\\s+(?:lao|la do)|${KAR_SAID})$`,
    ).exec(line);
  if (m && target(m[1]))
    return { kind: "rollback", target: target(m[1]), ...(m[2] ? { version: m[2] } : {}) };

  m =
    re(
      `^(?:export|share|back\\s?up)\\s+${X}\\s+(?:tool|toolkit)(?:\\s+(?:as|to)\\s+(?:a\\s+)?(?:zip|file)(?:\\s+file)?)?$`,
    ).exec(line) ??
    re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?(?:export|share|backup)${KAR}$`).exec(line);
  if (m && target(m[1])) return { kind: "export", target: target(m[1]) };

  m =
    re(
      `^(?:duplicate|copy|clone)\\s+${X}\\s+(?:tool|toolkit)(?:\\s+(?:as|called|named)\\s+(.{2,60}))?$`,
    ).exec(line) ??
    re(
      `^(?:make|create)\\s+a\\s+(?:copy|duplicate|clone)\\s+of\\s+${X}\\s+(?:tool|toolkit)(?:\\s+(?:as|called|named)\\s+(.{2,60}))?$`,
    ).exec(line) ??
    re(
      `^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ka\\s+|ki\\s+|ko\\s+)?(?:duplicate|copy|clone)(?:\\s+(?:banao|bana do)|${KAR_SAID})$`,
    ).exec(line);
  if (m && target(m[1])) {
    const name = m[2] ? cleanGoal(own(m[2])) : "";
    return { kind: "duplicate", target: target(m[1]), ...(name ? { name } : {}) };
  }

  m =
    re(`^(?:update|upgrade)\\s+${X}\\s+(?:tool|toolkit)$`).exec(line) ??
    re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?(?:update|upgrade)${KAR}$`).exec(line);
  if (m && target(m[1])) return { kind: "update", target: target(m[1]) };

  // every added one at once
  if (
    /^(?:update|upgrade)\s+(?:all\s+)?(?:the\s+|my\s+|your\s+)?tools$/.test(line) ||
    re(
      `^(?:(?:sab|saare|sare|sabhi|mere)\\s+){1,3}tools?\\s+(?:ko\\s+)?(?:update|upgrade)${KAR}$`,
    ).test(line)
  )
    return { kind: "update-all" };

  m =
    re(`^reset\\s+${X}\\s+(?:tool|toolkit)$`).exec(line) ??
    re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?reset${KAR}$`).exec(line);
  if (m && target(m[1])) return { kind: "reset", target: target(m[1]) };

  // bringing a tool in
  if (
    /^(?:install|import|add|get)\s+(?:a\s+|an\s+|some\s+|new\s+|the\s+)*tools?\s+(?:from|out of)\s+(?:a\s+|an\s+|the\s+|my\s+)?.{2,120}$/.test(
      line,
    ) ||
    re(
      `^(?:github|file|zip|folder|url|link|pc|computer)\\s+se\\s+(?:ek\\s+|naya\\s+)*tools?\\s+(?:install|import|add|lao)${KAR}$`,
    ).test(line) ||
    /^import\s+(?:a\s+|an\s+|new\s+)*tools?$/.test(line)
  )
    return { kind: "import" };
  m =
    re(`^install\\s+(?:the\\s+|my\\s+)(.{2,60}?)\\s+(?:tool|toolkit)$`).exec(line) ??
    re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?install${KAR}$`).exec(line);
  if (m && target(m[1])) return { kind: "install-tool", target: target(m[1]) };

  // the page
  if (
    /^(?:open|show|go to|take me to)\s+(?:me\s+)?(?:the\s+|my\s+)?tools?\s+(?:page|section|tab)$/.test(
      line,
    ) ||
    re(`^tools?\\s+(?:wala\\s+)?(?:page|section)\\s+(?:kholo|khol do|dikhao|open${KAR})$`).test(
      line,
    )
  )
    return { kind: "open", section: "tools" };
  m =
    /^open\s+(?:the\s+)?tools?\s+(activity|history|runs|create|runtimes?)(?:\s+(?:page|section|tab))?$/.exec(
      line,
    );
  if (m) {
    const word = m[1]!;
    return {
      kind: "open",
      section: word === "create" ? "create" : word.startsWith("runtime") ? "runtimes" : "activity",
    };
  }
  m =
    re(
      `^open\\s+${X}\\s+(?:tool|toolkit)(?:\\s+(?:page|details|on\\s+the\\s+tools\\s+page|in\\s+(?:the\\s+)?tools(?:\\s+page)?))?$`,
    ).exec(line) ??
    re(`^show\\s+(?:me\\s+)?${X}\\s+(?:tool|toolkit)\\s+(?:on|in)\\s+the\\s+tools\\s+page$`).exec(
      line,
    ) ??
    re(`^(.{2,60}?)\\s+(?:tool|toolkit)\\s+(?:ko\\s+)?(?:kholo|khol do|open${KAR})$`).exec(line);
  if (m && target(m[1])) return { kind: "open", target: target(m[1]) };

  if (REFUSAL.test(line)) return null;
  return parseSwitch(line.replace(/\s+(?:for now|right now|now|abhi|temporarily|again)$/, ""));
}

function parseSwitch(lower: string): ToolCommand | null {
  const every = "(?:sab|sabhi|saare|sare|all)";
  // bulk
  if (
    /^(?:enable|turn on|switch on|activate)\s+(?:all|every)\s+(?:the\s+)?safe\s+tools?$/.test(
      lower,
    ) ||
    re(`^${every}\\s+safe\\s+tools?\\s+(?:ko\\s+)?(?:on|chalu|shuru)${KAR}$`).test(lower)
  )
    return { kind: "enable-all", scope: "safe" };
  if (
    /^(?:enable|turn on|switch on|activate)\s+(?:all|every)\s+(?:the\s+|my\s+)?tools?$/.test(
      lower,
    ) ||
    re(`^${every}\\s+tools?\\s+(?:ko\\s+)?(?:on|chalu|shuru)${KAR}$`).test(lower)
  )
    return { kind: "enable-all", scope: "all" };
  if (
    /^(?:disable|turn off|switch off|deactivate)\s+(?:all|every)\s+(?:the\s+|my\s+)?tools?$/.test(
      lower,
    ) ||
    re(`^${every}\\s+tools?\\s+(?:ko\\s+)?(?:off|band)${KAR}$`).test(lower)
  )
    return { kind: "disable-all" };

  const VERB = "(enable|disable|activate|deactivate|turn on|turn off|switch on|switch off)";
  // category
  let m =
    re(`^${VERB}\\s+(?:the\\s+)?(?:tools?\\s+)?category\\s+([\\w-]{2,30})(?:\\s+tools?)?$`).exec(
      lower,
    ) ??
    re(`^${VERB}\\s+(?:the\\s+)?([\\w-]{2,30})\\s+category(?:\\s+tools?)?$`).exec(lower) ??
    re(`^${VERB}\\s+(?:the\\s+)?([\\w-]{2,30})\\s+tools?\\s+category$`).exec(lower) ??
    re(`^${VERB}\\s+(?:all|every)\\s+(?:the\\s+)?([\\w-]{2,30})\\s+tools$`).exec(lower);
  if (m)
    return {
      kind: ON_WORDS.test(m[1]!) ? "enable-category" : "disable-category",
      category: m[2]!,
    };
  m = re(
    `^${every}\\s+([\\w-]{2,30})\\s+tools\\s+(?:ko\\s+)?(on|off|chalu|band|shuru)${KAR}$`,
  ).exec(lower);
  if (m)
    return {
      kind: ON_WORDS.test(m[2]!) ? "enable-category" : "disable-category",
      category: m[1]!,
    };

  // "turn on the weather tool and the shell tool", "weather aur shell tool band karo": each of them, by name.
  if (
    /\btools?\b.*\b(?:then|phir|fir)\b|[;]|\b(?:except|but|other than|apart from|chhod\w*|chod\w*)\b/.test(
      lower,
    )
  )
    return null;
  const both = re(
    `^${VERB}\\s+(.{2,60}?)\\s+(?:tools?|toolkits?)(?:,\\s*(?:and\\s+)?|\\s+and\\s+)(?:the\\s+|my\\s+)?(.{2,60}?)\\s+(?:tools?|toolkits?)$`,
  ).exec(lower);
  if (both)
    return {
      kind: ON_WORDS.test(both[1]!) ? "enable" : "disable",
      target: `${cleanTarget(both[2]!)} and ${cleanTarget(both[3]!)}`,
      plural: true,
    };

  // enable / disable, English
  m = re(
    `^${VERB}\\s+(?:the\\s+)?([a-z0-9_ ]{2,40}?)\\s+action\\s+(?:of|in|from|on)\\s+(?:the\\s+|my\\s+)?(.{2,60}?)\\s+(tools?|toolkits?)$`,
  ).exec(lower);
  if (m) {
    const target = cleanTarget(m[3]!);
    const action = cleanAction(m[2]);
    return target
      ? { kind: ON_WORDS.test(m[1]!) ? "enable" : "disable", target, ...(action ? { action } : {}) }
      : null;
  }
  m = re(
    `^${VERB}\\s+(?:the\\s+|my\\s+)?(.{2,60}?)\\s+(tools?|toolkits?)(?:'s)?(?:\\s+([a-z0-9_ ]{2,40}?))?(?:\\s+action)?$`,
  ).exec(lower);
  if (m) {
    const target = cleanTarget(m[2]!);
    const action = cleanAction(m[4]);
    if (!target) return null;
    return {
      kind: ON_WORDS.test(m[1]!) ? "enable" : "disable",
      target,
      ...(action ? { action } : {}),
      ...(/s$/.test(m[3]!) && !action ? { plural: true } : {}),
    };
  }
  m = re(`^${VERB}\\s+(?:the\\s+)?(?:tool|toolkit)\\s+(?:called\\s+|named\\s+)?(.{2,60})$`).exec(
    lower,
  );
  if (m) {
    const target = cleanTarget(m[2]!);
    return target ? { kind: ON_WORDS.test(m[1]!) ? "enable" : "disable", target } : null;
  }

  // remove, English
  m =
    /^(?:remove|uninstall|delete|get rid of)\s+(?:the\s+|my\s+)?(?:custom\s+)?(.{2,60}?)\s+(?:tool|toolkit)$/.exec(
      lower,
    ) ??
    /^(?:remove|uninstall|delete)\s+(?:the\s+)?(?:custom\s+)?(?:tool|toolkit)\s+(?:called\s+|named\s+)?(.{2,60})$/.exec(
      lower,
    );
  if (m) {
    const target = cleanTarget(m[1]!);
    return target && !EVERY.test(target) ? { kind: "remove", target } : null;
  }

  // Hinglish / Hindi: "files tool band kar do", "files tool ka delete action on karo", "csv tool hata do"
  m = re(
    `^(.{2,60}?)\\s+(tools?|toolkits?)(?:\\s+(?:ka|ki|ke)\\s+([a-z0-9_ ]{2,40}?)(?:\\s+action)?)?\\s+(?:ko\\s+)?(on|off|chalu|band|shuru|hata do|hata dena|hatao|delete|remove|uninstall)${KAR}$`,
  ).exec(lower);
  if (!m) return null;
  const target = cleanTarget(m[1]!);
  const action = cleanAction(m[3]);
  const said = m[4]!;
  if (!target || EVERY.test(target)) return null;
  if (/^(?:hata do|hata dena|delete|remove|uninstall)$/.test(said))
    // "files tool ka delete action hata do" is about one action, which is switched off, never a removal.
    return action ? { kind: "disable", target, action } : { kind: "remove", target };
  return {
    kind: ON_WORDS.test(said) ? "enable" : "disable",
    target,
    ...(action ? { action } : {}),
    ...(/s$/.test(m[2]!) && !action ? { plural: true } : {}),
  };
}

/* ------------------------------------------------------------- the other kinds */

export type CapabilityCommand = { tree: CapabilityKindTree; command: ToolCommand };

/** Words that stand around a list request; a line with another word in it ("in this course") is conversation. */
const LIST_WORDS = new Set(
  (
    "list show display give me tell all my your the installed available of you have can use i do did are is there how many " +
    "what which one ones these on off enabled disabled active currently right now that need needs setup set up broken " +
    "missing not working ready pinned own custom added add made created imported asking ask first got please kaun kon se " +
    "koi kuch bhi any tooti toota toote kharab hua hue hui gaya gayi list meri apni si sa kaunse kaunsi kitne kitni sab sabhi saare sare mere meri apne apni tumhare tumhari aapke aapki paas hai hain " +
    "recommend recommended suggest suggested should turn start aur kis kaam karu karun " +
    "something installed installing hoon dikhao dikha do batao bata ki ke ka kya mujhe chalu band maine mene banaye banayi ye yeh with by today " +
    "tool tools toolkit toolkits friday abhi"
  ).split(" "),
);
/** Words that may follow the name of an item in a question about its state. */
const STATE_TAIL = new Set(
  (
    "did does do not is was were has have it fail failed failing fails work works working worked run runs ran running stop " +
    "stopped on off enabled disabled active broken ready ok okay fine available paused down the last time today yesterday " +
    "again right now still always keep keeps switched turned kyun kyu kyon hai hain hua hui ho raha rahi rahe gaya gayi nahi " +
    "nahin kar karo do ko ka ki check jaanch kaam band chalu fail theek thik sahi kharab abhi ab aaj kal chal chala kya to safe use used need needs"
  ).split(" "),
);
/** Speaks of people, study or property, not of a part of FRIDAY. */
const OF_THE_WORLD =
  /\b(?:real estate|property|estate|insurance|salary|pays?|careers?|resume|interview|course|syllabus|semester|exams?|chapters?|lessons?|teachers?|students?|school|college|company|companies|football|cricket|movie|actors?|rent|sell my|buy a|visa|human|person|people|hire|naukri|kamai|secret agents?|job market|solar|npm|node\.?js?|typescript|java|django|import error)\b/i;

const OF_STUDY =
  /\b(?:interview|course|syllabus|semester|exams?|chapters?|lessons?|students?|school|college|resume)\b/gi;

const onlyFrom = (part: string, allowed: Set<string>, extra: string[] = []): boolean =>
  (part.toLowerCase().match(/[\p{L}\p{N}'-]+/gu) ?? []).every(
    (word) => allowed.has(word) || extra.includes(word),
  );

/** "test skill swot", "plugin break-reminder on karo": the kind's word first, its name after it. */
function nameLast(text: string): string {
  return text
    .replace(
      /^what\s+(?:inputs?|values?|details)\s+does\s+(.{2,60}?)\s+tool\s+(?:take|need|want)$/i,
      (_all, name: string) => `what does ${name} tool do`,
    )
    .replace(
      /^((?:run|use|execute|test|verify|fix|repair|explain|describe|open|export|duplicate|pin|unpin|update|reset|preview|check|stop)|what does|tell me about|roll ?back)\s+(?:the\s+|my\s+)?tool\s+(?:called\s+|named\s+)?(?!(?:that|which|to|for|jo|ka|ki|ke|page|history|runs|activity|section|status)\b)([\w.-]+(?:\s+[\w.-]+){0,3})$/i,
      (_all, verb: string, name: string) => `${verb} the ${name} tool`,
    )
    .replace(
      /^tool\s+(?!(?:ka|ki|ke|ko|kya|kaun|kon|jo|banao|bana|wala|ready)\b)([\w\p{L}\p{M}.-]+(?:\s+[\w\p{L}\p{M}.-]+){0,3}?)\s+((?:ko\s+)?(?:on|off|chalu|band|shuru|hatao|hata do|delete|remove|test|check|run|theek|thik|chalao|chala do|update|export|pin|reset)(?:\s+kar\s*(?:o|do|dena|na)?)?)$/iu,
      (_all, name: string, verb: string) => `${name} tool ${verb}`,
    );
}

const CLOCK: [RegExp, string][] = (
  [
    ["रोज़ाना|रोजाना", "rozana"],
    ["रोज़|रोज", "roz"],
    ["हर", "har"],
    ["सुबह", "subah"],
    ["शाम", "shaam"],
    ["रात", "raat"],
    ["दोपहर", "dopahar"],
    ["बजे", "baje"],
    ["दिन", "din"],
    ["घंटे|घण्टे", "ghante"],
    ["मिनट", "minute"],
    ["सोमवार", "somvar"],
    ["मंगलवार", "mangalvar"],
    ["बुधवार", "budhvar"],
    ["गुरुवार", "guruvar"],
    ["शुक्रवार", "shukravar"],
    ["शनिवार", "shanivar"],
    ["रविवार", "ravivar"],
    ["शेड्यूल", "schedule"],
  ] as [string, string][]
).map(([source, roman]) => [word(source), roman]);

/** Commands only some kinds have, on the line written with the word tool. */
function parseSpecial(line: string, tree: CapabilityKindTree): ToolCommand | null {
  // The hour and the rhythm of a workflow, in one script.
  const text = CLOCK.reduce((said, [from, to]) => said.replace(from, to), line);
  const lower = text
    .toLowerCase()
    .replace(/[?!.]+$/, "")
    .trim();
  /** A part of the line as it was typed: a path keeps its letters. */
  const own = (part: string): string => {
    const at = lower.lastIndexOf(part);
    return at >= 0 ? text.slice(at, at + part.length) : part;
  };
  const url = /https?:\/\/[^\s"'<>]+/i.exec(text)?.[0].replace(/[).,;]+$/, "");
  if (url && /\b(?:install|add|import|clone|download|get|laga\w*|la[ao]|le aao)\b/.test(lower))
    return { kind: "import", url };
  if (
    tree === "plugins" &&
    (/\b(?:what|which)\s+(?:did\s+|have\s+)?(?:my\s+|your\s+|the\s+)?tools?\s+(?:notice|noticed|found|find|say|said|report|reported|seen?)\b/.test(
      lower,
    ) ||
      /^(?:show\s+(?:me\s+)?)?(?:the\s+|my\s+)?tools?\s+(?:insights?|reports?|findings|alerts)(?:\s+(?:dikhao|batao))?$/.test(
        lower,
      ) ||
      /\b(?:insights?|findings|alerts)\s+(?:from|of)\s+(?:my\s+|the\s+)?tools?\b/.test(lower) ||
      /\btools?\s+ne\s+kya\b/.test(lower))
  )
    return { kind: "insights" };
  if (REFUSAL.test(lower) || QUESTION.test(lower)) return null;
  let m: RegExpExecArray | null;
  if (
    /^(?:stop|halt|cancel|end|kill)\s+(?:all\s+)?(?:the\s+|my\s+|your\s+)?(?:running\s+)?tools(?:\s+(?:that\s+are\s+)?running)?$/.test(
      lower,
    ) ||
    /^(?:(?:sab|sabhi|saare|sare)\s+)?(?:chal\s+rahe\s+)?tools\s+(?:ko\s+)?(?:rok\s*(?:o|do)|stop\s+kar\s*(?:o|do))$/.test(
      lower,
    ) ||
    /^(?:chal\s+raha\s+|running\s+)?tool\s+(?:ko\s+)?(?:rok\s*(?:o|do|na\s+hai|na)|stop\s+kar\s*(?:o|do|na\s+hai))$/.test(
      lower,
    )
  )
    return { kind: "stop" };
  m =
    /^(?:stop|halt|cancel|end|kill)\s+(?:the\s+|my\s+|this\s+)?(?:running\s+)?(.{2,60}?)\s+tool(?:\s+run)?$/.exec(
      lower,
    ) ??
    /^(.{2,60}?)\s+tool\s+(?:ko\s+)?(?:rok\s*(?:o|do)|stop\s+kar\s*(?:o|do|dena))$/.exec(lower);
  if (m && cleanTarget(m[1]!)) return { kind: "stop", target: cleanTarget(m[1]!) };
  if (tree === "agents" || tree === "workflows") {
    m =
      /^(?:preview|dry[- ]?run|simulate)\s+(?:the\s+|my\s+)?(.{2,60}?)\s+tool(?:\s+([\s\S]*))?$/.exec(
        lower,
      ) ??
      /^(.{2,60}?)\s+tool\s+(?:ka|ko)\s+(?:preview|dry[- ]?run)(?:\s+(?:dikhao|batao|karo|kar do))?()$/.exec(
        lower,
      );
    if (m && cleanTarget(m[1]!))
      return { kind: "preview", target: cleanTarget(m[1]!), rest: own(m[2] ?? "").trim() };
  }
  if (tree === "workflows" || tree === "agents") {
    m =
      /^(?:unschedule|(?:stop|cancel|remove)\s+(?:the\s+)?schedule\s+(?:of|for))\s+(?:the\s+|my\s+)?(.{2,60}?)\s+tool$/.exec(
        lower,
      ) ?? /^(.{2,60}?)\s+tool\s+ka\s+(?:schedule|time)\s+(?:hatao|hata do|band karo)$/.exec(lower);
    if (m && cleanTarget(m[1]!))
      return { kind: "schedule", target: cleanTarget(m[1]!), when: "on demand" };
    m =
      /^(?:make|have|let|set)\s+(?:the\s+|my\s+)?(.{2,60}?)\s+tool\s+(?:to\s+)?(?:run|start|work|go)\s+(.{3,80})$/.exec(
        lower,
      );
    if (m && cleanTarget(m[1]!) && isWhen(m[2]!))
      return { kind: "schedule", target: cleanTarget(m[1]!), when: m[2]!.trim() };
    const WHEN =
      "(?:every|each|daily|weekly|hourly|at|on|roz|rozana|har|subah|shaam|sham|raat|dopahar|\\d)";
    m =
      re(
        `^(?:schedule|run|start)\\s+(?:the\\s+|my\\s+)?(.{2,60}?)\\s+tool\\s+(?:for\\s+)?(${WHEN}\\b.{0,80})$`,
      ).exec(lower) ??
      re(
        `^(.{2,60}?)\\s+tool\\s+(?:ko\\s+)?(${WHEN}\\b.{0,80}?)\\s+(?:chalao|chala do|chalana|schedule kar\\s*(?:o|do)|chalaya karo|par (?:chalao|lagao))$`,
      ).exec(lower) ??
      re(
        `^(${WHEN}\\b.{0,60}?)\\s+(?:the\\s+|my\\s+)?(.{2,60}?)\\s+tool\\s+(?:schedule kar\\s*(?:o|do))$`,
      ).exec(lower);
    if (m && cleanTarget(m[1]!) && isWhen(m[2]!))
      return { kind: "schedule", target: cleanTarget(m[1]!), when: m[2]!.trim() };
  }
  return null;
}

/** A time or a rhythm, not the subject of the run ("at the office" is no time). */
const isWhen = (text: string): boolean =>
  /\b(?:every|each|daily|weekly|hourly|roz|rozana|har)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm|baje|o'?clock)\b|\b\d{1,2}:\d{2}\b/i.test(
    text,
  );

/** What must hold before a line about a skill, an agent or a module is read as one about FRIDAY's own. */
function plausible(
  command: ToolCommand,
  line: string,
  toolLine: string,
  tree: CapabilityKindTree,
): boolean {
  if (tree === "tools") return true;
  // Skills and modules are words of study too; nobody sits an exam with a plugin or an insurance agent.
  const world = OF_THE_WORLD.test(
    tree === "skills" || tree === "modules" ? line : line.replace(OF_STUDY, " "),
  );
  const tail = toolLine.replace(/^[\s\S]*?\btools?\b/i, "");
  switch (command.kind) {
    case "list":
      return onlyFrom(toolLine, LIST_WORDS, command.filter.split(" ")) && !world;
    case "health":
      return !world;
    case "why":
    case "failed":
    case "check":
      return onlyFrom(tail, STATE_TAIL) || /\b(?:health|status|haal|chahiye)\b/i.test(tail);
    case "history":
    case "unused":
      return !world;
    case "can-do":
      return (
        command.explicit &&
        !(tree === "skills" || tree === "modules"
          ? OF_THE_WORLD.test(line.replace(OF_STUDY, " ").replace(/\brent agreement\b/gi, " "))
          : world) &&
        /^(?:find|search|look|is there)\b|\b(?:do you have|have you got|you have|tumhare|aapke|kya tum|kya aap|koi)\b|^(?:which|what)\s+tool\s+(?:can|could)\b|\b(?:kaun|kon)|^(?:recommend|suggest|(?:which|what)\s+tool\s+(?:works|helps|fits))\b|\b(?:dhundo|dhoondo|khojo)$|ne\s+wal[aei]\s+(?:koi\s+)?tools?\b/i.test(
          toolLine,
        )
      );
    case "create":
      // "I need an agent to sell my house" and "I want a skill that pays well" ask for a person or a trade.
      return !(world && /^(?:i|i'd|mujhe|write|make me a better)\b/i.test(toolLine));
    case "create-ask":
    case "create-help":
      return !world;
    case "edit":
      return !(
        tree === "skills" &&
        !command.change &&
        /^(?:improve|change)\s+my\b/i.test(toolLine)
      );
    case "install-dep":
      return false;
    default:
      return true;
  }
}

const TEXT_FIELDS = ["goal", "change", "rest", "name", "ask", "target"] as const;

/** Which kind is meant, when a line names more than one: the one the verb stands next to, else the first. */
function orderedKinds(line: string): CapabilityKindTree[] {
  const kinds = kindsNamed(line);
  if (kinds.length < 2) return kinds;
  const head = headKind(line);
  if (head) return [head, ...kinds.filter((tree) => tree !== head)];
  const nextToVerb = kinds.find((tree) =>
    /\btools?\s+(?:ko\s+)?(?:banao|bana do|banana|chalao|chala do|on|off|chalu|band|hatao|hata do|run|test|dikhao)\b|\b(?:create|make|build|write|forge)\s+(?:me\s+)?(?:an?\s+)?(?:new\s+)?tool\b/i.test(
      romanize(asToolLine(line, tree).text),
    ),
  );
  return nextToVerb ? [nextToVerb, ...kinds.filter((tree) => tree !== nextToVerb)] : kinds;
}

const ITEM_ID =
  /(?<![\p{L}\p{M}\p{N}_./\\:-])["'`]?((tools|skills|plugins|agents|workflows|modules)(?:\/[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*){1,3})["'`]?(?![\p{L}\p{N}_/\\])/giu;
/** "workflows/saved/notes.txt" is a file. */
const FILE_END =
  /\.(?:txt|md|json|ya?ml|[cm]?[jt]sx?|py|csv|zip|pdf|docx?|xlsx?|png|jpe?g|log|bak|html?)$/i;
/** Stands for the id while the line is read: one word no rule knows. */
const ID_WORD = "theonebyid";

/**
 * "Turn off workflows/saved/meal-week-plan": a raw id, as a page, a log or the owner writes it. It says its own kind,
 * so the line is read with a plain name in its place and the id goes back into the command. An order to switch off,
 * stop or remove is always one, however it is worded: with an id in it, it may never go on to what could run the item.
 */
function commandOfId(line: string): CapabilityCommand | null {
  const ids = [...line.matchAll(ITEM_ID)];
  if (ids.length !== 1 || FILE_END.test(ids[0]![1]!)) return null;
  const [whole, id, folder] = ids[0]!;
  const tree = folder!.toLowerCase() as CapabilityKindTree;
  const { one } = CAPABILITY_WORDS[tree];
  const around = [line.slice(0, ids[0]!.index), line.slice(ids[0]!.index! + whole.length)];
  // "The workflow workflows/saved/x" and "workflows/saved/x workflow ko" say the kind once more.
  const said = kindSaid(tree).source;
  const before = around[0]!.replace(new RegExp(`${said}\\s*$`, "iu"), "");
  const after = around[1]!.replace(new RegExp(`^\\s*${said}`, "iu"), "");
  const read = parseCapabilityCommand(`${before}${ID_WORD} ${one}${after}`);
  const back = (value: unknown) =>
    typeof value === "string" ? value.replaceAll(ID_WORD, id!) : value;
  if (read && read.tree === tree && JSON.stringify(read.command).includes(ID_WORD))
    return {
      tree,
      command: Object.fromEntries(
        Object.entries(read.command).map(([key, value]) => [key, back(value)]),
      ) as ToolCommand,
    };
  const order = offOrder(`${before}${ID_WORD}${after}`);
  return order ? { tree, command: { kind: order.does, target: id! } } : null;
}

/**
 * A line about any of the six kinds → its kind and command, or null. The rules are `parseToolCommand`'s own: the kind's
 * word is read as the word tool, and the owner's words go back into every part that is kept.
 */
export function parseCapabilityCommand(prompt: string): CapabilityCommand | null {
  const line = String(prompt ?? "").trim();
  const read = line ? readCapabilityCommand(line) : null;
  // "Run code safely skill mat chalao": the first word is of the name, the last ones forbid or stop it.
  return read?.command.kind === "run" && (offOrder(line) || refuses(line, read.command.target))
    ? null
    : read;
}

function readCapabilityCommand(line: string): CapabilityCommand | null {
  const byId = commandOfId(line);
  if (byId) return byId;
  const kinds = orderedKinds(line);
  for (const tree of kinds.length ? kinds : (["tools"] as CapabilityKindTree[])) {
    if (tree === "tools") {
      const command = parseToolCommand(line) ?? parseSpecialTool(line);
      if (command) return { tree, command };
      continue;
    }
    const { text: named, back } = asToolLine(line, tree);
    // "hatao" switches a tool off (its actions stay in the list); any other kind is taken away by it.
    const text = named
      .replace(/(?:\bhatao|हटाओ)(?=[\s.!।]*$)/i, "hata do")
      // "Which agent should I use for bills"; "what tool should I use to cut wood" is asked of a workshop.
      .replace(
        /^((?:what|which)\s+tools?)\s+(?:do|should|can)\s+i\s+(?:need|use|try|take|run)\s+(?=(?:for|with|in|to)\s)/i,
        "$1 works ",
      );
    const said = nameLast(normalize(text).replace(/[?.!]+\s*$/, ""));
    const command =
      parseSpecial(said, tree) ??
      parseToolCommand(/[?？]\s*$/.test(line) ? `${text}` : text) ??
      (said === normalize(text) ? null : parseToolCommand(said));
    if (!command || !plausible(command, line, normalizeQuestion(text), tree)) continue;
    const kept = { ...command } as Record<string, unknown>;
    for (const field of TEXT_FIELDS)
      if (typeof kept[field] === "string") kept[field] = back(kept[field]);
    if (command.kind === "can-do" && OF_THE_WORLD.test(line)) kept["soft"] = true;
    return { tree, command: kept as ToolCommand };
  }
  return null;
}

/** The commands that came with the other kinds, for tools: stop one that runs. */
function parseSpecialTool(line: string): ToolCommand | null {
  if (!TOOL_WORD.test(romanize(line))) return null;
  const command = parseSpecial(normalize(line), "tools");
  return command?.kind === "stop" ? command : null;
}
