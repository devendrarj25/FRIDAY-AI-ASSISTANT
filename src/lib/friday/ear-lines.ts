/**
 * FRIDAY · the words for the state of her ear and microphone, in the owner's language (data only).
 *
 * One table for the centre card, the Intent line, the Auto bar, the transcript's empty line, the phase chip and the
 * tray tooltip, so no surface can say something the others do not. English, Hindi (Devanagari) and Hinglish (Latin
 * Hindi); FRIDAY speaks of herself in the feminine and addresses the owner as "aap". No line claims she is human or
 * that she feels.
 */

export type EarLang = "en" | "hi" | "hinglish";

type Row = Record<EarLang, string>;

export const EAR_LINES = {
  "getting-ready": {
    en: "Getting the speech model ready",
    hi: "मैं बोली मॉडल तैयार कर रही हूँ",
    hinglish: "Main speech model taiyaar kar rahi hoon",
  },
  "getting-ready-pct": {
    en: "Getting the speech model ready, {pct}%",
    hi: "मैं बोली मॉडल तैयार कर रही हूँ, {pct}%",
    hinglish: "Main speech model taiyaar kar rahi hoon, {pct}%",
  },
  "checking-model": {
    en: "Checking the speech model",
    hi: "बोली का मॉडल जाँच रही हूँ",
    hinglish: "Speech model jaanch rahi hoon",
  },
  "not-ready": {
    en: "Speech recognition not ready",
    hi: "बोली पहचान अभी तैयार नहीं है",
    hinglish: "Speech recognition abhi taiyaar nahi hai",
  },
  "mic-paused": {
    en: "Microphone paused",
    hi: "माइक्रोफ़ोन रुका हुआ है",
    hinglish: "Microphone ruka hua hai",
  },
  "mic-unavailable": {
    en: "Microphone unavailable",
    hi: "माइक्रोफ़ोन उपलब्ध नहीं है",
    hinglish: "Microphone available nahi hai",
  },
  muted: {
    en: "Microphone muted",
    hi: "माइक्रोफ़ोन म्यूट है",
    hinglish: "Microphone mute hai",
  },
  stopped: {
    en: "Stopped (kill switch)",
    hi: "रोक दिया गया (किल स्विच)",
    hinglish: "Ruk gayi (kill switch)",
  },
  listening: { en: "Listening", hi: "सुन रही हूँ", hinglish: "Sun rahi hoon" },
  "pin-mismatch": {
    en: "The speech model's files do not match the expected version. Press Retry, or use another installed size.",
    hi: "बोली मॉडल की फ़ाइलें अपेक्षित संस्करण से नहीं मिलतीं। Retry दबाइए, या कोई और इंस्टॉल किया हुआ साइज़ चुनिए।",
    hinglish:
      "Speech model ki files expected version se match nahi karti. Retry dabaiye, ya koi aur installed size chuniye.",
  },
  "pin-kept": {
    en: "I kept the speech model that loads, but its files could not be matched to the expected version.",
    hi: "जो बोली मॉडल चलता है उसे मैंने रखा है, पर उसकी फ़ाइलें अपेक्षित संस्करण से नहीं मिलीं।",
    hinglish:
      "Jo speech model chalta hai use maine rakha hai, par uski files expected version se match nahi hui.",
  },
  checksum: {
    en: "A speech model file is damaged. Fetching it again.",
    hi: "बोली मॉडल की एक फ़ाइल ख़राब है। उसे दोबारा ला रही हूँ।",
    hinglish: "Speech model ki ek file kharab hai. Use dobara la rahi hoon.",
  },
  "engine-fix": {
    en: "The speech engine needs a repair. Press Fix voice.",
    hi: "बोली इंजन की मरम्मत ज़रूरी है। Fix voice दबाइए।",
    hinglish: "Speech engine ko repair chahiye. Fix voice dabaiye.",
  },
  "crash-hold": {
    en: "Listening paused, back in {n} s",
    hi: "सुनना रुका है, {n} सेकंड में वापस",
    hinglish: "Sunna ruka hai, {n} second mein wapas",
  },
  offline: {
    en: "No connection to fetch the speech model. I'll retry when the network is back.",
    hi: "बोली मॉडल लाने के लिए कनेक्शन नहीं है। नेटवर्क आते ही मैं दोबारा कोशिश करूँगी।",
    hinglish:
      "Speech model laane ke liye connection nahi hai. Network aate hi main dobara koshish karungi.",
  },
  blocked: {
    en: "This network blocks the speech model host. Allow it, then press Retry.",
    hi: "यह नेटवर्क बोली मॉडल के होस्ट को रोक रहा है। उसे अनुमति दीजिए, फिर Retry दबाइए।",
    hinglish:
      "Yeh network speech model ke host ko rok raha hai. Use allow kijiye, phir Retry dabaiye.",
  },
  "missing-needs": {
    en: "The speech model is not installed yet. Press Retry to fetch it.",
    hi: "बोली मॉडल अभी इंस्टॉल नहीं है। उसे लाने के लिए Retry दबाइए।",
    hinglish: "Speech model abhi install nahi hai. Use laane ke liye Retry dabaiye.",
  },
  "degraded-windows": {
    en: "Listening with Windows speech while the speech engine is repaired",
    hi: "बोली इंजन की मरम्मत होने तक Windows की बोली पहचान से सुन रही हूँ",
    hinglish: "Speech engine ki repair hone tak Windows speech se sun rahi hoon",
  },
  "degraded-local": {
    en: "Listening with a smaller speech model while the larger one is repaired",
    hi: "बड़े मॉडल की मरम्मत होने तक छोटे बोली मॉडल से सुन रही हूँ",
    hinglish: "Bade model ki repair hone tak chhote speech model se sun rahi hoon",
  },
  "wake-only": {
    en: "Wake word only: I can hear my name, but I can't understand what you say until the speech model is ready.",
    hi: "सिर्फ़ वेक वर्ड: मैं अपना नाम सुन सकती हूँ, पर बोली मॉडल तैयार होने तक आपकी बात समझ नहीं सकती।",
    hinglish:
      "Sirf wake word: main apna naam sun sakti hoon, par speech model taiyaar hone tak aapki baat samajh nahi sakti.",
  },
  "wake-notice": {
    en: "I can tell that someone spoke, but I can't understand it until the speech model is ready.",
    hi: "मुझे पता चल रहा है कि किसी ने कुछ कहा, पर बोली मॉडल तैयार होने तक मैं उसे समझ नहीं सकती।",
    hinglish:
      "Mujhe pata chal raha hai ki kisi ne kuch kaha, par speech model taiyaar hone tak main use samajh nahi sakti.",
  },
  "next-try": {
    en: "Next automatic try in {n} s",
    hi: "अगली अपने-आप कोशिश {n} सेकंड में",
    hinglish: "Agli apne-aap koshish {n} second mein",
  },
  "paused-resume": {
    en: "Listening is paused. Resume it to talk to FRIDAY.",
    hi: "सुनना रुका है। FRIDAY से बात करने के लिए उसे चालू कीजिए।",
    hinglish: "Sunna ruka hai. FRIDAY se baat karne ke liye use chalu kijiye.",
  },
  "muted-unmute": {
    en: "Voice is muted. Unmute it to hear FRIDAY and talk to her.",
    hi: "आवाज़ म्यूट है। FRIDAY को सुनने और उससे बात करने के लिए अनम्यूट कीजिए।",
    hinglish: "Voice mute hai. FRIDAY ko sunne aur usse baat karne ke liye unmute kijiye.",
  },
  "stopped-resume": {
    en: "Stop everything is on. Turn it off to talk to FRIDAY.",
    hi: "सब कुछ रोकें चालू है। FRIDAY से बात करने के लिए उसे बंद कीजिए।",
    hinglish: "Sab kuch roko chalu hai. FRIDAY se baat karne ke liye use band kijiye.",
  },
} as const satisfies Record<string, Row>;

export type EarLineKey = keyof typeof EAR_LINES;

/** One line in the owner's language; `{n}` and `{pct}` are filled from `vars`. An unknown language reads English. */
export function earLine(
  key: EarLineKey,
  lang: EarLang = "en",
  vars: Record<string, string | number> = {},
): string {
  const row: Row = EAR_LINES[key];
  const text = row[lang] ?? row.en;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

/**
 * The ear's named facts from the main process (electron/stt.cjs earFacts): which engine and model, on which device and
 * precision, the load stage and its seconds, what a load waits behind, the speech card block and a stand-in size.
 */
export type EarNamedFacts = {
  engine?: string | undefined;
  model?: string | undefined;
  device?: string | undefined;
  computeType?: string | undefined;
  stage?: string | undefined;
  stageSeconds?: number | undefined;
  waitingFor?: string | undefined;
  cudaBlock?: { at?: string; cause?: string; kind?: string } | null | undefined;
  substitute?: { wanted?: string; used?: string; why?: string } | null | undefined;
  fallback?: string | undefined;
  restarting?: string | undefined;
};

const ENGINE_NAMES: Record<string, string> = {
  "faster-whisper": "faster-whisper",
  "windows-speech": "Windows speech",
  moonshine: "Moonshine",
  cloud: "cloud ear",
  "whisper-cpp": "whisper.cpp",
};

/** The device in plain words: GPU, CPU, or nothing while it is not known. */
function deviceWord(device: string | undefined): string {
  if (device === "cuda") return "GPU";
  if (device === "cpu") return "CPU";
  return "";
}

/** "since 21 Dec" from an ISO time; empty when it cannot be read. */
function sinceDay(at: string | undefined): string {
  const t = Date.parse(String(at || ""));
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
}

const STAGE_WORDS: Record<string, Record<EarLang, string>> = {
  starting: { en: "starting engine", hi: "इंजन शुरू हो रहा है", hinglish: "engine start ho raha hai" },
  "waiting-slot": {
    en: "waiting for {holder} to finish loading",
    hi: "{holder} के लोड होने का इंतज़ार",
    hinglish: "{holder} ke load hone ka intezaar",
  },
  loading: {
    en: "loading model {n} s",
    hi: "मॉडल लोड हो रहा है, {n} s",
    hinglish: "model load ho raha hai, {n} s",
  },
  warming: { en: "warming", hi: "वार्म हो रहा है", hinglish: "warm ho raha hai" },
  ready: { en: "ready", hi: "तैयार", hinglish: "taiyaar" },
  resting: {
    en: "resting, loads when needed",
    hi: "आराम में, ज़रूरत पर लोड होगा",
    hinglish: "aaram mein, zaroorat par load hoga",
  },
  failed: { en: "did not load", hi: "लोड नहीं हुआ", hinglish: "load nahi hua" },
};

/**
 * The ear in named words, for the Auto strip, its tooltip and the diagnostics: never "my ears", always the engine,
 * the model, the device and the stage. English reads
 * `Speech-to-text: faster-whisper large-v3-turbo · GPU (int8_float16) — loading model 12 s`; on the CPU after a card
 * failure `… · CPU because <cause> (since <day>)`, and a stand-in size says `small not installed — large-v3-turbo on
 * CPU (slow)`. Hinglish and Hindi name the same facts. Null when nothing is known yet (no engine and no model).
 */
export function namedEarLine(
  facts: EarNamedFacts | null | undefined,
  lang: EarLang = "en",
): string | null {
  if (!facts) return null;
  const engine = ENGINE_NAMES[String(facts.engine || "")] ?? String(facts.engine || "");
  const model = String(facts.model || "").trim();
  if (!engine && !model) return null;
  const device = deviceWord(facts.device);
  const block = facts.cudaBlock && facts.device !== "cuda" ? facts.cudaBlock : null;
  const where = block
    ? `CPU because ${String(block.cause || "the card failed").slice(0, 80)}${sinceDay(block.at) ? ` (since ${sinceDay(block.at)})` : ""}`
    : device
      ? `${device}${facts.computeType ? ` (${facts.computeType})` : ""}`
      : "";
  const name = [engine || "faster-whisper", model].filter(Boolean).join(" ");
  const stageRow = STAGE_WORDS[String(facts.stage || "")];
  const holder =
    String(facts.waitingFor || "").trim() || (lang === "en" ? "another model" : "doosre model");
  const stage = stageRow
    ? (stageRow[lang] ?? stageRow.en)
        .replace("{holder}", holder)
        .replace("{n}", String(Math.max(0, Math.round(Number(facts.stageSeconds) || 0))))
    : "";
  const sub =
    facts.substitute && facts.substitute.wanted && facts.substitute.used
      ? `${facts.substitute.wanted} not installed — ${facts.substitute.used} on ${device || "CPU"} (slow)`
      : "";
  const restarting = facts.restarting ? String(facts.restarting).slice(0, 80) : "";
  if (lang === "en") {
    return [
      `Speech-to-text: ${name}${where ? ` · ${where}` : ""}${stage ? ` — ${stage}` : ""}`,
      sub,
      restarting,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const lead = lang === "hi" ? "बोली पहचान" : "Speech-to-text";
  return [
    `${lead}: ${[name, where].filter(Boolean).join(", ")}${stage ? ` — ${stage}` : ""}`,
    sub,
    restarting,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The speaking engine in named words: `Voice: FRIDAY Voice (Supertonic-3) · local`, `Voice: Gemini TTS Kore · cloud`. */
export function namedSpeakerLine(input: {
  engine: string | null | undefined;
  voice?: string | null | undefined;
}): string | null {
  const engine = String(input.engine || "");
  const voice = String(input.voice || "").trim();
  const name = (label: string) => (voice && !label.includes(voice) ? `${label} ${voice}` : label);
  switch (engine) {
    case "friday-live":
      return "Voice: FRIDAY Voice Live · local";
    case "supertonic":
    case "supertonic-3":
    case "friday-voice":
      return "Voice: FRIDAY Voice (Supertonic-3) · local";
    case "kokoro":
      return `Voice: ${name("Kokoro")} · local`;
    case "hindi-light":
      return "Voice: Hindi light voice · local";
    case "sapi":
    case "system":
      return `Voice: ${name("Windows voice")} · local`;
    case "formant":
      return "Voice: formant voice · local";
    case "neural":
    case "edge-tts":
      return `Voice: ${name("Edge neural voice")} · online`;
    case "gemini":
      return `Voice: ${name("Gemini TTS")} · cloud`;
    case "sarvam":
      return `Voice: ${name("Sarvam bulbul")} · cloud`;
    case "azure":
      return `Voice: ${name("Azure Speech")} · cloud`;
    case "elevenlabs":
      return `Voice: ${name("ElevenLabs")} · cloud`;
    default:
      return null;
  }
}
