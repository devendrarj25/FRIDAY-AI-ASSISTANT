// FRIDAY · tools/knowledge/space · lib/space
//
// Space news with numbers from the source: the next rocket launches (Launch Library 2, at most 15 requests an hour, so
// kept an hour), asteroids that pass near Earth (NASA/JPL), the solar storm level with a plain answer on the aurora
// (NOAA), and the moon's phase worked out here.
const { createNet } = require("../../knowledge/lib/net.cjs");
const { politely, MINUTE, HOUR } = require("../../knowledge/lib/polite.cjs");
const geo = require("../../knowledge/lib/geo.cjs");
const moon = require("./moon.cjs");

const HOSTS = Object.freeze({
  launches: "https://ll.thespacedevs.com/2.3.0/launches/upcoming/",
  asteroids: "https://ssd-api.jpl.nasa.gov/cad.api",
  swpc: "https://services.swpc.noaa.gov/products",
});
const DAY = 86_400_000;
const AU_KM = 149_597_870.7;
const MOON_KM = 384_400;
const { clean, round, whenText } = geo;

const whole = (value, low, high, otherwise) => {
  const n = Number(value);
  return value == null || !Number.isFinite(n)
    ? otherwise
    : Math.min(high, Math.max(low, Math.round(n)));
};
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const old = (...answers) =>
  answers.some((res) => res && res.stale)
    ? { stale: true, note: "The service did not answer; this is the last copy I had." }
    : {};
const lead = (res) => (res.stale ? "Old copy, the service did not answer. " : "");

/** A launch time as exact as the source says it is: a minute, an hour, a day, or only a month. */
function launchWhen(ms, precision, zone) {
  const word = String(precision || "").toUpperCase();
  const local = geo.localParts(ms, zone);
  if (["SEC", "MIN"].includes(word)) return whenText(ms, zone);
  if (word === "HR") return `${local.day}, about ${local.time}`;
  // A coarse date is a calendar date of the source (UTC), not an instant to shift into another zone.
  const utc = geo.localParts(ms, "UTC").day.split(" ");
  if (["DAY", "MOR", "AFT"].includes(word)) return `${utc.join(" ")} (time not set)`;
  if (word === "M") return `${utc[2]} ${utc[3]} (day not set)`;
  return `around ${utc[2]} ${utc[3]}, not fixed`;
}

/** Kp needed for the aurora to be seen low on the horizon, by geomagnetic latitude (NOAA's table, 0 to 9). */
const AURORA_LATITUDE = [66.5, 64.5, 62.4, 60.4, 58.3, 56.3, 54.2, 52.2, 50.1, 48.1];
/** Geomagnetic latitude from the dipole pole of 2025 (80.8 N, 72.8 W). */
function geomagneticLatitude(lat, lon) {
  const d = Math.PI / 180;
  const pole = { lat: 80.8 * d, lon: -72.8 * d };
  return (
    Math.asin(
      Math.sin(lat * d) * Math.sin(pole.lat) +
        Math.cos(lat * d) * Math.cos(pole.lat) * Math.cos(lon * d - pole.lon),
    ) / d
  );
}

const G_WORDS = ["none", "minor", "moderate", "strong", "severe", "extreme"];
/** NOAA counts in thirds: 4.67 ("5-") is a G1 storm already; only a full 9 is a G5. */
const gOfKp = (kp) =>
  kp >= 9 ? 5 : kp >= 7.6 ? 4 : kp >= 6.6 ? 3 : kp >= 5.6 ? 2 : kp >= 4.6 ? 1 : 0;
const R_EFFECT = "short radio fades on the sunlit side";
const S_EFFECT = "more radiation for satellites and polar flights";

function create(deps = {}) {
  const net = politely(deps.net || createNet({ ...deps, toolkit: "space" }), deps);
  const places = geo.createPlaces(net, deps);
  const hosts = { ...HOSTS, ...(deps.hosts || {}) };
  const now = () => (typeof deps.now === "function" ? deps.now() : Date.now());

  async function launches(input) {
    const zone = await geo.zoneOf(deps);
    const wanted = whole(input.count, 1, 20, 5);
    const search = clean(input.search, 60);
    const params = new URLSearchParams({ limit: "25", mode: "normal" });
    if (search) params.set("search", search);
    const res = await net.getJson(`${hosts.launches}?${params}`, { ttlMs: HOUR });
    if (!res.ok) return res;
    if (!Array.isArray(res.body && res.body.results))
      return { ok: false, error: "Launch Library sent an answer I cannot read." };
    const rows = res.body.results
      .map((row) => ({ row, at: Date.parse(row.net) }))
      // The list keeps a launch for a day after it flew.
      .filter(
        ({ row, at }) => Number.isFinite(at) && (at >= now() || row.status?.abbrev === "In Flight"),
      )
      .sort((a, b) => a.at - b.at)
      .map(({ row, at }) => {
        const [rocket, payload] = String(row.name || "").split("|");
        const pad = row.pad || {};
        return {
          name: clean(row.name, 160),
          rocket: clean(row.rocket?.configuration?.full_name || rocket, 100),
          mission: clean(row.mission?.name || payload, 120) || null,
          about: clean(row.mission?.description, 400) || null,
          orbit: clean(row.mission?.orbit?.name, 60) || null,
          agency: clean(row.launch_service_provider?.name, 100) || null,
          site:
            [clean(pad.name, 100), clean(pad.location?.name, 120)].filter(Boolean).join(", ") ||
            null,
          when: launchWhen(at, row.net_precision?.abbrev, zone),
          time: new Date(at).toISOString(),
          exact: ["SEC", "MIN"].includes(String(row.net_precision?.abbrev || "").toUpperCase()),
          status: clean(row.status?.name, 60) || null,
        };
      });
    const shown = rows.slice(0, wanted);
    return {
      ok: true,
      count: shown.length,
      ...(search ? { search } : {}),
      timeZone: zone,
      launches: shown,
      answer: shown.length
        ? `${lead(res)}Next ${shown.length === 1 ? "" : `${shown.length} `}${search ? `${search} ` : ""}${shown.length === 1 ? "launch" : "launches"}: ` +
          shown
            .map(
              (row) =>
                `${row.name}, ${row.when}${row.site ? `, from ${row.site}` : ""} (${row.status || "status unknown"})`,
            )
            .join("; ") +
          ". Launch times move often."
        : `${lead(res)}No upcoming launch is listed${search ? ` for "${search}"` : ""}.`,
      cached: Boolean(res.cached),
      ...old(res),
      attribution: "Launches: Launch Library 2 by The Space Devs (thespacedevs.com)",
    };
  }

  async function asteroids(input) {
    const zone = await geo.zoneOf(deps);
    const days = whole(input.days, 1, 60, 7);
    const limit = whole(input.limit, 1, 50, 10);
    const lunar = Math.min(50, Math.max(0.1, Number(input.maxLunar) || 10));
    const au = round((lunar * MOON_KM) / AU_KM, 6);
    const params = new URLSearchParams({
      "date-min": "now",
      "date-max": `+${days}`,
      "dist-max": String(au),
      sort: "dist",
      diameter: "true",
      fullname: "true",
    });
    const res = await net.getJson(`${hosts.asteroids}?${params}`, { ttlMs: 6 * HOUR });
    if (!res.ok) return res;
    const body = res.body || {};
    const version = String(body.signature?.version || "");
    const fields = Array.isArray(body.fields) ? body.fields : [];
    if (
      !version.startsWith("1.") ||
      (Number(body.count) > 0 &&
        !["des", "cd", "dist", "v_rel", "h"].every((name) => fields.includes(name)))
    )
      return {
        ok: false,
        error: `The asteroid service changed its format (version ${version || "unknown"}).`,
      };
    const rows = (Array.isArray(body.data) ? body.data : [])
      .map((cells) => {
        const row = Object.fromEntries(fields.map((name, i) => [name, cells[i]]));
        const at = Date.parse(`${String(row.cd).replace(/-/g, " ")} UTC`);
        const km = Number(row.dist) * AU_KM;
        const h = row.h == null ? NaN : Number(row.h);
        // No measured size: the brightness gives a range, for a bright (25%) to a dark (5%) surface.
        const metres = (albedo) => (1329 / Math.sqrt(albedo)) * 10 ** (-h / 5) * 1000;
        const measured = Number(row.diameter) > 0 ? round(Number(row.diameter) * 1000) : null;
        const range = Number.isFinite(h)
          ? [metres(0.25), metres(0.05)].map((n) => Math.max(1, round(n)))
          : null;
        return {
          name: clean(row.fullname || row.des, 60).replace(/^\((.*)\)$/, "$1"),
          when: Number.isFinite(at) ? whenText(at, zone) : clean(row.cd, 30),
          distanceKm: Math.round(km / 1000) * 1000,
          moonDistances: round(km / MOON_KM, km < MOON_KM ? 2 : 1),
          speedKmPerS: round(Number(row.v_rel), 1),
          sizeMetres: measured
            ? { measured }
            : range
              ? { from: range[0], to: range[1], estimated: true }
              : null,
          at,
        };
      })
      // A cached list may hold one that has passed since.
      .filter((row) => !Number.isFinite(row.at) || row.at >= now())
      .sort((a, b) => a.moonDistances - b.moonDistances);
    const size = (row) =>
      row.sizeMetres
        ? row.sizeMetres.measured
          ? `, ${row.sizeMetres.measured} m wide`
          : `, about ${row.sizeMetres.from} to ${row.sizeMetres.to} m wide (estimate)`
        : "";
    const shown = rows.slice(0, limit).map(({ at: _at, ...row }) => row);
    const scope = `within ${round(lunar, 1)} moon distances in the next ${count(days, "day")}`;
    return {
      ok: true,
      count: rows.length,
      days,
      maxLunar: lunar,
      timeZone: zone,
      asteroids: shown,
      answer: rows.length
        ? `${lead(res)}${count(rows.length, "known asteroid passes", "known asteroids pass")} ${scope}, closest first. ` +
          shown
            .slice(0, 5)
            .map(
              (row) =>
                `${row.name}: ${row.when}, ${row.distanceKm.toLocaleString("en-US")} km (${row.moonDistances} times the moon's distance)${size(row)}.`,
            )
            .join(" ") +
          " These are fly-bys, not impacts."
        : `${lead(res)}No known asteroid passes ${scope}.`,
      cached: Boolean(res.cached),
      ...old(res),
      attribution: "Close approaches: NASA/JPL Center for Near Earth Object Studies",
    };
  }

  async function solarWeather(input) {
    const zone = await geo.zoneOf(deps);
    const scales = await net.getJson(`${hosts.swpc}/noaa-scales.json`, { ttlMs: 10 * MINUTE });
    if (!scales.ok) return scales;
    const day = scales.body && scales.body["0"];
    if (!day || !day.G) return { ok: false, error: "NOAA sent an answer I cannot read." };
    const kpRes = await net.getJson(`${hosts.swpc}/noaa-planetary-k-index-forecast.json`, {
      ttlMs: 10 * MINUTE,
    });
    const rows = (kpRes.ok && Array.isArray(kpRes.body) ? kpRes.body : [])
      .map((row) => ({
        // Times are UTC without a zone.
        at: Date.parse(`${String(row.time_tag).replace(" ", "T").replace(/Z$/, "")}Z`),
        kp: Number(row.kp ?? row.Kp),
        observed: String(row.observed || ""),
      }))
      .filter((row) => Number.isFinite(row.at) && Number.isFinite(row.kp));
    // One row covers three hours.
    const seen = rows.filter((row) => row.observed !== "predicted" && row.at <= now());
    const latest = seen[seen.length - 1] || null;
    const ahead = rows.filter((row) => row.at + 3 * HOUR > now() && row.observed !== "observed");
    const peak = ahead.reduce((best, row) => (!best || row.kp > best.kp ? row : best), null);

    const level = (part) => {
      const n = Number(day[part]?.Scale);
      return Number.isFinite(n) ? n : 0;
    };
    const storm = level("G");
    const radio = level("R");
    const radiation = level("S");
    const next = ["1", "2", "3"]
      .map((key) => scales.body[key])
      .filter(Boolean)
      .map((row) => ({
        date: clean(row.DateStamp, 10),
        geomagneticStorm: Number(row.G?.Scale) || 0,
        radioBlackoutChance: row.R?.MinorProb == null ? null : Number(row.R.MinorProb),
        strongRadioBlackoutChance: row.R?.MajorProb == null ? null : Number(row.R.MajorProb),
        radiationStormChance: row.S?.Prob == null ? null : Number(row.S.Prob),
      }));

    let aurora = null;
    let spot = null;
    const said = clean(input.place, 120);
    if (said || (await places.home())) {
      spot = await places.spot(said);
      if (!spot.ok) {
        // The place was asked for: its failure is the answer. A home city that cannot be looked up is only left out.
        if (said) return spot;
        spot = null;
      }
    }
    const highest = Math.max(latest?.kp ?? 0, peak?.kp ?? 0);
    if (spot) {
      const latitude = Math.abs(geomagneticLatitude(spot.lat, spot.lon));
      const needed = AURORA_LATITUDE.findIndex((edge) => latitude >= edge);
      aurora = {
        place: spot.name,
        geomagneticLatitude: round(latitude, 1),
        kpNeeded: needed < 0 ? null : needed,
        possible: rows.length ? needed >= 0 && highest >= needed : null,
      };
      aurora.answer =
        aurora.possible == null
          ? `the Kp numbers did not come, so I cannot say for ${spot.name}`
          : needed < 0
            ? `not from ${spot.name}: it is too close to the equator even in an extreme storm`
            : aurora.possible
              ? `possible from ${spot.name} on a dark, clear night (needs Kp ${needed}, up to ${round(highest, 1)} seen or forecast)`
              : `unlikely from ${spot.name}: it needs Kp ${needed}, and up to ${round(highest, 1)} is seen or forecast`;
    }
    const effects = [radio ? R_EFFECT : "", radiation ? S_EFFECT : ""].filter(Boolean);
    const peakG = peak ? gOfKp(peak.kp) : 0;
    return {
      ok: true,
      geomagneticStorm: { level: storm, words: G_WORDS[storm] || clean(day.G.Text, 20) },
      radioBlackout: { level: radio, words: clean(day.R?.Text, 20) || "none" },
      radiationStorm: { level: radiation, words: clean(day.S?.Text, 20) || "none" },
      kp: latest ? { value: latest.kp, when: whenText(latest.at, zone) } : null,
      kpPeak: peak ? { value: peak.kp, when: whenText(peak.at, zone), stormLevel: peakG } : null,
      nextDays: next,
      ...(aurora ? { aurora } : {}),
      timeZone: zone,
      answer:
        lead(scales) +
        (storm || radio || radiation
          ? `Space weather now: geomagnetic storm G${storm} (${G_WORDS[storm] || "unknown"}), radio blackout R${radio}, radiation storm S${radiation}.`
          : "Space weather is quiet: no geomagnetic storm, radio blackout or radiation storm.") +
        (effects.length ? ` Effects: ${effects.join("; ")}.` : "") +
        (latest ? ` Kp index ${round(latest.kp, 1)} of 9.` : "") +
        (peak
          ? ` Highest forecast in the next days: Kp ${round(peak.kp, 1)} around ${whenText(peak.at, zone)}${peakG ? ` (a G${peakG}, ${G_WORDS[peakG]} storm)` : " (no storm)"}.`
          : "") +
        (aurora ? ` Aurora: ${aurora.answer}.` : ""),
      cached: Boolean(scales.cached),
      ...old(scales, kpRes),
      attribution:
        "Space weather: NOAA Space Weather Prediction Center" +
        (spot && !spot.typed ? `. ${geo.OSM}` : ""),
    };
  }

  async function moonPhase(input) {
    const zone = await geo.zoneOf(deps);
    const said = clean(input.date, 10);
    let at = now();
    let from = at;
    if (said) {
      at = /^\d{4}-\d{2}-\d{2}$/.test(said) ? Date.parse(`${said}T21:00:00Z`) : NaN;
      if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== said)
        return { ok: false, error: "Give the date as YYYY-MM-DD." };
      const year = Number(said.slice(0, 4));
      if (year < 1900 || year > 2100)
        return { ok: false, error: "The moon is worked out for 1900 to 2100." };
      // Nine in the evening of that day where the owner is.
      const local = geo.localParts(at, zone);
      at -= Date.parse(`${local.date}T${local.time}:00Z`) - at;
      // A phase that falls on that very day belongs to the answer, so the count starts at its midnight.
      from = at - 21 * HOUR;
    }
    const phase = moon.phaseAt(at);
    const events = [
      ["new moon", 0],
      ["first quarter", 90],
      ["full moon", 180],
      ["last quarter", 270],
    ]
      .map(([name, angle]) => ({ name, at: moon.nextPhase(angle, from) }))
      .sort((a, b) => a.at - b.at)
      .map((event) => ({
        name: event.name,
        when: whenText(event.at, zone),
        date: geo.localParts(event.at, zone).date,
        inDays: Math.round(
          (Date.parse(geo.localParts(event.at, zone).date) -
            Date.parse(geo.localParts(at, zone).date)) /
            DAY,
        ),
      }));
    const next = (name) => events.find((event) => event.name === name);
    const turning = /^(?:new|full) /.test(phase.name)
      ? ""
      : phase.waxing
        ? "growing, "
        : "shrinking, ";
    const since = said ? " from that day on" : "";
    return {
      ok: true,
      date: geo.localParts(at, zone).date,
      ...phase,
      next: events,
      timeZone: zone,
      answer:
        `${said ? `On ${geo.localParts(at, zone).day}` : "Now"} the moon is a ${phase.name} (${phase.nameHi}), ${phase.illuminatedPercent}% lit, ` +
        `${turning}in ${phase.paksha} paksha. ` +
        `Next full moon (Purnima)${since}: ${next("full moon").when}. Next new moon (Amavasya)${since}: ${next("new moon").when}.`,
      notice:
        "Worked out on this PC, exact to a few minutes. A panchang may put a fast or festival on the day before or after, because it counts the tithi at sunrise or moonrise.",
    };
  }

  return { launches, asteroids, solar_weather: solarWeather, moon_phase: moonPhase };
}

module.exports = { create, HOSTS, launchWhen, geomagneticLatitude };
