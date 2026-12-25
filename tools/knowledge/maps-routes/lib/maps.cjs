// FRIDAY · tools/knowledge/maps-routes · lib/maps
//
// OpenStreetMap on request: find an address or a PIN code (Nominatim), an address for coordinates, a route with its
// distance, time and turns by car, motorbike, bicycle or on foot (the FOSSGIS routing server), the straight-line
// distance, and the same place or route opened in the browser. A route starts at the owner's home city when no start is
// said. Both servers map a point to the nearest road however far it is, so a far-off point is refused, never routed.
const { createNet } = require("../../knowledge/lib/net.cjs");
const { politely, MINUTE } = require("../../knowledge/lib/polite.cjs");
const geo = require("../../knowledge/lib/geo.cjs");

const HOSTS = Object.freeze({
  routing: "https://routing.openstreetmap.de",
  site: "https://www.openstreetmap.org",
});
const ROUTE_TTL = 24 * 60 * MINUTE;
const ROUTE_ATTRIBUTION = `${geo.OSM}. Routes: OSRM, server by FOSSGIS e.V. (routing.openstreetmap.de)`;
const { clean, round, kmText } = geo;

/** `path` is the server's own road network; the profile word after it is what the FOSSGIS server expects. */
const MODES = Object.freeze({
  car: { path: "routed-car", profile: "driving", words: "by car", engine: "fossgis_osrm_car" },
  motorbike: {
    path: "routed-car",
    profile: "driving",
    words: "by motorbike",
    engine: "fossgis_osrm_car",
    note: "The motorbike route uses car roads and car times.",
  },
  bicycle: {
    path: "routed-bike",
    profile: "bike",
    words: "by bicycle",
    engine: "fossgis_osrm_bike",
  },
  foot: { path: "routed-foot", profile: "foot", words: "on foot", engine: "fossgis_osrm_foot" },
});
/** How far the nearest road may be from the asked point before a route would be a different trip. */
const SNAP_LIMIT_M = 5000;
/** Beyond this straight line a comparison does not ask for the slow ways. */
const COMPARE_LIMIT_KM = { bicycle: 300, foot: 100 };
const MAX_STEPS = 60;

function timeText(seconds) {
  const minutes = Math.max(1, Math.round(Number(seconds) / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours} h${rest ? ` ${rest} min` : ""}`;
}

const nth = (n) => {
  const tail = n % 100 > 10 && n % 100 < 14 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th";
  return `${n}${tail}`;
};

/** One turn of the route in words, from OSRM's maneuver. */
function stepText(step) {
  const m = step.maneuver || {};
  const road = clean(step.name || step.ref || "", 100);
  const turn = String(m.modifier || "").replace("uturn", "U-turn");
  const onto = road ? ` onto ${road}` : "";
  const on = road ? ` on ${road}` : "";
  if (m.type === "depart") return `Start${on}`;
  if (m.type === "arrive")
    return `Arrive${/left|right/.test(turn) ? `, the place is on the ${turn.replace("slight ", "").replace("sharp ", "")}` : ""}`;
  if (m.type === "roundabout" || m.type === "rotary")
    return `At the roundabout take the ${m.exit ? `${nth(m.exit)} exit` : "exit"}${onto}`;
  if (turn === "U-turn") return `Make a U-turn${on}`;
  if (m.type === "merge") return `Merge${onto}`;
  if (m.type === "on ramp") return `Take the ramp${onto}`;
  if (m.type === "off ramp") return `Take the exit${onto}`;
  if (m.type === "fork")
    return `Keep ${turn.replace("slight ", "").replace("sharp ", "") || "on"}${onto}`;
  if (!turn || turn === "straight" || m.type === "new name") return `Continue${on || " straight"}`;
  return `Turn ${turn}${onto}`;
}

/** The turns of all legs, with the pieces that change nothing (leaving a roundabout, the same road again) joined. */
function turnsOf(route) {
  const out = [];
  for (const leg of route.legs || [])
    for (const step of leg.steps || []) {
      const type = step.maneuver?.type || "";
      const text = stepText(step);
      const last = out[out.length - 1];
      const joins = last && (/^exit /.test(type) || (text === last.text && /^Continue/.test(text)));
      if (joins) last.metres += Number(step.distance) || 0;
      else out.push({ text, metres: Number(step.distance) || 0 });
    }
  return out;
}

/** The two or three roads that carry most of the way. */
function mainRoads(route) {
  const lengths = new Map();
  for (const leg of route.legs || [])
    for (const step of leg.steps || []) {
      const road = clean(String(step.ref || "").split(";")[0] || step.name || "", 60);
      if (road) lengths.set(road, (lengths.get(road) || 0) + (Number(step.distance) || 0));
    }
  return [...lengths]
    .filter(([, metres]) => metres >= route.distance * 0.1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([road]) => road);
}

function create(deps = {}) {
  const net = politely(deps.net || createNet({ ...deps, toolkit: "maps-routes" }), deps);
  const places = geo.createPlaces(net, deps);
  const hosts = { ...HOSTS, ...(deps.hosts || {}) };

  const placeUrl = (spot) =>
    `${hosts.site}/?mlat=${round(spot.lat, 6)}&mlon=${round(spot.lon, 6)}#map=16/${round(spot.lat, 5)}/${round(spot.lon, 5)}`;
  const routeUrl = (from, to, mode) =>
    `${hosts.site}/directions?engine=${MODES[mode].engine}&route=${[from.lat, from.lon].map((n) => round(n, 6)).join("%2C")}%3B${[to.lat, to.lon].map((n) => round(n, 6)).join("%2C")}`;
  const pub = (row) => {
    const { ok: _ok, names: _names, ...rest } = row;
    return { ...rest, url: placeUrl(row) };
  };
  const old = (...answers) =>
    answers.some((res) => res && res.stale)
      ? { stale: true, note: "The network is down; this is the last answer I had." }
      : {};

  async function find(input) {
    const near = clean(input.near, 120);
    const said = clean(input.query, 200);
    if (!said) return { ok: false, error: "Name the place, address or PIN code to find." };
    const typed = geo.coordsIn(said);
    if (typed) return reverse(typed);
    const res = await places.search(near ? `${said}, ${near}` : said, {
      country: String(input.country || "").toLowerCase(),
      limit: Math.max(1, Math.min(10, Math.round(Number(input.limit) || 5))),
    });
    if (!res.ok) return res;
    const rows = res.places.map(pub);
    const spoken = (row) => `${row.label} (${round(row.lat, 5)}, ${round(row.lon, 5)})`;
    return {
      ok: true,
      query: said,
      count: rows.length,
      places: rows,
      answer: rows.length
        ? `${spoken(rows[0])}.${
            rows.length > 1
              ? ` Also: ${rows
                  .slice(1, 4)
                  .map((row) => row.label)
                  .join("; ")}.`
              : ""
          }`
        : `OpenStreetMap has nothing for "${said}"${near ? ` near ${near}` : ""}. Try fewer words, the area and city, or the PIN code.`,
      cached: res.cached,
      ...old(res),
      attribution: geo.OSM,
    };
  }

  async function reverse(input) {
    const lat = Number(input.lat);
    const lon = Number(input.lon);
    if (!geo.validSpot(lat, lon))
      return { ok: false, error: "Give the latitude (-90 to 90) and longitude (-180 to 180)." };
    const res = await places.reverse(lat, lon);
    if (!res.ok) return res;
    if (!res.place)
      return {
        ok: true,
        lat,
        lon,
        place: null,
        answer: `OpenStreetMap has no address at ${round(lat, 5)}, ${round(lon, 5)}; it may be at sea or unmapped.`,
        cached: res.cached,
        attribution: geo.OSM,
      };
    const away = geo.haversineKm({ lat, lon }, res.place);
    return {
      ok: true,
      lat,
      lon,
      place: pub(res.place),
      distanceKm: round(away, 2),
      answer: `${res.place.label}${away >= 0.1 ? ` (the nearest mapped address, ${kmText(away)} away)` : ""}.`,
      cached: res.cached,
      ...old(res),
      attribution: geo.OSM,
    };
  }

  async function ends(input) {
    if (!clean(input.to, 200)) return { ok: false, error: "Where to? Name the destination." };
    const from = await places.spot(input.from, { what: "starting place" });
    if (!from.ok) return from;
    const to = await places.spot(input.to, { what: "destination" });
    if (!to.ok) return to;
    return { ok: true, from, to, straightKm: geo.haversineKm(from, to) };
  }

  /** One route, or an honest reason there is none. */
  async function drive(from, to, mode, steps) {
    const way = MODES[mode];
    const point = (spot) => `${round(spot.lon, 6)},${round(spot.lat, 6)}`;
    const res = await net.getJson(
      `${hosts.routing}/${way.path}/route/v1/${way.profile}/${point(from)};${point(to)}?overview=false&steps=${steps}`,
      { ttlMs: ROUTE_TTL, remember: false, maxBytes: 8 * 1024 * 1024, timeoutMs: 25_000 },
    );
    if (!res.ok)
      return res.status === 400
        ? {
            ok: false,
            noRoute: true,
            error: `There is no route ${way.words} from ${from.name} to ${to.name}.`,
          }
        : res;
    const route = res.body && res.body.code === "Ok" && res.body.routes && res.body.routes[0];
    if (!route)
      return {
        ok: false,
        noRoute: true,
        error: `There is no route ${way.words} from ${from.name} to ${to.name}.`,
      };
    const off = (res.body.waypoints || []).map((point_) => Number(point_.distance) || 0);
    const far = off.findIndex((metres) => metres > SNAP_LIMIT_M);
    if (far >= 0)
      return {
        ok: false,
        noRoute: true,
        error: `No road is mapped near ${far ? to.name : from.name}: the nearest is ${kmText(off[far] / 1000)} away, so I cannot give a true route ${way.words}.`,
      };
    return { ok: true, route, res };
  }

  const placeOf = (spot) => ({ name: spot.name, label: spot.label, lat: spot.lat, lon: spot.lon });

  async function route(input) {
    const mode = MODES[input.mode] ? input.mode : "car";
    const trip = await ends(input);
    if (!trip.ok) return trip;
    const got = await drive(trip.from, trip.to, mode, true);
    if (!got.ok) return got;
    const km = got.route.distance / 1000;
    const turns = turnsOf(got.route);
    const via = mainRoads(got.route);
    return {
      ok: true,
      mode,
      from: placeOf(trip.from),
      to: placeOf(trip.to),
      distanceKm: round(km, 1),
      durationMinutes: Math.max(1, Math.round(got.route.duration / 60)),
      straightKm: round(trip.straightKm, 1),
      via,
      steps: turns
        .slice(0, MAX_STEPS)
        .map((turn) => (turn.metres ? `${turn.text} (${kmText(turn.metres / 1000)})` : turn.text)),
      ...(turns.length > MAX_STEPS ? { stepsLeftOut: turns.length - MAX_STEPS } : {}),
      url: routeUrl(trip.from, trip.to, mode),
      answer:
        `${trip.from.name} to ${trip.to.name} ${MODES[mode].words}: ${kmText(km)}, about ${timeText(got.route.duration)} without traffic` +
        `${via.length ? `, mostly on ${via.join(", ")}` : ""}.${MODES[mode].note ? ` ${MODES[mode].note}` : ""}`,
      cached: Boolean(got.res.cached),
      ...old(trip.from, trip.to, got.res),
      notice: "Times assume free roads: there is no live traffic, closure or toll information.",
      attribution: ROUTE_ATTRIBUTION,
    };
  }

  async function travelCompare(input) {
    const trip = await ends(input);
    if (!trip.ok) return trip;
    const ways = [];
    const stale = [];
    for (const mode of ["car", "bicycle", "foot"]) {
      const limit = COMPARE_LIMIT_KM[mode];
      if (limit && trip.straightKm > limit) {
        ways.push({ mode, skipped: true, reason: `more than ${limit} km` });
        continue;
      }
      const got = await drive(trip.from, trip.to, mode, false);
      if (!got.ok) {
        // A service that is down is one failure, not three.
        if (!got.noRoute) return got;
        ways.push({ mode, skipped: true, reason: got.error });
        continue;
      }
      stale.push(got.res);
      ways.push({
        mode,
        distanceKm: round(got.route.distance / 1000, 1),
        durationMinutes: Math.max(1, Math.round(got.route.duration / 60)),
        words: `${kmText(got.route.distance / 1000)}, about ${timeText(got.route.duration)}`,
      });
    }
    const real = ways.filter((way) => !way.skipped);
    if (!real.length) return { ok: false, error: ways[0].reason };
    const left = ways.filter((way) => way.skipped).map((way) => MODES[way.mode].words);
    return {
      ok: true,
      from: placeOf(trip.from),
      to: placeOf(trip.to),
      straightKm: round(trip.straightKm, 1),
      ways,
      answer:
        `${trip.from.name} to ${trip.to.name}: ` +
        real.map((way) => `${MODES[way.mode].words} ${way.words}`).join("; ") +
        `. Straight line ${kmText(trip.straightKm)}.${left.length ? ` Not given: ${left.join(" and ")}.` : ""} Times are without traffic.`,
      cached: stale.every((res) => res.cached),
      ...old(trip.from, trip.to, ...stale),
      notice: "Times assume free roads: there is no live traffic, closure or toll information.",
      attribution: ROUTE_ATTRIBUTION,
    };
  }

  async function distanceStraight(input) {
    const trip = await ends(input);
    if (!trip.ok) return trip;
    const way = geo.bearing(trip.from, trip.to);
    const looked = !(trip.from.typed && trip.to.typed);
    return {
      ok: true,
      from: placeOf(trip.from),
      to: placeOf(trip.to),
      distanceKm: round(trip.straightKm, trip.straightKm < 20 ? 2 : 1),
      distanceMiles: round(trip.straightKm / 1.609344, 1),
      direction: way.words,
      bearing: way.degrees,
      answer: `${trip.to.name} is ${kmText(trip.straightKm)} ${way.words} of ${trip.from.name} in a straight line; the road is longer.`,
      ...old(trip.from, trip.to),
      ...(looked ? { attribution: geo.OSM } : {}),
    };
  }

  async function openMap(input) {
    const wantsRoute = Boolean(clean(input.to, 200));
    const place = clean(input.place, 200);
    if (!wantsRoute && !place)
      return { ok: false, error: "Name the place to show, or where the route goes." };
    if (input.probe) return { ok: true, probe: true, would: "open_map" };
    let url;
    let what;
    if (wantsRoute) {
      const mode = MODES[input.mode] ? input.mode : "car";
      const trip = await ends(input);
      if (!trip.ok) return trip;
      url = routeUrl(trip.from, trip.to, mode);
      what = `the route from ${trip.from.name} to ${trip.to.name} ${MODES[mode].words}`;
    } else {
      const spot = await places.spot(place);
      if (!spot.ok) return spot;
      url = placeUrl(spot);
      what = spot.label;
    }
    let open = deps.openExternal;
    if (typeof open !== "function") {
      try {
        const electron = require("electron");
        if (electron && electron.shell && typeof electron.shell.openExternal === "function")
          open = (target) => electron.shell.openExternal(target);
      } catch {
        open = null;
      }
    }
    if (typeof open !== "function")
      return { ok: false, url, error: "The map can only be opened from the FRIDAY desktop app." };
    await open(url);
    return {
      ok: true,
      opened: true,
      url,
      answer: `Opened ${what} on openstreetmap.org in your browser.`,
    };
  }

  return {
    find,
    reverse,
    route,
    distance_straight: distanceStraight,
    travel_compare: travelCompare,
    open_map: openMap,
  };
}

module.exports = { create, HOSTS, MODES, stepText, timeText };
