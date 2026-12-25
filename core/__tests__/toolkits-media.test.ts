/**
 * Media and downloads toolkits: Image Studio, Audio & Video Studio, Screen Recorder and the Downloads Manager.
 *
 * The FFmpeg, ffprobe and yt-dlp argument lists are pinned as golden arrays (never a command line), the parsers run on
 * fixture text, the screen recorder refuses while the screen-vision switch is off, never picks a microphone, and Stop
 * everything finishes a recording with `q`. Long work is a toolkit job: a halted FRIDAY starts none, and stopAll pauses
 * downloads. Where FFmpeg is on this machine, a few edits run for real on a generated clip (a visible skip otherwise).
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const A = require_("../../tools/media/av-studio/lib/args.cjs");
const R = require_("../../tools/media/av-studio/lib/run.cjs");
const RA = require_("../../tools/media/screen-recorder/lib/record-args.cjs");
const avStudio = require_("../../tools/media/av-studio/index.cjs");
const recorder = require_("../../tools/media/screen-recorder/index.cjs");
const downloads = require_("../../tools/network/downloads/index.cjs");
const imageStudio = require_("../../tools/media/image-studio/index.cjs");
const { createJobs } = require_("../../electron/toolkit-jobs.cjs");
const { createRuntime } = require_("../../electron/toolkit-runtime.cjs");

const temps: string[] = [];
function tempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-media-"));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
const ctxFor = (ws: string, extra: Record<string, unknown> = {}) => ({
  root: ws,
  folders: { workspace: ws, read: [], write: [], readOnly: [] },
  ...extra,
});
const manifest = (rel: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "tools", rel, "tool.json"), "utf8"));

/** A runtime with a fake `which` (ffmpeg and ffprobe present, everything else missing unless named). */
function fakeRuntime(present: string[] = ["ffmpeg", "ffprobe"]) {
  return createRuntime({
    which: async (bin: string) => (present.includes(bin) ? `/fake/bin/${bin}` : null),
    lookup: async (host: string) =>
      host === "lan.example" ? [{ address: "10.0.0.5" }] : [{ address: "93.184.215.14" }],
    catalogFile: path.join(ROOT, "config", "agent-toolkit.json"),
  });
}

/** A runner that records each start and finishes as told (writing the output file for an edit). */
function fakeRunner({ write = true, holdOpen = false } = {}) {
  const calls: { exe: string; args: string[]; opts: any; stopped: string | null }[] = [];
  const start = (exe: string, args: string[], opts: any = {}) => {
    const call = { exe, args, opts, stopped: null as string | null };
    calls.push(call);
    let finish: (value: any) => void = () => {};
    const done = new Promise((resolve) => (finish = resolve));
    const out = args[args.length - 1];
    if (!holdOpen) {
      if (write && out && out !== "-" && path.isAbsolute(out))
        fs.writeFileSync(out, "x".repeat(10));
      finish({ ok: true, code: 0, stdout: "", stderr: "" });
    }
    return {
      done,
      stop: (why = "stopped") => {
        call.stopped = why;
        finish({ ok: false, code: 255, stdout: "", stderr: "", stopped: why });
      },
    };
  };
  return {
    calls,
    start,
    run: (exe: string, args: string[], opts?: any) => start(exe, args, opts).done,
  };
}

/* -------------------------------------------------------------- golden FFmpeg arguments */

describe("Audio & Video Studio: argument builders (golden)", () => {
  it("trims with a stream copy, or re-encodes for an exact cut", () => {
    expect(A.trimArgs("in.mp4", "out.mp4", { start: "0:10", end: "0:40" })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-ss",
      "10",
      "-i",
      "in.mp4",
      "-t",
      "30",
      "-c",
      "copy",
      "-avoid_negative_ts",
      "make_zero",
      "out.mp4",
    ]);
    expect(A.trimArgs("in.mp4", "out.mkv", { start: 5, copy: false, overwrite: true })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-y",
      "-ss",
      "5",
      "-i",
      "in.mp4",
      "out.mkv",
    ]);
    expect(() => A.trimArgs("in.mp4", "out.mp4", { start: "1:00", end: "0:30" })).toThrow(
      /after the start/,
    );
  });

  it("converts to audio and video targets with fixed codecs", () => {
    expect(A.convertArgs("a.wav", "a.mp3", { to: "mp3", quality: "high" })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-i",
      "a.wav",
      "-vn",
      "-c:a",
      "libmp3lame",
      "-q:a",
      "0",
      "a.mp3",
    ]);
    expect(A.convertArgs("v.mov", "v.mp4", { to: "mp4" })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-i",
      "v.mov",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      "v.mp4",
    ]);
    expect(A.extractAudioArgs("v.mp4", "v.m4a", { to: "m4a" })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-i",
      "v.mp4",
      "-vn",
      "-map",
      "0:a:0",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "v.m4a",
    ]);
    expect(A.AUDIO_TARGETS).toEqual(["mp3", "m4a", "wav", "ogg", "flac"]);
    expect(A.VIDEO_TARGETS).toEqual(["mp4", "mkv", "webm", "gif"]);
  });

  it("makes a GIF with palettegen and paletteuse", () => {
    expect(A.gifArgs("v.mp4", "v.gif", { start: 5, seconds: 4, width: 320 })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-ss",
      "5",
      "-t",
      "4",
      "-i",
      "v.mp4",
      "-filter_complex",
      "fps=12,scale=320:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5",
      "-loop",
      "0",
      "v.gif",
    ]);
  });

  it("normalises in two passes (measure, then apply the measured values linearly)", () => {
    expect(A.loudnormMeasureArgs("p.wav", -16)).toEqual([
      "-hide_banner",
      "-nostdin",
      "-nostats",
      "-i",
      "p.wav",
      "-map",
      "0:a:0",
      "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
      "-f",
      "null",
      "-",
    ]);
    const measured = {
      input_i: "-21.75",
      input_tp: "-18.10",
      input_lra: "0.00",
      input_thresh: "-31.75",
      target_offset: "0.02",
    };
    expect(A.loudnormApplyArgs("p.wav", "p-n.wav", -16, measured)).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-i",
      "p.wav",
      "-vn",
      "-map",
      "0:a:0",
      "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=-21.75:measured_TP=-18.10:measured_LRA=0.00:measured_thresh=-31.75:offset=0.02:linear=true:print_format=summary",
      "-ar",
      "48000",
      "-c:a",
      "pcm_s16le",
      "p-n.wav",
    ]);
  });

  it("joins with the concat demuxer and a quoted list file", () => {
    expect(A.concatList(["C:\\clips\\a.mp4", "it's.mp4"])).toBe(
      "file 'C:/clips/a.mp4'\nfile 'it'\\''s.mp4'\n",
    );
    expect(A.mergeArgs("list.txt", "out.mp4")).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "list.txt",
      "-c",
      "copy",
      "out.mp4",
    ]);
  });

  it("plans a size target as a bitrate, refuses an impossible one, and bounds speed", () => {
    const args = A.compressVideoArgs("v.mp4", "s.mp4", { targetMB: 25, duration: 100 });
    expect(args.slice(args.indexOf("-b:v"), args.indexOf("-b:v") + 6)).toEqual([
      "-b:v",
      "1920k",
      "-maxrate",
      "2880k",
      "-bufsize",
      "3840k",
    ]);
    expect(() => A.compressVideoArgs("v.mp4", "s.mp4", { targetMB: 1, duration: 600 })).toThrow(
      /too small/,
    );
    expect(A.compressVideoArgs("v.mp4", "s.mp4", { crf: 99 })).toContain("35");
    expect(() => A.speedArgs("v.mp4", "f.mp4", { factor: 3 })).toThrow(/0.5 and 2/);
    expect(A.speedArgs("a.mp3", "f.mp3", { factor: 1.5 })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-i",
      "a.mp3",
      "-af",
      "atempo=1.5",
      "f.mp3",
    ]);
    expect(A.resizeVideoArgs("v.mp4", "r.mp4", { height: 720 })).toContain("scale=-2:720");
    expect(A.volumeArgs("a.wav", "b.wav", { gainDb: -3 })).toContain("volume=-3dB");
  });

  it("fades audio (and video when there is video) and refuses a fade longer than the file", () => {
    expect(A.fadeArgs("s.mp3", "f.mp3", { fadeIn: 2, fadeOut: 3, duration: 10 })).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-i",
      "s.mp3",
      "-af",
      "afade=t=in:st=0:d=2,afade=t=out:st=7:d=3",
      "f.mp3",
    ]);
    expect(() => A.fadeArgs("s.mp3", "f.mp3", { fadeOut: 20, duration: 10 })).toThrow(
      /longer than the file/,
    );
    expect(() => A.fadeArgs("s.mp3", "f.mp3", { duration: 10 })).toThrow(/fade in or a fade out/);
  });

  it("burns subtitles from a fixed file name, never a path inside the filter", () => {
    const args = A.burnSubtitlesArgs("C:\\a b\\v.mp4", "o.mp4");
    expect(args).toContain("subtitles=subs.srt");
    expect(args[args.indexOf("-vf") + 1]).toBe("subtitles=subs.srt");
  });

  it("downloads one item with yt-dlp: no config file, no playlist, no --exec, the address after --", () => {
    const args = A.ytdlpArgs("https://example.com/v", "D:\\FRIDAY\\downloads\\media", {
      kind: "audio",
      ffmpegDir: "C:\\ff",
    });
    expect(args).toEqual([
      "--ignore-config",
      "--no-playlist",
      "--no-exec",
      "--restrict-filenames",
      "--no-mtime",
      "--newline",
      "--no-colors",
      "-P",
      "D:\\FRIDAY\\downloads\\media",
      "-o",
      "%(title).80B [%(id)s] audio.%(ext)s",
      "--print",
      "after_move:filepath",
      "--ffmpeg-location",
      "C:\\ff",
      "-f",
      "bestaudio/best",
      "-x",
      "--audio-format",
      "mp3",
      "--audio-quality",
      "0",
      "--",
      "https://example.com/v",
    ]);
    const video = A.ytdlpArgs("https://example.com/v", "dir");
    expect(video.slice(-6)).toEqual([
      "-f",
      "bv*+ba/b",
      "--merge-output-format",
      "mp4",
      "--",
      "https://example.com/v",
    ]);
    expect(video).not.toContain("--exec");
  });
});

describe("Audio & Video Studio: parsers", () => {
  it("reads times as seconds and writes FFmpeg and SRT times", () => {
    expect(A.parseTime("01:02:03.5")).toBe(3723.5);
    expect(A.parseTime("1:30")).toBe(90);
    expect(A.parseTime("42")).toBe(42);
    expect(A.parseTime(7.25)).toBe(7.25);
    expect(A.parseTime("1:75")).toBeNull();
    expect(A.parseTime("soon")).toBeNull();
    expect(A.formatTime(3723.5)).toBe("01:02:03.500");
    expect(A.srtTime(61.007)).toBe("00:01:01,007");
  });

  it("parses the loudnorm JSON and the ebur128 summary", () => {
    const stderr = `[Parsed_loudnorm_0 @ 0x1]\n{\n\t"input_i" : "-21.75",\n\t"input_tp" : "-18.10",\n\t"input_lra" : "0.00",\n\t"input_thresh" : "-31.75",\n\t"output_i" : "-16.0",\n\t"target_offset" : "0.02"\n}\n`;
    expect(A.parseLoudnormJson(stderr)).toMatchObject({ input_i: "-21.75", target_offset: "0.02" });
    expect(A.parseLoudnormJson("no json here")).toBeNull();
    expect(A.parseLoudnormJson('{"input_i": "x"}')).toBeNull();
    const summary = `Summary:\n\n  Integrated loudness:\n    I:         -21.7 LUFS\n    Threshold: -31.7 LUFS\n\n  Loudness range:\n    LRA:         0.0 LU\n\n  True peak:\n    Peak:      -18.1 dBFS`;
    expect(A.parseEbur128(summary)).toEqual({
      integratedLufs: -21.7,
      rangeLu: 0,
      truePeakDbfs: -18.1,
      threshold: -31.7,
      found: true,
    });
  });

  it("cuts speech into pieces at silences and writes an SRT", () => {
    const stderr =
      "[silencedetect] silence_start: 8\n[silencedetect] silence_end: 9 | silence_duration: 1\n";
    const pieces = A.speechPieces(stderr, 30, { maxSeconds: 20 });
    expect(pieces).toEqual([
      { start: 0, end: 8.5 },
      { start: 8.5, end: 28.5 },
      { start: 28.5, end: 30 },
    ]);
    const srt = A.toSrt([
      { start: 0, end: 2.5, text: "Hello there" },
      { start: 2.5, end: 4, text: "   " },
      { start: 4, end: 6, text: "a line that is long enough to need wrapping onto a second row" },
    ]);
    expect(srt).toBe(
      "1\n00:00:00,000 --> 00:00:02,500\nHello there\n\n2\n00:00:04,000 --> 00:00:06,000\na line that is long enough to need\nwrapping onto a second row\n",
    );
  });

  it("summarises ffprobe JSON", () => {
    const info = A.summarizeProbe({
      format: { format_name: "mov,mp4", duration: "6.0", size: "85639", bit_rate: "114185" },
      streams: [
        {
          codec_type: "video",
          codec_name: "h264",
          width: 320,
          height: 240,
          avg_frame_rate: "25/1",
        },
        { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 1 },
      ],
    });
    expect(info).toMatchObject({
      duration: 6,
      bytes: 85639,
      video: { fps: 25, width: 320 },
      audio: { codec: "aac" },
    });
  });
});

/* -------------------------------------------------------------------- the runner */

describe("lib/run: a polite stop", () => {
  it("asks FFmpeg to finish with q on stdin before anything is killed", async () => {
    const writes: string[] = [];
    const child: any = new EventEmitter();
    child.exitCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { write: (text: string) => writes.push(text) };
    child.kill = () => {
      throw new Error("must not be killed");
    };
    const handle = R.start("ffmpeg", ["-i", "x"], {
      politeStop: true,
      spawnImpl: () => child,
      timeoutMs: 60000,
    });
    handle.stop("halted");
    expect(writes).toEqual(["q\n"]);
    child.exitCode = 0;
    child.emit("close", 0);
    await expect(handle.done).resolves.toMatchObject({ ok: true, stopped: "halted" });
  });
});

/* ------------------------------------------------------------- Audio & Video Studio */

describe("Audio & Video Studio: actions", () => {
  it("answers with the Install Manager row when FFmpeg or yt-dlp is missing", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "clip.mp4"), "x");
    const studio = avStudio.create({ runtime: fakeRuntime([]), run: fakeRunner() });
    const got = await studio.run(
      { action: "trim", path: "clip.mp4", start: 1, end: 2 },
      ctxFor(ws),
    );
    expect(got).toMatchObject({ ok: false, needsInstall: { catalogId: "FFmpeg", bin: "ffmpeg" } });
    expect(got.error).toBe("Install FFmpeg from the Install Manager, then try again.");
    const dl = await studio.run({ action: "download", url: "https://example.com/v" }, ctxFor(ws));
    expect(dl).toMatchObject({ ok: false, needsInstall: { catalogId: "yt-dlp", bin: "yt-dlp" } });
  });

  it("refuses a download from this PC or the local network before looking for yt-dlp", async () => {
    const ws = tempWorkspace();
    const runner = fakeRunner();
    const studio = avStudio.create({ runtime: fakeRuntime(["yt-dlp", "ffmpeg"]), run: runner });
    for (const url of ["http://127.0.0.1:8765/x", "http://lan.example/v", "file:///C:/x"]) {
      const got = await studio.run({ action: "download", url }, ctxFor(ws));
      expect(got.ok).toBe(false);
    }
    expect(runner.calls).toHaveLength(0);
  });

  it("runs an edit as a toolkit job (a media job, or a recording where the list has no media kind) and ends it", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "clip.mp4"), "x");
    const seen: any[] = [];
    const jobs = createJobs({ onChange: (list: any[]) => seen.push(list) });
    const runner = fakeRunner();
    const studio = avStudio.create({ runtime: fakeRuntime(), run: runner, jobs });
    const got = await studio.run(
      { action: "trim", path: "clip.mp4", start: "0:01", end: "0:03" },
      ctxFor(ws),
    );
    expect(got).toMatchObject({ ok: true, out: path.join(ws, "clip-trim.mp4") });
    expect(runner.calls[0]!.args).toEqual([
      "-hide_banner",
      "-nostdin",
      "-n",
      "-ss",
      "1",
      "-i",
      path.join(ws, "clip.mp4"),
      "-t",
      "2",
      "-c",
      "copy",
      "-avoid_negative_ts",
      "make_zero",
      path.join(ws, "clip-trim.mp4"),
    ]);
    expect(runner.calls[0]!.opts.politeStop).toBe(true);
    const started = seen.find((list) => list.length === 1)[0];
    expect(started.toolkitId).toBe("tools/media/av-studio");
    expect(["media", "recording"]).toContain(started.kind);
    expect(jobs.list()).toEqual([]);
  });

  it("starts nothing while Stop everything is on", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "clip.mp4"), "x");
    const jobs = createJobs({ isHalted: () => true });
    const runner = fakeRunner();
    const studio = avStudio.create({ runtime: fakeRuntime(), run: runner, jobs });
    const got = await studio.run({ action: "convert", path: "clip.mp4", to: "mp3" }, ctxFor(ws));
    expect(got.ok).toBe(false);
    expect(got.error).toMatch(/Stop everything/);
    expect(runner.calls).toHaveLength(0);
    expect(fs.existsSync(path.join(ws, "clip-converted.mp3"))).toBe(false);
  });

  it("starts nothing the job list cannot hold, so Stop everything always reaches a running edit", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "clip.mp4"), "x");
    const full = {
      start: () => {
        throw new Error("At most 16 toolkit jobs can run at once.");
      },
      end: () => {},
    };
    const runner = fakeRunner();
    const studio = avStudio.create({ runtime: fakeRuntime(), run: runner, jobs: full });
    const got = await studio.run({ action: "convert", path: "clip.mp4", to: "mp3" }, ctxFor(ws));
    expect(got).toMatchObject({ ok: false, error: expect.stringMatching(/At most 16/) });
    expect(runner.calls).toHaveLength(0);
  });

  it("Stop everything ends a subtitles run between pieces and writes no file", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "talk.mp4"), "x");
    const probeJson = JSON.stringify({
      format: { duration: "30" },
      streams: [{ codec_type: "audio", codec_name: "aac" }],
    });
    const jobs = createJobs();
    const run = async (exe: string, args: string[]) => {
      if (exe.endsWith("ffprobe")) return { ok: true, stdout: probeJson, stderr: "" };
      if (args.includes("silencedetect=noise=-35dB:d=0.4"))
        return { ok: true, stdout: "", stderr: "silence_start: 8\nsilence_end: 9\n" };
      fs.writeFileSync(String(args[args.length - 1]), "wav");
      return { ok: true, stdout: "", stderr: "" };
    };
    const start = (exe: string, args: string[]) => ({ done: run(exe, args), stop: () => {} });
    let heard = 0;
    const invoke = async () => {
      heard += 1;
      jobs.stopAll("halted"); // the owner presses Stop everything while the first piece is heard
      return { ok: true, value: { ok: true, text: "words" } };
    };
    const studio = avStudio.create({
      runtime: fakeRuntime(),
      run: { ...fakeRunner(), run, start },
      jobs,
    });
    const got = await studio.run(
      { action: "subtitles", path: "talk.mp4" },
      ctxFor(ws, { services: { invoke } }),
    );
    expect(got).toMatchObject({ ok: false, stopped: true });
    expect(heard).toBe(1);
    expect(fs.existsSync(path.join(ws, "talk-subtitles.srt"))).toBe(false);
    expect(jobs.list()).toEqual([]);
  });

  it("Stop everything finishes a running edit politely and keeps the part made so far", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "clip.mp4"), "x");
    const jobs = createJobs();
    const runner = fakeRunner({ holdOpen: true });
    const studio = avStudio.create({ runtime: fakeRuntime(), run: runner, jobs });
    const pending = studio.run({ action: "convert", path: "clip.mp4", to: "mp3" }, ctxFor(ws));
    for (let i = 0; i < 50 && !runner.calls.length; i += 1)
      await new Promise((r) => setTimeout(r, 5));
    fs.writeFileSync(path.join(ws, "clip-converted.mp3"), "partial");
    expect(jobs.stopAll("halted")).toBe(1);
    expect(runner.calls[0]!.stopped).toBe("halted");
    await expect(pending).resolves.toMatchObject({
      ok: false,
      stopped: true,
      out: path.join(ws, "clip-converted.mp3"),
    });
  });

  it("never overwrites the input or an existing file unless asked, and stays inside the allowed folders", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "clip.mp4"), "x");
    fs.writeFileSync(path.join(ws, "clip-trim.mp4"), "old");
    const studio = avStudio.create({ runtime: fakeRuntime(), run: fakeRunner() });
    expect(
      await studio.run({ action: "trim", path: "clip.mp4", start: 0, end: 1 }, ctxFor(ws)),
    ).toMatchObject({ ok: false, exists: true });
    expect(
      await studio.run(
        { action: "trim", path: "clip.mp4", start: 0, end: 1, out: "clip.mp4", overwrite: true },
        ctxFor(ws),
      ),
    ).toMatchObject({ ok: false });
    const outside = await studio.run(
      { action: "info", path: path.join(os.tmpdir(), "elsewhere.mp4") },
      ctxFor(ws),
    );
    expect(outside).toMatchObject({ ok: false });
    expect(outside.error).toMatch(/outside/);
  });

  it("writes subtitles by nesting media-studio#transcribe through the gate (ctx.services.invoke)", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "talk.mp4"), "x");
    const probeJson = JSON.stringify({
      format: { duration: "30" },
      streams: [{ codec_type: "audio", codec_name: "aac" }],
    });
    const runner = fakeRunner();
    const run = async (exe: string, args: string[]) => {
      if (exe.endsWith("ffprobe")) return { ok: true, stdout: probeJson, stderr: "" };
      if (args.includes("silencedetect=noise=-35dB:d=0.4"))
        return { ok: true, stdout: "", stderr: "silence_start: 8\nsilence_end: 9\n" };
      const out = args[args.length - 1];
      fs.writeFileSync(String(out), "wav");
      return { ok: true, stdout: "", stderr: "" };
    };
    const calls: { id: string; args: any }[] = [];
    const invoke = async (id: string, args: any) => {
      calls.push({ id, args });
      expect(fs.existsSync(path.join(ws, args.path))).toBe(true);
      return { ok: true, value: { ok: true, text: `line ${calls.length}` } };
    };
    // The silence scan and the pieces run as one job, through start (so Stop everything reaches them).
    const start = (exe: string, args: string[]) => ({ done: run(exe, args), stop: () => {} });
    const studio = avStudio.create({ runtime: fakeRuntime(), run: { ...runner, run, start } });
    const noGate = await studio.run({ action: "subtitles", path: "talk.mp4" }, ctxFor(ws));
    expect(noGate).toMatchObject({ ok: false, needsKernel: true });
    const got = await studio.run(
      { action: "subtitles", path: "talk.mp4", lang: "hi" },
      ctxFor(ws, { services: { invoke } }),
    );
    expect(got).toMatchObject({ ok: true, cues: 3, out: path.join(ws, "talk-subtitles.srt") });
    expect(calls.map((c) => c.id)).toEqual(Array(3).fill("tools/media/media-studio#transcribe"));
    expect(calls[0]!.args).toMatchObject({ language: "hi" });
    expect(calls[0]!.args.path).toMatch(
      /^cache\/toolkits\/av-studio\/subs-[0-9a-f]+\/piece-0\.wav$/,
    );
    expect(fs.readFileSync(got.out, "utf8")).toContain("00:00:08,500 --> 00:00:28,500\nline 2");
    expect(fs.readdirSync(path.join(ws, "cache", "toolkits", "av-studio"))).toEqual([]);
  });

  it("saves speech only to a WAV file (Windows), never aloud", async () => {
    const ws = tempWorkspace();
    const linux = avStudio.create({ runtime: fakeRuntime(), platform: "linux" });
    expect(await linux.run({ action: "speak_to_file", text: "hi" }, ctxFor(ws))).toMatchObject({
      ok: false,
      unsupported: true,
    });
    const runner = fakeRunner();
    const sapi = { sapiCommand: () => ["powershell", "-Command", "$s.Speak('hi')"] };
    const win = avStudio.create({ runtime: fakeRuntime(), platform: "win32", sapi, run: runner });
    const got = await win.run({ action: "speak_to_file", text: "hi" }, ctxFor(ws));
    expect(got.ok).toBe(false);
    expect(runner.calls).toHaveLength(0);
    const real = require_("../../electron/sapi-voice.cjs");
    const cmd = real.sapiCommand("Hello", { wav: path.join(ws, "a.wav") });
    expect(cmd[cmd.length - 1]).toContain("SetOutputToWaveFile");
  });
});

/* ---------------------------------------------------------------- Screen Recorder */

describe("Screen Recorder", () => {
  it("records system sound from a loopback device only, never a microphone", () => {
    const stderr = [
      '[dshow @ 0x1] "Integrated Webcam" (video)',
      '[dshow @ 0x1] "Microphone Array (Realtek Audio)" (audio)',
      '[dshow @ 0x1]   Alternative name "@device_cm_{1}"',
      '[dshow @ 0x1] "Stereo Mix (Realtek Audio)" (audio)',
    ].join("\n");
    expect(RA.parseDshowAudio(stderr)).toEqual([
      "Microphone Array (Realtek Audio)",
      "Stereo Mix (Realtek Audio)",
    ]);
    expect(RA.pickLoopback(RA.parseDshowAudio(stderr))).toBe("Stereo Mix (Realtek Audio)");
    expect(RA.pickLoopback(["Microphone (USB)", "Headset Mic loopback"])).toBeNull();
    const legacy = 'DirectShow audio devices\n[dshow] "Line In (High Definition Audio)"\n';
    expect(RA.pickLoopback(RA.parseDshowAudio(legacy))).toBeNull();
  });

  it("builds gdigrab, window and ddagrab arguments with the max-minutes limit", () => {
    expect(RA.recordArgs({ out: "r.mp4", fps: 30, seconds: 600 })).toEqual([
      "-hide_banner",
      "-y",
      "-f",
      "gdigrab",
      "-framerate",
      "30",
      "-draw_mouse",
      "1",
      "-i",
      "desktop",
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-an",
      "-movflags",
      "+frag_keyframe+empty_moov",
      "-t",
      "600",
      "r.mp4",
    ]);
    const win = RA.recordArgs({
      out: "r.mp4",
      window: "Notepad",
      audioDevice: "Stereo Mix",
      seconds: 60,
    });
    expect(win).toContain("title=Notepad");
    expect(win.slice(win.indexOf("dshow") - 1, win.indexOf("dshow") + 3)).toEqual([
      "-f",
      "dshow",
      "-i",
      "audio=Stereo Mix",
    ]);
    const dda = RA.recordArgs({
      out: "r.mp4",
      display: 1,
      ddagrab: true,
      region: { x: 10, y: 20, w: 641, h: 481 },
    });
    expect(dda).toContain(
      "ddagrab=output_idx=1:framerate=30:draw_mouse=1:offset_x=10:offset_y=20:video_size=640x480",
    );
    expect(dda[dda.indexOf("-vf") + 1]).toMatch(/^hwdownload,format=bgra,/);
    expect(RA.hasDdagrab(" ... V->V ddagrab           ->V  Grab Windows Desktop images")).toBe(
      true,
    );
  });

  it("refuses to list or record while the screen-vision switch is off", async () => {
    const ws = tempWorkspace();
    const runner = fakeRunner();
    const vision = {
      getState: () => ({ enabled: false }),
      sources: async () => ({ ok: true, sources: [] }),
    };
    const rec = recorder.create({ runtime: fakeRuntime(), vision, run: runner, platform: "win32" });
    for (const action of ["start", "sources"]) {
      const got = await rec.run({ action }, ctxFor(ws));
      expect(got).toMatchObject({
        ok: false,
        visionOff: true,
        error: "Turn on screen vision in Settings first.",
      });
    }
    expect(runner.calls).toHaveLength(0);
    const linux = recorder.create({
      runtime: fakeRuntime(),
      vision: { getState: () => ({ enabled: true }) },
      platform: "linux",
    });
    expect(await linux.run({ action: "start" }, ctxFor(ws))).toMatchObject({
      ok: false,
      unsupported: true,
    });
  });

  it("is a recording job: the indicator is on, max minutes bound it, Stop everything sends q and keeps the file", async () => {
    const ws = tempWorkspace();
    const jobs = createJobs();
    const indicator: boolean[] = [];
    const vision = {
      getState: () => ({ enabled: true }),
      setRecording: (on: boolean) => indicator.push(on),
    };
    const runner = fakeRunner({ holdOpen: true });
    const run = async (_exe: string, args: string[]) =>
      args.includes("-filters")
        ? { ok: true, stdout: "", stderr: "" }
        : { ok: true, stdout: "", stderr: "" };
    const rec = recorder.create({
      runtime: fakeRuntime(),
      vision,
      run: { start: runner.start, run },
      platform: "win32",
      jobs,
      settleMs: 5,
    });
    const got = await rec.run({ action: "start", maxMinutes: 2, fps: 15 }, ctxFor(ws));
    expect(got).toMatchObject({ ok: true, recording: true, maxMinutes: 2, fps: 15 });
    expect(got.file.startsWith(path.join(ws, "assets", "recordings"))).toBe(true);
    const args = runner.calls[0]!.args;
    expect(args.slice(args.indexOf("-t"), args.indexOf("-t") + 2)).toEqual(["-t", "120"]);
    expect(args).not.toContain("dshow");
    expect(runner.calls[0]!.opts).toMatchObject({ politeStop: true, timeoutMs: 180000 });
    expect(jobs.list()).toMatchObject([
      { kind: "recording", toolkitId: "tools/media/screen-recorder" },
    ]);
    expect(indicator).toEqual([true]);
    expect(await rec.run({ action: "start" }, ctxFor(ws))).toMatchObject({ ok: false });
    fs.writeFileSync(got.file, "partial");
    jobs.stopAll("halted");
    expect(runner.calls[0]!.stopped).toBe("halted");
    await new Promise((r) => setTimeout(r, 5));
    const status = await rec.run({ action: "status" }, ctxFor(ws));
    expect(status).toMatchObject({
      ok: true,
      recording: false,
      last: { file: got.file, stopped: "halted", ok: true },
    });
    expect(indicator).toEqual([true, false]);
    const list = await rec.run({ action: "recordings" }, ctxFor(ws));
    expect(list.recordings.map((r: any) => r.file)).toEqual([got.file]);
  });

  it("ends the recording when screen vision is switched off in Settings", async () => {
    const ws = tempWorkspace();
    let enabled = true;
    const runner = fakeRunner({ holdOpen: true });
    const rec = recorder.create({
      runtime: fakeRuntime(),
      vision: { getState: () => ({ enabled }) },
      run: { start: runner.start, run: async () => ({ ok: true, stdout: "", stderr: "" }) },
      platform: "win32",
      jobs: createJobs(),
      settleMs: 5,
      visionPollMs: 5,
    });
    const got = await rec.run({ action: "start" }, ctxFor(ws));
    expect(got.ok).toBe(true);
    fs.writeFileSync(got.file, "partial");
    enabled = false;
    await new Promise((r) => setTimeout(r, 40));
    expect(runner.calls[0]!.stopped).toBe("vision-off");
    expect(await rec.run({ action: "status" }, ctxFor(ws))).toMatchObject({
      recording: false,
      last: { file: got.file, stopped: "vision-off" },
    });
  });

  it("refuses to start while Stop everything is on", async () => {
    const ws = tempWorkspace();
    const runner = fakeRunner({ holdOpen: true });
    const rec = recorder.create({
      runtime: fakeRuntime(),
      vision: { getState: () => ({ enabled: true }) },
      run: { start: runner.start, run: async () => ({ ok: true, stdout: "", stderr: "" }) },
      platform: "win32",
      jobs: createJobs({ isHalted: () => true }),
    });
    const got = await rec.run({ action: "start" }, ctxFor(ws));
    expect(got).toMatchObject({ ok: false, refused: true });
    expect(runner.calls).toHaveLength(0);
  });
});

/* ---------------------------------------------------------------- Downloads Manager */

describe("Downloads Manager", () => {
  /** A downloader that writes the file when told to finish, and stops on abort. */
  function fakeDownloader() {
    const active: { url: string; dest: string; finish: (bytes?: string) => void }[] = [];
    return {
      active,
      download: ({ url, dest, signal, onProgress }: any) =>
        new Promise((resolve) => {
          const entry = {
            url,
            dest,
            finish: (body = "hello") => {
              fs.writeFileSync(dest, body);
              resolve({ ok: true, file: dest, bytes: Buffer.byteLength(body) });
            },
          };
          active.push(entry);
          onProgress({ received: 2, total: 5, speedBps: 10 });
          signal.addEventListener("abort", () =>
            resolve({ ok: false, cancelled: true, error: "aborted" }),
          );
        }),
    };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("adds, lists, finishes, records history and verifies a SHA-256", async () => {
    const ws = tempWorkspace();
    const dl = fakeDownloader();
    const jobs = createJobs();
    const kit = downloads.create({
      runtime: fakeRuntime(),
      downloader: dl,
      jobs,
      platform: "linux",
    });
    const added = await kit.run(
      { action: "add", url: "https://example.com/files/report.pdf" },
      ctxFor(ws),
    );
    expect(added).toMatchObject({
      ok: true,
      status: "downloading",
      file: path.join(ws, "downloads", "report.pdf"),
    });
    expect(jobs.list()).toMatchObject([{ kind: "download", toolkitId: "tools/network/downloads" }]);
    dl.active[0]!.finish("hello");
    await settle();
    const listed = await kit.run({ action: "list" }, ctxFor(ws));
    expect(listed.downloads[0]).toMatchObject({ status: "done", received: 5 });
    expect(jobs.list()).toEqual([]);
    const sha = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    expect(
      await kit.run({ action: "verify", path: "downloads/report.pdf", sha256: sha }, ctxFor(ws)),
    ).toMatchObject({ ok: true, match: true });
    expect(
      await kit.run(
        { action: "verify", path: "downloads/report.pdf", sha256: "0".repeat(64) },
        ctxFor(ws),
      ),
    ).toMatchObject({ ok: true, match: false });
    expect(
      await kit.run({ action: "verify", path: "downloads/report.pdf", sha256: "abc" }, ctxFor(ws)),
    ).toMatchObject({ ok: false });
    const history = await kit.run({ action: "history" }, ctxFor(ws));
    expect(history.history).toHaveLength(1);
    expect(await kit.run({ action: "clear_finished" }, ctxFor(ws))).toMatchObject({
      ok: true,
      removed: 1,
      historyCleared: 1,
    });
  });

  it("deletes a file whose SHA-256 does not match, and flags a program", async () => {
    const ws = tempWorkspace();
    const dl = fakeDownloader();
    const kit = downloads.create({
      runtime: fakeRuntime(),
      downloader: dl,
      jobs: createJobs(),
      platform: "linux",
    });
    const added = await kit.run(
      { action: "add", url: "https://example.com/setup.exe", sha256: "1".repeat(64) },
      ctxFor(ws),
    );
    dl.active[0]!.finish("not it");
    await settle();
    const row = (await kit.run({ action: "list" }, ctxFor(ws))).downloads.find(
      (d: any) => d.id === added.id,
    );
    expect(row).toMatchObject({ status: "failed", verified: false });
    expect(fs.existsSync(added.file)).toBe(false);
    const ok = await kit.run({ action: "add", url: "https://example.com/tool.exe" }, ctxFor(ws));
    dl.active[1]!.finish("MZ");
    await settle();
    const flagged = (await kit.run({ action: "list" }, ctxFor(ws))).downloads.find(
      (d: any) => d.id === ok.id,
    );
    expect(flagged).toMatchObject({ status: "done", flagged: "program-or-script" });
  });

  it("passes the SSRF refusal through and never starts a local download", async () => {
    const ws = tempWorkspace();
    const dl = fakeDownloader();
    const kit = downloads.create({ runtime: fakeRuntime(), downloader: dl, jobs: createJobs() });
    for (const url of [
      "http://localhost:8765/x",
      "http://lan.example/x",
      "ftp://example.com/x",
      "http://[::1]/x",
    ]) {
      expect((await kit.run({ action: "add", url }, ctxFor(ws))).ok).toBe(false);
    }
    expect(dl.active).toHaveLength(0);
  });

  it("checks every redirect hop: no request follows one by itself, and aria2 only when asked", async () => {
    const ws = tempWorkspace();
    const seen: { url: string; redirect: string }[] = [];
    const chain: Record<string, string> = {
      "https://example.com/a.zip": "https://cdn.example.net/a.zip",
      "https://example.com/evil.zip": "http://127.0.0.1:8765/secret",
    };
    const fetch = async (url: string, init: any) => {
      seen.push({ url, redirect: init.redirect });
      const to = chain[url];
      return {
        status: to ? 302 : 200,
        headers: { get: (k: string) => (k.toLowerCase() === "location" ? (to ?? null) : null) },
        body: null,
      };
    };
    const runner = fakeRunner({ holdOpen: true });
    const kit = downloads.create({
      runtime: fakeRuntime(["aria2c"]),
      fetch,
      run: runner,
      jobs: createJobs(),
    });
    // auto never picks aria2, even when it is installed (it would follow redirects unchecked).
    const dl = fakeDownloader();
    const auto = downloads.create({
      runtime: fakeRuntime(["aria2c"]),
      downloader: dl,
      jobs: createJobs(),
    });
    expect(
      await auto.run({ action: "add", url: "https://example.com/a.zip" }, ctxFor(ws)),
    ).toMatchObject({
      ok: true,
      engine: "builtin",
    });
    // A redirect into this PC is refused before aria2 starts.
    const evil = await kit.run(
      { action: "add", url: "https://example.com/evil.zip", engine: "aria2" },
      ctxFor(ws),
    );
    expect(evil.ok).toBe(false);
    expect(runner.calls).toHaveLength(0);
    // aria2 gets the address the checked hops ended at.
    const good = await kit.run(
      { action: "add", url: "https://example.com/a.zip", engine: "aria2", name: "a2.zip" },
      ctxFor(ws),
    );
    expect(good).toMatchObject({ ok: true, engine: "aria2" });
    expect(runner.calls[0]!.args.slice(-2)).toEqual(["--", "https://cdn.example.net/a.zip"]);
    expect(seen.every((s) => s.redirect === "manual")).toBe(true);
    expect(seen.map((s) => s.url)).not.toContain("http://127.0.0.1:8765/secret");
    await kit.run({ action: "cancel", id: good.id }, ctxFor(ws));
  });

  it("pauses, resumes and cancels only its own downloads; Stop everything pauses them all", async () => {
    const ws = tempWorkspace();
    const dl = fakeDownloader();
    const jobs = createJobs();
    const kit = downloads.create({ runtime: fakeRuntime(), downloader: dl, jobs });
    const a = await kit.run({ action: "add", url: "https://example.com/a.zip" }, ctxFor(ws));
    const b = await kit.run({ action: "add", url: "https://example.com/b.zip" }, ctxFor(ws));
    expect(await kit.run({ action: "pause", id: "dl-nobody" }, ctxFor(ws))).toMatchObject({
      ok: false,
    });
    expect(await kit.run({ action: "pause", id: a.id }, ctxFor(ws))).toMatchObject({
      ok: true,
      status: "paused",
    });
    await settle();
    expect(await kit.run({ action: "resume", id: a.id }, ctxFor(ws))).toMatchObject({
      ok: true,
      status: "downloading",
    });
    expect(jobs.list()).toHaveLength(2);
    expect(jobs.stopAll("halted")).toBe(2);
    await settle();
    const rows = (await kit.run({ action: "list" }, ctxFor(ws))).downloads;
    expect(rows.map((r: any) => r.status)).toEqual(["paused", "paused"]);
    expect(await kit.run({ action: "cancel", id: b.id }, ctxFor(ws))).toMatchObject({
      ok: true,
      status: "cancelled",
    });
    const halted = downloads.create({
      runtime: fakeRuntime(),
      downloader: dl,
      jobs: createJobs({ isHalted: () => true }),
    });
    expect(
      await halted.run({ action: "add", url: "https://example.com/c.zip" }, ctxFor(ws)),
    ).toMatchObject({ ok: false, refused: true });
  });

  it("names files safely and never reuses a taken name", () => {
    expect(downloads.fileNameFor("https://example.com/a/b%20c.zip")).toBe("b c.zip");
    expect(downloads.fileNameFor("https://example.com/", "")).toBe("download.bin");
    expect(downloads.fileNameFor("https://example.com/x", "..\\..\\evil:name.txt")).toBe(
      "_.._evil_name.txt",
    );
    expect(downloads.fileNameFor("https://example.com/con.txt")).toBe("_con.txt");
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "a.zip"), "");
    expect(downloads.freeName(ws, "a.zip")).toBe(path.join(ws, "a (1).zip"));
    expect(downloads.aria2Args("https://e.com/f", "D", "f")).toEqual(
      expect.arrayContaining(["-c", "--allow-overwrite=false", "--", "https://e.com/f"]),
    );
  });
});

/* ----------------------------------------------------------------- Image Studio (Node side) */

describe("Image Studio: batch cap and naming", () => {
  it("names batch outputs inside the output folder and refuses more than 500 images", async () => {
    expect(
      imageStudio.batchTargets(["/p/a.png", "/p/b.JPG"], "/p/converted", "convert", { to: "webp" }),
    ).toEqual([
      { path: "/p/a.png", out: path.join("/p/converted", "a.webp") },
      { path: "/p/b.JPG", out: path.join("/p/converted", "b.webp") },
    ]);
    expect(imageStudio.batchTargets(["/p/a.png"], "/p/resized", "resize")[0].out).toBe(
      path.join("/p/resized", "a.png"),
    );
    const ws = tempWorkspace();
    const folder = path.join(ws, "many");
    fs.mkdirSync(folder);
    for (let i = 0; i < 501; i += 1) fs.writeFileSync(path.join(folder, `i${i}.png`), "");
    const got = await imageStudio.run(
      { action: "batch", folder: "many", op: "resize", options: { width: 10 } },
      ctxFor(ws),
    );
    expect(got).toMatchObject({ ok: false, count: 501 });
    expect(got.error).toBe("A batch is at most 500 images; this folder has 501. Split it first.");
    expect(imageStudio.BATCH_LIMIT).toBe(500);
  });

  it("hands ImageMagick only the formats it is for, each named to it (never guessed from the bytes)", async () => {
    const ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "photo.heic"), "x");
    fs.writeFileSync(path.join(ws, "notes.png"), "push graphic-context");
    const bins: string[][] = [];
    const runtime = {
      ...fakeRuntime(["magick"]),
      runPython: async (_s: string, payload: any) =>
        payload.path.endsWith("decoded.png")
          ? { ok: true, format: "PNG" }
          : { ok: false, unsupportedFormat: true, error: "Pillow cannot read this image format." },
      runBin: async (_bin: string, args: string[]) => {
        bins.push(args);
        fs.writeFileSync(args[1]!.replace(/^png:/, ""), "png");
        return { ok: true, stdout: "", stderr: "" };
      },
    };
    const studio = imageStudio.create({ runtime });
    const heic = await studio.run({ action: "info", path: "photo.heic" }, ctxFor(ws));
    expect(heic).toMatchObject({ ok: true, via: "imagemagick" });
    expect(bins[0]![0]).toBe(`heic:${path.join(ws, "photo.heic")}`);
    expect(bins[0]![1]).toMatch(/^png:.*decoded\.png$/);
    const odd = await studio.run({ action: "info", path: "notes.png" }, ctxFor(ws));
    expect(odd).toMatchObject({ ok: false, unsupportedFormat: true });
    expect(bins).toHaveLength(1);
    expect(
      await studio.run({ action: "batch", folder: ".", op: "delete" }, ctxFor(ws)),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/^A batch can resize/) });
  });

  it("flags a GPS location in ExifTool output", () => {
    const summary = imageStudio.exiftoolSummary({
      SourceFile: "x",
      "EXIF:Make": "Cam",
      "Composite:GPSLatitude": 28.6,
      "Composite:GPSLongitude": 77.2,
    });
    expect(summary).toMatchObject({
      location: true,
      gps: { latitude: 28.6, longitude: 77.2 },
      tags: { Make: "Cam" },
    });
    expect(imageStudio.exiftoolSummary({ "EXIF:Make": "Cam" }).location).toBe(false);
  });
});

/* ----------------------------------------------------------------- manifests */

describe("media and downloads manifests", () => {
  const kits: Record<string, any> = {
    "media/image-studio": manifest("media/image-studio"),
    "media/av-studio": manifest("media/av-studio"),
    "media/screen-recorder": manifest("media/screen-recorder"),
    "network/downloads": manifest("network/downloads"),
  };

  it("ships the planned actions, every one backed by the toolkit's run()", () => {
    const counts = Object.fromEntries(
      Object.entries(kits).map(([id, m]) => [id, Object.keys(m.actions).length]),
    );
    expect(counts).toEqual({
      "media/image-studio": 15,
      "media/av-studio": 17,
      "media/screen-recorder": 6,
      "network/downloads": 9,
    });
    const mods: Record<string, any> = {
      "media/image-studio": imageStudio,
      "media/av-studio": avStudio,
      "media/screen-recorder": recorder,
      "network/downloads": downloads,
    };
    for (const [id, m] of Object.entries(kits))
      expect([...mods[id].actions].sort()).toEqual(Object.keys(m.actions).sort());
  });

  it("keeps tiers honest: reads are safe and on, every edit, recording and download asks, nothing is exec", () => {
    for (const m of Object.values(kits)) {
      for (const [name, a] of Object.entries<any>(m.actions)) {
        expect(["safe", "write"], name).toContain(a.risk);
        expect(a.default, name).toBe(a.risk === "safe" ? "on" : "ask");
        expect(a.sensitive, name).toBe(false);
        expect(a.kernelTool, name).toBeNull();
      }
    }
    expect(kits["media/screen-recorder"].actions.start).toMatchObject({
      risk: "write",
      requires: { platform: ["win32"] },
    });
    expect(kits["media/av-studio"].actions.download).toMatchObject({
      risk: "write",
      network: true,
    });
    expect(kits["media/av-studio"].actions.download.requires.bins).toContainEqual({
      bin: "yt-dlp",
      catalogId: "yt-dlp",
    });
    expect(kits["network/downloads"].actions.add).toMatchObject({ risk: "write", network: true });
  });

  it("names only Install Manager rows that exist, and never the microphone", () => {
    const catalog = JSON.parse(
      fs.readFileSync(path.join(ROOT, "config", "agent-toolkit.json"), "utf8"),
    );
    const ids = new Set([...catalog.prefetch, ...catalog.onDemand].map((row: any) => row.id));
    for (const m of Object.values(kits)) {
      const reqs = [m.requires, ...Object.values<any>(m.actions).map((a) => a.requires)].filter(
        Boolean,
      );
      for (const req of reqs)
        for (const b of req.bins || []) expect(ids.has(b.catalogId), b.catalogId).toBe(true);
    }
    for (const kit of ["image-studio", "av-studio", "screen-recorder"]) {
      const src = fs.readFileSync(path.join(ROOT, "tools", "media", kit, "index.cjs"), "utf8");
      expect(src).not.toMatch(/getUserMedia|audioinput|"audio=Microphone/i);
    }
  });
});

/* ------------------------------------------------------------- real FFmpeg (where present) */

const FFMPEG = hasCommand("ffmpeg") && hasCommand("ffprobe");

describe.skipIf(!FFMPEG)("Audio & Video Studio with the real FFmpeg on this machine", () => {
  it("probes, trims, extracts audio and normalises a generated clip", async () => {
    const ws = tempWorkspace();
    const clip = path.join(ws, "clip.mp4");
    const made = spawnSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=160x120:rate=10",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "3",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      clip,
    ]);
    expect(made.status).toBe(0);
    const which = (bin: string) => {
      const found = spawnSync(process.platform === "win32" ? "where" : "which", [bin], {
        encoding: "utf8",
      });
      return found.status === 0 ? found.stdout.split(/\r?\n/)[0]!.trim() : null;
    };
    const runtime = createRuntime({ which: async (bin: string) => which(bin) });
    const studio = avStudio.create({ runtime, jobs: createJobs() });
    const ctx = ctxFor(ws);
    const info = await studio.run({ action: "info", path: "clip.mp4" }, ctx);
    expect(info).toMatchObject({ ok: true, video: { width: 160 }, audio: { codec: "aac" } });
    expect(info.duration).toBeGreaterThan(2.5);
    const trim = await studio.run({ action: "trim", path: "clip.mp4", start: 0, end: 1 }, ctx);
    expect(trim.ok).toBe(true);
    const audio = await studio.run({ action: "extract_audio", path: "clip.mp4", to: "wav" }, ctx);
    expect(audio).toMatchObject({ ok: true, out: path.join(ws, "clip-audio.wav") });
    const norm = await studio.run(
      { action: "normalize", path: "clip-audio.wav", target: -16 },
      ctx,
    );
    expect(norm).toMatchObject({ ok: true, targetLufs: -16 });
    const loud = await studio.run({ action: "loudness", path: norm.out }, ctx);
    expect(loud.ok).toBe(true);
    expect(Math.abs(loud.integratedLufs - -16)).toBeLessThan(2);

    // A clip under the asked size is left alone; it never becomes a bigger "compressed" copy.
    const small = await studio.run(
      { action: "compress_video", path: "clip.mp4", targetMB: 25 },
      ctx,
    );
    expect(small.ok).toBe(false);
    expect(small.error).toMatch(/already .* MB, under the 25 MB/);
    expect(fs.existsSync(path.join(ws, "clip-small.mp4"))).toBe(false);
  }, 60000);
});
