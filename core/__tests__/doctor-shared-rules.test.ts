/**
 * One rule, one place: setup (scripts/prefetch-models.cjs) and the Doctor (scripts/doctor-probes.cjs,
 * scripts/check-environment.cjs) share the Core disk rule, the Ollama list matcher and the pinned-size rule, the Doctor
 * names a wrong-sized folder instead of saying plain "missing", and a derived ear that is adopted gets the marker of the
 * pin it actually passed. Offline: injected stat and hash readers, temp folders, no weights.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { recordOf, seedResolved } from "./helpers/resolved-fixture";

const req = createRequire(import.meta.url);
const repoRoot = path.join(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
const probes = req("../../scripts/doctor-probes.cjs");
const prefetch = req("../../scripts/prefetch-models.cjs");
const weights = req("../../electron/voice-weights.cjs");
const pins = req("../../electron/voice-pins.cjs");

// The resolver's stored answers: the model files and the community conversion of the derived ear (a commit, an exact size
// and a SHA-256 per file; config keeps the choice only).
const COMMUNITY = "abhayhadez/anchor-hinglish-apex-ct2";
const COMMUNITY_COMMIT = "e41e8d4018b2db4455e5945ea2384913c6c82029";
const communityRecords = Object.fromEntries(
  Object.entries(
    (pins.communityPinForRepo(COMMUNITY) as { files: Record<string, { sizeHint: number }> }).files,
  ).map(([file, row]) => {
    const id = `hf:${COMMUNITY}:${file}`;
    return [id, recordOf({ id, repo: COMMUNITY, file, size: row.sizeHint, tag: COMMUNITY_COMMIT })];
  }),
);
// The FRIDAY release copies files of the source repository byte for byte: the source's resolved facts are the manifest's own.
const ORISERVE = "Oriserve/Whisper-Hindi2Hinglish-Apex";
const releaseManifest = JSON.parse(read("config/friday-models.json")) as {
  assets: Array<{
    sha256: string;
    bytes: number;
    from: { pin: string; file: string; recipe: string };
  }>;
};
const sourceRecords = Object.fromEntries(
  releaseManifest.assets
    .filter((asset) => asset.from?.pin === ORISERVE && asset.from.recipe === "copy")
    .map((asset) => {
      const id = `hf:${ORISERVE}:${asset.from.file}`;
      const entry = { id, repo: ORISERVE, file: asset.from.file, size: asset.bytes };
      return [id, recordOf(entry, { sha256: asset.sha256 })];
    }),
);
const resolvedFixture = seedResolved({ ...communityRecords, ...sourceRecords });
afterAll(() => resolvedFixture.restore());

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

describe('the repair text names the exact command, never the circular "npm run doctor"', () => {
  const circular = { required: true, ok: false, fix: "npm run doctor", found: "x", want: "y" };

  it("every phase has an exact command or owner action", () => {
    for (const phase of probes.PHASES) {
      const line: string = probes.phaseCommand(phase, { win: true });
      expect(line.length).toBeGreaterThan(5);
      expect(line.trim().toLowerCase()).not.toBe("npm run doctor");
    }
    expect(probes.phaseCommand("ollama-models")).toBe(
      "node scripts/setup-python.cjs --phase ollama-models",
    );
    // Doctor repairs no FRIDAY weight pack: no phase, command or constant names one.
    for (const gone of ["core", "weights"]) {
      expect(probes.PHASES).not.toContain(gone);
      expect(probes.phaseCommand(gone, { win: true })).not.toMatch(/--core|--phase weights/);
    }
    expect(probes.CORE_REPAIR).toBeUndefined();
  });

  it("a row whose own fix is the bare doctor is rewritten, a real fix is kept", () => {
    expect(probes.exactFix(circular, "toolkit")).toBe(
      "node scripts/prefetch-toolkit.cjs --no-update",
    );
    expect(probes.exactFix({ ...circular, fix: "npm run setup:python" }, "runtimes")).toBe(
      "npm run setup:python",
    );
    expect(
      probes.exactFix({ ...circular, fix: "npm run doctor (installs what is missing)" }, "toolkit"),
    ).toBe("node scripts/prefetch-toolkit.cjs --no-update");
  });

  it("the recorded notice of a row repeats the row's exact fix, not a fixed doctor line", () => {
    const source = read("scripts/check-environment.cjs");
    const at = source.indexOf("function recordRowNotices()");
    expect(at).toBeGreaterThan(0);
    const body = source.slice(at, source.indexOf("// Every download source of every row", at));
    expect(body).toContain("repair: String(c.fix");
    expect(body).not.toMatch(/: "npm run doctor"/);
  });
});
