// FRIDAY · tools/knowledge/weather · lib/weather
//
// Weather from Open-Meteo (no key, CC BY 4.0): the place by name through Open-Meteo's geocoding, the forecast and
// the air quality by coordinates. Every answer carries the attribution and a plain sentence; answers are cached for
// 15 minutes (places for 30 days), and a stale cache answers "cached" when the network is down.
const { describe, WET } = require("./wmo.cjs");
const { createNet } = require("../../knowledge/lib/net.cjs");

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const GEOCODE = "https://geocoding-api.open-meteo.com/v1/search";
const AIR = "https://air-quality-api.open-meteo.com/v1/air-quality";
const ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)";
const TTL = 15 * 60 * 1000;
const PLACE_TTL = 30 * 24 * 60 * 60 * 1000;

const round = (n, places = 0) => {
  const f = 10 ** places;
  return Math.round(Number(n) * f) / f;
};

function unitsOf(input) {
  const imperial = String(input.units || "metric") === "imperial";
  return {
    imperial,
    query: imperial
      ? "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch"
      : "",
    t: imperial ? "°F" : "°C",
    wind: imperial ? "mph" : "km/h",
    rain: imperial ? "in" : "mm",
  };
}

const placeLabel = (row) =>
  [row.name, row.admin1 && row.admin1 !== row.name ? row.admin1 : null, row.country]
    .filter(Boolean)
    .join(", ");

function create(deps = {}) {
  const net = deps.net || createNet({ ...deps, toolkit: "weather" });

  async function geocode(name, count = 5) {
    const text = String(name || "").trim();
    if (!text) return { ok: false, error: "Name the place to look up." };
    // A place written in Hindi is found only when the service is asked in Hindi.
    const lang = /[\u0900-\u097f]/.test(text) ? "hi" : "en";
    const url = `${GEOCODE}?name=${encodeURIComponent(text)}&count=${Math.max(1, Math.min(10, Number(count) || 5))}&language=${lang}&format=json`;
    const res = await net.getJson(url, { ttlMs: PLACE_TTL });
    if (!res.ok) return res;
    const rows = Array.isArray(res.body && res.body.results) ? res.body.results : [];
    const places = rows.map((row) => ({
      name: row.name,
      label: placeLabel(row),
      country: row.country || null,
      region: row.admin1 || null,
      lat: row.latitude,
      lon: row.longitude,
      timezone: row.timezone || null,
      population: row.population || null,
    }));
    return {
      ok: true,
      places,
      answer: places.length
        ? places
            .map(
              (p) =>
                `${p.label} (${Math.round(p.lat * 1000) / 1000}, ${Math.round(p.lon * 1000) / 1000})`,
            )
            .join("; ")
        : `No place called "${text}" found.`,
      cached: Boolean(res.cached),
      attribution: ATTRIBUTION,
    };
  }

  /** The coordinates to ask for: lat/lon given, a place by name, or the owner's home city from Settings. */
  async function locate(input) {
    if (Number.isFinite(input.lat) && Number.isFinite(input.lon))
      return {
        ok: true,
        lat: input.lat,
        lon: input.lon,
        label: `${round(input.lat, 3)}, ${round(input.lon, 3)}`,
      };
    let place = String(input.place || "").trim();
    if (!place && deps.settings && typeof deps.settings.get === "function") {
      try {
        place = String((await deps.settings.get("homeCity")) || "").trim();
      } catch {
        place = "";
      }
    }
    if (!place)
      return {
        ok: false,
        needsPlace: true,
        error:
          "Which place? Name a city, or set your home city in Tools, Weather, Details so I can use it by default.",
      };
    const found = await geocode(place, 1);
    if (!found.ok) return found;
    if (!found.places.length)
      return { ok: false, error: `I could not find a place called "${place}".` };
    const top = found.places[0];
    return { ok: true, lat: top.lat, lon: top.lon, label: top.label, timezone: top.timezone };
  }

  async function forecastFor(spot, query, units) {
    const url =
      `${FORECAST}?latitude=${spot.lat}&longitude=${spot.lon}&timezone=auto${units.query}` + query;
    return net.getJson(url, { ttlMs: TTL });
  }

  const wrap = (spot, res, extra) => ({
    ok: true,
    place: spot.label,
    lat: spot.lat,
    lon: spot.lon,
    ...extra,
    cached: Boolean(res.cached),
    ...(res.stale
      ? { stale: true, note: "The network is down; this is the last answer I had." }
      : {}),
    attribution: ATTRIBUTION,
  });

  async function current(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const units = unitsOf(input);
    const res = await forecastFor(
      spot,
      "&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,is_day",
      units,
    );
    if (!res.ok) return res;
    const c = (res.body && res.body.current) || {};
    const words = describe(c.weather_code);
    const answer =
      `${spot.label}: ${round(c.temperature_2m)}${units.t}, ${words.en} (${words.hi}), feels like ` +
      `${round(c.apparent_temperature)}${units.t}, humidity ${round(c.relative_humidity_2m)}%, wind ` +
      `${round(c.wind_speed_10m)} ${units.wind}.`;
    return wrap(spot, res, {
      time: c.time || null,
      temperature: c.temperature_2m,
      feelsLike: c.apparent_temperature,
      humidity: c.relative_humidity_2m,
      windSpeed: c.wind_speed_10m,
      precipitation: c.precipitation,
      condition: words.en,
      conditionHi: words.hi,
      units: { temperature: units.t, wind: units.wind, precipitation: units.rain },
      answer,
    });
  }

  async function forecast(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const units = unitsOf(input);
    const days = Math.max(1, Math.min(16, Number(input.days) || 3));
    const res = await forecastFor(
      spot,
      `&forecast_days=${days}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max`,
      units,
    );
    if (!res.ok) return res;
    const d = (res.body && res.body.daily) || {};
    const rows = (d.time || []).map((date, i) => {
      const words = describe(d.weather_code?.[i]);
      return {
        date,
        condition: words.en,
        conditionHi: words.hi,
        max: d.temperature_2m_max?.[i],
        min: d.temperature_2m_min?.[i],
        rainChance: d.precipitation_probability_max?.[i] ?? null,
        rain: d.precipitation_sum?.[i] ?? null,
        windMax: d.wind_speed_10m_max?.[i] ?? null,
      };
    });
    const answer = rows
      .map(
        (r) =>
          `${r.date}: ${r.condition}, ${round(r.min)}–${round(r.max)}${units.t}` +
          (r.rainChance != null ? `, rain chance ${r.rainChance}%` : ""),
      )
      .join("; ");
    return wrap(spot, res, { days: rows, answer: `${spot.label}. ${answer}.` });
  }

  async function hourly(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const units = unitsOf(input);
    const hours = Math.max(1, Math.min(48, Number(input.hours) || 12));
    const res = await forecastFor(
      spot,
      `&forecast_days=3&current=temperature_2m&hourly=temperature_2m,precipitation_probability,weather_code`,
      units,
    );
    if (!res.ok) return res;
    const h = (res.body && res.body.hourly) || {};
    const nowText = String((res.body && res.body.current && res.body.current.time) || "").slice(
      0,
      13,
    );
    const times = h.time || [];
    let start = times.findIndex((t) => String(t).slice(0, 13) >= nowText);
    if (start < 0) start = 0;
    const rows = times.slice(start, start + hours).map((time, k) => {
      const i = start + k;
      const words = describe(h.weather_code?.[i]);
      return {
        time,
        temperature: h.temperature_2m?.[i],
        rainChance: h.precipitation_probability?.[i] ?? null,
        condition: words.en,
      };
    });
    const answer = rows
      .slice(0, 6)
      .map(
        (r) => `${String(r.time).slice(11, 16)} ${round(r.temperature)}${units.t} ${r.condition}`,
      )
      .join(", ");
    return wrap(spot, res, { hours: rows, answer: `${spot.label}, next hours: ${answer}.` });
  }

  async function rainCheck(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const units = unitsOf(input);
    const when = String(input.when || "today") === "tomorrow" ? "tomorrow" : "today";
    const res = await forecastFor(
      spot,
      "&forecast_days=2&daily=weather_code,precipitation_probability_max,precipitation_sum",
      units,
    );
    if (!res.ok) return res;
    const d = (res.body && res.body.daily) || {};
    const i = when === "tomorrow" ? 1 : 0;
    if (!d.time || d.time[i] == null)
      return { ok: false, error: "The forecast did not include that day." };
    const chance = d.precipitation_probability_max?.[i];
    const amount = d.precipitation_sum?.[i];
    const code = d.weather_code?.[i];
    const words = describe(code);
    const wetCode = WET.has(Number(code));
    let verdict;
    if (chance == null) verdict = wetCode || Number(amount) > 0 ? "likely" : "unlikely";
    else if (chance >= 50) verdict = "likely";
    else if (chance >= 20 || (wetCode && Number(amount) > 0)) verdict = "possible";
    else verdict = "unlikely";
    const amountText = Number(amount) > 0 ? `, about ${round(amount, 1)} ${units.rain}` : "";
    const chanceText =
      chance != null
        ? ` (${chance}% chance${amountText})`
        : amountText
          ? ` (${amountText.slice(2)})`
          : "";
    const lead =
      verdict === "likely"
        ? "Yes, rain is likely"
        : verdict === "possible"
          ? "Maybe: rain is possible"
          : "No, rain is unlikely";
    return wrap(spot, res, {
      when,
      date: d.time[i],
      rain: verdict !== "unlikely",
      verdict,
      chance: chance ?? null,
      amount: amount ?? null,
      condition: words.en,
      conditionHi: words.hi,
      answer: `${lead} in ${spot.label} ${when}${chanceText}; ${words.en}.`,
    });
  }

  const AQI_BANDS = [
    [50, "good"],
    [100, "moderate"],
    [150, "unhealthy for sensitive groups"],
    [200, "unhealthy"],
    [300, "very unhealthy"],
    [Infinity, "hazardous"],
  ];

  async function airQuality(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const url =
      `${AIR}?latitude=${spot.lat}&longitude=${spot.lon}&timezone=auto` +
      "&current=us_aqi,european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide";
    const res = await net.getJson(url, { ttlMs: TTL });
    if (!res.ok) return res;
    const c = (res.body && res.body.current) || {};
    const band = c.us_aqi == null ? "unknown" : AQI_BANDS.find(([top]) => c.us_aqi <= top)[1];
    return wrap(spot, res, {
      time: c.time || null,
      usAqi: c.us_aqi ?? null,
      europeanAqi: c.european_aqi ?? null,
      pm2_5: c.pm2_5 ?? null,
      pm10: c.pm10 ?? null,
      ozone: c.ozone ?? null,
      no2: c.nitrogen_dioxide ?? null,
      band,
      answer:
        `${spot.label}: air quality index ${c.us_aqi ?? "unknown"} (US scale, ${band}); ` +
        `PM2.5 ${c.pm2_5 ?? "?"} µg/m³, PM10 ${c.pm10 ?? "?"} µg/m³.`,
    });
  }

  async function sun(input) {
    const spot = await locate(input);
    if (!spot.ok) return spot;
    const date = String(input.date || "").trim();
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
      return { ok: false, error: "Give the date as YYYY-MM-DD." };
    const range = date ? `&start_date=${date}&end_date=${date}` : "&forecast_days=1";
    const res = await forecastFor(
      spot,
      `${range}&daily=sunrise,sunset,daylight_duration,uv_index_max`,
      unitsOf({}),
    );
    if (!res.ok) return res;
    const d = (res.body && res.body.daily) || {};
    if (!d.time || !d.time.length) return { ok: false, error: "No sun times for that date." };
    const seconds = Number(d.daylight_duration?.[0]) || 0;
    const daylight = `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
    const rise = String(d.sunrise?.[0] || "").slice(11, 16);
    const set = String(d.sunset?.[0] || "").slice(11, 16);
    return wrap(spot, res, {
      date: d.time[0],
      sunrise: d.sunrise?.[0] || null,
      sunset: d.sunset?.[0] || null,
      daylight,
      uvIndexMax: d.uv_index_max?.[0] ?? null,
      answer: `${spot.label} on ${d.time[0]}: sunrise ${rise}, sunset ${set}, ${daylight} of daylight (local time).`,
    });
  }

  /** The owner's unit choice from Settings (metric or imperial) when the request names none. */
  const withUnits =
    (fn) =>
    async (input = {}) => {
      if (input.units || !deps.settings || typeof deps.settings.get !== "function")
        return fn(input);
      let units = null;
      try {
        units = await deps.settings.get("units");
      } catch {
        units = null;
      }
      return fn(units === "imperial" || units === "metric" ? { ...input, units } : input);
    };

  return {
    current: withUnits(current),
    forecast: withUnits(forecast),
    hourly: withUnits(hourly),
    rain_check: withUnits(rainCheck),
    air_quality: airQuality,
    sun,
    geocode: (input) => geocode(input.name, input.count),
  };
}

module.exports = { create, ATTRIBUTION, TTL, FORECAST, GEOCODE, AIR };
