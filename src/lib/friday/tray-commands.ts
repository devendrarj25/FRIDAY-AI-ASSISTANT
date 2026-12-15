/**
 * FRIDAY · tray menu requests for the voice session (pure).
 *
 * The tray (electron/tray.cjs) asks; the renderer owns the voice session, does it and reports the resulting state back
 * (`voice:state`), which is what the tray then shows. Three requests exist: Mute, Stop speaking and Open voice settings.
 * Pause listening is the one-click kill switch and keeps its own channel (`voice:pause`).
 *
 * The payload crosses a process boundary, so it is read as data: an unknown command, a missing field or a wrong kind is
 * dropped, never guessed. Mute and Stop speaking never open the microphone, so a tray request cannot start a session.
 */
export type TrayVoiceCommand =
  | { command: "mute"; muted: boolean }
  | { command: "stop-speaking" }
  | { command: "open-voice-settings" };

export type TrayCommandHandlers = {
  setMuted: (muted: boolean) => void;
  stopSpeaking: () => void;
  openVoiceSettings: () => void;
};

/** The request a payload carries, or null when it is not one of the three. */
export function normalizeTrayCommand(payload: unknown): TrayVoiceCommand | null {
  if (!payload || typeof payload !== "object") return null;
  const row = payload as { command?: unknown; muted?: unknown };
  if (row.command === "mute") return { command: "mute", muted: row.muted === true };
  if (row.command === "stop-speaking") return { command: "stop-speaking" };
  if (row.command === "open-voice-settings") return { command: "open-voice-settings" };
  return null;
}

/** Run one request. Returns false when the payload was not a known request (nothing ran). */
export function runTrayCommand(payload: unknown, handlers: TrayCommandHandlers): boolean {
  const request = normalizeTrayCommand(payload);
  if (!request) return false;
  if (request.command === "mute") handlers.setMuted(request.muted);
  else if (request.command === "stop-speaking") handlers.stopSpeaking();
  else handlers.openVoiceSettings();
  return true;
}
