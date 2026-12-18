/**
 * FRIDAY · which engine heard, answered and spoke (pure read-outs for Voice diagnostics and Settings > Voice).
 *
 * Cloud mode falls back to this PC whenever a cloud ear, model or voice is refused, resting, offline or wrong, so the
 * owner is told which one really did each part, and why a cloud one did not. Nothing here changes a setting or opens
 * a connection; every line comes from a result the engines already return.
 */

/** The names a lane id is shown with. An id not listed is shown as it is. */
const LANE_LABEL: Record<string, string> = {
  openai: "OpenAI",
  groq: "Groq",
  sarvam: "Sarvam",
  "azure-speech": "Azure Speech",
  xai: "xAI",
};
const laneLabel = (id: string): string => LANE_LABEL[id] ?? id;

/** What the last heard turn carries: the engine that read the audio, and a cloud ear that was asked for but not used. */
export type HeardBy = {
  engine: string;
  cloudTried?: { lane: string; why: string } | null | undefined;
};

/** "Heard by ..." for the last turn, saying where the audio went and why a cloud ear did not read it. */
export function heardByLine(heard: HeardBy | null | undefined): string {
  if (!heard || !heard.engine) return "nothing has been heard yet";
  const engine = String(heard.engine);
  if (engine.startsWith("cloud:"))
    return `the ${laneLabel(engine.slice(6))} cloud ear (this clip went to the provider)`;
  const skipped = heard.cloudTried?.lane
    ? `; the ${laneLabel(heard.cloudTried.lane)} cloud ear did not read it (${heard.cloudTried.why})`
    : heard.cloudTried
      ? `; the cloud ear did not read it (${heard.cloudTried.why})`
      : "";
  return `this PC's ear (${engine})${skipped}`;
}

/** The slice of the brain's `answeredBy` the read-outs use. */
export type AnsweredByLike = {
  badge?: string | undefined;
  display?: string | undefined;
  line?: string | undefined;
  chain?: ReadonlyArray<{ display: string; reason: string }> | undefined;
};

/** "Answered by ..." for the last turn: the winner, and each model that failed before it. */
export function answeredByLine(answered: AnsweredByLike | null | undefined): string {
  return answered?.line?.trim() || "no answer yet";
}

/**
 * The plain notice for a turn whose cloud model failed and a model on this PC answered instead, or null. The cause is
 * the first failed model and its reason, so a caller says it once per cause, never once per turn.
 */
export function brainFellBackNotice(
  answered: AnsweredByLike | null | undefined,
): { cause: string; line: string } | null {
  const first = answered?.chain?.[0];
  if (!first || String(answered?.badge || "").toUpperCase() !== "LOCAL") return null;
  return {
    cause: `brain|${first.display}|${first.reason}`,
    line: `${first.display} did not answer (${first.reason}), so ${answered?.display || "the model on this PC"} answered instead.`,
  };
}

/** The slice of the voice mode status the waiting line reads (desktop.ts `VoiceModeStatus`). */
export type WaitingStatus = {
  earMode?: string | undefined;
  speakerMode?: string | undefined;
  paidAccess?: boolean | undefined;
  waitingPaid?: { ear?: readonly string[]; speaker?: readonly string[] } | undefined;
};

/**
 * The one honest line for a stage set to Cloud or Hybrid whose only keyed cloud lanes are paid or without a
 * free-allowance proof, while paid access is off: nothing is sent, the PC does the work, and what would open it.
 * Empty when there is nothing to say. The billing firewall is untouched: this only explains it.
 */
export function waitingPaidLine(
  status: WaitingStatus | null | undefined,
  stage: "ear" | "speaker",
): string {
  if (!status || status.paidAccess === true) return "";
  const mode = stage === "ear" ? status.earMode : status.speakerMode;
  if (mode !== "cloud" && mode !== "hybrid") return "";
  const ids = status.waitingPaid?.[stage] ?? [];
  if (!ids.length) return "";
  const names = [...new Set(ids.map(laneLabel))].join(", ");
  const verb = stage === "ear" ? "listens" : "speaks";
  return `Cloud ${stage === "ear" ? "listening" : "speaking"} is waiting for paid access (${names}: no free-allowance proof). This PC ${verb} meanwhile.`;
}
