/**
 * FRIDAY · the owner's own voices for FRIDAY to speak with.
 *
 * The page side of `electron/own-voices.cjs`: check a recording, make a voice from it, list, rename and remove voices.
 * Everything happens on this PC. A voice is made only with a consent: it is the owner's own voice, or he has the
 * person's permission. To speak with one, hand it to `adoptOwnVoice` (voice-library.ts); its style is `own:<id>`.
 */

type OwnVoiceBridge = {
  ownVoiceList?: () => Promise<OwnVoice[]>;
  ownVoiceCheck?: (payload: { name: string; data: ArrayBuffer }) => Promise<RecordingCheck>;
  ownVoiceMake?: (payload: {
    name: string;
    data: ArrayBuffer;
    label: string;
    consent: OwnVoiceConsent;
  }) => Promise<OwnVoiceResult>;
  ownVoiceRename?: (payload: { id: string; label: string }) => Promise<OwnVoiceResult>;
  ownVoiceRemove?: (id: string) => Promise<{ ok: boolean; code?: string; reason?: string }>;
  ownVoiceExport?: (id: string) => Promise<{ ok: boolean; reason?: string; name?: string }>;
  ownVoiceSample?: (id: string) => Promise<{ ok: boolean; mime?: string; audioBase64?: string }>;
};

const desktopBridge = (): OwnVoiceBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: OwnVoiceBridge }).friday ?? null);

export type OwnVoiceConsent = "own-voice" | "permission";

export type OwnVoice = {
  id: string;
  /** What the speech engine is asked for: `own:<id>`. */
  style: string;
  label: string;
  /** Seconds of the recording the voice was made from. */
  seconds: number;
  createdAt: string;
  consent: OwnVoiceConsent | "";
  /** His own voice, a recording he uploaded, or made here from a description. */
  origin?: "own" | "uploaded" | "made";
};

export type RecordingCheck = {
  ok: boolean;
  /** `short`, `silent`, `clipped`, `noisy`, `two-voices`, `unreadable`, `too-long`, `type`, `empty`... or "". */
  code: string;
  /** One plain sentence for the owner: what is wrong and what to do. */
  reason: string;
  seconds?: number;
  speechSeconds?: number;
  noiseDb?: number | null;
  /** The part of the recording a voice would be made from, in seconds. */
  from?: number;
  to?: number;
  /** False when FRIDAY Voice Live is not downloaded here, so no voice can be made yet. */
  engineReady?: boolean;
};

export type OwnVoiceResult =
  { ok: true; voice: OwnVoice } | { ok: false; code: string; reason: string };

/** The sound files a voice can be made from, for a file picker. */
export const OWN_VOICE_ACCEPT = ".wav,.mp3,.m4a,.aac,.ogg,.oga,.opus,.flac,.webm,.mp4,audio/*";

const NEEDS_APP = "Making a voice needs the FRIDAY desktop app.";
const OWN_STYLE = /^own:[a-z0-9][a-z0-9-]{0,47}$/;

/** `own:<id>` when the value is one, else "". */
export const cleanOwnStyle = (value: unknown): string =>
  typeof value === "string" && OWN_STYLE.test(value) ? value : "";

type Recording = { file: Blob; name?: string };

async function payloadOf({ file, name }: Recording): Promise<{ name: string; data: ArrayBuffer }> {
  const given = name || (file as File).name || "";
  // A recording made in the app has no name; its type says what it is.
  const kind = /webm/.test(file.type) ? "webm" : /ogg/.test(file.type) ? "ogg" : "wav";
  return { name: given || `recording.${kind}`, data: await file.arrayBuffer() };
}

const plain = (error: unknown): string => String((error as Error)?.message || error).slice(0, 200);

export async function listOwnVoices(): Promise<OwnVoice[]> {
  const rows = await desktopBridge()?.ownVoiceList?.();
  return Array.isArray(rows) ? rows : [];
}

/** Whether this recording is good enough, before a voice is made from it. */
export async function checkOwnVoiceRecording(recording: Recording): Promise<RecordingCheck> {
  const api = desktopBridge();
  if (!api?.ownVoiceCheck) return { ok: false, code: "no-desktop", reason: NEEDS_APP };
  try {
    return await api.ownVoiceCheck(await payloadOf(recording));
  } catch (error) {
    return { ok: false, code: "failed", reason: `The recording was not checked: ${plain(error)}` };
  }
}

/** Make a voice from a recording. Takes a few seconds; nothing of a failed try stays on the disk. */
export async function makeOwnVoice(
  input: Recording & { label: string; consent: OwnVoiceConsent },
): Promise<OwnVoiceResult> {
  const api = desktopBridge();
  if (!api?.ownVoiceMake) return { ok: false, code: "no-desktop", reason: NEEDS_APP };
  try {
    const made = await api.ownVoiceMake({
      ...(await payloadOf(input)),
      label: input.label,
      consent: input.consent,
    });
    return made?.ok
      ? made
      : {
          ok: false,
          code: made?.code || "failed",
          reason: made?.reason || "The voice was not made.",
        };
  } catch (error) {
    return { ok: false, code: "failed", reason: `The voice was not made: ${plain(error)}` };
  }
}

export async function renameOwnVoice(id: string, label: string): Promise<OwnVoiceResult> {
  const api = desktopBridge();
  if (!api?.ownVoiceRename) return { ok: false, code: "no-desktop", reason: NEEDS_APP };
  return api.ownVoiceRename({ id, label });
}

export async function removeOwnVoice(
  id: string,
): Promise<{ ok: boolean; code?: string; reason?: string }> {
  const api = desktopBridge();
  if (!api?.ownVoiceRemove) return { ok: false, code: "no-desktop", reason: NEEDS_APP };
  return api.ownVoiceRemove(id);
}

/** Save the clip a voice speaks from as a sound file he picks a place for; from it the voice can be made again anywhere. */
export async function exportOwnVoice(
  id: string,
): Promise<{ ok: boolean; reason?: string; name?: string }> {
  const api = desktopBridge();
  if (!api?.ownVoiceExport) return { ok: false, reason: NEEDS_APP };
  return api.ownVoiceExport(id);
}

/** The recording a voice was made from, as a playable data address; "" when it is gone. */
export async function ownVoiceSampleUrl(id: string): Promise<string> {
  const found = await desktopBridge()?.ownVoiceSample?.(id);
  return found?.ok && found.audioBase64 ? `data:${found.mime};base64,${found.audioBase64}` : "";
}

/** The rows of the check, each with what was measured. A row after the one that failed was not reached. */
export function checkRows(check: RecordingCheck): { label: string; ok: boolean; detail: string }[] {
  const failed = check.ok ? "" : check.code;
  const order = ["unreadable", "too-long", "short", "silent", "clipped", "noisy", "two-voices"];
  const at = failed ? order.indexOf(failed) : order.length;
  const row = (label: string, codes: string[], detail: string) => {
    const mine = codes.map((code) => order.indexOf(code));
    if (failed && Math.min(...mine) > at) return null;
    // A recording that is noisy all through is refused before its speech was measured.
    if (failed === "noisy" && check.from === undefined && mine.every((n) => n > 0 && n < at))
      return null;
    return { label, ok: !codes.includes(failed), detail };
  };
  const seconds = (value: number | undefined) =>
    value === undefined ? "" : `${Math.round(value * 10) / 10} s`;
  return [
    row("Can be read", ["unreadable"], seconds(check.seconds)),
    row(
      "Enough speech",
      ["too-long", "short", "silent"],
      check.from !== undefined && check.to !== undefined
        ? `uses ${seconds(check.to - check.from)} of it`
        : seconds(check.speechSeconds),
    ),
    row("Not too loud", ["clipped"], ""),
    row(
      "Little noise",
      ["noisy"],
      check.noiseDb == null ? "" : `speech is ${Math.round(check.noiseDb)} dB over the noise`,
    ),
    row("One person only", ["two-voices"], ""),
  ].filter((line) => line !== null);
}
