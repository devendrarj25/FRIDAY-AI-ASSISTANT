/**
 * FRIDAY · "Speaking now with": the route read-out (pure).
 *
 * One line and a few facts for the engine that really spoke the last reply, from the route the speak path
 * remembered (`SpeechRoute`) and the identity numbers it was asked for. Settings > Voice and the Voice page show the
 * same line, so what the owner reads is what the speaker did, with the fallback note when a better engine could not.
 */
import { identityFor, identityLanguage, type IdentitySettings } from "./identity-for";
import type { SpeakingEngineId } from "../tts-ladder";

export type RouteLike = {
  engine: string;
  voiceId: string;
  lang: string;
  cloud: boolean;
  note: string;
};

/** The ids a route's engine word can mean, by the words the speak paths use. */
export function engineOfRoute(route: Pick<RouteLike, "engine" | "cloud">): SpeakingEngineId | null {
  const word = route.engine.toLowerCase();
  if (word === "sarvam") return "sarvam";
  if (word === "azure-speech" || word === "azure") return "azure-speech";
  if (word.includes("edge")) return "edge";
  if (word === "speechsynthesis" || word === "browser") return "browser";
  if (word === "sapi" || word === "windows-sapi" || word === "system") return "sapi";
  if (word.includes("kokoro")) return "kokoro";
  if (word.includes("hindi-light")) return "hindi-light";
  if (word.includes("supertonic") || word.includes("friday") || word === "local")
    return "supertonic";
  return null;
}

export type SpeakingNow = {
  /** The engine that spoke, or null when the route is empty or unknown. */
  engine: SpeakingEngineId | null;
  /** One line for the page. */
  line: string;
  voiceId: string;
  language: "hi" | "en";
  /** Where the text went. */
  where: "this PC" | "an online service" | "unknown";
  mood: string;
  pitchSt: number;
  /** The reason another engine spoke, or why a part of the identity was left out; empty when nothing to say. */
  note: string;
};

export function speakingNow(route: RouteLike | null, settings: IdentitySettings): SpeakingNow {
  const language = identityLanguage(route?.lang);
  if (!route || !route.engine) {
    return {
      engine: null,
      line: "Nothing has been spoken yet.",
      voiceId: "",
      language,
      where: "unknown",
      mood: "",
      pitchSt: 0,
      note: "",
    };
  }
  const engine = engineOfRoute(route);
  const identity = engine ? identityFor(engine, language, settings) : null;
  const voice = route.voiceId || identity?.voiceId || "";
  const where = route.cloud ? "an online service" : "this PC";
  const name = engine ?? route.engine;
  const notes = [route.note, ...(identity?.notes ?? [])].filter(Boolean).join(" ");
  return {
    engine,
    line: `Speaking now with ${name}${voice ? ` (${voice})` : ""}, ${language === "hi" ? "Hindi" : "English"}, from ${where}.`,
    voiceId: voice,
    language,
    where,
    mood: identity?.mood ?? "",
    pitchSt: identity?.pitchSt ?? 0,
    note: notes,
  };
}
