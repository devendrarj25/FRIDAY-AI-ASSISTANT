/** The GGUF header reader: synthetic headers only (no model file, no network). */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const g = require("../../electron/gguf-header.cjs");

type V = { t: number; v: unknown; inner?: number };
const u32 = (v: number): V => ({ t: 4, v });
const u64 = (v: number): V => ({ t: 10, v });
const str = (v: string): V => ({ t: 8, v });
const arr = (inner: number, v: number[]): V => ({ t: 9, v, inner });

function s(x: string) {
  const b = Buffer.from(x);
  const n = Buffer.alloc(8);
  n.writeBigUInt64LE(BigInt(b.length));
  return Buffer.concat([n, b]);
}
function value(x: V): Buffer {
  const t = Buffer.alloc(4);
  t.writeUInt32LE(x.t);
  if (x.t === 8) return Buffer.concat([t, s(x.v as string)]);
  if (x.t === 9) {
    const head = Buffer.alloc(12);
    head.writeUInt32LE(x.inner!, 0);
    head.writeBigUInt64LE(BigInt((x.v as number[]).length), 4);
    const w = x.inner === 7 ? 1 : 4;
    const body = Buffer.alloc(w * (x.v as number[]).length);
    (x.v as number[]).forEach((n, i) =>
      w === 1 ? body.writeUInt8(n, i) : body.writeUInt32LE(n, i * 4),
    );
    return Buffer.concat([t, head, body]);
  }
  const body = Buffer.alloc(x.t === 10 ? 8 : 4);
  if (x.t === 10) body.writeBigUInt64LE(BigInt(x.v as number));
  else body.writeUInt32LE(x.v as number);
  return Buffer.concat([t, body]);
}
function header(kv: [string, V][], version = 3, tokens = true) {
  const head = Buffer.alloc(24);
  head.writeUInt32LE(0x46554747, 0);
  head.writeUInt32LE(version, 4);
  head.writeBigUInt64LE(0n, 8);
  const list = tokens
    ? [...kv, ["tokenizer.ggml.tokens", { t: 8, v: "x" } as V] as [string, V]]
    : kv;
  head.writeBigUInt64LE(BigInt(list.length), 16);
  return Buffer.concat([head, ...list.map(([k, v]) => Buffer.concat([s(k), value(v)]))]);
}

const dense = (): [string, V][] => [
  ["general.architecture", str("llama")],
  ["llama.block_count", u32(32)],
  ["llama.context_length", u32(131072)],
  ["llama.embedding_length", u32(4096)],
  ["llama.attention.head_count", u32(32)],
  ["llama.attention.head_count_kv", u32(8)],
];

describe("parseGgufHeader and deriveKv", () => {
  it("derives layers, per-token and fixed bytes of a dense model (v3 and v2)", () => {
    for (const version of [2, 3]) {
      const f = g.factsFromBuffer(header(dense(), version));
      expect(f).toMatchObject({
        arch: "llama",
        layers: 32,
        attentionLayers: 32,
        fullAttentionLayers: 32,
        kvFixedBytes: 0,
        contextLength: 131072,
        source: "gguf-header",
        estimated: false,
      });
      // 32 layers x (128 key + 128 value) x 8 heads x 2 bytes
      expect(f.kvBytesPerToken).toBe(32 * 256 * 8 * 2);
    }
  });

  it("splits sliding-window and full-attention layers (fixed vs per-token), with key/value length keys", () => {
    const f = g.factsFromBuffer(
      header([
        ["general.architecture", str("gemma4")],
        ["gemma4.block_count", u32(48)],
        ["gemma4.context_length", u32(262144)],
        ["gemma4.attention.head_count", u32(16)],
        ["gemma4.attention.head_count_kv", u32(8)],
        ["gemma4.attention.key_length", u32(256)],
        ["gemma4.attention.value_length", u32(256)],
        ["gemma4.attention.sliding_window", u32(1024)],
        ["gemma4.attention.sliding_window_pattern", u32(6)],
      ]),
    );
    expect(f.fullAttentionLayers).toBe(8);
    expect(f.slidingLayers).toBe(40);
    expect(f.kvBytesPerToken).toBe(8 * 512 * 8 * 2);
    expect(f.kvFixedBytes).toBe(40 * 512 * 8 * 2 * 1024);
  });

  it("reads Gemma 4 E4B as llama.cpp loads it: 24 of 42 layers hold a cache, sliding heads have their own size", () => {
    const pattern = Array.from({ length: 42 }, (_, i) => ((i + 1) % 6 === 0 ? 0 : 1));
    const f = g.factsFromBuffer(
      header([
        ["general.architecture", str("gemma4")],
        ["gemma4.block_count", u32(42)],
        ["gemma4.context_length", u32(131072)],
        ["gemma4.attention.head_count", u32(8)],
        ["gemma4.attention.head_count_kv", u32(2)],
        ["gemma4.attention.key_length", u32(512)],
        ["gemma4.attention.value_length", u32(512)],
        ["gemma4.attention.key_length_swa", u32(256)],
        ["gemma4.attention.value_length_swa", u32(256)],
        ["gemma4.attention.sliding_window", u32(512)],
        ["gemma4.attention.shared_kv_layers", u32(18)],
        ["gemma4.attention.sliding_window_pattern", arr(7, pattern)],
      ]),
    );
    expect(f).toMatchObject({ layers: 42, fullAttentionLayers: 4, slidingLayers: 20 });
    // the shared layers are no recurrent state, so no estimate is added for them
    expect(f.recurrent).toBe(false);
    // Ollama 0.40.26 reported 64 MiB for these 4 layers at 4096 tokens: 16 KB a token
    expect(f.kvBytesPerToken * 4096).toBe(64 * 1024 * 1024);
    expect(f.kvFixedBytes).toBe(20 * 2 * 2 * 256 * 2 * 512);
  });

  it("counts a per-layer head list: a layer with 0 kv heads has no cache; full_attention_interval likewise", () => {
    const perLayer = g.factsFromBuffer(
      header([
        ["general.architecture", str("hyb")],
        ["hyb.block_count", u32(4)],
        ["hyb.embedding_length", u32(1024)],
        ["hyb.attention.head_count", u32(8)],
        ["hyb.attention.head_count_kv", arr(4, [0, 2, 0, 2])],
      ]),
    );
    expect(perLayer.attentionLayers).toBe(2);
    expect(perLayer.recurrent).toBe(true);
    expect(perLayer.kvBytesPerToken).toBe(2 * (128 + 128) * 2 * 2);
    const interval = g.factsFromBuffer(
      header([
        ["general.architecture", str("qn")],
        ["qn.block_count", u32(8)],
        ["qn.embedding_length", u32(1024)],
        ["qn.attention.head_count", u32(8)],
        ["qn.attention.head_count_kv", u32(2)],
        ["qn.full_attention_interval", u32(4)],
      ]),
    );
    expect(interval.fullAttentionLayers).toBe(2);
    expect(interval.layers).toBe(8);
  });

  it("reads the expert counts of a mixture of experts", () => {
    const f = g.factsFromBuffer(
      header([...dense(), ["llama.expert_count", u32(128)], ["llama.expert_used_count", u32(8)]]),
    );
    expect(f).toMatchObject({ expertCount: 128, expertUsedCount: 8 });
  });

  it("asks for more bytes when the header is cut, and reads nothing past the tokenizer block", () => {
    const full = header(dense());
    const cut = g.parseGgufHeader(full.subarray(0, 60));
    expect(cut.ok).toBe(false);
    expect(cut.incomplete).toBe(true);
    expect(cut.need).toBeGreaterThan(60);
    // junk after the tokenizer key is never read
    expect(g.parseGgufHeader(Buffer.concat([full, Buffer.alloc(64, 0xff)])).ok).toBe(true);
  });

  it("rejects what is not a GGUF v2 or v3 and never throws from the facts helper", () => {
    expect(() => g.parseGgufHeader(Buffer.from("GGML0000000000000000000000"))).toThrow();
    expect(() => g.parseGgufHeader(header(dense(), 1))).toThrow(/version/);
    expect(g.factsFromBuffer(Buffer.from("nope"))).toBeNull();
    expect(g.deriveKv({ "general.architecture": "llama" })).toBeNull();
  });
});

describe("readGgufFacts and the record", () => {
  it("reads a local file by its first bytes, growing the read, and a range from a URL", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-gguf-"));
    try {
      // a header longer than the first read: a 300 KiB string value pushes it past 256 KiB
      const big = header([
        ["general.architecture", str("llama")],
        ["general.pad", str("x".repeat(300 * 1024))],
        ...dense().slice(1),
      ]);
      const file = path.join(dir, "m.gguf");
      fs.writeFileSync(file, Buffer.concat([big, Buffer.alloc(300 * 1024)]));
      expect((await g.readGgufFacts({ file })).layers).toBe(32);
      const calls: string[] = [];
      const fetchImpl = async (_u: string, init: { headers: { Range: string } }) => {
        calls.push(init.headers.Range);
        const m = /bytes=0-(\d+)/.exec(init.headers.Range)!;
        const body = fs.readFileSync(file).subarray(0, Number(m[1]) + 1);
        return {
          status: 206,
          arrayBuffer: async () =>
            body.buffer.slice(body.byteOffset, body.byteOffset + body.length),
        };
      };
      const f = await g.readGgufFacts({
        url: "https://huggingface.co/x/y/resolve/c/m.gguf",
        fetchImpl,
      });
      expect(f.kvBytesPerToken).toBeGreaterThan(0);
      expect(calls).toEqual(["bytes=0-262143", "bytes=0-524287"]);
      expect(await g.readGgufFacts({ file: path.join(dir, "none.gguf") })).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records the facts under the tag only for an allowed https host, and reads them back", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-gguf-"));
    try {
      const file = path.join(dir, "m.gguf");
      fs.writeFileSync(file, header(dense()));
      const pin = { gguf: { repo: "a/b", file: "m.gguf" } };
      const rec = await g.recordFactsFor(
        dir,
        "m:1",
        pin,
        {
          url: "https://huggingface.co/a/b/resolve/c/m.gguf",
          size: 1234,
        },
        { file },
      );
      expect(rec.layers).toBe(32);
      expect(g.readRecorded(dir)["m:1"]).toMatchObject({ file: "m.gguf", size: 1234, layers: 32 });
      expect(
        await g.recordFactsFor(
          dir,
          "m:2",
          pin,
          { url: "http://evil.example/m.gguf", size: 1 },
          { file },
        ),
      ).toBeNull();
      expect(g.readRecorded(dir)["m:2"]).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
