/**
 * What FRIDAY manages by chat and voice besides her six kinds of capability: prompts, packs, and every other section that
 * keeps the owner's own things. Each section has one manager with its own words; the turn asks them in this order before
 * the manager of the six kinds (tool-manager.ts), and the first one that knows the line answers it.
 *
 * Light on purpose: only the words stand here, a manager is loaded when a line uses them. To add a section, add a row.
 */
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
      /(?<![\p{L}\p{M}\p{N}_])(?:collections?|कलेक्शन(?:्स|स|ों)?|कलेक्शंस|संग्रह(?:ों)?)(?![\p{L}\p{M}\p{N}_])/iu,
    load: async () => (await import("./collection-manager")).collectionManager,
  },
  {
    key: "projects",
    words: /(?<![\p{L}\p{M}\p{N}_])(?:projects?|प्रोजेक्ट(?:्स|स|ों)?|परियोजना)(?![\p{L}\p{M}\p{N}_])/iu,
    load: async () => (await import("./project-manager")).projectManager,
  },
  {
    key: "automations",
    // Also a line that is one without the word: "every day at 7 tell me the weather", "jab battery low ho to batao".
    words:
      /(?<![\p{L}\p{M}])(?:automations?|ऑटोमेशन\p{M}*|आटोमेशन|ऑटोमेशन्स|apne aap|अपने आप|by (?:itself|themselves|yourself)|on your own|set ?ups?|सेटअप|schedule(?:d)?|शेड्यूल|chalega|every|daily|weekdays|har|roz|when(?:ever)?|jab|हर|रोज़?|जब|battery|बैटरी|meeting se)(?![\p{L}\p{M}])/iu,
    load: async () => (await import("./automation-manager")).automationManager,
  },
  {
    key: "connectors",
    words:
      /(?<![\p{L}\p{M}\p{N}_])(?:connectors?|connect(?:ed|ion|ions)?|disconnect|integrations?|channels?|mcp|telegram|slack|discord|pairing|unpair|unattended|without me|कनेक्टर(?:्स|ों)?|कनेक्ट|कनेक्शन|डिस्कनेक्ट|चैनल(?:्स|ों)?|एमसीपी|टेलीग्राम|टेलिग्राम|स्लैक|डिस्कॉर्ड|जोड़ो|जोड़|जुड़ा|जुड़े|फ़ोन पर|फोन पर|मेरे बिना)(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}])(?:jodo|juda|jod do|mera phone|my phone|mere bina)(?![\p{L}])/iu,
    load: async () => (await import("./connector-manager")).connectorManager,
  },
];

const ASK_WAITS_MS = 5 * 60_000;
let asked: { key: string; at: number } | null = null;

/** A section's words are in the line, or a section waits for an answer. */
export const sectionNamed = (line: string): boolean =>
  (asked !== null && Date.now() - asked.at < ASK_WAITS_MS) ||
  SECTIONS.some((section) => section.words.test(line));

/** The answer of the first section that knows one of the lines (as typed, then as understood); null when none does. */
export async function manageSection(
  lines: readonly string[],
  options: SectionOptions = {},
): Promise<SectionResult | null> {
  const waiting = asked && Date.now() - asked.at < ASK_WAITS_MS ? asked.key : null;
  asked = null;
  const done = (key: string, result: SectionResult): SectionResult => {
    if (result.asks) asked = { key, at: Date.now() };
    return result;
  };
  for (const section of SECTIONS) {
    if (section.key !== waiting || !lines[0]) continue;
    const answered = await (await section.load()).answer?.(lines[0], options);
    if (answered) return done(section.key, answered);
  }
  for (const line of new Set(lines))
    for (const section of SECTIONS) {
      if (!section.words.test(line)) continue;
      const result = await (await section.load()).manage(line, options);
      if (result) return done(section.key, result);
    }
  return null;
}
