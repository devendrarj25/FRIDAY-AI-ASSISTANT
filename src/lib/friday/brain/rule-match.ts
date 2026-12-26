/**
 * FRIDAY · a request compared with the rules
 *
 * Whether a rule holds for a sentence, with the reason in plain words, so the Rules tab, the chat and the prompt
 * (identity.ts) say the same. Loaded on first use. Pure: the caller brings what is known about the moment.
 */
import {
  EVERYWHERE,
  workLabel,
  type PlacedRule,
  type RuleMoment,
  type RuleScope,
  type RuleVerdict,
  type RuleWork,
} from "./rule-scope";
import { meaningWords } from "./tool-phrases";

type WorkRow = { key: RuleWork; hint: string; words: RegExp };

const said = (source: string) =>
  new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${source})(?![\\p{L}\\p{M}\\p{N}_])`, "iu");

/** The kinds of work, each with the words that show a request is about it, in three ways of writing. */
export const RULE_WORK: readonly WorkRow[] = [
  {
    key: "coding",
    hint: "code, bugs, scripts, tests",
    words: said(
      "code|coding|codebase|bugs?|debug(?:ging)?|refactor|compile|script|typescript|javascript|python|react|sql|function|unit tests?|api|repo(?:sitory)?|git|commit|pull request|stack ?trace|program(?:ming)?|कोड|कोडिंग|बग|स्क्रिप्ट|प्रोग्राम|फंक्शन|फ़ंक्शन",
    ),
  },
  {
    key: "writing",
    hint: "letters, articles, reports",
    words: said(
      "essay|article|blog|letter|report|proposal|paragraph|story|speech|poem|caption|rewrite|proofread|grammar|draft|nibandh|chitthi|patra|kahani|lekh|निबंध|चिट्ठी|पत्र|कहानी|लेख|रिपोर्ट|अर्ज़ी|अर्जी|application likh\\p{L}*",
    ),
  },
  {
    key: "messages",
    hint: "mail, WhatsApp, replies",
    words: said(
      "e-?mails?|mails?|inbox|whats ?app|telegram|sms|messages?|reply to|text (?:him|her|them)|sandesh|jawab likh\\p{L}*|ईमेल|मेल|व्हाट्सएप|व्हाट्सऐप|संदेश|मैसेज",
    ),
  },
  {
    key: "money",
    hint: "GST, bills, hisab",
    words: said(
      "money|gst|tax(?:es)?|invoices?|bills?|expenses?|budget|accounts?|accounting|salary|payments?|emi|loan|profit|rupees?|hisab|hisaab|paisa|paise|kharcha|kharch|bachat|udhaar|udhar|जीएसटी|बिल|हिसाब|पैसा|पैसे|खर्च|खर्चा|बजट|टैक्स|उधार|वेतन",
    ),
  },
  {
    key: "study",
    hint: "learning, exams, homework",
    words: said(
      "study|studying|exams?|homework|syllabus|chapter|revision|quiz|flash ?cards?|teach me|learn|lesson|padhai|padhna|pariksha|sikhao|samjhao|पढ़ाई|पढाई|परीक्षा|सिखाओ|समझाओ|होमवर्क",
    ),
  },
  {
    key: "research",
    hint: "looking up, comparing",
    words: said(
      "research|compare|comparison|find out|look up|sources?|literature|survey|which is better|best (?:laptop|phone|option)|reviews?|khoj|tulna|jaankari|शोध|खोज|तुलना|जानकारी",
    ),
  },
  {
    key: "files",
    hint: "documents, PDFs, downloads",
    words: said(
      "files?|folders?|downloads?|pdfs?|documents?|excel sheet|spreadsheets?|zip|rename|organi[sz]e|cleanup|dastavej|फ़ाइल|फाइल|फ़ोल्डर|फोल्डर|डाउनलोड|दस्तावेज़|दस्तावेज|पीडीएफ",
    ),
  },
  {
    key: "meetings",
    hint: "notes, agendas, follow-ups",
    words: said(
      "meetings?|minutes|agenda|stand-?up|zoom|google meet|conference|interview|call notes|baithak|मीटिंग|बैठक|इंटरव्यू|एजेंडा",
    ),
  },
  {
    key: "planning",
    hint: "days, trips, tasks",
    words: said(
      "plan|planning|schedule|to-?dos?|tasks?|deadline|remind(?:er)?s?|trip|travel|itinerary|calendar|yojana|yaad dila\\p{L}*|safar|योजना|काम की सूची|याद दिला\\p{L}*|यात्रा|कैलेंडर|रिमाइंडर",
    ),
  },
  {
    key: "design",
    hint: "images, slides, logos",
    words: said(
      "design|logo|poster|banner|image|picture|photo|slides?|presentation|colou?rs?|thumbnail|figma|tasveer|tasvir|डिज़ाइन|डिजाइन|लोगो|पोस्टर|तस्वीर|फ़ोटो|फोटो|स्लाइड",
    ),
  },
  {
    key: "pc",
    hint: "settings, repair, apps",
    words: said(
      "my pc|this pc|laptop|computer|windows (?:update|settings)|driver|wi-?fi|bluetooth|disk|ram|cpu|gpu|battery|slow pc|install|uninstall|कंप्यूटर|लैपटॉप|वाईफाई|ब्लूटूथ|बैटरी|डिस्क",
    ),
  },
  {
    key: "spoken",
    hint: "Auto mode only",
    words: /(?!)/,
  },
];

/** Every kind of work a sentence is about. Spoken replies are known from the turn, never from words. */
export function workOf(line: string): RuleWork[] {
  return RULE_WORK.filter((row) => row.words.test(line)).map((row) => row.key);
}

type AppRow = { name: string; also: readonly string[] };

/** Apps the form offers, with the other names a title or a sentence carries. Any other name works too. */
export const RULE_APPS: readonly AppRow[] = [
  { name: "VS Code", also: ["visual studio code", "vscode"] },
  { name: "Excel", also: ["microsoft excel", "एक्सेल"] },
  { name: "Word", also: ["microsoft word", "ms word"] },
  { name: "PowerPoint", also: ["microsoft powerpoint", "पावरपॉइंट"] },
  { name: "Outlook", also: ["आउटलुक"] },
  { name: "Chrome", also: ["google chrome", "क्रोम"] },
  { name: "Edge", also: ["microsoft edge"] },
  { name: "WhatsApp", also: ["व्हाट्सएप", "व्हाट्सऐप"] },
  { name: "Tally", also: ["tallyprime", "tally prime", "टैली"] },
  { name: "Photoshop", also: ["adobe photoshop"] },
  { name: "AutoCAD", also: ["autodesk autocad"] },
  { name: "Terminal", also: ["powershell", "command prompt", "windows terminal"] },
  { name: "File Explorer", also: ["windows explorer"] },
  { name: "Notepad", also: ["नोटपैड"] },
];

const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const holds = (text: string, name: string): boolean =>
  name.length > 0 &&
  new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{M}\\p{N}])`, "iu").test(text);

const namesOfApp = (name: string): string[] => {
  const want = flat(name);
  const row = RULE_APPS.find((app) => flat(app.name) === want || app.also.includes(want));
  return row ? [flat(row.name), ...row.also] : [want];
};

/**
 * Whether a window title belongs to an app. The app stands last in a title ("Book1 - Excel"), so only that part is
 * read when there is one: a page called "Excel tips - Google Chrome" is Chrome.
 */
export function titleIsApp(title: string, app: string): boolean {
  const parts = title.split(/\s[-–—|]\s/);
  const last = parts[parts.length - 1] ?? title;
  return namesOfApp(app).some((name) => holds(last, name));
}

/** Words that stand in almost every rule and say nothing about what it is about. */
const PLAIN = new Set(
  "alway never every each answer reply replies response rule use used using keep save make write say said tell ask give show put one two first last short long only also about with without when before after instead unless word sentence line list hamesha kabhi nahi mat please owner friday want like need should must dont don't not and the for from into that this your you me my his her it be is are was do does done good new old same other more less than then all any some thing always".split(
    " ",
  ),
);

const plainWords = (text: string) =>
  flat(text)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word.length > 2);

/** The words that bring a "when it fits" rule in: the owner's own, else what the rule itself is about. */
export function topicsOf(rule: PlacedRule): string[] {
  const own = (rule.topics ?? []).map((topic) => topic.trim()).filter(Boolean);
  if (own.length) return own;
  return meaningWords(rule.text).filter((word) => word.length > 2 && !PLAIN.has(word));
}

const quoted = (words: readonly string[]) => words.map((word) => `“${word}”`).join(", ");

function placeOf(scope: RuleScope, moment: RuleMoment): RuleVerdict {
  if (scope.kind === "everywhere") return { applies: true, why: "It holds everywhere." };
  if (scope.kind === "project") {
    if (moment.project?.id === scope.id)
      return { applies: true, why: `The project ${scope.name} is open.` };
    return holds(moment.line, flat(scope.name))
      ? { applies: true, why: `The sentence names the project ${scope.name}.` }
      : {
          applies: false,
          why: `The project ${scope.name} is not open and the sentence does not name it.`,
        };
  }
  if (scope.kind === "app") {
    const named = namesOfApp(scope.name).find((name) => holds(moment.line, name));
    if (named) return { applies: true, why: `The sentence names ${scope.name}.` };
    if (moment.window && titleIsApp(moment.window, scope.name))
      return { applies: true, why: `You were last working in ${scope.name}.` };
    return {
      applies: false,
      why: moment.window
        ? `The window before this one is not ${scope.name}, and the sentence does not name it.`
        : `The sentence does not name ${scope.name}, and FRIDAY does not know which app is in front.`,
    };
  }
  const label = workLabel(scope.work).toLowerCase();
  if (scope.work === "spoken")
    return moment.spoken
      ? { applies: true, why: "The answer is spoken." }
      : { applies: false, why: "The answer is written, not spoken." };
  const works = workOf(moment.line);
  if (works.includes(scope.work)) return { applies: true, why: `The sentence is about ${label}.` };
  if (!works.length && moment.before?.includes(scope.work))
    return { applies: true, why: `It goes on with ${label} from the lines before.` };
  return {
    applies: false,
    why: works.length
      ? `The sentence is about ${works.map((key) => workLabel(key).toLowerCase()).join(" and ")}, not ${label}.`
      : `The sentence is not about ${label}.`,
  };
}

/** Whether a rule holds for a moment, and why. The rule's own switch is not looked at here. */
export function ruleFits(rule: PlacedRule, moment: RuleMoment): RuleVerdict {
  const place = placeOf(rule.scope ?? EVERYWHERE, moment);
  if (!place.applies || rule.when !== "relevant") return place;
  const topics = topicsOf(rule);
  if (!topics.length)
    return { applies: true, why: `${place.why} It names no subject, so it is always read.` };
  const heard = new Set([...meaningWords(moment.line), ...plainWords(moment.line)]);
  const hits = topics.filter(
    (topic) =>
      holds(moment.line, flat(topic)) || meaningWords(topic).some((word) => heard.has(word)),
  );
  return hits.length
    ? { applies: true, why: `${place.why} The sentence is about ${quoted(hits.slice(0, 3))}.` }
    : {
        applies: false,
        why: `The sentence has none of its words: ${quoted(topics.slice(0, 4))}${topics.length > 4 ? " and more" : ""}.`,
      };
}
