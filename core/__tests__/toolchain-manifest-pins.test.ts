/**
 * Pins and fallbacks of config/toolchain-manifest.json and config/toolchain-versions.json: every pack has a second
 * source (the packs that had none end on FRIDAY's own release copy), the next pins carry a real hash, and a pin that
 * could not be hashed here is written as UNVERIFIED, never invented.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "../..");
const toolchain = createRequire(import.meta.url)(path.join(root, "electron/toolchain.cjs"));
const read = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
type Pack = {
  id: string;
  url: string;
  sha256: string;
  version?: string;
  bytes?: number;
  entry?: string;
  mirrors?: string[];
  next?: {
    version: string;
    sha256: string;
    bytes: number;
    url: string;
    entry: string;
    mirrors: string[];
    status: string;
  };
};
const manifest = read("config/toolchain-manifest.json") as {
  checked: string;
  releaseCopy: { base: string };
  packs: Pack[];
};
const versions = read("config/toolchain-versions.json") as {
  installerPins: Record<string, string>;
  installerNext: Record<
    string,
    { sha256: string | null; status: string; fallback: string; urls: string[] }
  >;
};
const pack = (id: string) => manifest.packs.find((p) => p.id === id) as Pack;

describe("pack mirrors", () => {
  it("gives gh-cli, whisper.cpp, python-standalone, temurin and w64devkit a second source ending on the FRIDAY release copy", () => {
    for (const id of ["gh-cli", "whisper-cpp", "python-standalone", "temurin-jdk", "w64devkit"]) {
      const mirrors = pack(id).mirrors ?? [];
      expect(mirrors.length, id).toBeGreaterThanOrEqual(1);
      expect(mirrors[mirrors.length - 1], id).toBe(
        manifest.releaseCopy.base + (pack(id).url.split("/").pop() as string),
      );
    }
    expect(manifest.releaseCopy.base).toMatch(/^https:\/\/github\.com\/devendrarj25\//);
  });

  it("keeps every source an https address, none twice, and the primary out of the mirror list", () => {
    for (const p of manifest.packs) {
      const mirrors = p.mirrors ?? [];
      expect(new Set(mirrors).size, p.id).toBe(mirrors.length);
      expect(mirrors, p.id).not.toContain(p.url);
      for (const url of mirrors) expect(url, p.id).toMatch(/^https:\/\//);
    }
  });

  it("adds the npmmirror road to python-standalone beside the release copy", () => {
    expect(pack("python-standalone").mirrors).toContain(
      "https://registry.npmmirror.com/-/binary/python-build-standalone/20261003/cpython-3.12.15+20261003-x86_64-pc-windows-msvc-install_only.tar.gz",
    );
  });
});

describe("promoted pins", () => {
  it("pins MinGit 2.56.1.2 and Temurin 21.0.13.1+2 with their real hashes, sizes and mirrors; no `next` is left", () => {
    const git = pack("mingit");
    expect(git).toMatchObject({
      version: "2.56.1.2",
      sha256: "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28",
      bytes: 52686313,
    });
    const jdk = pack("temurin-jdk");
    expect(jdk).toMatchObject({
      version: "21.0.13.1+2",
      sha256: "bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2",
      bytes: 205447663,
      entry: "jdk-21.0.13.1+2/bin/java.exe",
    });
    for (const pin of [git, jdk]) {
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(pin.url).toMatch(/^https:\/\//);
      expect((pin.mirrors ?? []).length).toBeGreaterThanOrEqual(2);
      expect(pin.next).toBeUndefined();
    }
  });

  it("serves the Temurin zip under the vendor's own file name on every road (a mirror cannot rename a pinned file)", () => {
    const jdk = pack("temurin-jdk");
    const name = decodeURIComponent(jdk.url.split("/").pop() as string);
    expect(name).toBe("OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip");
    for (const mirror of jdk.mirrors ?? []) {
      expect(decodeURIComponent(mirror.split("/").pop() as string), mirror).toBe(name);
    }
  });

  it("is the one pin of the shipped tool table (manifest and electron/toolchain.cjs move in one edit)", () => {
    for (const [id, row] of [
      ["mingit", "MinGit"],
      ["temurin-jdk", "Temurin JDK zip"],
    ] as const) {
      const tool = toolchain.toolById(row);
      expect(tool.sha256, id).toBe(pack(id).sha256);
      expect(tool.installerUrl, id).toBe(pack(id).url);
      expect(tool.needBytes, id).toBe(pack(id).bytes);
    }
  });
});

describe("Tesseract installer pin", () => {
  it("keeps 5.4.0 pinned with its hash and records 5.5.3.20260724 as UNVERIFIED with the reason, never a made-up hash", () => {
    const old = "tesseract-ocr-w64-setup-5.4.0.20240606.exe";
    expect(versions.installerPins[old]).toMatch(/^[0-9a-f]{64}$/);
    const next = versions.installerNext["tesseract-ocr-w64-setup-5.5.3.20260724.exe"]!;
    expect(next.sha256).toBeNull();
    expect(next.status).toContain("UNVERIFIED");
    expect(next.fallback).toBe(old);
    expect(next.urls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("tessdata_best pin (Hindi OCR on a 16 GB PC)", () => {
  const best = (
    versions as unknown as {
      tessdataBest: {
        revision: string;
        committed: string;
        files: Record<string, { url: string; sha256: string; bytes: number }>;
      };
    }
  ).tessdataBest;

  it("pins hin and eng to a full commit, a real SHA-256 and a byte count, never a moving branch", () => {
    expect(best.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(best.files).sort()).toEqual(["eng.traineddata", "hin.traineddata"]);
    for (const [name, file] of Object.entries(best.files)) {
      expect(file.url).toBe(
        `https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/${best.revision}/${name}`,
      );
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.bytes).toBeGreaterThan(5_000_000);
    }
  });

  it("is at least seven days older than the pin date (supply-chain age rule)", () => {
    const committed = Date.parse(best.committed);
    expect(Number.isNaN(committed)).toBe(false);
    expect(Date.parse("2026-12-04") - committed).toBeGreaterThanOrEqual(7 * 86_400_000);
  });
});
