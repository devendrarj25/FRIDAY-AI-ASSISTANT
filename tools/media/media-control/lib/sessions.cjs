// FRIDAY · tools/media/media-control · lib/sessions
//
// Pure helpers for Now Playing: a session row of ps/media.ps1 in plain words, the app a request names, times, and an
// honest verdict of a command. No OS access, so the tests run them on recorded rows on any machine.

/** App ids Windows reports, as names people use. An id that is not here is tidied by `appName`. */
const KNOWN = [
  [/^spotify/i, "Spotify"],
  [/^(google\.?)?chrome(\.(?!_crx_)|$)/i, "Chrome"],
  [/^msedge/i, "Edge"],
  [/^microsoft\.microsoftedge/i, "Edge"],
  [/^(firefox|mozilla\.firefox|308046b0af4a39cb|6f193ccc56814779)/i, "Firefox"],
  [/^brave/i, "Brave"],
  [/^opera/i, "Opera"],
  [/^vivaldi/i, "Vivaldi"],
  [/vlc/i, "VLC"],
  [/zunemusic/i, "Media Player"],
  [/zunevideo/i, "Films & TV"],
  [/applemusic/i, "Apple Music"],
  [/itunes/i, "iTunes"],
  [/amazonmusic/i, "Amazon Music"],
  [/wmplayer|windows\.mediaplayer/i, "Windows Media Player"],
  [/^mpv/i, "mpv"],
  [/potplayer/i, "PotPlayer"],
  [/^chrome\._crx_/i, "Chrome app"],
];
const BROWSERS = new Set(["Chrome", "Edge", "Firefox", "Brave", "Opera", "Vivaldi", "Chrome app"]);
/** Sites that play inside a browser: Windows only knows the browser. */
const SITES =
  /^(youtube|yt|youtube music|netflix|jio ?saavn|saavn|gaana|prime( video)?|hotstar|jio ?hotstar|soundcloud|browser)$/i;

function appName(id) {
  const text = String(id || "").trim();
  const known = KNOWN.find(([pattern]) => pattern.test(text));
  if (known) return known[1];
  // "Publisher.App_hash!Id" and "C:\…\player.exe" become the part a person knows.
  const base = text
    .split("!")[0]
    .split(/[\\/]/)
    .pop()
    .split("_")[0]
    .replace(/\.exe$/i, "");
  return (/^\{?[0-9a-f-]+\}?$/i.test(base) ? "" : base.split(".").pop()) || "An app";
}

const STATES = { playing: "playing", paused: "paused", stopped: "stopped" };
const REPEATS = { none: "off", track: "one", list: "all" };

/** 83000 → "1:23"; over an hour "1:02:03". */
function time(ms) {
  if (ms == null || !Number.isFinite(ms)) return null;
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "1:30", "1:02:03", "90", "90s", "2 min 10 sec", "1h 5m" → milliseconds, or null. */
function clock(value) {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (/^\d{1,2}(:\d{1,2}){1,2}(\.\d+)?$/.test(text)) {
    const parts = text.split(":").map(Number);
    if (parts.slice(1).some((part) => part >= 60)) return null;
    return Math.round(parts.reduce((sum, part) => sum * 60 + part, 0) * 1000);
  }
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const units =
    /^(?:(\d+)\s*(?:h|hours?|hrs?|ghante|ghanta))?\s*(?:(\d+)\s*(?:m|min|mins|minutes?))?\s*(?:(\d+)\s*(?:s|sec|secs|seconds?))?$/.exec(
      text,
    );
  if (!units || !units.slice(1).some(Boolean)) return null;
  const [h, m, sec] = units.slice(1).map((part) => Number(part || 0));
  return (h * 3600 + m * 60 + sec) * 1000;
}

/**
 * A raw row in plain fields. Windows keeps the position of the last report and its time, so a playing track's position
 * is moved on by what passed since; a report older than a day (or from before 1970) says nothing about now.
 */
function shape(raw, now) {
  const row = raw && typeof raw === "object" ? raw : {};
  const state = STATES[String(row.status || "").toLowerCase()] || "idle";
  const start = Number(row.startMs) || 0;
  const length = (Number(row.endMs) || 0) - start;
  const durationMs = length > 0 ? length : null;
  let positionMs = durationMs == null ? null : Math.max(0, (Number(row.positionMs) || 0) - start);
  const since = Number(now) - Number(row.updatedMs);
  const rate = row.rate == null ? null : Number(row.rate);
  if (positionMs != null && state === "playing" && since > 0 && since < 86400000)
    positionMs += since * (rate || 1);
  if (positionMs != null) positionMs = Math.round(Math.min(positionMs, durationMs));
  const clean = (value) => {
    const text = String(value ?? "")
      .replace(/\s+/g, " ")
      .trim();
    return text ? text.slice(0, 300) : null;
  };
  return {
    app: appName(row.app),
    appId: String(row.app || ""),
    nth: Number(row.nth) || 0,
    current: row.current === true,
    title: clean(row.title),
    artist: clean(row.artist),
    album: clean(row.album),
    state,
    positionMs,
    durationMs,
    rate,
    shuffle: typeof row.shuffle === "boolean" ? row.shuffle : null,
    repeat: REPEATS[String(row.repeat || "").toLowerCase()] || null,
    can: Array.isArray(row.can) ? row.can.map(String) : [],
  };
}

/** What is playing first, then the app Windows itself would act on. */
const order = (rows) =>
  [...rows].sort(
    (a, b) =>
      Number(b.state === "playing") - Number(a.state === "playing") ||
      Number(b.current) - Number(a.current),
  );

/** What the owner sees of a row. */
const view = (row) => ({
  app: row.app,
  title: row.title,
  artist: row.artist,
  album: row.album,
  state: row.state,
  position: time(row.positionMs),
  duration: time(row.durationMs),
  shuffle: row.shuffle,
  repeat: row.repeat,
  speed: row.rate,
  can: row.can,
});

function sentence(row) {
  const what = row.title ? `“${row.title}”${row.artist ? ` by ${row.artist}` : ""}` : "Something";
  const where = row.durationMs ? `, ${time(row.positionMs)} of ${time(row.durationMs)}` : "";
  return `${what} is ${row.state === "idle" ? "open" : row.state} in ${row.app}${where}.`;
}

/** The session a request names. A site ("youtube") means the browser that plays; two matches are asked, not guessed. */
function pick(rows, name, command) {
  const wanted = String(name || "")
    .trim()
    .toLowerCase();
  let hits = rows.filter((row) => row.app.toLowerCase() === wanted);
  if (!hits.length)
    hits = rows.filter(
      (row) =>
        wanted.length > 1 &&
        (row.app.toLowerCase().includes(wanted) || row.appId.toLowerCase().includes(wanted)),
    );
  if (!hits.length && SITES.test(wanted)) hits = rows.filter((row) => BROWSERS.has(row.app));
  if (!hits.length)
    return {
      ok: false,
      error: rows.length
        ? `${name} is not playing or paused. Windows sees: ${[...new Set(rows.map((row) => row.app))].join(", ")}.`
        : `${name} is not playing or paused now.`,
    };
  if (hits.length > 1) {
    // The one the command makes sense for: a pause wants a playing one, a play a paused one.
    const fit = hits.filter((row) => (row.state === "playing") === (command !== "play"));
    if (fit.length === 1) hits = fit;
  }
  if (hits.length > 1)
    return {
      ok: false,
      ambiguous: true,
      error: `${hits.length} players match ${name}; say which.`,
      candidates: hits.map((row) => ({ app: row.app, title: row.title, state: row.state })),
    };
  return { ok: true, row: hits[0] };
}

const NAMES = {
  play: "play",
  pause: "pause",
  next: "skip to the next track",
  previous: "go to the previous track",
  seek: "jump to another time",
  shuffle: "change shuffle",
  repeat: "change repeat",
  speed: "change the speed",
};

/** What a command really did: Windows' own yes or no, then the state read back after it. */
function verdict(name, params, { accepted, before, after }) {
  const base = { command: name, app: before.app };
  if (accepted !== true) {
    if (
      (name === "play" || name === "pause") &&
      before.state === `${name === "play" ? "playing" : "paused"}`
    )
      return { ok: true, ...base, unchanged: true, now: view(before), say: sentence(before) };
    const knows = before.can.includes(name);
    return {
      ok: false,
      ...base,
      supported: knows,
      error: knows
        ? `${before.app} did not ${NAMES[name]}. Try again, or do it in the app.`
        : `${before.app} does not let Windows ${NAMES[name]}. Do it in the app.`,
    };
  }
  const wantState = { play: "playing", pause: "paused" }[name];
  if (wantState === "paused" && after.state === "playing")
    return { ok: false, ...base, error: `${before.app} took the pause but still plays.` };
  const settled =
    (wantState === "playing" && after.state !== "playing") ||
    (name === "shuffle" && after.shuffle !== params.on) ||
    (name === "repeat" && after.repeat !== params.mode) ||
    (name === "speed" && Math.abs((after.rate ?? 0) - params.rate) > 0.01);
  return {
    ok: true,
    ...base,
    now: view(after),
    say: sentence(after),
    ...(name === "next" || name === "previous" ? { was: before.title } : {}),
    ...(settled ? { note: `${before.app} accepted it but has not shown the change yet.` } : {}),
  };
}

module.exports = { appName, time, clock, shape, order, view, sentence, pick, verdict };
