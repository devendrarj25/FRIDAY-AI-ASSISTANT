/**
 * Cloud speech requests (Sarvam and Azure Speech), made in the main process so a key never reaches the renderer.
 *
 * Request shapes follow the providers' own pages, read on 2026-11-07, model ids, speakers and pricing re-read on 2026-12-13:
 *   Sarvam text to speech   POST https://api.sarvam.ai/text-to-speech, header `api-subscription-key`, JSON
 *                           { text, language_code, speaker?, model?, speech_sample_rate? } -> { audios: [base64 WAV] }
 *   Sarvam speech to text   POST https://api.sarvam.ai/speech-to-text, multipart { file, model?, mode?, language_code? }
 *                           (mode `codemix` keeps English words in Latin script); short audio, under 30 seconds
 *   Azure text to speech    POST https://<region>.tts.speech.microsoft.com/cognitiveservices/v1, headers
 *                           `Ocp-Apim-Subscription-Key`, `Content-Type: application/ssml+xml`,
 *                           `X-Microsoft-OutputFormat`, `User-Agent`; body SSML
 * Nothing here has been run against a live account. Gates (checked here, in this order): cloud voice switched on,
 * the provider allowed, privacy mode off, paid access on when the provider costs money (the billing firewall), a
 * key saved. Before any request the text itself is classified here
 * (the privacy firewall), so a SENSITIVE reply never leaves this PC whatever the renderer sent; a renderer
 * `sensitiveReply: true` (the whole reply was classified) can only add a refusal. Quotas are counted by the renderer's usage ledger before
 * the call. Only the two fixed hosts below are ever contacted; an error text is scrubbed of the key.
 */
const { classify } = require("./privacy-firewall.cjs");
const { stageMode, STAYED_LOCAL_NOTE } = require("./voice-mode.cjs");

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
 * Providers refused while paid access is off: the renderer router's PAID_BY_DEFAULT plus every lane with no
 * free-allowance proof (Sarvam has only a one-time signup credit; Groq Whisper has no proof recorded for this table).
 * A test keeps this list in step with the router.
 */
const PAID_PROVIDERS = new Set([
  "openai",
  "xai",
  "sarvam",
  "groq",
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

function buildSarvamTts({ text, language, speaker, model, rate, pace }) {
  const voice =
    !speaker || SARVAM_RETIRED_V2_SPEAKERS.includes(speaker) ? SARVAM_DEFAULT_SPEAKER : speaker;
  const chosen = model || sarvamModelFor(voice);
  const body = {
    text,
    language_code: language,
    model: chosen,
    speech_sample_rate: rate ?? 24000,
    speaker: voice,
  };
  // Pace is 0.5 to 2.0 (provider page, 2026-12-13); 1.0 is left to the provider's default.
  if (typeof pace === "number" && Number.isFinite(pace) && Math.abs(pace - 1) > 0.01) {
    body.pace = Math.min(2, Math.max(0.5, Math.round(pace * 100) / 100));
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

function buildAzureTts({ region, voice, language, text }) {
  const body =
    `<speak version='1.0' xml:lang='${language}'><voice xml:lang='${language}' name='${voice}'>` +
    `${escapeXml(text)}</voice></speak>`;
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

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   getSecret: (id: string) => string,
 *   prefs: () => any,
 *   costsMoney?: (provider: string) => boolean,
 *   paidUnlocked?: () => boolean,
 * }} deps
 */
function createVoiceCloud({
  fetchImpl = globalThis.fetch,
  getSecret,
  prefs,
  costsMoney = (id) => PAID_PROVIDERS.has(id),
  paidUnlocked = () => false,
}) {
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

  function gate(provider, stage = "speaker") {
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

  async function call(spec, key, provider) {
    if (typeof fetchImpl !== "function")
      return { ok: false, error: "this runtime has no network client" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetchImpl(spec.url, {
        method: "POST",
        headers: { ...spec.headers, [spec.keyHeader]: key },
        body: spec.body,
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
    const allowed = gate(provider);
    if (!allowed.ok) return allowed;
    // The firewall runs on this side too: the renderer flag can only add a refusal, never lift one.
    if (request?.sensitiveReply === true || classify(text).level === "sensitive")
      return {
        ok: false,
        sensitive: true,
        stayedLocal: STAYED_LOCAL_NOTE.sensitive,
        error: "cloud speech is blocked for sensitive text",
      };
    let spec;
    if (provider === "sarvam") {
      const speaker = request.speaker ? String(request.speaker) : "";
      if (speaker && !/^[a-z0-9_]{2,40}$/.test(speaker))
        return { ok: false, error: "that voice name is not valid" };
      const limit = MAX_TEXT;
      if (text.length > limit)
        return { ok: false, error: `that voice speaks at most ${limit} characters at a time` };
      const pace = Number(request.pace);
      spec = buildSarvamTts({
        text,
        language,
        speaker,
        ...(Number.isFinite(pace) ? { pace } : {}),
      });
    } else {
      const region = String(allowed.cloud.azureRegion || "");
      const voice = String(allowed.cloud.azureVoice || "");
      if (!REGION.test(region))
        return { ok: false, error: "set the Azure region first (for example centralindia)" };
      if (!VOICE.test(voice)) return { ok: false, error: "set the Azure voice name first" };
      spec = buildAzureTts({ region, voice, language, text });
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

  return { speak, transcribe, gate, screenStreamMessage };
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
  parseSarvamStt,
  escapeXml,
  SECRET_IDS,
  PAID_PROVIDERS,
};
