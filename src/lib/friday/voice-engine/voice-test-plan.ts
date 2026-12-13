/**
 * FRIDAY · what the voice checks say and show (pure; the buttons are in VoiceDiagnostics, the lists in Settings > Voice).
 *
 * Three small jobs, all read-only and all honest about what was not reported:
 * 1. the mic test line: which ear answered and the real-time factor (RTF = time the ear took / length of the clip),
 * 2. the voice test: one fixed Roman Hinglish line, the same line in Devanagari and one English line, with the
 *    engine that spoke each and the state of the Roman-to-Devanagari front end (`missing-data` is shown, never hidden),
 * 3. the ear rows: every ear a person can reason about, with its script, what it is for and whether it is on this PC.
 * Cloud engines never appear here: the billing firewall already hides them from the mode status the rows read.
 */

/** One fixed line of the voice test. The Roman and Devanagari lines say the same sentence. */
export type SpeakTestLine = {
  id: "roman-hinglish" | "devanagari" | "english";
  label: string;
  text: string;
};

export const SPEAK_TEST_LINES: readonly SpeakTestLine[] = [
  {
    id: "roman-hinglish",
    label: "Roman Hinglish",
    text: "Namaste, main FRIDAY hoon. Aaj ka din kaisa raha?",
  },
  {
    id: "devanagari",
    label: "Devanagari",
    text: "नमस्ते, मैं FRIDAY हूँ। आज का दिन कैसा रहा?",
  },
  { id: "english", label: "English", text: "Hello, this is FRIDAY. Voice check." },
];

/** RTF of one read: how long the ear took per second of audio. Below 1 is faster than real time; null when unknown. */
export function earRtf(elapsedMs: number, clipMs: number): number | null {
  if (!(elapsedMs > 0) || !(clipMs > 0)) return null;
  return Math.round((elapsedMs / clipMs) * 100) / 100;
}

/** The ear that answered, in the words the result gave (engine and model); a plain "not reported" otherwise. */
export function earAnswered(input: {
  engine?: string | undefined;
  model?: string | undefined;
}): string {
  const engine = (input.engine || "").trim();
  const model = (input.model || "").trim();
  if (engine && model && !engine.includes(model)) return `${engine} (${model})`;
  return engine || model || "not reported";
}

/** The second half of the mic test line: the ear, the language it settled on and the RTF. */
export function micTestEarLine(input: {
  engine?: string | undefined;
  model?: string | undefined;
  language?: string | undefined;
  elapsedMs: number;
  clipMs: number;
}): string {
  const rtf = earRtf(input.elapsedMs, input.clipMs);
  const lang = (input.language || "").trim();
  return [
    `ear ${earAnswered(input)}`,
    lang ? `language ${lang}` : "language not reported",
    rtf === null
      ? "RTF not measured"
      : `RTF ${rtf.toFixed(2)} (${rtf <= 1 ? "faster than real time" : "slower than real time"})`,
  ].join(" · ");
}

/** The Roman-to-Devanagari front end as one plain phrase. `missing-data` and an unreported state are said out loud. */
export function frontendLine(state: string | undefined): string {
  const word = (state || "").trim();
  if (word === "ready") return "front end ready";
  if (word === "missing-data") {
    return "front end missing-data (Roman Hindi words stay as written until its data is installed)";
  }
  return word ? `front end ${word}` : "front end not reported";
}

export type SpeakTestResult = {
  line: SpeakTestLine;
  ok: boolean;
  engine: string;
  detail: string;
};

/** The whole voice test as short lines: one per spoken line, then the front end. */
export function speakTestReport(results: readonly SpeakTestResult[], frontend?: string): string[] {
  const rows = results.map(
    (row) =>
      `${row.line.label}: ${row.ok ? `${row.engine} spoke` : `not spoken (${row.detail || "no engine"})`}`,
  );
  return [...rows, frontendLine(frontend)];
}

export {
  scriptLabel,
  captionMetaWords,
  type ScriptLabel,
} from "@/lib/friday/voice-engine/voice-caption";

/** One ear in the Settings list. */
export type EarPick = {
  /** The catalog id of the model on disk. */
  id: string;
  label: string;
  /** What it listens for, in one phrase. */
  role: string;
  script: "Devanagari" | "Roman" | "Roman or Devanagari" | "English Roman";
  /** True for ears that must never hear Hindi or Hinglish. */
  englishOnly: boolean;
};

/** Every ear, in the order a Hinglish turn tries them first. */
export const EAR_PICKS: readonly EarPick[] = [
  {
    id: "hinglish-ear-pro",
    label: "Apex (Hinglish Pro)",
    role: "Hinglish in Roman letters, the first ear for Hinglish",
    script: "Roman",
    englishOnly: false,
  },
  {
    id: "hinglish-ear",
    label: "Swift (Hinglish, small)",
    role: "Hinglish in Roman letters on a light PC",
    script: "Roman",
    englishOnly: false,
  },
  {
    id: "faster-whisper-large-v3-turbo",
    label: "Large turbo",
    role: "English and automatic language, and the last fallback",
    script: "Roman",
    englishOnly: false,
  },
  {
    id: "hindi-ear",
    label: "IndicConformer",
    role: "Hindi in Devanagari, on the CPU",
    script: "Devanagari",
    englishOnly: false,
  },
  {
    id: "hindi-vaani-ear",
    label: "Vaani",
    role: "Hindi backup in Devanagari",
    script: "Devanagari",
    englishOnly: false,
  },
  {
    id: "hinglish-ear-trelis",
    label: "Trelis (opt-in)",
    role: "Mixed Hindi and English, asked only when you switch it on",
    script: "Roman or Devanagari",
    englishOnly: false,
  },
  {
    id: "parakeet-ear",
    label: "Parakeet v2",
    role: "English only, fast",
    script: "English Roman",
    englishOnly: true,
  },
  {
    id: "moonshine-en",
    label: "Moonshine",
    role: "English only, live partials",
    script: "English Roman",
    englishOnly: true,
  },
];

export type EarPickRow = EarPick & {
  /** True or false from the model store; null when it has not been read. */
  installed: boolean | null;
  /** The ear the speech worker reports as the one loaded right now. */
  inUse: boolean;
  detail: string;
};

/**
 * The rows of the ear list. `installed` is the model store's ids (null before the first scan); `engine` and `model`
 * are what the speech worker reports as listening now. Nothing here chooses an ear: FRIDAY picks one per language
 * and per turn from the router's ladders, and this list says which are on the PC and which is answering.
 */
export function earPickRows(input: {
  installed: Readonly<Record<string, string | null | undefined>> | null;
  engine?: string;
  model?: string;
}): EarPickRow[] {
  const loaded = `${input.engine || ""} ${input.model || ""}`.toLowerCase();
  return EAR_PICKS.map((ear) => {
    const installed = input.installed ? Boolean(input.installed[ear.id]) : null;
    const inUse = installed === true && loaded.includes(ear.id.toLowerCase());
    const where = ear.englishOnly ? "never asked for Hindi or Hinglish" : ear.role;
    return {
      ...ear,
      installed,
      inUse,
      detail: `${where} · writes ${ear.script} · ${
        installed === null ? "not read yet" : installed ? "on this PC" : "not on this PC"
      }`,
    };
  });
}
