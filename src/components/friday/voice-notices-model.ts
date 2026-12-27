/**
 * FRIDAY · why she cannot hear, think or speak now, each with the one press that mends it (pure).
 *
 * The faults of the microphone and of the speech model have panels of their own in the same notice row (MicFaultPanel,
 * EarFaultPanel), and a running download or repair says what it does. Here stand the states between them: switches that
 * are off, a call, a brain without a model, a voice that could not speak.
 */
import type { QuickPickFault } from "@/lib/friday/model-quick-pick";

export type VoiceNoticeAction =
  | "resume-all"
  | "resume"
  | "unmute"
  | "listen-in-call"
  | "restart-service"
  | "get-model"
  | "connect-model"
  | "choose-model"
  | "speak-replies"
  | "fix-voice";

export type VoiceNotice = {
  id: VoiceNoticeAction;
  part: "hear" | "think" | "speak";
  line: string;
  label: string;
  /** His own switch, not a fault: shown quietly. */
  chosen: boolean;
};

export function voiceNotices(facts: {
  stopped: boolean;
  paused: boolean;
  muted: boolean;
  heldByCall: boolean;
  /** The local AI service (kernel) answered the last time it was asked; null while nothing was asked. */
  serviceUp: boolean | null;
  model: QuickPickFault | null;
  speakReplies: boolean;
  /** Why the last line could not be spoken, "" when it was. */
  voiceFailed: string;
  /** The error chip beside it already carries Fix voice. */
  fixShown: boolean;
}): VoiceNotice[] {
  // These three stop everything after them, so only the first is said.
  if (facts.stopped)
    return [
      {
        id: "resume-all",
        part: "hear",
        line: "Stop everything is on: she does not listen, think or speak.",
        label: "Resume FRIDAY",
        chosen: true,
      },
    ];
  if (facts.paused)
    return [
      {
        id: "resume",
        part: "hear",
        line: "Listening is paused: she does not hear you.",
        label: "Resume listening",
        chosen: true,
      },
    ];
  if (facts.muted)
    return [
      {
        id: "unmute",
        part: "hear",
        line: "Muted: she does not hear you and does not speak.",
        label: "Unmute voice",
        chosen: true,
      },
    ];
  const rows: VoiceNotice[] = [];
  if (facts.heldByCall)
    rows.push({
      id: "listen-in-call",
      part: "hear",
      line: "A call is open, so she does not listen.",
      label: "Listen anyway",
      chosen: false,
    });
  if (facts.serviceUp === false)
    rows.push({
      id: "restart-service",
      part: "think",
      line: "The local AI service is not running, so she cannot think.",
      label: "Restart it",
      chosen: false,
    });
  else if (facts.model)
    rows.push({
      id:
        facts.model.repair === "get"
          ? "get-model"
          : facts.model.repair === "connect"
            ? "connect-model"
            : "choose-model",
      part: "think",
      line: facts.model.line,
      label: facts.model.label,
      chosen: false,
    });
  if (!facts.speakReplies)
    rows.push({
      id: "speak-replies",
      part: "speak",
      line: "Speak replies is off: her answers are only written.",
      label: "Turn it on",
      chosen: true,
    });
  else if (facts.voiceFailed && !facts.fixShown)
    rows.push({
      id: "fix-voice",
      part: "speak",
      line: facts.voiceFailed,
      label: "Fix voice",
      chosen: false,
    });
  return rows;
}
