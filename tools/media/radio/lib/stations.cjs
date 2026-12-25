// FRIDAY · tools/media/radio · lib/stations
//
// The radio-browser.info directory: a community list of internet radio stations (public domain data, no key). The
// service runs on several equal servers whose names it publishes; one is used and another is tried when it fails.
// Station names and tags are written by strangers: they are shortened, stripped of control characters and shown as
// text, never followed.

const DIRECTORY = "https://all.api.radio-browser.info/json/servers";
/** Used when the list of servers cannot be read. */
const KNOWN_HOSTS = ["de1.api.radio-browser.info", "fi1.api.radio-browser.info"];
const HOST_NAME = /^[a-z0-9-]+\.api\.radio-browser\.info$/;
const HOUR = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ATTRIBUTION = "Stations from radio-browser.info (public domain)";

/** Languages as the directory writes them, from the way an owner may say them. */
const LANGUAGES = {
  hindi: ["हिंदी", "हिन्दी", "hi"],
  marathi: ["मराठी", "mr"],
  punjabi: ["पंजाबी", "ਪੰਜਾਬੀ", "pa", "panjabi"],
  bengali: ["बंगाली", "बांग्ला", "বাংলা", "bn", "bangla"],
  tamil: ["तमिल", "தமிழ்", "ta"],
  telugu: ["तेलुगु", "తెలుగు", "te"],
  gujarati: ["गुजराती", "ગુજરાતી", "gu"],
  kannada: ["कन्नड़", "ಕನ್ನಡ", "kn"],
  malayalam: ["मलयालम", "മലയാളം", "ml"],
  urdu: ["उर्दू", "اردو", "ur"],
  odia: ["उड़िया", "ଓଡ଼ିଆ", "or", "oriya"],
  assamese: ["असमिया", "অসমীয়া", "as"],
  nepali: ["नेपाली", "ne"],
  english: ["अंग्रेज़ी", "अंग्रेजी", "इंग्लिश", "en"],
};

function languageName(text) {
  const wanted = String(text || "")
    .trim()
    .toLowerCase()
    .normalize("NFC");
  for (const [name, others] of Object.entries(LANGUAGES))
    if (name === wanted || others.some((other) => other.normalize("NFC") === wanted)) return name;
  return wanted;
}

const clean = (value, max) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** One directory row in FRIDAY's shape; null when it has no id, name or web address. */
function stationOf(row) {
  if (!row || typeof row !== "object" || !UUID.test(String(row.stationuuid || ""))) return null;
  const name = clean(row.name, 120);
  const url = String(row.url_resolved || row.url || "").trim();
  if (!name || !/^https?:\/\//i.test(url)) return null;
  return {
    id: String(row.stationuuid).toLowerCase(),
    name,
    country: clean(row.country, 60) || null,
    language: clean(row.language, 60) || null,
    tags: clean(row.tags, 200)
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 6),
    codec: /^unknown$/i.test(String(row.codec)) ? null : clean(row.codec, 12) || null,
    bitrate: Number(row.bitrate) > 0 ? Number(row.bitrate) : null,
    votes: Number(row.votes) || 0,
    url,
  };
}

function createDirectory({ runtime, ctx, random = Math.random }) {
  let hosts = null;

  async function servers() {
    if (hosts) return hosts;
    const got = await runtime.fetchJson(DIRECTORY, {
      ctx,
      toolkit: "radio",
      cacheKey: DIRECTORY,
      ttlMs: 24 * HOUR,
      timeoutMs: 8000,
    });
    const names = (Array.isArray(got.json) ? got.json : [])
      .map((row) => String((row && row.name) || "").toLowerCase())
      .filter((name) => HOST_NAME.test(name));
    const list = [...new Set(names.length ? names : KNOWN_HOSTS)];
    // The service asks programs to spread themselves over its servers.
    const first = Math.floor(random() * list.length);
    hosts = [...list.slice(first), ...list.slice(0, first)];
    return hosts;
  }

  /** GET a path from one server, then the next. `cacheFor` ms keeps the answer under the path itself. */
  async function get(route, { cacheFor = 0 } = {}) {
    let last = null;
    for (const host of (await servers()).slice(0, 3)) {
      last = await runtime.fetchJson(`https://${host}/json/${route}`, {
        ctx,
        toolkit: "radio",
        timeoutMs: 12000,
        ...(cacheFor ? { cacheKey: `radio:${route}`, ttlMs: cacheFor } : {}),
      });
      if (last.ok && !last.stale) return last;
      if (last.privacy) return last;
    }
    if (last && last.ok) return last;
    if (last && last.status === 429)
      return { ok: false, error: "The station list is busy right now. Try again in a minute." };
    return {
      ok: false,
      ...(last && last.offline ? { offline: true } : {}),
      error: `The station list could not be reached. ${(last && last.error) || ""}`.trim(),
    };
  }

  /** Working stations, most listened first. */
  async function search({ name, language, country, tag, limit = 10 } = {}) {
    const query = new URLSearchParams();
    if (name) query.set("name", clean(name, 100));
    if (language) query.set("language", languageName(language));
    if (country) {
      const text = clean(country, 60);
      if (/^[a-z]{2}$/i.test(text)) query.set("countrycode", text.toUpperCase());
      else query.set("country", text);
    }
    if (tag) query.set("tag", clean(tag, 60).toLowerCase());
    query.set("order", "clickcount");
    query.set("reverse", "true");
    query.set("hidebroken", "true");
    // The directory lists the same station more than once; a few more are asked for and the copies dropped.
    query.set("limit", String(Math.min(100, limit * 2 + 5)));
    const got = await get(`stations/search?${query}`, { cacheFor: HOUR });
    if (!got.ok) return got;
    const seen = new Set();
    const stations = [];
    for (const row of Array.isArray(got.json) ? got.json : []) {
      const station = stationOf(row);
      if (!station) continue;
      const key = station.name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
      if (seen.has(key)) continue;
      seen.add(key);
      stations.push(station);
      if (stations.length >= limit) break;
    }
    return { ok: true, stations, cached: Boolean(got.cached), stale: Boolean(got.stale) };
  }

  async function byId(id) {
    const got = await get(`stations/byuuid/${id}`);
    if (!got.ok) return got;
    const station = stationOf(Array.isArray(got.json) ? got.json[0] : null);
    return station
      ? { ok: true, station }
      : { ok: false, error: "That station is no longer in the list." };
  }

  /** The address to play now. Asking for it is also how the directory counts a listen. */
  async function streamOf(station) {
    const got = await get(`url/${station.id}`);
    const url = got.ok && got.json && got.json.ok !== false ? String(got.json.url || "") : "";
    return /^https?:\/\//i.test(url) ? url : station.url || "";
  }

  return { search, byId, streamOf, servers };
}

module.exports = { createDirectory, stationOf, languageName, clean, UUID, ATTRIBUTION };
