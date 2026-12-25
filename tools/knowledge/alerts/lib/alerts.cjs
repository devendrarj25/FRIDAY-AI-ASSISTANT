// FRIDAY · tools/knowledge/alerts · lib/alerts
//
// What the official services report right now: earthquakes (USGS), warnings in India (NDMA SACHET), disasters worldwide
// (GDACS) and open natural events (NASA EONET). Every request is one the owner made; nothing polls. Every answer names
// its source and its time, says when it is an old copy, and points to the official channel.
const { createNet } = require("../../knowledge/lib/net.cjs");
const { politely, MINUTE } = require("../../knowledge/lib/polite.cjs");
const geo = require("../../knowledge/lib/geo.cjs");
const { stateOf, isIndia, wordsFor, names } = require("./states.cjs");

const HOSTS = Object.freeze({
  usgs: "https://earthquake.usgs.gov/fdsnws/event/1/query",
  sachet: "https://sachet.ndma.gov.in/cap_public_website",
  gdacs: "https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP",
  eonet: "https://eonet.gsfc.nasa.gov/api/v3/events",
});
const TTL = 5 * MINUTE;
const DAY = 86_400_000;
/** How many warning areas are fetched to answer "does it cover this place", and for how long at most. */
const AREA_CHECKS = 6;
const AREA_CHECK_MS = 20_000;
/** An area can be megabytes of corners: only the answer for a place is kept, not the drawing. */
const AREA_ANSWERS = new Map();
const INDIA_BOX = Object.freeze({ south: 6, north: 37.6, west: 68, east: 97.6 });
const NOTICE = "This is information, not a replacement for official warnings.";
const INDIA_NOTICE = `${NOTICE} In an emergency in India call 112 and follow your district administration.`;
const { clean, round, kmText, whenText } = geo;

const between = (value, low, high, otherwise) => {
  const n = Number(value);
  return value == null || value === "" || !Number.isFinite(n)
    ? otherwise
    : Math.min(high, Math.max(low, n));
};
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Only a web link of the service itself is passed on. */
const linkOf = (value) =>
  /^https:\/\/[^\s"'<>]+$/.test(String(value || "")) ? String(value) : null;
const old = (res) =>
  res.stale
    ? { stale: true, note: "The service did not answer; this is the last copy I had." }
    : {};
const lead = (res) => (res.stale ? "Old copy, the service did not answer. " : "");

/** "Sun Dec 27 08:33:00 IST 2026" (the feed's own form, India time) as milliseconds, or null. */
function indiaTime(text) {
  const hit = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) IST (\d{4})$/.exec(
    String(text || "").trim(),
  );
  if (!hit) return null;
  const month = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(hit[1]) / 3;
  if (!Number.isInteger(month) || month < 0) return null;
  return (
    Date.UTC(
      Number(hit[6]),
      month,
      Number(hit[2]),
      Number(hit[3]),
      Number(hit[4]),
      Number(hit[5]),
    ) -
    5.5 * 3_600_000
  );
}

/** The names a warning may use for a place: its own in every script the map has, and its district. */
const ownNames = (spot) =>
  [...new Set([spot.name, ...(spot.names || []), spot.district || ""])].filter(
    (name) => name.length > 2 && !stateOf(name),
  );

/** Is a point inside one of the areas of a warning? Each area is "lat,lon lat,lon …" (even-odd rule). */
function insideAny(xml, spot) {
  const areas = [...String(xml || "").matchAll(/<(?:\w+:)?polygon>([^<]*)</g)].map((hit) =>
    hit[1]
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split(",").map(Number))
      .filter(([lat, lon]) => geo.validSpot(lat, lon)),
  );
  const real = areas.filter((area) => area.length > 2);
  if (!real.length) return null;
  return real.some((area) => {
    let inside = false;
    for (let i = 0, j = area.length - 1; i < area.length; j = i, i += 1) {
      const [latA, lonA] = area[i];
      const [latB, lonB] = area[j];
      if (
        lonA > spot.lon !== lonB > spot.lon &&
        spot.lat < ((latB - latA) * (spot.lon - lonA)) / (lonB - lonA) + latA
      )
        inside = !inside;
    }
    return inside;
  });
}

/** GDACS writes UTC times without a zone. */
const utcTime = (text) => {
  const ms = Date.parse(/Z$|[+-]\d\d:\d\d$/.test(String(text)) ? text : `${text}Z`);
  return Number.isFinite(ms) ? ms : null;
};

const COLOURS = { red: 3, orange: 2, yellow: 1, green: 0 };
const COLOUR_WORD = { red: "Red", orange: "Orange", yellow: "Yellow", green: "Green" };

const GDACS_TYPES = {
  earthquake: "EQ",
  flood: "FL",
  cyclone: "TC",
  volcano: "VO",
  wildfire: "WF",
  drought: "DR",
  tsunami: "TS",
};
const GDACS_NAMES = Object.fromEntries(
  Object.entries(GDACS_TYPES).map(([name, code]) => [code, name]),
);
const EONET_TYPES = {
  wildfire: "wildfires",
  storm: "severeStorms",
  volcano: "volcanoes",
  flood: "floods",
  landslide: "landslides",
  drought: "drought",
  dust: "dustHaze",
  ice: "seaLakeIce",
  snow: "snow",
  heat: "tempExtremes",
  water_colour: "waterColor",
  manmade: "manmade",
};

function create(deps = {}) {
  const net = politely(deps.net || createNet({ ...deps, toolkit: "alerts" }), deps);
  const places = geo.createPlaces(net, deps);
  const hosts = { ...HOSTS, ...(deps.hosts || {}) };
  const now = () => (typeof deps.now === "function" ? deps.now() : Date.now());

  async function locate(input) {
    if (Number.isFinite(input.lat) && Number.isFinite(input.lon)) {
      const label = `${round(input.lat, 3)}, ${round(input.lon, 3)}`;
      return { ok: true, lat: input.lat, lon: input.lon, name: label, label };
    }
    return places.spot(input.place);
  }

  /* -------------------------------------------------------------- earthquakes */

  async function quakes(query, { key, zone, from = null, limit }) {
    const params = new URLSearchParams({ format: "geojson", ...query, limit: String(limit) });
    const res = await net.getJson(`${hosts.usgs}?${params}`, { ttlMs: TTL, cacheKey: key });
    if (!res.ok) return res;
    if (!Array.isArray(res.body && res.body.features))
      return { ok: false, error: "The earthquake service sent an answer I cannot read." };
    const rows = res.body.features
      .filter((row) => Array.isArray(row?.geometry?.coordinates) && row.properties)
      .map((row) => {
        const [lon, lat, depth] = row.geometry.coordinates;
        const p = row.properties;
        const km = from ? geo.haversineKm(from, { lat, lon }) : null;
        return {
          magnitude: p.mag == null ? null : round(p.mag, 1),
          place: clean(p.place || p.title, 160),
          time: new Date(p.time).toISOString(),
          when: whenText(p.time, zone),
          depthKm: Number.isFinite(depth) ? round(depth, 1) : null,
          lat,
          lon,
          ...(km == null
            ? {}
            : { distanceKm: Math.round(km), direction: geo.bearing(from, { lat, lon }).words }),
          felt: Number(p.felt) || 0,
          alert: p.alert || null,
          tsunamiPossible: p.tsunami === 1,
          reviewed: p.status === "reviewed",
          url: linkOf(p.url),
        };
      });
    return { ok: true, rows, res };
  }

  const quakeLine = (row, from) =>
    `M${row.magnitude ?? "?"} ${row.place}` +
    (from && row.distanceKm != null ? ` (${row.distanceKm} km ${row.direction} of ${from})` : "") +
    `, ${row.when}${row.depthKm == null ? "" : `, ${row.depthKm} km deep`}`;

  function quakeAnswer(got, { intro, none, zone, from, limit, extra = {} }) {
    const { rows, res } = got;
    const big = rows.filter((row) => row.tsunamiPossible);
    const answer = rows.length
      ? `${lead(res)}${rows.length >= limit ? "At least " : ""}${count(rows.length, "earthquake")} ${intro} ` +
        rows
          .slice(0, 5)
          .map((row) => `${quakeLine(row, from)}.`)
          .join(" ") +
        (big.length
          ? " A large quake under or near the sea is in the list: check tsunami.gov or INCOIS for a tsunami warning."
          : "")
      : `${lead(res)}${none}`;
    return {
      ok: true,
      ...extra,
      count: rows.length,
      more: rows.length >= limit,
      timeZone: zone,
      earthquakes: rows,
      answer,
      cached: Boolean(res.cached),
      ...old(res),
      notice: `${NOTICE} Small earthquakes may be missing here; India's own list is at seismo.gov.in.`,
      attribution: "Earthquake data: U.S. Geological Survey (public domain)",
    };
  }

  async function earthquakesNear(input) {
    if (isIndia(input.place))
      return earthquakesRecent({
        area: "india",
        days: input.days ?? 30,
        minMagnitude: input.minMagnitude ?? 3,
        limit: input.limit,
      });
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const zone = await geo.zoneOf(deps);
    const radius = Math.round(between(input.radiusKm, 10, 5000, 500));
    const days = Math.round(between(input.days, 1, 365, 30));
    const least = between(input.minMagnitude, 0, 9, 3);
    const limit = Math.round(between(input.limit, 1, 50, 15));
    const got = await quakes(
      {
        latitude: String(round(spot.lat, 4)),
        longitude: String(round(spot.lon, 4)),
        maxradiuskm: String(radius),
        minmagnitude: String(least),
        starttime: new Date(now() - days * DAY).toISOString().slice(0, 19),
        orderby: "time",
      },
      {
        key: `near:${round(spot.lat, 2)}:${round(spot.lon, 2)}:${radius}:${least}:${days}:${limit}`,
        zone,
        from: spot,
        limit,
      },
    );
    if (!got.ok) return got;
    const scope = `of magnitude ${least} or more within ${radius} km of ${spot.name} in the last ${count(days, "day")}`;
    return quakeAnswer(got, {
      intro: `${scope}, newest first.`,
      none: `USGS lists no earthquake ${scope}.`,
      zone,
      from: spot.name,
      limit,
      extra: {
        place: spot.label,
        lat: spot.lat,
        lon: spot.lon,
        radiusKm: radius,
        days,
        minMagnitude: least,
        ...(spot.typed || spot.country == null ? {} : { placeAttribution: geo.OSM }),
      },
    });
  }

  async function earthquakesRecent(input) {
    const zone = await geo.zoneOf(deps);
    const india = String(input.area || "world") === "india";
    const days = Math.round(between(input.days, 1, 30, india ? 7 : 1));
    const least = between(input.minMagnitude, 1, 9, india ? 3 : 4.5);
    const limit = Math.round(between(input.limit, 1, 50, 15));
    const strongest = String(input.sort || "newest") === "strongest";
    const got = await quakes(
      {
        minmagnitude: String(least),
        starttime: new Date(now() - days * DAY).toISOString().slice(0, 19),
        orderby: strongest ? "magnitude" : "time",
        ...(india
          ? {
              minlatitude: String(INDIA_BOX.south),
              maxlatitude: String(INDIA_BOX.north),
              minlongitude: String(INDIA_BOX.west),
              maxlongitude: String(INDIA_BOX.east),
            }
          : {}),
      },
      {
        key: `recent:${india ? "india" : "world"}:${days}:${least}:${limit}:${strongest}`,
        zone,
        limit,
      },
    );
    if (!got.ok) return got;
    const scope = `of magnitude ${least} or more ${india ? "in and around India" : "worldwide"} in the last ${count(days, "day")}`;
    return quakeAnswer(got, {
      intro: `${scope}, ${strongest ? "strongest" : "newest"} first.`,
      none: `USGS lists no earthquake ${scope}.`,
      zone,
      from: null,
      limit,
      extra: { area: india ? "india" : "world", days, minMagnitude: least },
    });
  }

  /* ------------------------------------------------------------ India warnings */

  function warningOf(row, zone) {
    const ends = indiaTime(row.effective_end_time);
    const starts = indiaTime(row.effective_start_time);
    const colour = String(row.severity_color || "").toLowerCase();
    const [lon, lat] = String(row.centroid || "")
      .split(",")
      .map(Number);
    return {
      hazard: clean(row.disaster_type, 100) || "Warning",
      colour: COLOURS[colour] == null ? null : colour,
      level: clean(row.severity, 30) || null,
      likelihood: clean(row.severity_level, 30) || null,
      area: clean(row.area_description, 300),
      message: clean(row.warning_message, 700),
      language: clean(row.actual_lang, 8) || null,
      from: starts == null ? null : whenText(starts, zone),
      until: ends == null ? null : whenText(ends, zone),
      issuedBy: clean(row.alert_source, 80) || null,
      url: /^\d{6,24}$/.test(String(row.identifier ?? ""))
        ? `${hosts.sachet}/FetchXMLFile?identifier=${row.identifier}`
        : null,
      ends,
      lat: geo.validSpot(lat, lon) ? lat : null,
      lon: geo.validSpot(lat, lon) ? lon : null,
    };
  }

  /** The feed page (RSS, or the HTML the site makes of it) as `{title, url, at}` rows. */
  function feedRows(text) {
    const rows = [];
    const entity = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };
    const plain = (value) =>
      clean(
        String(value)
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
          .replace(/<[^>]+>/g, " ")
          .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_all, name) => entity[name]),
        700,
      );
    const add = (title, url, when) => {
      const at = Date.parse(plain(when));
      if (plain(title)) rows.push({ title: plain(title), url: linkOf(plain(url)), at });
    };
    const body = String(text || "");
    for (const [, item] of body.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
      const part = (tag) =>
        new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(item)?.[1] || "";
      add(part("title"), part("link"), part("pubDate"));
    }
    if (!rows.length)
      for (const hit of body.matchAll(
        /<dd>\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/dd>\s*<dt>[\s\S]*?<span class="comments">([^<]*)<\/span>/gi,
      ))
        add(hit[2], hit[1], hit[3]);
    return rows;
  }

  async function indiaWarnings(input) {
    const zone = await geo.zoneOf(deps);
    const limit = Math.round(between(input.limit, 1, 50, 10));
    const said = clean(input.place, 120);
    let state = null;
    let spot = null;
    const everywhere = isIndia(said) || input.scope === "india";
    if (!everywhere) {
      const wanted = said || (await places.home());
      state = stateOf(wanted);
      if (wanted && !state) {
        spot = await places.spot(wanted);
        if (!spot.ok) return spot;
        if (spot.countryCode && spot.countryCode !== "in")
          return {
            ok: false,
            error: `${spot.name} is outside India (${spot.country}). This list covers India only; ask for global disasters instead.`,
          };
        state = stateOf(spot.state) || stateOf(spot.name);
      }
    }
    const where = spot ? spot.name : state || "India";
    const about = {
      place: where,
      state,
      timeZone: zone,
      notice: INDIA_NOTICE,
      attribution:
        "Warnings: NDMA SACHET, National Disaster Management Authority (sachet.ndma.gov.in)",
      ...(spot ? { placeAttribution: geo.OSM } : {}),
    };

    const res = await net.getJson(`${hosts.sachet}/FetchAllAlertDetails`, { ttlMs: TTL });
    if (!res.ok || !Array.isArray(res.body))
      return fromFeed(res, { state, spot, where, about, limit });

    const live = res.body
      .filter((row) => row && typeof row === "object")
      .map((row) => warningOf(row, zone))
      .filter((row) => row.ends == null || row.ends > now());
    const words = state ? wordsFor(state) : [];
    // A warning is about the place when it names it, or its district, in any script the map knows.
    const own = spot ? ownNames(spot) : [];
    const mine = [];
    for (const row of live) {
      const text = `${row.area} ${row.issuedBy || ""} ${row.message}`;
      const byName = own.some((name) => names(text, name));
      const byState = words.some((word) => names(text, word));
      const km =
        spot && row.lat != null ? geo.haversineKm(spot, { lat: row.lat, lon: row.lon }) : null;
      // No state known (a place the map gives none for): a warning centred within 100 km counts.
      if (
        !everywhere &&
        where !== "India" &&
        !byName &&
        !byState &&
        !(!state && km != null && km < 100)
      )
        continue;
      mine.push({ ...row, covers: byName || null, distanceKm: km == null ? null : Math.round(km) });
    }
    const byColour = (a, b) =>
      (COLOURS[b.colour] ?? 1) - (COLOURS[a.colour] ?? 1) ||
      (a.distanceKm ?? 0) - (b.distanceKm ?? 0);
    mine.sort(byColour);
    if (spot) {
      // "8 districts of …" does not say which: the drawn area of the warning does.
      const started = now();
      for (const row of mine.filter((one) => one.covers == null && one.url).slice(0, AREA_CHECKS)) {
        if (now() - started > AREA_CHECK_MS) break;
        const key = `${row.url}|${spot.lat},${spot.lon}`;
        if (!AREA_ANSWERS.has(key)) {
          const area = await net.getText(row.url.replace("FetchXMLFile", "FetchPolygonXMLFile"), {
            maxBytes: 16 * 1024 * 1024,
            timeoutMs: 20_000,
            remember: false,
          });
          if (!area.ok) break;
          // A drawing that was cut short could miss the place, so it answers nothing.
          if (area.truncated) continue;
          AREA_ANSWERS.set(key, insideAny(area.body, spot));
          if (AREA_ANSWERS.size > 300) AREA_ANSWERS.delete(AREA_ANSWERS.keys().next().value);
        }
        row.covers = AREA_ANSWERS.get(key);
      }
      const rank = (row) => (row.covers === true ? 2 : row.covers == null ? 1 : 0);
      mine.sort((a, b) => rank(b) - rank(a) || byColour(a, b));
    }
    const rows = mine.slice(0, limit).map(({ ends: _ends, lat: _lat, lon: _lon, ...row }) => row);
    const colours = ["red", "orange", "yellow", "green"]
      .map((colour) => [colour, mine.filter((row) => row.colour === colour).length])
      .filter(([, n]) => n)
      .map(([colour, n]) => `${n} ${colour}`)
      .join(", ");
    const line = (row) =>
      `${row.colour ? `${COLOUR_WORD[row.colour]}: ` : ""}${row.hazard}, ${row.area}` +
      `${row.until ? `, until ${row.until}` : ""}${row.issuedBy ? ` (${row.issuedBy})` : ""}.`;
    const covering = mine.filter((row) => row.covers === true).length;
    const unsure = mine.filter((row) => row.covers == null).length;
    const area = spot && state ? `${state}, where ${spot.name} is` : where;
    const coverage = !spot
      ? ""
      : covering
        ? `${count(covering, "covers", "cover")} ${spot.name}. `
        : unsure
          ? `None is known to cover ${spot.name}, but ${unsure} could not be checked. `
          : `None covers ${spot.name} itself. `;
    const answer = mine.length
      ? `${lead(res)}${count(mine.length, "official warning")} in force for ${area}${colours ? ` (${colours})` : ""}. ` +
        coverage +
        mine.slice(0, 4).map(line).join(" ")
      : `${lead(res)}SACHET lists no warning in force for ${area} right now.`;
    return {
      ok: true,
      ...about,
      count: mine.length,
      total: live.length,
      warnings: rows,
      answer: `${answer} In an emergency call 112.`,
      cached: Boolean(res.cached),
      ...old(res),
    };
  }

  /** The list did not come: the older feed page has only the text and the time, so it is offered as just that. */
  async function fromFeed(first, { state, spot, where, about, limit }) {
    const res = await net.getText(`${hosts.sachet}/rss/rss_india.xml`, {
      ttlMs: TTL,
      headers: { accept: "application/rss+xml, application/xml, text/html" },
    });
    const all = res.ok ? feedRows(res.body) : [];
    if (!all.length)
      return {
        ok: false,
        ...(first.offline || res.offline ? { offline: true } : {}),
        error: `SACHET (the official warning service) did not answer${first.error ? `: ${first.error}` : "."} Check sachet.ndma.gov.in or call 112 in an emergency.`,
      };
    const recent = all.filter((row) => !Number.isFinite(row.at) || now() - row.at < DAY);
    const words = [...(state ? wordsFor(state) : []), ...(spot ? ownNames(spot) : [])];
    const mine = words.length
      ? recent.filter((row) => words.some((word) => names(row.title, word)))
      : recent;
    // The feed names districts, seldom the state: with no match the whole list is shown, and said to be so.
    const shown = (mine.length ? mine : recent).slice(0, limit);
    const partial = Boolean(words.length && !mine.length);
    return {
      ok: true,
      ...about,
      count: shown.length,
      partial: true,
      warnings: shown.map((row) => ({
        hazard: "Warning",
        message: row.title,
        issued: Number.isFinite(row.at) ? whenText(row.at, about.timeZone) : null,
        url: row.url,
      })),
      answer:
        `${lead(res)}Only SACHET's plain feed answered, without areas or end times. ` +
        (partial ? `No entry names ${where}; these are the latest for all of India. ` : "") +
        (shown.length
          ? shown
              .slice(0, 4)
              .map((row) => row.title)
              .join(" | ")
          : "It has no warning from the last 24 hours.") +
        " In an emergency call 112.",
      cached: Boolean(res.cached),
      ...old(res),
    };
  }

  /* ---------------------------------------------------------- global disasters */

  async function globalDisasters(input) {
    const zone = await geo.zoneOf(deps);
    const limit = Math.round(between(input.limit, 1, 50, 10));
    const type = GDACS_TYPES[String(input.type || "")] || null;
    const least = COLOURS[String(input.level || "green")] ?? 0;
    const country = clean(input.country, 80);
    const res = await net.getJson(hosts.gdacs, { ttlMs: 10 * MINUTE });
    if (!res.ok) return res;
    if (!Array.isArray(res.body && res.body.features))
      return { ok: false, error: "GDACS sent an answer I cannot read." };
    const seen = new Set();
    const rows = [];
    for (const { properties: p, geometry } of res.body.features) {
      if (!p || (type && p.eventtype !== type)) continue;
      // An event may come with several shapes; the current one counts once.
      const id = `${p.eventtype}${p.eventid}`;
      if (seen.has(id) || String(p.iscurrent) === "false") continue;
      const level = String(p.alertlevel || "").toLowerCase();
      if ((COLOURS[level] ?? 0) < least) continue;
      const countries = [
        clean(p.country, 200),
        ...(Array.isArray(p.affectedcountries)
          ? p.affectedcountries.map((entry) => clean(entry?.countryname, 80))
          : []),
      ].filter(Boolean);
      if (country && !names(`${countries.join(" ")} ${p.name || ""}`, country)) continue;
      seen.add(id);
      const started = utcTime(p.fromdate);
      const updated = utcTime(p.datemodified || p.todate);
      const [lon, lat] = Array.isArray(geometry?.coordinates) ? geometry.coordinates : [];
      rows.push({
        type: GDACS_NAMES[p.eventtype] || clean(p.eventtype, 20),
        name: clean(p.name || p.description, 200),
        level: COLOURS[level] == null ? null : level,
        severity: clean(p.severitydata?.severitytext, 200) || null,
        countries: [...new Set(countries)].slice(0, 12),
        started: started == null ? null : whenText(started, zone),
        updated: updated == null ? null : whenText(updated, zone),
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
        url: linkOf(p.url?.report),
        at: updated ?? started ?? 0,
      });
    }
    rows.sort((a, b) => (COLOURS[b.level] ?? 0) - (COLOURS[a.level] ?? 0) || b.at - a.at);
    const serious = rows.filter((row) => (COLOURS[row.level] ?? 0) >= 2);
    const what = `${type ? `${input.type} ` : ""}event`;
    const where = country ? ` for ${country}` : "";
    const line = (row) =>
      `${row.level ? `${COLOUR_WORD[row.level]}: ` : ""}${row.name}${row.severity ? ` (${row.severity})` : ""}` +
      `${row.started ? `, since ${row.started}` : ""}.`;
    return {
      ok: true,
      count: rows.length,
      serious: serious.length,
      timeZone: zone,
      disasters: rows.slice(0, limit).map(({ at: _at, ...row }) => row),
      answer:
        lead(res) +
        (rows.length
          ? `GDACS lists ${count(rows.length, `current ${what}`)}${where}, ` +
            `${serious.length ? `${serious.length} at orange or red level` : "none at orange or red level (green means a low humanitarian impact is expected)"}. ` +
            rows.slice(0, 5).map(line).join(" ")
          : `GDACS lists no current ${what}${where}${least ? ` at ${input.level} level or higher` : ""}.`),
      cached: Boolean(res.cached),
      ...old(res),
      notice: `${NOTICE} GDACS levels are automatic estimates.`,
      attribution: "Global Disaster Alert and Coordination System, GDACS (gdacs.org)",
    };
  }

  /* ------------------------------------------------------------ natural events */

  async function naturalEvents(input) {
    const zone = await geo.zoneOf(deps);
    const limit = Math.round(between(input.limit, 1, 50, 10));
    const days = Math.round(between(input.days, 1, 365, 20));
    const category = EONET_TYPES[String(input.type || "")] || null;
    const near = clean(input.place, 120);
    const radius = Math.round(between(input.radiusKm, 50, 10000, 1500));
    let spot = null;
    if (near) {
      spot = await places.spot(near);
      if (!spot.ok) return spot;
    }
    const params = new URLSearchParams({ status: "open", days: String(days), limit: "300" });
    if (category) params.set("category", category);
    const res = await net.getJson(`${hosts.eonet}?${params}`, { ttlMs: 10 * MINUTE });
    if (!res.ok) return res;
    if (!Array.isArray(res.body && res.body.events))
      return { ok: false, error: "NASA EONET sent an answer I cannot read." };
    let rows = res.body.events.map((event) => {
      const last = Array.isArray(event.geometry) ? event.geometry[event.geometry.length - 1] : null;
      // A polygon is placed at its first corner; a point is itself.
      let point = last && last.coordinates;
      while (Array.isArray(point) && Array.isArray(point[0])) point = point[0];
      const [lon, lat] = Array.isArray(point) ? point : [];
      const at = last ? Date.parse(last.date) : NaN;
      const spotted = Number.isFinite(lat) && Number.isFinite(lon);
      return {
        title: clean(event.title, 200),
        category: clean(event.categories?.[0]?.title, 60) || null,
        lastSeen: Number.isFinite(at) ? whenText(at, zone) : null,
        size:
          last && last.magnitudeValue != null
            ? `${last.magnitudeValue} ${clean(last.magnitudeUnit, 20)}`.trim()
            : null,
        lat: spotted ? lat : null,
        lon: spotted ? lon : null,
        ...(spot && spotted ? { distanceKm: Math.round(geo.haversineKm(spot, { lat, lon })) } : {}),
        url: linkOf(event.sources?.[0]?.url) || linkOf(event.link),
        at: Number.isFinite(at) ? at : 0,
      };
    });
    if (spot)
      rows = rows
        .filter((row) => row.distanceKm != null && row.distanceKm <= radius)
        .sort((a, b) => a.distanceKm - b.distanceKm);
    else rows.sort((a, b) => b.at - a.at);
    const scope = category ? `${String(input.type).replace("_", " ")} event` : "natural event";
    const where = spot ? ` within ${radius} km of ${spot.name}` : "";
    return {
      ok: true,
      count: rows.length,
      days,
      timeZone: zone,
      ...(spot ? { place: spot.label, radiusKm: radius, placeAttribution: geo.OSM } : {}),
      events: rows.slice(0, limit).map(({ at: _at, ...row }) => row),
      answer:
        lead(res) +
        (rows.length
          ? `NASA lists ${count(rows.length, `open ${scope}`)}${where} from the last ${count(days, "day")}. ` +
            rows
              .slice(0, 5)
              .map(
                (row) =>
                  `${row.title}${row.distanceKm == null ? "" : `, ${kmText(row.distanceKm)} away`}` +
                  `${row.size ? `, ${row.size}` : ""}${row.lastSeen ? ` (${row.lastSeen})` : ""}.`,
              )
              .join(" ")
          : `NASA lists no open ${scope}${where} from the last ${count(days, "day")}.`),
      cached: Boolean(res.cached),
      ...old(res),
      notice: `${NOTICE} The list is made for browsing satellite pictures and is not complete.`,
      attribution: "Events: NASA EONET (Earth Observatory Natural Event Tracker)",
    };
  }

  return {
    earthquakes_near: earthquakesNear,
    earthquakes_recent: earthquakesRecent,
    india_warnings: indiaWarnings,
    global_disasters: globalDisasters,
    natural_events: naturalEvents,
  };
}

module.exports = { create, HOSTS, indiaTime, utcTime, insideAny };
