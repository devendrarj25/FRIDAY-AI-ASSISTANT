// FRIDAY · tools/media/creator-kit · lib/read
//
// What FFmpeg prints, a subtitle file and a chapter list, read into plain values. No file, no process: every function
// here takes text and gives data, and is tested on saved text.

const { parseTime } = require("../../av-studio/lib/args.cjs");

const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
const pad = (n) => String(n).padStart(2, "0");

/** 75 → "01:15"; an hour or more → "1:02:03". The form YouTube reads. */
function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(total % 60)}` : `${pad(m)}:${pad(total % 60)}`;
}

/** silencedetect lines → `[{ start, end }]`; one still open at the end of the file ends with it. */
function silences(log, duration) {
  const out = [];
  let open = null;
  for (const line of String(log).split(/\r?\n|\r/)) {
    const from = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (from) open = Math.max(0, Number(from[1]));
    const to = /silence_end:\s*(-?[\d.]+)/.exec(line);
    if (to) {
      out.push({ start: open ?? 0, end: Number(to[1]) });
      open = null;
    }
  }
  if (open !== null && duration > open) out.push({ start: open, end: duration });
  return out;
}

/** The parts to keep when quiet ones go: `keep` seconds of each pause stay on both sides, crumbs are dropped. */
function keepParts(quiet, duration, keep = 0.15) {
  const parts = [];
  let at = 0;
  for (const { start, end } of quiet) {
    const from = start <= 0.05 ? 0 : start + keep;
    const to = end >= duration - 0.05 ? duration : end - keep;
    if (to - from < 0.1) continue;
    if (from - at >= 0.1) parts.push({ start: at, end: from });
    at = to;
  }
  if (duration - at >= 0.1) parts.push({ start: at, end: duration });
  return parts;
}

function scenes(log) {
  const out = [];
  for (const m of String(log).matchAll(
    /lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)/g,
  ))
    out.push({ at: Number(m[2]), score: Number(m[1]) });
  return out;
}

function blacks(log) {
  return [...String(log).matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)].map((m) => ({
    start: Number(m[1]),
    end: Number(m[2]),
  }));
}

/** metadata=print output → one row per frame with its time, blur (lower is sharper), light and colour. */
function frames(text) {
  const rows = [];
  let row = null;
  for (const line of String(text).split(/\r?\n/)) {
    const time = /pts_time:(-?[\d.]+)/.exec(line);
    if (time) {
      row = { at: Number(time[1]) };
      rows.push(row);
      continue;
    }
    const m = /^lavfi\.(blur|signalstats\.(?:YAVG|YLOW|YHIGH|SATAVG|YDIF))=(-?[\d.]+)/.exec(
      line.trim(),
    );
    if (m && row) row[m[1].replace("signalstats.", "")] = Number(m[2]);
  }
  return rows.filter((r) => Number.isFinite(r.blur));
}

/** The best frame of each stretch of the video: sharp, still, neither dark nor burnt out, with contrast and colour. */
function bestFrames(rows, count) {
  const usable = rows.filter(
    (r) => (r.YAVG ?? 128) > 35 && (r.YAVG ?? 128) < 225 && r.YHIGH - r.YLOW > 40,
  );
  const pool = usable.length ? usable : rows;
  const score = (r) =>
    -r.blur +
    Math.min(120, (r.YHIGH ?? 0) - (r.YLOW ?? 0)) / 60 +
    Math.min(60, r.SATAVG ?? 0) / 60 -
    Math.min(30, r.YDIF ?? 0) / 15;
  if (!pool.length) return [];
  const first = pool[0].at;
  const span = (pool[pool.length - 1].at - first + 0.001) / count;
  const best = new Map();
  for (const r of pool) {
    const slot = Math.min(count - 1, Math.floor((r.at - first) / span));
    if (!best.has(slot) || score(r) > score(best.get(slot))) best.set(slot, r);
  }
  return [...best.values()]
    .sort((a, b) => a.at - b.at)
    .map((r) => ({ at: round(r.at), score: round(score(r)) }));
}

/** The text of a subtitle file: UTF-8, or the UTF-16 that Windows programs write. */
function subtitleText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return Buffer.from(bytes.subarray(0, bytes.length & ~1))
      .swap16()
      .toString("utf16le");
  return bytes.toString("utf8");
}

/** SRT or WebVTT → `[{ start, end, text }]`, tags removed. */
function cues(text) {
  const out = [];
  const stamp = "(?:(\\d+):)?(\\d{1,2}):(\\d{1,2})[.,](\\d{1,3})";
  const line = new RegExp(`${stamp}\\s*-->\\s*${stamp}`);
  const time = (m, at) =>
    Number(m[at] || 0) * 3600 +
    Number(m[at + 1]) * 60 +
    Number(m[at + 2]) +
    Number(m[at + 3].padEnd(3, "0")) / 1000;
  for (const block of String(text)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n[ \t]*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((l) => line.test(l));
    if (at < 0) continue;
    const m = line.exec(lines[at]);
    const words = lines
      .slice(at + 1)
      .map((l) =>
        l
          .replace(/<[^>]*>/g, "")
          .replace(/\{\\[^}]*\}/g, "")
          .trim(),
      )
      .filter(Boolean);
    const start = time(m, 1);
    const end = time(m, 5);
    if (words.length && end > start) out.push({ start, end, lines: words, text: words.join(" ") });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** "00:00 Intro" lines → `[{ at, title }]`; lines that start with no time are ignored. */
function chapterList(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^[\s\-*•[(]*(\d{1,2}(?::\d{1,2}){1,2})[\])]*[\s\-–—:|.]*(.*)$/.exec(raw);
    if (!m) continue;
    const at = parseTime(m[1]);
    out.push({ at, title: m[2].trim(), ...(at === null ? { bad: m[1] } : {}) });
  }
  return out;
}

/** What YouTube asks of chapters: the first at 00:00, three or more, in order, 10 seconds or longer each. */
function chapterProblems(list, duration = null) {
  const problems = [];
  if (!list.length) return ["There is no line that starts with a time such as 00:00."];
  for (const row of list) if (row.at === null) problems.push(`"${row.bad}" is not a time.`);
  const timed = list.filter((row) => row.at !== null);
  if (timed.length && timed[0].at !== 0) problems.push("The first chapter must start at 00:00.");
  if (list.length < 3)
    problems.push(
      `At least 3 chapters are needed; there ${list.length === 1 ? "is 1" : `are ${list.length}`}.`,
    );
  timed.forEach((row, i) => {
    const name = `${clock(row.at)}${row.title ? ` ${row.title}` : ""}`;
    if (!row.title) problems.push(`${name} has no title.`);
    if (i > 0 && row.at <= timed[i - 1].at)
      problems.push(`${name} is not after ${clock(timed[i - 1].at)}.`);
    const next = i + 1 < timed.length ? timed[i + 1].at : duration;
    if (next !== null && next > row.at && next - row.at < 10)
      problems.push(`${name} is shorter than 10 seconds.`);
    if (duration !== null && row.at >= duration)
      problems.push(`${name} starts after the video ends.`);
  });
  return problems;
}

/**
 * Where chapters may start: about `count` of them, each at the likeliest break (`{ at, weight }`) near an even spacing,
 * never closer than 10 seconds to another or to the end.
 */
function chapterStarts(breaks, duration, count) {
  const starts = [0];
  const ideal = duration / count;
  for (let i = 1; i < count; i += 1) {
    const aim = ideal * i;
    const from = Math.max(starts[starts.length - 1] + 10, aim - ideal / 2);
    const to = Math.min(duration - 10, aim + ideal / 2);
    const near = breaks.filter((b) => b.at >= from && b.at <= to);
    if (!near.length) continue;
    const value = (b) => b.weight - Math.abs(b.at - aim) / ideal;
    starts.push(Math.floor(near.reduce((best, b) => (value(b) > value(best) ? b : best)).at));
  }
  return starts.filter((at, i) => i === 0 || at - starts[i - 1] >= 10);
}

module.exports = {
  round,
  clock,
  silences,
  keepParts,
  scenes,
  blacks,
  frames,
  bestFrames,
  subtitleText,
  cues,
  chapterList,
  chapterProblems,
  chapterStarts,
};
