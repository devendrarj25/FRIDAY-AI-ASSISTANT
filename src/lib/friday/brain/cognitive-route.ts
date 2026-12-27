/**
 * FRIDAY · cognitive route table
 *
 * Wires existing signals into one decision — not a new router, model
 * registry, or hardcoded "this model is better".
 *
 *   SIMPLE        → fast-path
 *   NORMAL        → best-single-model
 *   COMPLEX       → deep-reasoning
 *   HIGH-STAKES   → multi-model + verification
 *   UNKNOWN       → research
 *   REPEATED      → reuse-result
 */

import { isConsequentialAnyScript } from "./consequential-script";
import { opensWithQuestion } from "./lexicon";
import { estimateConfidence } from "./confidence";
import { findRecentSubTask } from "../self/task-ledger";
import { looksLikeCorrection } from "./intent-engine";
import { SPOKEN_LIMITS, type ReplyLength } from "../voice-engine/spoken-manner";
import { ENGINE_MODE_PICKS, stageMode, type EngineMode } from "../voice-engine/voice-mode";

export type CognitiveClass =
  "simple" | "normal" | "complex" | "high-stakes" | "unknown" | "repeated";

export type CognitiveAction =
  "fast-path" | "best-single" | "deep-reasoning" | "multi-verify" | "research" | "reuse-result";

export type CognitiveRoute = {
  klass: CognitiveClass;
  action: CognitiveAction;
  reason: string;
};

/**
 * A question about a consequential thing ("why does the build fail", "kya hota hai agar delete karun") is
 * not an order to do it. Words like build or install in such a question must not send it down the
 * approval path meant for actions.
 */
const ASKS_ABOUT =
  /^\s*(why|what|how|when|where|which|who|does|is|are|kyun|kyu|kya|kaise|explain|describe)\b/i;

const LIVE =
  /\b(search|google|look ?up|latest|news|today'?s|current(?:ly)?|right now|price|weather)\b/i;
const COMPLEX_KIND = /^(code|reasoning|system)$/;
const RELATED = /\bhow is\b.+\brelated\b|\bmulti-?hop\b|\broot cause\b|\bwhat would break\b/i;
const CREATIVE_CHAT = /\b(haiku|poem|joke|hello|hi\b|thanks|write a)\b/i;
const TRIVIAL =
  /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|good|great|cool|sure|hmm|namaste|shukriya)[\s.!]*$/i;

export function classifyCognitiveRoute(input: {
  prompt: string;
  kind: string;
  ambiguous?: boolean;
  understandingConfidence?: number;
  /** How many steps the one decomposer found in the request. Three or more is a plan, not a single ask. */
  goalCount?: number;
  /** How many tools, skills or agents the routers shortlisted for it. Two or more means the answer is assembled. */
  toolCount?: number;
  /** True when a step would change the PC, send something out or spend money (the decomposer's governed hint). */
  governed?: boolean;
}): CognitiveRoute {
  const prompt = String(input.prompt || "").trim();
  const confidence = estimateConfidence(prompt);

  const asksAbout = ASKS_ABOUT.test(prompt) || opensWithQuestion(prompt);
  if (
    (isConsequentialAnyScript(prompt) || input.governed === true) &&
    input.kind !== "chat" &&
    !asksAbout
  ) {
    return {
      klass: "high-stakes",
      action: "multi-verify",
      reason: "action-risk: consequential — multi-model + verify, never a silent auto-run",
    };
  }

  if (TRIVIAL.test(prompt) && !looksLikeCorrection(prompt) && !input.ambiguous) {
    return {
      klass: "simple",
      action: "fast-path",
      reason: "acknowledgement — skip deep fabric, keep governance elsewhere",
    };
  }

  if (looksLikeCorrection(prompt) && input.kind === "chat") {
    return {
      klass: "normal",
      action: "best-single",
      reason: "correction — incorporate on the normal path, do not fast-path a greeting",
    };
  }

  if (input.ambiguous || LIVE.test(prompt)) {
    return {
      klass: "unknown",
      action: "research",
      reason: input.ambiguous
        ? "understanding is ambiguous — research or ask rather than guess"
        : "live-fact prompt — research instead of a model's memory",
    };
  }

  // Preferred-model scoring stays in orchestrator.ts (measured sample size).
  // This table only flags a duplicate-work hit as reuse-result.
  const reuse = findRecentSubTask("reasoner", prompt) ?? findRecentSubTask("fast", prompt);
  if (reuse) {
    return {
      klass: "repeated",
      action: "reuse-result",
      reason: "duplicate-work guard found a recent equivalent result",
    };
  }

  if (COMPLEX_KIND.test(input.kind) || (input.understandingConfidence ?? 1) < 0.7) {
    return {
      klass: "complex",
      action: "deep-reasoning",
      reason: "kind or understanding needs the deep fabric",
    };
  }

  if ((input.goalCount ?? 1) >= 3 || (input.toolCount ?? 0) >= 2) {
    return {
      klass: "complex",
      action: "deep-reasoning",
      reason:
        (input.goalCount ?? 1) >= 3
          ? `${input.goalCount} steps in one request — plan them, do not answer in one pass`
          : `${input.toolCount} tools fit this request — the answer is assembled from several`,
    };
  }

  if (RELATED.test(prompt) && !CREATIVE_CHAT.test(prompt)) {
    return {
      klass: "complex",
      action: "deep-reasoning",
      reason: "related-entity / multi-hop ask needs graph + reasoning",
    };
  }

  if (input.kind === "chat" && confidence.score >= 0.5) {
    return {
      klass: "simple",
      action: "fast-path",
      reason: "simple chat — light fabric / fast-path",
    };
  }

  return {
    klass: "normal",
    action: "best-single",
    reason: "one best measured model — no hardcoded superiority",
  };
}

export type ReasoningEffort = "low" | "medium" | "high";

/**
 * How hard a model that can be steered should think for this turn. A simple ask does not pay for
 * deep thinking; a hard or high-stakes ask does. It is only a request: a model whose record says it
 * has no thinking control ignores it, and the kernel sends nothing for it.
 */
export function reasoningEffortFor(
  action: CognitiveAction,
  depth?: "fast" | "deliberative" | "metacognitive",
): ReasoningEffort {
  if (action === "fast-path" || action === "reuse-result") return "low";
  if (action === "deep-reasoning" || action === "multi-verify") return "high";
  if (depth === "metacognitive") return "high";
  if (depth === "fast") return "low";
  return "medium";
}

/** The longest spoken reply a model is asked to produce (tokens). The caption and the panel keep the detail. */
export const VOICE_MAX_TOKENS = 180;

/**
 * The effort a turn asks for: the route's effort, or `none` for a spoken turn that must not think at all (the
 * kernel then turns thinking off where the model has a switch and sends no thinking budget).
 */
export type TurnReasoningEffort = ReasoningEffort | "none";

/**
 * A spoken turn does not pay for a hidden thinking trace: the first word waits for it, and a thinking budget raised
 * the reply cap so far that a voice turn once produced a 13 KB answer (the owner's run of 2026-12-21). The voice
 * surface therefore asks for `none` unless the route itself is deep-reasoning or multi-verify. Typed chat keeps what
 * the route chose.
 */
export function capReasoningEffort(
  effort: ReasoningEffort | undefined,
  action: CognitiveAction | undefined,
  surface: "voice" | "chat" | "phone" | undefined,
): TurnReasoningEffort | undefined {
  if (surface !== "voice") return effort;
  if (action === "deep-reasoning" || action === "multi-verify") return effort ?? "high";
  return "none";
}

/** The most sentences a voice turn says aloud as shipped (Short); the caption and the chat keep the whole reply. */
export const VOICE_SPOKEN_MAX_SENTENCES = SPOKEN_LIMITS.short.sentences;
/** The most characters it says aloud; the first sentence is always said. */
export const VOICE_SPOKEN_MAX_CHARS = SPOKEN_LIMITS.short.chars;

export type SpokenCap = { sentences: number; chars: number; capped: boolean };

export function freshSpokenCap(): SpokenCap {
  return { sentences: 0, chars: 0, capped: false };
}

/**
 * One sentence of a spoken reply against the voice cap: `say` it, or drop it; `tail` is true exactly once, for the
 * first sentence dropped, so the one short "the rest is on screen" line follows. Tool, planner and fixed answers pass
 * through the same step as a model reply.
 */
export function spokenCapStep(
  cap: SpokenCap,
  sentence: string,
  /** The owner's Spoken answers setting (spoken-manner.ts). */
  allowed: ReplyLength = "short",
): { say: boolean; tail: boolean; cap: SpokenCap } {
  const length = String(sentence || "").trim().length;
  if (!length) return { say: false, tail: false, cap };
  if (cap.capped) return { say: false, tail: false, cap };
  const fits =
    cap.sentences === 0 ||
    (cap.sentences < SPOKEN_LIMITS[allowed].sentences &&
      cap.chars + length <= SPOKEN_LIMITS[allowed].chars);
  if (fits)
    return {
      say: true,
      tail: false,
      cap: { sentences: cap.sentences + 1, chars: cap.chars + length, capped: false },
    };
  return { say: false, tail: true, cap: { ...cap, capped: true } };
}

/** The one short line said after a capped spoken reply, in the owner's fault-line language. */
export function spokenTailLine(language: string): string {
  if (language === "hi") return "बाक़ी स्क्रीन पर है।";
  if (language === "hinglish") return "Baaki screen par hai.";
  return "The rest is on screen.";
}

/**
 * A whole line held to the spoken cap: the sentences that fit, said as one line, then the tail line when any were
 * left out. A fixed or quick answer is capped the same way as a streamed reply; the caption keeps the whole text.
 */
export function cappedSpokenLines(
  text: string,
  language: string,
  allowed: ReplyLength = "short",
): string[] {
  const sentences = String(text || "").match(/[^.!?\u0964]+(?:[.!?\u0964]+|$)\s*/g) ?? [];
  let cap = freshSpokenCap();
  const said: string[] = [];
  let tail = false;
  for (const raw of sentences) {
    const sentence = raw.trim();
    const step = spokenCapStep(cap, sentence, allowed);
    cap = step.cap;
    if (step.say) said.push(sentence);
    if (step.tail) tail = true;
  }
  const out = said.length ? [said.join(" ")] : [];
  if (tail) out.push(spokenTailLine(language));
  return out;
}

/**
 * The voice brain's route for this turn, from the voice mode: Local keeps it on this PC's engines, Cloud answers in the
 * cloud, Hybrid here first with the cloud behind it, so the word he picked is true of the brain too. The stored brain
 * part decides (Custom sets it alone); without one, listening and speaking that agree do. Auto leaves the owner's own
 * route. "Keep speech on this PC" beats all of it, and the privacy and billing firewalls still run before and after:
 * a sensitive turn is private whatever this says. electron/model-router.cjs `voiceStageMode` is pinned equal to this.
 */
export function voiceBrainRouteMode(
  voice:
    | {
        earMode?: unknown;
        speakerMode?: unknown;
        engineMode?: unknown;
        stageModes?: unknown;
        privacyMode?: unknown;
      }
    | null
    | undefined,
  surface: "voice" | "chat" | "phone" | undefined,
): "local-only" | "cloud-only" | "hybrid" | undefined {
  if (surface !== "voice" || !voice) return undefined;
  const stored =
    voice.stageModes && typeof voice.stageModes === "object"
      ? (voice.stageModes as { brain?: unknown }).brain
      : undefined;
  const brain: EngineMode = (ENGINE_MODE_PICKS as readonly unknown[]).includes(stored)
    ? (stored as EngineMode)
    : stageMode(voice, "ear") === stageMode(voice, "speaker")
      ? stageMode(voice, "ear")
      : "auto";
  if (brain === "auto") return undefined;
  if (brain === "local" || voice.privacyMode === true) return "local-only";
  return brain === "cloud" ? "cloud-only" : "hybrid";
}
