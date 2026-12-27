/**
 * FRIDAY · baseline responder
 *
 * FRIDAY's own brain, before any AI model is involved.
 *
 * This layer is what makes her never empty-handed: greetings, small talk,
 * "who are you" / "what can you do", thanks, deterministic maths, unit and
 * temperature conversion, date/time, local knowledge recall and direct
 * capability execution ("open Notepad") are all answered or executed here, in
 * milliseconds, with no model call at all.
 *
 * Anything genuinely open-ended is explicitly NOT handled here — it is handed
 * off to the model router, and when no model can answer the handoff message is
 * honest and specific instead of a bare failure block.
 *
 * Nothing in this file fakes a model answer, and nothing in it pretends an
 * action succeeded: every action reports the real tool result.
 */

import { affect } from "./affect";
import { identity } from "./identity";
import { brainKnowledge } from "./knowledge-base";
import { capabilityRegistry } from "./capability-registry";
import { diagnoseError, formatEntry, searchExpertise } from "./expertise";
import { saysNotTo } from "./capability-words";
import { answerSelf, selfTopic } from "./self-questions";
import { comfortReply, correctMoodReading } from "./comfort";
import {
  forgetPhrasings,
  forgetShortcut,
  listShortcuts,
  parseShortcutTeaching,
  teachShortcut,
} from "./intent-memory";
import { diagnose, guidance, looksLikeFailure, prefersHinglish } from "./error-intelligence";
import { answerFormatQuestion } from "./format-atlas";
import {
  describeSelfReport,
  inspectSelf,
  inspectSelfComplete,
  inspectSourceHealth,
} from "./self-diagnosis";
import { currentVoiceHealth, describeVoiceHealth, repairVoice } from "../voice-health";
import {
  describeLiveSelf,
  describeSections,
  explainFeature,
  findFeature,
  looksLikeFeatureQuestion,
  looksLikeSelfStatusQuestion,
} from "./app-guide";
import {
  describeBattery,
  describeDisks,
  describeLoad,
  describeMachine,
  describeNetwork,
} from "./pc-awareness";
import { ledger } from "../self/task-ledger";
import {
  checkUncertainty,
  explainDecision,
  learningSummary,
  DECISION_ASK,
  FACT_ASK,
  LEARNING_ASK,
} from "./decision-trace";
import { connectorDigest, connectorTools, knownConnectors } from "../connectors";
import { connectorMentioned } from "./connector-router";
import { describeWorkflow, WORKFLOW_ASK } from "./workflow-introspection";
import { takeDiagramExplanation } from "../flow-diagram";
import { readFlowIntent } from "../flow-tools";
import { readSettingsIntent } from "./settings-intents";
import { looksLikeLockedWiringSwitch, looksLikeWiringQuestion } from "../wiring-ask";
import { socialLine, type SocialContext, type SocialKind } from "../conversation-style";
import { backgroundNotice, replyForm } from "../voice-session";
import { handleOwnerWork } from "../owner-work";
import { personalDesk } from "../personal-desk";
import { describeUserProfile } from "./user-profile";
import { describeFridayBehaviour } from "./identity";
import { PROJECT_IDENTITY } from "./project-identity";
import { extractTerminalRun } from "../terminal-command";
import { selfLifecycleAction } from "../app-control";
import { observeTerminalState, terminalLookRequested } from "./terminal-observe";
import { extractSandboxRun } from "../sandbox-command";
import { observeSandboxState, sandboxLookRequested } from "./sandbox-observe";
import { observeLogsState, logsLookRequested } from "./logs-observe";
import {
  atlasLookRequested,
  describePcHealth,
  describeSelfAtlas,
  pcHealthLookRequested,
} from "./atlas-observe";
import { observeTasksState, tasksLookRequested } from "./tasks-observe";
import { observeDoctorState, doctorLookRequested } from "./doctor-observe";
import { observeInstallerState, installerLookRequested } from "./installer-observe";
import { observeBrowserState, browserLookRequested } from "./browser-observe";
import { describePcAwareness, pcAwarenessKind } from "./apps-observe";

/** "what is connected / my calendar / my github …" — asks about outside services. */
const CONNECTOR_ASK =
  /\b(connector|connectors|connected (service|services|accounts?)|which services|integrations?)\b/i;

export type BaselineKind =
  | "greeting"
  | "smalltalk"
  | "identity"
  | "capabilities"
  | "thanks"
  | "math"
  | "convert"
  | "datetime"
  | "knowledge"
  | "expertise"
  | "diagnosis"
  | "guide"
  | "action"
  | "machine"
  | "trace"
  | "learning"
  | "workflow"
  | "settings"
  | "unsure"
  | "handoff";

export type BaselineAction = {
  /**
   * "tool" runs a kernel tool; "skill" invokes one of FRIDAY's own skills;
   * "connector" calls one declared action on a connected external service.
   */
  kind?: "tool" | "skill" | "connector";
  /** Kernel tool name, e.g. "app.launch" — or the skill id / connector tool name. */
  tool: string;
  args: Record<string, unknown>;
  /** Safe tools run silently; write/exec tools wait for the owner. */
  risk: "safe" | "write" | "exec";
  label: string;
};

export type BaselineReply = {
  /** True when FRIDAY answers herself and no model is needed. */
  handled: boolean;
  kind: BaselineKind;
  text: string;
  action?: BaselineAction;
  /**
   * Set when the answer needs one real async read (live hardware, network,
   * battery). The caller awaits it; the text is still FRIDAY's own, no model.
   */
  resolve?: () => Promise<string>;
  /** 0..1 — how sure the baseline layer is that this is its job. */
  confidence: number;
};

const HANDOFF: BaselineReply = { handled: false, kind: "handoff", text: "", confidence: 0 };

/* ------------------------------------------------------------------- tone */

/**
 * Personality is one layer that wraps both baseline and model answers: the
 * words change with her real internal state, who she is never does.
 */
export function tone(): { opener: string; clipped: boolean } {
  const { mood, failures } = affect.getSnapshot();
  if (mood === "concerned" || mood === "frustrated" || mood === "cautious" || failures >= 2)
    return { opener: "", clipped: true };
  if (mood === "happy" || mood === "excited" || mood === "satisfied")
    return { opener: "", clipped: false };
  if (mood === "empathetic") return { opener: "", clipped: true };
  return { opener: "", clipped: mood === "focused" };
}

/** Applies FRIDAY's voice to a baseline sentence — never adds fake warmth. */
function say(text: string): string {
  const { clipped } = tone();
  return clipped ? text.replace(/\s+—\s+happy to help\.?$/i, "").trim() : text;
}

/* --------------------------------------------------------- deterministic  */

const NUM = /-?\d+(?:\.\d+)?/;

/** Safe arithmetic: tokenised and evaluated by hand. `eval` is never used. */
export function evaluateMath(expression: string): number | null {
  const cleaned = expression.replace(/[×x]/gi, "*").replace(/÷/g, "/").replace(/\s+/g, "");
  if (!/^[-+*/^().\d%]+$/.test(cleaned) || !/\d/.test(cleaned)) return null;
  if (!/[-+*/^%]/.test(cleaned)) return null;

  const tokens = cleaned.match(/\d+(?:\.\d+)?|[-+*/^()%]/g);
  if (!tokens) return null;

  const prec: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "%": 2, "^": 3 };
  const out: (number | string)[] = [];
  const ops: string[] = [];
  let previous: string | null = null;

  for (const token of tokens) {
    if (/^\d/.test(token)) {
      out.push(Number(token));
    } else if (token === "(") {
      ops.push(token);
    } else if (token === ")") {
      while (ops.length && ops[ops.length - 1] !== "(") out.push(ops.pop()!);
      if (!ops.length) return null;
      ops.pop();
    } else {
      // Unary minus (start of the expression or right after another operator).
      if (token === "-" && (previous === null || previous === "(" || prec[previous])) out.push(0);
      while (
        ops.length &&
        ops[ops.length - 1] !== "(" &&
        prec[ops[ops.length - 1]!]! >= prec[token]!
      ) {
        out.push(ops.pop()!);
      }
      ops.push(token);
    }
    previous = token;
  }
  while (ops.length) {
    const op = ops.pop()!;
    if (op === "(") return null;
    out.push(op);
  }

  const stack: number[] = [];
  for (const item of out) {
    if (typeof item === "number") {
      stack.push(item);
      continue;
    }
    const b = stack.pop();
    const a = stack.pop();
    if (a === undefined || b === undefined) return null;
    if (item === "+") stack.push(a + b);
    else if (item === "-") stack.push(a - b);
    else if (item === "*") stack.push(a * b);
    else if (item === "/") stack.push(b === 0 ? NaN : a / b);
    else if (item === "%") stack.push(b === 0 ? NaN : a % b);
    else if (item === "^") stack.push(a ** b);
    else return null;
  }
  const value = stack.length === 1 ? stack[0]! : null;
  return value === null || !Number.isFinite(value) ? null : value;
}

type Unit = { aliases: string[]; base: number; family: string; label: string };

const UNITS: Unit[] = [
  { aliases: ["mm", "millimetre", "millimeter"], base: 0.001, family: "length", label: "mm" },
  { aliases: ["cm", "centimetre", "centimeter"], base: 0.01, family: "length", label: "cm" },
  { aliases: ["m", "metre", "meter", "metres", "meters"], base: 1, family: "length", label: "m" },
  {
    aliases: ["km", "kilometre", "kilometer", "kilometres"],
    base: 1000,
    family: "length",
    label: "km",
  },
  { aliases: ["in", "inch", "inches"], base: 0.0254, family: "length", label: "in" },
  { aliases: ["ft", "foot", "feet"], base: 0.3048, family: "length", label: "ft" },
  { aliases: ["mi", "mile", "miles"], base: 1609.344, family: "length", label: "mi" },
  { aliases: ["g", "gram", "grams"], base: 0.001, family: "mass", label: "g" },
  {
    aliases: ["kg", "kilo", "kilos", "kilogram", "kilograms"],
    base: 1,
    family: "mass",
    label: "kg",
  },
  { aliases: ["lb", "lbs", "pound", "pounds"], base: 0.45359237, family: "mass", label: "lb" },
  { aliases: ["oz", "ounce", "ounces"], base: 0.028349523, family: "mass", label: "oz" },
  { aliases: ["kb"], base: 1 / 1024 / 1024, family: "data", label: "KB" },
  { aliases: ["mb"], base: 1 / 1024, family: "data", label: "MB" },
  { aliases: ["gb"], base: 1, family: "data", label: "GB" },
  { aliases: ["tb"], base: 1024, family: "data", label: "TB" },
  { aliases: ["s", "sec", "secs", "second", "seconds"], base: 1, family: "time", label: "s" },
  { aliases: ["min", "mins", "minute", "minutes"], base: 60, family: "time", label: "min" },
  { aliases: ["h", "hr", "hrs", "hour", "hours"], base: 3600, family: "time", label: "h" },
  { aliases: ["d", "day", "days"], base: 86400, family: "time", label: "d" },
];

const unitFor = (token: string): Unit | null =>
  UNITS.find((unit) => unit.aliases.includes(token.toLowerCase())) ?? null;

const round = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));

/** "5 feet 7 inch in cm", "2 hours 30 min to minutes": two parts of one amount. */
const TWO_PARTS = new RegExp(
  `(\\d+(?:\\.\\d+)?)\\s*([a-z]{1,12})\\s*(?:and\\s+|aur\\s+)?(\\d+(?:\\.\\d+)?)\\s*([a-z]{1,12})\\s*(?:to|in|into|ko|me|mein)\\s*([a-z]{1,12})\\b`,
  "i",
);

/** Real unit + temperature conversion. Returns null when it is not a conversion. */
export function convert(text: string): string | null {
  const parts = TWO_PARTS.exec(text);
  const [big, small, goal] = parts ? [parts[2]!, parts[4]!, parts[5]!].map(unitFor) : [];
  if (
    parts &&
    big &&
    small &&
    goal &&
    new Set([big.family, small.family, goal.family]).size === 1
  ) {
    const sum = Number(parts[1]) * big.base + Number(parts[3]) * small.base;
    return `${round(Number(parts[1]))} ${big.label} ${round(Number(parts[3]))} ${small.label} is ${round(sum / goal.base)} ${goal.label}.`;
  }
  const temp = text.match(
    new RegExp(
      `(${NUM.source})\\s*(?:°\\s*)?(c|celsius|f|fahrenheit|k|kelvin)\\b[^a-z]*(?:to|in|into)\\s*(?:°\\s*)?(c|celsius|f|fahrenheit|k|kelvin)\\b`,
      "i",
    ),
  );
  if (temp) {
    const value = Number(temp[1]);
    const from = temp[2]!.toLowerCase()[0]!;
    const to = temp[3]!.toLowerCase()[0]!;
    const celsius = from === "c" ? value : from === "f" ? ((value - 32) * 5) / 9 : value - 273.15;
    const result = to === "c" ? celsius : to === "f" ? (celsius * 9) / 5 + 32 : celsius + 273.15;
    const unit = (u: string) => (u === "c" ? "°C" : u === "f" ? "°F" : "K");
    return `${round(value)}${unit(from)} is ${round(result)}${unit(to)}.`;
  }

  const match = text.match(
    new RegExp(`(${NUM.source})\\s*([a-z]{1,12})\\s*(?:to|in|into)\\s*([a-z]{1,12})\\b`, "i"),
  );
  if (!match) return null;
  const from = unitFor(match[2]!);
  const to = unitFor(match[3]!);
  if (!from || !to || from.family !== to.family) return null;
  const value = Number(match[1]);
  return `${round(value)} ${from.label} is ${round((value * from.base) / to.base)} ${to.label}.`;
}

/* --------------------------------------------------------------- matchers */

const GREETING =
  /^(?:hi|hii+|hey|hello|yo|hola|namaste|namaskar|namaskaar|suprabhat|hlo|नमस्ते|नमस्कार|सुप्रभात|good\s+(?:morning|afternoon|evening))[\s!.,।]*$/i;
const THANKS =
  /^(?:thanks|thank you|thx|ty|shukriya|dhanyavaad|dhanyavad|धन्यवाद|शुक्रिया|great|perfect|nice|awesome|good job|well done)[\s!.,।]*$/i;
export const HOW_ARE_YOU =
  /^(?:(?:hey|hi|aur|and|और|friday|tum|tu|aap|तुम|तू|आप)[\s,]+){0,2}(?:how are you|how'?s it going|kaisi (?:ho|hain?)|kaise (?:ho|hain?)|kya haal hai|kya chal raha hai|कैसे (?:हो|हैं)|कैसी (?:हो|हैं)|क्या हाल है|you (?:there|awake|up))(?:[\s,]+(?:today|doing|now|friday|tum|aap|aaj|yaar|तुम|आप|आज|यार)){0,2}[\s!.,?।]*$/i;
const WHO_ARE_YOU = /\b(who are you|what are you|your name|tum kaun ho|introduce yourself)\b/i;
const WHO_OWNS =
  /\b(who owns (you|friday)|who made you|who created you|who (is|'s) your (owner|creator|maker)|kisne (banaya|banayi)|copyright|publisher)\b/i;
const WHAT_CAN_YOU_DO =
  /\b(what can you do|what do you do|your (abilities|capabilities|features)|help me with|what are you able)\b/i;
const WHAT_I_DO =
  "I can talk with you, open and control things on this PC, look things up, remember what matters and work with your tools.";
const BYE =
  /^(?:bye|goodbye|good\s*night|gn|see you|alvida|shubh ratri|अलविदा|शुभ रात्रि)[\s!.,।]*$/i;
const ACK =
  /^(?:(?:chalo|haan|acc?ha|ok)[\s,]+)?(?:ok|okay|okk+|got it|h+m+|acc?h+a+|theek hai|thik hai|sahi hai|haan(?: ji)?|ji|samajh gaya|samajh gayi|ठीक|हाँ|ठीक है|अच्छा|सही है|जी)[\s!.,।]*$/i;
const SMALLTALK =
  /^(?:what(?:'| i)?s up|you there|क्या चल रहा है|aur batao|kya chal raha hai yaar)[\s!.,।]*$/i;
/** What a clock question is made of: at least one word that asks for the time or the day, and nothing but small words around it. */
const CLOCK_CORE =
  /^(?:time|date|day|din|tarikh|taarikh|tareekh|samay|baje|समय|तारीख|दिन|बजे|टाइम)$/u;
const CLOCK_AROUND = new Set(
  (
    "what whats which is it its the a now right current exact exactly today todays aaj abhi kya kitne kitna hai hain hua ho raha gaya " +
    "batao bata bataiye do tell me please plz and aur kaun kaunsa kaunsi sa si ki ka ko friday zara jara hey you know can hota " +
    "क्या कितने कितना है हैं हुआ हो रहा गया बताओ बता दो और कौन कौनसा सा सी की का को आज अभी ज़रा जरा"
  ).split(" "),
);

/**
 * The whole line asks for the clock ("what time is it", "aaj kya din hai", "आज कौन सा दिन है"). A line that only holds
 * the word ("weather today", "aaj ki khabar", "files modified today") is about something else and is left alone.
 */
export function asksForClock(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/['’]s\b/g, "s")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  if (!words.length || words.length > 10) return false;
  if (/^(?:friday )?what(?:s| is) today$/.test(words.join(" "))) return true;
  return (
    words.some((word) => CLOCK_CORE.test(word)) &&
    words.every((word) => CLOCK_CORE.test(word) || CLOCK_AROUND.has(word))
  );
}

const TIME_ASK = /(?:^|\s)(?:time|baje|samay|समय|बजे|टाइम)(?=\s|$)/iu;
/** The part of the day a Hindi clock time is said with. */
const partOfDay = (hour: number): [roman: string, hindi: string] =>
  hour >= 4 && hour < 12
    ? ["subah", "सुबह"]
    : hour >= 12 && hour < 16
      ? ["dopahar", "दोपहर"]
      : hour >= 16 && hour < 20
        ? ["shaam", "शाम"]
        : ["raat", "रात"];

/** The clock as a person says it, in his language: the time when he asked for the time, the day when he asked for that. */
export function clockLine(asked: string, now: number): string {
  const at = new Date(now);
  const day = (locale: string) =>
    at.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });
  const form = replyForm(asked);
  if (form === "en") {
    const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return `It's ${time} on ${day("en-GB").replace(",", "")} ${at.getFullYear()}.`;
  }
  const [roman, hindi] = partOfDay(at.getHours());
  const time = `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (form === "hi")
    return TIME_ASK.test(asked) ? `अभी ${hindi} के ${time} बजे हैं।` : `आज ${day("hi-IN")} है।`;
  return TIME_ASK.test(asked)
    ? `Abhi ${roman} ke ${time} baje hain.`
    : `Aaj ${at.toLocaleDateString("en-GB", { weekday: "long" })} hai, ${at.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.`;
}

const COUNTED: Record<string, number> = {
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  एक: 1,
  दो: 2,
  तीन: 3,
  चार: 4,
  पाँच: 5,
  पांच: 5,
  छह: 6,
  सात: 7,
  आठ: 8,
  नौ: 9,
  दस: 10,
};
const DAY_AHEAD = [
  /^(\S+)\s+(din|haft[ae]|दिन|हफ़?्ते)\s+(baad|pehle|बाद|पहले)\s+(?:(?:kaun\s*s[aei]|kya|kaunsi|कौन\s*सा|क्या)\s+)?(?:din|date|tarikh|taarikh|दिन|तारीख)\s+(?:hai|hoga|hogi|tha|thi|kya\s+hai|है|होगा|होगी|था|थी)$/iu,
  /^(?:what|which)\s+(?:day|date)\s+(?:is|will\s+it\s+be|was(?:\s+it)?)\s+(?:it\s+)?(?:in\s+)?(\S+)\s+(days?|weeks?)(?:\s+(from\s+now|ago|from\s+today))?$/i,
];
/** "Teen din baad kaunsa din hai", "what day is it in 10 days". */
export function dayAhead(text: string, now: number): string | null {
  const hit = DAY_AHEAD.map((pattern) => pattern.exec(text)).find(Boolean);
  if (!hit) return null;
  const count = COUNTED[hit[1]!.toLowerCase()] ?? Number(hit[1]);
  if (!Number.isInteger(count) || count < 1 || count > 3660) return null;
  const back = /^(?:pehle|पहले|ago)$/iu.test(hit[3] ?? "");
  const at = new Date(now);
  at.setDate(
    at.getDate() + count * (/^(?:haft|हफ|week)/iu.test(hit[2]!) ? 7 : 1) * (back ? -1 : 1),
  );
  return `${at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`;
}

const CLOCK_IN = [
  /^(?:what(?:'s| is)?\s+)?(?:the\s+)?(?:current\s+)?time(?:\s+is\s+it)?(?:\s+now)?\s+in\s+([\p{L} .'-]{2,40}?)(?:\s+(?:now|right now|today))?$/iu,
  /^([\p{L} .'-]{2,40}?)\s+(?:me|mein)\s+(?:abhi\s+)?(?:kya time|time kya|kitne baje)(?:\s+(?:hai|hain|hua|hua hai|ho raha hai))?$/iu,
];
/** Cities people name that the time zone database keeps under another city. */
const CITY_ZONE: Record<string, string> = {
  india: "Asia/Kolkata",
  delhi: "Asia/Kolkata",
  "new delhi": "Asia/Kolkata",
  mumbai: "Asia/Kolkata",
  bangalore: "Asia/Kolkata",
  bengaluru: "Asia/Kolkata",
  chennai: "Asia/Kolkata",
  jaipur: "Asia/Kolkata",
  japan: "Asia/Tokyo",
  uk: "Europe/London",
  england: "Europe/London",
  france: "Europe/Paris",
  germany: "Europe/Berlin",
  uae: "Asia/Dubai",
  beijing: "Asia/Shanghai",
  china: "Asia/Shanghai",
  washington: "America/New_York",
  boston: "America/New_York",
  "san francisco": "America/Los_Angeles",
  seattle: "America/Los_Angeles",
  california: "America/Los_Angeles",
};

/** The clock of another city, or null when the line does not ask for one or the city is not known here. */
export function clockElsewhere(text: string, now = Date.now()): string | null {
  const place = CLOCK_IN.map((re) => re.exec(text)?.[1]?.trim()).find(Boolean);
  if (!place) return null;
  const name = place.toLowerCase();
  let zone = CITY_ZONE[name];
  if (!zone) {
    try {
      zone = Intl.supportedValuesOf("timeZone").find(
        (id) => id.split("/").pop()!.replace(/_/g, " ").toLowerCase() === name,
      );
    } catch {
      zone = undefined;
    }
  }
  if (!zone) return null;
  const shown = new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(now));
  return `In ${place} it's ${shown} (${zone}).`;
}

/** Words only a sentence has: Hinglish and Hindi grammar anywhere, or English small words after a verb a shell also has. */
const HINDI_GRAMMAR =
  /(?:^|\s)(?:ka|ki|ke|ko|me|mein|se|par|kya|hai|hain|karo|kar|batao|dikhao|banao|badlo|lagao|hatao|kholo|padho|nikalo|kitn[aei]|kaun|kahan|raha|rahi|[\u0900-\u097F]+)(?=\s|$|[?।])/iu;
const SENTENCE_VERB =
  /^(?:please\s+)?(?:copy|move|sort|make|cat|find|net|more|type|print|start|time|date|rename|ren|convert|tree|where|which)\s.*\b(?:to|for|these|this|the|my|me|with|from|into|and|please|karo)\b/i;
const NAMES_A_SHELL =
  /\b(?:cmd|command|commands|powershell|pwsh|terminal|shell|bash|wsl|execute)\b|^\s*(?:please\s+)?run\s/i;
/** Two plain paths and nothing else ("move a.txt b.txt") is a command line, not a sentence. */
const PATHS_ONLY = /^(?:\S+)(?:\s+(?:-\S+|\/\w\b|"[^"]+"|\S*[.\\/:]\S*))+$/;

/**
 * A request said in words that only begins like a command line: "C:\\work ka backup D:\\backup me lo", "copy \"hi\" to
 * the clipboard", "net nahi chal raha". It is never handed to a shell as it stands; the tool router reads it.
 */
export function saidInWords(text: string): boolean {
  const line = text.trim();
  if (NAMES_A_SHELL.test(line)) return false;
  const bare = line.replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, " x ");
  if (HINDI_GRAMMAR.test(bare)) return true;
  return SENTENCE_VERB.test(bare) && !PATHS_ONLY.test(line);
}

/** The line is about one named file or link ("what is written in receipt.png"), not about what she can read. */
const ABOUT_ONE_FILE = /https?:\/\/\S|[\p{L}\p{N}_-]\.[a-z0-9]{2,5}(?=\s|$|[?.,!])/iu;
/** Words of this machine in a request about something else on it. */
const NOT_THE_MACHINE = /\brecordings?\b|\blayouts?\b|\bfolder (?:tree|structure)\b|[A-Za-z]:\\\S/i;

/** Things "start" and "open" name that are no program: a toolkit, a project command, a page or a folder owns them. */
const NOT_AN_APP =
  /\b(?:stopwatch|pomodoro|timer|countdown|alarm|recording|screen record\w*|backup|tests?|lint|typecheck|scripts?|service|container|\S+ settings?|folder|layout|query|scan|slideshow|download|downloads)\b/i;
/** "Run it", "close that": a word that points names no program. */
const POINTS = /^(?:it|this|that|them|these|those|(?:this|that)\s+one)$/i;
const OPEN_APP =
  /^(?:please\s+)?(open|launch|start|run)\s+(?:the\s+)?([a-z0-9 ._-]{2,40}?)(?:\s+(?:app|application|for me|please))?[\s.!]*$/i;
const CLOSE_APP =
  /^(?:please\s+)?(close|quit|exit)\s+(?:the\s+)?([a-z0-9 ._-]{2,40}?)(?:\s+(?:app|application|window))?[\s.!]*$/i;
const FOCUS_APP =
  /^(?:please\s+)?(focus|switch to|bring up)\s+(?:the\s+)?([a-z0-9 ._-]{2,40})[\s.!]*$/i;
const LIST_WINDOWS = /\b(what(?:'s| is)? open|list (my )?(open )?windows|which apps are open)\b/i;
const LIST_PHONES =
  /^(?!.*\b(?:network|wi-?fi|bluetooth|printers?)\b).*\b(list|show|which)\b.*\b(phone|android|device)s?\b/i;
const LIST_BT = /\b(bluetooth)\b.*\b(list|paired|devices)\b|\blist bluetooth\b/i;
const RECALL =
  /\b(do you remember|what do you know about|remind me (?:what|who|where|when|which|why|how)|what did i (say|tell you)|my (preference|setting)s?)\b/i;
const ABOUT_YOU =
  /\b(what do you know about me|what do you remember about me|who am i|mere baare me|mujhe kya (yaad|pata)|kya yaad hai mere)\b/i;
const FRIDAY_BEHAVE =
  /\b(how (should|do) you (talk|behave|reply)|your (tone|behaviour|behavior|personality settings)|how are you (set|configured) to (talk|reply))\b/i;

/* Real PC awareness — every one of these is answered from a live measurement. */
const DISK_ASK =
  /\b(disk|drive|storage|space|ssd|hdd|c drive|kitni jagah)\b.*\b(free|left|space|full|status|kitna)\b|\b(how much (disk|storage|space))\b|\bfree space\b/i;
const LOAD_ASK =
  /\b(cpu|ram|memory|gpu|vram|load|usage|temperature|performance)\b.*\b(usage|load|status|now|kitna|how much|percent|free|hot)\b|\bhow (busy|loaded) (is|are)\b|\bsystem load\b/i;
const NETWORK_ASK =
  /\b(internet|network|wifi|wi-fi|connection|online|offline|speed|latency|ping)\b.*\b(status|working|up|down|speed|fast|slow|kaisa|check)\b|\b(am i online|is the internet)\b|\binternet speed\b/i;
const BATTERY_ASK = /\b(battery|charge|charging|power level|plugged in)\b/i;
const MACHINE_ASK =
  /\b(how('?s| is) (my|the) (pc|laptop|machine|computer|system))\b|\b(pc|machine|system) (status|overview|report)\b|\bhardware status\b/i;

/** "Is anything wrong?" — answered from her own live self-inspection. */
const SELF_CHECK =
  /\b(what(?:'s| is) wrong|any (problems|issues|errors)|are you (ok|okay|healthy)|health check|diagnose (yourself|the app|the system)|status of (the )?(app|system|yourself)|system status|kya problem|sab (?:kuch )?(?:theek|thik)|friday (?:ka |ki )?(?:status|haal|health)|(?:tum |friday )(?:theek|thik|ok) (?:ho|hai))\b/i;

/**
 * "Why can't you talk in voice?", "tumhari voice check karo", "can you hear me?"
 * A question about her own voice or hearing that names a problem or a check.
 * Answered from the live Auto session (voice-health), never from a guess.
 */
const VOICE_SUBJECT =
  /\b(voice|awaaz|aawaz|awaz|mic|microphone|hear(?:ing)?|listen(?:ing)?|speak(?:ing)?|speech|stt|whisper|sun(?:ti|te|na|ne)?|bol(?:ti|te|na|ne)?|baat)\b/i;
const VOICE_PROBLEM =
  /\b(kyu|kyun|kyon|why|check|thik|theek|fix|problem|issue|issues|not working|doesn'?t work|isn'?t working|can'?t|cannot|nahi|nhi|kaam|work(?:ing)?|wrong|broken|dead|status|which|what|kaun|kaunsa|kis|model|using|use|ready|can you|are you|kya tum|chal)\b/i;
/** "Fix your voice", "tumhari awaaz theek karo": a request to mend it, not only to explain it. */
const VOICE_FIX =
  /\b(fix|repair|heal|reset|restart|reload|theek\s*kar|thik\s*kar|sahi\s*kar|sudhar)\w*/i;
const VOICE_SELF =
  /\b(you|your|yourself|tum|tumhari|tumhara|tumare|tumhe|aap|aapki|friday)\b|\b(rahi|sakti|karti)\s+ho\b/i;

/**
 * "Can you hear me?", "tum meri awaaz sun sakti ho", "which speech model are you using to listen": she is asked
 * about her own hearing, voice or the model behind them. Needs her named or addressed (VOICE_SELF) so that a
 * line about music, a podcast or someone else's voice is not taken for a question about her.
 */
const VOICE_CAN =
  /\b(can you|could you|do you|are you|kya tum|kya aap|tum\s+\w+\s+(?:sakti|sakte|rahi)|sakti ho|sakte ho|rahi ho)\b/i;
const VOICE_MODEL =
  /\b(speech|stt|whisper|listening|hearing|voice|sunne|bolne|awaaz|awaz)\b.*\b(model|engine|using|use|kaun|kaunsa)\b|\b(model|engine|using|use|kaun|kaunsa)\b.*\b(speech|stt|whisper|listening|hearing|voice|sunne|bolne|awaaz|awaz)\b/i;

/** Hearing music or a show is not a question about her own ears. */
const NOT_HER_VOICE = /\b(music|song|gaana|gana|podcast|radio|youtube|spotify|video|movie|film)\b/i;

export function isOwnVoiceQuestion(text: string): boolean {
  if (!VOICE_SELF.test(text) || !VOICE_SUBJECT.test(text) || NOT_HER_VOICE.test(text)) return false;
  return VOICE_PROBLEM.test(text) || VOICE_CAN.test(text) || VOICE_MODEL.test(text);
}

/** She is asked to mend her own voice or hearing (so she checks it and repairs it, not only describes it). */
export function isOwnVoiceRepair(text: string): boolean {
  return (
    text.length <= 200 &&
    VOICE_SUBJECT.test(text) &&
    VOICE_FIX.test(text) &&
    VOICE_SELF.test(text) &&
    !/\b(code|source|file|bug in)\b/i.test(text)
  );
}

/** "Find bugs in your source" — architecture index + sandbox verify + AUDIT.md. */
const SOURCE_BUGS =
  /\b(find (the )?(bugs?|issues?|errors?) in (your|my|the|own) ?(own )?(source|code|app|project)|scan (your|my|the) (own )?(source|code)|bugs? in (your|the|my) (own )?(source|code)|what(?:'s| is) broken in (your|the|my) (own )?(source|code)|source health|inspect (your|my|the) (own )?source)\b/i;

/** "What sections do you have?" — listed from the navigation registry. */
const SECTIONS_ASK = /\b(all|every|which|what)\s+(sections?|pages?|tabs?|features?)\b/i;

/** "How do I install / where do I get / how do I fix X" — built-in expertise. */
const HOWTO =
  /\b(how (do|can) i|how to|steps to|where (do|can) i (get|download)|guide (for|to)|install|download|set ?up|configure)\b/i;

/** "Fix this error" — matched against her known error signatures. */
const FIX_ASK = /\b(fix|solve|resolve|troubleshoot|what does this (error|mean))\b/i;

/** Words that mean "generate something open-ended" — always a model's job. */
const OPEN_ENDED =
  /\b(write|essay|poem|story|explain|summari[sz]e|translate|refactor|design|brainstorm|compare|analy[sz]e|generate|draft|why does|how does|teach me)\b/i;

/**
 * "Kya tum pdf merge kar sakti ho", "can you download a video": about work a toolkit does with a file, which the table
 * of formats FRIDAY reads and makes knows nothing of.
 */
const OTHER_WORK =
  /\b(?:merge|join|split|compress|shrink|rotate|crop|resize|trim|download|record|encrypt|lock|unlock|protect|watermark|rename|sort|jod|jodo|kaat|kato|chhota|sign|extract|clean|cut)\b/i;

/** "Update aaya hai kya", "is there a new version of FRIDAY": what the last check found. */
const UPDATE_NEWS =
  /^(?:friday\s+)?(?:ka\s+|ke\s+liye\s+)?(?:koi\s+)?(?:nay[aie]\s+)?(?:updates?|version)\s+(?:aaya|aayi|aaye|aya|available)(?:\s+(?:hai|hain|kya))*[.!]*$|^(?:is|are)\s+there\s+(?:an?\s+|any\s+)?(?:new\s+)?(?:updates?|versions?)(?:\s+(?:for|of)\s+(?:you|friday|the app))?[.!]*$|^(?:कोई\s+)?(?:नया\s+)?अपडेट\s+आया\s+है(?:\s+क्या)?[.!।]*$/iu;

async function updateNews(): Promise<string> {
  const { updateStore } = await import("../update-store");
  const { lastCheck: found, lastFailure: failed } = updateStore.get();
  const where = "Settings, Updates";
  if (!found?.ok)
    return failed
      ? `The last check for an update did not work: ${failed.error.replace(/[.\s]+$/, "")}. Try again in ${where}.`
      : `I have not checked for an update since I started. Press Check in ${where}.`;
  if (found.updateAvailable)
    return `Yes: ${found.label || `FRIDAY ${found.version ?? ""}`.trim()} is there${found.currentVersion ? `, you have ${found.currentVersion}` : ""}. You install it in ${where}.`;
  return `No, you have the newest version${found.currentVersion ? ` (${found.currentVersion})` : ""}.`;
}

/* ------------------------------------------------------- the owner's own list */

const LIST_NAMES = "(?:to-?do(?:s|\\s+list)?|tasks?(?:\\s+list)?)";
/** "add buy milk to my tasks", "buy milk task list me daalo", "दूध लाना टास्क लिस्ट में डालो": the thing to write down. */
const TASK_ORDERS = [
  new RegExp(
    `^(?:please\\s+)?(?:add|put|write)\\s+(.+?)\\s+(?:to|in|on|into)\\s+(?:my\\s+|the\\s+)?${LIST_NAMES}[.!]?$`,
    "i",
  ),
  new RegExp(
    `^(.+?)\\s+(?:ko\\s+)?(?:meri\\s+|mere\\s+|apni\\s+)?${LIST_NAMES}\\s+(?:me|mein|main|par|pe)\\s+(?:daa?l(?:o|\\s+do)?|add\\s*kar(?:o|\\s*do)?|likh(?:o|\\s+do)|jod(?:o|\\s+do)|rakh(?:o|\\s+do))[.!]?$`,
    "i",
  ),
  /^(.+?)\s+(?:को\s+)?(?:मेरी\s+)?(?:टास्क|टू-?डू|काम(?:ों)?)(?:\s+की)?(?:\s*(?:लिस्ट|सूची))?\s+में\s+(?:डाल(?:ो|\s+दो)|जोड़(?:ो|\s+दो)|लिख(?:ो|\s+दो)|ऐड\s+कर(?:ो|\s+दो))[।.!]?$/u,
];

/** "Save a note: the wifi code is on the fridge", "note down the plumber comes on friday". */
const NOTE_ORDER =
  /^(?:please\s+)?(?:(?:save|make|take|add|write)\s+(?:a\s+)?(?:quick\s+)?note\s*(?:that\b|:|-)|note\s+(?:this\s+)?down\b[:,]?)\s*(\S.{2,})$/is;

/** An order to add to the list in the one form the desk reads; any other line as it is. */
function taskOrder(text: string): string {
  for (const pattern of TASK_ORDERS) {
    const thing = pattern.exec(text)?.[1]?.trim();
    if (thing && !/^(?:it|this|that|these|ise|isko|usko|ye|yeh|इसे|इसको|यह)$/iu.test(thing))
      return `add task ${thing}`;
  }
  const note = NOTE_ORDER.exec(text)?.[1]?.trim();
  if (note && !/^(?:it|this|that)[.!]?$/i.test(note)) return `note that: ${note}`;
  return text;
}

/** "Delete my tasks", "move my tasks to Office": the planner's work, not a question for the list. */
const OWN_LIST_CHANGE =
  /^(?:please\s+)?(?:delete|remove|clear|move|export|change|sort|plan|break|reopen|edit)\b.*\btasks?\b/i;
/** A birthday is in the contacts. "Whose birthday is this week" names no payee of the books. */
const BIRTHDAY = /\b(?:birthdays?|bdays?|janam\s?din|anniversary)\b|जन्मदिन|जन्म\s*दिन/iu;

/** "What are my reminders", "mere reminders dikhao", "मेरे रिमाइंडर": the ones set in chat and by a toolkit are one list. */
const REMINDER_LIST =
  /^(?:please\s+)?(?:(?:show|list|read|tell|what(?:'s| are| is)?|which|any)\b.{0,24}\b(?:my|have|set)\b.{0,12}\breminders?|(?:mere|meri|mera|koi|kaun\s*(?:se)?|kitne)\s+(?:saare\s+|sab\s+)?reminders?\b.{0,24}|reminders?\s+(?:dikhao|batao|list)|(?:मेरे|मेरी|कोई|कितने)\s+(?:सारे\s+)?(?:रिमाइंडर|रिमाइंडर्स).{0,24})[?.!।]*$/iu;

async function reminderList(): Promise<string> {
  await personalDesk.ready();
  await personalDesk.importToolReminders();
  const open = personalDesk
    .list()
    .filter((task) => task.dueAt !== null)
    .sort((a, b) => a.dueAt! - b.dueAt!);
  if (!open.length) return 'No reminder is set. Say "remind me to …" with a time.';
  return open
    .slice(0, 20)
    .map((task) => `• ${task.title} (${localTimes(new Date(task.dueAt!).toISOString())})`)
    .join("\n");
}

/** A moment as the owner reads it on his clock, in place of a machine's timestamp. */
const localTimes = (text: string): string =>
  text.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g, (stamp) =>
    new Date(stamp).toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }),
  );

/* --------------------------------------------------------------- responder */

export type BaselineContext = {
  /** True when this is not the first user turn in the thread. */
  ongoing?: boolean;
  /** Injected clock (ms). Social lines do not read today's date on their own. */
  now?: number;
  /** A page, a document, or ambient audio. It cannot restart or shut FRIDAY down. */
  untrusted?: boolean;
  /** The moment (hour, gap, topic, feeling), so a greeting is about now. */
  social?: SocialContext;
};

/**
 * The single entry point. Fast (pure string work plus in-memory lookups) and
 * side-effect free: any action it recognises is returned, never executed here.
 */
export function baselineRespond(prompt: string, session?: BaselineContext): BaselineReply {
  const text = String(prompt || "").trim();
  if (!text) return HANDOFF;
  const diagram = takeDiagramExplanation();
  if (diagram) return reply("action", diagram, 0.9);
  const lower = text.toLowerCase();
  // A spoken or typed question ends in "?" and often opens with her name; neither
  // changes what the line is. Without this, "How are you?" went to a model for 4 seconds.
  const chat = text
    .replace(/^(?:hey|hi|hello|ok(?:ay)?)?[\s,]*friday[\s,:-]+/i, "")
    .replace(/[?？]+\s*$/u, "")
    // "Thanks yaar", "kya haal hai friday": who is spoken to says nothing about the line.
    .replace(/(?<=\S)[\s,]+(?:friday|yaar|yar|bhai|dear|फ्राइडे|यार|भाई)(?=[\s!.,।]*$)/iu, "")
    .trim();

  // 1. conversational basics — one short line, no status, no proactive glue.
  const social = (kind: SocialKind) =>
    socialLine({
      kind,
      prompt: text,
      ...(session?.now === undefined ? {} : { now: session.now }),
      ...(session?.social ? { context: session.social } : {}),
    }).text;
  if (GREETING.test(chat)) {
    // A greeting inside a talk that is going on is a nudge, not a new beginning; with the
    // moment known it is still about now (time of day, how long it has been).
    return reply(
      "greeting",
      social(session?.ongoing && !session.social ? "ack" : "greeting"),
      0.95,
    );
  }
  if (BYE.test(chat)) {
    return reply("smalltalk", social("goodbye"), 0.9);
  }
  if (THANKS.test(chat)) {
    return reply("thanks", social("thanks"), 0.9);
  }
  if (ACK.test(chat)) {
    return reply("smalltalk", social("ack"), 0.9);
  }
  if (SMALLTALK.test(chat)) {
    return reply("smalltalk", social("smalltalk"), 0.85);
  }
  if (HOW_ARE_YOU.test(chat)) {
    return reply("smalltalk", social("howareyou"), 0.85);
  }

  const flow = readFlowIntent(text, "owner");
  if (flow) return reply("action", flow.message, 0.9);

  // Conversational settings (including locked project identity) before
  // who-owns / who-are-you so "change the owner" is refused, not answered.
  const settings = readSettingsIntent(text);
  if (settings) return reply("settings", settings.message, 0.9);

  if (ABOUT_YOU.test(text)) {
    return reply("identity", describeUserProfile(), 0.95);
  }
  if (FRIDAY_BEHAVE.test(text)) {
    return reply("identity", describeFridayBehaviour(), 0.9);
  }
  if (WHO_OWNS.test(text)) {
    return reply(
      "identity",
      `${PROJECT_IDENTITY.publisher} created and publishes this FRIDAY project. I only mention that when asked — it is not a name I use in conversation.`,
      0.95,
    );
  }
  if (WHO_ARE_YOU.test(text)) {
    const profile = identity.getSnapshot().profile;
    return reply(
      "identity",
      `I'm ${profile.name}, a personal assistant on this PC. Models are tools I use.`,
      0.95,
    );
  }
  if (WHAT_CAN_YOU_DO.test(text) || looksLikeSelfStatusQuestion(text)) {
    try {
      const live = describeLiveSelf(text);
      if (live.trim()) {
        // The plain sentence leads: in Voice only the first words are spoken, and a score list is no answer to hear.
        const lead = WHAT_CAN_YOU_DO.test(text) ? `${WHAT_I_DO}\n\n` : "";
        return reply("capabilities", `${lead}${live}`, 0.9);
      }
    } catch {
      /* live registries unavailable — keep the static summary as fallback */
    }
    return reply("capabilities", capabilitySummary(), 0.9);
  }

  if (UPDATE_NEWS.test(chat)) return live(async () => updateNews(), 0.9);

  // 1b. other questions about herself, in English and Hinglish: each one is handed to the module that owns
  // the facts, so nothing is guessed and nothing is changed without approval.
  {
    const topic = selfTopic(text);
    if (topic) {
      const answer = answerSelf(topic, text);
      return "text" in answer ? reply("identity", answer.text, 0.9) : live(answer.resolve, 0.92);
    }
  }

  // 1b2. a shortcut taught in words, or asked to be forgotten: it is kept on this PC and only rewrites his words.
  {
    const taught = parseShortcutTeaching(text);
    if (taught) {
      teachShortcut(taught.trigger, taught.expansion);
      return reply(
        "learning",
        prefersHinglish(text)
          ? `Theek hai. Ab jab bhi tum "${taught.trigger}" bologe, main samjhungi: ${taught.expansion}. Ye sirf tumhare shabdon ko badalta hai, koi kaam apne aap nahi chalta, aur tum "shortcuts dikhao" se dekh sakte ho.`
          : `Done. Whenever you say "${taught.trigger}", I'll read it as: ${taught.expansion}. It only rewrites your words; nothing runs by itself, and you can see it with "show my shortcuts".`,
        0.92,
      );
    }
    if (/^(?:saari |all )?shortcuts?\s+(?:bhool jao|hata do|delete|forget|clear)/i.test(text)) {
      for (const row of listShortcuts()) forgetShortcut(row.trigger);
      forgetPhrasings();
      return reply(
        "learning",
        prefersHinglish(text)
          ? "Ho gaya, saari shortcuts aur yaad rakhe hue shabd hata diye."
          : "Done, I've cleared every shortcut and remembered wording.",
        0.92,
      );
    }
  }

  // 1c. how the owner is doing: a correction of her reading comes first, then a message that is only a feeling is
  // answered kindly here; a message with a task in it keeps the task and gets the warmth added by the shaper.
  {
    const corrected = correctMoodReading(text);
    if (corrected) return reply("smalltalk", corrected, 0.92);
    const comfort = comfortReply(text);
    if (comfort) return reply("smalltalk", comfort, 0.9);
  }

  // 2. owner-work (desk / books / tender) before generic date/math so a CSV
  // header of "Date,Amount" is not stolen as "what is the date".
  if (REMINDER_LIST.test(text))
    return {
      handled: true,
      kind: "knowledge",
      text: "",
      confidence: 0.92,
      resolve: reminderList,
    };
  const work =
    OWN_LIST_CHANGE.test(text) || BIRTHDAY.test(text) ? null : handleOwnerWork(taskOrder(text));
  if (work) {
    work.text = localTimes(work.text);
    if (work.action) {
      return {
        handled: true,
        kind: "action",
        text: work.text,
        action: work.action,
        confidence: 0.9,
      };
    }
    return reply("knowledge", work.text, 0.92);
  }

  const ahead = dayAhead(chat, session?.now ?? Date.now());
  if (ahead) return reply("datetime", ahead, 0.95);
  const elsewhere = clockElsewhere(chat);
  if (elsewhere) return reply("datetime", elsewhere, 0.95);
  if (asksForClock(chat)) {
    return reply("datetime", clockLine(chat, session?.now ?? Date.now()), 0.95);
  }
  const converted = convert(text);
  if (converted) return reply("convert", converted, 0.95);

  const expression = text
    .replace(/^(what(?:'s| is)|calculate|compute|solve|how much is)\s+/i, "")
    .replace(/[?]+$/, "");
  const value = evaluateMath(expression);
  if (value !== null) return reply("math", `${expression.trim()} = ${round(value)}`, 0.98);

  // 2b. her own live workflow — read out of the running stores (providers,
  // policy, local models, voice state, privacy tiers, last health scan), so
  // chat, voice and Auto Mode all describe the SAME real configuration.
  if (WORKFLOW_ASK.test(text)) {
    return {
      handled: true,
      kind: "workflow",
      text: "",
      confidence: 0.92,
      resolve: describeWorkflow,
    };
  }

  if (looksLikeLockedWiringSwitch(text)) {
    return reply(
      "settings",
      "That path is locked. Permission, privacy, governance, billing, and tool-authority cannot be switched from chat, voice, or the wiring panel.",
      0.95,
    );
  }
  if (looksLikeWiringQuestion(text)) {
    return {
      handled: true,
      kind: "workflow",
      text: "",
      confidence: 0.92,
      resolve: async () => {
        const { describeWiringLive } = await import("../wiring");
        return describeWiringLive();
      },
    };
  }

  if (sandboxLookRequested(text) && !extractSandboxRun(text)) {
    return live(async () => observeSandboxState().extra, 0.9);
  }

  if (extractSandboxRun(text)?.op === "apply") {
    return reply(
      "guide",
      "I cannot apply sandbox changes to the FRIDAY source myself. Approve the files on the Sandbox page — Apply stays owner-gated.",
      0.95,
    );
  }

  if (terminalLookRequested(text) && !extractTerminalRun(text)) {
    return live(async () => observeTerminalState().extra, 0.9);
  }

  if (logsLookRequested(text)) {
    return live(async () => observeLogsState().extra, 0.9);
  }

  if (tasksLookRequested(text)) {
    return live(async () => observeTasksState().extra, 0.9);
  }

  if (atlasLookRequested(text)) {
    return live(() => describeSelfAtlas(text), 0.92);
  }

  if (pcHealthLookRequested(text)) {
    return live(() => describePcHealth(), 0.9);
  }

  if (doctorLookRequested(text)) {
    return live(async () => observeDoctorState().extra, 0.9);
  }

  if (installerLookRequested(text)) {
    return live(async () => observeInstallerState().extra, 0.9);
  }

  if (browserLookRequested(text)) {
    return live(async () => observeBrowserState().extra, 0.9);
  }

  // 3. real machine awareness — measured, never estimated --------------------
  if (!OPEN_ENDED.test(text)) {
    // Hardware, Windows version, installed software, running apps, ports and devices of this PC: read live, no model.
    const pcKind = NOT_THE_MACHINE.test(text) ? null : pcAwarenessKind(text);
    if (pcKind) return live(() => describePcAwareness(pcKind, text), 0.9);
    if (MACHINE_ASK.test(text)) return live(describeMachine, 0.9);
    if (DISK_ASK.test(text)) return live(describeDisks, 0.9);
    if (BATTERY_ASK.test(text)) return live(describeBattery, 0.9);
    if (NETWORK_ASK.test(text)) return live(describeNetwork, 0.88);
    if (LOAD_ASK.test(text)) return live(describeLoad, 0.88);
  }

  // 3b. her own voice — the live Auto session, not a model's guess ----------
  if (isOwnVoiceRepair(text)) {
    return {
      handled: true,
      kind: "diagnosis",
      text: "",
      confidence: 0.88,
      resolve: async () => repairVoice(),
    };
  }
  if (isOwnVoiceQuestion(text)) {
    return {
      handled: true,
      kind: "diagnosis",
      text: "",
      confidence: 0.86,
      resolve: async () => describeVoiceHealth(currentVoiceHealth()),
    };
  }

  // 4. direct capability execution -----------------------------------------
  const action = matchAction(text, lower, session);
  if (action) return { handled: true, kind: "action", text: "", action, confidence: 0.9 };

  // 5. local knowledge ------------------------------------------------------
  if (RECALL.test(text)) {
    const hits = brainKnowledge.recall(text, { k: 3 });
    if (hits.length) {
      return reply(
        "knowledge",
        [
          "Here's what I already have stored:",
          ...hits.map((entry) => `• ${entry.title} — ${entry.body}`),
        ].join("\n"),
        0.8,
      );
    }
    return reply("knowledge", "Nothing stored on that yet. Tell me and I'll remember it.", 0.7);
  }

  // 6. her own health — real stores only, never a simulated "all good" -------
  if (SOURCE_BUGS.test(text)) {
    return {
      handled: true,
      kind: "diagnosis",
      text: "",
      confidence: 0.88,
      resolve: async () => {
        await inspectSourceHealth({ verify: false });
        const report = inspectSelf();
        return [
          describeSelfReport(report),
          "",
          "Fixes stay in the approval queue — I never rewrite my own source without you saying yes.",
        ].join("\n");
      },
    };
  }
  if (SELF_CHECK.test(text)) {
    return {
      handled: true,
      kind: "diagnosis",
      text: "",
      confidence: 0.85,
      resolve: async () => describeSelfReport(await inspectSelfComplete()),
    };
  }

  // 6b. her own interface — read out of the real route file, so it can't go
  // stale as the app changes. Runs before the open-ended handoff on purpose:
  // a model would answer "explain Install Manager" from training, not from me.
  if (looksLikeFeatureQuestion(text) && (findFeature(text) || SECTIONS_ASK.test(text))) {
    return {
      handled: true,
      kind: "guide",
      text: "",
      confidence: 0.88,
      resolve: async () => (await explainFeature(text)) ?? describeSections(),
    };
  }

  // 6c. external services — answered from the live connector snapshot, never
  // from a model's guess about what is connected.
  if (CONNECTOR_ASK.test(text)) {
    const known = knownConnectors();
    const live = known.filter((c) => c.connected);
    return reply(
      "capabilities",
      known.length === 0
        ? "No external services are set up yet. Open Connectors and add one — I verify it with a real sign-in before I call it connected."
        : [
            connectorDigest(known),
            live.length
              ? `I can use them for: ${live
                  .flatMap((c) => c.actions.map((a) => a.label))
                  .slice(0, 8)
                  .join(", ")}.`
              : "Nothing is verified yet, so I can't act on any of them.",
            "Anything that writes into one of your accounts still waits for your approval.",
          ].join("\n"),
      0.85,
    );
  }

  // 6b. "can you read or make X" — answered from the format registry, not from memory
  {
    const formats =
      ABOUT_ONE_FILE.test(text) || OTHER_WORK.test(text) || /^\s*where\b/i.test(text)
        ? null
        : answerFormatQuestion(text, prefersHinglish(text));
    if (formats) return reply("capabilities", formats, 0.9);
  }

  // 7. pasted errors — matched against her built-in error signatures ---------
  if (looksLikeFailure(text)) {
    const hits = diagnoseError(text);
    const diagnosis = diagnose({ text });
    const analysed =
      diagnosis.hypotheses.length > 0 || diagnosis.codes.length > 0 || diagnosis.frames.length > 0;
    const guide = analysed
      ? guidance(diagnosis, prefersHinglish(text) ? "hinglish" : "english")
      : "";
    if (hits.length) {
      return reply(
        "expertise",
        [
          "I recognise this one.",
          ...hits.map(formatEntry),
          guide,
          "If that doesn't clear it, paste the next error and I'll keep narrowing it down.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        0.85,
      );
    }
    if (analysed) return reply("diagnosis", guide, 0.82);
  }

  // 8. tools, sources, guides, language/coding knowledge --------------------
  if (
    (HOWTO.test(text) || FIX_ASK.test(text)) &&
    !OPEN_ENDED.test(text) &&
    // "download https://…" and "install numpy with pip" ask for the thing done, not for a guide.
    !/https?:\/\/\S|^\s*install\s.+\b(?:with|using)\s+(?:pip|npm|winget)\b/i.test(text)
  ) {
    const hits = searchExpertise(text, 2);
    if (hits.length) {
      return reply("expertise", hits.map(formatEntry).join("\n\n"), 0.8);
    }
  }

  // 9. her own decisions — answered from the recorded trace of the real turn,
  // never from a generic explanation of how routing works.
  if (DECISION_ASK.test(text)) {
    return reply("trace", explainDecision(text), 0.9);
  }

  // 10. her own learning — read straight out of the experience store and the
  // capability matrix, so the numbers are the measured ones.
  if (LEARNING_ASK.test(text)) {
    return reply("learning", learningSummary(), 0.9);
  }

  // 11. honest ignorance. Only when the ladder below finds genuinely nothing
  // AND no model is reachable — with a model available this still hands off.
  if (FACT_ASK.test(text)) {
    const check = checkUncertainty(text);
    if (check.unknown) return reply("unsure", check.message, 0.6);
  }

  // Everything else is a model's job.
  return HANDOFF;
}

function reply(kind: BaselineKind, text: string, confidence: number): BaselineReply {
  return { handled: true, kind, text: say(text), confidence };
}

/** A baseline answer that needs one real async read before it can be spoken. */
function live(resolve: () => Promise<string>, confidence: number): BaselineReply {
  return { handled: true, kind: "machine", text: "", resolve, confidence };
}

/**
 * A live task or reminder, spoken only from the proactivity budget.
 * Greetings do not call this. Nothing is invented: an empty ledger says nothing.
 */
export function proactiveNote(gate?: {
  killed?: boolean;
  quiet?: boolean;
  ownerBusy?: boolean;
  urgent?: boolean;
}): string {
  const notice = backgroundNotice({
    killed: gate?.killed === true,
    quiet: gate?.quiet === true,
    ownerBusy: gate?.ownerBusy === true,
    urgent: gate?.urgent === true,
  });
  if (notice.deliver !== "now") return "";
  const notes: string[] = [];
  try {
    const tasks = ledger.list();
    const running = tasks.filter((task) => task.status === "running" || task.status === "queued");
    const waiting = tasks.filter((task) => task.status === "awaiting-approval");
    const failed = tasks.filter(
      (task) => task.status === "failed" && Date.now() - (task.endedAt ?? 0) < 12 * 3600_000,
    );
    if (waiting.length) notes.push(`${waiting[0]!.title} is waiting on your approval.`);
    else if (running.length)
      notes.push(
        running.length === 1
          ? `${running[0]!.title} is still running.`
          : `${running.length} tasks are still running.`,
      );
    if (failed.length) notes.push(`${failed[0]!.title} failed earlier — want me to retry it?`);
  } catch {
    /* the ledger is not hydrated yet — nothing to bring up */
  }
  if (!notes.length) {
    try {
      const pending = brainKnowledge.recall("reminder pending todo follow up next time", {
        kinds: ["personal", "project"],
        k: 1,
      });
      if (pending.length) notes.push(`You asked me to remember: ${pending[0]!.body}`);
    } catch {
      /* memory not ready */
    }
  }
  return notes.slice(0, 2).join(" ");
}

/**
 * Skills FRIDAY really has installed and enabled right now.
 *
 * Refreshed in the background from the same registry the Skills page uses, so
 * a newly installed skill becomes directly triggerable by phrase without any
 * code change here — and a removed one stops being offered immediately.
 */
type SkillEntry = {
  id: string;
  name: string;
  enabled?: boolean;
  summary?: string;
  risk?: "safe" | "write" | "exec" | string;
};
let skillCache: SkillEntry[] = [];
let skillRefreshedAt = 0;

function refreshSkillCache(): void {
  if (typeof window === "undefined") return;
  if (Date.now() - skillRefreshedAt < 30_000) return;
  skillRefreshedAt = Date.now();
  const api = window.friday as unknown as
    { listSkills?: () => Promise<{ skills?: SkillEntry[] } | SkillEntry[]> } | undefined;
  void api
    ?.listSkills?.()
    .then((result) => {
      const list = Array.isArray(result) ? result : (result?.skills ?? []);
      skillCache = list.filter((entry) => entry && entry.id && entry.enabled !== false);
    })
    .catch(() => undefined);
}

/** Phrase → installed skill. Only an explicit "run/use <skill>" counts. */
function matchSkill(text: string): BaselineAction | null {
  const ask = text.match(
    /^(?:please\s+)?(run|use|invoke|start)\s+(?:the\s+)?(.{2,60}?)(?:\s+skill)?[\s.!]*$/i,
  );
  if (!ask?.[2]) return null;
  const want = ask[2].trim().toLowerCase();
  const hit = skillCache.find(
    (skill) => skill.id.toLowerCase() === want || skill.name.toLowerCase() === want,
  );
  if (!hit) return null;
  const risk =
    hit.risk === "safe" || hit.risk === "write" || hit.risk === "exec" ? hit.risk : "exec";
  return {
    kind: "skill",
    tool: hit.id,
    args: { prompt: text },
    risk,
    label: `run the ${hit.name} skill`,
  };
}

/** Words that carry no signal when matching a phrase to an action label. */
const STOP = new Set([
  "a",
  "an",
  "the",
  "my",
  "me",
  "to",
  "in",
  "on",
  "of",
  "for",
  "this",
  "that",
  "and",
  "please",
  "friday",
  "new",
]);

const words = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w));

/**
 * Phrase → one declared action on a CONNECTED service, e.g.
 * "create a card in Trello", "post this to Slack: ship it".
 *
 * The list of services and what each can do comes from the live connector
 * snapshot (connectorTools()), never from a hardcoded table here, so a new
 * connector action is callable from chat the moment it exists.
 */
function matchConnectorAction(text: string, lower: string): BaselineAction | null {
  const tools = connectorTools().filter((t) => t.connected);
  if (!tools.length) return null;
  const mentioned = tools.filter((t) =>
    connectorMentioned(lower, { id: t.connectorId, name: t.connectorName }),
  );
  if (!mentioned.length) return null;

  const asked = new Set(words(text));
  let best: { tool: (typeof tools)[number]; score: number } | null = null;
  for (const tool of mentioned) {
    const label = words(`${tool.action.label} ${tool.action.id}`);
    const score = label.filter((w) => asked.has(w)).length;
    if (score > 0 && (!best || score > best.score)) best = { tool, score };
  }
  if (!best) return null;

  // Free text the owner wants carried into the call ("post to slack: ship it").
  const subject = (text.split(/:\s*/).slice(1).join(": ") || text).trim();
  const args: Record<string, unknown> = { text: subject };
  for (const input of best.tool.action.inputs) {
    if (/^(message|content|text|title|summary|body|name)$/i.test(input)) args[input] = subject;
  }

  return {
    kind: "connector",
    tool: best.tool.tool,
    args,
    // Anything that is not read-only is treated exactly like any other
    // state-changing tool call: exec tier, so action-risk.ts gates it.
    risk: best.tool.action.risk === "safe" ? "safe" : "exec",
    label: `${best.tool.connectorName} · ${best.tool.action.label}`,
  };
}

function matchAction(
  text: string,
  lower: string,
  session?: BaselineContext,
): BaselineAction | null {
  const self = selfLifecycleAction(text, { untrusted: Boolean(session?.untrusted) });
  if (self) return { tool: self.tool, args: {}, risk: self.risk, label: self.label };
  refreshSkillCache();
  const skill = matchSkill(text);
  if (skill) return skill;
  const connector = matchConnectorAction(text, lower);
  if (connector) return connector;

  const sandbox = extractSandboxRun(text);
  if (sandbox) {
    if (sandbox.op === "apply") return null;
    return {
      kind: "tool",
      tool: sandbox.tool,
      args: {
        op: sandbox.op,
        ...(sandbox.command ? { command: sandbox.command } : {}),
        ...(sandbox.template ? { template: sandbox.template } : {}),
        ...(sandbox.name ? { name: sandbox.name } : {}),
      },
      risk: sandbox.risk,
      label: sandbox.label,
    };
  }

  const terminal = saidInWords(text) ? null : extractTerminalRun(text);
  if (terminal) {
    return {
      tool: terminal.tool,
      args: {
        command: terminal.command,
        ...(terminal.shell ? { shell: terminal.shell } : {}),
      },
      risk: terminal.risk,
      label: terminal.label,
    };
  }

  // "Focus block mat chalao": the first word is of a name, the last ones forbid it.
  if (saysNotTo(text)) return null;
  const open = text.match(OPEN_APP);
  // "Run karne se vajan kam hota hai kya" is talk about running: no program has a sentence for a name.
  if (
    open?.[2] &&
    !POINTS.test(open[2]) &&
    !OPEN_ENDED.test(text) &&
    !NOT_AN_APP.test(open[2]) &&
    !HINDI_GRAMMAR.test(open[2])
  ) {
    const target = open[2].trim();
    return { tool: "app.launch", args: { target }, risk: "exec", label: `open ${target}` };
  }
  const close = text.match(CLOSE_APP);
  if (close?.[2] && !POINTS.test(close[2])) {
    const target = close[2].trim();
    return { tool: "app.close", args: { title: target }, risk: "exec", label: `close ${target}` };
  }
  const focus = text.match(FOCUS_APP);
  if (focus?.[2] && !POINTS.test(focus[2])) {
    const target = focus[2].trim();
    return { tool: "app.focus", args: { title: target }, risk: "exec", label: `focus ${target}` };
  }
  if (LIST_WINDOWS.test(lower)) {
    return { tool: "app.list_windows", args: {}, risk: "exec", label: "list open windows" };
  }
  if (LIST_BT.test(lower)) {
    return {
      tool: "bluetooth.list",
      args: {},
      risk: "safe",
      label: "list paired Bluetooth devices",
    };
  }
  if (LIST_PHONES.test(lower)) {
    return { tool: "android.list", args: {}, risk: "safe", label: "list connected phones" };
  }
  return null;
}

/** Built from the real registry, so it can never over-promise. */
export function capabilitySummary(): string {
  const snapshot = capabilityRegistry.getSnapshot();
  const ready = snapshot.resources.filter((r) => r.health === "ready");
  const byType = new Map<string, number>();
  for (const resource of ready) byType.set(resource.type, (byType.get(resource.type) ?? 0) + 1);
  const counts = [...byType.entries()].map(([type, n]) => `${n} ${type}${n === 1 ? "" : "s"}`);

  return [
    "On my own, without any AI model: greetings and small talk, maths, unit and temperature conversion, date and time, recalling what I've stored, and running your tools directly — open, close or focus an app, list open windows, list connected phones and Bluetooth devices, run a command in the FRIDAY workspace terminal (cmd, PowerShell, WSL, Git Bash), and run any skill you have installed by name.",
    "I also read this machine live: free disk space on every drive, CPU, RAM and GPU load, network status with measured speed, battery, and how long the PC has been up — all measured at the moment you ask, never guessed.",
    "I also carry my own engineering knowledge: where every tool I depend on really comes from (Node, Python, Git, Ollama, CUDA, ADB, electron-builder, SQLite and more), the errors they throw and the exact steps that fix them, plus practical TypeScript, JavaScript, Python, React, SQL and PowerShell knowledge — so I can read an error you paste and tell you what to do about it.",
    "And I watch myself: ask me what's wrong and I'll report my real subsystem, environment, model and capability state, with the fix for anything that's failing. Ask me to find bugs in my own source and I'll read the architecture index, the last sandbox verify, and the lint already tracked in AUDIT.md — any code fix still waits for your approval.",

    counts.length ? `Right now I have ${counts.join(", ")} ready to use.` : "",
    "With a model connected I also write, explain, translate, review code and reason through open-ended problems. Ask me anything and I'll do it myself if I can, and reach for a model only when I actually need one.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The honest handoff. Replaces the bare failure block: says plainly what is
 * missing, what FRIDAY can still do, and offers the next step.
 */
export function handoffMessage(detail?: string): string {
  return [
    "I can't answer that one on my own — it needs a connected AI model, and none is reachable right now.",
    detail ? `\n${detail}` : "",
    "\nWhat I can still do: maths, conversions, date/time, anything already in my memory, and running your tools directly (open apps, list windows, check devices, run the FRIDAY terminal).",
    "\nWant me to help you connect a model in Models, or get one that runs on this PC? Say the word and I'll walk you through it.",
  ]
    .filter(Boolean)
    .join("");
}
