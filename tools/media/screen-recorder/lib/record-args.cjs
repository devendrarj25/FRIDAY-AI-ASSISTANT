// FRIDAY · tools/media/screen-recorder · lib/record-args
//
// Pure builders for the FFmpeg screen recording on Windows: Desktop Duplication (`ddagrab`) when this FFmpeg has it,
// GDI (`gdigrab`) otherwise and for a single window. Sound is system audio only, from a loopback device (Stereo Mix
// and the like); a microphone is never chosen, whatever it is called.

/** Device names that carry what the PC plays, never what a microphone hears. */
const LOOPBACK =
  /(stereo mix|what u hear|wave ?out|loopback|virtual-audio-capturer|cable output|monitor of)/i;
const MICROPHONE = /(microphone|mic\b|headset|webcam|array|line in)/i;

/** The audio devices in `ffmpeg -list_devices true -f dshow -i dummy` output (both the old and the new layout). */
function parseDshowAudio(stderr) {
  const names = [];
  let inAudio = false;
  for (const line of String(stderr || "").split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) inAudio = true;
    else if (/DirectShow video devices/i.test(line)) inAudio = false;
    if (/Alternative name/i.test(line)) continue;
    const m = /"([^"]+)"(?:\s*\((audio|video)\))?/.exec(line);
    if (!m) continue;
    const kind = m[2] || (inAudio ? "audio" : "video");
    if (kind === "audio") names.push(m[1]);
  }
  return names;
}

/** The loopback device to record system sound from, or null. */
function pickLoopback(devices) {
  return (devices || []).find((name) => LOOPBACK.test(name) && !MICROPHONE.test(name)) || null;
}

const hasDdagrab = (filtersOutput) => /\sddagrab\s/.test(String(filtersOutput || ""));

const even = (n) => Math.max(2, Math.floor(Number(n) / 2) * 2);

/**
 * recordArgs({ out, fps, seconds, display, window, region, audioDevice, ddagrab }) → FFmpeg arguments.
 * `window` (a title) always uses gdigrab; a display index uses ddagrab's output_idx when available.
 */
function recordArgs({
  out,
  fps = 30,
  seconds = 600,
  display = 0,
  window = "",
  region = null,
  audioDevice = null,
  ddagrab = false,
}) {
  const rate = String(Math.max(5, Math.min(60, Math.round(Number(fps) || 30))));
  const video = [];
  const filters = [];
  if (window) {
    video.push("-f", "gdigrab", "-framerate", rate, "-draw_mouse", "1", "-i", `title=${window}`);
  } else if (ddagrab) {
    const parts = [
      `output_idx=${Math.max(0, Number(display) || 0)}`,
      `framerate=${rate}`,
      "draw_mouse=1",
    ];
    if (region)
      parts.push(
        `offset_x=${Math.round(region.x)}`,
        `offset_y=${Math.round(region.y)}`,
        `video_size=${even(region.w)}x${even(region.h)}`,
      );
    video.push("-f", "lavfi", "-i", `ddagrab=${parts.join(":")}`);
    filters.push("hwdownload", "format=bgra");
  } else {
    video.push("-f", "gdigrab", "-framerate", rate, "-draw_mouse", "1");
    if (region)
      video.push(
        "-offset_x",
        String(Math.round(region.x)),
        "-offset_y",
        String(Math.round(region.y)),
        "-video_size",
        `${even(region.w)}x${even(region.h)}`,
      );
    video.push("-i", "desktop");
  }
  const audio = audioDevice ? ["-f", "dshow", "-i", `audio=${audioDevice}`] : [];
  filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2", "format=yuv420p");
  return [
    "-hide_banner",
    "-y",
    ...video,
    ...audio,
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    ...(audioDevice ? ["-c:a", "aac", "-b:a", "160k"] : ["-an"]),
    // Fragmented MP4: even a recording cut short by a crash stays playable.
    "-movflags",
    "+frag_keyframe+empty_moov",
    "-t",
    String(Math.max(1, Math.round(Number(seconds) || 600))),
    out,
  ];
}

module.exports = { parseDshowAudio, pickLoopback, hasDdagrab, recordArgs, LOOPBACK, MICROPHONE };
