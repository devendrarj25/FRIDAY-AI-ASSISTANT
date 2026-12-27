/**
 * The speech worker's last answer about itself, for whoever only wants to read it (what she says about her own ears,
 * Doctor). voice-stt.ts asks and writes; it is apart from there because reading a remembered answer must not load the
 * whole recogniser into the first screen.
 */
import type { SttStatus } from "./voice-stt";

type Remembered = { at: number; value: SttStatus } | null;

export const lastSttStatus: { any: Remembered; local: Remembered } = { any: null, local: null };

/** The remembered status, the local engine's first; null when none was read. */
export const cachedSttStatus = (): SttStatus | null =>
  lastSttStatus.local?.value || lastSttStatus.any?.value || null;
