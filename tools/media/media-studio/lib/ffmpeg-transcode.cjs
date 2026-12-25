// FRIDAY · tools/media/media-studio · lib/ffmpeg-transcode (was tools/media/ffmpeg-transcode)
//
// One file in, one file out, both inside the folders FRIDAY may use. The extra arguments change how the sound and the
// picture are made and nothing else: FFmpeg can also read and write other files and addresses (a second -i, a bare
// name, movie=, tee), so an option is taken only when it is on the list here.
const fs = require("node:fs");
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const TIMEOUT_MS = 10 * 60_000;
/** Options that stand alone, and options that take the next argument. A stream may follow both (-c:v, -b:a:0). */
const ALONE = new Set(["-vn", "-an", "-sn", "-dn", "-shortest"]);
const WITH_VALUE = new Set(
  (
    "-c -codec -vcodec -acodec -b -crf -cq -qp -q -preset -tune -profile -level -r -s -aspect -pix_fmt -g -bf -maxrate -minrate " +
    "-bufsize -ar -ac -af -vf -filter -vol -ss -t -to -frames -vframes -map -map_metadata -map_chapters -metadata -disposition " +
    "-movflags -threads -compression_level -vbr -application -loop -tag -strict"
  ).split(" "),
);
/** What a filter chain may be made of: these filters work on the sound and picture and open no file. */
const FILTERS = new Set(
  (
    "scale fps format crop pad transpose hflip vflip rotate setsar setdar setpts trim fade eq hue unsharp boxblur gblur " +
    "yadif bwdif deshake hqdn3d nlmeans tonemap colorspace colorbalance negate null reverse " +
    "aresample aformat atempo volume loudnorm dynaudnorm afade atrim asetpts highpass lowpass equalizer acompressor " +
    "alimiter afftdn silenceremove pan channelmap areverse anull asetrate"
  ).split(" "),
);

/** The first filter of a chain that is not on the list, or "". */
function filterProblem(chain) {
  for (const step of String(chain).split(/[,;]/)) {
    const name = step
      .replace(/\[[^\]]*\]/g, "")
      .trim()
      .split("=")[0]
      .split("@")[0];
    if (name && !FILTERS.has(name)) return name.slice(0, 40);
  }
  return "";
}

/** Why these extra arguments are not used, or "". */
function argsProblem(args) {
  for (let i = 0; i < args.length; i += 1) {
    const option = args[i].split(":")[0];
    if (ALONE.has(args[i])) continue;
    if (!WITH_VALUE.has(option))
      return `“${args[i].slice(0, 60)}” is not an option FRIDAY passes to FFmpeg. It may set the format, quality, size, length and filters.`;
    i += 1;
    const value = args[i];
    if (value === undefined) return `“${option}” needs a value.`;
    if (["-af", "-vf", "-filter"].includes(option)) {
      const bad = filterProblem(value);
      if (bad) return `The filter “${bad}” is not one FRIDAY uses here.`;
    }
  }
  return "";
}

async function run(input = {}, ctx = {}) {
  const runtime = ctx.runtime || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const scoped = { ...ctx, root: ctx.root || input.root };
  const missing = await runtime.need("ffmpeg", "ffmpeg");
  if (missing) return missing;
  const from = String(input.input || input.path || "").trim();
  const to = String(input.output || "").trim();
  if (!from || !to) return { ok: false, error: "input and output paths are required." };
  if ([from, to].some((name) => /^[a-z][a-z0-9+.-]+:\/\//i.test(name)))
    return { ok: false, error: "Give files on this PC, not addresses." };
  const args = Array.isArray(input.args) ? input.args.map(String) : [];
  const problem = argsProblem(args);
  if (problem) return { ok: false, error: problem };
  const source = runtime.resolveRead(scoped, from);
  if (!source.ok) return source;
  const target = runtime.outputPath(scoped, source.path, {
    out: to,
    overwrite: input.overwrite === true,
  });
  if (!target.ok) return target;
  if (!path.extname(target.path))
    return { ok: false, error: "Give the output a file ending, such as .mp4 or .mp3." };
  if (input.probe) return { ok: true, probe: true, would: "transcode", out: target.path };
  if (!fs.existsSync(source.path)) return { ok: false, error: `“${from}” does not exist.` };
  if (path.resolve(source.path) === path.resolve(target.path))
    return { ok: false, error: "The output must be another file than the input." };
  fs.mkdirSync(path.dirname(target.path), { recursive: true });
  // Written beside the target first: a failed or stopped run leaves no half file and no lost old one.
  const part = path.join(
    path.dirname(target.path),
    `~${process.pid}-${Date.now().toString(36)}.part${path.extname(target.path)}`,
  );
  const done = await runtime.runBin(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-protocol_whitelist",
      "file",
      "-i",
      `file:${source.path}`,
      ...args,
      `file:${part}`,
    ],
    { catalogId: "ffmpeg", timeoutMs: TIMEOUT_MS, cwd: path.dirname(target.path) },
  );
  try {
    if (!done.ok)
      return { ...done, stdout: undefined, output: String(done.stderr || "").slice(-4000) };
    fs.renameSync(part, target.path);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return { ok: true, out: target.path, bytes: fs.statSync(target.path).size };
}

module.exports = { run, argsProblem };
