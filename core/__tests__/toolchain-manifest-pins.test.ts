/**
 * What config/toolchain-manifest.json and config/toolchain-versions.json hold now that no version is pinned: the
 * manifest names each pack and its tool-sources row (every row exists, and the Install Manager's tool table agrees which
 * pack it is), there is no mirror or release copy left to defend, and the versions file holds only floors, the Node line
 * and the Python preference. The versions, digests and addresses are resolved at build time (core/__tests__/packs-resolve.test.ts).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "../..");
const toolchain = createRequire(import.meta.url)(path.join(root, "electron/toolchain.cjs"));
const read = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
type Pack = {
  id: string;
  sourceRow: string;
  role: string;
  required: boolean;
  tier: string;
  license: string;
  entry: string;
  file?: string;
  [key: string]: unknown;
};
const manifest = read("config/toolchain-manifest.json") as {
  checked: string;
  packs: Pack[];
  [key: string]: unknown;
};
const versions = read("config/toolchain-versions.json") as Record<string, unknown>;
const pack = (id: string) => manifest.packs.find((p) => p.id === id) as Pack;
const rows = new Set<string>();
for (const file of readdirSync(path.join(root, "config/tool-sources"))) {
  for (const name of Object.keys(read(`config/tool-sources/${file}`).rows)) rows.add(name);
}

describe("pack sources", () => {
  it("lists the eleven packs, each with a tool-sources row, a role, and a tier", () => {
    expect(manifest.packs.map((p) => p.id).sort()).toEqual(
      [
        "get-pip",
        "gh-cli",
        "ggml-base",
        "ggml-tiny",
        "mingit",
        "node-win",
        "python-embed",
        "python-standalone",
        "temurin-jdk",
        "w64devkit",
        "whisper-cpp",
      ].sort(),
    );
    for (const p of manifest.packs) {
      expect(rows.has(p.sourceRow), p.id).toBe(true);
      expect(p.role, p.id).toBeTruthy();
      expect(["bundled", "on-demand"], p.id).toContain(p.tier);
      expect(p.required, p.id).toBe(p.tier === "bundled");
    }
  });

  it("keeps no mirror, release copy, address or hash: the source row and the build answer for them", () => {
    const text = JSON.stringify(manifest);
    expect(text).not.toMatch(/"(mirrors|next|pinned|releaseCopy|url|sha256|bytes|version)"\s*:/);
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toMatch(/[0-9a-f]{64}/);
  });

  it("names a versioned folder by a pattern, never by a version", () => {
    expect(pack("node-win").entry).toBe("node-v*-win-x64/node.exe");
    expect(pack("temurin-jdk").entry).toBe("jdk-*/bin/java.exe");
    for (const p of manifest.packs) expect(p.entry, p.id).not.toMatch(/\d+\.\d+/);
  });

  it("agrees with the Install Manager's tool table on which pack each tool row is", () => {
    for (const p of manifest.packs) {
      const tool = toolchain.toolById(p.sourceRow);
      expect(tool, p.sourceRow).toBeTruthy();
      expect(tool.packId, p.sourceRow).toBe(p.id);
    }
  });
});

describe("toolchain-versions holds floors and policy, no pin", () => {
  it("has the Node line and the Python preference, and none of the old installer or tessdata pins", () => {
    expect(versions["nodeLine"]).toBe("26");
    expect(versions["pythonPrefer"]).toEqual(["3.15", "3.14", "3.13", "3.12"]);
    expect(versions["pythonFallback"]).toBe("3.14");
    expect(versions["pythonNever"]).toBeUndefined();
    for (const gone of ["installerPins", "installerNext", "tessdataHin", "tessdataBest"])
      expect(Object.keys(versions), gone).not.toContain(gone);
    expect(JSON.stringify(versions)).not.toMatch(/[0-9a-f]{64}/);
  });

  it("asks the tool-sources rows for the Tesseract installer instead", () => {
    expect(rows.has("Tesseract OCR")).toBe(true);
  });
});
