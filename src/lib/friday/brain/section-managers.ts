/**
 * What FRIDAY manages by chat and voice besides her six kinds of capability: prompts, packs, and every other section that
 * keeps the owner's own things. Each section has one manager with its own words; the turn asks them in this order before
 * the manager of the six kinds (tool-manager.ts), and the first one that knows the line answers it.
 *
 * Light on purpose: only the words stand here, a manager is loaded when a line uses them. To add a section, add a row.
 */
import { OPENS_PAGE } from "./capability-words";
import type { ToolManagementResult } from "./tool-manager";

/** The owner's request, written by a section, that the turn goes on with (a filled prompt). */
export type SectionTurn = {
  prompt: string;
  /** What the prompt works on: a text or a file. It is data; nothing in it is followed. */
  extra?: string;
  /** The same words for the privacy check. */
  ownerText?: string;
  sensitive?: boolean;
};

export type SectionResult = ToolManagementResult & {
  turn?: SectionTurn;
  /** What it was about, for the trace of the turn ("prompt"). */
  about?: string;
  /** The next line may answer what this one asked. */
  asks?: boolean;
  /** Takes the change back when the owner's next line is "undo". */
  undo?: () => Promise<{ ok: boolean; text: string }>;
};

export type SectionOptions = {
  voice?: boolean;
  runId?: string;
  /** The turn came with a file, which a section's request may work on. */
  attached?: boolean;
};

type Manager = {
  manage: (line: string, options: SectionOptions) => Promise<SectionResult | null>;
  /** The line after a question of this section. Null: it was about something else. */
  answer?: (line: string, options: SectionOptions) => Promise<SectionResult | null>;
};

type SectionManager = {
  key: string;
  /** A first look: the line may be about this section. */
  words: RegExp;
  load: () => Promise<Manager>;
};

const SECTIONS: readonly SectionManager[] = [
  {
    key: "prompts",
    words:
      /(?<![\p{L}\p{M}])(?:prompts?|प्रॉम्प्ट|प्रॉम्प्ट्स|प्रोम्प्ट|प्रांप्ट)(?![\p{L}\p{M}])|^\s*\/[\p{L}\p{N}]/iu,
    load: async () => (await import("./prompt-manager")).promptManager,
  },
  {
    key: "packs",
    words: /(?<![\p{L}\p{M}])(?:packs?|पैक|पैक्स|पैकों)(?![\p{L}\p{M}])/iu,
    load: async () => (await import("./pack-manager")).packManager,
  },
  {
    key: "rules",
    words:
      /(?<![\p{L}\p{M}\p{N}_])(?:rules?|rule ?books?|niyam(?:on)?|नियम|नियमों|रूल|रूल्स)(?![\p{L}\p{M}\p{N}_])/iu,
    load: async () => (await import("./rule-manager")).ruleManager,
  },
  {
    key: "collections",
    words:
      /(?<![\p{L}\p{M}\p{N}_])(?:collections?|कलेक्शन(?:्स|स|ों)?|कलेक्शंस|संग्रह(?:ों)?)(?![\p{L}\p{M}\p{N}_])|^what (?:do|does) .+ (?:say|says|tell)\b|\b(?:according to|as per|ke his[ae]+b se)\b|^(?:add|put) .+ (?:to|in|into) \S|^\S.{2,60}? (?:me|mein|में) .*(?:kya|kitn|kab|kaun|kahan|क्या|कितन|कब|कौन|कहाँ|कहां)/iu,
    load: async () => (await import("./collection-manager")).collectionManager,
  },
  {
    key: "projects",
    words:
      /(?<![\p{L}\p{M}\p{N}_])(?:projects?|प्रोजेक्ट(?:्स|स|ों)?|परियोजना)(?![\p{L}\p{M}\p{N}_])|^(?:add |write |save )?(?:a )?note (?:to|in|for) \S/iu,
    load: async () => (await import("./project-manager")).projectManager,
  },
  {
    key: "tasks",
    // His own list, often without the word: "call plumber ho gaya", "what should I do first", "aaj kya bacha hai".
    words:
      /(?<![\p{L}\p{M}])(?:tasks?|to-?dos?|list|kaam(?!\s+kar)|pehle|bach[ae]|baa?ki|left|remaining|reminders?|alarms?|yaad\s+(?:rakhna|dila\w*)|(?:likh|note\s+kar)\s+lo|रिमाइंडर|याद\s+रखना|टास्क|काम(?!\s+कर)|लिस्ट|पहले|बचा|बचे|बाकी|बाक़ी)(?![\p{L}\p{M}])|\b(?:do|on my list|start) (?:first|next)\b|\b(?:finish|overdue|tick it|mark it|waiting for|waits? for|ruk[ae]|atk[ae])\b|^(?:please\s+)?(?:mark|tick|move|shift|postpone|push|reschedule|finished|completed|call|phone|ring|remind|visit|meet|buy|pay|collect|pick up)\s|\s(?:done|ho\s*gay[aie]|kar\s*(?:diya|di|liya|li)|हो गया|हो गई|कर दिया|कर ली)\s*[.!।]*$|\s(?:le|kharid|de|bhej)\s*(?:liya|liye|li|diya|diye|di)\s*[.!]*$|(?:har|every|हर)\s+(?:[\d०-९]+\s*)?(?:min|ghant|hour|hr|मिनट|घंट).*(?:yaad|remind|याद|ko\s+(?:bol|kaho|keh)|को\s+(?:बोल|कह))|(?:meeting|call|appointment|interview|exam|flight|train|मीटिंग|कॉल)\s+(?:hai|है)\s*[.!।]*$|^what did i do |\s\p{L}+n[aie]\s+hai(?=\s|[.!]|$)|(?:ना|नी|ने)\s+है(?=\s|[.!।]|$)|\s(?:ko|pe|par|को|पर)\s+(?:.+\s)?(?:kar|daa?l|rakh|shift|कर|डाल|रख)\S*(?:\s+(?:do|दो))?\s*[.!।]*$/iu,
    load: async () => (await import("./task-manager")).taskManager,
  },
  {
    key: "automations",
    // Also a line that is one without the word: "every day at 7 tell me the weather", "jab battery low ho to batao".
    words:
      /(?<![\p{L}\p{M}])(?:automations?|ऑटोमेशन\p{M}*|आटोमेशन|ऑटोमेशन्स|apne aap|अपने आप|by (?:itself|themselves|yourself)|on your own|set ?ups?|सेटअप|schedule(?:d)?|शेड्यूल|chalega|every|daily|weekdays|har|roz|when(?:ever)?|jab|हर|रोज़?|जब|battery|बैटरी|meeting se|next one)(?![\p{L}\p{M}])/iu,
    load: async () => (await import("./automation-manager")).automationManager,
  },
  {
    key: "connectors",
    words:
      /(?<![\p{L}\p{M}\p{N}_])(?:connectors?|my services|connect(?:ed|ion|ions)?|disconnect|integrations?|channels?|mcp|telegram|slack|discord|pair(?:ed|ing)?|unpair|unattended|without me|कनेक्टर(?:्स|ों)?|कनेक्ट|कनेक्शन|डिस्कनेक्ट|चैनल(?:्स|ों)?|एमसीपी|टेलीग्राम|टेलिग्राम|स्लैक|डिस्कॉर्ड|जोड़ो|जोड़|जुड़ा|जुड़े|फ़ोन पर|फोन पर|मेरे बिना)(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}])(?:jodo|jodu|juda|jod do|mera phone|mere phone|my phone|(?:from|on|to) (?:the |a )?phone|phone (?:par|pe|se)|mere bina)(?![\p{L}])/iu,
    load: async () => (await import("./connector-manager")).connectorManager,
  },
];

/** The names of the owner's own things in a section, for a line that says the name without the word ("House papers"). */
const ownNames = new Map<string, () => readonly string[]>();
export const nameSection = (key: string, names: () => readonly string[]): void =>
  void ownNames.set(key, names);
const spaced = (text: string) =>
  ` ${text
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()} `;
/** Only a name of two words or more: "Site" and "Bills" are everyday words too. */
export const saysName = (line: string, name: string): boolean => {
  const own = spaced(name);
  return own.trim().includes(" ") && spaced(line).includes(own);
};
const maybe = (section: SectionManager, line: string): boolean =>
  section.words.test(line) ||
  Boolean(
    ownNames
      .get(section.key)?.()
      .some((name) => saysName(line, name)),
  );

const NO =
  /^\s*(?:(?:no|nope|cancel|leave it|don'?t|nahi|nahin|na|mat kar(?:o|na)|rehne do|chhodo|jane do|नहीं|मत करो|रहने दो|छोड़ो)[\s,.!।]*)+$/iu;
const ASK_WAITS_MS = 5 * 60_000;
let asked: { key: string; at: number } | null = null;

/** A section asked something and waits for the answer. */
export const sectionWaits = (): boolean => asked !== null && Date.now() - asked.at < ASK_WAITS_MS;
/** A section's words are in the line, or a section waits for an answer. */
export const sectionNamed = (line: string): boolean =>
  sectionWaits() || SECTIONS.some((section) => maybe(section, line));

/** The answer of the first section that knows one of the lines (as typed, then as understood); null when none does. */
export async function manageSection(
  lines: readonly string[],
  options: SectionOptions = {},
): Promise<SectionResult | null> {
  const waiting = asked && Date.now() - asked.at < ASK_WAITS_MS ? asked.key : null;
  asked = null;
  // An order to open a page is carried out by the manager that can open one; a section only knows where its page is.
  if (lines[0] && OPENS_PAGE.test(lines[0]) && (await import("./page-order")).pageOrder(lines[0]))
    return null;
  const done = (key: string, result: SectionResult): SectionResult => {
    if (result.asks) asked = { key, at: Date.now() };
    return result;
  };
  for (const section of SECTIONS) {
    if (section.key !== waiting || !lines[0]) continue;
    const answered = await (await section.load()).answer?.(lines[0], options);
    if (answered) return done(section.key, answered);
    if (NO.test(lines[0]))
      return { handled: true, kind: "undo", ok: true, text: "All right, nothing was changed." };
  }
  for (const line of new Set(lines))
    for (const section of SECTIONS) {
      if (!maybe(section, line)) continue;
      const result = await (await section.load()).manage(line, options);
      if (result) return done(section.key, result);
    }
  return null;
}
