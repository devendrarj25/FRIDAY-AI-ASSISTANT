/**
 * Typed chat and Manual mode. Auto still owns the microphone and speech.
 * This file only shapes the prompt and how a stopped or tool-using turn looks.
 */

import { asksForDevanagari, replyLanguageLine } from "./brain/turn-hints";
import {
  detectTurnLanguage,
  labelLanguages,
  SHORT_TURN_WORDS,
} from "./voice-engine/hinglish-lexicon";

const DEVANAGARI = /[\u0900-\u097F]/;
const LATIN = /[A-Za-z]/;
const ROMAN_HINGLISH = /\b(kya|hai|hain|nahi|nahin|karo|karna|batao|bata|yaad)\b/i;

export type TurnLanguage = "hindi" | "hinglish" | "english";

/** Language of the latest typed line. A pinned Settings language is applied by the caller. */
export function turnLanguage(text: string): TurnLanguage {
  const sample = text.trim();
  const devanagari = DEVANAGARI.test(sample);
  const latin = LATIN.test(sample);
  if (devanagari && latin) return "hinglish";
  if (devanagari) return "hindi";
  if (ROMAN_HINGLISH.test(sample)) return "hinglish";
  return "english";
}

/**
 * The reply-language line of a typed turn, by the one rule the ear's hints feed too (brain/turn-hints.ts `replyScript`):
 * Hinglish in Roman letters for a Hindi or Hinglish line, English for an English one. "" when he asks for Hindi letters
 * or a translation (his own words say it), and for one or two words that are no sure sign ("open chrome").
 */
export function typedLanguageLine(text: string): string {
  if (asksForDevanagari(text)) return "";
  const words = text.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  if (words.length < SHORT_TURN_WORDS && !DEVANAGARI.test(text)) {
    const hindi = labelLanguages(words).includes("hi");
    return hindi ? replyLanguageLine({ lang: "hi-en" }, false, "chat") : "";
  }
  return replyLanguageLine({ lang: detectTurnLanguage(text).lang }, false, "chat");
}

/**
 * Extra system text for a typed turn. Standing english / hindi / hinglish
 * settings stay; follow-user matches the last message.
 */
export function manualChatGuide(prompt: string, replyLanguage: string): string {
  const follow = replyLanguage === "follow-user" || replyLanguage === "";
  const match = follow
    ? typedLanguageLine(prompt) || "Answer in the language of the talk so far."
    : "The language setting already chosen stays in force.";
  return [
    "MANUAL CHAT — this is typed. Do not ask them to use the microphone, and do not say you are speaking.",
    "Answer like a person in the room: the point first, then the detail they need.",
    match,
    "A normal turn is a few sentences. Use a list or code only when they asked for one, or when the answer is itself a list or code.",
    "Never invent a file, a device, or a number a tool did not return. If a tool failed, say so in one sentence and answer from what you do have.",
  ].join(" ");
}

/** Same sentence `brain.send` returns when a turn is already running. */
export const BUSY_TURN_MESSAGE = "I'm still working on the last request — one moment.";

/** A send while a picked file is still being read waits; the draft stays. */
export const READING_MESSAGE = "Still reading your file — send again in a moment.";

/** Saved-chat switch while a reply is still streaming. New chat still stops that reply. */
export const BUSY_SWITCH_MESSAGE = "Finish or stop this reply before opening another chat.";

/**
 * A typed send that has not been accepted stays in the box.
 * Empty input stays quiet. A busy or refused turn gets one visible line.
 */
export function chatSendHold(input: {
  text: string;
  busy: boolean;
  accepted?: boolean;
  message?: string | null;
}): { send: boolean; notice: string | null } {
  if (!input.text.trim()) return { send: false, notice: null };
  if (input.busy || input.accepted === false) {
    const notice = input.message?.trim() || BUSY_TURN_MESSAGE;
    return { send: false, notice };
  }
  return { send: true, notice: null };
}

/** Opening a different saved chat waits. The draft and the live reply stay. */
export function chatSwitchHold(opened: boolean): { notice: string | null } {
  return opened ? { notice: null } : { notice: BUSY_SWITCH_MESSAGE };
}

/**
 * A stop with text keeps that bubble. An empty stop is one line, "Stopped."
 * Any other error with text is folded into the same bubble.
 */
export function settleInterrupted(
  answer: string,
  error: string,
): { keep: boolean; text: string | null } {
  const partial = answer.trim().length > 0;
  if (error === "Stopped by you." && partial) return { keep: true, text: null };
  if (error === "Stopped by you.") return { keep: false, text: "Stopped." };
  if (partial) {
    const body = answer.replace(/\s+$/u, "");
    return { keep: true, text: `${body}\n\n[${error}]` };
  }
  return { keep: false, text: error };
}

const TOOL_LABEL: Record<string, string> = {
  fs_read: "fs.read",
  "fs.read": "fs.read",
  android_list: "android.list",
  "android.list": "android.list",
  bluetooth_list: "bluetooth.list",
  "bluetooth.list": "bluetooth.list",
  bluetooth_scan: "bluetooth.scan",
  "bluetooth.scan": "bluetooth.scan",
  network_discover: "network.discover",
  "network.discover": "network.discover",
};

/** Header line while a read-only model tool is running. */
export function toolActivity(name: string): string {
  const raw = String(name || "").trim();
  const label = TOOL_LABEL[raw] ?? raw.replaceAll("_", ".");
  return `Checking ${label}.`;
}

/** A tool's name as the HUD and the trace say it: "tk__system-monitor__hardware" is "system-monitor hardware". */
export function toolTitle(name: string): string {
  const raw = String(name || "").trim();
  return (
    TOOL_LABEL[raw] ??
    (raw
      .replace(/^tk__/, "")
      .replace(/__|[/#]/g, " ")
      .replace(/_/g, " ")
      .trim() ||
      "a tool")
  );
}

/**
 * The words next to the message count while a turn runs: what the turn is really doing (waiting for a first token,
 * checking, repairing, running a tool) instead of a constant "streaming" that was shown before any word arrived.
 */
export function chatStatusLabel(input: {
  busy: boolean;
  count: number;
  executeDetail: string;
  hasAnswerText: boolean;
}): string {
  if (!input.busy) return `${input.count} ${input.count === 1 ? "message" : "messages"}`;
  const detail = input.executeDetail.trim();
  if (/^(checking|repairing|waiting for your approval|cross-checking)/i.test(detail)) return detail;
  if (/^streaming/i.test(detail) || input.hasAnswerText) return "streaming…";
  return detail || "waiting for the model…";
}

/** The longest chat title; a rename keeps the old one when the new one is empty. */
export const CHAT_TITLE_MAX = 60;

export function renamedTitle(oldTitle: string, input: string): string {
  const next = input.replace(/\s+/g, " ").trim().slice(0, CHAT_TITLE_MAX);
  return next || oldTitle;
}

/**
 * The line over the composer while the local AI service is down or coming back. The draft stays, and the message
 * goes out when it is back. Silent in the browser preview and before the first status check has answered.
 */
export function kernelChatNotice(input: {
  desktop: boolean;
  connected: boolean;
  polled: boolean;
}): string | null {
  if (!input.desktop || !input.polled || input.connected) return null;
  return "The local AI service is restarting — your message will send when it is back.";
}
