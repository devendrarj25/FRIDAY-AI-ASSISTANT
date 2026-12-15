/**
 * FRIDAY · the words of the Auto bar's small states (pure).
 *
 * The bar's buttons keep their existing labels. This holds only the extra words a state needs: why Reset microphone is
 * off, what Pause listening also does, the copy note, and the confirm step of "delete heard". The component draws them.
 */

export type PauseFacts = { paused: boolean };

/** The Pause listening title: it says plainly that it also ends running voice tasks and the current turn. */
export function pauseTitle(facts: PauseFacts): string {
  return facts.paused
    ? "Resume listening: opens the microphone again"
    : "Pause listening: closes the microphone and also stops running voice tasks and the current turn. The tray's Pause listening does the same.";
}

/** Why Reset microphone cannot act, or "" when it can. A closed microphone is closed on purpose, so the button says why. */
export function resetMicBlockedReason(facts: {
  muted: boolean;
  paused: boolean;
  stopped: boolean;
}): string {
  if (facts.stopped) return "Reset microphone is off while Stop everything is on";
  if (facts.muted) return "Reset microphone is off while voice is muted. Unmute first.";
  if (facts.paused) return "Reset microphone is off while listening is paused. Resume first.";
  return "";
}

export type CopyNote = "idle" | "copied" | "failed";

export function copyStripFace(note: CopyNote): { label: string; title: string } {
  if (note === "copied") return { label: "copied", title: "Copied the transcript" };
  if (note === "failed") {
    return {
      label: "copy failed",
      title: "The transcript could not be copied. Select the text and copy it, or try again.",
    };
  }
  return { label: "copy", title: "Copy transcript" };
}

export type DeleteStep = "idle" | "confirm";

/** "delete heard" removes the heard log on this PC for good, so the first click only asks and the second one deletes. */
export function deleteHeardFace(step: DeleteStep): { label: string; title: string } {
  return step === "confirm"
    ? {
        label: "delete heard? click again",
        title:
          "Click again to delete the heard log on this PC for good. It cannot be undone. It cancels by itself in a few seconds.",
      }
    : { label: "delete heard", title: "Delete the heard log on this PC" };
}

/** How long the delete confirmation waits before it cancels itself. */
export const DELETE_CONFIRM_MS = 5000;
