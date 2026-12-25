// FRIDAY · tools/media/av-studio · Audio & Video Studio
//
// Probe and measure audio or video; trim, convert, extract audio, normalise loudness, merge, fade, change speed and
// volume, compress or resize video, make a GIF, burn in or write subtitles, save speech to a file, and download
// media the owner has the right to keep. FFmpeg and ffprobe do the work (yt-dlp for downloads); each binary is
// detected through the shared toolkit runtime, and a missing one answers with the Install Manager row to install,
// never a silent download. Every edit writes a new file (beside the input unless `out` is given) and never
// overwrites one unless asked. Nothing here opens the microphone or plays sound.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const A = require("./lib/args.cjs");
const R = require("./lib/run.cjs");

const TITLE = "Audio & Video Studio";
const TOOLKIT_ID = "tools/media/av-studio";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const FFMPEG = { bin: "ffmpeg", catalogId: "FFmpeg" };
const FFPROBE = { bin: "ffprobe", catalogId: "FFmpeg" };
const YTDLP = { bin: "yt-dlp", catalogId: "yt-dlp" };
const LONG_MS = 60 * 60 * 1000;
/** The job kinds tried in order for each kind of work (the job list may not know "media" yet). */
const jobKinds = (kind) => (kind === "media" ? ["media", "recording"] : [kind]);
const MAX_SUB_PIECES = 120;

function create(deps = {}) {
  const runtime = () => deps.runtime || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const runner = deps.run || R;
  const platform = () => deps.platform || process.platform;
  const jobsOf = (ctx) => {
    if (ctx?.services?.jobs) return ctx.services.jobs;
    if (deps.jobs) return deps.jobs;
    try {
      return require(path.join(ELECTRON, "toolkit-jobs.cjs"));
    } catch {
      return null;
    }
  };
  // The runtime's folder rules read the workspace and the granted folders from ctx (main passes them); the action's
  // own `root` is the workspace when ctx has none (a direct run).
  const scope = (ctx, input) => ({ ...(ctx || {}), root: (ctx && ctx.root) || input.root });
  /** The FRIDAY folder: main passes it as ctx.root (and fills input.root); "" when none is chosen. */
  const workspaceOf = (ctx, input) => String((ctx && ctx.root) || input.root || "");
  const readPath = (ctx, input, p) => {
    if (!String(p || "").trim()) return { ok: false, error: "Give the file." };
    return runtime().resolveRead(scope(ctx, input), String(p));
  };
  const writePath = (ctx, input, p) => runtime().resolveWrite(scope(ctx, input), String(p || ""));

  /** Where an edit writes: `out` when given, else "<name>-<suffix>.<ext>" beside the input; never over a file unless asked. */
  function outFor(ctx, input, source, { suffix, ext }) {
    const extension = ext || path.extname(source).slice(1) || "mp4";
    const out = input.out
      ? path.extname(String(input.out))
        ? String(input.out)
        : `${input.out}.${extension}`
      : "";
    const target = runtime().outputPath(scope(ctx, input), source, {
      suffix,
      ext: extension,
      out,
      overwrite: input.overwrite === true,
    });
    if (!target.ok) return target;
    if (path.resolve(target.path) === path.resolve(source))
      return { ok: false, error: "The output would replace the input. Give another name." };
    if (!input.probe) fs.mkdirSync(path.dirname(target.path), { recursive: true });
    return target;
  }

  /** The executable for a binary, or the Install Manager answer. */
  async function binary(spec) {
    const missing = await runtime().need(spec.bin, spec.catalogId);
    if (missing) return { ok: false, ...missing };
    const found = (await runtime().which(spec.bin)) || {};
    return { ok: true, exe: found.path || spec.bin };
  }

  async function probe(exe, file) {
    const got = await runner.run(exe, A.probeArgs(file), { timeoutMs: 60000 });
    if (!got.ok)
      return {
        ok: false,
        error: R.errorTail(got.stderr) || got.error || "ffprobe could not read the file.",
      };
    try {
      return { ok: true, data: JSON.parse(got.stdout) };
    } catch {
      return { ok: false, error: "ffprobe gave an answer that could not be read." };
    }
  }

  /**
   * Long work is a toolkit job, so Stop everything ends it (FFmpeg politely: the partial output is finished). The
   * job is registered before any process starts: while FRIDAY is halted the job list refuses it, and nothing runs.
   * `openJob` answers `{ ok, attach(handle), stopped(), end() }`, or a refusal.
   */
  function openJob(ctx, { kind, label, meta }) {
    const jobs = jobsOf(ctx);
    const state = { handle: null, stopped: false };
    let jobId = null;
    if (jobs) {
      let lastError = "";
      // A media edit is a "media" job where the job list knows that kind, else it shows as a recording (FFmpeg
      // writing a file that `q` finishes). A halted FRIDAY refuses either, so nothing starts while Stop everything is on.
      for (const k of jobKinds(kind)) {
        try {
          jobId = jobs.start({
            toolkitId: TOOLKIT_ID,
            kind: k,
            label,
            meta,
            stop: () => {
              state.stopped = true;
              state.handle?.stop("halted");
            },
          });
          break;
        } catch (error) {
          lastError = String(error?.message || error);
          if (error?.halted || error?.code === "HALTED")
            return { ok: false, refused: true, halted: true, error: lastError };
          jobId = null; // an unknown kind tries the next one
        }
      }
      // Work Stop everything could not reach never starts (the job list is full, for example).
      if (jobId == null) return { ok: false, refused: true, error: lastError || "No job slot." };
    }
    return {
      ok: true,
      attach(handle) {
        state.handle = handle;
        if (state.stopped) handle.stop("halted");
        return handle;
      },
      stopped: () => state.stopped,
      end() {
        if (jobId == null) return;
        const id = jobId;
        jobId = null;
        try {
          jobs.end(id);
        } catch {
          /* the job already ended */
        }
      },
    };
  }

  async function asJob(ctx, begin, spec) {
    const job = openJob(ctx, spec);
    if (!job.ok) return { ...job, stopped: job.halted ? "halted" : false, stderr: "", stdout: "" };
    try {
      return await job.attach(begin()).done;
    } finally {
      job.end();
    }
  }

  const ffmpegJob = (ctx, label, exe, args, { cwd } = {}) =>
    asJob(ctx, () => runner.start(exe, args, { cwd, timeoutMs: LONG_MS, politeStop: true }), {
      kind: "media",
      label,
    });

  /** Seconds, or null when ffprobe is not here or cannot tell. */
  async function lengthOf(file) {
    const fp = await binary(FFPROBE);
    if (!fp.ok) return null;
    const probed = await probe(fp.exe, file);
    return probed.ok ? A.summarizeProbe(probed.data).duration : null;
  }

  /** Shared body of every edit that is "one input, one ffmpeg run, one output". */
  async function edit(ctx, input, { suffix, ext, label, build, needsProbe = false, start }) {
    const ff = await binary(FFMPEG);
    if (!ff.ok) return ff;
    const source = readPath(ctx, input, input.path);
    if (!source.ok) return source;
    if (!fs.existsSync(source.path)) return { ok: false, error: `File not found: ${input.path}` };
    const target = outFor(ctx, input, source.path, { suffix, ext });
    if (!target.ok) return target;
    if (input.probe)
      return { ok: true, probe: true, ready: true, input: source.path, out: target.path };
    let info = null;
    if (needsProbe) {
      const fp = await binary(FFPROBE);
      if (!fp.ok) return fp;
      const probed = await probe(fp.exe, source.path);
      if (!probed.ok) return probed;
      info = A.summarizeProbe(probed.data);
    }
    // A cut that begins after the end would "work" and leave a file with nothing in it.
    if (start != null) {
      let from;
      try {
        from = A.givenTime(start) ?? 0;
      } catch (error) {
        return { ok: false, error: error.message };
      }
      const long = await lengthOf(source.path);
      if (from > 0 && long && from >= long)
        return {
          ok: false,
          error: `This file is ${Math.round(long * 10) / 10} s long, so nothing starts at ${start}.`,
        };
    }
    let args;
    try {
      args = build(source.path, target.path, info);
    } catch (error) {
      return { ok: false, error: String(error.message || error) };
    }
    const before = fs.existsSync(target.path);
    const got = await ffmpegJob(
      ctx,
      `${label}: ${path.basename(source.path)}`,
      ff.exe,
      args.args || args,
      {
        cwd: args.cwd,
      },
    );
    if (!got.ok || !fs.existsSync(target.path)) {
      if (got.stopped && fs.existsSync(target.path))
        return {
          ok: false,
          stopped: true,
          out: target.path,
          error: "Stopped. The part made so far was kept.",
        };
      // A broken half file must not look like the result, or block the next try.
      if (!before) fs.rmSync(target.path, { force: true });
      return { ok: false, error: R.errorTail(got.stderr) || got.error || "FFmpeg failed." };
    }
    return {
      ok: true,
      out: target.path,
      bytes: fs.statSync(target.path).size,
      ...(args.extra || {}),
    };
  }

  const hasVideo = (info) => Boolean(info?.video);

  const ACTIONS = {
    async info(input, ctx) {
      const fp = await binary(FFPROBE);
      if (!fp.ok) return fp;
      const source = readPath(ctx, input, input.path);
      if (!source.ok) return source;
      if (!fs.existsSync(source.path)) return { ok: false, error: `File not found: ${input.path}` };
      const probed = await probe(fp.exe, source.path);
      if (!probed.ok) return probed;
      return { ok: true, path: source.path, ...A.summarizeProbe(probed.data) };
    },

    async loudness(input, ctx) {
      const ff = await binary(FFMPEG);
      if (!ff.ok) return ff;
      const source = readPath(ctx, input, input.path);
      if (!source.ok) return source;
      if (!fs.existsSync(source.path)) return { ok: false, error: `File not found: ${input.path}` };
      const got = await runner.run(ff.exe, A.loudnessArgs(source.path), { timeoutMs: LONG_MS });
      const parsed = A.parseEbur128(got.stderr);
      if (!got.ok || !parsed.found)
        return { ok: false, error: R.errorTail(got.stderr) || "No audio to measure." };
      return {
        ok: true,
        ...parsed,
        note: "Streaming services aim near -14 LUFS, broadcast at -23 LUFS (EBU R128).",
      };
    },

    trim(input, ctx) {
      const ext = path
        .extname(String(input.out || input.path))
        .slice(1)
        .toLowerCase();
      const same =
        !input.out ||
        path.extname(String(input.out)).toLowerCase() ===
          path.extname(String(input.path)).toLowerCase();
      return edit(ctx, input, {
        suffix: "trim",
        ext,
        label: "Trim",
        start: input.start,
        build: (src, out) =>
          A.trimArgs(src, out, {
            start: input.start,
            end: input.end,
            copy: same && input.exact !== true,
            overwrite: input.overwrite,
          }),
      });
    },

    convert(input, ctx) {
      return edit(ctx, input, {
        suffix: "converted",
        ext: input.to,
        label: `Convert to ${input.to}`,
        build: (src, out) =>
          A.convertArgs(src, out, {
            to: input.to,
            quality: input.quality,
            overwrite: input.overwrite,
          }),
      });
    },

    extract_audio(input, ctx) {
      const to = input.to || "mp3";
      return edit(ctx, input, {
        suffix: "audio",
        ext: to,
        label: "Extract audio",
        needsProbe: true,
        build: (src, out, info) => {
          if (!info.audio) throw new Error("This file has no sound to save.");
          return A.extractAudioArgs(src, out, { to, overwrite: input.overwrite });
        },
      });
    },

    async normalize(input, ctx) {
      const target = Number(input.target ?? -16);
      if (!(target >= -23 && target <= -9))
        return { ok: false, error: "The target is between -23 and -9 LUFS." };
      const ff = await binary(FFMPEG);
      if (!ff.ok) return ff;
      return normalizeTwoPass(input, ctx, ff, target);
    },

    async merge(input, ctx) {
      const ff = await binary(FFMPEG);
      if (!ff.ok) return ff;
      const list = Array.isArray(input.paths) ? input.paths : [];
      if (list.length < 2) return { ok: false, error: "Give at least two files to join." };
      const sources = [];
      for (const p of list) {
        const got = readPath(ctx, input, p);
        if (!got.ok) return got;
        if (!fs.existsSync(got.path)) return { ok: false, error: `File not found: ${p}` };
        sources.push(got.path);
      }
      const target = writePath(ctx, input, input.out);
      if (!target.ok) return target;
      if (!input.overwrite && fs.existsSync(target.path))
        return {
          ok: false,
          exists: true,
          error: `${path.basename(target.path)} already exists. Ask to overwrite it.`,
        };
      if (input.probe)
        return { ok: true, probe: true, ready: true, files: sources.length, out: target.path };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-merge-"));
      const listFile = path.join(dir, "list.txt");
      try {
        fs.writeFileSync(listFile, A.concatList(sources), "utf8");
        const got = await ffmpegJob(
          ctx,
          `Join ${sources.length} files`,
          ff.exe,
          A.mergeArgs(listFile, target.path, { overwrite: input.overwrite }),
        );
        if (!got.ok)
          return {
            ok: false,
            error: `${R.errorTail(got.stderr) || "FFmpeg could not join them."} Files joined without re-encoding must share format and codecs: convert them to one format first.`,
          };
        return {
          ok: true,
          out: target.path,
          files: sources.length,
          bytes: fs.statSync(target.path).size,
        };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },

    fade(input, ctx) {
      return edit(ctx, input, {
        suffix: "fade",
        label: "Fade",
        needsProbe: true,
        build: (src, out, info) =>
          A.fadeArgs(src, out, {
            fadeIn: Number(input.fadeIn) || 0,
            fadeOut: Number(input.fadeOut) || 0,
            duration: info.duration,
            hasVideo: hasVideo(info),
            overwrite: input.overwrite,
          }),
      });
    },

    speed(input, ctx) {
      return edit(ctx, input, {
        suffix: `x${input.factor}`,
        label: "Change speed",
        needsProbe: true,
        build: (src, out, info) =>
          A.speedArgs(src, out, {
            factor: input.factor,
            hasVideo: hasVideo(info),
            hasAudio: Boolean(info.audio),
            overwrite: input.overwrite,
          }),
      });
    },

    volume(input, ctx) {
      return edit(ctx, input, {
        suffix: "volume",
        label: "Change volume",
        needsProbe: true,
        build: (src, out, info) =>
          A.volumeArgs(src, out, {
            gainDb: input.gainDb,
            hasVideo: hasVideo(info),
            overwrite: input.overwrite,
          }),
      });
    },

    async compress_video(input, ctx) {
      const got = await edit(ctx, input, {
        suffix: "small",
        ext: "mp4",
        label: "Compress video",
        needsProbe: true,
        build: (src, out, info) => {
          if (!hasVideo(info)) throw new Error("This file has no video.");
          const wanted = Number(input.targetMB) * 1024 * 1024;
          if (wanted > 0 && info.bytes && info.bytes <= wanted)
            throw new Error(
              `This video is already ${(info.bytes / 1024 / 1024).toFixed(1)} MB, under the ${input.targetMB} MB you asked for, so nothing was written.`,
            );
          return {
            args: A.compressVideoArgs(src, out, {
              targetMB: input.targetMB,
              crf: input.crf,
              duration: info.duration,
              overwrite: input.overwrite,
            }),
            extra: { before: info.bytes },
          };
        },
      });
      // A "compressed" copy that came out larger is no use: it is removed and the answer says so.
      if (got.ok && got.before && got.bytes >= got.before) {
        fs.rmSync(got.out, { force: true });
        return {
          ok: false,
          notSmaller: true,
          before: got.before,
          error: input.targetMB
            ? "The copy did not come out smaller than the original, so it was not kept. Give a smaller size (targetMB)."
            : "This video is already compact: at that quality the copy came out larger, so it was not kept. Give a size (targetMB) or a higher crf.",
        };
      }
      return got.ok && got.before ? { ...got, saved: got.before - got.bytes } : got;
    },

    resize_video(input, ctx) {
      return edit(ctx, input, {
        suffix: `${input.height}p`,
        ext: "mp4",
        label: "Resize video",
        build: (src, out) =>
          A.resizeVideoArgs(src, out, { height: input.height, overwrite: input.overwrite }),
      });
    },

    gif(input, ctx) {
      const seconds = Math.min(20, Math.max(0.5, Number(input.seconds) || 5));
      return edit(ctx, input, {
        suffix: "clip",
        ext: "gif",
        label: "Make a GIF",
        start: input.start,
        build: (src, out) =>
          A.gifArgs(src, out, {
            start: A.parseTime(input.start) ?? 0,
            seconds,
            width: Number(input.width) || 480,
            overwrite: input.overwrite,
          }),
      });
    },

    async burn_subtitles(input, ctx) {
      const subs = readPath(ctx, input, input.srt);
      if (!subs.ok) return subs;
      if (!fs.existsSync(subs.path)) return { ok: false, error: `File not found: ${input.srt}` };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-subs-"));
      try {
        fs.copyFileSync(subs.path, path.join(dir, "subs.srt"));
        return await edit(ctx, input, {
          suffix: "subtitled",
          ext: "mp4",
          label: "Burn in subtitles",
          build: (src, out) => ({
            args: A.burnSubtitlesArgs(src, out, { overwrite: input.overwrite }),
            cwd: dir,
          }),
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },

    subtitles: (input, ctx) => writeSubtitles(input, ctx),

    async speak_to_file(input, ctx) {
      if (platform() !== "win32")
        return {
          ok: false,
          unsupported: true,
          error: "Saving speech to a file uses the Windows system voice. Windows only.",
        };
      const text = String(input.text || "").trim();
      if (!text) return { ok: false, error: "Give the text to speak." };
      const root = workspaceOf(ctx, input);
      const target = input.out
        ? writePath(
            ctx,
            input,
            String(input.out).toLowerCase().endsWith(".wav") ? input.out : `${input.out}.wav`,
          )
        : writePath(
            ctx,
            input,
            path.join(
              root,
              "assets",
              "speech",
              `speech-${new Date().toISOString().replace(/[:.]/g, "-")}.wav`,
            ),
          );
      if (!target.ok) return target;
      if (!input.overwrite && fs.existsSync(target.path))
        return { ok: false, exists: true, error: `${path.basename(target.path)} already exists.` };
      if (input.probe) return { ok: true, probe: true, ready: true, out: target.path };
      fs.mkdirSync(path.dirname(target.path), { recursive: true });
      const sapi = deps.sapi || require(path.join(ELECTRON, "sapi-voice.cjs"));
      // The wave path makes the system voice write a file instead of speaking: nothing is played aloud.
      const [exe, ...args] = sapi.sapiCommand(text, {
        wav: target.path,
        rate: Number(input.rate) || undefined,
      });
      // Never aloud: the script must send every word to the file. Without that line nothing runs.
      if (!String(args[args.length - 1] || "").includes("SetOutputToWaveFile"))
        return {
          ok: false,
          error: "The system voice could not be pointed at a file, so nothing was spoken.",
        };
      const got = await runner.run(exe, args, { timeoutMs: 120000 });
      if (/VOICE no-hindi/.test(got.stdout))
        return {
          ok: false,
          error: "No Hindi voice is installed, so this Hindi text cannot be saved as speech.",
        };
      if (!got.ok || !fs.existsSync(target.path))
        return {
          ok: false,
          error:
            R.errorTail(got.stderr) || got.error || "The system voice could not write the file.",
        };
      const voice = (/VOICE\s+(?:other\s+)?(\S.*)/.exec(got.stdout) || [])[1] || null;
      return {
        ok: true,
        out: target.path,
        bytes: fs.statSync(target.path).size,
        voice,
        played: false,
      };
    },

    async download(input, ctx) {
      // A public address only: never this PC or the local network (the runtime's SSRF check, DNS answers included).
      const problem = await runtime().checkUrl(input.url);
      if (problem) return { ok: false, error: problem };
      const url = new URL(String(input.url)).href;
      const yt = await binary(YTDLP);
      if (!yt.ok) return yt;
      const root = workspaceOf(ctx, input);
      const folder = writePath(ctx, input, input.folder || path.join(root, "downloads", "media"));
      if (!folder.ok) return folder;
      const kind = input.kind === "audio" ? "audio" : "video";
      const ffmpeg = (await runtime().which("ffmpeg")) || {};
      if (kind === "audio" && !ffmpeg.present) {
        const missing = await runtime().need(FFMPEG.bin, FFMPEG.catalogId);
        if (missing) return { ok: false, ...missing };
      }
      if (input.probe) return { ok: true, probe: true, ready: true, folder: folder.path, kind };
      fs.mkdirSync(folder.path, { recursive: true });
      const args = A.ytdlpArgs(url, folder.path, {
        kind,
        ffmpegDir: ffmpeg.present && ffmpeg.path ? path.dirname(ffmpeg.path) : "",
      });
      const got = await asJob(ctx, () => runner.start(yt.exe, args, { timeoutMs: LONG_MS }), {
        kind: "download",
        label: `Download from ${new URL(url).hostname}`,
        meta: { url: url },
      });
      const file = String(got.stdout)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && fs.existsSync(line))
        .pop();
      if (!got.ok || !file)
        return {
          ok: false,
          stopped: Boolean(got.stopped),
          error: R.errorTail(got.stderr) || "yt-dlp could not download it.",
        };
      return {
        ok: true,
        out: file,
        bytes: fs.statSync(file).size,
        kind,
        note: "Keep only media you have the right to keep.",
      };
    },
  };

  async function normalizeTwoPass(input, ctx, ff, target) {
    const source = readPath(ctx, input, input.path);
    if (!source.ok) return source;
    if (!fs.existsSync(source.path)) return { ok: false, error: `File not found: ${input.path}` };
    const out = outFor(ctx, input, source.path, { suffix: "normalized" });
    if (!out.ok) return out;
    if (input.probe) return { ok: true, probe: true, ready: true, out: out.path };
    const fp = await binary(FFPROBE);
    if (!fp.ok) return fp;
    const probed = await probe(fp.exe, source.path);
    if (!probed.ok) return probed;
    const info = A.summarizeProbe(probed.data);
    if (!info.audio) return { ok: false, error: "This file has no audio." };
    // Pass 1 measures only, but it reads the whole file: it is a job as well, so Stop everything ends it.
    const pass1 = await asJob(
      ctx,
      () =>
        runner.start(ff.exe, A.loudnormMeasureArgs(source.path, target), { timeoutMs: LONG_MS }),
      { kind: "media", label: `Measure ${path.basename(source.path)}` },
    );
    if (pass1.halted || pass1.refused) return { ok: false, refused: true, error: pass1.error };
    const measured = A.parseLoudnormJson(pass1.stderr);
    if (!measured)
      return {
        ok: false,
        error: R.errorTail(pass1.stderr) || "The loudness could not be measured.",
      };
    const got = await ffmpegJob(
      ctx,
      `Normalise ${path.basename(source.path)}`,
      ff.exe,
      A.loudnormApplyArgs(source.path, out.path, target, measured, {
        hasVideo: hasVideo(info),
        overwrite: input.overwrite,
      }),
    );
    if (!got.ok) return { ok: false, error: R.errorTail(got.stderr) || "FFmpeg failed." };
    return {
      ok: true,
      out: out.path,
      targetLufs: target,
      measuredLufs: Number(measured.input_i),
      bytes: fs.statSync(out.path).size,
    };
  }

  /** Speech → SRT: cut the audio at silences into short pieces, transcribe each through the gate, then time them. */
  async function writeSubtitles(input, ctx) {
    const ff = await binary(FFMPEG);
    if (!ff.ok) return ff;
    const fp = await binary(FFPROBE);
    if (!fp.ok) return fp;
    const source = readPath(ctx, input, input.path);
    if (!source.ok) return source;
    if (!fs.existsSync(source.path)) return { ok: false, error: `File not found: ${input.path}` };
    const out = outFor(ctx, input, source.path, { suffix: "subtitles", ext: "srt" });
    if (!out.ok) return out;
    const invoke = ctx?.services?.invoke;
    if (typeof invoke !== "function")
      return {
        ok: false,
        needsKernel: true,
        error: "Subtitles use FRIDAY's own transcriber. Run this from the FRIDAY desktop app.",
      };
    if (input.probe) return { ok: true, probe: true, ready: true, out: out.path };
    const probed = await probe(fp.exe, source.path);
    if (!probed.ok) return probed;
    const info = A.summarizeProbe(probed.data);
    if (!info.audio || !info.duration)
      return { ok: false, error: "This file has no audio to transcribe." };
    // The transcriber reads a path inside the FRIDAY folder, so the pieces are cut into its cache folder.
    const root = workspaceOf(ctx, input);
    if (!root)
      return { ok: false, error: "No FRIDAY folder is selected. Choose the FRIDAY folder first." };
    // The whole run (silence scan, every piece) is one job: Stop everything ends it between or during pieces.
    const job = openJob(ctx, { kind: "media", label: `Subtitles: ${path.basename(source.path)}` });
    if (!job.ok) return job;
    try {
      return await subtitlesBody(input, { ff, source, info, out, invoke, root, job });
    } finally {
      job.end();
    }
  }

  async function subtitlesBody(input, { ff, source, info, out, invoke, root, job }) {
    const STOPPED = { ok: false, stopped: true, error: "Stopped. No subtitles were written." };
    const silence = await job.attach(
      runner.start(ff.exe, A.silenceArgs(source.path), { timeoutMs: LONG_MS }),
    ).done;
    if (job.stopped()) return STOPPED;
    const pieces = A.speechPieces(silence.stderr, info.duration, { maxSeconds: 20 });
    if (pieces.length > MAX_SUB_PIECES)
      return {
        ok: false,
        error: `This is longer than about ${Math.round((MAX_SUB_PIECES * 20) / 60)} minutes. Trim it into parts first.`,
      };
    const work = path.join(
      root,
      "cache",
      "toolkits",
      "av-studio",
      `subs-${crypto.randomBytes(4).toString("hex")}`,
    );
    fs.mkdirSync(work, { recursive: true });
    const timed = [];
    try {
      for (let i = 0; i < pieces.length; i += 1) {
        const piece = pieces[i];
        const wav = path.join(work, `piece-${i}.wav`);
        if (job.stopped()) return STOPPED;
        const cut = await job.attach(
          runner.start(
            ff.exe,
            A.pieceArgs(source.path, wav, piece.start, piece.end - piece.start),
            {
              timeoutMs: 120000,
            },
          ),
        ).done;
        if (job.stopped()) return STOPPED;
        if (!cut.ok)
          return { ok: false, error: R.errorTail(cut.stderr) || "The audio could not be cut." };
        // The inner action goes through FRIDAY's gate (its own tier and switch apply).
        const heard = await invoke("tools/media/media-studio#transcribe", {
          path: path.relative(root, wav).split(path.sep).join("/"),
          ...(input.lang ? { language: input.lang } : {}),
        });
        const value =
          heard && typeof heard === "object" && heard.value && typeof heard.value === "object"
            ? heard.value
            : heard;
        if (!heard || heard.ok === false || value?.ok === false)
          return {
            ok: false,
            error: `The transcriber stopped: ${String(heard?.error || value?.error || "no answer")}`,
          };
        timed.push({ start: piece.start, end: piece.end, text: String(value?.text || "").trim() });
      }
      if (job.stopped()) return STOPPED;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    const body = A.toSrt(timed);
    if (!body.trim()) return { ok: false, error: "No speech was heard in this file." };
    fs.writeFileSync(out.path, body, "utf8");
    return {
      ok: true,
      out: out.path,
      cues: timed.filter((p) => p.text).length,
      note: "Timings follow the pauses in the speech; check them before publishing.",
    };
  }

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
