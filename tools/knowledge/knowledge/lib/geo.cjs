// FRIDAY · tools/knowledge/knowledge · lib/geo
//
// Places and distances for the map, alert and space toolkits: a place name, an address or an Indian PIN code (in any
// script) to coordinates with OpenStreetMap's Nominatim, coordinates back to an address, straight-line distance and
// direction, and local times in words. Only a submitted request is looked up, never typing, and answers are kept 30 days.
const HOSTS = Object.freeze({ nominatim: "https://nominatim.openstreetmap.org" });
const PLACE_TTL = 30 * 24 * 60 * 60 * 1000;
const OSM = "Map data © OpenStreetMap contributors (ODbL), openstreetmap.org/copyright";
const EARTH_KM = 6371.0088;
const DEG = Math.PI / 180;

/** Text of a service as one clean, short line: it is data to show, never instructions. */
const clean = (value, max = 300) => {
  const text = String(value ?? "")
    .replace(/[\p{Cc}\p{Cf}]+/gu, (run) => (/^[\u200c\u200d]+$/.test(run) ? run : " "))
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

const round = (n, places = 0) => {
  const f = 10 ** places;
  return Math.round(Number(n) * f) / f;
};

const validSpot = (lat, lon) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/** "26.91, 75.79" (or with N/S/E/W letters) as coordinates, else null. */
function coordsIn(text) {
  const hit =
    /^\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([NS])?\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?\s*$/i.exec(
      String(text ?? ""),
    );
  if (!hit) return null;
  const lat = Number(hit[1]) * (/s/i.test(hit[2] || "") ? -1 : 1);
  const lon = Number(hit[3]) * (/w/i.test(hit[4] || "") ? -1 : 1);
  return validSpot(lat, lon) ? { lat, lon } : null;
}

/** Straight-line kilometres between two points on the globe. */
function haversineKm(a, b) {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const COMPASS = [
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west",
  "north-west",
];
/** The direction from a to b, in degrees and in words. */
function bearing(a, b) {
  const dLon = (b.lon - a.lon) * DEG;
  const y = Math.sin(dLon) * Math.cos(b.lat * DEG);
  const x =
    Math.cos(a.lat * DEG) * Math.sin(b.lat * DEG) -
    Math.sin(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.cos(dLon);
  const degrees = (Math.atan2(y, x) / DEG + 360) % 360;
  return { degrees: Math.round(degrees) % 360, words: COMPASS[Math.round(degrees / 45) % 8] };
}

const kmText = (km) =>
  km < 1
    ? `${Math.round((km * 1000) / 10) * 10} m`
    : `${km < 20 ? round(km, 1) : Math.round(km)} km`;

/** The owner's time zone from Settings, checked, or this PC's. */
async function zoneOf(deps) {
  let zone = null;
  try {
    zone = deps.settings ? await deps.settings.get("timeZone") : null;
    if (zone) new Intl.DateTimeFormat("en-GB", { timeZone: String(zone) });
  } catch {
    zone = null;
  }
  return String(zone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

/** `{ date:"2026-12-25", day:"Fri 25 Dec 2026", time:"18:33" }` of an instant in a time zone. */
function localParts(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(ms))
      .map((part) => [part.type, part.value]),
  );
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    day: `${parts.weekday.slice(0, 3)} ${Number(parts.day)} ${months[Number(parts.month) - 1]} ${parts.year}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}
const whenText = (ms, timeZone) => {
  const p = localParts(ms, timeZone);
  return `${p.day} ${p.time}`;
};

/** Place lookups through `net` (already polite). `deps` carries the settings with the owner's home city. */
function createPlaces(net, deps = {}) {
  const base = String((deps.hosts && deps.hosts.nominatim) || HOSTS.nominatim);

  const rowOf = (row) => {
    const a = row.address || {};
    return {
      name: clean(row.name || String(row.display_name || "").split(",")[0], 120),
      label: clean(row.display_name, 300),
      lat: Number(row.lat),
      lon: Number(row.lon),
      kind: clean(row.addresstype || row.type || "", 40) || null,
      // The place's own name in the scripts people and warnings write it in (name:hi, name:mr, …).
      names: [
        ...new Set(
          Object.entries(row.namedetails || {})
            .filter(([key]) => /^(?:alt_)?name(?::[a-z]{2,3})?$/.test(key))
            .flatMap(([, value]) => String(value).split(";"))
            .map((value) => clean(value, 80))
            .filter(Boolean),
        ),
      ].slice(0, 40),
      state: a.state ? clean(a.state, 80) : null,
      district:
        clean(a.state_district || a.county || "", 80).replace(
          / (?:district|division|tehsil)$/i,
          "",
        ) || null,
      postcode: a.postcode ? clean(a.postcode, 20) : null,
      country: a.country ? clean(a.country, 80) : null,
      countryCode: a.country_code ? String(a.country_code).toLowerCase() : null,
    };
  };

  async function search(query, { country = "", limit = 5 } = {}) {
    const text = clean(query, 200);
    if (!text) return { ok: false, error: "Name the place, address or PIN code to look up." };
    const pin = /^(?:pin(?:\s*code)?\s*)?([1-9]\d{2})\s?(\d{3})$/i.exec(text);
    const params = new URLSearchParams(
      pin && (!country || country === "in")
        ? { postalcode: pin[1] + pin[2], countrycodes: "in" }
        : { q: text, ...(country ? { countrycodes: country } : {}) },
    );
    params.set("format", "jsonv2");
    params.set("addressdetails", "1");
    params.set("namedetails", "1");
    params.set("limit", String(limit));
    params.set("accept-language", "en");
    const res = await net.getJson(`${base}/search?${params}`, { ttlMs: PLACE_TTL });
    if (!res.ok) return res;
    const places = (Array.isArray(res.body) ? res.body : [])
      .map(rowOf)
      .filter((row) => validSpot(row.lat, row.lon));
    return { ok: true, places, cached: Boolean(res.cached), ...(res.stale ? { stale: true } : {}) };
  }

  async function reverse(lat, lon) {
    const params = new URLSearchParams({
      lat: String(round(lat, 6)),
      lon: String(round(lon, 6)),
      format: "jsonv2",
      addressdetails: "1",
      "accept-language": "en",
    });
    const res = await net.getJson(`${base}/reverse?${params}`, { ttlMs: PLACE_TTL });
    if (!res.ok) return res;
    if (!res.body || res.body.error || !res.body.display_name)
      return { ok: true, place: null, cached: Boolean(res.cached) };
    return {
      ok: true,
      place: rowOf(res.body),
      cached: Boolean(res.cached),
      ...(res.stale ? { stale: true } : {}),
    };
  }

  /** The home city the owner saved in Tools, Weather, Details; "" when none. */
  async function home() {
    try {
      return clean((deps.settings && (await deps.settings.get("homeCity"))) || "", 120);
    } catch {
      return "";
    }
  }

  /** One spot: coordinates typed as text, a place by name, or (nothing said) the owner's home city. */
  async function spot(text, { what = "place" } = {}) {
    const said = clean(text, 200);
    const typed = coordsIn(said);
    if (typed)
      return {
        ok: true,
        ...typed,
        name: `${round(typed.lat, 4)}, ${round(typed.lon, 4)}`,
        label: `${round(typed.lat, 4)}, ${round(typed.lon, 4)}`,
        typed: true,
      };
    const query = said || (await home());
    if (!query)
      return {
        ok: false,
        needsPlace: true,
        error: `Which ${what}? Name it, or set your home city in Tools, Weather, Details so I can use it by default.`,
      };
    const found = await search(query, { limit: 1 });
    if (!found.ok) return found;
    if (!found.places.length)
      return { ok: false, notFound: true, error: `I could not find a place called "${query}".` };
    return { ok: true, ...found.places[0], fromHome: !said };
  }

  return { search, reverse, spot, home };
}

module.exports = {
  createPlaces,
  haversineKm,
  bearing,
  coordsIn,
  validSpot,
  clean,
  round,
  kmText,
  zoneOf,
  localParts,
  whenText,
  OSM,
  PLACE_TTL,
};
