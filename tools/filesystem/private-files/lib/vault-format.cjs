// FRIDAY · tools/filesystem/private-files · lib/vault-format
//
// The locked file format (.friday): a password through scrypt gives one AES-256-GCM key; the content is cut into
// chunks, each sealed on its own, so a file of any size is locked and opened without holding it in memory.
//
//   header (54 bytes)  magic "FRIDAYPF" · version 1 · kind (0 file, 1 folder) · scrypt log2(N), r, p · 0 ·
//                      chunk size u32 · made at (ms) u64 · salt 16 · nonce prefix 7 · 5 zero bytes
//   chunk 0            the name, size and date, sealed: a locked file does not tell what it was called
//   chunk 1..n         the content; each is u32 length + ciphertext + 16-byte tag
//
// The nonce of a chunk is prefix(7) | counter(4) | last(1), so chunks cannot be swapped, dropped, repeated or cut off
// without the check failing (the STREAM construction), and the whole header is authenticated with every chunk.
"use strict";

const crypto = require("node:crypto");

const MAGIC = Buffer.from("FRIDAYPF", "latin1");
const VERSION = 1;
const HEADER = 54;
const TAG = 16;
const CHUNK = 1024 * 1024;
const COST = { log2N: 17, r: 8, p: 1 };
const MAX_CHUNKS = 0xffffffff;

class LockError extends Error {}

function makeHeader({ kind, madeAt = Date.now(), cost = COST, chunk = CHUNK }) {
  const head = Buffer.alloc(HEADER);
  MAGIC.copy(head, 0);
  head[8] = VERSION;
  head[9] = kind === "folder" ? 1 : 0;
  head[10] = cost.log2N;
  head[11] = cost.r;
  head[12] = cost.p;
  head.writeUInt32BE(chunk, 14);
  head.writeBigUInt64BE(BigInt(madeAt), 18);
  crypto.randomBytes(16).copy(head, 26);
  crypto.randomBytes(7).copy(head, 42);
  return head;
}

/** The readable part of a locked file, or null when it is not one. Values out of range are refused, never obeyed. */
function readHeader(head) {
  if (head.length < HEADER || !head.subarray(0, 8).equals(MAGIC)) return null;
  const info = {
    version: head[8],
    kind: head[9] === 1 ? "folder" : "file",
    cost: { log2N: head[10], r: head[11], p: head[12] },
    chunk: head.readUInt32BE(14),
    madeAt: Number(head.readBigUInt64BE(18)),
    salt: head.subarray(26, 42),
    prefix: head.subarray(42, 49),
  };
  if (info.version !== VERSION)
    throw new LockError("This file was locked by a newer FRIDAY. Update FRIDAY to open it.");
  const { log2N, r, p } = info.cost;
  // At most 512 MB of memory for the key, whatever a crafted file asks for.
  const memory = 128 * 2 ** Math.min(log2N, 30) * r;
  if (
    log2N < 14 ||
    r < 1 ||
    p < 1 ||
    p > 4 ||
    memory > 2 ** 29 ||
    info.chunk < 1024 ||
    info.chunk > 16 * CHUNK
  )
    throw new LockError("The locked file is damaged.");
  return info;
}

/** The key from a password. The same characters typed on another keyboard give the same key (NFC). */
function keyOf(password, info) {
  const N = 2 ** info.cost.log2N;
  return new Promise((resolve, reject) =>
    crypto.scrypt(
      Buffer.from(String(password).normalize("NFC"), "utf8"),
      info.salt,
      32,
      { N, r: info.cost.r, p: info.cost.p, maxmem: 256 * N * info.cost.r },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

function nonce(info, counter, last) {
  const out = Buffer.alloc(12);
  info.prefix.copy(out, 0);
  out.writeUInt32BE(counter, 7);
  out[11] = last ? 1 : 0;
  return out;
}

function seal(key, info, head, counter, last, data) {
  if (counter >= MAX_CHUNKS) throw new LockError("That is too large for one locked file.");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce(info, counter, last));
  cipher.setAAD(head);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, body, cipher.getAuthTag()]);
}

function open(key, info, head, counter, last, body, tag) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce(info, counter, last), {
    authTagLength: TAG,
  });
  decipher.setAAD(head);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/** Seals `source` (an async iterable of buffers): yields the bytes of the locked file. */
async function* lock({ password, kind, meta, source, cost, chunk = CHUNK }) {
  const head = makeHeader({ kind, cost, chunk });
  const info = readHeader(head);
  const key = await keyOf(password, info);
  try {
    yield head;
    let counter = 0;
    yield seal(key, info, head, counter++, false, Buffer.from(JSON.stringify(meta), "utf8"));
    let held = [];
    let size = 0;
    for await (const part of source) {
      held.push(part);
      size += part.length;
      // One chunk stays behind until more data follows, because the last one is marked as last.
      while (size > chunk) {
        const all = Buffer.concat(held);
        yield seal(key, info, head, counter++, false, all.subarray(0, chunk));
        held = [all.subarray(chunk)];
        size = all.length - chunk;
      }
    }
    yield seal(key, info, head, counter, true, Buffer.concat(held));
  } finally {
    key.fill(0);
  }
}

/** Reads exact byte counts out of an async iterable. */
function reader(source) {
  const it = source[Symbol.asyncIterator]();
  let held = Buffer.alloc(0);
  let ended = false;
  const need = async (n) => {
    const parts = [held];
    let size = held.length;
    while (size < n && !ended) {
      const { value, done } = await it.next();
      if (done) ended = true;
      else {
        parts.push(value);
        size += value.length;
      }
    }
    held = parts.length > 1 ? Buffer.concat(parts) : held;
  };
  return {
    async take(n) {
      await need(n);
      if (held.length < n) return null;
      const out = held.subarray(0, n);
      held = held.subarray(n);
      return out;
    },
    async atEnd() {
      await need(1);
      return held.length === 0;
    },
    close: async () => {
      if (it.return) await it.return();
    },
  };
}

const DAMAGED = "The locked file is damaged or was cut short, so nothing was opened.";

/**
 * Opens a locked stream: `{ info, meta, content, close }`, `content` an async iterable of buffers that throws a LockError when
 * any chunk fails its check. The caller keeps the output away from its final name until `content` has ended.
 */
async function unlock({ password, source }) {
  const input = reader(source);
  const raw = await input.take(HEADER);
  const info = raw && readHeader(raw);
  if (!info) {
    await input.close();
    throw new LockError("That is not a file FRIDAY locked.");
  }
  // The header is copied: it authenticates every chunk after the read buffer has moved on.
  const head = Buffer.from(raw);
  info.salt = head.subarray(26, 42);
  info.prefix = head.subarray(42, 49);
  const key = await keyOf(password, info);
  const next = async (counter) => {
    const size = await input.take(4);
    if (!size) throw new LockError(DAMAGED);
    const length = size.readUInt32BE();
    if (length > info.chunk + 65536) throw new LockError(DAMAGED);
    const body = await input.take(length);
    const tag = body && (await input.take(TAG));
    if (!tag) throw new LockError(DAMAGED);
    const last = await input.atEnd();
    try {
      return { data: open(key, info, head, counter, last, body, tag), last };
    } catch {
      throw new LockError(
        counter === 0 ? "The password is wrong, or the file is damaged." : DAMAGED,
      );
    }
  };
  let meta;
  try {
    const first = await next(0);
    if (first.last) throw new LockError(DAMAGED);
    meta = JSON.parse(first.data.toString("utf8"));
  } catch (error) {
    key.fill(0);
    await input.close();
    throw error instanceof LockError ? error : new LockError(DAMAGED);
  }
  async function* content() {
    try {
      for (let counter = 1; ; counter += 1) {
        const { data, last } = await next(counter);
        yield data;
        if (last) return;
      }
    } finally {
      key.fill(0);
      await input.close();
    }
  }
  /** For a caller that reads no content after all: forgets the key and closes the source. */
  const close = async () => {
    key.fill(0);
    await input.close();
  };
  return { info, meta, content: content(), close };
}

module.exports = { HEADER, COST, CHUNK, LockError, readHeader, lock, unlock };
