/**
 * FRIDAY · what is said when a turn fails
 *
 * The raw error is not the answer. This turns it into one plain sentence (`speakError`), chooses the next step
 * from the signals the failure carries (`chooseRecovery`: never a blind retry of something dangerous, a bounded
 * retry for a timeout, a different model when the model is the problem) and, when no model can be reached at all,
 * gives the honest handoff that says what she can still do. A line the owner caused ("Stopped by you.") is left alone.
 */

import { handoffMessage } from "./baseline-responder";
import { brainError, speakError } from "./errors";
import { chooseRecovery, type RecoveryKind } from "./self-diagnosis";

const NEXT: Record<RecoveryKind, string> = {
  retry: "I can try once more.",
  fallback: "I will use a safer way if you ask again.",
  "switch-model": "Another model may answer it: pick one in Models.",
  "switch-capability": "Another path may work; tell me and I will try it.",
  research: "I should look this up again before I answer.",
  replan: "Part of it did not finish; ask me to continue and I will plan the rest.",
  ask: "I need you to decide this one.",
  stop: "I stopped here and will not retry on my own.",
};

const NO_MODEL =
  /\b(no (?:model|engine)|none is reachable|not reachable|not connected|stopped responding)\b/i;
const TIMEOUT = /\b(time(?:d)?[ -]?out|took too long)\b/i;

export function failureText(
  error: string,
  options: { attempts?: number; dangerous?: boolean } = {},
): string {
  const raw = String(error || "").trim();
  if (!raw || /^stopped by you\.?$/i.test(raw)) return raw || "Stopped.";
  if (NO_MODEL.test(raw) && /\b(model|engine|ai service)\b/i.test(raw)) return handoffMessage(raw);
  const sentence = speakError(
    brainError({
      component: "brain-engine",
      error: raw,
      recoverability: "ask-user",
      userAction: "",
    }),
  ).trim();
  const choice = chooseRecovery({
    failure: raw,
    attempts: options.attempts ?? 0,
    timeout: TIMEOUT.test(raw),
    dangerous: options.dangerous ?? false,
  });
  return `${sentence} ${NEXT[choice.kind]}`.trim();
}

/** One plain line, with a next step, for each failure the chat meets most often (the raw error stays in the log). */
const KNOWN: Array<[RegExp, string]> = [
  [
    /\b(offline|no internet|network (?:is )?unreachable|enotfound|econnreset|etimedout)\b/i,
    "FRIDAY cannot reach the network right now. Local models still answer; cloud ones return when it is back. Send again then.",
  ],
  [
    /\b(?:daily|monthly) cap of \$/i,
    "Your spending cap for paid models is reached, so no paid model was used. Free and local models still answer; the cap is in Models > Limits.",
  ],
  [
    /\ba spending cap is set and FRIDAY cannot read what this costs\b/i,
    "A spending cap is set and that model has no price FRIDAY can read, so it was not used. Pick another model, or change the cap in Models > Limits.",
  ],
  [
    /\b(privacy firewall|billing firewall|blocked by (?:the )?(?:privacy|billing)|kept on this pc)\b/i,
    "This turn stayed on this PC: it is private or would cost money, so no cloud model was used. Pick a local model, or allow it in Models.",
  ],
  [
    /\b(model not found|no such model|not installed|model is missing|model missing)\b/i,
    "That model is not installed. Pick another one in Models, or install it there, then send again.",
  ],
  [
    /\b(timed? ?out|took too long|ipc budget)\b/i,
    "The model took too long to answer. Send it again, or pick a faster model in Models.",
  ],
  [
    /\b(connection failed|disconnected|stopped responding|kernel (?:is )?(?:not running|down|restarting)|ai service)\b/i,
    "FRIDAY's local AI service dropped out. It restarts on its own; send your message again in a moment.",
  ],
  [
    /\bstopped mid-answer\b/i,
    "The model stopped in the middle of its answer. Regenerate to try again.",
  ],
];

/**
 * What the chat shows for a failed turn. A stop the owner asked for and an honest "no model" handoff are already
 * plain and stay as they are; everything else becomes one sentence with a next step. The caller keeps the raw
 * error in the brain log.
 */
export function plainFailure(
  error: string,
  options: { attempts?: number; dangerous?: boolean } = {},
): string {
  const raw = String(error || "").trim();
  if (!raw || /^stopped by you\.?$/i.test(raw)) return raw || "Stopped.";
  if (/Want me to help you (?:connect a model|connect one)/i.test(raw)) return raw;
  for (const [pattern, line] of KNOWN) if (pattern.test(raw)) return line;
  return failureText(raw, options);
}
