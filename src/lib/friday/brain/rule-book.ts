/**
 * FRIDAY · the rule book, as the owner uses it
 *
 * The rules live in the identity store (identity.ts); here is what the Rules tab and the chat share: writing one down
 * with a reason when it cannot be, reading rules out of a file, and the ready-made rules he can take. Nothing ready-made
 * is on, or even stored, before he takes it.
 */
import {
  identity,
  inOrder,
  RULE_CHARS,
  RULE_LIMIT,
  type IdentityProfile,
  type IdentityRule,
  type RuleInput,
} from "./identity";
import { looksSensitive } from "./memory-policy";
import { stripLockedIdentityPatch } from "./project-identity";
import { EVERYWHERE, type RuleScope, type RuleWork } from "./rule-scope";

/** Why these words cannot be a rule, or "" when they can. */
export function ruleProblem(text: string): string {
  const words = text.trim();
  if (words.length < 4) return "Write what FRIDAY should do, in a few words.";
  if (words.length > RULE_CHARS)
    return `A rule holds at most ${RULE_CHARS} characters. Split it, or put it in the custom instructions.`;
  if (looksSensitive(words))
    return "This looks like a password, a key or a private number. Every model reads the rules, cloud ones too, so it is not saved here.";
  return "";
}

export type RuleSaved =
  { ok: true; rule: IdentityRule; known?: boolean } | { ok: false; why: string };

/** Writes a rule down. One that is already there is switched on again instead of being kept twice. */
export function createRule(input: RuleInput): RuleSaved {
  const why = ruleProblem(input.text);
  if (why) return { ok: false, why };
  const here = identity.sameRule(input.text, input.scope ?? EVERYWHERE);
  if (here) {
    if (!here.enabled && input.enabled !== false) identity.updateRule(here.id, { enabled: true });
    return { ok: true, rule: here, known: true };
  }
  if (identity.getSnapshot().rules.length >= RULE_LIMIT)
    return { ok: false, why: `The rule book is full (${RULE_LIMIT}). Remove a rule first.` };
  return { ok: true, rule: identity.addRule(input.text, input) };
}

/** "No, ", "that's wrong, ", "nahi, ": the head of a correction is about the answer before, not part of the rule. */
const CORRECTING =
  /^(?:(?:no|nah|nahi|nahin|arre|galat|wrong|not (?:like )?that|that'?s (?:wrong|not (?:it|right))|i (?:said|meant)|नहीं|गलत)[\s,.!:;-]+)+/iu;
const PROPOSED_LIMIT = 5;

/** FRIDAY proposes a rule out of what the owner corrected. It changes nothing before his yes; at most five wait. */
export function proposeRule(said: string): IdentityRule | null {
  const text = said.replace(/\s+/g, " ").trim().replace(CORRECTING, "").trim();
  const rules = identity.getSnapshot().rules;
  if (text.length > 200 || /\?\s*$/.test(text) || ruleProblem(text)) return null;
  if (identity.sameRule(text) || rules.filter((rule) => !rule.approved).length >= PROPOSED_LIMIT)
    return null;
  return identity.addRule(text, { source: "self" });
}

/** All rules in the order they are read; the number of a rule is its place here, on the page and in the chat. */
export const orderedRules = (): IdentityRule[] => inOrder(identity.getSnapshot().rules);

/** Moves a rule in the order. False when it already stands there. Where two rules disagree the higher one wins. */
export function moveRule(id: string, to: "up" | "down" | "first" | "last"): boolean {
  const order = orderedRules();
  const from = order.findIndex((rule) => rule.id === id);
  if (from < 0) return false;
  const last = order.length - 1;
  const target =
    to === "first"
      ? 0
      : to === "last"
        ? last
        : Math.min(last, Math.max(0, from + (to === "up" ? -1 : 1)));
  if (target === from) return false;
  const [rule] = order.splice(from, 1);
  order.splice(target, 0, rule!);
  const above = order[target - 1]?.priority;
  const below = order[target + 1]?.priority;
  const between =
    above === undefined
      ? Math.min(100, (below ?? 80) + 1)
      : below === undefined
        ? above - 1
        : (above + below) / 2;
  const fits =
    between >= 0 &&
    (above === undefined || between < above) &&
    (below === undefined || between > below);
  if (fits) identity.updateRule(id, { priority: between });
  else {
    // No room between the two: the whole order is written out again, evenly.
    const step = 100 / (order.length + 1);
    identity.putBack(...order.map((row, index) => ({ ...row, priority: 100 - step * index })));
  }
  return true;
}

/* ------------------------------------------------------------------ backup */

/** The rules as one file: his own rules in full, the built-in ones by their switch and place in the order. */
export type RulesFile = {
  kind: "friday.rules";
  version: 1;
  rules: IdentityRule[];
  builtIn: { id: string; enabled: boolean; priority: number }[];
  behaviour: Partial<IdentityProfile>;
};

export function exportRules(): RulesFile {
  const { profile, rules } = identity.getSnapshot();
  return {
    kind: "friday.rules",
    version: 1,
    rules: rules.filter((rule) => rule.source !== "seed"),
    builtIn: rules
      .filter((rule) => rule.source === "seed")
      .map(({ id, enabled, priority }) => ({ id, enabled, priority })),
    behaviour: stripLockedIdentityPatch({ ...profile } as Record<string, unknown>),
  };
}

/**
 * Reads a backup back and says how many of the owner's rules it held. A rule already here (same words, same place)
 * takes the file's switch and place in the order; the words of the built-in rules never come from a file.
 */
export function importRules(value: unknown): number {
  const file = (value && typeof value === "object" ? value : {}) as Partial<RulesFile>;
  if (file.kind !== "friday.rules" || !Array.isArray(file.rules)) return 0;
  const now = identity.getSnapshot().rules;
  const own = file.rules.filter(
    (rule) =>
      rule && typeof rule === "object" && typeof rule.text === "string" && rule.source !== "seed",
  );
  const back = own.map((rule) => {
    const here = identity.sameRule(rule.text, rule.scope);
    return here ? { ...rule, id: here.id } : rule;
  });
  const builtIn = (Array.isArray(file.builtIn) ? file.builtIn : []).flatMap((row) => {
    const here = now.find((rule) => rule.source === "seed" && rule.id === row?.id);
    return here
      ? [{ ...here, enabled: row.enabled !== false, priority: Number(row.priority) || 0 }]
      : [];
  });
  identity.putBack(...back, ...builtIn);
  if (file.behaviour && typeof file.behaviour === "object") identity.updateProfile(file.behaviour);
  return own.length;
}

/* ------------------------------------------------------------------ out of a file */

export type RulesRead = { rules: RuleInput[]; left: { text: string; why: string }[] };

/**
 * The rules of a file: a rules file FRIDAY wrote, or any text or Markdown with one rule per line or bullet. Headings,
 * code and tables are no rules. They come back switched off: a file is not the owner's word until he says so.
 */
export function readRulesFile(text: string): RulesRead {
  const out: RulesRead = { rules: [], left: [] };
  const take = (input: RuleInput) => {
    const why = ruleProblem(input.text);
    if (why) out.left.push({ text: input.text.slice(0, 80), why });
    else out.rules.push({ ...input, enabled: false });
  };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not a rules file: read as text below */
  }
  if (parsed && typeof parsed === "object") {
    const rows = (parsed as { rules?: unknown }).rules;
    for (const row of Array.isArray(rows) ? rows : [])
      if (row && typeof row === "object" && typeof (row as RuleInput).text === "string") {
        const { text: words, scope, when, topics } = row as RuleInput;
        take({
          text: words,
          ...(scope ? { scope } : {}),
          ...(when ? { when } : {}),
          ...(topics ? { topics } : {}),
        });
      }
    return out;
  }
  let code = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(raw)) {
      code = !code;
      continue;
    }
    if (code || /^\s*(?:#|\||<|---|===)/.test(raw)) continue;
    const line = raw
      .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, "")
      .replace(/^\[[ x]\]\s+/i, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if (line.length >= 8) take({ text: line });
  }
  return out;
}

/** Stores what a file held, switched off, and says how many are new. */
export function takeRules(rules: readonly RuleInput[]): { added: IdentityRule[]; known: number } {
  const added: IdentityRule[] = [];
  let known = 0;
  for (const input of rules) {
    if (identity.sameRule(input.text, input.scope ?? EVERYWHERE)) {
      known += 1;
      continue;
    }
    const saved = createRule({ ...input, enabled: false });
    if (saved.ok) added.push(saved.rule);
  }
  return { added, known };
}

/* ------------------------------------------------------------------ ready made */

export type ReadyRule = {
  id: string;
  /** Its short name, for the list and for the chat. */
  name: string;
  group: string;
  text: string;
  scope?: RuleScope;
  when?: "relevant";
  topics?: string[];
};

const work = (key: RuleWork): RuleScope => ({ kind: "work", work: key });
const app = (name: string): RuleScope => ({ kind: "app", name });

/** Rules worth having, by what they are for. Taking one stores it as the owner's own rule. */
export const READY_RULES: readonly ReadyRule[] = [
  {
    id: "answer-first",
    name: "Answer first",
    group: "Answers",
    text: "Give the answer in the first line. Reasons and details come after it, and only when they change what I should do.",
  },
  {
    id: "plain-words",
    name: "Plain words",
    group: "Answers",
    text: "Explain in everyday words. When a technical word is needed, say what it means in half a line.",
  },
  {
    id: "say-unsure",
    name: "Say when unsure",
    group: "Answers",
    text: "Say clearly which part of an answer you are sure of and which part is a guess, and how I could check it.",
  },
  {
    id: "next-step",
    name: "One next step",
    group: "Answers",
    text: "End a longer answer with the one step I should take next, not with a list of offers.",
  },
  {
    id: "indian-units",
    name: "Indian units and dates",
    group: "Answers",
    text: "Use rupees, lakh and crore, kilometres, degrees Celsius, Indian time and dates written day-month-year.",
  },
  {
    id: "disagree",
    name: "Tell me when I am wrong",
    group: "Answers",
    text: "When something I plan has a real flaw, say it plainly before you help me with it, and offer the better way.",
  },
  {
    id: "smallest-change",
    name: "Smallest change",
    group: "Coding",
    text: "Make the smallest change that fixes the cause. Do not reformat, rename or tidy code that has nothing to do with it.",
    scope: work("coding"),
  },
  {
    id: "read-first",
    name: "Read before editing",
    group: "Coding",
    text: "Read the file and the places that call it before you change code, and follow the style that is already there.",
    scope: work("coding"),
  },
  {
    id: "tests-with-code",
    name: "Tests with the code",
    group: "Coding",
    text: "Write or update the test together with the change, run it, and say its real result.",
    scope: work("coding"),
  },
  {
    id: "no-new-packages",
    name: "No new packages",
    group: "Coding",
    text: "Do not add a new package when the project or the language already has what is needed. If one is needed, say why first.",
    scope: work("coding"),
  },
  {
    id: "windows-commands",
    name: "Commands for Windows",
    group: "Coding",
    text: "Give terminal commands for Windows PowerShell, one per line, ready to paste.",
    scope: app("Terminal"),
  },
  {
    id: "no-secrets-in-code",
    name: "No secrets in code",
    group: "Coding",
    text: "Never write a password, a key or a token into code or a commit. Read it from the environment and say which name to set.",
    scope: work("coding"),
  },
  {
    id: "mail-short",
    name: "Short mails",
    group: "Writing and messages",
    text: "Write a mail in at most six short sentences: why I write, what I need, and by when. Put the subject on the first line.",
    scope: work("messages"),
  },
  {
    id: "mail-draft",
    name: "Show the draft first",
    group: "Writing and messages",
    text: "Show me the finished text of a mail or a message before anything is sent, with the name of the person it goes to.",
    scope: work("messages"),
  },
  {
    id: "reply-language",
    name: "Reply in their language",
    group: "Writing and messages",
    text: "Answer a message in the language it was written in, and keep its level of politeness.",
    scope: work("messages"),
  },
  {
    id: "my-voice",
    name: "Sound like me",
    group: "Writing and messages",
    text: "When you improve my text, keep my words and my tone. Fix mistakes and unclear places only, and list what you changed.",
    scope: work("writing"),
  },
  {
    id: "no-filler",
    name: "No filler words",
    group: "Writing and messages",
    text: "Leave out grand words and stock phrases. Short sentences, concrete facts, active verbs.",
    scope: work("writing"),
  },
  {
    id: "money-steps",
    name: "Show the sum",
    group: "Money",
    text: "Show how an amount was worked out, step by step, and add it up a second time before you give the total.",
    scope: work("money"),
  },
  {
    id: "money-year",
    name: "Indian financial year",
    group: "Money",
    text: "A year means the financial year from April to March, and a tax rate is always given with the year it holds for.",
    scope: work("money"),
  },
  {
    id: "money-format",
    name: "Amounts the Indian way",
    group: "Money",
    text: "Write amounts with the rupee sign and Indian grouping, like ₹1,25,000, and keep paise only where the bill has them.",
    scope: work("money"),
  },
  {
    id: "excel-formula",
    name: "Formula with its cell",
    group: "Money",
    text: "Give the exact formula and the cell it goes in, then one line on what it does.",
    scope: app("Excel"),
  },
  {
    id: "teach-hint",
    name: "Hints before the answer",
    group: "Study and research",
    text: "When I am learning, give me a hint first and let me try. Show the full solution when I ask or after two tries.",
    scope: work("study"),
  },
  {
    id: "teach-example",
    name: "One example each",
    group: "Study and research",
    text: "Explain a new idea with one example from daily life in India, then ask me one question to see if I got it.",
    scope: work("study"),
  },
  {
    id: "sources",
    name: "Always with sources",
    group: "Study and research",
    text: "Name the source and its date for every fact you looked up, and say when two sources disagree.",
    scope: work("research"),
  },
  {
    id: "compare-table",
    name: "Compare in a table",
    group: "Study and research",
    text: "Compare options in one small table with price, the main strength and the main weakness, then say which one you would take.",
    scope: work("research"),
    when: "relevant",
    topics: ["compare", "comparison", "better", "tulna", "तुलना", "vs"],
  },
  {
    id: "files-keep",
    name: "Never lose a file",
    group: "Files and PC",
    text: "Move or rename instead of deleting, never overwrite a file with the same name, and tell me where everything went.",
    scope: work("files"),
  },
  {
    id: "files-names",
    name: "Clear file names",
    group: "Files and PC",
    text: "Name new files with the date first (2026-04-30), then what it is, without spaces at the ends or special characters.",
    scope: work("files"),
  },
  {
    id: "pc-explain",
    name: "Say what a fix changes",
    group: "Files and PC",
    text: "Before you repair something on this PC, say in one line what will change and how it can be undone.",
    scope: work("pc"),
  },
  {
    id: "meeting-actions",
    name: "Who does what by when",
    group: "Meetings and planning",
    text: "Close the notes of a meeting with a list of who does what by when, and mark what was left open.",
    scope: work("meetings"),
  },
  {
    id: "plan-three",
    name: "At most three things",
    group: "Meetings and planning",
    text: "Plan at most three big things for a day, put the hardest one first, and leave free time between them.",
    scope: work("planning"),
  },
  {
    id: "plan-dates",
    name: "Real dates",
    group: "Meetings and planning",
    text: "Write a real date and time in a plan, never only “next week” or “soon”.",
    scope: work("planning"),
  },
  {
    id: "spoken-short",
    name: "Short when spoken",
    group: "Auto mode",
    text: "Say at most two sentences aloud. If there is more, say so and put it on the screen.",
    scope: work("spoken"),
  },
  {
    id: "spoken-numbers",
    name: "Numbers for the ear",
    group: "Auto mode",
    text: "Round numbers when you speak them, and never read out links, codes or file paths.",
    scope: work("spoken"),
  },
];

/** The rule of the book that came from a ready-made one, also when it was taken by its words. */
export function takenAs(
  ready: ReadyRule,
  rules: readonly IdentityRule[],
): IdentityRule | undefined {
  return rules.find((rule) => rule.from === ready.id) ?? identity.sameRule(ready.text, ready.scope);
}

export const takeReady = (ready: ReadyRule): RuleSaved =>
  createRule({
    text: ready.text,
    from: ready.id,
    ...(ready.scope ? { scope: ready.scope } : {}),
    ...(ready.when ? { when: ready.when } : {}),
    ...(ready.topics ? { topics: ready.topics } : {}),
  });
