// FRIDAY · tools/media/radio · Radio
//
// Find internet radio stations (radio-browser.info, no account), keep favourites and listen. FRIDAY opens the stream
// herself, with the same address guard as every toolkit, and pipes only the sound into ffplay, FFmpeg's own small
// player, which runs without a window. What plays is one toolkit job: "Running now" lists it, and Stop, Stop everything
// or closing FRIDAY ends it. Nothing is recorded or kept.

const fs = require("node:fs");
const path = require("node:path");
const { createDirectory, clean, UUID, ATTRIBUTION } = require("./lib/stations.cjs");
const { createStream } = require("./lib/stream.cjs");

const TITLE = "Radio";
const TOOLKIT_ID = "tools/media/radio";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const RUN = path.join(__dirname, "..", "av-studio", "lib", "run.cjs");
const PLAYER = { bin: "ffplay", catalogId: "FFmpeg" };
/** The longest one listen may run without being asked again. */
const MAX_HOURS = 12;
/** Sound sent before "playing" is said, and the time the player must stay alive with it. */
const SETTLE_MS = 1500;
const RETRY_MS = [1000, 3000, 8000];
/** A station that held this long gets its retries back when it drops again. */
const STEADY_MS = 30000;
const MAX_FAVOURITES = 200;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/** ffplay on the pipe: no window, no other input than the pipe, and it leaves when the sound ends. */
const playerArgs = (volume) => [
  "-hide_banner",
  "-loglevel",
  "error",
  "-nostats",
  "-nodisp",
  "-autoexit",
  "-vn",
  "-sn",
  "-volume",
  String(volume),
  "-protocol_whitelist",
  "pipe",
  "-i",
  "pipe:0",
];

const shown = ({ id, name, country, language, tags, codec, bitrate }) => ({
  id,
  name,
  ...(country ? { country } : {}),
  ...(language ? { language } : {}),
  ...(tags && tags.length ? { tags } : {}),
  ...(codec ? { codec } : {}),
  ...(bitrate ? { bitrate } : {}),
});
const line = (s) =>
  `${s.name}${s.country ? `, ${s.country}` : ""}${s.bitrate ? ` (${s.codec || ""} ${s.bitrate} kb/s)`.replace("( ", "(") : ""}`;
const keyOf = (text) =>
  String(text)
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

function create(deps = {}) {
  const runtime = (ctx) =>
    deps.runtime || (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const runner = () => deps.run || require(RUN);
  const now = () => (deps.now ? deps.now() : Date.now());
  const settleMs = deps.settleMs ?? SETTLE_MS;
  const retryMs = deps.retryMs || RETRY_MS;
  const rootOf = (ctx, input) => String((ctx && ctx.root) || input.root || "");
  const scope = (ctx, input) => ({ ...(ctx || {}), root: rootOf(ctx, input) || null });
  const directory = (ctx, input) =>
    createDirectory({ runtime: runtime(ctx), ctx: scope(ctx, input), random: deps.random });
  const jobsOf = (ctx) =>
    (ctx && ctx.services && ctx.services.jobs) ||
    deps.jobs ||
    require(path.join(ELECTRON, "toolkit-jobs.cjs"));

  /** What plays now (one station at a time) and how the last one ended. */
  let current = null;
  /** Stations that are still being opened; "stop" ends these too, or the radio would start after it was stopped. */
  const opening = new Set();
  let last = null;

  /* ---------------------------------------------------------- favourites */

  const favouritesFile = (ctx, input) => {
    const root = rootOf(ctx, input);
    return root ? path.join(root, "config", "radio-favourites.json") : null;
  };
  function readFavourites(ctx, input) {
    const file = favouritesFile(ctx, input);
    if (!file || !fs.existsSync(file)) return [];
    let list;
    try {
      list = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      throw new Error("The list of favourite stations is damaged (config/radio-favourites.json).");
    }
    return (Array.isArray(list) ? list : []).filter(
      (row) => row && UUID.test(String(row.id)) && typeof row.name === "string",
    );
  }
  const saveFavourites = (ctx, input, list) =>
    runtime(ctx).writeOutput(favouritesFile(ctx, input), `${JSON.stringify(list, null, 2)}\n`);

  /** The favourite an owner means: its id, its name, or the one name that contains what he said. */
  function favouriteLike(list, text) {
    const wanted = keyOf(text);
    if (!wanted) return null;
    const exact = list.find(
      (row) => row.id === String(text).toLowerCase() || keyOf(row.name) === wanted,
    );
    if (exact) return exact;
    const partly = list.filter((row) => keyOf(row.name).includes(wanted));
    return partly.length === 1 ? partly[0] : null;
  }

  /** Stations that fit what the owner said, best first: an id, a favourite, or a search by name. */
  async function find(text, ctx, input) {
    const book = directory(ctx, input);
    if (UUID.test(String(text).trim())) {
      const got = await book.byId(String(text).trim().toLowerCase());
      return got.ok ? { ok: true, stations: [got.station] } : got;
    }
    const favourite = favouriteLike(readFavourites(ctx, input), text);
    if (favourite) return { ok: true, stations: [favourite] };
    const got = await book.search({ name: text, limit: 10 });
    if (!got.ok) return got;
    if (!got.stations.length) return fail(`I found no station called "${clean(text, 80)}".`);
    const wanted = keyOf(text);
    const rank = (s) => (keyOf(s.name) === wanted ? 0 : keyOf(s.name).startsWith(wanted) ? 1 : 2);
    return { ok: true, stations: got.stations.sort((a, b) => rank(a) - rank(b)) };
  }

  /* ------------------------------------------------------------- playing */

  /** Ends what plays. `reason` is kept for now_playing; the job entry goes with it. */
  function finish(session, reason, error = null) {
    if (session.ended) return;
    session.ended = true;
    session.reason = reason;
    opening.delete(session);
    if (session.timer) clearTimeout(session.timer);
    session.control.abort();
    session.player?.stop(reason);
    if (session.jobId != null) session.jobs.end(session.jobId);
    last = {
      station: session.station,
      reason,
      error,
      at: now(),
      seconds: Math.round((now() - session.startedAt) / 1000),
    };
    if (current === session) current = null;
  }

  /** Writes sound to the player, waiting while it is full. False once the player is gone. */
  function feed(session, chunk) {
    const pipe = session.player.child.stdin;
    if (!pipe || pipe.destroyed || pipe.writableEnded) return Promise.resolve(false);
    if (pipe.write(chunk)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        for (const event of ["drain", "close", "error"]) pipe.removeListener(event, done);
        session.control.signal.removeEventListener("abort", done);
        resolve(!pipe.destroyed);
      };
      for (const event of ["drain", "close", "error"]) pipe.on(event, done);
      session.control.signal.addEventListener("abort", done, { once: true });
    });
  }

  /** Moves the sound until the station ends; a dropped line is opened again a few times before giving up. */
  async function pump(session, opened, stream, address) {
    let source = opened;
    let tries = 0;
    for (;;) {
      const openedAt = now();
      let problem = "The station stopped sending.";
      try {
        for await (const chunk of source.chunks) {
          if (session.ended) return;
          session.bytes += chunk.length;
          if (!(await feed(session, chunk))) return;
        }
      } catch (error) {
        problem = String((error && error.message) || error);
      }
      if (now() - openedAt > STEADY_MS) tries = 0;
      for (;;) {
        if (session.ended) return;
        if (tries >= retryMs.length) {
          finish(session, "lost", problem);
          session.notify?.("Radio", `${session.station.name} stopped: ${problem}`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, retryMs[tries]));
        tries += 1;
        if (session.ended) return;
        try {
          source = await stream.open(await address(), {
            signal: session.control.signal,
            onTitle: (title) => (session.title = title),
          });
          break;
        } catch (error) {
          problem = String((error && error.message) || error);
        }
      }
    }
  }

  /** Opens one station and starts the player: `{ ok }` only when the player is running and has sound. */
  async function start(station, options, ctx, input) {
    const rt = runtime(ctx);
    const book = directory(ctx, input);
    const jobs = jobsOf(ctx);
    const session = {
      station: shown(station),
      source: station,
      control: new AbortController(),
      jobs,
      jobId: null,
      player: null,
      bytes: 0,
      title: "",
      volume: options.volume,
      startedAt: now(),
      endsAt: options.minutes ? now() + options.minutes * 60000 : null,
      notify: ctx && ctx.services && ctx.services.notify,
      ended: false,
    };
    // The job comes first: while Stop everything is on it is refused, and nothing is opened.
    try {
      session.jobId = jobs.start({
        toolkitId: TOOLKIT_ID,
        kind: "media",
        label: `Radio: ${session.station.name}`,
        meta: { station: session.station.id },
        stop: (reason) => {
          session.jobId = null;
          finish(session, reason || "stopped");
        },
      });
    } catch (error) {
      return fail(String(error.message || error), {
        refused: true,
        ...(error.halted ? { halted: true } : {}),
      });
    }
    opening.add(session);
    const stream = createStream({
      checkUrl: (url) => rt.checkUrl(url),
      fetch:
        deps.fetch ||
        ((url, init) => require(path.join(ELECTRON, "net-fetch.cjs")).fetchCompat(url, init)),
      connectMs: deps.connectMs,
      idleMs: deps.idleMs,
    });
    const address = () => book.streamOf(station);
    try {
      const opened = await stream.open(await address(), {
        signal: session.control.signal,
        onTitle: (title) => (session.title = title),
      });
      const first = await opened.chunks.next();
      if (session.ended) return fail("Stopped.", { stopped: true });
      if (first.done || !first.value) throw new Error("The station sent no sound.");
      const exe = (await rt.which(PLAYER.bin)).path || PLAYER.bin;
      if (session.ended) return fail("Stopped.", { stopped: true });
      // The new station has sound: only now does the old one stop. Nothing is awaited between this and the player.
      if (current) finish(current, "changed");
      session.player = runner().start(exe, playerArgs(options.volume), {
        timeoutMs: MAX_HOURS * 60 * 60 * 1000,
      });
      session.codec = opened.codec;
      session.player.child.stdin?.on("error", () => {}); // the player left; its exit below says why
      current = session;
      opening.delete(session);
      let exited = null;
      const gone = session.player.done.then((result) => {
        exited = result;
        const why = String(result.error || result.stderr || "")
          .trim()
          .split(/\r?\n/)
          .slice(-1)[0];
        finish(session, result.timedOut ? "time" : "player closed", why || null);
      });
      await feed(session, first.value);
      pump(session, opened, stream, address).catch((error) =>
        finish(session, "lost", String(error.message || error)),
      );
      await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, settleMs))]);
      // The owner's stop closes the player too: that is no failure, and no other station may be tried.
      if (session.ended && !["player closed", "lost"].includes(session.reason))
        return fail(
          session.reason === "changed"
            ? "Another station was started, so this one was stopped."
            : "Stopped.",
          { stopped: true },
        );
      if (session.reason === "lost") throw new Error(last?.error || "The station was lost.");
      if (exited)
        throw new Error(
          `The player closed at once${last && last.error ? `: ${last.error.slice(0, 200)}` : "."}`,
        );
      if (session.endsAt) {
        session.timer = setTimeout(() => finish(session, "sleep"), session.endsAt - now());
        session.timer.unref?.();
      }
      return { ok: true, session };
    } catch (error) {
      const why = String((error && error.message) || error);
      // Stopped while it was being opened: the next station must not be tried.
      if (session.ended && !session.player) return fail("Stopped.", { stopped: true });
      finish(session, "failed", why);
      return fail(why);
    }
  }

  const listed = (stations, got, empty) => ({
    ok: true,
    stations: stations.map(shown),
    count: stations.length,
    ...(got.cached ? { cached: true } : {}),
    ...(got.stale
      ? { stale: true, note: "The station list could not be reached; this is the last copy." }
      : {}),
    attribution: ATTRIBUTION,
    answer: stations.length
      ? `${stations.map((s, i) => `${i + 1}. ${line(s)}`).join("; ")}.`
      : empty,
  });

  const ACTIONS = {
    async search(input, ctx) {
      const { query, language, country, tag } = input;
      if (![query, language, country, tag].some((v) => String(v || "").trim()))
        return fail("Give a name, a language, a country or a kind of music.");
      const got = await directory(ctx, input).search({
        name: query,
        language,
        country,
        tag,
        limit: Number(input.limit) || 10,
      });
      if (!got.ok) return got;
      return listed(got.stations, got, "No working station fits that. Try fewer words.");
    },

    async top(input, ctx) {
      const got = await directory(ctx, input).search({
        country: input.country,
        limit: Number(input.limit) || 10,
      });
      if (!got.ok) return got;
      return listed(got.stations, got, `No stations are listed for ${clean(input.country, 60)}.`);
    },

    async by_language(input, ctx) {
      const got = await directory(ctx, input).search({
        language: input.language,
        tag: input.tag,
        limit: Number(input.limit) || 10,
      });
      if (!got.ok) return got;
      return listed(got.stations, got, `No stations are listed in ${clean(input.language, 60)}.`);
    },

    async play(input, ctx) {
      const rt = runtime(ctx);
      const missing = await rt.need(PLAYER.bin, PLAYER.catalogId);
      if (missing) {
        const ffmpeg = await rt.which("ffmpeg");
        return ffmpeg.present
          ? fail(
              "The FFmpeg on this PC came without its player (ffplay). Install FFmpeg from the Install Manager.",
              { needsInstall: missing.needsInstall },
            )
          : missing;
      }
      if (input.probe) return { ok: true, probe: true, ready: true };
      let stations;
      if (input.station) {
        const got = await find(input.station, ctx, input);
        if (!got.ok) return got;
        // Every hit has the words in its name; the closest name is tried first, then the most listened.
        stations = got.stations;
      } else if (input.language || input.tag) {
        const got = await directory(ctx, input).search({
          language: input.language,
          tag: input.tag,
          limit: 5,
        });
        if (!got.ok) return got;
        if (!got.stations.length) return fail("No working station fits that.");
        stations = got.stations;
      } else {
        stations = readFavourites(ctx, input);
        if (!stations.length)
          return fail(
            "Which station? Name one, a language such as Hindi, or save a favourite first.",
          );
      }
      const options = {
        volume: Math.round(Number(input.volume ?? 70)),
        minutes: Number(input.minutes) || 0,
      };
      const tried = [];
      for (const station of stations.slice(0, 3)) {
        const got = await start(station, options, ctx, input);
        if (got.ok) {
          const { session } = got;
          return {
            ok: true,
            playing: true,
            station: session.station,
            ...(session.title ? { title: session.title } : {}),
            volume: session.volume,
            ...(session.endsAt ? { until: new Date(session.endsAt).toISOString() } : {}),
            ...(tried.length ? { tried } : {}),
            answer: `Playing ${session.station.name}${session.title ? `: ${session.title}` : ""}${options.minutes ? `, for ${options.minutes} minutes` : ""}. Say "stop the radio" to end it.`,
          };
        }
        if (got.refused || got.stopped) return got;
        tried.push({ station: station.name, error: got.error });
      }
      return fail(
        tried.length === 1
          ? `${tried[0].station} could not be played: ${tried[0].error}`
          : `None of these could be played: ${tried.map((t) => `${t.station} (${t.error})`).join("; ")}`,
        { tried },
      );
    },

    async stop() {
      const waiting = [...opening];
      for (const session of waiting) finish(session, "stopped");
      if (!current)
        return waiting.length
          ? {
              ok: true,
              playing: false,
              station: waiting[0].station,
              answer: `Stopped ${waiting[0].station.name} before it started.`,
            }
          : { ok: true, playing: false, answer: "The radio is not playing." };
      const { station } = current;
      finish(current, "stopped");
      return { ok: true, playing: false, station, answer: `Stopped ${station.name}.` };
    },

    async now_playing() {
      if (!current) {
        const lost = last && last.reason === "lost";
        return {
          ok: true,
          playing: false,
          ...(last
            ? { last: { station: last.station, reason: last.reason, error: last.error } }
            : {}),
          answer: lost
            ? `The radio is not playing. ${last.station.name} was lost: ${last.error}`
            : "The radio is not playing.",
        };
      }
      const { station, title, volume, startedAt, endsAt } = current;
      const minutes = Math.floor((now() - startedAt) / 60000);
      return {
        ok: true,
        playing: true,
        station,
        title: title || null,
        volume,
        minutes,
        ...(endsAt ? { minutesLeft: Math.max(0, Math.ceil((endsAt - now()) / 60000)) } : {}),
        answer: `${station.name}${title ? ` is playing ${title}` : " is playing; the station does not say which song"}.`,
      };
    },

    async favourites(input, ctx) {
      const list = readFavourites(ctx, input);
      return {
        ok: true,
        stations: list.map(shown),
        count: list.length,
        answer: list.length
          ? `${list.map((s, i) => `${i + 1}. ${s.name}`).join("; ")}.`
          : "No favourite stations yet.",
      };
    },

    async favourite_add(input, ctx) {
      if (!favouritesFile(ctx, input)) return fail("No FRIDAY folder is selected.");
      let station;
      if (input.station) {
        const got = await find(input.station, ctx, input);
        if (!got.ok) return got;
        [station] = got.stations;
        const wanted = keyOf(input.station);
        if (got.stations.length > 1 && !keyOf(station.name).startsWith(wanted))
          return fail(
            `Which one? ${got.stations
              .slice(0, 5)
              .map((s) => s.name)
              .join("; ")}.`,
            {
              stations: got.stations.slice(0, 5).map(shown),
            },
          );
      } else if (current) station = current.source;
      else return fail("Name the station, or play it first.");
      const list = readFavourites(ctx, input);
      if (list.some((row) => row.id === station.id))
        return {
          ok: true,
          station: shown(station),
          already: true,
          answer: `${station.name} is already a favourite.`,
        };
      if (list.length >= MAX_FAVOURITES)
        return fail(`At most ${MAX_FAVOURITES} favourites are kept.`);
      if (input.probe) return { ok: true, probe: true, station: shown(station) };
      list.push({
        ...shown(station),
        url: station.url || "",
        addedAt: new Date(now()).toISOString(),
      });
      saveFavourites(ctx, input, list);
      return {
        ok: true,
        station: shown(station),
        count: list.length,
        answer: `${station.name} is now a favourite.`,
      };
    },

    async favourite_remove(input, ctx) {
      const list = readFavourites(ctx, input);
      const station = favouriteLike(list, input.station);
      if (!station)
        return fail(
          `"${clean(input.station, 80)}" is not one of your favourites${list.length ? `: ${list.map((s) => s.name).join("; ")}` : ""}.`,
        );
      if (input.probe) return { ok: true, probe: true, station: shown(station) };
      saveFavourites(
        ctx,
        input,
        list.filter((row) => row !== station),
      );
      return {
        ok: true,
        station: shown(station),
        count: list.length - 1,
        answer: `${station.name} is no longer a favourite.`,
      };
    },
  };

  /** run({ action, ...params }, ctx) — one toolkit, many actions. */
  async function run(input = {}, ctx = {}) {
    const { action, ...params } = input && typeof input === "object" ? input : {};
    const name = String(action || "");
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
      return fail(
        `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
      );
    try {
      return await ACTIONS[name](params, ctx || {});
    } catch (error) {
      return { ok: false, action: name, error: String((error && error.message) || error) };
    }
  }

  return { run, actions: Object.keys(ACTIONS) };
}

const shipped = create();

module.exports = { run: shipped.run, actions: shipped.actions, create, playerArgs };
