/**
 * FRIDAY · intent engine (runtime)
 *
 * Understands what the owner wants before a model is contacted. Agent
 * selection still uses brain-catalog.analyseIntent — this module adds kind,
 * entities, follow-ups, corrections, urgency and when to ask instead of guess.
 *
 * `understandTurn` composes the existing context / memory / knowledge /
 * identity / affect signals into one normalized understanding. It is not a
 * second interpreter.
 */

import { analyseIntent, intentRules, scoreIntents, type IntentId } from "../brain-catalog";
import {
  calibrate,
  expandShortcut,
  noteOutcome,
  phraseSimilarity,
  recallPhrasing,
  rememberPhrasing,
} from "./intent-memory";
import { parseWhen } from "../speech-parse";
import { confirmationVerdict } from "../voice-session";
import {
  clarificationChoice,
  costWrongFor,
  isIrreversible,
  riskOf,
  type ActionEffect,
} from "../clarify-policy";
import { settleByExamples } from "./intent-examples";
import {
  asksTogether,
  hasCorrection,
  hasPointer,
  lexHas,
  looksLikeQuestion,
  splitConnected,
  stripParallel,
  verbGroupsIn,
  type Connector,
  type LexGroupId,
} from "./lexicon";
import { turnDone, turnMark } from "./turn-timing";
import { currentTopic } from "./topic-state";
import { resolveContext, type ChatTurn, type ResolvedContext } from "./context-engine";
import { noteConstraint } from "./conversation-state";
import { ownerContextDigest } from "./identity";
import { userProfileDigest } from "./user-profile";
import { readPromptSignals } from "./affect";
import {
  clarifyingQuestion,
  noteTurn,
  readSlots,
  rewriteWithHistory,
  splitByAction,
  impliedRequest,
  resolveTypedSlot,
  type ResolvedSlot,
  type Slots,
  type SlotName,
} from "./slot-understanding";
import { registerOf } from "../response-policy";
import { asOfWindow, memory } from "../self/memory-engine";
import { brainKnowledge } from "./knowledge-base";
import { retrievalTerms, termJaccard } from "./retrieval";
import {
  getConversationSession,
  isContinuingCurrentGoal,
  looksLikeChangeAsk,
  noteUserGoal,
  runWithoutSessionWrites,
} from "./conversation-state";

export type IntentKind =
  | "command"
  | "question"
  | "conversation"
  | "request"
  | "task"
  | "follow-up"
  | "correction"
  | "ambiguous";

export type ConversationalMove =
  | "literal-request"
  | "question"
  | "follow-up"
  | "correction"
  | "confirmation"
  | "disagreement"
  | "approval"
  | "rejection"
  | "clarification-request"
  | "brainstorming"
  | "decision-support"
  | "execution-request"
  | "explanation-request"
  | "emotional-support"
  | "status-request"
  | "continuation"
  | "task-pause"
  | "task-resume"
  | "task-complete"
  | "previous-conversation"
  | "side-topic"
  | "comparison"
  | "planning"
  | "troubleshooting"
  | "research"
  | "inspect"
  | "diagnose"
  | "configure"
  | "manage"
  | "casual";

export type UnderstoodIntent = {
  kind: IntentKind;
  catalogId: string;
  catalogLabel: string;
  catalogScore: number;
  matched: string[];
  goals: string[];
  constraints: string[];
  entities: { paths: string[]; urls: string[]; apps: string[] };
  urgency: number;
  needsClarification: boolean;
  ask: string | null;
  text: string;
  conversationalMove?: ConversationalMove;
  underlyingGoal?: string;
  desiredOutcome?: string;
  expectedOutput?: string;
  successCriteria?: string[];
  scope?: string;
  timeReferences?: string[];
  dependencies?: string[];
  styleCue?: "simple" | "brief" | "detailed" | null;
  meanings?: {
    literal: string;
    conversationResolved: string;
    memoryInformed: string;
    ownerProjectInformed: string;
  };
  missingInformation?: string[];
  understandingConfidence?: number;
  /** The action the request asks for and the pieces found in it, when it is one of the registered actions. */
  action?: string;
  slots?: Partial<Record<SlotName, string>>;
  /** The target resolved against a real registry (an app, a model, a runner, a folder), or the candidates when it is more than one. */
  resolved?: ResolvedSlot;
  /** How the words were rebuilt from the last turn: an answer filled in, a cut-short follow-up expanded, a correction linked. */
  rewrittenFrom?: "filled" | "expanded" | "amended" | "shortcut";
  /** How sure the word match was: the runner-up, the gap to it, whether nothing matched, and a wording the owner used before. */
  routing?: {
    runnerUp: string | null;
    margin: number;
    novel: boolean;
    recalled: { catalogId: string; score: number; uses: number } | null;
    /** Which layer decided: the word rules, the example look-alike tier, a wording used before, or none (no opinion). */
    tier: "rules" | "examples" | "recalled" | "none";
  };
  /** The steps of a request that holds more than one, in order, each with what it depends on. */
  steps?: GoalStep[];
  /**
   * What the request may do on its own. answer: read-only, answered now. proposal: a change is proposed and the owner
   * says yes first. governed: it changes the PC, sends something out or spends money, so it goes through the autonomy
   * dial and the governance path (Balanced asks, Stop everything halts).
   */
  autonomy?: "answer" | "proposal" | "governed";
  /** What the owner did not ask but his words imply (a problem, a deadline). Offered, never done unasked. */
  implied?: { kind: string; offer: string };
};

/** One-turn normalized understanding, composed from existing engines. */
export type TurnUnderstanding = {
  literal: string;
  conversationResolved: string;
  memoryInformed: string;
  ownerProjectInformed: string;
  resolvedIntent: UnderstoodIntent;
  resolvedGoal: string;
  missingInformation: string[];
  ambiguous: boolean;
  understandingConfidence: number;
  context: ResolvedContext;
  conversationalMove: ConversationalMove;
};

/** Compact shape stored on the existing decision trace. */
export type UnderstandingTrace = {
  literal: string;
  conversationResolved: string;
  resolvedGoal: string;
  ambiguous: boolean;
  missingInformation: string[];
  understandingConfidence: number;
  conversationalMove?: ConversationalMove;
};

export function toUnderstandingTrace(u: TurnUnderstanding): UnderstandingTrace {
  return {
    literal: u.literal,
    conversationResolved: u.conversationResolved.slice(0, 400),
    resolvedGoal: u.resolvedGoal,
    ambiguous: u.ambiguous,
    missingInformation: [...u.missingInformation],
    understandingConfidence: u.understandingConfidence,
    conversationalMove: u.conversationalMove,
  };
}

const FOLLOW_UP =
  /^(and |also |then |plus |\+ |what about |how about )|^\b(it|that|this|those|them)\b|\b(continue|carry on|keep going|same as (before|last time)|that one|the other one|do that again|same for|the (first|second|third|last) (one|thing)|uska|usko|usme|isme|isko|iska)\b/i;
const CORRECTION =
  /\b(no,? (i meant|not that)|actually|correction|i said|wait,? not|galat(?: hai)?|nahi woh|nahi,? wo nahi|wo nahi|ye galat|nahi,?\s*maine kaha|that'?s (wrong|not (right|correct))|that is wrong|jo pehle wala tha|purani baat thi|ab aisa karna)\b/i;

const CONFIRM = /^(got it|alright|theek hai|done|noted)[\s.!]*$/i;

/** Explicit user teaching — stronger than a casual Settings ask. */
export function looksLikeCorrection(text: string): boolean {
  const value = String(text || "");
  return CORRECTION.test(value) || looksLikeChangeAsk(value);
}

export function conversationalMove(text: string): ConversationalMove {
  const t = String(text || "").trim();
  if (!t) return "casual";
  if (looksLikeCorrection(t)) return "correction";
  if (/\b(chhodo|isko pause(?: karo)?|baad mein continue karenge)\b/i.test(t)) return "task-pause";
  if (/\b(ye kar diya|ye wala part complete(?: ho gaya)?)\b/i.test(t)) return "task-complete";
  if (/\b(purani wali baat continue|previous conversation|kal wali baat continue)\b/i.test(t)) {
    return "previous-conversation";
  }
  if (
    /\b(us project ko continue|jahan chhoda tha|wapas .{0,48}par aao|continue that project)\b/i.test(
      t,
    )
  ) {
    return "task-resume";
  }
  if (/\bwaise ek (aur|alag) baat\b/i.test(t)) return "side-topic";
  if (/\b(i disagree|don't think so|galat approach|that's not right)\b/i.test(t))
    return "disagreement";
  if (confirmationVerdict(t) === "yes") {
    return "approval";
  }
  if (/^(no|nahi|don't|cancel|stop that)\b/i.test(t)) return "rejection";
  if (/\b(which (one|option)|kya matlab|what do you mean|clarify)\b/i.test(t)) {
    return "clarification-request";
  }
  if (/\b(brainstorm|ideas|what if we|maybe we could)\b/i.test(t)) return "brainstorming";
  if (
    /\b(which should i|ab kya karna|ab next kya|recommend|better option|what should we do)\b/i.test(
      t,
    )
  ) {
    return "decision-support";
  }
  if (/\bisme ye bhi\b/i.test(t) || /\bachha isme\b/i.test(t)) return "continuation";
  if (/\b(implement|execute|bas kar do|kar do|ship it|apply (it|that))\b/i.test(t)) {
    return "execution-request";
  }
  if (/\b(explain|simple batao|why does|kaise kaam|in detail)\b/i.test(t))
    return "explanation-request";
  if (/\b(how are you|i'?m (tired|stressed|upset)|frustrated)\b/i.test(t))
    return "emotional-support";
  if (/\b(status|where are we|kahan tak|progress)\b/i.test(t)) return "status-request";
  if (
    FOLLOW_UP.test(t) ||
    /^(continue|carry on|keep going)\b/i.test(t) ||
    /\bisme ye bhi\b/i.test(t)
  ) {
    return "continuation";
  }
  if (/\b(compare|vs\.?|versus|difference between)\b/i.test(t)) return "comparison";
  if (/\b(plan|roadmap|break (it|this) down|steps to)\b/i.test(t)) return "planning";
  if (/\b(not working|broken|error|fix|stuck|crash)\b/i.test(t)) return "troubleshooting";
  if (/\b(search|look up|latest|research)\b/i.test(t)) return "research";
  const awareMove = awarenessMove(t);
  if (awareMove) return awareMove;
  if (QUESTION.test(t) || looksLikeQuestion(t, ROMAN_HI)) return "question";
  if (CONFIRM.test(t)) return "confirmation";
  if (t.length < 18) return "casual";
  return "literal-request";
}

const MANAGE_VERB = /\b(?:use|select|assign|prefer|switch to|set as)\b/i;

/**
 * The moves of the awareness and operations categories: asking to see her own state or this PC's (inspect), asking her
 * to find out why something is wrong (diagnose), to change a setting (configure), or to pick a model or runner
 * (manage). They come from the same weighted catalog pass the intent uses, so a phrase is read once.
 */
function awarenessMove(text: string): ConversationalMove | null {
  const top = scoreIntents(text)[0];
  if (!top?.rule.awareness || top.weight < 2) return null;
  const id: IntentId = top.rule.id;
  if (id === "fix-repair") return "diagnose";
  if (id === "settings") return "configure";
  const choosing =
    MANAGE_VERB.test(text) ||
    lexHas("use", text, ["hinglish", "hi"]) ||
    lexHas("configure", text, ["hinglish", "hi"]);
  if (choosing && (id === "local-model" || id === "local-runner" || id === "cloud-provider"))
    return "manage";
  return "inspect";
}

const COMMAND =
  /^(please\s+)?(open|launch|start|run|close|stop|install|uninstall|delete|remember|forget|search|look up)\b/i;
/** Hinglish commands put the verb last: "chrome kholo", "music chala do", "ye email bhej do". */
const HINGLISH_COMMAND =
  /\b(?:khol(?:o|\s*do|\s*dena)|chalao|chala\s*do|chalu\s*kar(?:o|\s*do)?|band\s*kar(?:o|\s*do)?|laga\s*do|lagao|bhejo|bhej\s*do|likh\s*do|dhundo|dhoondo|khojo|download\s*kar(?:o|\s*do)?|install\s*kar(?:o|\s*do)?|hata\s*do|hatao|saaf\s*kar(?:o|\s*do)?|yaad\s*rakho|bhool\s*jao|dobara\s*karo|phir\s*se\s*karo)\s*[.!]*$/i;
const QUESTION = /^(who|what|when|where|why|how|is|are|can|does|do|kya|kaun)\b|\?\s*$/i;
const TASK =
  /\b(prepare|build|create|make|write|generate|research|report|plan|organise|organize)\b/i;
const CONSTRAINT = /\b(without|don't|do not|must not|only|except|after|before|unless)\b/i;
const URGENCY = /\b(urgent|asap|now|immediately|hurry|deadline|jaldi|abhi)\b/i;
const AMBIGUOUS =
  /^(it|that|this|do it|fix it|the thing|wo wala|which one|either|whatever)\s*[.!?]*$/i;

function entities(text: string) {
  return {
    paths: text.match(/(?:[a-zA-Z]:\\[^\s"']+|\.{0,2}\/[^\s"']+)/g) ?? [],
    urls: text.match(/https?:\/\/[^\s"']+/g) ?? [],
    apps: text.match(/\b[A-Za-z0-9_.-]+\.exe\b/gi) ?? [],
  };
}

/** One step of a request, with the action it asks for, its pieces, and what it must wait for. */
export type GoalStep = {
  index: number;
  text: string;
  /** How this step joins the one before it: a list item, "then", "and", or asked to run together. */
  connector: Connector | "and" | "parallel";
  /** The registered action it asks for (send, open, delete ...), when it is one. */
  action: string | null;
  slots: Slots;
  /** Indexes of the steps that must finish first. Empty means it can start at once. */
  dependsOn: number[];
  /** What the step does: read (answers), write (changes a file, sends, spends) or exec (runs or installs something). */
  effect: ActionEffect;
  autonomy: "answer" | "proposal" | "governed";
};

const GOAL_CAP = 200;

/**
 * The one decomposer. A numbered list first, then the "then" connectors in English, Hinglish and Devanagari, then
 * the "and" between two different actions ("chrome kholo aur calendar dikhao"). A single clause is one step. Each
 * step carries its action and slots, what it depends on (a "then" or a list item waits for the one before it, an
 * "and" waits only when it points back with "it"/"usko", and nothing waits when the owner asked for them together),
 * the effect it has, and the autonomy it may use: a write or exec step is governed, which means the autonomy dial and
 * the governance path decide, Balanced asks, and Stop everything halts it. The planner (task-graph) and reasoning
 * read these steps; nothing else splits a request.
 */
export function decompose(text: string): GoalStep[] {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [];
  const together = asksTogether(trimmed);
  const body0 = together ? stripParallel(trimmed) : trimmed;
  let pieces: { text: string; connector: GoalStep["connector"] }[] = splitConnected(body0);
  if (pieces.length < 2) {
    const byAction = splitByAction(body0);
    pieces = byAction
      ? byAction.map((part, index) => ({ text: part, connector: index === 0 ? "start" : "and" }))
      : [{ text: body0, connector: "start" }];
  }
  return pieces.map((piece, index) => {
    const body = piece.text.slice(0, GOAL_CAP);
    const read = readSlots(body);
    const effect = riskOf(body);
    const waits =
      !together && index > 0 && (piece.connector !== "and" || hasPointer(body) || read.referent);
    const connector = together && index > 0 ? "parallel" : piece.connector;
    return {
      index,
      text: body,
      connector,
      action: read.action,
      slots: read.slots,
      dependsOn: waits ? [index - 1] : [],
      effect,
      autonomy: effect === "read" ? "answer" : "governed",
    };
  });
}

/**
 * Split a multi-part request into ordered goals (the text of each decomposer step). A single clause stays one goal.
 */
export function splitGoals(text: string): string[] {
  return decompose(text).map((step) => step.text);
}

/** The verbs that are an order on their own when said in Hinglish or Devanagari ("नोटपैड खोलो", "फाइल हटा दो"). */
const SCRIPT_ORDER_GROUPS: readonly LexGroupId[] = [
  "open",
  "close",
  "run",
  "delete",
  "install",
  "shutdown",
  "send",
  "pay",
  "search",
  "play",
  "remind",
  "fix",
  "configure",
  "use",
];

const ROMAN_HI = ["hinglish", "hi"] as const;

function scriptCommand(text: string): boolean {
  if (looksLikeQuestion(text, ROMAN_HI)) return false;
  const found = verbGroupsIn(text, ["hinglish", "hi"]);
  return found.some((group) => SCRIPT_ORDER_GROUPS.includes(group));
}

function kindOf(text: string): IntentKind {
  if (CORRECTION.test(text) || hasCorrection(text)) return "correction";
  if (FOLLOW_UP.test(text) || (hasPointer(text) && /\P{ASCII}/u.test(text))) return "follow-up";
  if (AMBIGUOUS.test(text)) return "ambiguous";
  if (COMMAND.test(text) || HINGLISH_COMMAND.test(text) || scriptCommand(text)) return "command";
  if (TASK.test(text) && text.length > 40) return "task";
  if (QUESTION.test(text) || looksLikeQuestion(text, ROMAN_HI)) return "question";
  if (text.length < 24 && !QUESTION.test(text) && !COMMAND.test(text)) return "conversation";
  return "request";
}

/** Single entry: classify this turn. */
const HINGLISH_POINTER = /\b(usko|uska|usse|wahi file|wahi wala|pehle wala)\b/gi;

/**
 * A Hinglish pointer ("usko khol do", "wahi file") names the thing the talk was just about. The pointer words are
 * replaced by that thing and the rest of the sentence is kept, so "usko khol do" becomes "<topic> khol do". A
 * topic that is a whole earlier sentence is too long to stand in for a noun, and then the text is left alone.
 */
export function resolvePointer(text: string, lastNoun: string): string {
  const noun = lastNoun.trim();
  HINGLISH_POINTER.lastIndex = 0;
  if (!noun || noun.length > 80 || !HINGLISH_POINTER.test(text)) return text.trim();
  HINGLISH_POINTER.lastIndex = 0;
  return text.replace(HINGLISH_POINTER, noun).trim();
}

/** The same split `understand` uses for goals (English and Hinglish connectors), under its older name. */
export function splitIntents(text: string): string[] {
  return splitGoals(text);
}

export function understand(text: string): UnderstoodIntent {
  turnMark("intent", "understand");
  const trimmed = String(text || "").trim();
  const catalog = analyseIntent(trimmed);
  const kind = kindOf(trimmed);
  const found = entities(trimmed);
  const steps = decompose(trimmed);
  const goals = steps.map((step) => step.text);
  const constraints = CONSTRAINT.test(trimmed) ? ["owner named a constraint — honour it"] : [];
  const urgency = URGENCY.test(trimmed) ? 0.85 : 0.2;
  const needsClarification = kind === "ambiguous" || (kind === "follow-up" && trimmed.length < 8);

  // Layer 1 is the word rules above. When they have no opinion (nothing matched) or cannot choose between two intents
  // (a tie), layer 2 asks the example look-alike tier, which is local and needs no model. A layer never overrides a
  // clear rule answer, and the rules still work alone.
  let rule = catalog.rule;
  let catalogScore = catalog.score;
  let tier: "rules" | "examples" | "none" = catalog.novel ? "none" : "rules";
  if (catalog.novel || (catalog.margin <= 0 && catalog.runnerUp)) {
    const settled = settleByExamples(trimmed);
    const tied = new Set<IntentId>([
      catalog.rule.id,
      ...(catalog.runnerUp ? [catalog.runnerUp.id] : []),
    ]);
    const adopted = settled ? intentRules.find((row) => row.id === settled.id) : undefined;
    if (settled && adopted && (catalog.novel || tied.has(settled.id))) {
      rule = adopted;
      catalogScore = Math.min(0.8, Number((0.5 + settled.score * 0.3).toFixed(2)));
      tier = "examples";
    }
  }

  const effect = steps.reduce<ActionEffect>(
    (worst, step) =>
      step.effect === "exec" || worst === "exec"
        ? "exec"
        : step.effect === "write"
          ? "write"
          : worst,
    "read",
  );
  const tie = tier !== "examples" && catalog.margin <= 0 && catalog.runnerUp !== null;
  const unsure = needsClarification || (tie && effect !== "read" && kind !== "question");
  const choice = clarificationChoice({
    confidence: needsClarification ? 0.2 : unsure ? 0.4 : 0.9,
    costWrong: needsClarification ? 5 : unsure ? Math.max(5, costWrongFor(trimmed)) : 1,
    costAsk: 1,
    ...(tie ? { margin: 0 } : {}),
    reversible: !isIrreversible(trimmed),
    ...(tie && !needsClarification && catalog.runnerUp
      ? { readings: [catalog.rule.label, catalog.runnerUp.label] as [string, string] }
      : {}),
    register: registerOf(trimmed),
  });
  const move = conversationalMove(trimmed);
  const autonomy: "answer" | "proposal" | "governed" =
    effect !== "read"
      ? "governed"
      : move === "diagnose" || move === "configure" || move === "manage"
        ? "proposal"
        : "answer";
  const result: UnderstoodIntent = {
    kind,
    catalogId: rule.id,
    catalogLabel: rule.label,
    routing: {
      runnerUp: catalog.runnerUp?.id ?? null,
      margin: catalog.margin,
      novel: catalog.novel,
      recalled: null,
      tier,
    },
    catalogScore,
    matched: catalog.matched,
    goals,
    ...(steps.length > 1 ? { steps } : {}),
    autonomy,
    constraints,
    entities: found,
    urgency,
    needsClarification: needsClarification || choice.ask,
    ask: needsClarification || choice.ask ? choice.question : null,
    text: trimmed,
    conversationalMove: move,
    timeReferences: [
      ...(TIME_REF.test(trimmed) ? [String(trimmed.match(TIME_REF)?.[0] ?? "")] : []),
      ...(parseWhen(trimmed) ? [parseWhen(trimmed)?.label ?? ""] : []),
    ].filter(Boolean),
    styleCue: /\b(thoda simple|simple batao|keep it simple)\b/i.test(trimmed)
      ? "simple"
      : /\b(in detail|explain fully)\b/i.test(trimmed)
        ? "detailed"
        : /\b(briefly|in short|be brief)\b/i.test(trimmed)
          ? "brief"
          : null,
  };
  turnDone("intent", "understand", result.kind);
  return result;
}

const TIME_REF =
  /\b(yesterday|today|tomorrow|kal|abhi|last (week|time)|earlier|pehle|baad mein)\b/i;

function inferUnderlyingGoal(
  literal: string,
  context: ResolvedContext,
): { goal: string; confidence: number } {
  const topic = context.topic || "";
  const decided = context.goal || "";
  if (/\b(better bana|improve|thoda better|polish|refine)\b/i.test(literal)) {
    if (/\b(ui|ux|design|layout|css|visual)\b/i.test(topic)) {
      return { goal: `improve the design of ${topic.slice(0, 80)}`, confidence: 0.82 };
    }
    if (/\b(word|copy|wording|text|sentence|prose)\b/i.test(topic)) {
      return { goal: `improve the wording of ${topic.slice(0, 80)}`, confidence: 0.82 };
    }
    if (/\b(perf|slow|speed|latency)\b/i.test(topic)) {
      return { goal: `improve performance of ${topic.slice(0, 80)}`, confidence: 0.82 };
    }
    if (/\b(logic|bug|function|code|algorithm)\b/i.test(topic)) {
      return { goal: `improve the logic of ${topic.slice(0, 80)}`, confidence: 0.82 };
    }
    const topicIsThisTurn =
      !topic || termJaccard(retrievalTerms(topic), retrievalTerms(literal)) >= 0.5;
    if (topicIsThisTurn) return { goal: literal.slice(0, 200), confidence: 0.34 };
    return { goal: `improve ${topic.slice(0, 100)}`, confidence: 0.7 };
  }
  if (/\bab kya karna chahiye|what should (i|we) do\b/i.test(literal)) {
    const target = decided || topic;
    if (target)
      return { goal: `recommend the next step for ${target.slice(0, 80)}`, confidence: 0.76 };
  }
  if (isContinuingCurrentGoal(literal) && decided) {
    return { goal: decided.slice(0, 200), confidence: Math.max(context.confidence, 0.7) };
  }
  return { goal: literal.slice(0, 200), confidence: context.confidence || 0.6 };
}

function memoryInformedMeaning(resolved: string, topic: string | null, literal: string): string {
  if (/^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|good)[\s.!]*$/i.test(literal)) {
    return resolved;
  }
  try {
    const hits = memory.search(resolved, { k: 4, context: topic || resolved, scope: "task" });
    const terms = retrievalTerms(`${resolved} ${topic || ""}`);
    const relevant = hits.filter((hit) => {
      const hay = retrievalTerms(`${hit.title} ${hit.text}`);
      const score = termJaccard(hay, terms);
      if (hit.tier === "temporary") return score >= 0.18;
      if (hit.kind === "decision" || hit.kind === "preference" || hit.tags.includes("correction")) {
        return score >= 0.08;
      }
      return score >= 0.12;
    });
    if (!relevant.length) return resolved;
    const note = relevant
      .slice(0, 2)
      .map((hit) => `${hit.title}: ${hit.text.slice(0, 80)}`)
      .join("; ");
    return `${resolved} [memory: ${note}]`;
  } catch {
    return resolved;
  }
}

const OWNERSHIP_ASK =
  /\b(who owns|who (made|created|built)|publisher|copyright|who is (the )?owner)\b/i;

function ownerProjectMeaning(memoryInformed: string, resolved: string): string {
  const digest = ownerContextDigest();
  const user = userProfileDigest();
  let project: string;
  try {
    const recalled = brainKnowledge.recall(resolved, { k: 3 });
    project = recalled.find((entry) => entry.kind === "project")?.title ?? "";
  } catch {
    project = "";
  }
  const ownership = OWNERSHIP_ASK.test(resolved) || OWNERSHIP_ASK.test(memoryInformed);
  const customized =
    Boolean(user.preferredName) ||
    Boolean(user.occupation) ||
    Boolean(user.location) ||
    Boolean(user.about) ||
    Boolean(user.notes) ||
    user.addressAs !== "sir" ||
    user.useNameInAddress;
  const bits = [
    ownership && digest.owner ? `publisher: ${digest.owner}` : "",
    customized && user.preferredName ? `helping: ${user.preferredName}` : "",
    customized && user.honorific ? `address: ${user.honorific}` : "",
    project
      ? `project: ${project}`
      : digest.instructions
        ? `standing: ${digest.instructions.slice(0, 80)}`
        : "",
  ].filter(Boolean);
  return bits.length ? `${memoryInformed} [${bits.join("; ")}]` : memoryInformed;
}

/**
 * Compose literal, conversation-resolved, memory-informed and owner/project
 * meanings for one turn. Clarifying still uses `understand().needsClarification`
 * + `decideAction` route `"ask"` — this does not invent a second ask path.
 */
let lastUnderstanding: TurnUnderstanding | null = null;

export function understandTurn(input: {
  text: string;
  history?: ChatTurn[];
  /** False when this turn was already observed. The same understanding is reused. */
  observe?: boolean;
  /** Chat and voice write the same session. The tag is only the surface. */
  endpoint?: "chat" | "voice" | "system";
}): TurnUnderstanding {
  turnMark("intent", "understandTurn");
  const literal = String(input.text || "").trim();
  if (
    input.observe === false &&
    lastUnderstanding &&
    (lastUnderstanding.literal === literal || lastUnderstanding.conversationResolved === literal)
  ) {
    turnDone("intent", "understandTurn", "reused");
    return lastUnderstanding;
  }
  const compute = (): TurnUnderstanding => understandTurnBody(input, literal);
  const result = input.observe === false ? runWithoutSessionWrites(compute) : compute();
  lastUnderstanding = result;
  return result;
}

/**
 * The turn before this one, waiting to be judged. If the owner now corrects it, its confidence was wrong; if he moves
 * on, it was right and the wording is remembered as understood. A turn that asked a question is not judged.
 */
let awaiting: {
  stated: number;
  phrase: string;
  catalogId: string;
  action: string | null;
  /** Something concrete was decided (an action, a command, a catalog match), so its confidence can be judged. */
  counts: boolean;
  /** A request whose wording is worth remembering if it went through. */
  learn: boolean;
} | null = null;

const THANKS =
  /^\s*(?:thanks|thank you|thanku|shukriya|dhanyavaad|perfect|great|badhiya|mast|sahi hai|ho gaya|done|achha|accha|theek hai|ok|okay|nice|good)\b/i;
const BUILDS_ON = /^\s*(?:aur|and|also|ab|phir|fir|then|usko|isko|uska|iska|usme|isme)\b/i;

/**
 * Judge the last turn by what the owner did next, and only when that says something:
 *  - he corrected it, or asked the same thing again: it was not understood (counts more);
 *  - he thanked or acknowledged it, or built on its result ("aur", "usko", "ab"): it was understood;
 *  - anything else says nothing, and nothing is counted or remembered.
 */
function settleLastTurn(now: string): void {
  const before = awaiting;
  awaiting = null;
  if (!before || (!before.counts && !before.learn)) return;
  const corrected = looksLikeCorrection(now) || CORRECTION.test(now);
  const repeated = !corrected && phraseSimilarity(before.phrase, now) >= 0.7;
  if (corrected || repeated) {
    if (before.counts) noteOutcome(before.stated, false, 2);
    return;
  }
  const acknowledged = THANKS.test(now);
  if (acknowledged || BUILDS_ON.test(now)) {
    if (before.counts) noteOutcome(before.stated, true, acknowledged ? 2 : 1);
    if (before.learn)
      rememberPhrasing(before.phrase, { catalogId: before.catalogId, action: before.action });
  }
}

export function resetIntentOutcomes(): void {
  awaiting = null;
}

function understandTurnBody(
  input: {
    text: string;
    history?: ChatTurn[];
    observe?: boolean;
    endpoint?: "chat" | "voice" | "system";
  },
  literal: string,
): TurnUnderstanding {
  // An answer to a pending question, a cut-short follow-up or a correction is rebuilt into one full request first.
  if (input.observe !== false) settleLastTurn(literal);
  const shortcut = expandShortcut(literal);
  const rewrite = shortcut
    ? ({ text: shortcut.expansion, how: "shortcut" } as const)
    : rewriteWithHistory(literal, registerOf(literal));
  const working = rewrite.text ?? literal;
  const context = resolveContext(working, input.history ?? [], {
    observe: input.observe !== false,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
  });
  const conversationResolved =
    context.resolved && context.resolved !== literal
      ? context.resolved
      : resolvePointer(working, currentTopic());
  const resolvedIntent = understand(conversationResolved);
  // A limit the owner named ("sirf free models", "5 minute me") is held for the rest of the talk, not only this turn.
  if (input.observe !== false && resolvedIntent.constraints.length) noteConstraint(literal);
  const move = conversationalMove(literal);
  resolvedIntent.conversationalMove = move;
  const inferred = inferUnderlyingGoal(literal, context);
  resolvedIntent.underlyingGoal = inferred.goal;
  resolvedIntent.desiredOutcome = inferred.goal;
  if (input.observe !== false && inferred.confidence >= 0.6) noteUserGoal(inferred.goal);

  const memoryInformed = memoryInformedMeaning(conversationResolved, context.topic, literal);
  const ownerProjectInformed = ownerProjectMeaning(memoryInformed, conversationResolved);
  const signals = readPromptSignals(literal);
  const missingInformation: string[] = [];

  // "What did I decide in June" names a period, not a thing to continue. A word like "pichhle" or "tha" in it must
  // not be read as a missing referent that makes FRIDAY ask "which thing should I continue".
  const pastQuestion = asOfWindow(literal, Date.now()) !== null;
  const contextAmbiguous = context.ambiguous && !pastQuestion;
  const resolvedReferent =
    context.references.length > 0 && !contextAmbiguous && context.confidence >= 0.55;
  if (resolvedReferent) {
    resolvedIntent.needsClarification = false;
    resolvedIntent.ask = null;
  }
  if (contextAmbiguous || (inferred.confidence < 0.4 && /better bana|improve/i.test(literal))) {
    resolvedIntent.needsClarification = true;
    resolvedIntent.ask =
      context.selectedContext.length > 1
        ? "Which of those should I use — I can see more than one match."
        : (resolvedIntent.ask ??
          "Which thing should I continue — the last task, or something else?");
  }

  // The action and its pieces. A question word means the owner is asking about the thing, not asking for it.
  const asking =
    /\?\s*$|^(?:who|what|when|where|why|how|which|kya|kaun|kab|kahan|kaise|kyun|kitna)\b|\b(?:kaise|kyun|why|how)\b/i.test(
      literal,
    );
  const slotRead = asking
    ? readSlots("")
    : readSlots(conversationResolved, resolvedReferent || context.references.length > 0);
  let candidateAsk: string | null = null;
  if (slotRead.action) {
    resolvedIntent.action = slotRead.action;
    resolvedIntent.slots = slotRead.slots;
    const typed = resolveTypedSlot(slotRead);
    if (typed) {
      resolvedIntent.resolved = typed;
      const [first, second] = typed.candidates;
      if (first && second)
        candidateAsk =
          clarificationChoice({
            confidence: 0.2,
            costWrong: 5,
            costAsk: 1,
            readings: [first, second],
            register: registerOf(literal),
          }).question ?? null;
    }
  }
  if (rewrite.how) resolvedIntent.rewrittenFrom = rewrite.how;
  if (candidateAsk && !contextAmbiguous) {
    resolvedIntent.needsClarification = true;
    resolvedIntent.ask = candidateAsk;
    missingInformation.push("target");
  }
  const askForSlot = slotRead.action !== null && slotRead.missing.length > 0 && !contextAmbiguous;
  if (askForSlot && slotRead.action) {
    resolvedIntent.needsClarification = true;
    resolvedIntent.ask = clarifyingQuestion(slotRead.action, slotRead.missing, registerOf(literal));
    for (const name of slotRead.missing) missingInformation.push(name);
  }
  if (input.observe !== false) noteTurn(working, slotRead, askForSlot);

  if (resolvedIntent.needsClarification && !askForSlot) missingInformation.push("referent");
  if (resolvedIntent.kind === "ambiguous" && !resolvedReferent) missingInformation.push("intent");
  if (signals.confusion) missingInformation.push("user-confusion");

  const ambiguous =
    resolvedIntent.needsClarification ||
    (resolvedIntent.kind === "ambiguous" && !resolvedReferent) ||
    contextAmbiguous;
  let understandingConfidence = inferred.confidence || 0.88;
  if (ambiguous) understandingConfidence = Math.min(understandingConfidence, 0.32);
  else if (context.references.length) {
    understandingConfidence = Math.max(understandingConfidence, context.confidence);
  }
  if (signals.confusion) understandingConfidence = Math.min(understandingConfidence, 0.5);
  if (move === "follow-up" && !context.topic) {
    understandingConfidence = Math.min(understandingConfidence, 0.4);
  }

  // A wording the owner used before that went through: it decides when the words alone do not.
  const recalled = recallPhrasing(conversationResolved);
  if (recalled && resolvedIntent.routing) {
    resolvedIntent.routing.recalled = {
      catalogId: recalled.catalogId,
      score: recalled.score,
      uses: recalled.uses,
    };
    if (resolvedIntent.routing.novel || resolvedIntent.routing.margin === 0)
      resolvedIntent.routing.tier = "recalled";
    const rule = intentRules.find((row) => row.id === recalled.catalogId);
    if (rule && (resolvedIntent.routing.novel || resolvedIntent.routing.margin === 0)) {
      resolvedIntent.catalogId = rule.id;
      resolvedIntent.catalogLabel = rule.label;
      resolvedIntent.catalogScore = Math.max(
        resolvedIntent.catalogScore,
        0.7 + Math.min(0.2, recalled.uses * 0.05),
      );
    }
    if (!ambiguous) understandingConfidence = Math.max(understandingConfidence, 0.8);
  }
  const implied = impliedRequest(literal);
  if (implied && !slotRead.action) resolvedIntent.implied = implied;
  // The number is pulled toward how often a number like it was right for this owner.
  const stated = understandingConfidence;
  understandingConfidence = calibrate(understandingConfidence);

  const session = getConversationSession();
  const resolvedGoal =
    inferred.goal ||
    session.userGoal ||
    resolvedIntent.goals[0] ||
    conversationResolved.slice(0, 200);
  resolvedIntent.meanings = {
    literal,
    conversationResolved,
    memoryInformed,
    ownerProjectInformed,
  };
  resolvedIntent.missingInformation = missingInformation;
  resolvedIntent.understandingConfidence = understandingConfidence;
  if (input.observe !== false) {
    awaiting = {
      stated,
      phrase: working,
      catalogId: resolvedIntent.catalogId,
      action: resolvedIntent.action ?? null,
      counts:
        !ambiguous &&
        (resolvedIntent.kind === "command" ||
          Boolean(resolvedIntent.action) ||
          !resolvedIntent.routing?.novel),
      learn: !ambiguous && ["command", "request", "task"].includes(resolvedIntent.kind),
    };
  }

  const result: TurnUnderstanding = {
    literal,
    conversationResolved,
    memoryInformed,
    ownerProjectInformed,
    resolvedIntent,
    resolvedGoal,
    missingInformation,
    ambiguous,
    understandingConfidence,
    context,
    conversationalMove: move,
  };
  turnDone("intent", "understandTurn", ambiguous ? "ambiguous" : resolvedIntent.kind);
  return result;
}
