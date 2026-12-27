"use strict";

/**
 * GGUF header reader (pure parser plus two thin readers): the facts of a model that decide how much memory its context
 * costs, read from the FIRST BYTES of the file only (a local file, or an HTTP range of the resolved URL), never the
 * weights. GGUF v2 and v3, little-endian.
 *
 * The parser reads the metadata key-values until the tokenizer block (the architecture keys come before it) and keeps
 * every scalar and every short numeric array. `deriveKv` turns the architecture keys into the figures the planner and the
 * model load manager use: total layers, full-attention layers, `kvBytesPerToken` and `kvFixedBytes` (f16 cache), the
 * context length and the expert counts. `config/chat-tiers.json` keeps its hand-copied figures only as the offline
 * planning fallback; a figure read from a header is exact for that file and replaces them once a model has resolved.
 *
 * Layers that hold no key-value cache (a recurrent or linear-attention layer: a key-value head count of 0, or the
 * layers between `full_attention_interval` steps) cost nothing per token. A sliding-window layer costs its window once
 * (fixed), a full-attention layer costs per token. Layers that share the cache of an earlier layer
 * (`attention.shared_kv_layers`) cost nothing. A model whose pattern the header does not state is counted as
 * all full attention (the larger, safe figure).
 */

const fs = require("node:fs");
const path = require("node:path");

const MAGIC = 0x46554747; // "GGUF" read as a little-endian u32
const TYPES = {
  U8: 0,
  I8: 1,
  U16: 2,
  I16: 3,
  U32: 4,
  I32: 5,
  F32: 6,
  BOOL: 7,
  STRING: 8,
  ARRAY: 9,
  U64: 10,
  I64: 11,
  F64: 12,
};
const WIDTH = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const SHORT_ARRAY = 4096; // a numeric array longer than this is skipped (a vocabulary score table, not a per-layer list)
const FIRST_READ = 256 * 1024;
const MAX_READ = 32 * 1024 * 1024;

class Incomplete extends Error {
  constructor(need) {
    super("the header is longer than the bytes read");
    this.need = need;
  }
}

class GgufError extends Error {}

function scalar(buf, at, type) {
  switch (type) {
    case TYPES.U8:
      return buf.readUInt8(at);
    case TYPES.I8:
      return buf.readInt8(at);
    case TYPES.U16:
      return buf.readUInt16LE(at);
    case TYPES.I16:
      return buf.readInt16LE(at);
    case TYPES.U32:
      return buf.readUInt32LE(at);
    case TYPES.I32:
      return buf.readInt32LE(at);
    case TYPES.F32:
      return buf.readFloatLE(at);
    case TYPES.BOOL:
      return buf.readUInt8(at) !== 0;
    case TYPES.U64: {
      const v = buf.readBigUInt64LE(at);
      return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null;
    }
    case TYPES.I64: {
      const v = buf.readBigInt64LE(at);
      return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(-Number.MAX_SAFE_INTEGER)
        ? Number(v)
        : null;
    }
    case TYPES.F64:
      return buf.readDoubleLE(at);
    default:
      throw new GgufError(`unknown value type ${type}`);
  }
}

function count64(buf, at) {
  const v = buf.readBigUInt64LE(at);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new GgufError("a length is out of range");
  return Number(v);
}

/**
 * Parse the header at the start of `buf`.
 * @returns {{ok: true, version: number, tensorCount: number, kvCount: number, kv: object, bytesRead: number}
 *   | {ok: false, incomplete: true, need: number}}  `need` is a byte count that would let the parse go further.
 * Throws a GgufError for bytes that are not a GGUF v2 or v3 header.
 */
function parseGgufHeader(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  let at = 0;
  const need = (n) => {
    if (at + n > buf.length) throw new Incomplete(at + n);
  };
  const u32 = () => {
    need(4);
    const v = buf.readUInt32LE(at);
    at += 4;
    return v;
  };
  const u64 = () => {
    need(8);
    const v = count64(buf, at);
    at += 8;
    return v;
  };
  const str = () => {
    const len = u64();
    if (len > 1 << 20) throw new GgufError("a string is implausibly long");
    need(len);
    const s = buf.toString("utf8", at, at + len);
    at += len;
    return s;
  };
  try {
    if (buf.length >= 4 && buf.readUInt32LE(0) !== MAGIC) throw new GgufError("not a GGUF file");
    at = 4;
    const version = u32();
    if (version !== 2 && version !== 3)
      throw new GgufError(`GGUF version ${version} is not supported (2 and 3 are)`);
    const tensorCount = u64();
    const kvCount = u64();
    const kv = {};
    let stoppedEarly = false;
    for (let i = 0; i < kvCount; i += 1) {
      const key = str();
      // The architecture keys sit before the tokenizer block: nothing the planner needs follows it.
      if (key.startsWith("tokenizer.") && kv["general.architecture"]) {
        stoppedEarly = true;
        break;
      }
      const type = u32();
      if (type === TYPES.STRING) {
        const s = str();
        if (s.length <= 512) kv[key] = s;
      } else if (type === TYPES.ARRAY) {
        const inner = u32();
        const n = u64();
        if (inner === TYPES.STRING) {
          for (let j = 0; j < n; j += 1) {
            const len = u64();
            if (len > 1 << 20) throw new GgufError("a string is implausibly long");
            need(len);
            at += len;
          }
        } else if (inner === TYPES.ARRAY || !(inner in WIDTH)) {
          throw new GgufError("a nested array is not supported");
        } else if (n <= SHORT_ARRAY) {
          need(n * WIDTH[inner]);
          const list = [];
          for (let j = 0; j < n; j += 1) list.push(scalar(buf, at + j * WIDTH[inner], inner));
          at += n * WIDTH[inner];
          kv[key] = list;
        } else {
          need(n * WIDTH[inner]);
          at += n * WIDTH[inner];
        }
      } else {
        const w = WIDTH[type];
        if (!w) throw new GgufError(`unknown value type ${type}`);
        need(w);
        kv[key] = scalar(buf, at, type);
        at += w;
      }
    }
    if (!stoppedEarly && !kv["general.architecture"])
      throw new GgufError("the header names no architecture");
    return { ok: true, version, tensorCount, kvCount, kv, bytesRead: at };
  } catch (error) {
    if (error instanceof Incomplete) return { ok: false, incomplete: true, need: error.need };
    if (error instanceof GgufError) throw error;
    if (error instanceof RangeError) return { ok: false, incomplete: true, need: buf.length + 1 };
    throw error;
  }
}

const posInt = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : null);

/** A scalar or a per-layer list: the value for layer `i`. */
function atLayer(v, i) {
  return Array.isArray(v) ? v[i] : v;
}

/**
 * The cache and layer facts of a parsed header (`parseGgufHeader(...).kv`), or null when the header lacks what the
 * figures need (layers, head counts). The cache is f16 (2 bytes per element), like `kvKbPerToken` in chat-tiers.json.
 * @returns {{arch, layers, attentionLayers, fullAttentionLayers, slidingLayers, kvBytesPerToken, kvFixedBytes,
 *   slidingWindow, contextLength, expertCount, expertUsedCount, recurrent, source: "gguf-header", estimated: false} | null}
 */
function deriveKv(kv) {
  if (!kv || typeof kv !== "object") return null;
  const arch = typeof kv["general.architecture"] === "string" ? kv["general.architecture"] : "";
  if (!arch) return null;
  const g = (name) => kv[`${arch}.${name}`];
  const layers = posInt(g("block_count"));
  const heads = g("attention.head_count");
  if (!layers || heads === undefined) return null;
  const headsKv = g("attention.head_count_kv") ?? heads;
  const embedding = posInt(g("embedding_length"));
  const ctxLen = posInt(g("context_length"));
  const window = posInt(g("attention.sliding_window"));
  const pattern = g("attention.sliding_window_pattern");
  const interval = posInt(g("full_attention_interval"));
  const lora = posInt(g("attention.kv_lora_rank"));
  const rope = posInt(g("rope.dimension_count")) ?? 0;
  // The last layers of some models (Gemma 4 E2B, E4B) read the cache of earlier ones and hold none of their own.
  const cachedLayers = Math.max(1, layers - (posInt(g("attention.shared_kv_layers")) ?? 0));
  const recurrentKeys = Object.keys(kv).some((k) => k.startsWith(`${arch}.ssm.`));

  let attentionLayers = 0;
  let fullLayers = 0;
  let slidingLayers = 0;
  let perToken = 0;
  let fixed = 0;
  let zeroKv = false;
  for (let i = 0; i < cachedLayers; i += 1) {
    const h = posInt(atLayer(heads, i)) ?? 0;
    const hk = Number(atLayer(headsKv, i)) >= 0 ? Number(atLayer(headsKv, i)) : 0;
    let hasCache = hk > 0 && h > 0;
    if (interval && (i + 1) % interval !== 0) hasCache = false;
    if (!hasCache) {
      zeroKv = true;
      continue;
    }
    attentionLayers += 1;
    // A sliding layer: the pattern names it (a number N: every Nth layer is global; a list: true is sliding).
    let sliding = false;
    if (window) {
      if (Array.isArray(pattern)) sliding = Boolean(pattern[i]);
      else if (posInt(pattern)) sliding = (i + 1) % posInt(pattern) !== 0;
    }
    // Sliding layers may have heads of their own size (Gemma 4: 256 against 512).
    const lengthOf = (name) =>
      (sliding ? posInt(g(`attention.${name}_swa`)) : null) ?? posInt(g(`attention.${name}`));
    const keyLen = lengthOf("key_length") ?? (embedding ? Math.floor(embedding / h) : 0);
    const valLen = lengthOf("value_length") ?? keyLen;
    const bytes = lora ? (lora + rope) * 2 : (keyLen + valLen) * hk * 2;
    if (!bytes) return null;
    if (sliding) {
      slidingLayers += 1;
      fixed += bytes * Math.min(window, ctxLen ?? window);
    } else {
      fullLayers += 1;
      perToken += bytes;
    }
  }
  return {
    arch,
    layers,
    attentionLayers,
    fullAttentionLayers: fullLayers,
    slidingLayers,
    kvBytesPerToken: perToken,
    kvFixedBytes: fixed,
    slidingWindow: window,
    contextLength: ctxLen,
    expertCount: posInt(g("expert_count")),
    expertUsedCount: posInt(g("expert_used_count")),
    // A recurrent state (ssm or linear attention) is not in these figures: a caller keeps its own estimate of it.
    recurrent: recurrentKeys || zeroKv,
    source: "gguf-header",
    estimated: false,
  };
}

/** Facts from the first bytes of a file. Null when the bytes are not enough or not a usable header. */
function factsFromBuffer(buf) {
  try {
    const parsed = parseGgufHeader(buf);
    return parsed.ok ? deriveKv(parsed.kv) : null;
  } catch {
    return null;
  }
}

/** Read `want` bytes from the start of a local file. */
function readFileHead(file, want) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(want);
    const n = fs.readSync(fd, buf, 0, want, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** Read the first `want` bytes of `url` with an HTTP range; a server that ignores the range is cut off at `want`. */
async function readUrlHead(url, want, { fetchImpl = globalThis.fetch, headers = {} } = {}) {
  const res = await fetchImpl(url, {
    headers: { ...headers, Range: `bytes=0-${want - 1}` },
    redirect: "follow",
  });
  if (!res || !(res.status === 206 || res.status === 200))
    throw new Error(`the source answered ${res?.status ?? "nothing"}`);
  if (res.status === 206 || !res.body?.getReader)
    return Buffer.from(await res.arrayBuffer()).subarray(0, want);
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  while (total < want) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(Buffer.from(value));
    total += value.length;
  }
  try {
    await reader.cancel();
  } catch {
    /* already closed */
  }
  return Buffer.concat(parts).subarray(0, want);
}

/**
 * Read the facts of one model from its first bytes, growing the read until the header parses (256 KiB, doubling, at most
 * 32 MiB). `source` is `{ file }` or `{ url, fetchImpl?, headers? }`. Resolves the facts, or null; never throws.
 */
async function readGgufFacts(source, { maxBytes = MAX_READ } = {}) {
  try {
    let want = FIRST_READ;
    for (;;) {
      const buf = source.file
        ? readFileHead(source.file, want)
        : await readUrlHead(source.url, want, source);
      const parsed = parseGgufHeader(buf);
      if (parsed.ok) return deriveKv(parsed.kv);
      if (buf.length < want) return null; // the file ended inside the header
      if (parsed.need > maxBytes) return null; // the header asks for more than this read may fetch: not a real header
      want = Math.min(maxBytes, Math.max(want * 2, parsed.need));
      if (want <= buf.length || buf.length >= maxBytes) return null;
    }
  } catch {
    return null;
  }
}

const FACTS_FILE = ["runtime", "gguf-facts.json"];

/** The facts recorded on this PC: `{ [tag]: { ...facts, repo, file, size, at } }`. */
function readRecorded(root) {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(root, ...FACTS_FILE), "utf8"));
    return rec && typeof rec.models === "object" && rec.models ? rec.models : {};
  } catch {
    return {};
  }
}

/**
 * After a model has resolved: read its header (from the resolved URL by range) and record the facts under its tag in
 * `<root>/runtime/gguf-facts.json`. `resolved` is the resolver's record (`{ url, size, version }`); `pin` the chat pin.
 * Best effort: resolves the facts, or null. Only https URLs on the resolver's allow-list are read.
 */
async function recordFactsFor(root, tag, pin, resolved, deps = {}) {
  try {
    const gguf = pin?.gguf;
    if (!root || !tag || !gguf?.file || !resolved?.url) return null;
    const allowed = deps.hostAllowed || require("./pin-resolver.cjs").hostAllowed;
    if (!allowed(resolved.url)) return null;
    const facts = await readGgufFacts(
      deps.file
        ? { file: deps.file }
        : { url: resolved.url, fetchImpl: deps.fetch || globalThis.fetch },
    );
    if (!facts) return null;
    const next = {
      ...facts,
      repo: gguf.repo || null,
      file: gguf.file,
      size: Number(resolved.size) || null,
      at: new Date().toISOString(),
    };
    const target = path.join(root, ...FACTS_FILE);
    const models = { ...readRecorded(root), [tag]: next };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify({ schema: 1, models }, null, 2)}\n`);
    return next;
  } catch {
    return null;
  }
}

module.exports = {
  parseGgufHeader,
  deriveKv,
  factsFromBuffer,
  readGgufFacts,
  readRecorded,
  recordFactsFor,
  GgufError,
};
