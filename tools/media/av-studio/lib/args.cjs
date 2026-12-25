// FRIDAY · tools/media/av-studio · lib/args
//
// Pure builders and parsers for FFmpeg, ffprobe and yt-dlp: every argument list the studio runs is built here, as an
// array (never a command line, so a file name is never parsed by a shell), and pinned by golden tests.

const path = require("node:path");

const AUDIO_TARGETS = ["mp3", "m4a", "wav", "ogg", "flac"];
const VIDEO_TARGETS = ["mp4", "mkv", "webm", "gif"];
const QUALITY = ["low", "medium", "high"];

/** "90", "1:30", "01:02:03.5" or 90 → seconds; null when it is not a time. */
/** A time that was given must be readable; one that was not given is null. */
function givenTime(value) {
  if (value == null || String(value).trim() === "") return null;
  const seconds = parseTime(value);
  if (seconds === null)
    throw new Error(`I could not read the time "${value}". Give it like 1:30, 1:02:03 or 90.`);
  return seconds;
}

function parseTime(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(text);
  if (!m) return null;
  const hours = Number(m[1] || 0);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  // "90:00" is ninety minutes; with hours in front the minutes stay below sixty.
  if ((m[1] && minutes >= 60) || seconds >= 60) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/** Seconds → "hh:mm:ss.mmm" (what FFmpeg prints and reads). */
function formatTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const ms = Math.round((total - Math.floor(total)) * 1000);
  const whole = Math.floor(total) + (ms === 1000 ? 1 : 0);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms === 1000 ? 0 : ms, 3)}`;
}

/** SRT wants a comma before the milliseconds. */
const srtTime = (seconds) => formatTime(seconds).replace(".", ",");

const fmtNum = (n) => String(Math.round(Number(n) * 1000) / 1000);

function audioCodec(to, quality = "medium") {
  const q = QUALITY.includes(quality) ? quality : "medium";
  switch (to) {
    case "mp3":
      return ["-c:a", "libmp3lame", "-q:a", { low: "6", medium: "4", high: "0" }[q]];
    case "m4a":
      return ["-c:a", "aac", "-b:a", { low: "96k", medium: "160k", high: "256k" }[q]];
    case "wav":
      return ["-c:a", "pcm_s16le"];
    case "ogg":
      return ["-c:a", "libvorbis", "-q:a", { low: "3", medium: "5", high: "8" }[q]];
    case "flac":
      return ["-c:a", "flac"];
    default:
      throw new Error(`Unknown audio format ${to}.`);
  }
}

function videoCodec(to, quality = "medium") {
  const q = QUALITY.includes(quality) ? quality : "medium";
  const crf264 = { low: "28", medium: "23", high: "18" }[q];
  switch (to) {
    case "mp4":
      return [
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        crf264,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
      ];
    case "mkv":
      return [
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        crf264,
        "-c:a",
        "aac",
        "-b:a",
        "160k",
      ];
    case "webm":
      return [
        "-c:v",
        "libvpx-vp9",
        "-crf",
        { low: "40", medium: "32", high: "24" }[q],
        "-b:v",
        "0",
        "-c:a",
        "libopus",
        "-b:a",
        "128k",
      ];
    default:
      throw new Error(`Unknown video format ${to}.`);
  }
}

/** No `-nostdin` here: a polite stop writes `q` to FFmpeg's input, and with it the file is never finished. */
const head = (overwrite) => ["-hide_banner", overwrite ? "-y" : "-n"];

/** ffprobe JSON for one file. */
const probeArgs = (input) => [
  "-v",
  "error",
  "-print_format",
  "json",
  "-show_format",
  "-show_streams",
  input,
];

/** EBU R128 scan (integrated loudness, range and true peak); the summary is read from stderr. */
const loudnessArgs = (input) => [
  "-hide_banner",
  "-nostdin",
  "-nostats",
  "-i",
  input,
  "-map",
  "0:a:0",
  "-af",
  "ebur128=peak=true:framelog=quiet",
  "-f",
  "null",
  "-",
];

function gifArgs(
  input,
  out,
  { start = 0, seconds = 5, width = 480, fps = 12, overwrite = false } = {},
) {
  const graph = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5`;
  return [
    ...head(overwrite),
    "-ss",
    fmtNum(start),
    "-t",
    fmtNum(seconds),
    "-i",
    input,
    "-filter_complex",
    graph,
    "-loop",
    "0",
    out,
  ];
}

/** Convert to an audio or video format; GIF uses the two-step palette for clean colours. */
function convertArgs(input, out, { to, quality = "medium", overwrite = false } = {}) {
  if (to === "gif") return gifArgs(input, out, { seconds: 20, overwrite });
  if (AUDIO_TARGETS.includes(to))
    return [...head(overwrite), "-i", input, "-vn", ...audioCodec(to, quality), out];
  return [...head(overwrite), "-i", input, ...videoCodec(to, quality), out];
}

function extractAudioArgs(input, out, { to = "mp3", quality = "medium", overwrite = false } = {}) {
  return [...head(overwrite), "-i", input, "-vn", "-map", "0:a:0", ...audioCodec(to, quality), out];
}

/**
 * Cut [start, end). Same container in and out: stream copy (fast, lossless, cut at the nearest key frame).
 * Otherwise it re-encodes for an exact cut.
 */
function trimArgs(input, out, { start, end, copy = true, overwrite = false } = {}) {
  const from = givenTime(start) ?? 0;
  const to = givenTime(end);
  if (to !== null && to <= from) throw new Error("The end must be after the start.");
  const span = to === null ? [] : ["-t", fmtNum(to - from)];
  const codec = copy ? ["-c", "copy", "-avoid_negative_ts", "make_zero"] : [];
  return [...head(overwrite), "-ss", fmtNum(from), "-i", input, ...span, ...codec, out];
}

const LOUDNORM_TP = -1.5;
const LOUDNORM_LRA = 11;

/** Pass 1 of loudnorm: measure only, JSON on stderr. */
const loudnormMeasureArgs = (input, target) => [
  "-hide_banner",
  "-nostdin",
  "-nostats",
  "-i",
  input,
  "-map",
  "0:a:0",
  "-af",
  `loudnorm=I=${target}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}:print_format=json`,
  "-f",
  "null",
  "-",
];

/** Pass 2: apply the measured values (linear when possible); video is copied untouched. */
function loudnormApplyArgs(
  input,
  out,
  target,
  measured,
  { hasVideo = false, overwrite = false } = {},
) {
  const m = measured;
  const filter =
    `loudnorm=I=${target}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}` +
    `:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}` +
    `:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=summary`;
  const ext = path.extname(out).slice(1).toLowerCase();
  const codec = AUDIO_TARGETS.includes(ext)
    ? audioCodec(ext, "high")
    : ["-c:a", "aac", "-b:a", "192k"];
  return [
    ...head(overwrite),
    "-i",
    input,
    ...(hasVideo ? ["-map", "0:v:0?", "-c:v", "copy"] : ["-vn"]),
    "-map",
    "0:a:0",
    "-af",
    filter,
    "-ar",
    "48000",
    ...codec,
    out,
  ];
}

/** The concat demuxer's list file: one `file '<path>'` per line, quotes escaped as FFmpeg documents. */
const concatList = (files) =>
  files
    .map((file) => `file '${String(file).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
    .join("\n") + "\n";

const mergeArgs = (listFile, out, { overwrite = false } = {}) => [
  ...head(overwrite),
  "-f",
  "concat",
  "-safe",
  "0",
  "-i",
  listFile,
  "-c",
  "copy",
  out,
];

function fadeArgs(
  input,
  out,
  { fadeIn = 0, fadeOut = 0, duration, hasVideo = false, overwrite = false } = {},
) {
  if (!(fadeIn > 0) && !(fadeOut > 0)) throw new Error("Give a fade in or a fade out, in seconds.");
  const total = Number(duration) || 0;
  if (fadeOut > 0 && !(total > fadeOut)) throw new Error("The fade out is longer than the file.");
  const outStart = fmtNum(Math.max(0, total - fadeOut));
  const af = [];
  const vf = [];
  if (fadeIn > 0) {
    af.push(`afade=t=in:st=0:d=${fmtNum(fadeIn)}`);
    vf.push(`fade=t=in:st=0:d=${fmtNum(fadeIn)}`);
  }
  if (fadeOut > 0) {
    af.push(`afade=t=out:st=${outStart}:d=${fmtNum(fadeOut)}`);
    vf.push(`fade=t=out:st=${outStart}:d=${fmtNum(fadeOut)}`);
  }
  const videoFilter = vf.join(",");
  return [
    ...head(overwrite),
    "-i",
    input,
    ...(hasVideo
      ? ["-vf", videoFilter, "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p"]
      : []),
    "-af",
    af.join(","),
    out,
  ];
}

function speedArgs(
  input,
  out,
  { factor, hasVideo = false, hasAudio = true, overwrite = false } = {},
) {
  const f = Number(factor);
  if (!(f >= 0.5 && f <= 2)) throw new Error("The speed is between 0.5 and 2.");
  return [
    ...head(overwrite),
    "-i",
    input,
    ...(hasVideo
      ? ["-vf", `setpts=PTS/${fmtNum(f)}`, "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p"]
      : []),
    ...(hasAudio ? ["-af", `atempo=${fmtNum(f)}`] : ["-an"]),
    out,
  ];
}

const volumeArgs = (input, out, { gainDb, hasVideo = false, overwrite = false } = {}) => [
  ...head(overwrite),
  "-i",
  input,
  ...(hasVideo ? ["-c:v", "copy"] : []),
  "-af",
  `volume=${fmtNum(gainDb)}dB`,
  out,
];

/** A size target becomes an average bitrate (minus 128 kb/s of audio); without one, a CRF. */
function compressVideoArgs(input, out, { targetMB, crf, duration, overwrite = false } = {}) {
  let rate = [];
  if (targetMB) {
    const seconds = Number(duration) || 0;
    if (!(seconds > 0))
      throw new Error("The video's length is unknown, so a size target cannot be planned.");
    const totalKbps = (Number(targetMB) * 8 * 1024) / seconds;
    const videoKbps = Math.floor(totalKbps - 128);
    if (videoKbps < 100)
      throw new Error(`${targetMB} MB is too small for ${Math.round(seconds)} seconds of video.`);
    rate = [
      "-b:v",
      `${videoKbps}k`,
      "-maxrate",
      `${Math.floor(videoKbps * 1.5)}k`,
      "-bufsize",
      `${videoKbps * 2}k`,
    ];
  } else {
    rate = ["-crf", String(Math.max(18, Math.min(35, Number(crf) || 28)))];
  }
  return [
    ...head(overwrite),
    "-i",
    input,
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    ...rate,
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    out,
  ];
}

const resizeVideoArgs = (input, out, { height, overwrite = false } = {}) => [
  ...head(overwrite),
  "-i",
  input,
  "-vf",
  `scale=-2:${Number(height)}`,
  "-c:v",
  "libx264",
  "-preset",
  "medium",
  "-crf",
  "23",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "copy",
  out,
];

/** The subtitle file is copied beside FFmpeg's working folder as subs.srt, so no path is escaped into a filter. */
const burnSubtitlesArgs = (input, out, { overwrite = false } = {}) => [
  ...head(overwrite),
  "-i",
  input,
  "-vf",
  "subtitles=subs.srt",
  "-c:v",
  "libx264",
  "-crf",
  "20",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "copy",
  out,
];

/** One mono 16 kHz WAV piece of the audio, for the transcriber. */
const pieceArgs = (input, out, start, seconds) => [
  "-hide_banner",
  "-nostdin",
  "-y",
  "-ss",
  fmtNum(start),
  "-t",
  fmtNum(seconds),
  "-i",
  input,
  "-vn",
  "-ac",
  "1",
  "-ar",
  "16000",
  "-c:a",
  "pcm_s16le",
  out,
];

const silenceArgs = (input) => [
  "-hide_banner",
  "-nostdin",
  "-nostats",
  "-i",
  input,
  "-map",
  "0:a:0",
  "-af",
  "silencedetect=noise=-35dB:d=0.4",
  "-f",
  "null",
  "-",
];

/** yt-dlp: one item (no playlist), safe file names, the final path printed, no --exec of any kind. */
function ytdlpArgs(url, dir, { kind = "video", ffmpegDir = "" } = {}) {
  const common = [
    // No config file from this PC or the user profile can add an --exec, cookies or another output path.
    "--ignore-config",
    "--no-playlist",
    "--no-exec",
    "--restrict-filenames",
    "--no-mtime",
    "--newline",
    "--no-colors",
    "-P",
    dir,
    "-o",
    // Audio gets its own name: extracting it removes the downloaded source, which must never be an earlier video.
    kind === "audio" ? "%(title).80B [%(id)s] audio.%(ext)s" : "%(title).80B [%(id)s].%(ext)s",
    "--print",
    "after_move:filepath",
    ...(ffmpegDir ? ["--ffmpeg-location", ffmpegDir] : []),
  ];
  const what =
    kind === "audio"
      ? ["-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
      : ["-f", "bv*+ba/b", "--merge-output-format", "mp4"];
  return [...common, ...what, "--", url];
}

/* ------------------------------------------------------------------ parsers */

/** The summary block ebur128 prints at the end of a scan. */
function parseEbur128(stderr) {
  const text = String(stderr || "");
  const at = text.lastIndexOf("Summary:");
  const block = at >= 0 ? text.slice(at) : text;
  const num = (re) => {
    const m = re.exec(block);
    return m ? Number(m[1]) : null;
  };
  const integrated = num(/I:\s+(-?[\d.]+|-inf)\s+LUFS/);
  return {
    integratedLufs: integrated,
    rangeLu: num(/LRA:\s+(-?[\d.]+)\s+LU\b/),
    truePeakDbfs: num(/Peak:\s+(-?[\d.]+)\s+dBFS/),
    threshold: num(/Threshold:\s+(-?[\d.]+)\s+LUFS/),
    found: integrated !== null,
  };
}

/** The JSON object loudnorm prints after pass 1 (the last {...} in stderr). */
function parseLoudnormJson(stderr) {
  const text = String(stderr || "");
  const end = text.lastIndexOf("}");
  const start = text.lastIndexOf("{", end);
  if (start < 0 || end < start) return null;
  try {
    const data = JSON.parse(text.slice(start, end + 1));
    const keys = ["input_i", "input_tp", "input_lra", "input_thresh", "target_offset"];
    for (const key of keys) {
      if (!Number.isFinite(Number(data[key]))) return null;
    }
    return data;
  } catch {
    return null;
  }
}

/** silencedetect's starts and ends → speech spans; pieces at most `maxSeconds` long, cut in silences. */
function speechPieces(stderr, duration, { maxSeconds = 20 } = {}) {
  const total = Number(duration) || 0;
  const silences = [];
  let open = null;
  for (const line of String(stderr || "").split(/\r?\n/)) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (s) open = Math.max(0, Number(s[1]));
    const e = /silence_end:\s*([\d.]+)/.exec(line);
    if (e) {
      silences.push([open ?? 0, Number(e[1])]);
      open = null;
    }
  }
  if (open !== null) silences.push([open, total]);
  const cuts = silences.map(([a, b]) => (a + b) / 2);
  const pieces = [];
  let start = 0;
  while (start < total - 0.05) {
    const limit = start + maxSeconds;
    const inside = cuts.filter((c) => c > start + 1 && c <= limit);
    const end = limit >= total ? total : inside.length ? inside[inside.length - 1] : limit;
    pieces.push({ start, end });
    start = end;
  }
  return pieces;
}

/** Transcribed pieces → an SRT body. Empty pieces are skipped; long lines are wrapped at about 42 characters. */
function toSrt(pieces) {
  const wrap = (text) => {
    const words = String(text).trim().split(/\s+/);
    const lines = [];
    let line = "";
    for (const word of words) {
      if (line && (line + " " + word).length > 42) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
    return lines.join("\n");
  };
  return pieces
    .filter((p) => String(p.text || "").trim())
    .map((p, i) => `${i + 1}\n${srtTime(p.start)} --> ${srtTime(p.end)}\n${wrap(p.text)}\n`)
    .join("\n");
}

/** What ffprobe says, in a short shape. */
function summarizeProbe(data) {
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const format = data?.format || {};
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === "audio");
  const rate = (value) => {
    const [a, b] = String(value || "")
      .split("/")
      .map(Number);
    return a && b ? Math.round((a / b) * 100) / 100 : null;
  };
  return {
    container: format.format_name || null,
    duration: Number(format.duration) || null,
    bytes: Number(format.size) || null,
    bitrate: Number(format.bit_rate) || null,
    video: video
      ? {
          codec: video.codec_name,
          width: video.width,
          height: video.height,
          fps: rate(video.avg_frame_rate),
        }
      : null,
    audio: audio
      ? {
          codec: audio.codec_name,
          sampleRate: Number(audio.sample_rate) || null,
          channels: audio.channels || null,
        }
      : null,
    streams: streams.length,
    tags: format.tags || {},
  };
}

module.exports = {
  AUDIO_TARGETS,
  VIDEO_TARGETS,
  QUALITY,
  parseTime,
  givenTime,
  formatTime,
  srtTime,
  probeArgs,
  loudnessArgs,
  convertArgs,
  extractAudioArgs,
  trimArgs,
  loudnormMeasureArgs,
  loudnormApplyArgs,
  concatList,
  mergeArgs,
  fadeArgs,
  speedArgs,
  volumeArgs,
  compressVideoArgs,
  resizeVideoArgs,
  gifArgs,
  burnSubtitlesArgs,
  pieceArgs,
  silenceArgs,
  ytdlpArgs,
  parseEbur128,
  parseLoudnormJson,
  speechPieces,
  toSrt,
  summarizeProbe,
};
