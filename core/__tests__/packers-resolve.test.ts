/**
 * The packers read resolved records, not pins in the repository. scripts/build-friday-models.cjs settles every pin it
 * packs from the resolver (one resolve per missing file), packs a file only when its SHA-256 is the resolved record,
 * and refuses an unverified file offline; scripts/build-friday-runtime-llm.cjs names its tag from the resolved
 * official engine; scripts/release-manifest.cjs lists what was packed with the source of each digest. The resolver
 * and the downloader are stubbed: no network, no weights.
 */
import { createRequire } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

type Row = { sha256: string | null; bytes: number | null; unresolved?: string };
type Pin = {
  revision: string | null;
  files: Record<string, Row>;
  licenseRecord?: { id: string; url: string; redistribution: string };
  urlFor?: (name: string) => string;
};
type Asset = {
  fridayId: string;
  fridayName: string;
  path: string;
  file: string;
  sha256: string | null;
  bytes: number | null;
  parts: number;
  revision?: string;
  digestSource?: string;
  from: { pin: string; file: string; recipe: string; recipeVersion: number };
};
type Manifest = {
  pack: string;
  revision: string;
  repository: string;
  tag: string;
  title: string;
  partBytes: number;
  assets: Asset[];
};
type Found = {
  ok: boolean;
  revision?: string;
  sha256?: string | null;
  bytes?: number | null;
  digestSource?: string;
  reason?: string;
};
type ResolveFile = (ask: { pin: string; file: string; entry: Pin }) => Promise<Found>;
type Settled = {
  pins: Record<string, Pin>;
  unresolved: { pin: string; file: string; reason: string }[];
  notices: string[];
};
type Download = (
  url: string,
  dest: string,
  options: { sha256?: string; needBytes?: number },
) => Promise<void>;
const pack = require_("../../scripts/build-friday-models.cjs") as {
  settlePins: (o: {
    manifest: Manifest;
    pins: Record<string, Pin>;
    resolveFile: ResolveFile | null;
  }) => Promise<Settled>;
  materializeAssets: (manifest: Manifest, settled: Settled) => Manifest;
  manifestProblems: (
    m: Manifest,
    pins: Record<string, Pin>,
    o?: { planOnly?: boolean },
  ) => string[];
  buildPack: (o: Record<string, unknown>) => Promise<{
    manifest: Manifest;
    rows: { file: string; sha256: string }[];
    notices: string[];
  }>;
};

const sha = (buf: Buffer | string) => crypto.createHash("sha256").update(buf).digest("hex");
const COMMIT = "c".repeat(40);
const dirs: string[] = [];
const temp = (name: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `friday-${name}-`));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const DATA = Buffer.from("weights-of-the-tiny-ear");
const STALE = "9".repeat(64);

/** One pinned repository whose files are NOT resolved (null), and one copy asset holding an old literal. */
function tiny(literal: string = STALE) {
  const pins: Record<string, Pin> = {
    "pub/tiny": {
      revision: null,
      files: { "model.bin": { sha256: null, bytes: null } },
      licenseRecord: {
        id: "MIT",
        url: "https://opensource.org/license/mit",
        redistribution: "permissive",
      },
    },
  };
  const manifest: Manifest = {
    pack: "friday-models",
    revision: "2026.1.1",
    repository: "devendrarj25/FRIDAY-AI-ASSISTANT",
    tag: "friday-models-2026.1.1",
    title: "FRIDAY Models 2026.1.1",
    partBytes: 1000,
    assets: [
      {
        fridayId: "friday-ear-tiny",
        fridayName: "FRIDAY Ear Tiny",
        path: "model.bin",
        file: "friday-ear-tiny--model.bin",
        sha256: literal,
        bytes: DATA.length,
        parts: 1,
        from: { pin: "pub/tiny", file: "model.bin", recipe: "copy", recipeVersion: 1 },
      },
    ],
  };
  return { pins, manifest };
}

const answer = (extra: Partial<Found> = {}): Found => ({
  ok: true,
  revision: COMMIT,
  sha256: sha(DATA),
  bytes: DATA.length,
  digestSource: "official",
  ...extra,
});

describe("settlePins: a pin with no record resolves once and the record wins", () => {
  it("asks the resolver once per missing file and never for a file that is already known", async () => {
    const { pins, manifest } = tiny();
    const asked: string[] = [];
    const resolveFile: ResolveFile = async ({ pin, file }) => {
      asked.push(`${pin}:${file}`);
      return answer();
    };
    const settled = await pack.settlePins({ manifest, pins, resolveFile });
    expect(asked).toEqual(["pub/tiny:model.bin"]);
    expect(settled.unresolved).toEqual([]);
    expect(settled.pins["pub/tiny"]!.revision).toBe(COMMIT);
    expect(settled.pins["pub/tiny"]!.files["model.bin"]).toMatchObject({
      sha256: sha(DATA),
      bytes: DATA.length,
      digestSource: "official",
    });
    // The source table is not changed, and a second pass over known rows asks nothing.
    expect(pins["pub/tiny"]!.files["model.bin"]!.sha256).toBeNull();
    asked.length = 0;
    await pack.settlePins({ manifest, pins: settled.pins, resolveFile });
    expect(asked).toEqual([]);
  });

  it("copies the resolved record into the asset, so the packed file is the record, not an old literal", async () => {
    const { pins, manifest } = tiny();
    const settled = await pack.settlePins({ manifest, pins, resolveFile: async () => answer() });
    const next = pack.materializeAssets(manifest, settled);
    expect(next.assets[0]).toMatchObject({
      sha256: sha(DATA),
      bytes: DATA.length,
      revision: COMMIT,
      digestSource: "official",
    });
    expect(pack.manifestProblems(next, settled.pins)).toEqual([]);
    expect(manifest.assets[0]!.sha256).toBe(STALE);
  });

  it("a record the source could not give is listed as unresolved with its reason, never guessed", async () => {
    const { pins, manifest } = tiny();
    const settled = await pack.settlePins({
      manifest,
      pins,
      resolveFile: async () => ({ ok: false, reason: "offline: no answer" }),
    });
    expect(settled.unresolved).toEqual([
      { pin: "pub/tiny", file: "model.bin", reason: "offline: no answer" },
    ]);
    expect(settled.pins["pub/tiny"]!.files["model.bin"]!.unresolved).toBe("offline: no answer");
  });
});

describe("buildPack: a file is packed only when its SHA-256 is the resolved record", () => {
  const opts = (
    manifest: Manifest,
    pins: Record<string, Pin>,
    outDir: string,
    download: Download,
  ) => ({
    manifest,
    pins,
    gate: () => true,
    outDir,
    download,
    log: () => {},
  });

  it("downloads at the resolved commit and holds the download to the resolved hash", async () => {
    const { pins, manifest } = tiny();
    const settled = await pack.settlePins({ manifest, pins, resolveFile: async () => answer() });
    const calls: { url: string; sha256?: string; needBytes?: number }[] = [];
    const download: Download = async (url, dest, o) => {
      calls.push({
        url,
        ...(o.sha256 ? { sha256: o.sha256 } : {}),
        ...(o.needBytes ? { needBytes: o.needBytes } : {}),
      });
      fs.writeFileSync(dest, DATA);
    };
    const out = await pack.buildPack(
      opts(pack.materializeAssets(manifest, settled), settled.pins, temp("pack"), download),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain(`/resolve/${COMMIT}/model.bin`);
    expect(calls[0]!.sha256).toBe(sha(DATA));
    expect(out.rows[0]!.sha256).toBe(sha(DATA));
    expect(out.manifest.assets[0]).toMatchObject({ revision: COMMIT, digestSource: "official" });
  });

  it("refuses a download whose bytes are not the record, and leaves nothing behind", async () => {
    const { pins, manifest } = tiny();
    const settled = await pack.settlePins({ manifest, pins, resolveFile: async () => answer() });
    const dir = temp("pack");
    const download: Download = async (_url, dest) => {
      fs.writeFileSync(dest, Buffer.from("something else"));
    };
    await expect(
      pack.buildPack(opts(pack.materializeAssets(manifest, settled), settled.pins, dir, download)),
    ).rejects.toThrow(/SHA-256|record/i);
  });

  it("an unresolved record with no staged copy is refused before anything is fetched", async () => {
    const { pins, manifest } = tiny();
    const settled = await pack.settlePins({
      manifest,
      pins,
      resolveFile: async () => ({ ok: false, reason: "offline" }),
    });
    let fetched = 0;
    const download: Download = async () => {
      fetched += 1;
    };
    await expect(
      pack.buildPack(
        opts(pack.materializeAssets(manifest, settled), settled.pins, temp("pack"), download),
      ),
    ).rejects.toThrow(/unverified|no official record/i);
    expect(fetched).toBe(0);
  });

  it("offline, a staged copy that is the last recorded hash is kept with a notice; any other staged file is refused", async () => {
    const dir = temp("pack");
    const { pins, manifest } = tiny(sha(DATA));
    const settled = await pack.settlePins({
      manifest,
      pins,
      resolveFile: async () => ({ ok: false, reason: "offline" }),
    });
    fs.writeFileSync(path.join(dir, "friday-ear-tiny--model.bin"), DATA);
    let fetched = 0;
    const download: Download = async () => {
      fetched += 1;
    };
    const out = await pack.buildPack(
      opts(pack.materializeAssets(manifest, settled), settled.pins, dir, download),
    );
    expect(fetched).toBe(0);
    expect(out.notices.join(" ")).toMatch(/staged/i);
    expect(out.manifest.assets[0]!.digestSource).toBe("staged");

    fs.writeFileSync(
      path.join(dir, "friday-ear-tiny--model.bin"),
      Buffer.from("tampered-copy-xxxxxxx"),
    );
    await expect(
      pack.buildPack(opts(pack.materializeAssets(manifest, settled), settled.pins, dir, download)),
    ).rejects.toThrow(/unverified|no official record/i);
  });
});

describe("the four scripts keep no digest literal", () => {
  it("has no 64-hex string and no 40-hex commit in the packers or the bundle writer", () => {
    for (const file of [
      "scripts/build-friday-models.cjs",
      "scripts/build-friday-runtime-llm.cjs",
      "scripts/release-manifest.cjs",
      "electron/build-bundle.cjs",
    ]) {
      const text = read(file);
      expect(text.match(/\b[0-9a-f]{64}\b/g) || [], file).toEqual([]);
      expect(text.match(/\b[0-9a-f]{40}\b/g) || [], file).toEqual([]);
    }
  });

  it("the runtime engine script names no release tag of its own", () => {
    expect(read("scripts/build-friday-runtime-llm.cjs")).not.toMatch(/["']b\d{4,}["']/);
  });
});

describe("the runtime engine build takes its tag from the resolved official engine", () => {
  const llm = require_("../../scripts/build-friday-runtime-llm.cjs") as {
    resolveTag: (o: {
      tag?: string;
      resolveRunner?: (
        id: string,
        opts: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
      readStored?: (id: string) => Record<string, unknown> | null;
    }) => Promise<{ tag: string; source: string }>;
  };

  it("an explicit tag wins and must be a release tag", async () => {
    expect((await llm.resolveTag({ tag: "b100" })).tag).toBe("b100");
    await expect(llm.resolveTag({ tag: "master" })).rejects.toThrow(/unpinned tag/);
  });

  it("resolves the official llama.cpp release once and uses its tag", async () => {
    const asked: string[] = [];
    const got = await llm.resolveTag({
      resolveRunner: async (id) => {
        asked.push(id);
        return { ok: true, tag: "b4242", version: "4242" };
      },
    });
    expect(asked).toEqual(["llamacpp"]);
    expect(got).toEqual({ tag: "b4242", source: "resolved" });
  });

  it("offline it falls back to the stored answer, and with none it asks for --tag instead of guessing", async () => {
    const down = async () => ({ ok: false, reason: "offline" });
    const stored = await llm.resolveTag({
      resolveRunner: down,
      readStored: () => ({ ok: true, tag: "b4100" }),
    });
    expect(stored).toEqual({ tag: "b4100", source: "stored" });
    await expect(llm.resolveTag({ resolveRunner: down, readStored: () => null })).rejects.toThrow(
      /--tag/,
    );
  });

  it("refuses a resolved tag that is not a plain release tag", async () => {
    await expect(
      llm.resolveTag({
        resolveRunner: async () => ({ ok: true, tag: "nightly" }),
        readStored: () => null,
      }),
    ).rejects.toThrow(/--tag|unpinned/);
  });
});

describe("the release manifest lists what was packed with the source of each digest", () => {
  const manifestLib = require_("../../scripts/release-manifest.cjs") as {
    build: (o: Record<string, unknown>) => {
      packed?: {
        id: string;
        version?: string;
        commit?: string;
        sha256: string;
        bytes: number;
        digestSource: string;
      }[];
    };
  };

  it("carries id, version, sha256, bytes and digestSource for the packed toolchain and builtins", () => {
    const dir = temp("release");
    const resources = path.join(dir, "win-unpacked", "resources");
    fs.mkdirSync(path.join(resources, "toolchain"), { recursive: true });
    fs.writeFileSync(path.join(dir, "FRIDAY-Setup-1.2.3.exe"), "installer");
    fs.writeFileSync(path.join(resources, "builtins.json"), "{}");
    fs.writeFileSync(
      path.join(resources, "toolchain", "toolchain-packs.json"),
      JSON.stringify({
        schema: 1,
        builtAt: "2026-01-01T00:00:00.000Z",
        packs: {
          "node-win-x64": {
            version: "22.22.0",
            url: "https://nodejs.org/dist/v22.22.0/node-v22.22.0-win-x64.zip",
            sha256: sha("node"),
            digestSource: "vendor-sums",
            bytes: 4,
          },
        },
      }),
    );
    const manifest = manifestLib.build({
      version: "1.2.3",
      releaseDir: dir,
      outDir: dir,
      syncLatest: false,
      caller: "release",
      resourcesDir: resources,
      fridayRoot: null,
      commit: null,
      env: {},
    });
    const byId = Object.fromEntries((manifest.packed || []).map((row) => [row.id, row]));
    expect(byId["node-win-x64"]).toEqual({
      id: "node-win-x64",
      version: "22.22.0",
      sha256: sha("node"),
      bytes: 4,
      digestSource: "vendor-sums",
    });
    expect(byId["builtins"]).toMatchObject({
      sha256: sha("{}"),
      bytes: 2,
      digestSource: "built",
    });
  });
});

describe("the app's model data keeps its names and reads the resolved launcher record", () => {
  it("model-catalog keeps its exports", async () => {
    const catalog = await import("../../src/lib/friday/model-catalog");
    for (const name of [
      "modelCatalog",
      "ENGLISH_EAR_CHOICES",
      "englishEarSize",
      "packBytes",
      "packMembers",
      "NEURAL_VOICE_MODEL",
    ])
      expect(catalog, name).toHaveProperty(name);
  });

  it("a launcher with no pinned url still reads as a launcher: source, size hint and the same check lines", async () => {
    const { launcherLines } = await import("../../src/lib/friday/model-sections");
    const runner = {
      officialPage: "https://ollama.com/download/windows",
      release: {
        repo: "ollama/ollama",
        asset: "OllamaSetup.exe",
        tag: null,
        url: null,
        bytes: null,
        sha256: null,
        sizeHint: 1857946272,
      },
    };
    const before = launcherLines(runner, false);
    expect(before.source).toBe("https://ollama.com/download/windows");
    expect(before.size).toBe("1857946272");
    expect(before.check).toMatch(/owner click/i);
    expect(launcherLines(runner, true).check).toMatch(/signature/i);
    expect(launcherLines(runner, true).canRun).toBe(false);
    const noDigest = { ...runner, source: { digest: "first-seen" } };
    expect(launcherLines(noDigest, true).check).toMatch(/sha256/i);
    expect(
      launcherLines({ release: null, officialPage: "https://lmstudio.ai/download" }, true).check,
    ).toMatch(/official page/i);
  });

  it("a resolved url and digest still show as before", async () => {
    const { launcherLines } = await import("../../src/lib/friday/model-sections");
    const lines = launcherLines(
      {
        officialPage: "https://example.test/page",
        release: { url: "https://example.test/a.exe", bytes: 12, sha256: sha("a") },
      },
      false,
    );
    expect(lines).toMatchObject({ source: "https://example.test/a.exe", size: "12" });
    expect(lines.check).toMatch(/owner click/i);
  });
});
