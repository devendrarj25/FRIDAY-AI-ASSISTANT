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
 * default is Kore. The TTS models were "Free of charge" on the Free tier of the pricing page (read 2026-12-20). The
 * billing firewall is asked per model through electron/model-access.cjs (`modelIsFree`), never per provider. Never
 * run against a live account.
 */
const MODEL_KEY_SPEAKERS = new Set(["gemini"]);
const GEMINI_HOST = "generativelanguage.googleapis.com";
/** The conservative TTS model until the provider's own list has been read (pricing page: Free of charge, 2026-12-20). */
const GEMINI_TTS_DEFAULT_MODEL = "gemini-3.8-flash-tts";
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
const GEMINI_DEFAULT_VOICE = "Kore";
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

/** The Gemini voice to ask for: the request's, else the owner's saved one, else Kore; only a prebuilt name passes. */
function chooseGeminiVoice(asked, saved) {
  const named = [asked, saved].find(
    (name) => typeof name === "string" && GEMINI_PREBUILT_VOICES.includes(name),
  );
  return named || GEMINI_DEFAULT_VOICE;
}

/** The speech-generation request (generateContent with an AUDIO answer). The key rides in a header, never the URL. */
function buildGeminiTts({ model, text, voice }) {
  return {
    url: `https://${GEMINI_HOST}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { "Content-Type": "application/json" },
    keyHeader: "x-goog-api-key",
    body: JSON.stringify({
      contents: [{ parts: [{ text: plainWithPauses(text) || text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
  };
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
 * `free` is not asked): a `-tts` id, a released one before a preview, the highest version first. Null when none fits.
 * @param {Array<{ name?: unknown, id?: unknown }>} rows
 * @param {(model: string) => boolean} [isFree]
 */
function pickGeminiTtsModel(rows, isFree = () => true) {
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
      Number(/lite/.test(a)) - Number(/lite/.test(b)) ||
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
  hasModelKey = () => false,
  earUsage = null,
  getModelKey = () => "",
  modelIsFree = () => false,
  now = Date.now,
}) {
  /** The Gemini speech model in use: the default until the list is read (a day-old read stands). */
  let geminiTtsModel = { id: "", at: 0, listed: false };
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
    if (paidOff) return { ok: false, error: "paid access is off (this provider costs money)" };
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
   * The gate of a speaker that uses a Models key (Gemini): everything `refusal` asks, then the billing firewall for
   * this model (free-proven passes; otherwise paid access must be unlocked, approved and funded), then the key, read
   * here in main and never returned to the renderer.
   */
  function modelKeySpeakerGate(provider, facts = {}) {
    const refused = refusal(provider, "speaker");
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
          error: "that speech model is not proven free and paid access is off or not approved",
        };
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

  /**
   * The newest free-proven Gemini speech model from the provider's own list, read at most once a day (bounded). A list
   * that could not be read keeps the default for ten minutes, so a failing list never adds its wait to every clause.
   */
  async function geminiModel(key) {
    const age = now() - geminiTtsModel.at;
    const fresh =
      geminiTtsModel.id &&
      (geminiTtsModel.listed ? age < 24 * 60 * 60 * 1000 : age < GEMINI_LIST_RETRY_MS);
    if (fresh) return geminiTtsModel.id;
    const isFree = (id) => modelIsFree("gemini", id) === true;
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
    let picked = null;
    if (out.ok) {
      const json = await out.response.json().catch(() => null);
      picked = pickGeminiTtsModel(json?.models || json?.data, isFree);
    }
    geminiTtsModel = { id: picked || GEMINI_TTS_DEFAULT_MODEL, at: now(), listed: Boolean(picked) };
    return geminiTtsModel.id;
  }

  function gate(provider, stage = "speaker", facts = {}) {
    if (MODEL_KEY_SPEAKERS.has(provider))
      return stage === "speaker"
        ? modelKeySpeakerGate(provider, { model: GEMINI_TTS_DEFAULT_MODEL, ...facts })
        : { ok: false, error: "that provider has no speech-to-text connection here" };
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

  /** @returns {Promise<{ok: boolean, sensitive?: boolean, error?: string, audioBase64?: string, mime?: string, provider?: string}>} */
  async function speak(provider, request) {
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
      return blockedSensitive() || speakGemini(provider, text, request);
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
   * Gemini speech generation: the gate with the default model (privacy, mode, consent, allow list, billing, key), then
   * the newest free-proven model from the provider list, the gate again for that model, then one request. The voice is
   * a prebuilt name (the request's, the owner's for Gemini, else Kore).
   */
  async function speakGemini(provider, text, request) {
    const first = gate(provider, "speaker");
    if (!first.ok) return first;
    const model = await geminiModel(first.key);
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
    const out = await call(buildGeminiTts({ model, text, voice }), allowed.key, provider);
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

  /** Sarvam only: short audio (under 30 seconds) as a WAV, base64. Hinglish uses the codemix mode. */
  async function transcribe(provider, request) {
    if (provider !== "sarvam")
      return { ok: false, error: "that provider has no speech-to-text connection here" };
    const audio = Buffer.from(String(request?.audioBase64 ?? ""), "base64");
    if (audio.length === 0) return { ok: false, error: "there is no audio" };
    if (audio.length > MAX_UPLOAD_BYTES)
      return { ok: false, error: "that audio is too long; send under 30 seconds" };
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
        note: "Gemini has no voice list call for speech generation. These are the 30 prebuilt voices its speech-generation page names (read 2026-12-20); genders are not stated there. Kore is FRIDAY's default.",
        voices: GEMINI_PREBUILT_VOICES.map((id) => ({
          id,
          label: id,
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

  return { speak, transcribe, gate, screenStreamMessage, listVoices };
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
  chooseGeminiVoice,
  buildGeminiTts,
  parseGeminiTts,
  pickGeminiTtsModel,
  pcm16ToWav,
};
