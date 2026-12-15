/**
 * FRIDAY · what the Voice diagnostics buttons do when they fail (pure).
 *
 * Each button runs a real probe and must never fail silently: a self-test that throws becomes an error with Retry, the
 * wake recheck says it is busy and then what it found, and Copy diagnostics says copied or failed. The probes are passed
 * in, so a test injects a rejecting one. Nothing here reads a clock or the hardware.
 */
import type { WakeEngineStatus } from "./wake-engine";

/** A short, single-line message for an error of any kind. */
export function errorLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.replace(/\s+/g, " ").trim().slice(0, 160) || "no reason given";
}

export type SelfTestOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

/** Run the voice self-test: a rejection is returned as data (for the ErrorState with Retry), never thrown. */
export async function runSelfTest<T>(probe: () => Promise<T>): Promise<SelfTestOutcome<T>> {
  try {
    return { ok: true, value: await probe() };
  } catch (error) {
    return { ok: false, error: errorLine(error) };
  }
}

/** The line after "Recheck wake engine": what the check found, in plain words. */
export function wakeResultLine(status: WakeEngineStatus): string {
  if (status.ready) {
    return `Wake engine ready: ${status.engine}${status.model ? ` (${status.model})` : ""}.`;
  }
  return `No wake model is ready, so the transcript matcher answers${status.reason ? ` (${status.reason})` : ""}.`;
}

export type NoteState = "idle" | "busy" | "ok" | "failed";
export type Note = { state: NoteState; line: string };

export const IDLE_NOTE: Note = { state: "idle", line: "" };

/** Recheck the wake engine. The caller shows `busy` while this runs and the returned note when it ends. */
export async function recheckWake(
  refresh: (force: boolean) => Promise<WakeEngineStatus>,
): Promise<Note> {
  try {
    const status = await refresh(true);
    return { state: "ok", line: wakeResultLine(status) };
  } catch (error) {
    return { state: "failed", line: `The wake engine could not be rechecked: ${errorLine(error)}` };
  }
}

/** Copy the diagnostics text. `copy` resolves true when the text reached the clipboard. */
export async function copyDiagnosticsNote(
  text: string,
  copy: (text: string) => Promise<boolean>,
): Promise<Note> {
  if (!text.trim()) return { state: "failed", line: "There is nothing to copy yet." };
  try {
    return (await copy(text))
      ? { state: "ok", line: "Copied the diagnostics." }
      : {
          state: "failed",
          line: "Copy failed: this window could not reach the clipboard. Select the rows and copy them by hand.",
        };
  } catch (error) {
    return { state: "failed", line: `Copy failed: ${errorLine(error)}` };
  }
}
