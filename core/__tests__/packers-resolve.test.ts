/**
 * The packers read resolved records, not pins in the repository. scripts/build-friday-runtime-llm.cjs names its tag
 * from the resolved official engine; scripts/release-manifest.cjs lists what was packed with the source of each
 * digest. The resolver is stubbed: no network.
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

const sha = (buf: Buffer | string) => crypto.createHash("sha256").update(buf).digest("hex");
const dirs: string[] = [];
const temp = (name: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `friday-${name}-`));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("the scripts keep no digest literal", () => {
  it("has no 64-hex string and no 40-hex commit in the packers or the bundle writer", () => {
    for (const file of [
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
    expect(before.check).toBe("You will be asked first");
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
    expect(lines.check).toBe("You will be asked first");
  });
});
