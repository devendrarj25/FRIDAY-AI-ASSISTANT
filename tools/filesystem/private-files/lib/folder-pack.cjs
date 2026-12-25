// FRIDAY · tools/filesystem/private-files · lib/folder-pack
//
// A folder as one stream (POSIX tar with pax records, so long and non-English names and files of any size work), made
// and read piece by piece: the folder's content never lies unlocked in a temporary file. Reading takes ordinary
// files and folders only, and every path must stay inside the folder it is unpacked into.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const BLOCK = 512;
const EMPTY = Buffer.alloc(0);

class PackError extends Error {}

/** Everything under `dir`, sorted: `{ entries: [{ rel, full, dir, size, mtime }], skipped: [{ rel, why }], bytes }`. */
function list(dir, { refuse, stopped }) {
  const entries = [];
  const skipped = [];
  let bytes = 0;
  const walk = (folder, rel) => {
    if (stopped && stopped()) throw new PackError("Stopped.");
    for (const item of fs
      .readdirSync(folder, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(folder, item.name);
      const at = rel ? `${rel}/${item.name}` : item.name;
      if (refuse(full)) skipped.push({ path: at, why: "holds credentials" });
      else if (item.isDirectory()) {
        entries.push({
          rel: at,
          full,
          dir: true,
          size: 0,
          mtime: Math.floor(fs.statSync(full).mtimeMs / 1000),
        });
        walk(full, at);
      } else if (item.isFile()) {
        const stat = fs.statSync(full);
        entries.push({
          rel: at,
          full,
          dir: false,
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs / 1000),
        });
        bytes += stat.size;
      } else skipped.push({ path: at, why: "a link or a special file" });
    }
  };
  walk(dir, "");
  return { entries, skipped, bytes };
}

const pad = (size) => (size % BLOCK ? Buffer.alloc(BLOCK - (size % BLOCK)) : EMPTY);

function header(name, { size, mtime, type }) {
  const out = Buffer.alloc(BLOCK);
  const octal = (value, at, width) =>
    out.write(`${value.toString(8).padStart(width - 1, "0")}\0`, at, "latin1");
  out.write(name.slice(0, 99), 0, "latin1");
  octal(type === "5" ? 0o755 : 0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  // The pax record carries the real size; the old field holds at most 8 GB.
  octal(Math.min(size, 0o77777777777), 124, 12);
  octal(Math.max(0, Math.min(mtime, 0o77777777777)), 136, 12);
  out.write("        ", 148, "latin1");
  out.write(type, 156, "latin1");
  out.write("ustar\0" + "00", 257, "latin1");
  let sum = 0;
  for (const byte of out) sum += byte;
  out.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return out;
}

/** One pax record: its own length in characters is part of it. */
function record(key, value) {
  const body = Buffer.from(` ${key}=${value}\n`, "utf8");
  let length = body.length + 1;
  while (String(length).length + body.length !== length)
    length = String(length).length + body.length;
  return Buffer.concat([Buffer.from(String(length)), body]);
}

async function* pack(entries) {
  let n = 0;
  for (const entry of entries) {
    n += 1;
    const pax = Buffer.concat([record("path", entry.rel), record("size", entry.size)]);
    yield header(`pax/${n}`, { size: pax.length, mtime: entry.mtime, type: "x" });
    yield Buffer.concat([pax, pad(pax.length)]);
    yield header(`entry/${n}`, {
      size: entry.size,
      mtime: entry.mtime,
      type: entry.dir ? "5" : "0",
    });
    if (entry.dir || !entry.size) continue;
    let sent = 0;
    for await (const part of fs.createReadStream(entry.full, { end: entry.size - 1 })) {
      sent += part.length;
      yield part;
    }
    if (sent !== entry.size)
      throw new PackError(
        `${entry.rel} changed while it was being read. Close the program that uses it and try again.`,
      );
    yield pad(entry.size);
  }
  yield Buffer.alloc(BLOCK * 2);
}

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;

/** The place of one packed path under `dir`, or an error: no way up, no drive, no Windows device or stream name. */
function placeOf(dir, rel) {
  const parts = String(rel).split("/");
  const bad = (part) =>
    !part ||
    part === "." ||
    part === ".." ||
    /[\\\0]/.test(part) ||
    (process.platform === "win32" &&
      (/[<>:"|?*\u0001-\u001f]/.test(part) || /[. ]$/.test(part) || RESERVED.test(part)));
  if (!parts.length || parts.some(bad))
    throw new PackError(
      `The locked folder holds a name that is not allowed here: ${String(rel).slice(0, 120)}`,
    );
  return path.join(dir, ...parts);
}

/** Unpacks into `dir` (which must be new): `{ files, folders, bytes }`. */
async function unpack(source, dir) {
  let held = EMPTY;
  const it = source[Symbol.asyncIterator]();
  const more = async () => {
    const { value, done } = await it.next();
    if (done) return false;
    held = held.length ? Buffer.concat([held, value]) : value;
    return true;
  };
  const take = async (n) => {
    const parts = [held];
    let size = held.length;
    while (size < n) {
      const { value, done } = await it.next();
      if (done) throw new PackError("The locked folder ends too early.");
      parts.push(value);
      size += value.length;
    }
    held = parts.length > 1 ? Buffer.concat(parts) : held;
    const out = held.subarray(0, n);
    held = held.subarray(n);
    return out;
  };
  const counts = { files: 0, folders: 0, bytes: 0 };
  let pax = {};
  const times = [];
  for (;;) {
    const head = await take(BLOCK);
    if (head.every((byte) => byte === 0)) break;
    const type = String.fromCharCode(head[156]);
    let size = Number.parseInt(head.toString("latin1", 124, 135), 8);
    const mtime = Number.parseInt(head.toString("latin1", 136, 147), 8) || 0;
    if (type === "x") {
      if (!(size > 0 && size < 1024 * 1024)) throw new PackError("The locked folder is damaged.");
      pax = readPax(await take(size));
      await take(pad(size).length);
      continue;
    }
    if (type !== "0" && type !== "5")
      throw new PackError("The locked folder holds something that is not a file or folder.");
    const at = placeOf(dir, pax.path);
    size = Number(pax.size);
    if (!Number.isSafeInteger(size) || size < 0)
      throw new PackError("The locked folder is damaged.");
    pax = {};
    if (type === "5") {
      fs.mkdirSync(at, { recursive: true });
      counts.folders += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(at), { recursive: true });
    const file = await fs.promises.open(at, "wx");
    try {
      let left = size;
      while (left > 0) {
        if (!held.length && !(await more()))
          throw new PackError("The locked folder ends too early.");
        const part = held.subarray(0, Math.min(left, held.length));
        held = held.subarray(part.length);
        await file.writeFile(part);
        left -= part.length;
      }
    } finally {
      await file.close();
    }
    times.push([at, mtime]);
    counts.files += 1;
    counts.bytes += size;
    await take(pad(size).length);
  }
  // The rest is read to its end, so the last chunk's check runs too.
  while (await more()) held = EMPTY;
  for (const [file, mtime] of times) fs.utimesSync(file, mtime, mtime);
  return counts;
}

function readPax(data) {
  const out = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    const length = Number(data.toString("latin1", at, space));
    if (space < 0 || !Number.isInteger(length) || length < 4 || at + length > data.length)
      throw new PackError("The locked folder is damaged.");
    const line = data.toString("utf8", space + 1, at + length - 1);
    const eq = line.indexOf("=");
    out[line.slice(0, eq)] = line.slice(eq + 1);
    at += length;
  }
  return out;
}

module.exports = { PackError, list, pack, unpack, placeOf };
