import { VOICE_MODEL_IDS } from "@/lib/friday/models-engine";

/** The ids of FRIDAY's own speech stack (ears, voices and the helpers around them). The Voice tab lists them, so the Local lists leave them out. */
export const VOICE_IDS: ReadonlySet<string> = new Set<string>(VOICE_MODEL_IDS);
