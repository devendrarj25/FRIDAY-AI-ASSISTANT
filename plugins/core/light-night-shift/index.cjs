// FRIDAY · Light & Night Shift
//
// Dark mode and a dimmer screen after sunset, light mode in the morning. Sunrise and sunset are worked out on this PC
// from the owner's city, so it needs no internet. It acts once at each change of the day: what he sets by hand in
// between stays until the next one.

const EMPTY = { last: "", pausedUntil: 0, error: "" };
const DAY = 86_400_000;
const SET = "tools/system/windows-settings";

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

/** Latitude and longitude of the cities by name; any other place is given as “26.9, 75.8”. */
const CITIES = {
  jaipur: [26.91, 75.79],
  delhi: [28.61, 77.21],
  "new delhi": [28.61, 77.21],
  mumbai: [19.08, 72.88],
  bengaluru: [12.97, 77.59],
  bangalore: [12.97, 77.59],
  hyderabad: [17.39, 78.49],
  chennai: [13.08, 80.27],
  kolkata: [22.57, 88.36],
  pune: [18.52, 73.86],
  ahmedabad: [23.02, 72.57],
  surat: [21.17, 72.83],
  lucknow: [26.85, 80.95],
  kanpur: [26.45, 80.33],
  nagpur: [21.15, 79.09],
  indore: [22.72, 75.86],
  bhopal: [23.26, 77.41],
  patna: [25.59, 85.14],
  ranchi: [23.34, 85.31],
  raipur: [21.25, 81.63],
  chandigarh: [30.73, 76.78],
  ludhiana: [30.9, 75.86],
  amritsar: [31.63, 74.87],
  jammu: [32.73, 74.86],
  srinagar: [34.08, 74.8],
  dehradun: [30.32, 78.03],
  shimla: [31.1, 77.17],
  agra: [27.18, 78.01],
  varanasi: [25.32, 82.97],
  prayagraj: [25.44, 81.85],
  noida: [28.54, 77.39],
  gurugram: [28.46, 77.03],
  ghaziabad: [28.67, 77.45],
  faridabad: [28.41, 77.31],
  jodhpur: [26.24, 73.02],
  udaipur: [24.59, 73.71],
  kota: [25.18, 75.83],
  ajmer: [26.45, 74.64],
  bikaner: [28.02, 73.31],
  alwar: [27.55, 76.63],
  "sawai madhopur": [26.02, 76.35],
  dausa: [26.89, 76.34],
  karauli: [26.5, 77.02],
  bharatpur: [27.22, 77.49],
  sikar: [27.61, 75.14],
  gwalior: [26.22, 78.18],
  jabalpur: [23.18, 79.99],
  vadodara: [22.31, 73.18],
  rajkot: [22.3, 70.8],
  nashik: [20.0, 73.79],
  goa: [15.49, 73.83],
  kochi: [9.93, 76.27],
  thiruvananthapuram: [8.52, 76.94],
  kozhikode: [11.26, 75.78],
  coimbatore: [11.02, 76.96],
  madurai: [9.93, 78.12],
  visakhapatnam: [17.69, 83.22],
  vijayawada: [16.51, 80.65],
  mysuru: [12.3, 76.64],
  mangaluru: [12.91, 74.86],
  bhubaneswar: [20.3, 85.82],
  guwahati: [26.14, 91.74],
  imphal: [24.82, 93.94],
  shillong: [25.57, 91.88],
  agartala: [23.83, 91.28],
};
function placeOf(text) {
  const said = String(text || "")
    .trim()
    .toLowerCase();
  const pair = /^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(said);
  if (pair && Math.abs(+pair[1]) <= 90 && Math.abs(+pair[2]) <= 180) return [+pair[1], +pair[2]];
  return Object.hasOwn(CITIES, said) ? CITIES[said] : null;
}

/** Sunrise and sunset of the day `at` lies in, by the sunrise equation; good to about two minutes. Null in polar days. */
function sun(at, [lat, lon]) {
  const rad = Math.PI / 180;
  const local = new Date(at);
  const noon = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), 12);
  const n = Math.round(noon / DAY - 10957.5) + 0.0008;
  const mean = n - lon / 360;
  const M = (357.5291 + 0.98560028 * mean) % 360;
  const C =
    1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 282.9372) % 360;
  const transit = mean + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const decl = Math.asin(Math.sin(L * rad) * Math.sin(23.4397 * rad));
  const cos =
    (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) /
    (Math.cos(lat * rad) * Math.cos(decl));
  if (Math.abs(cos) > 1) return null;
  const half = Math.acos(cos) / rad / 360;
  const toMs = (day) => (day + 10957.5) * DAY;
  return { rise: toMs(transit - half), set: toMs(transit + half) };
}

const clock = (at) =>
  new Date(at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
const atClock = (text, day) => {
  const read = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(text || "").trim());
  if (!read) return null;
  const d = new Date(day);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), +read[1], +read[2]).getTime();
};

/** Today's two changes and which half of the day `at` lies in. */
function plan(settings, at) {
  const place = placeOf(settings.city);
  const day = place ? sun(at, place) : null;
  const morning = atClock(settings.lightAt, at) ?? day?.rise ?? atClock("07:00", at);
  const evening = atClock(settings.darkAt, at) ?? day?.set ?? atClock("19:00", at);
  const mode =
    morning < evening
      ? at >= morning && at < evening
        ? "light"
        : "dark"
      : at >= evening && at < morning
        ? "dark"
        : "light";
  // The name of this half of the day: before the morning change it is still last night.
  const start = mode === "light" ? morning : at >= evening ? evening : evening - DAY;
  return {
    morning,
    evening,
    mode,
    slot: `${mode}:${new Date(start).toDateString()}`,
    known: Boolean(place),
    sun: Boolean(day),
  };
}

async function apply(ctx, mode) {
  const { settings } = ctx;
  const done = [];
  const failed = [];
  const set = async (what, id, args) => {
    const got = await ctx.friday.tool(`${SET}#${id}`, args);
    (got.ok ? done : failed).push(got.ok ? what : { what, ...got });
  };
  if (settings.theme !== false) await set(`${mode} mode`, "set_theme", { mode });
  if (settings.dim === true) {
    const level =
      mode === "dark" ? (settings.nightBrightness ?? 40) : (settings.dayBrightness ?? 80);
    await set(`brightness ${level}%`, "set_brightness", { level });
  }
  return { done, failed };
}

async function shift(ctx, at) {
  const state = await load(ctx);
  if (at < state.pausedUntil) return { ok: true, paused: true };
  const now = plan(ctx.settings, at);
  if (state.last === now.slot) return { ok: true, changed: false };
  const { done, failed } = await apply(ctx, now.mode);
  const why = failed[0];
  // Switched already is switched; one that needs the owner is told once and not tried every quarter of an hour.
  const settled = done.length > 0 || why?.needsOwner || why?.unsupported || !failed.length;
  await change(ctx, (kept) => {
    if (settled) kept.last = now.slot;
    kept.error = why ? String(why.error || "").slice(0, 200) : "";
  });
  if (why)
    await ctx.friday.card({
      level: "info",
      title: `Could not switch to ${why.what}`,
      text: why.needsOwner
        ? "Allow this plugin to change the look and the brightness, or press the button."
        : `${why.error}`,
      actions: [
        { label: `Switch to ${now.mode} now`, command: "switch_now", args: { mode: now.mode } },
      ],
    });
  else if (done.length)
    await ctx.friday.card({
      level: "good",
      title:
        now.mode === "dark"
          ? "Night: the screen is easy on the eyes"
          : "Morning: the screen is bright",
      text: `${done.join(", ")}. Next change at ${clock(now.mode === "dark" ? now.morning : now.evening)}.`,
    });
  return { ok: true, changed: done.length > 0, mode: now.mode };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("shift_plan", async () => {
      const at = Date.now();
      const now = plan(ctx.settings, at);
      const state = await load(ctx);
      return {
        ok: true,
        mode: now.mode,
        lightAt: clock(now.morning),
        darkAt: clock(now.evening),
        ...(state.pausedUntil > at ? { pausedUntil: state.pausedUntil } : {}),
        answer: [
          `Light from ${clock(now.morning)}, dark from ${clock(now.evening)}${now.sun ? ` (sunrise and sunset in ${ctx.settings.city})` : ""}. It is ${now.mode === "dark" ? "night" : "day"} time now.`,
          now.known
            ? ""
            : `I do not know “${String(ctx.settings.city || "").slice(0, 40)}”, so I use fixed times. Write the place as latitude, longitude, like 26.9, 75.8.`,
          state.pausedUntil > at
            ? `Paused until ${new Date(state.pausedUntil).toLocaleString("en-IN")}.`
            : "",
          state.error ? `Last time: ${state.error}` : "",
        ]
          .filter(Boolean)
          .join(" "),
      };
    });
    ctx.tools.register("switch_now", async ({ mode }) => {
      const now = plan(ctx.settings, Date.now());
      const { done, failed } = await apply(ctx, mode);
      if (!done.length)
        return failed[0]
          ? { ...failed[0], ok: false }
          : {
              ok: false,
              needsOwner: true,
              error: "Both parts are switched off in the settings of this plugin.",
            };
      // It holds until the next change of the day.
      await change(ctx, (state) => {
        state.last = now.slot;
        state.error = "";
      });
      return {
        ok: true,
        answer: `Switched: ${done.join(", ")}. It stays until ${clock(now.mode === "dark" ? now.morning : now.evening)}.${failed.length ? ` Not possible: ${failed[0].what} (${failed[0].error}).` : ""}`,
      };
    });
    ctx.tools.register("pause_shift", async ({ hours = 12 }) => {
      const until = hours ? Date.now() + hours * 3_600_000 : 0;
      await change(ctx, (state) => {
        state.pausedUntil = until;
      });
      return {
        ok: true,
        until,
        answer: hours
          ? `I leave the screen alone for ${hours} hour(s).`
          : "I look after the screen again.",
      };
    });
    ownData(ctx);
  },
  "on-schedule": (payload, ctx) => shift(ctx, payload.at || Date.now()),
  "on-return": (payload, ctx) => shift(ctx, payload.at || Date.now()),
  "on-unlock": (payload, ctx) => shift(ctx, payload.at || Date.now()),
  "on-app-start": (payload, ctx) => shift(ctx, payload.at || Date.now()),
  selfTest() {
    // Jaipur on 21 June 2026: sunrise 05:34 and sunset 19:20, Indian time.
    const day = sun(new Date(2026, 5, 21, 12).getTime(), CITIES.jaipur);
    const near = (at, hour, minute) =>
      Math.abs(at - Date.UTC(2026, 5, 21, hour, minute)) < 5 * 60_000;
    return day && near(day.rise, 0, 4) && near(day.set, 13, 50)
      ? { ok: true }
      : { ok: false, error: "Sunrise and sunset came out wrong." };
  },
};
