// FRIDAY · tools/media/creator-kit · lib/build
//
// Pure FFmpeg argument lists and filter graphs for Creator Kit. Every list is an array (no shell), a file path is only
// ever an argument of its own, and what goes inside a filter graph is a number or a fixed word.

const { AUDIO_TARGETS } = require("../../av-studio/lib/args.cjs");

const num = (n) => String(Math.round(Number(n) * 1000) / 1000);
const head = (overwrite) => ["-hide_banner", "-nostdin", overwrite ? "-y" : "-n"];
const scan = (input) => ["-hide_banner", "-nostdin", "-nostats", "-i", input];
const X264 = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p"];
const AAC = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"];
const STEREO = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

/** The sound codec that fits the output's file type. */
function audioCodec(ext) {
  return (
    {
      mp3: ["-c:a", "libmp3lame", "-q:a", "2"],
      wav: ["-c:a", "pcm_s16le"],
      flac: ["-c:a", "flac"],
      ogg: ["-c:a", "libvorbis", "-q:a", "6"],
      webm: ["-c:a", "libopus", "-b:a", "160k"],
    }[ext] || AAC
  );
}
const isAudio = (ext) => AUDIO_TARGETS.includes(ext) || ["aac", "opus", "wma"].includes(ext);
const fast = (ext) => (["mp4", "m4a", "mov"].includes(ext) ? ["-movflags", "+faststart"] : []);

const silenceArgs = (input, { noiseDb = -35, minSeconds = 0.6 } = {}) => [
  ...scan(input),
  "-map",
  "0:a:0",
  "-af",
  `silencedetect=noise=${num(noiseDb)}dB:d=${num(minSeconds)}`,
  "-f",
  "null",
  "-",
];

const scenesArgs = (input, { threshold = 10 } = {}) => [
  ...scan(input),
  "-map",
  "0:v:0",
  "-vf",
  `scale=320:-2,scdet=threshold=${num(threshold)}`,
  "-an",
  "-f",
  "null",
  "-",
];

/** The kept parts, one trim each, joined: picture and sound of a part always leave together, so they stay in step. */
function keepGraph(parts, { video, audio }) {
  const out = [];
  const n = parts.length;
  const names = (kind) => parts.map((_p, i) => `[${kind}${i}]`).join("");
  if (video) out.push(`[0:v:0]${n > 1 ? `split=${n}${names("vi")}` : "null[vi0]"}`);
  if (audio) out.push(`[0:a:0]${n > 1 ? `asplit=${n}${names("ai")}` : "anull[ai0]"}`);
  parts.forEach(({ start, end }, i) => {
    const cut = `start=${num(start)}:end=${num(end)}`;
    if (video) out.push(`[vi${i}]trim=${cut},setpts=PTS-STARTPTS[v${i}]`);
    if (audio) out.push(`[ai${i}]atrim=${cut},asetpts=PTS-STARTPTS[a${i}]`);
  });
  const inputs = parts
    .map((_p, i) => `${video ? `[v${i}]` : ""}${audio ? `[a${i}]` : ""}`)
    .join("");
  out.push(
    `${inputs}concat=n=${n}:v=${video ? 1 : 0}:a=${audio ? 1 : 0}${video ? "[v]" : ""}${audio ? "[a]" : ""}`,
  );
  return out.join(";\n");
}

/** A graph can be longer than a Windows command line, so it is read from a file; FFmpeg 7 renamed that option. */
const keepArgs = (input, graphFile, out, { video, audio, ext, major, overwrite }) => [
  ...head(overwrite),
  "-i",
  input,
  major >= 7 ? "-/filter_complex" : "-filter_complex_script",
  graphFile,
  ...(video ? ["-map", "[v]", ...X264] : []),
  ...(audio ? ["-map", "[a]", ...audioCodec(ext)] : []),
  ...fast(ext),
  out,
];

const FOCUS = { left: "0", center: "(iw-ow)/2", right: "iw-ow" };
/** 9:16 at 1080x1920: the picture cropped, or whole over a blurred copy of itself. */
function verticalArgs(
  input,
  out,
  { start = 0, seconds, style = "blur", focus = "center", overwrite } = {},
) {
  const graph =
    style === "crop"
      ? `[0:v:0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:${FOCUS[focus] || FOCUS.center}:(ih-oh)/2,setsar=1[v]`
      : "[0:v:0]split=2[b][f];" +
        "[b]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=12,scale=1080:1920,eq=brightness=-0.08[back];" +
        "[f]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2[front];" +
        "[back][front]overlay=(W-w)/2:(H-h)/2,setsar=1[v]";
  return [
    ...head(overwrite),
    ...(start > 0 ? ["-ss", num(start)] : []),
    ...(seconds ? ["-t", num(seconds)] : []),
    "-i",
    input,
    "-filter_complex",
    graph,
    "-map",
    "[v]",
    "-map",
    "0:a:0?",
    ...X264,
    ...AAC,
    "-movflags",
    "+faststart",
    out,
  ];
}

const NOISE = { light: 8, medium: 14, strong: 24 };
/** Rumble out, steady noise down (the floor is followed while it plays), then an even speaking level. */
const cleanVoiceArgs = (
  input,
  out,
  { strength = "medium", target = -16, video, ext, overwrite },
) => [
  ...head(overwrite),
  "-i",
  input,
  ...(video ? ["-map", "0:v:0", "-c:v", "copy"] : ["-vn"]),
  "-map",
  "0:a:0",
  "-af",
  `highpass=f=80,afftdn=nr=${NOISE[strength] || NOISE.medium}:nf=-40:tn=1,loudnorm=I=${num(target)}:TP=-1.5:LRA=11:print_format=json`,
  ...audioCodec(ext),
  "-ar",
  "48000",
  ...fast(ext),
  out,
];

/** Music under a voice: looped to the voice's length, quieter whenever someone speaks, faded out at the end. */
function duckArgs(voice, music, out, { musicDb = -10, seconds, video, ext, overwrite }) {
  const fade = Math.min(2, seconds / 4);
  const graph = [
    `[0:a:0]${STEREO},asplit=2[voice][key]`,
    `[1:a:0]${STEREO},volume=${num(musicDb)}dB,atrim=0:${num(seconds)},afade=t=out:st=${num(seconds - fade)}:d=${num(fade)}[music]`,
    "[music][key]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=450[low]",
    "[voice][low]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0[a]",
  ].join(";");
  return [
    ...head(overwrite),
    "-i",
    voice,
    "-stream_loop",
    "-1",
    "-i",
    music,
    "-filter_complex",
    graph,
    ...(video ? ["-map", "0:v:0", "-c:v", "copy"] : []),
    "-map",
    "[a]",
    ...audioCodec(ext),
    "-t",
    num(seconds),
    ...fast(ext),
    out,
  ];
}

/**
 * Intro, video and outro in one: every part takes the main video's size and frame rate, a part without sound gets
 * silence, and `fade` seconds of picture and sound overlap at each join (0 is a plain cut).
 */
function joinArgs(parts, out, { width, height, fps, fade = 0.5, overwrite }) {
  const graph = [];
  parts.forEach((part, i) => {
    const d = num(part.seconds);
    graph.push(
      `[${i}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,` +
        `fps=${fps},format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=0:${d},setpts=PTS-STARTPTS,settb=AVTB[v${i}]`,
      part.audio
        ? `[${i}:a:0]${STEREO},apad,atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`
        : `anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp,atrim=0:${d}[a${i}]`,
    );
  });
  if (fade > 0) {
    let v = "v0";
    let a = "a0";
    let length = parts[0].seconds;
    for (let i = 1; i < parts.length; i += 1) {
      const lastOne = i === parts.length - 1;
      const [nv, na] = lastOne ? ["v", "a"] : [`vx${i}`, `ax${i}`];
      graph.push(
        `[${v}][v${i}]xfade=transition=fade:duration=${num(fade)}:offset=${num(length - fade)}[${nv}]`,
        `[${a}][a${i}]acrossfade=d=${num(fade)}[${na}]`,
      );
      length += parts[i].seconds - fade;
      v = nv;
      a = na;
    }
  } else
    graph.push(
      `${parts.map((_p, i) => `[v${i}][a${i}]`).join("")}concat=n=${parts.length}:v=1:a=1[v][a]`,
    );
  return [
    ...head(overwrite),
    ...parts.flatMap((part) => ["-i", part.path]),
    "-filter_complex",
    graph.join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    ...X264,
    ...AAC,
    "-movflags",
    "+faststart",
    out,
  ];
}

/** The caption file sits in FFmpeg's working folder as captions.ass, so no path is written into a filter. */
const burnArgs = (input, out, { overwrite }) => [
  ...head(overwrite),
  "-i",
  input,
  "-map",
  "0:v:0",
  "-map",
  "0:a:0?",
  "-vf",
  "ass=captions.ass",
  ...X264,
  ...AAC,
  "-movflags",
  "+faststart",
  out,
];

/** Sharpness, light and colour of a few hundred small frames spread over the video. */
const framesArgs = (input, { seconds }) => [
  ...scan(input),
  "-map",
  "0:v:0",
  "-an",
  "-vf",
  `fps=${num(Math.max(0.01, Math.min(4, 300 / Math.max(1, seconds))))},scale=480:-2,format=yuv420p,blurdetect,signalstats,metadata=mode=print:file=-`,
  "-f",
  "null",
  "-",
];
const frameArgs = (input, out, at, { overwrite }) => [
  ...head(overwrite),
  "-ss",
  num(at),
  "-i",
  input,
  "-map",
  "0:v:0",
  "-frames:v",
  "1",
  "-q:v",
  "2",
  "-update",
  "1",
  out,
];

const blackArgs = (input) => [
  ...scan(input),
  "-map",
  "0:v:0",
  "-an",
  "-vf",
  "scale=320:-2,blackdetect=d=0.5:pix_th=0.10",
  "-f",
  "null",
  "-",
];

/** One part: copied as it is (from the nearest key frame), or encoded again for an exact cut. */
const partArgs = (input, out, { start, seconds, exact, video, ext, overwrite }) => [
  ...head(overwrite),
  "-ss",
  num(start),
  "-i",
  input,
  "-t",
  num(seconds),
  "-map",
  "0:v:0?",
  "-map",
  "0:a:0?",
  ...(exact
    ? [...(video ? X264 : ["-vn"]), ...audioCodec(ext)]
    : ["-c", "copy", "-avoid_negative_ts", "make_zero"]),
  ...fast(ext),
  out,
];

module.exports = {
  num,
  isAudio,
  silenceArgs,
  scenesArgs,
  keepGraph,
  keepArgs,
  verticalArgs,
  cleanVoiceArgs,
  duckArgs,
  joinArgs,
  burnArgs,
  framesArgs,
  frameArgs,
  blackArgs,
  partArgs,
};
