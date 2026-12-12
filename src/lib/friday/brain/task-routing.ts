/**
 * The Models page "Task routing" table, made real.
 *
 * The owner assigns a model to a kind of job (brain, coding, reasoning, vision,
 * fast). The main-process router only ever saw the chat picker, so those
 * assignments were decoration. This turns the assignment for the job a prompt
 * looks like into router row ids, as a PREFERENCE: the router still applies
 * mode, privacy, both firewalls and health, and a model it rejects is skipped.
 * Only a local or free model is ever offered this way, so a stale assignment
 * can never spend money.
 */
import {
  modelById,
  registryRowMatches,
  type RegistryRowRef,
  type RoutingTask,
} from "../model-catalog";
import type { RoutingRequirements } from "../model-routing-contract";

export const CODE_RE =
  /\b(code|bug|error|refactor|compile|build|typescript|python|script|function)\b/i;
export const REASON_RE =
  /\b(why|plan|design|compare|analyse|analyze|decide|strategy|architecture)\b/i;
export const RESEARCH_RE = /\b(research|summari[sz]e|literature|whitepaper|survey of)\b/i;
export const VISION_RE = /\b(image|screenshot|picture|photo|diagram)\b/i;

/**
 * Hindi (Devanagari) and Roman Hinglish words for the same jobs. `\b` does not see a Devanagari word, so these use a
 * letter lookaround. They only widen what counts as the job; they never narrow the English rules above.
 */
const NOT_LETTER_BEFORE = "(?<![\\p{L}])";
const NOT_LETTER_AFTER = "(?![\\p{L}])";
const hindi = (words: string) =>
  new RegExp(`${NOT_LETTER_BEFORE}(?:${words})${NOT_LETTER_AFTER}`, "iu");
export const CODE_HI_RE = hindi(
  "कोड|प्रोग्राम|स्क्रिप्ट|फ़ंक्शन|फंक्शन|बग|code\\s+(?:likh\\w*|banao)|program\\s+(?:likh\\w*|banao)|script\\s+(?:likh\\w*|banao)",
);
export const REASON_HI_RE = hindi(
  "तुलना|विश्लेषण|योजना|रणनीति|samjha\\w*|tulna|vishleshan|yojana|compare\\s+karo|plan\\s+banao",
);
export const VISION_HI_RE = hindi("तस्वीर|फोटो|फ़ोटो|चित्र|tasv[ie]+r|photo|chitra");
export const RESEARCH_HI_RE = hindi("शोध|खोज|सारांश|shodh|saransh|research\\s+karo");

export function taskOfPrompt(prompt: string): RoutingTask {
  if (CODE_RE.test(prompt) || CODE_HI_RE.test(prompt)) return "coding";
  if (REASON_RE.test(prompt) || REASON_HI_RE.test(prompt)) return "reasoning";
  if (VISION_RE.test(prompt) || VISION_HI_RE.test(prompt)) return "vision";
  if (RESEARCH_RE.test(prompt) || RESEARCH_HI_RE.test(prompt)) return "research";
  return "brain";
}

/** What the turn itself asks of a model. Only facts the turn shows; an unset field means "no constraint". */
export type TurnNeeds = {
  task: RoutingTask;
  requirements: RoutingRequirements;
};

/** Rough tokens in a text (about 3.5 characters each). Counted from length, not billed figures. */
export const estimateTokens = (chars: number): number => Math.ceil(Math.max(0, chars) / 3.5);

/** A turn below this many tokens never gets a context requirement: every shipped model reads it. */
export const CONTEXT_NEED_FLOOR_TOKENS = 6000;
/** Room kept for the answer and the persona, in tokens. */
const ANSWER_RESERVE_TOKENS = 1024;
/** A spoken turn that has a measured speed asks for an answer inside this many milliseconds. */
export const VOICE_LATENCY_MS = 1500;

/**
 * Infer what this turn needs, to be merged into the routing contract.
 *
 * Vision and tools are set only when the caller says the turn really carries an image or drives tools: a word like
 * "image" in a question never filters text models out. The context need is set only for a long turn, and the router
 * drops it when no model can meet it. None of this widens cost or privacy; the firewalls run first.
 */
export function inferTurnNeeds(input: {
  prompt: string;
  surface: "voice" | "chat";
  /** Characters of everything else the model will read this turn (attachments, history, recalled text). */
  contextChars?: number;
  hasImage?: boolean;
  toolDriven?: boolean;
}): TurnNeeds {
  const requirements: RoutingRequirements = {};
  if (input.hasImage) requirements.vision = true;
  if (input.toolDriven) requirements.tools = true;
  const tokens = estimateTokens(input.prompt.length + (input.contextChars ?? 0));
  if (tokens > CONTEXT_NEED_FLOOR_TOKENS) {
    requirements.contextK = Math.ceil((tokens * 1.25 + ANSWER_RESERVE_TOKENS) / 1000);
  }
  if (input.surface === "voice") requirements.maxLatencyMs = VOICE_LATENCY_MS;
  const task: RoutingTask = input.hasImage ? "vision" : taskOfPrompt(input.prompt);
  return { task, requirements };
}

export type TaskRow = RegistryRowRef & {
  type?: string | undefined;
  access?: string | undefined;
  available?: boolean | undefined;
  eligible?: boolean | undefined;
};

/** Router row ids to prefer for this turn, best first. Empty means "no preference". */
export function taskPreference(input: {
  prompt: string;
  surface: "voice" | "chat";
  routing: Partial<Record<RoutingTask, string | null>>;
  rows: readonly TaskRow[];
}): string[] {
  const task = taskOfPrompt(input.prompt);
  // Spoken turns lead with the fast model: a quick reply matters more than depth.
  const order: RoutingTask[] =
    input.surface === "voice" && task === "brain" ? ["fast", "brain"] : [task, "brain"];
  const usable = input.rows.filter(
    (row) =>
      row.available !== false &&
      row.eligible !== false &&
      (row.type === "local" || row.access === "free"),
  );
  const out: string[] = [];
  for (const key of order) {
    const assigned = input.routing[key];
    const spec = assigned ? modelById.get(assigned) : undefined;
    if (!spec) continue;
    const row = usable.find((candidate) => registryRowMatches(spec, candidate));
    if (row && !out.includes(row.id)) out.push(row.id);
  }
  return out;
}
