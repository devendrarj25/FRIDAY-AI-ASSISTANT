// FRIDAY · tools/media/screen-recorder · Screen Recorder
//
// Record the screen, one display, a region or one window to an MP4 in <FRIDAY folder>/assets/recordings, with system
// sound from a loopback device when one is on (never the microphone). Recording needs the owner's screen-vision
// switch: with it off, nothing starts. While a recording runs it is a toolkit job (shown under "Running now", and the
// screen-vision capture indicator is on); Stop everything ends it by asking FFmpeg to finish (`q`), so the part
// recorded so far is kept and playable. Windows only (FFmpeg gdigrab or Desktop Duplication).

const fs = require("node:fs");
const path = require("node:path");
const RA = require("./lib/record-args.cjs");

const TITLE = "Screen Recorder";
const TOOLKIT_ID = "tools/media/screen-recorder";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const AV_RUN = path.join(__dirname, "..", "av-studio", "lib", "run.cjs");
const FFMPEG = { bin: "ffmpeg", catalogId: "FFmpeg" };
const VISION_OFF = "Turn on screen vision in Settings first.";
const VIDEO_EXTS = new Set([".mp4", ".mkv", ".webm", ".mov"]);

function create(deps = {}) {
  const runtime = () => deps.runtime || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const vision = () => deps.vision || require(path.join(ELECTRON, "screen-vision.cjs"));
  const runner = deps.run || require(AV_RUN);
  const platform = () => deps.platform || process.platform;
  const now = () => (deps.now ? deps.now() : Date.now());
  const jobsOf = (ctx) => {
    if (ctx?.services?.jobs) return ctx.services.jobs;
    if (deps.jobs) return deps.jobs;
    try {
      return require(path.join(ELECTRON, "toolkit-jobs.cjs"));
    } catch {
      return null;
    }
  };

  /** The one recording this PC can have at a time. */
  let current = null;
  let last = null;
  let ddagrabCache = null;

  const visionOn = () => {
    try {
      return Boolean(vision().getState()?.enabled);
    } catch {
      return false;
    }
  };
  const indicator = (on) => {
    try {
      const v = vision();
      if (typeof v.setRecording === "function") v.setRecording(on);
    } catch {
      /* the indicator never blocks a recording */
    }
  };
  /** The FRIDAY folder: main passes it as ctx.root (and fills input.root); "" when none is chosen. */
  const workspaceOf = (ctx, input) => String((ctx && ctx.root) || (input && input.root) || "");
  /** <FRIDAY folder>/assets/recordings, or null when no FRIDAY folder is chosen. */
  const recordingsDir = (ctx, input) => {
    const root = workspaceOf(ctx, input);
    return root ? path.join(root, "assets", "recordings") : null;
  };
  const NO_ROOT = {
    ok: false,
    error: "No FRIDAY folder is selected. Choose the FRIDAY folder first.",
  };

  async function canDdagrab(exe) {
    if (ddagrabCache !== null) return ddagrabCache;
    const got = await runner.run(exe, ["-hide_banner", "-filters"], { timeoutMs: 15000 });
    ddagrabCache = RA.hasDdagrab(got.stdout);
    return ddagrabCache;
  }

  async function loopbackDevice(exe) {
    const got = await runner.run(
      exe,
      ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
      {
        timeoutMs: 15000,
      },
    );
    return RA.pickLoopback(RA.parseDshowAudio(got.stderr));
  }

  function snapshot() {
    if (!current) return { recording: false };
    return {
      recording: true,
      file: current.file,
      source: current.source,
      seconds: Math.round((now() - current.startedAt) / 1000),
      maxMinutes: current.maxMinutes,
      audio: current.audio,
    };
  }

  function finish(result) {
    const done = current;
    current = null;
    indicator(false);
    if (!done) return;
    if (done.watch) clearInterval(done.watch);
    if (done.jobId != null) {
      try {
        done.jobs.end(done.jobId);
      } catch {
        /* already ended */
      }
    }
    const exists = fs.existsSync(done.file);
    last = {
      file: exists ? done.file : null,
      seconds: Math.round((now() - done.startedAt) / 1000),
      stopped: result.stopped || null,
      ok: exists && (result.ok || Boolean(result.stopped)),
      error: exists
        ? null
        : String(result.stderr || result.error || "")
            .trim()
            .split(/\r?\n/)
            .slice(-2)
            .join(" ")
            .slice(0, 400),
    };
  }

  const ACTIONS = {
    async sources() {
      if (!visionOn()) return { ok: false, visionOff: true, error: VISION_OFF };
      const got = await vision().sources();
      if (!got || got.ok === false)
        return { ok: false, error: String(got?.error || "Screen capture is not ready.") };
      let display = 0;
      const list = (got.sources || []).map((s) =>
        s.kind === "screen"
          ? { kind: "display", index: display++, name: s.name }
          : { kind: "window", title: s.name },
      );
      return { ok: true, sources: list, displays: display, windows: list.length - display };
    },

    async start(input, ctx) {
      if (platform() !== "win32")
        return {
          ok: false,
          unsupported: true,
          error: "Screen recording uses FFmpeg's Windows capture. Windows only.",
        };
      if (!visionOn()) return { ok: false, visionOff: true, error: VISION_OFF };
      if (current)
        return {
          ok: false,
          error: "A recording is already running. Stop it first.",
          ...snapshot(),
        };
      const missing = await runtime().need(FFMPEG.bin, FFMPEG.catalogId);
      if (missing) return missing;
      const exe = ((await runtime().which(FFMPEG.bin)) || {}).path || FFMPEG.bin;
      const dir = recordingsDir(ctx, input);
      if (!dir) return NO_ROOT;
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
      const file = path.join(dir, `recording-${stamp}.mp4`);
      const maxMinutes = Math.max(1, Math.min(120, Number(input.maxMinutes) || 30));
      const fps = Math.max(5, Math.min(60, Number(input.fps) || 30));
      const isWindow =
        typeof input.source === "string" &&
        input.source.trim() &&
        !/^\d+$/.test(input.source.trim());
      const display = isWindow ? 0 : Number(input.source) || 0;
      if (input.probe) return { ok: true, probe: true, ready: true, file, maxMinutes, fps };
      const ddagrab = isWindow ? false : await canDdagrab(exe);
      const audioDevice = input.systemAudio ? await loopbackDevice(exe) : null;
      const args = RA.recordArgs({
        out: file,
        fps,
        seconds: maxMinutes * 60,
        display,
        window: isWindow ? input.source.trim() : "",
        region: input.region || null,
        audioDevice,
        ddagrab,
      });
      fs.mkdirSync(dir, { recursive: true });
      const jobs = jobsOf(ctx);
      const pending = { handle: null };
      let jobId = null;
      if (jobs) {
        try {
          jobId = jobs.start({
            toolkitId: TOOLKIT_ID,
            kind: "recording",
            label: isWindow
              ? `Recording ${input.source.trim()}`
              : `Recording display ${display + 1}`,
            meta: { file },
            stop: () => pending.handle?.stop("halted"),
          });
        } catch (error) {
          return { ok: false, refused: true, error: String(error?.message || error) };
        }
      }
      const handle = runner.start(exe, args, {
        timeoutMs: (maxMinutes * 60 + 60) * 1000,
        politeStop: true,
      });
      pending.handle = handle;
      current = {
        handle,
        file,
        jobs,
        jobId,
        startedAt: now(),
        maxMinutes,
        source: isWindow
          ? { window: input.source.trim() }
          : { display, engine: ddagrab ? "ddagrab" : "gdigrab" },
        audio: audioDevice,
      };
      indicator(true);
      const mine = current;
      // Turning screen vision off in Settings ends the recording too (finished with `q`, the part so far kept).
      mine.watch = setInterval(() => {
        if (current === mine && !visionOn()) handle.stop("vision-off");
      }, deps.visionPollMs ?? 2000);
      mine.watch.unref?.();
      handle.done.then((result) => {
        if (current === mine) finish(result);
      });
      // A capture that cannot start (no such window, no permission) ends at once: say so instead of "recording".
      const early = await Promise.race([
        handle.done,
        new Promise((r) => setTimeout(() => r(null), deps.settleMs ?? 1500)),
      ]);
      if (early && !early.ok && !early.stopped)
        return { ok: false, error: last?.error || "FFmpeg could not start the recording." };
      return {
        ok: true,
        recording: true,
        file,
        maxMinutes,
        fps,
        source: mine.source,
        audio: audioDevice,
        note:
          input.systemAudio && !audioDevice
            ? "No system-sound loopback device (such as Stereo Mix) is on, so this records video only. The microphone is never used."
            : "The microphone is never used.",
      };
    },

    async stop() {
      if (!current) return { ok: true, recording: false, last };
      const mine = current;
      mine.handle.stop("owner");
      await Promise.race([mine.handle.done, new Promise((r) => setTimeout(r, 15000))]);
      if (current === mine) finish({ ok: true, stopped: "owner" });
      const bytes = last?.file && fs.existsSync(last.file) ? fs.statSync(last.file).size : 0;
      return {
        ok: Boolean(last?.file),
        recording: false,
        file: last?.file || null,
        seconds: last?.seconds || 0,
        bytes,
        error: last?.file ? undefined : last?.error || "Nothing was recorded.",
      };
    },

    async status() {
      return { ok: true, ...snapshot(), last };
    },

    async recordings(input, ctx) {
      const dir = recordingsDir(ctx, input);
      if (!dir) return NO_ROOT;
      const limit = Math.max(1, Math.min(200, Number(input.limit) || 20));
      if (!fs.existsSync(dir)) return { ok: true, folder: dir, recordings: [] };
      const list = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase()))
        .map((e) => {
          const full = path.join(dir, e.name);
          const st = fs.statSync(full);
          return { file: full, name: e.name, bytes: st.size, modified: st.mtime.toISOString() };
        })
        .sort((a, b) => b.modified.localeCompare(a.modified))
        .slice(0, limit);
      return { ok: true, folder: dir, recordings: list };
    },

    async trim_last(input, ctx) {
      const root = workspaceOf(ctx, input);
      if (!root) return NO_ROOT;
      const listed = await ACTIONS.recordings({ root, limit: 1 }, ctx);
      const newest = listed.recordings?.[0];
      if (!newest) return { ok: false, error: "There is no recording yet." };
      if (current && current.file === newest.file)
        return { ok: false, error: "That recording is still running. Stop it first." };
      const args = {
        path: path.relative(root, newest.file).split(path.sep).join("/"),
        start: input.start,
        end: input.end,
      };
      if (input.probe) return { ok: true, probe: true, ready: true, file: newest.file };
      // Through FRIDAY's gate when the app provides it (the trim keeps its own tier); otherwise the studio directly.
      if (typeof ctx?.services?.invoke === "function")
        return ctx.services.invoke("tools/media/av-studio#trim", args);
      const studio = deps.avStudio || require(path.join(__dirname, "..", "av-studio", "index.cjs"));
      return studio.run({ action: "trim", ...args, root }, ctx);
    },
  };

  /** run({ action, ...params }, ctx) — one toolkit, many actions. */
  async function run(input = {}, ctx = {}) {
    const { action, ...params } = input && typeof input === "object" ? input : {};
    const name = String(action || "");
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
      return {
        ok: false,
        error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
      };
    try {
      return await ACTIONS[name](params, ctx);
    } catch (error) {
      return { ok: false, action: name, error: String((error && error.message) || error) };
    }
  }

  return { run, actions: Object.keys(ACTIONS) };
}

const shipped = create();

module.exports = { run: shipped.run, actions: shipped.actions, create };
