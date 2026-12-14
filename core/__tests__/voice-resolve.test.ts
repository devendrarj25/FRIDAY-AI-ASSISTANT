/**
 * Voice weights and model downloads are verified by the resolver, not by hashes typed into the code: `main` is read to
 * a commit, the bytes come from `/resolve/<commit>/<file>`, the official `lfs.oid` is the digest, files already on
 * disk with that digest are reused (no body is fetched), and the engine-compat guard keeps the installed copy when the
 * newest commit lacks a file the engine opens. Fixtures stand in for the sources (an injected fetch): nothing here
 * touches the network, the clock or the real data folder.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = Record<string, unknown>;
type PinRow = { sha256: string; bytes: number; gitBlob?: string };
type Pin = { revision: string; files: Record<string, PinRow> };
type Settled = {
  pin: Pin | null;
  state: string;
  notice: string | null;
  error?: string;
  offline?: boolean;
};
type Helper = {
  ok: boolean;
  version: string | null;
  url: string | null;
  sha256: string | null;
  size: number;
  digestSource: string;
  reason: string | null;
};
type Source = Json & { url: string; resolveId?: string; sha256From?: string; sha256?: string };
const weights = require_("../../electron/voice-weights.cjs") as {
  resolvePinnedRepo: (repo: string, opts?: Json) => Promise<Settled>;
  resolveHelper: (id: string, opts?: Json) => Promise<Helper>;
  settleHelperSources: (
    sources: Source[],
    opts?: Json,
  ) => Promise<{ sources: Source[]; records: Record<string, Helper> }>;
  sealFirstSeen: (pin: Pin, dest: string) => Pin;
  engineCompat: (expected: string[], files: Json) => { ok: boolean; lacks: string | null };
  pinnedJobs: () => Array<{ id: string; sources: Source[]; sha256?: string; bytes: number }>;
  HELPER_SPECS: Record<string, Json>;
};
const download = require_("../../electron/model-download.cjs") as {
  installResolvedHelper: (ctx: Json) => Promise<Json>;
  certifyPinnedFolder: (ctx: Json) => Promise<void>;
  auditPinnedFolder: (dest: string, pin: Pin, deps?: Json) => Promise<{ ok: boolean }>;
  downloadModel: (
    job: Json,
    onEvent: (e: Json) => void,
    signal?: AbortSignal,
    deps?: Json,
  ) => Promise<Json>;
};
const voicePins = require_("../../electron/voice-pins.cjs") as {
  writeMarker: (dir: string, repo: string, pin: Json) => void;
};
const resolver = require_("../../electron/pin-resolver.cjs") as {
  stampOf: (id: string, o?: Json) => Json | null;
};

const roots: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-resolve-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

const sha = (body: Buffer | string) => createHash("sha256").update(body).digest("hex");
const blobId = (body: Buffer) =>
  createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
const COMMIT = "5359861c739e955e79d9a303bcbc70fb988958b1";
const OLD = "aaaaaaaa11111111111111111111111111111111";
const REPO = "org/model";

type Entry = { name: string; body: Buffer; lfs?: boolean; size?: number };
type Seen = { url: string };

/** A fetch answering the Hugging Face tree (`/api/models/<repo>?blobs=true`) and the file bytes at a commit. */
function hub(repoFiles: Record<string, { commit: string; entries: Entry[] }>, seen: Seen[] = []) {
  return async (url: string) => {
    seen.push({ url });
    const reply = (status: number, text: string, bytes?: Buffer) => ({
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: () => null },
      text: async () => text,
      arrayBuffer: async () => {
        const b = bytes ?? Buffer.from(text);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
    });
    const tree = /^https:\/\/huggingface\.co\/api\/models\/([^?]+)\?blobs=true$/.exec(url);
    if (tree) {
      const repo = repoFiles[tree[1]!];
      if (!repo) return reply(404, "");
      return reply(
        200,
        JSON.stringify({
          sha: repo.commit,
          siblings: repo.entries.map((e) => ({
            rfilename: e.name,
            size: e.size ?? e.body.length,
            ...(e.lfs === false
              ? { blobId: blobId(e.body) }
              : { lfs: { sha256: sha(e.body), size: e.size ?? e.body.length } }),
          })),
        }),
      );
    }
    const file = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/([0-9a-f]{40})\/(.+)$/.exec(
      url,
    );
    if (file) {
      const repo = repoFiles[file[1]!];
      const entry = repo?.entries.find((e) => e.name === decodeURIComponent(file[3]!));
      if (repo && repo.commit === file[2] && entry) return reply(200, "", entry.body);
    }
    return reply(404, "");
  };
}

const specsFor = (repo: string, names: string[]) =>
  names.map((name) => ({
    id: `${repo}#${name}`,
    compare: "commit",
    sources: [{ kind: "hf-file", repo, file: name }],
  }));
const config = Buffer.from('{"model":"x"}');
const weightsBin = Buffer.from("weights-weights-weights-weights");
const legacyPin = () => ({
  license: "MIT",
  files: { "config.json": {}, "model.bin": {} },
});
const settle = (fetchImpl: unknown, root: string, extra: Json = {}) =>
  weights.resolvePinnedRepo(REPO, {
    root,
    modelId: "stt-test",
    pinForRepo: () => legacyPin(),
    pinSpec: (repo: string) => specsFor(repo, ["config.json", "model.bin"]),
    fetchImpl,
    ...extra,
  });

describe("repository pins are resolved from the official source", () => {
  it("reads main to a commit, takes the lfs.oid and size of every file, and never asks for file bytes", async () => {
    const seen: Seen[] = [];
    const net = hub(
      {
        [REPO]: {
          commit: COMMIT,
          entries: [
            { name: "config.json", body: config },
            { name: "model.bin", body: weightsBin },
          ],
        },
      },
      seen,
    );
    const got = await settle(net, fresh());
    expect(got.state).toBe("resolved");
    expect(got.pin?.revision).toBe(COMMIT);
    expect(got.pin?.files["model.bin"]).toMatchObject({
      sha256: sha(weightsBin),
      bytes: weightsBin.length,
    });
    expect(got.pin?.files["config.json"]?.sha256).toBe(sha(config));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.url.includes("/api/models/"))).toBe(true);
    expect(seen.some((s) => s.url.includes("/resolve/"))).toBe(false);
  });

  it("with no resolver contract the pin stays as the caller knows it (legacy)", async () => {
    const got = await weights.resolvePinnedRepo(REPO, { pinForRepo: () => legacyPin() });
    expect(got.state).toBe("legacy");
    expect(got.pin).toMatchObject({ license: "MIT" });
  });

  it("a repository that is not pinned has no pin", async () => {
    const got = await weights.resolvePinnedRepo("nobody/nothing", { pinForRepo: () => null });
    expect(got.pin).toBeNull();
    expect(got.state).toBe("none");
  });

  it("engine-compat guard: a newest commit that lacks an expected file keeps the installed folder and says so", async () => {
    const root = fresh();
    const folder = join(root, "models", "stt-test");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "model.bin"), weightsBin);
    writeFileSync(join(folder, "config.json"), config);
    voicePins.writeMarker(folder, REPO, {
      revision: OLD,
      files: {
        "model.bin": { sha256: sha(weightsBin), bytes: weightsBin.length },
        "config.json": { sha256: sha(config), bytes: config.length },
      },
    });
    const before = readFileSync(join(folder, "model.bin"));
    const mtime = statSync(join(folder, "model.bin")).mtimeMs;
    const net = hub({
      [REPO]: { commit: COMMIT, entries: [{ name: "config.json", body: config }] },
    });
    const got = await settle(net, root, { folder });
    expect(got.state).toBe("kept");
    expect(got.pin).toBeNull();
    expect(got.notice).toBe("stt-test: newest commit lacks model.bin; kept aaaaaaaa");
    expect(readFileSync(join(folder, "model.bin")).equals(before)).toBe(true);
    expect(statSync(join(folder, "model.bin")).mtimeMs).toBe(mtime);
  });

  it("a file with size zero in the newest commit counts as missing", async () => {
    const root = fresh();
    const folder = join(root, "models", "stt-test");
    mkdirSync(folder, { recursive: true });
    voicePins.writeMarker(folder, REPO, { revision: OLD, files: {} });
    const net = hub({
      [REPO]: {
        commit: COMMIT,
        entries: [
          { name: "config.json", body: config },
          { name: "model.bin", body: weightsBin, size: 0 },
        ],
      },
    });
    const got = await settle(net, root, { folder });
    expect(got.state).toBe("kept");
    expect(got.notice).toContain("newest commit lacks model.bin");
  });

  it("nothing installed and a commit that lacks a file is unresolved, never a guess", async () => {
    const net = hub({
      [REPO]: { commit: COMMIT, entries: [{ name: "config.json", body: config }] },
    });
    const got = await settle(net, fresh());
    expect(got.state).toBe("unresolved");
    expect(got.error).toContain("newest commit lacks model.bin");
  });

  it("offline with an installed copy: the copy is kept and the notice says it was not re-checked", async () => {
    const root = fresh();
    const folder = join(root, "models", "stt-test");
    mkdirSync(folder, { recursive: true });
    voicePins.writeMarker(folder, REPO, { revision: OLD, files: {} });
    const down = async () => {
      throw new Error("getaddrinfo ENOTFOUND huggingface.co");
    };
    const got = await settle(down, root, { folder });
    expect(got.state).toBe("kept");
    expect(got.notice).toContain("version not re-checked (offline)");
    expect(got.notice).toContain("kept aaaaaaaa");
  });

  it("offline after one online answer: the stored record serves the pin without any network", async () => {
    const root = fresh();
    const net = hub({
      [REPO]: {
        commit: COMMIT,
        entries: [
          { name: "config.json", body: config },
          { name: "model.bin", body: weightsBin },
        ],
      },
    });
    expect((await settle(net, root)).state).toBe("resolved");
    const seen: Seen[] = [];
    const got = await settle(hub({}, seen), root, { offline: true });
    expect(got.state).toBe("resolved");
    expect(got.pin?.revision).toBe(COMMIT);
    expect(got.notice).toContain("version not re-checked (offline)");
    expect(seen).toHaveLength(0);
  });

  it("engineCompat names the first missing or empty file", () => {
    expect(weights.engineCompat(["a", "b"], { a: { bytes: 1 }, b: { bytes: 2 } })).toEqual({
      ok: true,
      lacks: null,
    });
    expect(weights.engineCompat(["a", "b"], { a: { bytes: 1 }, b: { bytes: 0 } }).lacks).toBe("b");
    expect(weights.engineCompat(["a", "b"], { a: { bytes: 1 } }).lacks).toBe("b");
  });
});

describe("files already on disk are reused, a wrong digest is deleted", () => {
  const files = { "config.json": config, "model.bin": weightsBin };
  const pinOf = (bodies: Record<string, Buffer>): Pin => ({
    revision: COMMIT,
    files: Object.fromEntries(
      Object.entries(bodies).map(([name, body]) => [
        name,
        { sha256: sha(body), bytes: body.length },
      ]),
    ),
  });
  const lay = (folder: string, bodies: Record<string, Buffer>) => {
    mkdirSync(folder, { recursive: true });
    for (const [name, body] of Object.entries(bodies)) writeFileSync(join(folder, name), body);
  };

  it("equal hashes on disk: the audit passes and no file body is fetched", async () => {
    const root = fresh();
    const folder = join(root, "models", "stt-test");
    lay(folder, files);
    const seen: Seen[] = [];
    const net = hub(
      {
        [REPO]: {
          commit: COMMIT,
          entries: [
            { name: "config.json", body: config },
            { name: "model.bin", body: weightsBin },
          ],
        },
      },
      seen,
    );
    const got = await settle(net, root, { folder });
    const audit = await download.auditPinnedFolder(folder, got.pin!, {});
    expect(audit.ok).toBe(true);
    expect(seen.filter((s) => s.url.includes("/resolve/"))).toHaveLength(0);
  });

  it("a different hash on disk is not reused", async () => {
    const root = fresh();
    const folder = join(root, "models", "stt-test");
    lay(folder, { ...files, "model.bin": Buffer.from("weights-weights-weights-weightZ") });
    const audit = await download.auditPinnedFolder(folder, pinOf(files), {});
    expect(audit.ok).toBe(false);
  });

  it("certifying a folder whose file differs from the official lfs.oid removes that file and refuses it", async () => {
    const root = fresh();
    const models = join(root, "models");
    const folder = join(models, "stt-test");
    lay(folder, { ...files, "model.bin": Buffer.from("weights-weights-weights-weightZ") });
    await expect(
      download.certifyPinnedFolder({
        dest: folder,
        pin: pinOf(files),
        repo: REPO,
        todo: [],
        modelId: "stt-test",
        root: models,
        canonical: null,
        deps: {},
        onEvent: () => {},
      }),
    ).rejects.toThrow(/checksum mismatch/);
    expect(existsSync(join(folder, "model.bin"))).toBe(false);
    expect(existsSync(join(folder, "config.json"))).toBe(true);
  });

  it("a certified folder is recorded with the resolved commit", async () => {
    const root = fresh();
    const models = join(root, "models");
    const folder = join(models, "stt-test");
    lay(folder, files);
    await download.certifyPinnedFolder({
      dest: folder,
      pin: pinOf(files),
      repo: REPO,
      todo: [],
      modelId: "stt-test",
      root: models,
      canonical: null,
      deps: {},
      onEvent: () => {},
    });
    expect(resolver.stampOf(REPO, { root })?.["version"]).toBe(COMMIT);
  });

  it("a file the source listed without a digest is sealed with its first-seen hash after its git blob id matches", () => {
    const folder = fresh();
    writeFileSync(join(folder, "config.json"), config);
    const pin: Pin = {
      revision: COMMIT,
      files: { "config.json": { sha256: "", bytes: config.length, gitBlob: blobId(config) } },
    };
    expect(weights.sealFirstSeen(pin, folder).files["config.json"]?.sha256).toBe(sha(config));
  });

  it("a file whose git blob id differs from the listed one is removed and refused", () => {
    const folder = fresh();
    writeFileSync(join(folder, "config.json"), Buffer.from('{"model":"y"}'));
    const pin: Pin = {
      revision: COMMIT,
      files: { "config.json": { sha256: "", bytes: 13, gitBlob: blobId(config) } },
    };
    expect(() => weights.sealFirstSeen(pin, folder)).toThrow(/checksum mismatch/);
    expect(existsSync(join(folder, "config.json"))).toBe(false);
  });
});

describe("single-file helpers", () => {
  const ONNX = Buffer.from("silero-onnx-bytes-0123456789");
  const sileroRepo = (entries: Entry[], commit = COMMIT) => ({
    "istupakov/silero-vad-onnx": { commit, entries },
  });
  const jobSource = () => weights.pinnedJobs().find((j) => j.id === "silero-vad")!.sources[0]!;
  const ctxFor = async (root: string, fetchImpl: ReturnType<typeof hub>) => {
    const record = await weights.resolveHelper("silero-vad", { root, fetchImpl });
    return {
      source: { ...jobSource(), record },
      root: join(root, "models"),
      modelId: "silero-vad",
      deps: { pinFetch: fetchImpl, pinRoot: root },
      onEvent: () => {},
    };
  };
  const target = (root: string) => join(root, "models", "silero-vad", "silero_vad.onnx");

  it("the file is fetched at the commit URL, never from main, and held to the official digest", async () => {
    const root = fresh();
    const seen: Seen[] = [];
    const net = hub(sileroRepo([{ name: "silero_vad.onnx", body: ONNX }]), seen);
    const got = await download.installResolvedHelper(await ctxFor(root, net));
    expect(got["ok"]).toBe(true);
    expect(got["downloaded"]).toBe(ONNX.length);
    expect(readFileSync(target(root)).equals(ONNX)).toBe(true);
    const bodies = seen.filter((s) => s.url.includes("/resolve/"));
    expect(bodies.map((s) => s.url)).toEqual([
      `https://huggingface.co/istupakov/silero-vad-onnx/resolve/${COMMIT}/silero_vad.onnx`,
    ]);
    expect(seen.some((s) => s.url.includes("/resolve/main/"))).toBe(false);
    expect(resolver.stampOf("silero-vad", { root })).toMatchObject({
      version: COMMIT,
      sha256: sha(ONNX),
    });
  });

  it("a body that does not match the official lfs.oid is deleted and never lands, and a good old file stays", async () => {
    const root = fresh();
    const listed = hub(sileroRepo([{ name: "silero_vad.onnx", body: ONNX }]));
    const tampered = Buffer.from("silero-onnx-bytes-0123456780");
    const lying = async (url: string, init?: unknown) => {
      if (url.includes("/resolve/")) {
        return await hub(
          sileroRepo([{ name: "silero_vad.onnx", body: tampered, size: ONNX.length }]),
        )(url);
      }
      return listed(url);
    };
    const ctx = await ctxFor(root, lying as ReturnType<typeof hub>);
    const old = Buffer.from("old-good-file");
    mkdirSync(join(root, "models", "silero-vad"), { recursive: true });
    writeFileSync(target(root), old);
    const got = await download.installResolvedHelper(ctx);
    expect(got["ok"]).toBe(false);
    expect(String(got["error"])).toContain("silero-vad");
    expect(readFileSync(target(root)).equals(old)).toBe(true);
    expect(existsSync(`${target(root)}.resolve.part`)).toBe(false);
    const fresh2 = fresh();
    const none = await download.installResolvedHelper(
      await ctxFor(fresh2, lying as ReturnType<typeof hub>),
    );
    expect(none["ok"]).toBe(false);
    expect(existsSync(target(fresh2))).toBe(false);
  });

  it("equal hash on disk: zero bytes are downloaded", async () => {
    const root = fresh();
    const seen: Seen[] = [];
    const net = hub(sileroRepo([{ name: "silero_vad.onnx", body: ONNX }]), seen);
    mkdirSync(join(root, "models", "silero-vad"), { recursive: true });
    writeFileSync(target(root), ONNX);
    const got = await download.installResolvedHelper(await ctxFor(root, net));
    expect(got).toMatchObject({ ok: true, reused: true, downloaded: 0 });
    expect(seen.filter((s) => s.url.includes("/resolve/"))).toHaveLength(0);
  });

  it("newest commit lacks the file: the installed copy stays and the notice names it", async () => {
    const root = fresh();
    const net = hub(sileroRepo([{ name: "README.md", body: Buffer.from("x") }]));
    mkdirSync(join(root, "models", "silero-vad"), { recursive: true });
    writeFileSync(target(root), ONNX);
    const got = await download.installResolvedHelper(await ctxFor(root, net));
    expect(got["ok"]).toBe(true);
    expect(got["kept"]).toBe(true);
    expect(String(got["notice"])).toContain(
      "silero-vad: newest commit lacks silero_vad.onnx; kept",
    );
    expect(readFileSync(target(root)).equals(ONNX)).toBe(true);
  });

  it("offline: the installed copy is reused with a notice; with no copy it fails, never a guess", async () => {
    const root = fresh();
    const down = (async () => {
      throw new Error("getaddrinfo ENOTFOUND huggingface.co");
    }) as unknown as ReturnType<typeof hub>;
    mkdirSync(join(root, "models", "silero-vad"), { recursive: true });
    writeFileSync(target(root), ONNX);
    const got = await download.installResolvedHelper(await ctxFor(root, down));
    expect(got).toMatchObject({ ok: true, kept: true });
    expect(String(got["notice"])).toContain("version not re-checked (offline)");
    const empty = fresh();
    const none = await download.installResolvedHelper(await ctxFor(empty, down));
    expect(none["ok"]).toBe(false);
    expect(existsSync(target(empty))).toBe(false);
  });

  it("downloadModel settles a helper job end to end: the commit URL, the official digest, the file in place", async () => {
    const root = fresh();
    const seen: Seen[] = [];
    const net = hub(sileroRepo([{ name: "silero_vad.onnx", body: ONNX }]), seen);
    const job = weights.pinnedJobs().find((j) => j.id === "silero-vad")!;
    const models = join(root, "models");
    const got = await download.downloadModel(
      { modelId: "silero-vad", dir: models, sources: job.sources, persist: false },
      () => {},
      undefined,
      { pinFetch: net, pinRoot: root, localBundles: [], env: { FRIDAY_HF_MIRROR: "0" } },
    );
    expect(got["ok"]).toBe(true);
    expect(readFileSync(target(root)).equals(ONNX)).toBe(true);
    expect(seen.some((s) => s.url.includes("/resolve/main/"))).toBe(false);
  });

  it("the ModelScope road is used only with its own SHA-256: the official digest of the resolved file", async () => {
    const root = fresh();
    const repo = "pipecat-ai/smart-turn-v3";
    const body = Buffer.from("smart-turn-bytes");
    const job = weights.pinnedJobs().find((j) => j.id === "smart-turn")!;
    const official = await weights.settleHelperSources(job.sources, {
      root,
      fetchImpl: hub({
        [repo]: { commit: COMMIT, entries: [{ name: "smart-turn-v3.2-cpu.onnx", body }] },
      }),
    });
    const mirror = official.sources.find((s) => s.url.includes("modelscope.cn"))!;
    expect(mirror.sha256).toBe(sha(body));
    expect(mirror.sha256From).toBeUndefined();
    const primary = official.sources.find((s) => s.resolveId)!;
    expect(primary.url).toContain("huggingface.co");

    const noDigest = await weights.settleHelperSources(job.sources, {
      root: fresh(),
      fetchImpl: hub({
        [repo]: {
          commit: COMMIT,
          entries: [{ name: "smart-turn-v3.2-cpu.onnx", body, lfs: false }],
        },
      }),
    });
    expect(noDigest.sources.some((s) => s.url.includes("modelscope.cn"))).toBe(false);
    expect(noDigest.sources.some((s) => s.resolveId)).toBe(true);
  });

  it("no helper row carries a hash or a pinned commit of its own", () => {
    for (const job of weights.pinnedJobs()) {
      expect(job.sha256).toBeUndefined();
      for (const source of job.sources) {
        expect(source.sha256).toBeUndefined();
        expect(source.url).not.toMatch(/\/resolve\/[0-9a-f]{40}\//);
      }
    }
  });
});

describe("the code holds no typed-in digests", () => {
  const text = readFileSync(join(__dirname, "../../electron/voice-weights.cjs"), "utf8");

  it("the wake embedding's knownGood is the data row's pin, never a literal in voice-weights.cjs or voice-pins.cjs", () => {
    const rows = require_("../../electron/vendor-sources.cjs").loadToolSources().rows as Record<
      string,
      { knownGood: { sha256: string } }
    >;
    const known = rows["voice:wake-embed"]!.knownGood;
    expect(known.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(weights.HELPER_SPECS["wake-embed"]!["knownGood"]).toEqual(known);
    expect(text).not.toContain(known.sha256);
    const pins = readFileSync(join(__dirname, "../../electron/voice-pins.cjs"), "utf8");
    expect(pins).not.toContain(known.sha256);
  });

  it("voice-weights.cjs has no digest constants and no 64-hex literal outside the moonshine set", () => {
    expect(text).not.toMatch(/SILERO_SHA256 *= *"|SMART_TURN_SHA256 *= *"|WAKE_EMBED_SHA256 *= *"/);
    const lines = text.split("\n");
    const hexAt = lines.flatMap((line, i) => (/[0-9a-f]{64}/.test(line) ? [i] : []));
    // The moonshine versioned CDN set (the package's own file list, K3) is the one exception: nine files.
    expect(hexAt).toHaveLength(9);
    const first = lines.findIndex((line) => line.includes('["adapter.ort"'));
    const last = lines.findIndex((line) => line.includes('["tokenizer.bin"'));
    expect(first).toBeGreaterThan(0);
    for (const at of hexAt) {
      expect(at).toBeGreaterThanOrEqual(first);
      expect(at).toBeLessThanOrEqual(last + 1);
    }
  });

  it("the speed readings are decimal megabytes per second", () => {
    const hub = readFileSync(join(__dirname, "../../electron/hf-hub-download.cjs"), "utf8");
    expect(hub).toContain("speedMbps: Number((rate / 1e6).toFixed(1))");
    const md = readFileSync(join(__dirname, "../../electron/model-download.cjs"), "utf8");
    expect(md).not.toMatch(/speed: [^\n]*1024 \*\* 2/);
  });
});
