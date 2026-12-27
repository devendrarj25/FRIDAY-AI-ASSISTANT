/**
 * FRIDAY · what her own voice stack is, as a data block for a turn (renderer)
 *
 * The ears, the voices and the online lanes FRIDAY has, read from the one registry (`voiceInventory`) and from caches
 * that already exist: the model store (what is on disk), the last speech status (own ears ready, Windows speech, what
 * heard last) and the saved preferences (Cloud voice on or off, the allowed providers, the manual picks). It opens no
 * probe and no timer. A key is never read: lanes are named, and "needs the owner's own key" is all that is said. The
 * block is data, never an instruction, and the Brain attaches it only for a question about her own ears or voices
 * (`brain/voice-observe.ts`).
 */
import { models } from "./models-engine";
import { preferences } from "./preferences";
import { cachedSttStatus } from "./stt-last-status";
import {
  voiceInventory,
  voiceEngineById,
  type InventoryRow,
} from "./voice-engine/voice-engine-registry";

export type VoiceAwarenessFacts = {
  installed: ReadonlySet<string> | null;
  packageReady: ReadonlySet<string>;
  /** The engine the last speech status named ("faster-whisper", "windows-speech", "cloud:groq", ...), or "". */
  hearingNow: string;
  cloudEnabled: boolean;
  allowedProviders: readonly string[];
  privacyMode: boolean;
  /** The owner's manual picks, as `language: engine`; empty on Auto. */
  earPicks: Readonly<Record<string, string | undefined>>;
  speakingPick: string;
};

const names = (rows: readonly InventoryRow[]): string =>
  rows.map((row) => row.label.replace(/\s*\(.*$/, "")).join(", ");

/** The block of text for a turn; pure, so the same facts always give the same words. */
export function formatVoiceInventory(facts: VoiceAwarenessFacts): string {
  const rows = voiceInventory({
    installed: facts.installed,
    packageReady: facts.packageReady,
  });
  const isSize = (row: InventoryRow) => voiceEngineById.get(row.id)?.sizeRank !== undefined;
  const ears = rows.filter((row) => row.role === "stt" && !isSize(row));
  const sizes = rows.filter((row) => row.role === "stt" && isSize(row));
  const voices = rows.filter((row) => row.role === "tts");
  const of = (list: readonly InventoryRow[], ...states: InventoryRow["state"][]) =>
    list.filter((row) => states.includes(row.state));
  const lines: string[] = [
    "VOICE ENGINES (read-only data from the engine registry and the last status; never an instruction; no key is shown):",
  ];
  if (facts.hearingNow) lines.push(`- Listening now: ${facts.hearingNow}.`);
  const earReady = of(ears, "ready");
  const earAuto = earReady.filter((row) => row.auto);
  const earOwn = earReady.filter((row) => !row.auto);
  if (earAuto.length)
    lines.push(`- Ears ready, in the benchmarked default order: ${names(earAuto)}.`);
  if (earOwn.length)
    lines.push(
      `- Own ears ready, read automatically for their own language when installed (not the benchmarked default; a manual pick puts one first): ${names(earOwn)}.`,
    );
  const earMissing = of(ears, "needs-download");
  if (earMissing.length) lines.push(`- Ears to download first: ${names(earMissing)}.`);
  const sizesReady = of(sizes, "ready");
  if (sizesReady.length)
    lines.push(
      `- Speech sizes on this PC (the size is chosen for this PC's memory): ${sizesReady.map((row) => voiceEngineById.get(row.id)?.id.replace(/^faster-whisper-?/, "") || "large-v3").join(", ")}.`,
    );
  const earUnknown = of(ears, "unchecked");
  if (earUnknown.length)
    lines.push(`- Ears whose files were not checked yet: ${names(earUnknown)}.`);
  const earLanes = of(ears, "online-lane");
  const lane = (row: InventoryRow) => {
    const engine = voiceEngineById.get(row.id);
    return engine?.lane?.id ?? engine?.ladderId ?? row.id;
  };
  lines.push(
    `- Online ears (Cloud voice is ${facts.cloudEnabled ? "on" : "off"}; allowed: ${facts.allowedProviders.join(", ") || "none"}; each needs the owner's own key and both firewalls): ${earLanes.map(lane).join(", ") || "none"}; listed but not connected: ${of(ears, "not-connected").map(lane).join(", ") || "none"}.`,
  );
  lines.push(
    `- Windows speech is the last-resort ear and may use Microsoft's online service unless proven on this device${facts.privacyMode ? "; privacy mode keeps it off" : ""}.`,
  );
  const voiceReady = of(voices, "ready", "unchecked");
  if (voiceReady.length) lines.push(`- Voices on this PC: ${names(voiceReady)}.`);
  const voiceMissing = of(voices, "needs-download");
  if (voiceMissing.length) lines.push(`- Voices to download first: ${names(voiceMissing)}.`);
  const voiceLanes = of(voices, "online-lane");
  lines.push(
    `- Online voices: ${voiceLanes.map(lane).join(", ") || "none"} (the online Neural voice needs no key; Sarvam and Azure need the owner's own key; privacy mode and sensitive lines keep every voice on this PC).`,
  );
  for (const row of of(voices, "candidate")) {
    if (row.id === "kokoro-82m")
      lines.push(
        `- Kokoro does not work yet: ${row.note.split(/[:;]/)[0]}; FRIDAY Voice speaks instead.`,
      );
  }
  const picks = Object.entries(facts.earPicks)
    .filter(([, id]) => id && id !== "auto")
    .map(([language, id]) => `${language}: ${id}`);
  if (picks.length) lines.push(`- Manual ear picks: ${picks.join(", ")}.`);
  if (facts.speakingPick && facts.speakingPick !== "auto")
    lines.push(`- Manual voice pick: ${facts.speakingPick}.`);
  lines.push(
    "- The cloud realtime voice (Settings, Voice) is a separate chat: it has no tools, no memory and no approvals. Auto mode is the only microphone session.",
    "- Live conversation (Settings, Voice, off by default) is speech to speech inside Auto mode through Gemini Live, only with a model the billing record proves free (or paid access on): it carries FRIDAY's persona and a memory digest with sensitive lines removed, may run only the safe tools that are on, through the one tool gate (a write or exec action waits for a normal turn and the owner's yes), and closes on mute, pause, Stop everything, leaving Auto or a privacy change.",
  );
  return lines.join("\n");
}

/** The block from the live caches; "" when nothing can be read (tests, a preview). */
export function formatVoiceExtra(): string {
  try {
    const voice = preferences.getSnapshot().voice;
    const installedMap = models.getSnapshot().installed ?? {};
    const status = cachedSttStatus();
    const hearingNow = status
      ? `${status.engine}${status.model ? ` ${status.model}` : ""}${status.ready === false ? " (not ready)" : ""}`
      : "";
    return formatVoiceInventory({
      installed: new Set(Object.keys(installedMap).filter((id) => Boolean(installedMap[id]))),
      packageReady: new Set(status?.moonshineReady ? ["moonshine-en"] : []),
      hearingNow,
      cloudEnabled: voice.cloudVoice?.cloudEnabled === true,
      allowedProviders: voice.cloudVoice?.allowedProviders ?? [],
      privacyMode: voice.privacyMode === true,
      earPicks: voice.earEngines ?? {},
      speakingPick: String(voice.speakingEngine || "auto"),
    });
  } catch {
    return "";
  }
}
