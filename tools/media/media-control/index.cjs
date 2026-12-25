// FRIDAY · tools/media/media-control · Now Playing
//
// What plays in Spotify, a browser, VLC or any app that uses the Windows media controls, and its playback: play,
// pause, next, previous, seek, shuffle, repeat, speed, and a pause of everything. One fixed script (./ps/media.ps1,
// Windows' own media session API) reads and commands; ./lib/sessions.cjs picks the app and shapes the answer. A
// command is safe (one more word undoes it) and is kept from the model (tool-model-bridge MODEL_EXCLUDED_ACTIONS).
// Windows answers each command with yes or no: a no is reported as a no. Titles are other people's text: data only.

const path = require("node:path");
const s = require("./lib/sessions.cjs");

const TITLE = "Now Playing";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const SCRIPT = path.join(__dirname, "ps", "media.ps1");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const NOTHING =
  "Nothing is playing or paused in an app that Windows can see. Start it in the app or the browser first.";

const ps = (ctx, params) => runtime(ctx).runPowerShell(SCRIPT, params, { timeoutMs: 20000 });

async function read(ctx) {
  const out = await ps(ctx, { op: "list" });
  if (!out || !out.ok) return out || fail("Windows gave no answer.");
  return { ok: true, rows: s.order((out.sessions || []).map((row) => s.shape(row, out.now))) };
}

/** Runs one command on the named app's session, or on the one Windows would act on, and says what really happened. */
async function command(ctx, input, name, params = {}) {
  if (input.probe)
    return { ok: true, probe: true, would: name, app: input.app || null, playbackChange: params };
  let target = {};
  if (input.app) {
    const listed = await read(ctx);
    if (!listed.ok) return listed;
    const found = s.pick(listed.rows, input.app, name);
    if (!found.ok) return found;
    target = { app: found.row.appId, nth: found.row.nth };
  }
  const out = await ps(ctx, { op: "command", command: name, ...target, ...params });
  if (!out || !out.ok) return out || fail("Windows gave no answer.");
  if (out.nothing) return fail(name === "pause" ? "Nothing is playing now." : NOTHING);
  const before = s.shape(out.before, out.now);
  const after = out.after ? s.shape(out.after, out.nowAfter) : before;
  return s.verdict(name, params, { ...out, before, after });
}

const ACTIONS = {
  now_playing: async (input, ctx) => {
    const listed = await read(ctx);
    if (!listed.ok) return listed;
    if (!listed.rows.length) return { ok: true, playing: false, note: NOTHING };
    let row = listed.rows[0];
    if (input.app) {
      const found = s.pick(listed.rows, input.app, "read");
      if (!found.ok) return found;
      row = found.row;
    }
    return {
      ok: true,
      playing: row.state === "playing",
      say: s.sentence(row),
      ...s.view(row),
      others: listed.rows.filter((other) => other !== row).length,
    };
  },
  sessions: async (input, ctx) => {
    const listed = await read(ctx);
    if (!listed.ok) return listed;
    return {
      ok: true,
      count: listed.rows.length,
      playing: listed.rows.filter((row) => row.state === "playing").length,
      sessions: listed.rows.map(s.view),
      ...(listed.rows.length ? {} : { note: NOTHING }),
    };
  },
  play: (input, ctx) => command(ctx, input, "play"),
  pause: (input, ctx) => command(ctx, input, "pause"),
  next: (input, ctx) => command(ctx, input, "next"),
  previous: (input, ctx) => command(ctx, input, "previous"),
  seek: (input, ctx) => {
    const hasTo = input.to != null && String(input.to).trim() !== "";
    const hasBy = input.by != null;
    if (hasTo === hasBy)
      return fail(
        'Say one of them: a time to go to (to: "1:30") or how many seconds to jump (by).',
      );
    if (hasBy) {
      const by = Number(input.by);
      if (!Number.isFinite(by) || !by)
        return fail("by is a number of seconds, negative to go back.");
      return command(ctx, input, "seek", { byMs: Math.round(by * 1000) });
    }
    const toMs = s.clock(input.to);
    if (toMs == null) return fail(`"${input.to}" is not a time. Say it like 1:30 or 90.`);
    return command(ctx, input, "seek", { toMs });
  },
  shuffle_repeat: async (input, ctx) => {
    if (input.shuffle == null && !input.repeat)
      return fail("Say shuffle (true or false), repeat (off, one or all), or both.");
    const done = [];
    for (const [name, params] of [
      ["shuffle", input.shuffle == null ? null : { on: Boolean(input.shuffle) }],
      ["repeat", input.repeat ? { mode: input.repeat } : null],
    ])
      if (params) done.push(await command(ctx, input, name, params));
    const bad = done.filter((entry) => !entry.ok);
    if (done.length === 1) return done[0];
    return {
      ...done[1],
      ok: !bad.length,
      shuffle: done[0],
      repeat: done[1],
      ...(bad.length ? { error: bad.map((entry) => entry.error).join(" ") } : {}),
    };
  },
  speed: (input, ctx) => {
    const rate = Number(input.rate);
    if (!(rate >= 0.25 && rate <= 4)) return fail("rate is a number from 0.25 to 4 (1 is normal).");
    return command(ctx, input, "speed", { rate });
  },
  pause_all: async (input, ctx) => {
    if (input.probe) return { ok: true, probe: true, would: "pause everything" };
    const out = await ps(ctx, { op: "pause_all" });
    if (!out || !out.ok) return out || fail("Windows gave no answer.");
    const rows = (out.results || []).map((entry) => ({
      ...s.shape(entry.row, out.now),
      paused: entry.accepted === true && entry.state !== "Playing",
    }));
    if (!rows.length) return { ok: true, paused: 0, note: "Nothing was playing." };
    const left = rows.filter((row) => !row.paused).map((row) => row.app);
    return {
      ok: !left.length,
      paused: rows.length - left.length,
      apps: rows.filter((row) => row.paused).map((row) => row.app),
      ...(left.length
        ? { stillPlaying: left, error: `${left.join(", ")} did not pause. Pause it in the app.` }
        : {}),
    };
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
    return fail(`Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`);
  if (platformOf(ctx) !== "win32")
    return fail("Windows only.", { unsupported: true, action: name });
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return fail(String((error && error.message) || error), { action: name });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
