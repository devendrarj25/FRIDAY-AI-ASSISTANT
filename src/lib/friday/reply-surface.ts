/**
 * FRIDAY · which replies Auto mode may read aloud
 *
 * Chat is text only and never speaks. A reply to a line typed in Chat stays text even when the owner switches to
 * Auto while it is still streaming or just after it finished: only turns that began in Auto (voice surface) are
 * spoken. Pure, so the rule is pinned without a speaker.
 */

type Row = {
  role: "user" | "friday";
  runId?: string | undefined;
  source?: "voice" | "chat" | undefined;
};

/** The runs whose user line was typed in Chat. */
export function chatSurfaceRunIds(messages: readonly Row[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role === "user" && message.source === "chat" && message.runId)
      ids.add(message.runId);
  }
  return ids;
}

/** True when this FRIDAY message belongs to a turn typed in Chat. */
export function isChatSurfaceReply(message: Row, chatRuns: ReadonlySet<string>): boolean {
  return message.role === "friday" && Boolean(message.runId) && chatRuns.has(message.runId!);
}
