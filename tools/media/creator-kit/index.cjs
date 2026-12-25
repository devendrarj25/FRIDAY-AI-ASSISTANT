// FRIDAY · tools/media/creator-kit · Creator Kit
//
// The jobs a video creator repeats: find and cut silences, find scenes, make a 9:16 clip, write and check YouTube
// chapters, clean a voice, keep music under speech, add an intro and outro, style captions, pick thumbnail frames, cut
// a video into parts and check it before upload. FFmpeg does the work through the same runner as Audio & Video Studio.
// The source is only read: a result is written beside it under a working name and gets its own name when it is
// complete, so a stopped or failed job leaves nothing behind. Every run is a toolkit job with its progress, and Stop
// everything ends it. No microphone, no upload, no sound played.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const A = require("../av-studio/lib/args.cjs");
const R = require("../av-studio/lib/run.cjs");
const { ask } = require("../../documents/slides-studio/lib/brain.cjs");
const F = require("./lib/build.cjs");
const T = require("./lib/read.cjs");
const C = require("./lib/captions.cjs");

const TITLE = "Creator Kit";
const TOOLKIT_ID = "tools/media/creator-kit";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const FFMPEG = { bin: "ffmpeg", catalogId: "FFmpeg" };
const FFPROBE = { bin: "ffprobe", catalogId: "FFmpeg" };
const LONG_MS = 6 * 60 * 60 * 1000;
const MAX_PARTS = 1000;
const MAX_LOG = 20 * 1024 * 1024;
const VIDEO_OUT = new Set(["mp4", "mkv", "mov", "webm"]);
const AUDIO_OUT = new Set(["mp3", "m4a", "wav", "flac", "ogg"]);
const HOUR = 3600;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const mb = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;
const span = (seconds) => (seconds < 60 ? `${T.round(seconds, 1)} s` : T.clock(seconds));

/** Is the index of an MP4 or MOV at the front, so it can start before it is all there? null when it is no such file. */
function startsFast(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    let at = 0;
    for (let i = 0; i < 100 && at + 8 <= size; i += 1) {
      if (fs.readSync(fd, head, 0, 16, at) < 8) return null;
      const type = head.toString("latin1", 4, 8);
      if (i === 0 && type !== "ftyp") return null;
      if (type === "moov") return true;
      if (type === "mdat") return false;
      const small = head.readUInt32BE(0);
      const length = small === 1 ? Number(head.readBigUInt64BE(8)) : small;
      if (length < 8) return null;
      at += length;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function create(deps = {}) {
  const runtime = (ctx) =>
    deps.runtime || (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const runner = deps.run || R;
  const platform = deps.platform || process.platform;
  const scope = (ctx, input) => ({ ...(ctx || {}), root: (ctx && ctx.root) || input.root });
  const jobsOf = (ctx) =>
    (ctx && ctx.services && ctx.services.jobs) ||
    deps.jobs ||
    require(path.join(ELECTRON, "toolkit-jobs.cjs"));

  async function binary(ctx, spec) {
    const missing = await runtime(ctx).need(spec.bin, spec.catalogId);
    if (missing) return { ok: false, ...missing };
    return { ok: true, exe: (await runtime(ctx).which(spec.bin)).path || spec.bin };
  }

  function readable(ctx, input, wanted, what = "the file") {
    if (!String(wanted || "").trim()) return fail(`Give ${what}.`);
    const got = runtime(ctx).resolveRead(scope(ctx, input), String(wanted));
    if (!got.ok) return got;
    if (!fs.existsSync(got.path) || !fs.statSync(got.path).isFile())
      return fail(`${wanted} was not found.`);
    return got;
  }

  /** FFmpeg, ffprobe and the facts of the source: `{ ok, exe, source, info }`. */
  async function open(ctx, input, wanted, { video = false, audio = false } = {}) {
    const ff = await binary(ctx, FFMPEG);
    if (!ff.ok) return ff;
    const fp = await binary(ctx, FFPROBE);
    if (!fp.ok) return fp;
    const source = readable(ctx, input, wanted ?? input.path);
    if (!source.ok) return source;
    const got = await runner.run(fp.exe, A.probeArgs(source.path), { timeoutMs: 60000 });
    let info;
    try {
      info = A.summarizeProbe(JSON.parse(got.stdout));
    } catch {
      return fail(`${path.basename(source.path)} is not audio or video that FFmpeg can read.`);
    }
    const name = path.basename(source.path);
    if (video && !info.video) return fail(`${name} has no picture.`);
    if (audio && !info.audio) return fail(`${name} has no sound.`);
    if (!info.duration) return fail(`The length of ${name} could not be read.`);
    return { ok: true, exe: ff.exe, source: source.path, name, info, duration: info.duration };
  }

  /**
   * One or more FFmpeg runs as one job. `work(step)` calls `step(args, { cwd, seconds, keep })` for each run; a run
   * answers `{ log, out }` or throws. `keep` picks the lines worth reading, so an hour of video needs no more memory.
   */
  async function job(ctx, label, exe, work) {
    const jobs = jobsOf(ctx);
    const state = { handle: null, stopped: false };
    let id;
    try {
      id = jobs.start({
        toolkitId: TOOLKIT_ID,
        kind: "media",
        label,
        meta: { percent: 0 },
        stop: () => {
          state.stopped = true;
          state.handle?.stop("stopped");
        },
      });
    } catch (error) {
      return fail(String(error.message || error), {
        refused: true,
        ...(error.halted ? { halted: true } : {}),
      });
    }
    let shown = 0;
    const step = async (args, { cwd, seconds = 0, keep = null } = {}) => {
      if (state.stopped) throw new Error("Stopped.");
      const handle = runner.start(exe, args, { cwd, timeoutMs: LONG_MS });
      state.handle = handle;
      const kept = { stdout: "", stderr: "" };
      for (const pipe of ["stdout", "stderr"]) {
        let rest = "";
        handle.child?.[pipe]?.on("data", (chunk) => {
          const lines = (rest + chunk).split(/\r?\n|\r/);
          rest = lines.pop();
          for (const line of lines) {
            if (keep && keep.test(line) && kept[pipe].length < MAX_LOG) kept[pipe] += `${line}\n`;
            const at = /\btime=(\d+):(\d+):([\d.]+)/.exec(line);
            if (!at || !seconds) continue;
            const done = Number(at[1]) * 3600 + Number(at[2]) * 60 + Number(at[3]);
            const percent = Math.min(99, Math.floor((done / seconds) * 100));
            if (percent >= shown + 5) {
              shown = percent;
              jobs.update(id, { percent });
            }
          }
        });
      }
      const got = await handle.done;
      if (state.stopped) throw new Error("Stopped.");
      if (!got.ok)
        throw new Error(
          got.timedOut
            ? "It took too long, so it was stopped."
            : R.errorTail(got.stderr) || got.error || "FFmpeg could not do it.",
        );
      return keep
        ? { log: kept.stderr, out: kept.stdout, tail: got.stderr }
        : { log: got.stderr, out: got.stdout };
    };
    try {
      return await work(step);
    } catch (error) {
      return state.stopped
        ? fail("Stopped. Nothing was written.", { stopped: true })
        : fail(String((error && error.message) || error));
    } finally {
      jobs.end(id);
    }
  }

  /** The output's place: `out`, else "<name>-<suffix>.<ext>" beside the source; never over the source. */
  function target(ctx, input, source, { suffix, ext, kinds }) {
    const given = input.out ? String(input.out) : "";
    const out = given && !path.extname(given) ? `${given}.${ext}` : given;
    const type = out ? path.extname(out).slice(1).toLowerCase() : ext;
    if (kinds && !kinds.has(type))
      return fail(`The result can be ${[...kinds].join(", ")}, not .${type}.`);
    const got = runtime(ctx).outputPath(scope(ctx, input), source, {
      suffix,
      ext,
      out,
      overwrite: input.overwrite === true,
    });
    if (!got.ok) return got;
    if (path.resolve(got.path).toLowerCase() === path.resolve(source).toLowerCase())
      return fail("That would replace the source. Give another name.");
    return { ok: true, path: got.path, ext: type };
  }

  /** The files being written now, so a second job cannot write into the first one's result. */
  const writing = new Set();

  /** Writes under a working name first; `make(tmp)` creates it, then it takes its own name in one move. */
  async function produce(files, make) {
    const keys = files.map((file) => path.resolve(file).toLowerCase());
    const taken = keys.findIndex((key) => writing.has(key));
    if (taken >= 0)
      throw new Error(
        `Another job is writing ${path.basename(files[taken])} right now. Wait for it, or give another name.`,
      );
    keys.forEach((key) => writing.add(key));
    const temps = files.map((file) => {
      const ext = path.extname(file);
      return path.join(
        path.dirname(file),
        `${path.basename(file, ext)}.friday-${process.pid}-part${ext}`,
      );
    });
    fs.mkdirSync(path.dirname(files[0]), { recursive: true });
    try {
      const extra = await make(temps);
      temps.forEach((tmp, i) => {
        if (!fs.existsSync(tmp) || !fs.statSync(tmp).size) throw new Error("Nothing was written.");
        fs.renameSync(tmp, files[i]);
      });
      return extra;
    } finally {
      keys.forEach((key) => writing.delete(key));
      for (const tmp of temps) fs.rmSync(tmp, { force: true });
    }
  }

  const resultOf = (file) => ({ out: file, bytes: fs.statSync(file).size });
  const sameKind = (item) => {
    const ext = path.extname(item.source).slice(1).toLowerCase();
    if (item.info.video) return VIDEO_OUT.has(ext) ? ext : "mp4";
    return AUDIO_OUT.has(ext) ? ext : "m4a";
  };

  const findQuiet = (step, item, input) =>
    step(
      F.silenceArgs(item.source, {
        noiseDb: input.level ?? -35,
        minSeconds: input.minSeconds ?? 0.6,
      }),
      {
        seconds: item.duration,
        keep: /silence_(start|end)/,
      },
    ).then((got) => T.silences(got.log, item.duration));

  /* ------------------------------------------------------------- actions */

  async function find_silence(input, ctx) {
    const item = await open(ctx, input, input.path, { audio: true });
    if (!item.ok) return item;
    if (input.probe) return { ok: true, probe: true, ready: true };
    return job(ctx, `Find silences: ${item.name}`, item.exe, async (step) => {
      const quiet = await findQuiet(step, item, input);
      const total = quiet.reduce((n, q) => n + q.end - q.start, 0);
      return {
        ok: true,
        duration: T.round(item.duration),
        count: quiet.length,
        silences: quiet.slice(0, 500).map((q) => ({
          start: T.round(q.start),
          end: T.round(q.end),
          seconds: T.round(q.end - q.start),
          at: T.clock(q.start),
        })),
        silentSeconds: T.round(total),
        answer: quiet.length
          ? `${quiet.length} quiet part${quiet.length === 1 ? "" : "s"}, ${span(total)} of ${span(item.duration)} (${Math.round((total / item.duration) * 100)}%). The first is at ${T.clock(quiet[0].start)}.`
          : "No quiet part that long. Try a higher level (-30) or a shorter length.",
      };
    });
  }

  async function cut_silence(input, ctx) {
    const item = await open(ctx, input, input.path, { audio: true });
    if (!item.ok) return item;
    const kinds = item.info.video ? VIDEO_OUT : AUDIO_OUT;
    const to = target(ctx, input, item.source, { suffix: "tight", ext: sameKind(item), kinds });
    if (!to.ok) return to;
    if (input.probe) return { ok: true, probe: true, ready: true, out: to.path };
    return job(ctx, `Cut silences: ${item.name}`, item.exe, async (step) => {
      const quiet = await findQuiet(step, item, input);
      const parts = T.keepParts(quiet, item.duration, Number(input.keep ?? 0.15));
      const kept = parts.reduce((n, p) => n + p.end - p.start, 0);
      if (!parts.length)
        return fail("The whole file is quiet at that level, so nothing was written.");
      if (item.duration - kept < 0.1)
        return {
          ok: true,
          changed: false,
          answer: "There is no silence to cut, so nothing was written.",
        };
      if (parts.length > MAX_PARTS)
        return fail(
          `That makes ${parts.length} cuts, more than ${MAX_PARTS}. Ask for longer silences only.`,
        );
      const version = await runner.run(item.exe, ["-version"], { timeoutMs: 15000 });
      // A build from the development line has no number ("N-117..."): it is newer than 7.
      const major = Number(/version n?(\d+)\./.exec(version.stdout)?.[1] ?? 99);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cut-"));
      try {
        const graph = path.join(dir, "graph.txt");
        fs.writeFileSync(
          graph,
          F.keepGraph(parts, { video: Boolean(item.info.video), audio: true }),
        );
        await produce([to.path], ([tmp]) =>
          step(
            F.keepArgs(item.source, graph, tmp, {
              video: Boolean(item.info.video),
              audio: true,
              ext: to.ext,
              major,
              overwrite: true,
            }),
            { seconds: kept },
          ),
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return {
        ok: true,
        ...resultOf(to.path),
        cuts: quiet.length,
        before: T.round(item.duration),
        after: T.round(kept),
        saved: T.round(item.duration - kept),
        answer: `Cut ${span(item.duration - kept)} of silence: ${span(item.duration)} is now ${span(kept)}. Saved as ${path.basename(to.path)}.`,
      };
    });
  }

  const findScenes = (step, item, threshold) =>
    step(F.scenesArgs(item.source, { threshold }), {
      seconds: item.duration,
      keep: /lavfi\.scd\.score/,
    }).then((got) => T.scenes(got.log));

  async function find_scenes(input, ctx) {
    const item = await open(ctx, input, input.path, { video: true });
    if (!item.ok) return item;
    if (input.probe) return { ok: true, probe: true, ready: true };
    return job(ctx, `Find scenes: ${item.name}`, item.exe, async (step) => {
      const threshold = { few: 20, normal: 10, many: 5 }[input.sensitivity || "normal"];
      const cuts = await findScenes(step, item, threshold);
      const starts = [{ at: 0, score: 0 }, ...cuts.filter((c) => c.at > 0.2)];
      const scenes = starts.map((s, i) => {
        const end = i + 1 < starts.length ? starts[i + 1].at : item.duration;
        return {
          start: T.round(s.at),
          end: T.round(end),
          seconds: T.round(end - s.at),
          at: T.clock(s.at),
        };
      });
      return {
        ok: true,
        duration: T.round(item.duration),
        count: scenes.length,
        scenes: scenes.slice(0, 500),
        answer:
          scenes.length === 1
            ? "One scene from start to end; no cut was found."
            : `${scenes.length} scenes. New ones start at ${scenes
                .slice(1, 9)
                .map((s) => s.at)
                .join(", ")}${scenes.length > 9 ? " and more" : ""}.`,
      };
    });
  }

  /** `start` and `end` of the owner as seconds inside the file: `{ start, seconds }`. */
  function range(input, duration) {
    const start = input.start === undefined ? 0 : A.parseTime(input.start);
    const end = input.end === undefined ? duration : A.parseTime(input.end);
    if (start === null || end === null) throw new Error("A time is seconds (90) or like 1:30.");
    if (start >= duration) throw new Error(`The file ends at ${T.clock(duration)}.`);
    if (end <= start) throw new Error("The end must be after the start.");
    return { start, seconds: Math.min(end, duration) - start };
  }

  async function vertical_clip(input, ctx) {
    const item = await open(ctx, input, input.path, { video: true });
    if (!item.ok) return item;
    const { start, seconds } = range(input, item.duration);
    const to = target(ctx, input, item.source, {
      suffix: "vertical",
      ext: "mp4",
      kinds: new Set(["mp4", "mov"]),
    });
    if (!to.ok) return to;
    if (input.probe) return { ok: true, probe: true, ready: true, out: to.path };
    return job(ctx, `Vertical clip: ${item.name}`, item.exe, async (step) => {
      await produce([to.path], ([tmp]) =>
        step(
          F.verticalArgs(item.source, tmp, {
            start,
            seconds,
            style: input.style,
            focus: input.focus,
            overwrite: true,
          }),
          { seconds },
        ),
      );
      return {
        ok: true,
        ...resultOf(to.path),
        width: 1080,
        height: 1920,
        seconds: T.round(seconds),
        answer: `A 9:16 clip of ${span(seconds)} is saved as ${path.basename(to.path)}.${seconds > 180 ? " YouTube Shorts take at most 3 minutes." : ""}`,
      };
    });
  }

  /** Short titles for the parts from the owner's own model, one line each; null when it cannot or may not. */
  async function titlesFor(parts, ctx) {
    const listed = parts.map((p, i) => `${i + 1}. ${p.words.slice(0, 900)}`).join("\n\n");
    const got = await ask(
      ctx && ctx.services && ctx.services.kernelMethod,
      `The input is a video's words in ${parts.length} numbered parts. Write one chapter title for each part, 2 to 6 words, in the language of the words. One line per part: the number, a dot, the title.`,
      listed,
    );
    if (!got.ok) return null;
    const lines = got.text
      .split(/\r?\n/)
      .map((l) =>
        /^\s*\d+[.)]\s*(.+)$/
          .exec(l)?.[1]
          .replace(/[*"“”]/g, "")
          .trim()
          .slice(0, 100),
      )
      .filter(Boolean);
    return lines.length === parts.length ? lines : null;
  }

  async function chapters(input, ctx) {
    const finish = (list, duration, extra = {}) => {
      const problems = T.chapterProblems(list, duration);
      const text = list
        .filter((c) => c.at !== null)
        .map((c) => `${T.clock(c.at)} ${c.title}`.trim())
        .join("\n");
      return {
        ok: true,
        valid: !problems.length,
        problems,
        chapters: list.map((c) => ({ at: c.at === null ? c.bad : T.clock(c.at), title: c.title })),
        text,
        ...extra,
        answer: problems.length
          ? `These chapters would not work on YouTube: ${problems.join(" ")}`
          : `${list.length} chapters that follow YouTube's rules. Paste them into the description:\n${text}${extra.note ? `\n${extra.note}` : ""}`,
      };
    };
    if (input.probe) return { ok: true, probe: true, ready: true };
    let item = null;
    if (input.path) {
      item = await open(ctx, input, input.path);
      if (!item.ok) return item;
    }
    if (input.text) return finish(T.chapterList(input.text), item ? item.duration : null);
    if (!input.srt && !item)
      return fail("Give chapters to check (text), a subtitle file (srt) or the video (path).");
    let words = [];
    if (input.srt) {
      const file = readable(ctx, input, input.srt, "the subtitle file");
      if (!file.ok) return file;
      if (fs.statSync(file.path).size > 5 * 1024 * 1024)
        return fail("That subtitle file is over 5 MB.");
      words = T.cues(T.subtitleText(fs.readFileSync(file.path)));
      if (!words.length) return fail("There are no captions in that file.");
    }
    const duration = item ? item.duration : words[words.length - 1].end;
    if (duration < 30)
      return fail(
        "YouTube needs 3 chapters of 10 seconds or more, so a video under 30 seconds cannot have them.",
      );
    const count = Math.min(
      Math.floor(duration / 10),
      Math.max(3, Number(input.count) || Math.min(12, Math.round(duration / 150))),
    );
    let breaks;
    if (words.length)
      breaks = words.slice(1).map((cue, i) => ({
        at: cue.start,
        // A pause, or a sentence that ended, is where a new subject may begin.
        weight:
          Math.min(3, Math.max(0, cue.start - words[i].end)) +
          (/[.?!।]["”']?$/.test(words[i].text) ? 0.5 : 0),
      }));
    else {
      const got = await job(ctx, `Find chapters: ${item.name}`, item.exe, async (step) => {
        const cuts = item.info.video ? await findScenes(step, item, 10) : [];
        const quiet = item.info.audio ? await findQuiet(step, item, { minSeconds: 0.8 }) : [];
        return {
          ok: true,
          breaks: [
            ...cuts.map((c) => ({ at: c.at, weight: c.score / 50 })),
            ...quiet.map((q) => ({ at: q.end, weight: Math.min(3, q.end - q.start) })),
          ],
        };
      });
      if (!got.ok) return got;
      breaks = got.breaks;
    }
    let starts = T.chapterStarts(breaks, duration, count);
    // Too few natural breaks: even spacing still gives a draft that YouTube accepts.
    if (starts.length < 3)
      starts = Array.from({ length: count }, (_x, i) => Math.floor((duration / count) * i));
    const parts = starts.map((at, i) => ({
      at,
      words: words
        .filter((w) => w.start >= at - 0.5 && w.start < (starts[i + 1] ?? Infinity) - 0.5)
        .map((w) => w.text)
        .join(" "),
    }));
    const named = words.length ? await titlesFor(parts, ctx) : null;
    const list = parts.map((part, i) => ({
      at: part.at,
      title:
        named?.[i] ||
        part.words
          .split(/\s+/)
          .slice(0, 6)
          .join(" ")
          .replace(/[,.;:!?।]+$/, "") ||
        `Part ${i + 1}`,
    }));
    return finish(list, duration, {
      draft: true,
      titles: named ? "model" : words.length ? "first words" : "numbers",
      note: named
        ? "The titles are a draft; read them once."
        : words.length
          ? "The titles are only the first words of each part; write your own."
          : "Without subtitles I cannot know the subjects: write your own titles.",
    });
  }

  async function clean_voice(input, ctx) {
    const item = await open(ctx, input, input.path, { audio: true });
    if (!item.ok) return item;
    const kinds = item.info.video ? new Set(["mp4", "mkv", "mov"]) : AUDIO_OUT;
    const ext = sameKind(item);
    const to = target(ctx, input, item.source, {
      suffix: "clean",
      ext: ext === "webm" ? "mkv" : ext,
      kinds,
    });
    if (!to.ok) return to;
    if (input.probe) return { ok: true, probe: true, ready: true, out: to.path };
    return job(ctx, `Clean voice: ${item.name}`, item.exe, async (step) => {
      const level = Number(input.level ?? -16);
      const got = await produce([to.path], ([tmp]) =>
        step(
          F.cleanVoiceArgs(item.source, tmp, {
            strength: input.strength,
            target: level,
            video: Boolean(item.info.video),
            ext: to.ext,
            overwrite: true,
          }),
          { seconds: item.duration },
        ),
      );
      const measured = A.parseLoudnormJson(got.log);
      const lufs = measured
        ? { before: Number(measured.input_i), after: Number(measured.output_i) }
        : null;
      return {
        ok: true,
        ...resultOf(to.path),
        ...(lufs ? { lufs } : {}),
        answer: `The voice is cleaned${lufs ? ` and levelled from ${lufs.before} to ${lufs.after} LUFS` : ""}. Saved as ${path.basename(to.path)}. Listen once: if it sounds hollow, use strength "light".`,
      };
    });
  }

  async function duck_music(input, ctx) {
    const item = await open(ctx, input, input.path, { audio: true });
    if (!item.ok) return item;
    const music = await open(ctx, input, input.music, { audio: true });
    if (!music.ok) return music;
    const kinds = item.info.video ? new Set(["mp4", "mkv", "mov"]) : AUDIO_OUT;
    const ext = sameKind(item);
    const to = target(ctx, input, item.source, {
      suffix: "music",
      ext: ext === "webm" ? "mkv" : ext,
      kinds,
    });
    if (!to.ok) return to;
    if (path.resolve(to.path) === path.resolve(music.source))
      return fail("That would replace the music file.");
    if (input.probe) return { ok: true, probe: true, ready: true, out: to.path };
    return job(ctx, `Music under ${item.name}`, item.exe, async (step) => {
      await produce([to.path], ([tmp]) =>
        step(
          F.duckArgs(item.source, music.source, tmp, {
            musicDb: Number(input.musicDb ?? -10),
            seconds: item.duration,
            video: Boolean(item.info.video),
            ext: to.ext,
            overwrite: true,
          }),
          { seconds: item.duration },
        ),
      );
      return {
        ok: true,
        ...resultOf(to.path),
        seconds: T.round(item.duration),
        answer: `${path.basename(music.source)} now plays under the voice and drops when someone speaks. Saved as ${path.basename(to.path)}. Use music you have the right to use.`,
      };
    });
  }

  async function join_with_intro(input, ctx) {
    if (!input.intro && !input.outro) return fail("Give an intro, an outro or both.");
    const main = await open(ctx, input, input.path, { video: true });
    if (!main.ok) return main;
    const files = [];
    for (const wanted of [input.intro, null, input.outro]) {
      if (wanted === undefined || wanted === "") continue;
      const item = wanted === null ? main : await open(ctx, input, wanted, { video: true });
      if (!item.ok) return item;
      files.push(item);
    }
    const fade = Number(input.fade ?? 0.5);
    const short = files.find((f) => f.duration <= fade * 2);
    if (fade > 0 && short) return fail(`${short.name} is too short for a ${fade} s fade.`);
    const to = target(ctx, input, main.source, {
      suffix: "final",
      ext: "mp4",
      kinds: new Set(["mp4", "mkv", "mov"]),
    });
    if (!to.ok) return to;
    if (files.some((f) => path.resolve(f.source) === path.resolve(to.path)))
      return fail("That would replace one of the clips. Give another name.");
    if (input.probe) return { ok: true, probe: true, ready: true, out: to.path };
    const even = (n) => Math.max(2, Math.round(n / 2) * 2);
    const seconds = files.reduce((n, f) => n + f.duration, 0) - fade * (files.length - 1);
    return job(ctx, `Intro and outro: ${main.name}`, main.exe, async (step) => {
      // The shown size, so a phone video that is stored on its side keeps its shape.
      const size = await shownSize(ctx, main);
      await produce([to.path], ([tmp]) =>
        step(
          F.joinArgs(
            files.map((f) => ({
              path: f.source,
              seconds: f.duration,
              audio: Boolean(f.info.audio),
            })),
            tmp,
            {
              width: even(size.width),
              height: even(size.height),
              fps: Math.min(60, Math.max(10, main.info.video.fps || 30)),
              fade,
              overwrite: true,
            },
          ),
          { seconds },
        ),
      );
      return {
        ok: true,
        ...resultOf(to.path),
        parts: files.map((f) => f.name),
        seconds: T.round(seconds),
        answer: `Joined ${files.map((f) => f.name).join(" + ")} (${span(seconds)}). Saved as ${path.basename(to.path)}.`,
      };
    });
  }

  /** Width and height as a player shows them (a rotation stored in the file swaps them). */
  async function shownSize(ctx, item) {
    const { width, height } = item.info.video;
    const fp = await binary(ctx, FFPROBE);
    if (!fp.ok) return { width, height };
    const got = await runner.run(
      fp.exe,
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream_side_data=rotation",
        "-of",
        "default=nw=1:nk=1",
        item.source,
      ],
      { timeoutMs: 60000 },
    );
    const turned = Math.abs(Number(String(got.stdout).trim().split(/\s+/)[0]) || 0) % 180 === 90;
    return turned ? { width: height, height: width } : { width, height };
  }

  async function captions_style(input, ctx) {
    const file = readable(ctx, input, input.srt, "the subtitle file (SRT or VTT)");
    if (!file.ok) return file;
    if (fs.statSync(file.path).size > 5 * 1024 * 1024)
      return fail("That subtitle file is over 5 MB.");
    const cues = T.cues(T.subtitleText(fs.readFileSync(file.path)));
    if (!cues.length) return fail("There are no captions in that file.");
    let item = null;
    if (input.path) {
      item = await open(ctx, input, input.path, { video: true });
      if (!item.ok) return item;
    }
    const size = item
      ? await shownSize(ctx, item)
      : input.shape === "vertical"
        ? { width: 1080, height: 1920 }
        : { width: 1920, height: 1080 };
    const made = C.toAss(cues, {
      ...size,
      style: input.style,
      size: input.size,
      position: input.position,
      font: input.font,
      platform,
    });
    const to = item
      ? target(ctx, input, item.source, {
          suffix: "captioned",
          ext: "mp4",
          kinds: new Set(["mp4", "mkv", "mov"]),
        })
      : target(ctx, input, file.path, { suffix: "styled", ext: "ass", kinds: new Set(["ass"]) });
    if (!to.ok) return to;
    if (input.probe) return { ok: true, probe: true, ready: true, out: to.path };
    const captions = cues.length === 1 ? "1 caption is" : `${cues.length} captions are`;
    const done = (out, answer) => ({
      ok: true,
      ...resultOf(out),
      captions: cues.length,
      font: made.font,
      answer: `${answer} The font is ${made.font}${made.hindi ? ", which draws Hindi" : ""}.`,
    });
    if (!item) {
      await produce([to.path], async ([tmp]) => fs.writeFileSync(tmp, made.body, "utf8"));
      return done(to.path, `${captions} saved as ${path.basename(to.path)}.`);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-captions-"));
    try {
      fs.writeFileSync(path.join(dir, "captions.ass"), made.body, "utf8");
      return await job(ctx, `Captions: ${item.name}`, item.exe, async (step) => {
        await produce([to.path], ([tmp]) =>
          step(F.burnArgs(item.source, tmp, { overwrite: true }), {
            cwd: dir,
            seconds: item.duration,
          }),
        );
        return done(to.path, `${captions} now part of the picture in ${path.basename(to.path)}.`);
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async function best_frames(input, ctx) {
    const item = await open(ctx, input, input.path, { video: true });
    if (!item.ok) return item;
    const count = Number(input.count) || 5;
    const rt = runtime(ctx);
    const stem = path.basename(item.source, path.extname(item.source));
    const where = input.folder
      ? rt.resolveWrite(scope(ctx, input), input.folder)
      : rt.resolveWrite(scope(ctx, input), path.join(path.dirname(item.source), `${stem}-frames`));
    if (!where.ok) return where;
    if (input.probe) return { ok: true, probe: true, ready: true, folder: where.path };
    return job(ctx, `Best frames: ${item.name}`, item.exe, async (step) => {
      const got = await step(F.framesArgs(item.source, { seconds: item.duration }), {
        seconds: item.duration,
        keep: /pts_time|lavfi\.(blur|signalstats\.(YAVG|YLOW|YHIGH|SATAVG|YDIF))=/,
      });
      const best = T.bestFrames(T.frames(got.out), count);
      if (!best.length) return fail("No frame could be measured in this video.");
      const files = best.map((b) =>
        path.join(
          where.path,
          `${stem}-${T.clock(b.at).replace(/:/g, "-")}-${String(Math.round((b.at % 1) * 100)).padStart(2, "0")}.jpg`,
        ),
      );
      const there = files.find((f) => fs.existsSync(f));
      if (there && !input.overwrite)
        return fail(
          `${path.basename(there)} already exists. Say overwrite, or give another folder.`,
          { exists: true },
        );
      await produce(files, async (temps) => {
        for (const [i, tmp] of temps.entries())
          await step(F.frameArgs(item.source, tmp, best[i].at, { overwrite: true }));
      });
      return {
        ok: true,
        folder: where.path,
        frames: best.map((b, i) => ({
          file: files[i],
          at: T.clock(b.at),
          seconds: b.at,
          score: b.score,
        })),
        answer: `${best.length} sharp frame${best.length === 1 ? "" : "s"} for a thumbnail, from ${best.map((b) => T.clock(b.at)).join(", ")}, are in ${path.basename(where.path)}.`,
      };
    });
  }

  async function upload_check(input, ctx) {
    const item = await open(ctx, input, input.path, { video: true });
    if (!item.ok) return item;
    if (input.probe) return { ok: true, probe: true, ready: true };
    const place = input.target || "youtube";
    return job(ctx, `Upload check: ${item.name}`, item.exe, async (step) => {
      const checks = [];
      const add = (name, state, detail) => checks.push({ name, state, detail });
      const { info, duration } = item;
      const { width, height } = await shownSize(ctx, item);
      const shape = width === height ? "square" : width > height ? "wide" : "vertical";
      const ratio = width / height;
      add(
        "Size",
        info.bytes > 256 * 1024 ** 3 && place !== "reels" ? "fail" : "ok",
        `${mb(info.bytes)} MB`,
      );
      if (place === "youtube")
        add(
          "Length",
          duration > 12 * HOUR ? "fail" : duration > 15 * 60 ? "note" : "ok",
          `${T.clock(duration)}${duration > 12 * HOUR ? "; the limit is 12 hours" : duration > 15 * 60 ? "; over 15 minutes needs a verified channel" : ""}`,
        );
      else if (place === "shorts")
        add(
          "Length",
          duration > 180 ? "fail" : "ok",
          `${T.clock(duration)}${duration > 180 ? "; a Short is at most 3 minutes" : ""}`,
        );
      else
        add(
          "Length",
          "note",
          `${T.clock(duration)}; Instagram changes its limit, so check it in the app`,
        );
      const small = Math.min(width, height) < 720;
      if (place === "youtube")
        add(
          "Picture",
          small ? "warn" : "ok",
          `${width}x${height}, ${shape}${small ? "; below 720p it looks soft" : ""}`,
        );
      else if (place === "shorts")
        add(
          "Picture",
          ratio > 1 ? "fail" : small ? "warn" : "ok",
          `${width}x${height}, ${shape}${ratio > 1 ? "; a Short must be vertical or square (use vertical_clip)" : ""}`,
        );
      else
        add(
          "Picture",
          small || ratio > 1.92 || ratio < 0.56 ? "fail" : ratio > 0.6 ? "warn" : "ok",
          `${width}x${height}, ${shape}${small ? "; Reels need 720 pixels or more" : ratio > 0.6 ? "; 9:16 fills the screen (use vertical_clip)" : ""}`,
        );
      const fps = info.video.fps;
      if (place === "reels")
        add(
          "Frame rate",
          fps && fps < 29.9 ? "warn" : "ok",
          `${fps || "?"} fps${fps && fps < 29.9 ? "; Reels ask for 30 or more" : ""}`,
        );
      else add("Frame rate", fps && fps > 60.5 ? "warn" : "ok", `${fps || "?"} fps`);
      const ext = path.extname(item.source).slice(1).toLowerCase();
      add(
        "Format",
        ext === "mp4" && info.video.codec === "h264" ? "ok" : "warn",
        `${ext || "?"}, ${info.video.codec}${info.audio ? ` and ${info.audio.codec}` : ""}${ext === "mp4" && info.video.codec === "h264" ? "" : "; MP4 with H.264 is the safest"}`,
      );
      const quick = startsFast(item.source);
      if (quick !== null)
        add(
          "Fast start",
          quick ? "ok" : "warn",
          quick
            ? "the index is at the front"
            : "the index is at the end; a new export with fast start is processed sooner",
        );
      if (info.audio) {
        const heard = await step(A.loudnessArgs(item.source), { seconds: duration });
        const { integratedLufs: lufs, truePeakDbfs: peak } = A.parseEbur128(heard.log);
        if (lufs === null || lufs < -60) add("Loudness", "fail", "the sound is silent");
        else {
          const quiet = lufs < -20;
          const loud = lufs > -9;
          add(
            "Loudness",
            quiet || loud ? "warn" : "ok",
            `${lufs} LUFS${quiet ? "; quiet, near -14 is usual (use clean_voice)" : loud ? "; very loud, players turn it down" : ""}`,
          );
        }
        if (peak !== null)
          add(
            "Peak",
            peak > -0.1 ? "warn" : "ok",
            `${peak} dBFS${peak > -0.1 ? "; it may crackle" : ""}`,
          );
        const quiet = await findQuiet(step, item, { level: -50, minSeconds: 3 });
        const opening = quiet.find((q) => q.start < 0.1);
        if (opening) add("Opening", "warn", `silent for the first ${span(opening.end)}`);
      } else add("Sound", "warn", "there is no sound");
      const dark = T.blacks(
        (await step(F.blackArgs(item.source), { seconds: duration, keep: /black_start/ })).log,
      );
      const middle = dark.filter((d) => d.start > 1 && d.end < duration - 1);
      const first = dark.find((d) => d.start < 0.1);
      if (first)
        add("Black start", "warn", `the picture is black for the first ${span(first.end)}`);
      add(
        "Black frames",
        middle.length ? "warn" : "ok",
        middle.length
          ? `black at ${middle
              .slice(0, 6)
              .map((d) => T.clock(d.start))
              .join(", ")}`
          : "none in the middle",
      );
      const wrong = checks.filter((c) => c.state === "fail");
      const look = checks.filter((c) => c.state === "warn");
      return {
        ok: true,
        target: place,
        ready: !wrong.length,
        checks,
        answer: wrong.length
          ? `Not ready for ${place}: ${wrong.map((c) => `${c.name}: ${c.detail}`).join(". ")}.`
          : look.length
            ? `It can go to ${place}, but look at: ${look.map((c) => `${c.name}: ${c.detail}`).join(". ")}.`
            : `Ready for ${place}: ${T.clock(duration)}, ${width}x${height}, ${mb(info.bytes)} MB, nothing to fix.`,
      };
    });
  }

  async function split_parts(input, ctx) {
    const item = await open(ctx, input, input.path);
    if (!item.ok) return item;
    const ways = ["parts", "minutes", "at"].filter((k) => input[k] !== undefined);
    if (ways.length !== 1)
      return fail("Say one of: how many parts, minutes per part, or the times to cut at.");
    let edges;
    if (input.parts)
      edges = Array.from(
        { length: input.parts - 1 },
        (_x, i) => (item.duration / input.parts) * (i + 1),
      );
    else if (input.minutes) {
      edges = [];
      for (let t = input.minutes * 60; t < item.duration - 0.5; t += input.minutes * 60)
        edges.push(t);
    } else {
      edges = input.at.map((t) => A.parseTime(t));
      if (edges.includes(null)) return fail("A time is seconds (90) or like 1:30.");
      edges = [...new Set(edges)].sort((a, b) => a - b);
      if (edges.some((t) => t <= 0 || t >= item.duration))
        return fail(`The times must be inside the file (${T.clock(item.duration)}).`);
    }
    if (!edges.length)
      return fail(`The file is only ${span(item.duration)} long, so there is nothing to split.`);
    if (edges.length >= 200) return fail("That makes more than 200 parts.");
    const marks = [0, ...edges, item.duration];
    if (marks.some((t, i) => i && t - marks[i - 1] < 0.5))
      return fail("A part would be shorter than half a second.");
    const rt = runtime(ctx);
    const own = path.extname(item.source).slice(1).toLowerCase();
    const ext = input.exact ? sameKind(item) : own;
    const stem = path.basename(item.source, path.extname(item.source));
    const dir = input.folder || path.dirname(item.source);
    const width = Math.max(2, String(marks.length - 1).length);
    const files = [];
    for (let i = 1; i < marks.length; i += 1) {
      const got = rt.outputPath(scope(ctx, input), item.source, {
        out: path.join(dir, `${stem}-part-${String(i).padStart(width, "0")}.${ext}`),
        overwrite: input.overwrite === true,
      });
      if (!got.ok) return got;
      files.push(got.path);
    }
    if (input.probe) return { ok: true, probe: true, ready: true, parts: files };
    return job(ctx, `Split: ${item.name}`, item.exe, async (step) => {
      const fp = await binary(ctx, FFPROBE);
      const lengths = [];
      let again = 0;
      await produce(files, async (temps) => {
        for (const [i, tmp] of temps.entries()) {
          const seconds = marks[i + 1] - marks[i];
          const cut = (exact) =>
            step(
              F.partArgs(item.source, tmp, {
                start: marks[i],
                seconds,
                exact,
                video: Boolean(item.info.video),
                ext,
                overwrite: true,
              }),
              { seconds },
            );
          const length = async () => {
            const got = await runner.run(fp.exe, A.probeArgs(tmp), { timeoutMs: 60000 });
            try {
              return A.summarizeProbe(JSON.parse(got.stdout)).duration || seconds;
            } catch {
              return seconds;
            }
          };
          await cut(input.exact === true);
          let made = await length();
          // A copy starts at a key frame. When that is more than a second early, this part is encoded instead.
          if (!input.exact && item.info.video && made > seconds + 1 && VIDEO_OUT.has(ext)) {
            await cut(true);
            made = await length();
            again += 1;
          }
          lengths.push(made);
        }
      });
      return {
        ok: true,
        count: files.length,
        parts: files.map((file, i) => ({
          file,
          start: T.clock(marks[i]),
          seconds: T.round(lengths[i]),
        })),
        answer: `${files.length} parts are saved in ${path.basename(path.dirname(files[0]))}, ${path.basename(files[0])} first.${input.exact || !item.info.video ? "" : ` The cuts are within a second of the times${again ? ` (${again} part${again === 1 ? "" : "s"} had to be encoded again)` : ""}; ask for exact cuts if that matters.`}`,
      };
    });
  }

  const ACTIONS = {
    find_silence,
    cut_silence,
    find_scenes,
    vertical_clip,
    chapters,
    clean_voice,
    duck_music,
    join_with_intro,
    captions_style,
    best_frames,
    upload_check,
    split_parts,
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

module.exports = { run: shipped.run, actions: shipped.actions, create, startsFast };
