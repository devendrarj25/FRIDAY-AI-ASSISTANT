/**
 * One file, one size: the plan line `x already on disk (size)` and the board's `x KEPT size` measure the same bytes (the
 * resolved helper file, the pinned files of a folder, never the `.friday-*` markers beside them), and a helper resolved
 * to a newer file of another size still counts as present for the phase stamp. Temp folders only: no network, no clock.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const weights = req(path.join(repo, "electron/voice-weights.cjs"));
const pins = req(path.join(repo, "electron/voice-pins.cjs"));
const prefetch = req(path.join(repo, "scripts/prefetch-models.cjs"));
const prefetchSource = fs.readFileSync(path.join(repo, "scripts/prefetch-models.cjs"), "utf8");
const pipelineSource = fs.readFileSync(path.join(repo, "scripts/build-pipeline.cjs"), "utf8");

const dirs: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-kept-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const noGpu = { name: "", vramGb: 0, source: "none", cudaRuntimeReady: false };
const probe = { totalRamGb: 16, freeRamGb: 10, cpuThreads: 8, gpu: noGpu };
const plenty = { statfs: () => ({ bavail: 10 ** 12, bsize: 1 }) };
const SILERO_RESOLVED = 2_243_918;

/** A file of exactly `bytes` bytes. */
function writeSized(file: string, bytes: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes));
}

/** The resolver's record of the silero helper (what `resolve` writes): the size of the file it picked. */
function seedSilero(root: string, size: number) {
  const helper = weights.pinnedJobs().find((row: { id: string }) => row.id === "silero-vad");
  const file = path.join(root, "cache", "resolved.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      schema: 1,
      entries: {
        [helper.spec.id]: {
          resolvedAt: "2026-12-04T00:00:00.000Z",
          runId: "fixture",
          etag: null,
          lastModified: null,
          result: {
            id: helper.spec.id,
            ok: true,
            version: "a".repeat(40),
            tag: "a".repeat(40),
            url: "https://huggingface.co/istupakov/silero-vad-onnx/resolve/x/silero_vad.onnx",
            sha256: "b".repeat(64),
            digestSource: "official",
            size,
            source: "hf-file",
          },
        },
      },
    }),
  );
}

/** The gtcrn denoiser folder as the downloader leaves it: the pinned file plus its two markers. */
function gtcrnFolder(root: string) {
  const dir = path.join(root, "models", "denoise-gtcrn");
  writeSized(path.join(dir, "gtcrn_simple.onnx"), 535_638);
  fs.writeFileSync(
    path.join(dir, ".friday-pin.json"),
    JSON.stringify({ revision: "c".repeat(40), pad: "x".repeat(260) }),
  );
  fs.writeFileSync(path.join(dir, ".friday-complete"), "2026-12-04T00:00:00.000Z");
  return dir;
}

describe("the KEPT size of a pinned voice-model folder is its pinned files, never the markers", () => {
  it("sums the pin's own files and leaves `.friday-pin.json` and `.friday-complete` out", () => {
    const root = temp();
    const dir = gtcrnFolder(root);
    const row = prefetch.voiceModelJob(root, "denoise-gtcrn");
    expect(row.kind).toBe("voice-model");
    expect(Object.keys(pins.pinForRepo(row.job.sources[0].repo).files)).toEqual([
      "gtcrn_simple.onnx",
    ]);
    expect(prefetch.voiceModelBytesOnDisk(row)).toBe(535_638);
    expect(prefetch.rowBytesOnDisk(row)).toBe(535_638);
    // The folder as a whole is bigger by the markers: the size the board printed before (536.0 KB).
    expect(prefetch.bytesOnDisk(dir)).toBeGreaterThan(535_638);
  });

  it("falls back to the folder when no pinned file is there, and a single file is its own size", () => {
    const root = temp();
    const row = prefetch.voiceModelJob(root, "denoise-gtcrn");
    fs.mkdirSync(row.ready, { recursive: true });
    fs.writeFileSync(path.join(row.ready, "other.bin"), Buffer.alloc(100));
    expect(prefetch.voiceModelBytesOnDisk(row)).toBe(0);
    expect(prefetch.rowBytesOnDisk(row)).toBe(100);
    const file = path.join(root, "models", "silero-vad", "silero_vad.onnx");
    writeSized(file, 1234);
    expect(prefetch.rowBytesOnDisk({ kind: "pinned", ready: file })).toBe(1234);
  });

  it("both KEPT rows of a job measure through the one rule", () => {
    const calls = prefetchSource.match(/bytes: rowBytesOnDisk\(row\),/g) ?? [];
    expect(calls).toHaveLength(2);
    expect(prefetchSource).not.toMatch(
      /planPinBytesOnDisk\(row\)\) \|\| bytesOnDisk\(row\.ready\)/,
    );
  });
});

describe("the plan line of a model already on disk names the bytes it holds", () => {
  it("a resolved helper of another size than its hint, and a folder with markers, print their real size with sizeOf", () => {
    const root = temp();
    writeSized(path.join(root, "models", "silero-vad", "silero_vad.onnx"), SILERO_RESOLVED);
    gtcrnFolder(root);
    const exists = fs.existsSync;
    const measured = weights.voiceInstallPlan(root, probe, {
      ...plenty,
      exists,
      sizeOf: weights.fileSize,
    });
    const all = [...measured.items, ...measured.optionalItems];
    const silero = all.find((item: { id: string }) => item.id === "silero-vad");
    expect(silero.state).toBe("on-disk");
    expect(silero.bytes).toBe(SILERO_RESOLVED);
    expect(measured.lines).toContain("[FRIDAY] ok       silero-vad already on disk (2.2 MB)");
    const gtcrn = all.find((item: { id: string }) => item.id === "denoise-gtcrn");
    expect(gtcrn?.state).toBe("on-disk");
    expect(gtcrn.bytes).toBe(535_638);
    expect(measured.lines).toContain("[FRIDAY] ok       denoise-gtcrn already on disk (535.6 KB)");
    // Without `sizeOf` (a pure plan, the tests' fake disks) the manifest size stays, as before.
    const pure = weights.voiceInstallPlan(root, probe, { ...plenty, exists });
    const hinted = [...pure.items, ...pure.optionalItems].find(
      (item: { id: string }) => item.id === "silero-vad",
    );
    expect(hinted.bytes).toBe(weights.manifestOf("silero-vad").diskBytes);
    // A model still to download keeps the manifest size either way: only what is here is measured.
    for (const item of [...measured.items, ...measured.optionalItems].filter(
      (row: { state: string }) => row.state === "download",
    ))
      expect(item.bytes).toBe(weights.manifestOf(item.id).diskBytes);
  });

  it("onDiskBytes reads a helper file, the pinned files of a folder, and gives 0 when it cannot measure", () => {
    const root = temp();
    const file = path.join(root, "models", "silero-vad", "silero_vad.onnx");
    writeSized(file, SILERO_RESOLVED);
    const dir = gtcrnFolder(root);
    expect(
      weights.onDiskBytes({ catalogId: "silero-vad", path: file, kind: "voice" }, weights.fileSize),
    ).toBe(SILERO_RESOLVED);
    expect(
      weights.onDiskBytes(
        { catalogId: "denoise-gtcrn", path: dir, kind: "voice" },
        weights.fileSize,
      ),
    ).toBe(535_638);
    expect(weights.onDiskBytes({ catalogId: "silero-vad", path: file, kind: "voice" })).toBe(0);
    expect(
      weights.onDiskBytes(
        { catalogId: "denoise-gtcrn", path: path.join(root, "nowhere"), kind: "stt" },
        weights.fileSize,
      ),
    ).toBe(0);
  });

  it("the real run's voice plan measures, and a plan line a board row already names is not printed twice", () => {
    expect(prefetchSource).toMatch(
      /voiceInstallPlan\(planRoot, probe, \{\s*sizeOf: voiceWeights\.fileSize,\s*\.\.\.deps,/,
    );
    expect(prefetchSource).toMatch(/already on disk \\\(\/\.exec\(line\)/);
    // Only a job that draws a row of its own hides the line: a skipped job (skipReason) keeps it, so it is never lost.
    expect(prefetchSource).toMatch(
      /boarded = new Set\(\s*jobs\.filter\(\(job\) => wanted\.has\(job\.phase\) && !job\.skipReason\)/,
    );
  });
});

describe("a helper resolved to a newer file keeps its phase stamp fresh", () => {
  const sileroRow = (root: string) => ({
    id: "silero-vad",
    kind: "pinned",
    ready: path.join(root, "models", "silero-vad", "silero_vad.onnx"),
    job: { sources: [{ bytes: weights.manifestOf("silero-vad").diskBytes }] },
  });

  it("is judged by the resolved record's size, not by its size hint", () => {
    const root = temp();
    const row = sileroRow(root);
    writeSized(row.ready, SILERO_RESOLVED);
    expect(SILERO_RESOLVED).not.toBe(row.job.sources[0]!.bytes);
    seedSilero(root, SILERO_RESOLVED);
    expect(prefetch.resolvedHelperFits(row)).toBe(true);
    expect(prefetch.alreadyThere(row)).toBe(true);
    // A file that is not the resolved length is not present (a cut-off download).
    seedSilero(root, SILERO_RESOLVED + 1);
    expect(prefetch.resolvedHelperFits(row)).toBe(false);
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it("a pinned row that is no resolved helper, and any other row, keep their own size rule (null)", () => {
    const root = temp();
    expect(
      prefetch.resolvedHelperFits({
        id: "not-a-helper",
        kind: "pinned",
        ready: path.join(root, "x"),
      }),
    ).toBeNull();
    expect(
      prefetch.resolvedHelperFits({ id: "silero-vad", kind: "stt", ready: path.join(root, "x") }),
    ).toBeNull();
  });

  it("presence() of a phase uses the same rule as alreadyThere for a resolved helper", () => {
    const start = prefetchSource.indexOf("const presence = async (name) => {");
    expect(start).toBeGreaterThan(0);
    const body = prefetchSource.slice(start, start + 1200);
    expect(body).toMatch(/const resolved = resolvedHelperFits\(row\);/);
    expect(body).toMatch(
      /if \(resolved !== null\) return resolved && voiceWeights\.fileSize\(row\.ready\) > 0;/,
    );
    // There is one copy of the rule: alreadyThere uses it too.
    expect(prefetchSource.match(/voiceWeights\.helperRecord\(helper, home\)/g)).toHaveLength(1);
  });
});

describe("moonshine-en on a board says it once", () => {
  it("prints its `present` and `ok` lines only without a board, as every other job does", () => {
    expect(prefetchSource).toMatch(
      /if \(!ui\) log\(`\[FRIDAY\] ok {7}moonshine-en present \(\$\{checkedBy\}\); not downloaded again`\);/,
    );
    expect(prefetchSource).toMatch(
      /if \(!ui\)\s*log\(\s*fetched\s*\? "\[FRIDAY\] ok {7}moonshine-en \(pinned files/,
    );
  });
});

describe("the packaged self-check of the build draws its live ticker row", () => {
  it("calls withActivity without forcing plain lines, so a console gets the one row stop() erases", () => {
    const start = pipelineSource.indexOf('if (phase === "packaged-self-check") {');
    expect(start).toBeGreaterThan(0);
    const body = pipelineSource.slice(start, start + 900);
    expect(body).toMatch(/require\("\.\/with-activity\.cjs"\)\.withActivity\(/);
    expect(body).toMatch(/\{ first: 4000, every: 10000 \}/);
    expect(body).not.toMatch(/live:\s*false/);
  });
});
