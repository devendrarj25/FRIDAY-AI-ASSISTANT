/**
 * Doctor's rows about FRIDAY's ear and voice. They read the recogniser, the speech engines and the microphone code, so
 * they are a module of their own that doctor-engine.ts loads with the first scan.
 */
import type { DoctorCheck } from "./doctor-engine";
import { preferences } from "./preferences";
import { speechDoctorRows } from "./speech-core";
import { liveSttFromStatus, rememberedLiveStt, sttLadderDoctor } from "./speech-stt";
import { earsStatsNow } from "./voice-audio";
import {
  fridayVoiceDoctorRows,
  noteFridayVoiceStatus,
  voiceDoctorMarks,
  voiceLayerChecks,
} from "./voice-doctor";
import { audioPlan } from "./voice-engine/audio-plan-live";
import type { PlanRowView } from "./voice-engine/audio-plan-rows";
import { echoDiagnostics } from "./voice-engine/echo-live";
import { neuralVoiceStatus } from "./voice-library";
import { cachedSttStatus } from "./stt-last-status";

/** The stored listening choices with what was really measured (null when nothing ran); never throws. */
function earsDoctorInput() {
  let stats = null;
  try {
    stats = earsStatsNow();
  } catch {
    /* an unreadable front end is simply not measured */
  }
  const voice = preferences.getSnapshot().voice;
  const plan = audioPlanView();
  const status = cachedSttStatus();
  const hinglish = {
    pref: voice.hinglishEar,
    ready: status?.hinglishEarTrelisReady ?? null,
    ...(status?.hinglishEarSkipped ? { skipped: status.hinglishEarSkipped } : {}),
  };
  return {
    prefs: voice.ears,
    stats,
    gate: voice.interruptGate,
    hinglish,
    ...(plan ? { plan } : {}),
  };
}

/** The listening plan for this PC with its probe state and the echo counters; null when it cannot be read. */
function audioPlanView(): PlanRowView | undefined {
  try {
    const echo = echoDiagnostics();
    return {
      plan: audioPlan.plan(),
      probe: audioPlan.state().probe,
      problems: audioPlan.state().problems,
      tuning: audioPlan.record(),
      echo: echo.attached
        ? {
            cancelledFrames: echo.cancelledFrames,
            reductionDb: echo.reductionDb,
            fellBack: echo.fellBack === true,
          }
        : null,
    };
  } catch {
    return undefined;
  }
}

function sttLadderChecks(): DoctorCheck[] {
  const remembered = rememberedLiveStt();
  const state = cachedSttStatus();
  if (remembered) return [sttLadderDoctor(remembered, state?.ownEars)];
  if (!state || state.engine === "browser") return [];
  const lang = preferences.getSnapshot().voice.recognitionLang || "auto";
  return [
    sttLadderDoctor(
      liveSttFromStatus(state, lang, preferences.getSnapshot().voice.privacyMode === true),
      state.ownEars,
    ),
  ];
}

/** Asks the speech worker how FRIDAY Voice is; a failure is its answer, with the reason. */
export async function askVoiceStatus(): Promise<void> {
  try {
    const answer = await neuralVoiceStatus();
    if (answer?.fridayVoice) noteFridayVoiceStatus(answer.fridayVoice);
    else noteFridayVoiceStatus(null, answer?.reason || "the speech worker sent no voice status");
  } catch (failure) {
    noteFridayVoiceStatus(null, failure ?? "no answer");
  }
}

/** The voice layers, FRIDAY Voice and the ear, from what is known now. */
export const voiceChecks = (): DoctorCheck[] => [
  ...voiceLayerChecks(voiceDoctorMarks(), earsDoctorInput()),
  ...fridayVoiceDoctorRows(),
  ...sttLadderChecks(),
];

let speechRows: DoctorCheck[] | null = null;
/** The self-test of the speech code. It tests the program and not the PC, so it runs once. */
export const speechChecks = (): DoctorCheck[] => (speechRows ??= speechDoctorRows());
