/**
 * Cloud speech requests (Sarvam, Azure Speech and Gemini speech generation), made in the main process so a key never reaches the renderer.
 *
 * Request shapes follow the providers' own pages, read on 2026-11-07, model ids, speakers and pricing re-read on 2026-12-13:
 *   Sarvam text to speech   POST https://api.sarvam.ai/text-to-speech, header `api-subscription-key`, JSON
 *                           { text, language_code, speaker?, model?, speech_sample_rate? } -> { audios: [base64 WAV] }
 *   Sarvam speech to text   POST https://api.sarvam.ai/speech-to-text, multipart { file, model?, mode?, language_code? }
 *                           (mode `codemix` keeps English words in Latin script); short audio, under 30 seconds
 *   Azure text to speech    POST https://<region>.tts.speech.microsoft.com/cognitiveservices/v1, headers
 *                           `Ocp-Apim-Subscription-Key`, `Content-Type: application/ssml+xml`,
 *                           `X-Microsoft-OutputFormat`, `User-Agent`; body SSML
 * Identity (one FRIDAY voice on every engine): a request may carry `pace`, `pitch` (Sarvam's own unit, clamped here to
 * -0.5..0.5), `loudness` (0.1..2.5), `voice` (Azure, a name from the provider's own list), `pitchSt` (semitones, bounded
 * to +-2, Azure prosody) and `style` (an Azure speaking style, used only when the renderer found it in that voice's
 * style list). The default Azure voices are the Indian female pair, Swara for Hindi and Neerja for English. Delivery
 * tags are turned into SSML breaks and prosody (Azure) or punctuation (Sarvam) and are never spoken.
 * Nothing here has been run against a live account. Gates (checked here, in this order): cloud voice switched on,
 * the provider allowed, privacy mode off, paid access on when the provider costs money (the billing firewall), a
 * key saved. OpenAI and Groq speech to text (the ear only, never a speaker) read their key from the Models key store
 * through `hasModelKey` (one credential store, the key never read here) and, because the upload starts in the main
 * process, also need the owner's paid approval and spend limit and stay inside the quotas counted by
 * electron/voice-ear-usage.cjs. Before any request the text itself is classified here
 * (the privacy firewall), so a SENSITIVE reply never leaves this PC whatever the renderer sent; a renderer
 * `sensitiveReply: true` (the whole reply was classified) can only add a refusal. Quotas are counted by the renderer's usage ledger before
 * the call. Only the fixed hosts below are ever contacted (Sarvam, the Azure region, and Google's Gemini API host for
 * the Gemini speaker, whose billing is asked per model through electron/model-access.cjs); an error text is scrubbed
 * of the key.
 */
const { capReason } = require("./billing-firewall.cjs");
const { classify } = require("./privacy-firewall.cjs");
const { stageMode, STAYED_LOCAL_NOTE, cloudVoiceFor } = require("./voice-mode.cjs");
const { buildVoiceContent, plainWithPauses } = require("./voice-ssml.cjs");

const SARVAM_HOST = "api.sarvam.ai";
const REGION = /^[a-z0-9]{3,30}$/;
const VOICE = /^[A-Za-z0-9-]{3,64}$/;
const LANG = /^[a-z]{2,3}-[A-Z]{2}$/;
const MAX_TEXT = 2500;
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** A stream of speech that says nothing for this long is over. */
const STREAM_IDLE_MS = 8_000;
/** Samples are handed on in pieces of at least 40 ms at 24 kHz, 16 bit. */
const STREAM_PIECE_BYTES = 1920;

const SECRET_IDS = { sarvam: "voice-sarvam", "azure-speech": "voice-azure-speech" };

/**
 * Ears that use a key from the Models store (electron/stt.cjs makes the upload): they have a connection for the ear
 * stage only. OpenAI's speech voices are refused as a speaker (English-optimised, paid, shutting down: see
 * docs/FRIDAY_VOICE_ENGINE.md), and Groq has no speaker.
 */
const MODEL_KEY_EARS = new Set(["openai", "groq", "openrouter"]);

/**
 * Speakers that use a key from the Models store (the key is read in main by `getModelKey`, never sent to the renderer).
 * Gemini speech generation (Google's speech-generation guide, ai.google.dev/gemini-api/docs/speech-generation, read
 * 2026-12-20): POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent, header
 * `x-goog-api-key`, body { contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ["AUDIO"],
 * speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } } }; the answer carries base64 audio in
 * candidates[0].content.parts[].inlineData (raw 16-bit mono PCM at 24 kHz, `audio/L16;codec=pcm;rate=24000`), which is
 * given a WAV header here. The language is detected from the text (Hindi is listed). 30 prebuilt voices; FRIDAY's
 * default is Laomedeia ("Upbeat" on Google's page), the nearest by its description to her own voice; the owner's ear
 * decides. A 3.8 speech model reads the text as written, so the mood goes in `speech_metadata.style` and never into the
 * words (its model page, 2026-12-26). The TTS models were "Free of charge" on the Free tier of the pricing page (read 2026-12-20). The
 * billing firewall is asked per model through electron/model-access.cjs (`modelIsFree`), never per provider. Never
 * run against a live account.
 */
const MODEL_KEY_SPEAKERS = new Set(["gemini"]);
/**
 * The Gemini ear for one finished clip (aistudio.google.com/docs/transcribe, read 2026-12-26): POST /v1beta/interactions
 * { model, input: [{ type: "audio", data, mime_type }], generation_config: { transcription_config: { language_codes: []
 * (detects, code switching included), custom_vocabulary } } }, words in steps[].content[].text. "Free of charge" on the
 * Free tier of the pricing page the same day. The streaming ear with the same key is electron/gemini-ear.cjs.
 */
const GEMINI_EAR_DEFAULT_MODEL = "gemini-transcribe-1";
const GEMINI_EAR_MODEL = /^gemini-[a-z0-9.-]*transcribe[a-z0-9.-]*$/;
const GEMINI_HOST = "generativelanguage.googleapis.com";
/** The conservative TTS model until the provider's own list has been read (pricing page: Free of charge, 2026-12-20). */
const GEMINI_TTS_DEFAULT_MODEL = "gemini-3.8-flash-tts";
/** Speech models that take a speaking style beside the text; an older one would read the style aloud or refuse it. */
const GEMINI_STYLED_MODEL = /^gemini-(3\.[89]|[4-9]|\d{2})/;
const GEMINI_TTS_MODEL = /^gemini-[a-z0-9.-]*tts[a-z0-9.-]*$/;
/** The prebuilt voices the speech-generation page names (read 2026-12-20); genders are not stated there. */
const GEMINI_PREBUILT_VOICES = Object.freeze([
  "Kore",
  "Zephyr",
  "Puck",
  "Charon",
  "Fenrir",
  "Leda",
  "Orus",
  "Aoede",
  "Callirrhoe",
  "Autonoe",
  "Enceladus",
  "Iapetus",
  "Umbriel",
  "Algieba",
  "Despina",
  "Erinome",
  "Algenib",
  "Rasalgethi",
  "Laomedeia",
  "Achernar",
  "Alnilam",
  "Schedar",
  "Gacrux",
  "Pulcherrima",
  "Achird",
  "Zubenelgenubi",
  "Vindemiatrix",
  "Sadachbia",
  "Sadaltager",
  "Sulafat",
]);
const GEMINI_DEFAULT_VOICE = "Laomedeia";
/** Google's own word for the voices nearest to FRIDAY's (its speech-generation page, 2026-12-26), in that order. */
const GEMINI_NEAR_VOICES = Object.freeze({
  Laomedeia: "Upbeat",
  Leda: "Youthful",
  Aoede: "Breezy",
  Sulafat: "Warm",
  Achird: "Friendly",
});
/** A Gemini model list that could not be read is asked again after this long (the default model is used meanwhile). */
const GEMINI_LIST_RETRY_MS = 10 * 60_000;

/**
 * Providers refused while paid access is off: the renderer router's PAID_BY_DEFAULT plus every lane with no
 * free-allowance proof (Sarvam has only a one-time signup credit; Groq Whisper has no proof recorded for this table).
 * A test keeps this list in step with the router.
 */
const PAID_PROVIDERS = new Set([
  "openai",
  "xai",
  "sarvam",
  "groq",
  // OpenRouter bills every audio model per use (openrouter.ai/docs/features/multimodal/audio, read 2026-12-20).
  "openrouter",
  // Hidden until proven (research 2026-12-13): no connection is built for these, and none has a free-allowance proof.
  "google-chirp",
  "deepgram",
  "elevenlabs",
  "cloudflare",
]);

const escapeXml = (text) =>
  String(text).replace(
    /[<>&"']/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c],
  );

/**
 * Bulbul v3 speaker names, from Sarvam's text-to-speech reference (docs.sarvam.ai, fetched 2026-12-13: 37 names, default
 * shubh; v4-flash uses name_language_style personas). That page and the model page state NO gender, so the female and
 * male split below is UNVERIFIED (it was carried over from an earlier source that could not be re-fetched). Priya is
 * the default as the owner wants a female voice; listen and change it. bulbul:v2 is not on Sarvam's current pages, so
 * its old names are retired and map to the default. REST sample rates 8000 to 48000 (default 22050), pace 0.5 to 2.0.
 */
const SARVAM_V3_FEMALE = [
  "ritu",
  "priya",
  "neha",
  "pooja",
  "simran",
  "kavya",
  "ishita",
  "shreya",
  "roopa",
  "tanya",
  "shruti",
  "suhani",
  "kavitha",
  "rupali",
];
const SARVAM_V3_MALE = [
  "shubh",
  "aditya",
  "rahul",
  "rohan",
  "amit",
  "dev",
  "ratan",
  "varun",
  "manan",
  "sumit",
  "kabir",
  "aayan",
  "ashutosh",
  "advait",
  "anand",
  "tarun",
  "sunny",
  "mani",
  "gokul",
  "vijay",
  "mohit",
  "rehan",
  "soham",
];
const SARVAM_RETIRED_V2_SPEAKERS = [
  "anushka",
  "manisha",
  "vidya",
  "arya",
  "abhilash",
  "karun",
  "hitesh",
];
const SARVAM_DEFAULT_SPEAKER = "priya";

function sarvamModelFor(speaker) {
  // A v4 flash persona is name_lang_style: the language part is two letters (hi) or a mix such as enhi.
  return /^[a-z]+_[a-z]{2,5}_[a-z]+$/.test(speaker) ? "bulbul:v4-flash" : "bulbul:v3";
}

/** Sarvam's own unit for pitch, and for loudness (a multiplier), as the provider page states them (read 2026-12-13). */
const SARVAM_PITCH_MAX = 0.5;
const SARVAM_LOUDNESS_MIN = 0.1;
const SARVAM_LOUDNESS_MAX = 2.5;

function buildSarvamTts({ text, language, speaker, model, rate, pace, pitch, loudness }) {
  const voice =
    !speaker || SARVAM_RETIRED_V2_SPEAKERS.includes(speaker) ? SARVAM_DEFAULT_SPEAKER : speaker;
  const chosen = model || sarvamModelFor(voice);
  const body = {
    // A delivery tag is never spoken: the provider has no markup, so a pause becomes punctuation.
    text: plainWithPauses(text) || text,
    language_code: language,
    model: chosen,
    speech_sample_rate: rate ?? 24000,
    speaker: voice,
  };
  // Pace is 0.5 to 2.0 (provider page, 2026-12-13); 1.0 is left to the provider's default.
  if (typeof pace === "number" && Number.isFinite(pace) && Math.abs(pace - 1) > 0.01) {
    body.pace = Math.min(2, Math.max(0.5, Math.round(pace * 100) / 100));
  }
  // Pitch and loudness are sent only when moved off neutral, so a plain request is the request it always was.
  if (typeof pitch === "number" && Number.isFinite(pitch) && Math.abs(pitch) >= 0.01) {
    body.pitch = Math.min(
      SARVAM_PITCH_MAX,
      Math.max(-SARVAM_PITCH_MAX, Math.round(pitch * 100) / 100),
    );
  }
  if (typeof loudness === "number" && Number.isFinite(loudness) && Math.abs(loudness - 1) > 0.02) {
    body.loudness = Math.min(
      SARVAM_LOUDNESS_MAX,
      Math.max(SARVAM_LOUDNESS_MIN, Math.round(loudness * 100) / 100),
    );
  }
  return {
    url: `https://${SARVAM_HOST}/text-to-speech`,
    headers: { "Content-Type": "application/json" },
    keyHeader: "api-subscription-key",
    body: JSON.stringify(body),
  };
}

function parseSarvamTts(json) {
  const first = Array.isArray(json?.audios) ? json.audios[0] : null;
  return typeof first === "string" && first.length > 0
    ? { audioBase64: first, mime: "audio/wav" }
    : null;
}

/**
 * The default Azure voices: the Indian female pair FRIDAY has always asked the online voice for (Swara for Hindi,
 * Neerja for English). They are names from Microsoft's own list; the owner's pick, or one chosen from the list read
 * at run time (`listVoices`), replaces them. Whether either is the closest to the local voice is decided by ear.
 */
const AZURE_DEFAULT_VOICES = Object.freeze({
  "hi-IN": "hi-IN-SwaraNeural",
  "en-IN": "en-IN-NeerjaNeural",
});

/** The Azure voice for a request: the one named in the request, else the owner's saved one, else the default pair. */
function chooseAzureVoice(asked, saved, language) {
  if (VOICE.test(String(asked || ""))) return String(asked);
  if (VOICE.test(String(saved || ""))) return String(saved);
  return AZURE_DEFAULT_VOICES[language] || AZURE_DEFAULT_VOICES["en-IN"];
}

const AZURE_STYLE = /^[a-z][a-z0-9-]{1,30}$/;

function buildAzureTts({ region, voice, language, text, rate, pitchSt, style }) {
  const inner = buildVoiceContent(text, { rate, pitchSt });
  const styled = typeof style === "string" && AZURE_STYLE.test(style);
  const content = styled
    ? `<mstts:express-as style='${escapeXml(style)}'>${inner}</mstts:express-as>`
    : inner;
  const lang = escapeXml(language);
  const body =
    `<speak version='1.0' xml:lang='${lang}'${
      styled ? " xmlns:mstts='https://www.w3.org/2001/mstts'" : ""
    }><voice xml:lang='${lang}' name='${escapeXml(voice)}'>` + `${content}</voice></speak>`;
  return {
    url: `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`,
    headers: {
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
      "User-Agent": "FRIDAY",
    },
    keyHeader: "Ocp-Apim-Subscription-Key",
    body,
  };
}

function parseSarvamStt(json) {
  if (!json || typeof json.transcript !== "string") return null;
  return {
    text: json.transcript,
    language: typeof json.language_code === "string" ? json.language_code : null,
    confidence: typeof json.language_probability === "number" ? json.language_probability : null,
  };
}

/** A RIFF/WAVE header for raw 16-bit mono PCM, so a headerless answer plays like the WAV the page documents. */
function pcm16ToWav(pcm, rate = 24000) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** The Gemini voice to ask for: the request's, else the owner's saved one, else FRIDAY's; only a prebuilt name passes. */
function chooseGeminiVoice(asked, saved) {
  const named = [asked, saved].find(
    (name) => typeof name === "string" && GEMINI_PREBUILT_VOICES.includes(name),
  );
  return named || GEMINI_DEFAULT_VOICE;
}

/** A speaking style in a few plain words ("cheerful and playful"); anything else is dropped, never sent. */
const cleanStyle = (style) =>
  typeof style === "string" && /^[A-Za-z][A-Za-z ,-]{2,120}$/.test(style.trim())
    ? style.trim()
    : "";

/** One finished clip to words. The key rides in a header, never the URL. */
function buildGeminiEar({ model, audioBase64, mime, vocabulary = [] }) {
  const words = (Array.isArray(vocabulary) ? vocabulary : [])
    .map((word) =>
      String(word || "")
        .trim()
        .slice(0, 60),
    )
    .filter(Boolean)
    .slice(0, 100);
  return {
    url: `https://${GEMINI_HOST}/v1beta/interactions`,
    headers: { "Content-Type": "application/json" },
    keyHeader: "x-goog-api-key",
    body: JSON.stringify({
      model,
      input: [{ type: "audio", data: audioBase64, mime_type: mime }],
      generation_config: {
        transcription_config: {
          language_codes: [],
          ...(words.length ? { custom_vocabulary: words } : {}),
        },
      },
    }),
  };
}

/** The words of a transcription answer; "" for a clip with no speech, null when the answer has no such shape. */
function parseGeminiEar(json) {
  if (!json || typeof json !== "object") return null;
  if (typeof json.output_text === "string") return json.output_text.trim();
  if (!Array.isArray(json.steps)) return null;
  const words = [];
  for (const step of json.steps)
    for (const item of Array.isArray(step?.content) ? step.content : [])
      if (typeof item?.text === "string" && (item.type === undefined || item.type === "text"))
        words.push(item.text);
  return words.join(" ").replace(/\s+/g, " ").trim();
}

/** The newest clip ear a Gemini model list names that is free (never the live one), or null. */
function pickGeminiEarModel(rows, isFree = () => true) {
  const ids = (Array.isArray(rows) ? rows : [])
    .map((row) =>
      String(row?.name || row?.id || "")
        .replace(/^models\//, "")
        .toLowerCase(),
    )
    .filter((id) => GEMINI_EAR_MODEL.test(id) && !/live/.test(id))
    .filter((id) => {
      try {
        return isFree(id) === true;
      } catch {
        return false;
      }
    });
  // "gemini-transcribe-1" follows "gemini-3.5-transcribe".
  const rank = (id) =>
    Number(/^gemini-transcribe-(\d+(?:\.\d+)?)/.exec(id)?.[1]) * 10 ||
    Number(/^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1]) ||
    0;
  ids.sort(
    (a, b) =>
      Number(/preview/.test(a)) - Number(/preview/.test(b)) ||
      rank(b) - rank(a) ||
      a.localeCompare(b),
  );
  return ids[0] || null;
}

/** The speech-generation request (generateContent with an AUDIO answer). The key rides in a header, never the URL. */
function buildGeminiTts({ model, text, voice, style = "" }) {
  const words = plainWithPauses(text) || text;
  const how = cleanStyle(style);
  const part =
    how && GEMINI_STYLED_MODEL.test(model)
      ? { text: words, speech_metadata: { style: how } }
      : { text: words };
  return {
    url: `https://${GEMINI_HOST}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { "Content-Type": "application/json" },
    keyHeader: "x-goog-api-key",
    body: JSON.stringify({
      contents: [{ parts: [part] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
  };
}

/**
 * The same line heard while it is made: POST /v1beta/interactions with `stream: true` answers with server-sent events,
 * raw 16-bit mono PCM at 24 kHz in each `step.delta` of type audio (the speech-generation page, read 2026-12-26).
 */
function buildGeminiTtsStream({ model, text, voice, style = "" }) {
  const how = cleanStyle(style);
  return {
    url: `https://${GEMINI_HOST}/v1beta/interactions`,
    headers: { "Content-Type": "application/json" },
    keyHeader: "x-goog-api-key",
    body: JSON.stringify({
      model,
      input: [
        {
          type: "user_input",
          content: [
            {
              type: "text",
              text: plainWithPauses(text) || text,
              ...(how ? { annotations: [{ type: "speech_metadata", style: how }] } : {}),
            },
          ],
        },
      ],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice }] },
      stream: true,
    }),
  };
}

/** The audio bytes in one server-sent event block, or null; an `error` event is thrown with its own words. */
function geminiStreamAudio(block) {
  const data = String(block)
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("");
  if (!data || data === "[DONE]") return null;
  let event;
  try {
    event = JSON.parse(data);
  } catch {
    return null;
  }
  if (event?.event_type === "error" || event?.error)
    throw new Error(String(event?.error?.message || "the provider reported an error"));
  const delta = event?.delta;
  if (event?.event_type !== "step.delta" || delta?.type !== "audio") return null;
  const bytes = Buffer.from(String(delta.data || ""), "base64");
  return bytes.length ? bytes : null;
}

/**
 * The audio of a speech-generation answer as a WAV, base64: candidates[].content.parts[].inlineData of generateContent,
 * or steps[].content[] (type audio) of the newer interactions answer shape. Raw PCM is given a WAV header.
 */
function parseGeminiTts(json) {
  let data = "";
  let mime = "";
  for (const step of Array.isArray(json?.steps) ? json.steps : []) {
    for (const item of Array.isArray(step?.content) ? step.content : []) {
      if (!data && item?.type === "audio" && typeof item.data === "string") {
        data = item.data;
        mime = String(item.mime_type || item.mimeType || "");
      }
    }
  }
  if (!data) {
    const parts = json?.candidates?.[0]?.content?.parts;
    for (const part of Array.isArray(parts) ? parts : []) {
      if (!data && typeof part?.inlineData?.data === "string") {
        data = part.inlineData.data;
        mime = String(part.inlineData.mimeType || "");
      }
    }
  }
  if (!data) return null;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length) return null;
  const isWav = bytes.length > 12 && bytes.toString("ascii", 0, 4) === "RIFF";
  if (isWav) return { audioBase64: data, mime: "audio/wav" };
  const rate = Number(/rate=(\d+)/i.exec(mime)?.[1]) || 24000;
  return { audioBase64: pcm16ToWav(bytes, rate).toString("base64"), mime: "audio/wav" };
}

/**
 * The newest speech-generation model a Gemini model list names that the billing firewall calls free (or any one when
 * `free` is not asked): a `-tts` id, a released one before a preview, the highest version first. `fast` takes the lite
 * model of that version, which Google names for a live answer; without it the fuller voice is taken. Null when none fits.
 * @param {Array<{ name?: unknown, id?: unknown }>} rows
 * @param {(model: string) => boolean} [isFree]
 * @param {{ fast?: boolean }} [options]
 */
function pickGeminiTtsModel(rows, isFree = () => true, { fast = false } = {}) {
  const ids = (Array.isArray(rows) ? rows : [])
    .map((row) =>
      String(row?.name || row?.id || "")
        .replace(/^models\//, "")
        .toLowerCase(),
    )
    .filter((id) => GEMINI_TTS_MODEL.test(id));
  const usable = ids.filter((id) => {
    try {
      return isFree(id) === true;
    } catch {
      return false;
    }
  });
  if (!usable.length) return null;
  const version = (id) => Number(/^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1]) || 0;
  usable.sort(
    (a, b) =>
      Number(/preview/.test(a)) - Number(/preview/.test(b)) ||
      version(b) - version(a) ||
      (Number(/lite/.test(a)) - Number(/lite/.test(b))) * (fast ? -1 : 1) ||
      a.localeCompare(b),
  );
  return usable[0];
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   getSecret: (id: string) => string,
 *   prefs: () => any,
 *   costsMoney?: (provider: string) => boolean,
 *   paidUnlocked?: () => boolean,
 *   paidReason?: () => string,
 *   hasModelKey?: (provider: string) => boolean,
 *   earUsage?: { refusal: (provider: string, limits: object, audioMinutes?: number) => string | null } | null,
 * }} deps
 */
function createVoiceCloud({
  fetchImpl = globalThis.fetch,
  getSecret,
  prefs,
  costsMoney = (id) => PAID_PROVIDERS.has(id),
  paidUnlocked = () => false,
  paidReason = () => "",
  hasModelKey = () => false,
  earUsage = null,
  getModelKey = () => "",
  modelIsFree = () => false,
  now = Date.now,
}) {
  /** The Gemini model list in use: none until it is read (a day-old read stands). */
  let geminiList = { rows: null, at: 0 };
  /**
   * The settings part of the gate, with no key read: cloud voice on, the provider allowed, privacy mode off, and
   * paid access on when the provider costs money. Returns the refusal, or null. Preferences that cannot be read
   * refuse. The streaming path asks this on every clause, so a switch turned off mid-stream stops the next one.
   */
  function refusal(provider, stage = "speaker") {
    let voice;
    try {
      voice = prefs() || {};
    } catch {
      return { ok: false, error: "voice settings could not be read" };
    }
    const cloud = voice.cloudVoice || {};
    if (cloud.cloudEnabled !== true) return { ok: false, error: "cloud voice is switched off" };
    if (!Array.isArray(cloud.allowedProviders) || !cloud.allowedProviders.includes(provider))
      return { ok: false, error: "that provider is not on the allowed list" };
    if (voice.privacyMode === true)
      return {
        ok: false,
        error: "Keep speech on this PC is on",
        stayedLocal: STAYED_LOCAL_NOTE.privacy,
      };
    // The owner's voice mode for this stage (Settings > Voice): Local means no cloud request at all. It only narrows.
    if (stageMode(voice, stage) === "local")
      return { ok: false, error: "voice mode is Local", stayedLocal: STAYED_LOCAL_NOTE.local };
    // A provider that costs money is refused while paid access is off. No answer from the firewall is a refusal.
    let paidOff = false;
    try {
      paidOff = costsMoney(provider) === true && paidUnlocked() !== true;
    } catch {
      paidOff = true;
    }
    if (paidOff)
      return {
        ok: false,
        error: capReason(paidReason) || "paid access is off (this provider costs money)",
      };
    return null;
  }

  /**
   * The gate of an ear that uses a Models key (OpenAI, Groq). Everything `refusal` asks, then the owner's paid
   * approval and spend limit (the renderer router asks the same for a paid lane, but an ear upload never passes
   * through it), the key, and the quotas counted here. No key is returned: stt.cjs reads it from the same store.
   */
  function modelKeyEarGate(provider, facts) {
    const refused = refusal(provider, "ear");
    if (refused) return refused;
    const cloud = (prefs() || {}).cloudVoice || {};
    if (
      costsMoney(provider) === true &&
      !(
        cloud.paidAllowed === true &&
        cloud.paidApproved === true &&
        Number(cloud.spendLimitUsd) > 0
      )
    )
      return {
        ok: false,
        error:
          "paid use is not approved here (Settings > Voice: allow paid use, approve it, set a spend limit)",
      };
    let keyed = false;
    try {
      keyed = hasModelKey(provider) === true;
    } catch {
      keyed = false;
    }
    if (!keyed) return { ok: false, error: "no key is saved for that provider" };
    // Quotas need a counter; with none wired, nothing is uploaded (fail closed).
    if (!earUsage) return { ok: false, error: "daily quota used up or not set" };
    const over = earUsage.refusal(provider, cloud, Number(facts?.audioMinutes) || 0);
    if (over) return { ok: false, error: over };
    return { ok: true, cloud };
  }

  /**
   * The gate of a Gemini voice or ear, which use a Models key: everything `refusal` asks, then the billing firewall for
   * this model (free-proven passes; otherwise paid access must be unlocked, approved and funded), then the key, read
   * here in main and never returned to the renderer. An ear upload is also held to the owner's limits, which are
   * counted here because no renderer sees it.
   */
  function geminiGate(provider, stage, facts = {}) {
    const refused = refusal(provider, stage);
    if (refused) return refused;
    const cloud = (prefs() || {}).cloudVoice || {};
    const model = String(facts.model || "");
    let free = false;
    try {
      free = Boolean(model) && modelIsFree(provider, model) === true;
    } catch {
      free = false;
    }
    if (!free) {
      let paid = false;
      try {
        paid = paidUnlocked() === true;
      } catch {
        paid = false;
      }
      if (
        !paid ||
        !(
          cloud.paidAllowed === true &&
          cloud.paidApproved === true &&
          Number(cloud.spendLimitUsd) > 0
        )
      )
        return {
          ok: false,
          error:
            capReason(paidReason) ||
            "that speech model is not proven free and paid access is off or not approved",
        };
    }
    if (stage === "ear" && earUsage) {
      const over = earUsage.refusal(provider, cloud, Number(facts.audioMinutes) || 0);
      if (over) return { ok: false, error: over };
    }
    let key = "";
    try {
      key = String(getModelKey(provider) || "");
    } catch {
      key = "";
    }
    if (!key) return { ok: false, error: "no key is saved for that provider" };
    return { ok: true, key, cloud, free };
  }

  /** Several callers at once (the ear and the voice of one turn) share one read of the list. */
  let geminiListRead = null;

  /**
   * The provider's own model list, read at most once a day (bounded). A list that could not be read is not asked again
   * for ten minutes, so a failing list never adds its wait to every clause. Null when there is none.
   */
  async function geminiRows(key) {
    const age = now() - geminiList.at;
    if (geminiList.at && (geminiList.rows ? age < 24 * 60 * 60 * 1000 : age < GEMINI_LIST_RETRY_MS))
      return geminiList.rows;
    geminiListRead ??= readGeminiList(key).finally(() => (geminiListRead = null));
    return geminiListRead;
  }

  async function readGeminiList(key) {
    const out = await call(
      {
        method: "GET",
        url: `https://${GEMINI_HOST}/v1beta/models?pageSize=200`,
        headers: {},
        keyHeader: "x-goog-api-key",
      },
      key,
      "gemini",
      4_000,
    );
    const json = out.ok ? await out.response.json().catch(() => null) : null;
    const rows = json?.models || json?.data;
    geminiList = { rows: Array.isArray(rows) ? rows : null, at: now() };
    return geminiList.rows;
  }

  const geminiFree = (id) => modelIsFree("gemini", id) === true;
  /** The newest free-proven speech model the list names, else the default. */
  const geminiModel = async (key, fast) =>
    pickGeminiTtsModel(await geminiRows(key), geminiFree, { fast }) || GEMINI_TTS_DEFAULT_MODEL;

  function gate(provider, stage = "speaker", facts = {}) {
    if (MODEL_KEY_SPEAKERS.has(provider))
      return geminiGate(provider, stage, {
        model: stage === "ear" ? GEMINI_EAR_DEFAULT_MODEL : GEMINI_TTS_DEFAULT_MODEL,
        ...facts,
      });
    if (MODEL_KEY_EARS.has(provider))
      return stage === "ear"
        ? modelKeyEarGate(provider, facts)
        : { ok: false, error: "that provider has no speech connection here" };
    const secretId = SECRET_IDS[provider];
    if (!secretId) return { ok: false, error: "that provider has no speech connection here" };
    const refused = refusal(provider, stage);
    if (refused) return refused;
    const key = getSecret(secretId);
    if (!key) return { ok: false, error: "no key is saved for that provider" };
    return { ok: true, key, cloud: (prefs() || {}).cloudVoice || {} };
  }

  /**
   * One frame for the streaming speech socket. A text clause is checked here, in the main process, with the privacy
   * firewall and the settings gate, before it can be sent; a renderer `sensitiveReply: true` can only add a refusal.
   * Every other frame (flush, config) carries no text and passes. The reply then stays on the local voice.
   */
  function screenStreamMessage(provider, message) {
    if (message?.type !== "text") return { ok: true };
    const refused = refusal(provider);
    if (refused) return refused;
    const text = String(message.text ?? "").trim();
    if (message.sensitiveReply === true || classify(text).level === "sensitive")
      return {
        ok: false,
        sensitive: true,
        stayedLocal: STAYED_LOCAL_NOTE.sensitive,
        error: "cloud speech is blocked for sensitive text",
      };
    return { ok: true };
  }

  async function call(spec, key, provider, timeoutMs = TIMEOUT_MS) {
    if (typeof fetchImpl !== "function")
      return { ok: false, error: "this runtime has no network client" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(spec.url, {
        method: spec.method || "POST",
        headers: { ...spec.headers, [spec.keyHeader]: key },
        ...(spec.body === undefined ? {} : { body: spec.body }),
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        const reason =
          response.status === 401 || response.status === 403
            ? "the key was refused"
            : response.status === 429
              ? "the provider's rate or quota limit was reached"
              : `the provider answered ${response.status}`;
        return { ok: false, error: reason, status: response.status, provider };
      }
      return { ok: true, response };
    } catch (error) {
      const text = String(error?.message || error)
        .split(key)
        .join("[key]");
      return {
        ok: false,
        error: error?.name === "AbortError" ? "the provider did not answer in time" : text,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One line of speech. With `onAudio` a provider that can stream hands its raw samples on while it makes them; the
   * answer then says `streamed: true` and carries no audio. When nothing was handed on, the line comes whole as before.
   * @param {string} provider
   * @param {any} request
   * @param {((piece: { pcm: Buffer, sampleRate: number }) => boolean | void) | null} [onAudio] false: nobody listens now
   * @returns {Promise<{ok: boolean, sensitive?: boolean, error?: string, audioBase64?: string, mime?: string, provider?: string, streamed?: boolean, durMs?: number}>}
   */
  async function speak(provider, request, onAudio = null) {
    const text = String(request?.text ?? "").trim();
    if (!text) return { ok: false, error: "there is no text to speak" };
    if (text.length > MAX_TEXT)
      return { ok: false, error: `speak at most ${MAX_TEXT} characters at a time` };
    const language = String(request?.language ?? "");
    if (!LANG.test(language)) return { ok: false, error: "name the language as hi-IN or en-IN" };
    const blockedSensitive = () =>
      request?.sensitiveReply === true || classify(text).level === "sensitive"
        ? {
            ok: false,
            sensitive: true,
            stayedLocal: STAYED_LOCAL_NOTE.sensitive,
            error: "cloud speech is blocked for sensitive text",
          }
        : null;
    // Gemini: a SENSITIVE line is refused before any gate reads a key or the model list is asked.
    if (MODEL_KEY_SPEAKERS.has(provider))
      return blockedSensitive() || speakGemini(provider, text, request, onAudio);
    const allowed = gate(provider);
    if (!allowed.ok) return allowed;
    // The firewall runs on this side too: the renderer flag can only add a refusal, never lift one.
    const sensitiveRefusal = blockedSensitive();
    if (sensitiveRefusal) return sensitiveRefusal;
    let spec;
    if (provider === "sarvam") {
      const speaker = request.speaker ? String(request.speaker) : "";
      if (speaker && !/^[a-z0-9_]{2,40}$/.test(speaker))
        return { ok: false, error: "that voice name is not valid" };
      const limit = MAX_TEXT;
      if (text.length > limit)
        return { ok: false, error: `that voice speaks at most ${limit} characters at a time` };
      const pace = Number(request.pace);
      const pitch = Number(request.pitch);
      const loudness = Number(request.loudness);
      spec = buildSarvamTts({
        text,
        language,
        speaker,
        ...(Number.isFinite(pace) ? { pace } : {}),
        ...(Number.isFinite(pitch) ? { pitch } : {}),
        ...(Number.isFinite(loudness) ? { loudness } : {}),
      });
    } else {
      const region = String(allowed.cloud.azureRegion || "");
      if (!REGION.test(region))
        return { ok: false, error: "set the Azure region first (for example centralindia)" };
      const asked = request.voice === undefined ? "" : String(request.voice);
      if (asked && !VOICE.test(asked)) return { ok: false, error: "that voice name is not valid" };
      const style = request.style === undefined ? "" : String(request.style);
      if (style && !AZURE_STYLE.test(style))
        return { ok: false, error: "that speaking style is not valid" };
      const rate = Number(request.pace);
      const pitchSt = Number(request.pitchSt);
      const voice = chooseAzureVoice(asked, allowed.cloud.azureVoice, language);
      spec = buildAzureTts({
        region,
        voice,
        language,
        text,
        ...(Number.isFinite(rate) ? { rate } : {}),
        ...(Number.isFinite(pitchSt) ? { pitchSt } : {}),
        ...(style ? { style } : {}),
      });
    }
    const out = await call(spec, allowed.key, provider);
    if (!out.ok) return out;
    try {
      if (provider === "sarvam") {
        const parsed = parseSarvamTts(await out.response.json());
        if (!parsed) return { ok: false, error: "the provider returned no audio" };
        if (parsed.audioBase64.length > MAX_AUDIO_BYTES * 1.4)
          return { ok: false, error: "the audio was too large" };
        return { ok: true, provider, ...parsed };
      }
      const buffer = Buffer.from(await out.response.arrayBuffer());
      if (buffer.length === 0) return { ok: false, error: "the provider returned no audio" };
      if (buffer.length > MAX_AUDIO_BYTES) return { ok: false, error: "the audio was too large" };
      return { ok: true, provider, audioBase64: buffer.toString("base64"), mime: "audio/wav" };
    } catch (error) {
      return {
        ok: false,
        error: `could not read the audio (${String(error?.message || error)
          .split(allowed.key)
          .join("[key]")})`,
      };
    }
  }

  /**
   * Speech while it is made. Null when not one sample came and the whole line may still be asked for the older way;
   * a line that broke off in the middle is an answer (`ok: false`, `durMs` of what was heard).
   */
  async function streamGemini(line, key, onAudio) {
    const out = await call(buildGeminiTtsStream(line), key, "gemini");
    if (!out.ok) {
      // A refused key or a used-up limit refuses the other address too: asking twice only costs time.
      return out.status === 401 || out.status === 403 || out.status === 429 ? out : null;
    }
    const reader = out.response.body?.getReader?.();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let text = "";
    let waiting = [];
    let held = 0;
    let bytes = 0;
    const hand = () => {
      if (!held) return true;
      const joined = Buffer.concat(waiting);
      const pcm = joined.subarray(0, joined.length - (joined.length % 2));
      waiting = [];
      held = 0;
      bytes += pcm.length;
      return onAudio({ pcm, sampleRate: 24000 }) !== false;
    };
    const durMs = () => Math.round(bytes / 48);
    let idle = null;
    try {
      for (;;) {
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise((_resolve, reject) => {
            idle = setTimeout(
              () => reject(new Error("the provider stopped in the middle of the line")),
              STREAM_IDLE_MS,
            );
          }),
        ]);
        clearTimeout(idle);
        text += done ? "\n\n" : decoder.decode(value, { stream: true });
        for (;;) {
          const end = /\r?\n\r?\n/.exec(text);
          if (!end) break;
          const audio = geminiStreamAudio(text.slice(0, end.index));
          text = text.slice(end.index + end[0].length);
          if (!audio) continue;
          waiting.push(audio);
          held += audio.length;
          if (held + bytes > MAX_AUDIO_BYTES) throw new Error("the audio was too large");
          // Whole samples only: half of one would turn the rest into noise.
          if (held >= STREAM_PIECE_BYTES && held % 2 === 0 && !hand()) {
            await reader.cancel().catch(() => undefined);
            return { ok: true, streamed: true, cancelled: true, durMs: durMs() };
          }
        }
        if (done) break;
      }
      hand();
      return bytes ? { ok: true, streamed: true, durMs: durMs() } : null;
    } catch (error) {
      clearTimeout(idle);
      await reader.cancel().catch(() => undefined);
      if (!bytes) return null;
      return {
        ok: false,
        streamed: true,
        durMs: durMs(),
        error: String(error?.message || error)
          .split(key)
          .join("[key]"),
      };
    }
  }

  /**
   * Gemini speech generation: the gate with the default model (privacy, mode, consent, allow list, billing, key), then
   * the newest free-proven model from the provider list, the gate again for that model, then one request. The voice is
   * a prebuilt name (the request's, the owner's for Gemini, else FRIDAY's). `fast` asks for the model of a live answer.
   */
  async function speakGemini(provider, text, request, onAudio) {
    const first = gate(provider, "speaker");
    if (!first.ok) return first;
    const model = await geminiModel(first.key, request?.fast === true);
    const allowed =
      model === GEMINI_TTS_DEFAULT_MODEL ? first : gate(provider, "speaker", { model });
    if (!allowed.ok) return allowed;
    let saved = "";
    try {
      saved = cloudVoiceFor(prefs() || {}, "gemini");
    } catch {
      saved = "";
    }
    const voice = chooseGeminiVoice(request?.voice, saved);
    const style = String(request?.style || "");
    if (onAudio && GEMINI_STYLED_MODEL.test(model)) {
      const streamed = await streamGemini({ model, text, voice, style }, allowed.key, onAudio);
      if (streamed) return { ...streamed, provider, model, voice };
    }
    const out = await call(buildGeminiTts({ model, text, voice, style }), allowed.key, provider);
    if (!out.ok) return out;
    try {
      const parsed = parseGeminiTts(await out.response.json());
      if (!parsed) return { ok: false, error: "the provider returned no audio" };
      if (parsed.audioBase64.length > MAX_AUDIO_BYTES * 1.4)
        return { ok: false, error: "the audio was too large" };
      return { ok: true, provider, model, voice, ...parsed };
    } catch (error) {
      return {
        ok: false,
        error: `could not read the audio (${String(error?.message || error)
          .split(allowed.key)
          .join("[key]")})`,
      };
    }
  }

  /** Gemini: one finished clip to words, with the newest free-proven clip ear the provider lists. */
  async function transcribeGemini(audio, request) {
    const minutes = Number(request?.audioMinutes) || 0;
    const first = gate("gemini", "ear", { audioMinutes: minutes });
    if (!first.ok) return first;
    const model =
      pickGeminiEarModel(await geminiRows(first.key), geminiFree) || GEMINI_EAR_DEFAULT_MODEL;
    const allowed = gate("gemini", "ear", { model, audioMinutes: minutes });
    if (!allowed.ok) return allowed;
    const mime = /^audio\/[a-z0-9.+-]{2,20}$/.test(String(request?.mime || ""))
      ? String(request.mime)
      : "audio/wav";
    const out = await call(
      buildGeminiEar({
        model,
        audioBase64: audio.toString("base64"),
        mime,
        vocabulary: request?.vocabulary,
      }),
      allowed.key,
      "gemini",
    );
    if (!out.ok) return out;
    const text = parseGeminiEar(await out.response.json().catch(() => null));
    return text === null
      ? { ok: false, error: "the provider returned no transcript" }
      : { ok: true, provider: "gemini", model, text, language: null, confidence: null };
  }

  /**
   * One finished clip, base64, to words. Sarvam: a WAV under 30 seconds, Hinglish through the codemix mode. Gemini:
   * any clip the ear records, mixed speech detected by the model itself.
   */
  async function transcribe(provider, request) {
    if (provider !== "sarvam" && provider !== "gemini")
      return { ok: false, error: "that provider has no speech-to-text connection here" };
    const audio = Buffer.from(String(request?.audioBase64 ?? ""), "base64");
    if (audio.length === 0) return { ok: false, error: "there is no audio" };
    if (audio.length > MAX_UPLOAD_BYTES)
      return { ok: false, error: "that audio is too long; send under 30 seconds" };
    if (provider === "gemini") return transcribeGemini(audio, request);
    const language = String(request?.language ?? "unknown");
    if (language !== "unknown" && !LANG.test(language))
      return { ok: false, error: "name the language as hi-IN, or unknown" };
    const allowed = gate(provider, "ear");
    if (!allowed.ok) return allowed;
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "audio/wav" }), "speech.wav");
    form.append("language_code", language);
    form.append("mode", request?.hinglish === false ? "transcribe" : "codemix");
    const out = await call(
      {
        url: `https://${SARVAM_HOST}/speech-to-text`,
        headers: {},
        keyHeader: "api-subscription-key",
        body: form,
      },
      allowed.key,
      provider,
    );
    if (!out.ok) return out;
    const parsed = parseSarvamStt(await out.response.json().catch(() => null));
    return parsed
      ? { ok: true, provider, ...parsed }
      : { ok: false, error: "the provider returned no transcript" };
  }

  /**
   * The voices this provider offers, read at run time, so no voice name is a constant a provider can rename.
   * Azure: the provider's own list for the saved region (Hindi and Indian English only), with each voice's style
   * list (what `express-as` may be used with). Sarvam has no list call: the speaker names of its published
   * Bulbul v3 page are returned, marked as such, and their genders as unverified. The same gate as a speech call
   * (cloud on, provider allowed, privacy off, mode not Local, paid access when it costs money, a key saved); no text
   * is sent, so the privacy firewall has nothing to classify.
   * @returns {Promise<{ok: boolean, error?: string, source?: string, note?: string, voices: Array<{id: string, label: string, locale: string, gender: string, styles: string[]}>}>}
   */
  async function listVoices(provider) {
    const allowed = gate(provider);
    if (!allowed.ok) return { ...allowed, voices: [] };
    if (provider === "gemini") {
      return {
        ok: true,
        source: "published-list",
        note: "These are the 30 prebuilt voices Google's speech-generation page names (read 2026-12-20), the nearest to FRIDAY's own voice first; genders are not stated there. Laomedeia is FRIDAY's default.",
        voices: [
          ...Object.keys(GEMINI_NEAR_VOICES),
          ...GEMINI_PREBUILT_VOICES.filter((id) => !Object.hasOwn(GEMINI_NEAR_VOICES, id)),
        ].map((id) => ({
          id,
          label: GEMINI_NEAR_VOICES[id] ? `${id} (${GEMINI_NEAR_VOICES[id]})` : id,
          locale: "multi",
          gender: "unverified",
          styles: [],
        })),
      };
    }
    if (provider === "sarvam") {
      const row = (id, gender) => ({ id, label: id, locale: "hi-IN", gender, styles: [] });
      return {
        ok: true,
        source: "published-list",
        note: "Sarvam publishes no voice list call. These are the speaker names on its Bulbul v3 page; the gender of each is unverified, so listen before you keep one.",
        voices: [
          ...SARVAM_V3_FEMALE.map((id) => row(id, "unverified-female")),
          ...SARVAM_V3_MALE.map((id) => row(id, "unverified-male")),
        ],
      };
    }
    const region = String(allowed.cloud.azureRegion || "");
    if (!REGION.test(region))
      return {
        ok: false,
        error: "set the Azure region first (for example centralindia)",
        voices: [],
      };
    const out = await call(
      {
        method: "GET",
        url: `https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`,
        headers: { "User-Agent": "FRIDAY" },
        keyHeader: "Ocp-Apim-Subscription-Key",
      },
      allowed.key,
      provider,
    );
    if (!out.ok) return { ...out, voices: [] };
    const rows = await out.response.json().catch(() => null);
    if (!Array.isArray(rows))
      return { ok: false, error: "the provider returned no voice list", voices: [] };
    const voices = rows
      .filter((v) => v && typeof v.ShortName === "string" && VOICE.test(v.ShortName))
      .filter((v) => /^(hi|en)-IN$/.test(String(v.Locale || "")))
      .slice(0, 80)
      .map((v) => ({
        id: v.ShortName,
        label: String(v.LocalName || v.DisplayName || v.ShortName).slice(0, 60),
        locale: String(v.Locale),
        gender: String(v.Gender || "")
          .toLowerCase()
          .slice(0, 12),
        styles: (Array.isArray(v.StyleList) ? v.StyleList : [])
          .filter((name) => typeof name === "string" && AZURE_STYLE.test(name))
          .slice(0, 40),
      }));
    return { ok: true, source: "provider-list", voices };
  }

  return { speak, transcribe, gate, screenStreamMessage, listVoices, geminiRows };
}

/**
 * The `voice-stream:send` handler body: screen the frame in the main process, then hand it to the open stream.
 * The key never passes through here; the stream holds it.
 * @param {{ screenStreamMessage: (provider: string, message: any) => any }} api
 * @param {{ send: (id: string, message: any) => any }} streams
 */
function guardedStreamSend(api, streams, provider = "sarvam") {
  return (id, message) => {
    const screened = api.screenStreamMessage(provider, message);
    return screened.ok === true ? streams.send(id, message) : screened;
  };
}

module.exports = {
  createVoiceCloud,
  guardedStreamSend,
  buildSarvamTts,
  sarvamModelFor,
  SARVAM_V3_FEMALE,
  SARVAM_V3_MALE,
  SARVAM_RETIRED_V2_SPEAKERS,
  parseSarvamTts,
  buildAzureTts,
  chooseAzureVoice,
  AZURE_DEFAULT_VOICES,
  parseSarvamStt,
  escapeXml,
  SECRET_IDS,
  MODEL_KEY_EARS,
  MODEL_KEY_SPEAKERS,
  PAID_PROVIDERS,
  GEMINI_TTS_DEFAULT_MODEL,
  GEMINI_PREBUILT_VOICES,
  GEMINI_DEFAULT_VOICE,
  GEMINI_NEAR_VOICES,
  GEMINI_EAR_DEFAULT_MODEL,
  buildGeminiEar,
  parseGeminiEar,
  pickGeminiEarModel,
  chooseGeminiVoice,
  buildGeminiTts,
  buildGeminiTtsStream,
  geminiStreamAudio,
  parseGeminiTts,
  pickGeminiTtsModel,
  pcm16ToWav,
};
