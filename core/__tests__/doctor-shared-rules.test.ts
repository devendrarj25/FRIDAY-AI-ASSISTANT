/**
 * One rule, one place: setup (scripts/prefetch-models.cjs) and the Doctor (scripts/doctor-probes.cjs,
 * scripts/check-environment.cjs) share the Core disk rule, the Ollama list matcher and the pinned-size rule, the Doctor
 * names a wrong-sized folder instead of saying plain "missing", and a derived ear that is adopted gets the marker of the
 * pin it actually passed. Offline: injected stat and hash readers, temp folders, no weights.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repoRoot = path.join(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
const probes = req("../../scripts/doctor-probes.cjs");
const prefetch = req("../../scripts/prefetch-models.cjs");
const weights = req("../../electron/voice-weights.cjs");
const pins = req("../../electron/voice-pins.cjs");

const temps: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-shared-rules-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the Core disk rule is one constant", () => {
  it("the Doctor exports it in GiB and setup reads it from there, with no second number", () => {
    expect(probes.CORE_DISK_FACTOR).toBe(1.3);
    expect(probes.CORE_DISK_RESERVE_BYTES).toBe(10 * 1024 ** 3);
    const source = read("scripts/prefetch-models.cjs");
    expect(source).toMatch(/CORE_DISK_RESERVE_BYTES[^;]*\} = require\("\.\/doctor-probes\.cjs"\)/);
    expect(source).not.toMatch(/const CORE_DISK_RESERVE_GB\s*=\s*10/);
    expect(read("scripts/doctor-probes.cjs")).not.toMatch(/10 \* 1e9/);
  });
});

describe("the Ollama list matcher is one function", () => {
  it("setup uses the Doctor's matcher and it takes a list text, a Set or an array", () => {
    expect(read("scripts/prefetch-models.cjs")).not.toMatch(/function ollamaHolds/);
    expect(read("scripts/prefetch-models.cjs")).toMatch(
      /ollamaHolds[^;]*\} = require\("\.\/doctor-probes\.cjs"\)/,
    );
    expect(probes.ollamaHolds(new Set(["bge-m3:latest"]), "bge-m3")).toBe(true);
    expect(probes.ollamaHolds(["bge-m3"], "bge-m3")).toBe(true);
    expect(probes.ollamaHolds(new Set(["bge-m3-large:latest"]), "bge-m3")).toBe(false);
    expect(probes.ollamaHolds("NAME ID\nbge-m3:latest abc 1 GB", "bge-m3")).toBe(true);
  });
});

describe("the pinned-size rule", () => {
  const pin = { revision: "r1", files: { "a.bin": { bytes: 10, sha256: "0".repeat(64) } } };

  it("a folder certified by its marker is not called the wrong size", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "a.bin"), "short");
    expect(probes.pinSizeProblem(dir, pin)).toMatch(/a\.bin: wrong size: 5 bytes, pinned 10/);
    pins.writeMarker(dir, "org/repo", pin);
    expect(probes.pinSizeProblem(dir, pin)).toBe("");
  });

  it("the Doctor names a wrong-sized folder even when setup's already-there test refused it", () => {
    const source = read("scripts/check-environment.cjs");
    expect(source).not.toMatch(/const wrongSize = present \? sizeProblemOf\(job\) : ""/);
    expect(source).toMatch(/\/wrong size\/\.test\(sizeText\)/);
  });
});

describe("an adopted derived ear gets the marker of the pin that passed", () => {
  it("community files with no marker are certified with the community pin, not the release pin", async () => {
    const ear = "hinglish-ear-pro";
    const root = tmp();
    const dir = path.join(root, "models", ear);
    fs.mkdirSync(dir, { recursive: true });
    const community = weights.communityEarPin(ear);
    const release = weights.derivedEarPin(ear);
    expect(community).toBeTruthy();
    expect(release).toBeTruthy();
    expect(Object.keys(community.files).length).toBeLessThan(Object.keys(release.files).length);
    const shaOf = new Map(
      Object.entries(community.files).map(([name, row]) => [
        name,
        (row as { sha256: string }).sha256,
      ]),
    );
    const deps = {
      adopt: true,
      hash: true,
      exists: (file: string) => file.includes(ear) && shaOf.has(path.basename(file)),
      stat: (file: string) => {
        const row = community.files[path.basename(file)];
        return row ? { isFile: () => true, size: row.bytes } : null;
      },
      hashFile: async (file: string) => shaOf.get(path.basename(file)) || "",
    };
    await weights.folderChecks(root, deps);
    const marker = pins.readMarker(dir);
    expect(marker).toBeTruthy();
    expect(Object.keys(marker.files).sort()).toEqual(Object.keys(community.files).sort());
    expect(marker.revision).toBe(community.canonicalRevision || community.revision);
  });
});
