// FRIDAY · tools/filesystem/bulk-rename · lib/meta
//
// The few facts a rename needs from a photo or a video, read straight from the file's own header: when it was taken,
// the camera, the lens, ISO and the size in pixels. EXIF is found in JPEG, TIFF-based RAW (DNG, NEF, CR2, ARW), PNG,
// WebP and HEIC/AVIF; the recording time in MP4, MOV and M4V. No program and no process per file, so a folder of a
// thousand photos is read in seconds. A file with no such data answers an empty object, never a guess.

const fs = require("node:fs");
const path = require("node:path");

const TIFF_EXT = new Set([".tif", ".tiff", ".dng", ".nef", ".cr2", ".arw"]);
const HEIF_EXT = new Set([".heic", ".heif", ".avif"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v"]);
const HEAD_BYTES = 1024 * 1024;
/** 1904-01-01 (the MP4 epoch) to 1970-01-01, in seconds. */
const MP4_EPOCH = 2082844800;

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  const got = fs.readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, got);
}

/** "2024:05:01 10:22:33" → its parts, or null for the blank or zero dates some cameras write. */
function exifDate(text) {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(text || ""));
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 60) return null;
  return { year, month, day, hour, minute, second };
}

/** The parts of a moment on this PC's own clock. */
function localParts(ms) {
  const d = new Date(ms);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
  };
}

/** Reads a TIFF block (what EXIF is made of). Every offset is checked, so a damaged file gives fewer facts, not a crash. */
function parseTiff(block) {
  if (block.length < 8) return {};
  const order = block.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return {};
  const little = order === "II";
  const u16 = (at) => {
    if (at + 2 > block.length) return 0;
    return little ? block.readUInt16LE(at) : block.readUInt16BE(at);
  };
  const u32 = (at) => {
    if (at + 4 > block.length) return 0;
    return little ? block.readUInt32LE(at) : block.readUInt32BE(at);
  };
  if (u16(2) !== 42) return {};
  const ifd = (at) => {
    const tags = new Map();
    if (!at || at + 2 > block.length) return tags;
    const count = Math.min(u16(at), 512);
    for (let i = 0; i < count; i += 1) {
      const entry = at + 2 + i * 12;
      if (entry + 12 > block.length) break;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const n = u32(entry + 4);
      if (type === 2) {
        const from = n <= 4 ? entry + 8 : u32(entry + 8);
        if (n > 0 && n < 4096 && from + n <= block.length)
          tags.set(
            tag,
            block
              .toString("utf8", from, from + n)
              .replace(/\0[\s\S]*$/, "")
              .trim(),
          );
      } else if (type === 3) tags.set(tag, u16(entry + 8));
      else if (type === 4) tags.set(tag, u32(entry + 8));
    }
    return tags;
  };
  const main = ifd(u32(4));
  const exif = ifd(Number(main.get(0x8769)) || 0);
  const out = {
    make: main.get(0x010f),
    model: main.get(0x0110),
    lens: exif.get(0xa434),
    iso: exif.get(0x8827),
    width: exif.get(0xa002) || main.get(0x0100),
    height: exif.get(0xa003) || main.get(0x0101),
    taken: exifDate(exif.get(0x9003)) || exifDate(exif.get(0x9004)) || exifDate(main.get(0x0132)),
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value));
}

function readJpeg(fd) {
  let at = 2;
  let found = {};
  let size = null;
  for (let i = 0; i < 200; i += 1) {
    const head = readAt(fd, at, 9);
    if (head.length < 4 || head[0] !== 0xff) break;
    const marker = head[1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = head.readUInt16BE(2);
    if (marker === 0xda || marker === 0xd9 || length < 2) break;
    if (marker === 0xe1 && !found.taken) {
      const body = readAt(fd, at + 4, length - 2);
      if (body.toString("latin1", 0, 6) === "Exif\0\0") found = parseTiff(body.subarray(6));
    } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (head.length >= 9) size = { width: head.readUInt16BE(7), height: head.readUInt16BE(5) };
      break;
    }
    at += 2 + length;
  }
  return { ...found, ...(size || {}) };
}

function readPng(fd) {
  let at = 8;
  let out = {};
  for (let i = 0; i < 1000; i += 1) {
    const head = readAt(fd, at, 16);
    if (head.length < 12) break;
    const length = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    if (type === "IHDR" && head.length >= 16)
      out = { ...out, width: head.readUInt32BE(8), height: readAt(fd, at + 12, 4).readUInt32BE(0) };
    else if (type === "eXIf" && length < HEAD_BYTES)
      out = { ...parseTiff(readAt(fd, at + 8, length)), width: out.width, height: out.height };
    else if (type === "IEND") break;
    at += 12 + length;
  }
  return out;
}

function readWebp(fd) {
  let at = 12;
  for (let i = 0; i < 200; i += 1) {
    const head = readAt(fd, at, 8);
    if (head.length < 8) break;
    const length = head.readUInt32LE(4);
    if (head.toString("latin1", 0, 4) === "EXIF" && length < HEAD_BYTES) {
      const body = readAt(fd, at + 8, length);
      return parseTiff(body.toString("latin1", 0, 6) === "Exif\0\0" ? body.subarray(6) : body);
    }
    at += 8 + length + (length % 2);
  }
  return {};
}

/** HEIC keeps EXIF as one item of its container; the block is recognised by its own signature near the start. */
function readHeif(fd) {
  const head = readAt(fd, 0, HEAD_BYTES);
  for (const mark of ["Exif\0\0II*\0", "Exif\0\0MM\0*"]) {
    const at = head.indexOf(Buffer.from(mark, "latin1"));
    if (at >= 0) return parseTiff(head.subarray(at + 6));
  }
  return {};
}

/** The boxes of an MP4 between two offsets: `[{ type, at, end }]` (`at` is where the content starts). */
function boxes(fd, from, to) {
  const out = [];
  let at = from;
  while (at + 8 <= to && out.length < 500) {
    const head = readAt(fd, at, 16);
    if (head.length < 8) break;
    let size = head.readUInt32BE(0);
    let skip = 8;
    if (size === 1 && head.length >= 16) {
      size = Number(head.readBigUInt64BE(8));
      skip = 16;
    } else if (size === 0) size = to - at;
    if (size < skip) break;
    out.push({ type: head.toString("latin1", 4, 8), at: at + skip, end: Math.min(at + size, to) });
    at += size;
  }
  return out;
}

function readVideo(fd, bytes) {
  const moov = boxes(fd, 0, bytes).find((box) => box.type === "moov");
  if (!moov) return {};
  const out = {};
  for (const box of boxes(fd, moov.at, moov.end)) {
    if (box.type === "mvhd") {
      const head = readAt(fd, box.at, 12);
      if (head.length < 12) continue;
      const seconds = head[0] === 1 ? Number(head.readBigUInt64BE(4)) : head.readUInt32BE(4);
      // Most phones write UTC here; a zero means the app left it blank.
      if (seconds > MP4_EPOCH) out.taken = localParts((seconds - MP4_EPOCH) * 1000);
    } else if (box.type === "trak" && !out.width) {
      const tkhd = boxes(fd, box.at, box.end).find((inner) => inner.type === "tkhd");
      if (!tkhd || tkhd.end - tkhd.at < 84) continue;
      const tail = readAt(fd, tkhd.end - 8, 8);
      const width = tail.readUInt32BE(0) >>> 16;
      const height = tail.readUInt32BE(4) >>> 16;
      if (width && height) Object.assign(out, { width, height });
    }
  }
  return out;
}

/** `{ taken?, make?, model?, lens?, iso?, width?, height? }` for a file; `{}` when it carries none of it. */
function readMeta(file) {
  const ext = path.extname(file).toLowerCase();
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const start = readAt(fd, 0, 12);
    if (start.length < 12) return {};
    if (start[0] === 0xff && start[1] === 0xd8) return readJpeg(fd);
    if (start.readUInt32BE(0) === 0x89504e47) return readPng(fd);
    if (start.toString("latin1", 0, 4) === "RIFF" && start.toString("latin1", 8, 12) === "WEBP")
      return readWebp(fd);
    if (HEIF_EXT.has(ext)) return readHeif(fd);
    if (VIDEO_EXT.has(ext)) return readVideo(fd, fs.fstatSync(fd).size);
    if (TIFF_EXT.has(ext)) return parseTiff(readAt(fd, 0, HEAD_BYTES));
    return {};
  } catch {
    return {};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { readMeta, parseTiff, exifDate, localParts };
