/**
 * Toolkit signals from the main process that reach the owner whatever page is open: a notice (a timer that rang, a
 * download that finished; main's `toolpacks:notice`) shows as a toast, and a spoken line (`toolpacks:speak`) goes to
 * Auto mode, which says it under its own rules: Chat and Manual never speak, and mute, quiet hours and the tray pause
 * hold it. Both payloads are a toolkit's text, so they are only shown or said, never acted on.
 */

export type ToolkitSignalBridge = {
  onToolNotice?: (cb: (notice: unknown) => void) => () => void;
  onToolSpeak?: (cb: (line: unknown) => void) => () => void;
};

export type ToolkitSignalSinks = {
  notice: (title: string, body: string) => void;
  speak: (line: string) => void;
};

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Subscribes both signals; the answer unsubscribes them. A bridge without them (the web preview) does nothing. */
export function attachToolkitSignals(
  bridge: ToolkitSignalBridge | null | undefined,
  sinks: ToolkitSignalSinks,
): () => void {
  const offs: (() => void)[] = [];
  const offNotice = bridge?.onToolNotice?.((payload) => {
    const row = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const title = text(row["title"], 120) || "FRIDAY";
    const body = text(row["body"], 400);
    sinks.notice(title, body);
  });
  if (offNotice) offs.push(offNotice);
  const offSpeak = bridge?.onToolSpeak?.((payload) => {
    const row = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const line = text(row["text"], 300);
    if (line) sinks.speak(line);
  });
  if (offSpeak) offs.push(offSpeak);
  return () => offs.forEach((off) => off());
}
