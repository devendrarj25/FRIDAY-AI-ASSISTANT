/**
 * Notices from the owner's real run (2026-11-28) that could never clear and were never a fault:
 *  - C1  `Python package: onnxruntime not installed` although onnxruntime-gpu is installed, and a 231 MB pip run every
 *        time that put the CPU wheel beside the GPU one;
 *  - C2  six `Python package pin` notices because the venv (newest from PyPI) was compared with the EXE wheelhouse lock;
 *  - C3  `aec-audio-processing is not importable` on a Python it has no wheel for;
 *  - A9  the TensorRT loader errors printed by the semantic-memory model and its raw download bar.
 * Pure functions and source pins: no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_("../../scripts/doctor-probes.cjs");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("C1: the GPU and DirectML builds of ONNX Runtime satisfy `onnxruntime`", () => {
  it("names the alias distributions next to the requirement name", () => {
    expect(probes.distNamesFor("onnxruntime")).toEqual([
      "onnxruntime",
      "onnxruntime-gpu",
      "onnxruntime-directml",
    ]);
    expect(probes.distNamesFor("faster-whisper")).toEqual(["faster-whisper"]);
  });

  it("reads the version from onnxruntime, onnxruntime-gpu or onnxruntime-directml", () => {
    expect(probes.installedVersionOf("onnxruntime", { "onnxruntime-gpu": "1.32.0" })).toBe(
      "1.32.0",
    );
    expect(probes.installedVersionOf("onnxruntime", { "onnxruntime-directml": "1.31.1" })).toBe(
      "1.31.1",
    );
    expect(
      probes.installedVersionOf("onnxruntime", {
        onnxruntime: "1.31.2",
        "onnxruntime-gpu": "1.32.0",
      }),
    ).toBe("1.31.2");
    expect(probes.installedVersionOf("onnxruntime", { numpy: "2.0.0" })).toBeNull();
    // pip writes the same name three ways
    expect(probes.installedVersionOf("onnxruntime", { Onnxruntime_GPU: "1.32.0" })).toBe("1.32.0");
  });

  it("the requirement check finds onnxruntime satisfied by the GPU wheel and a newer chromadb passes", () => {
    const lines = ["onnxruntime>=1.31.1", "chromadb>=1.5.0", "numpy>=2.0"];
    const have = { "onnxruntime-gpu": "1.32.0", chromadb: "1.9.0", numpy: "2.3.0" };
    expect(probes.checkRequirements(lines, have).missing).toEqual([]);
    expect(
      probes.checkRequirements(lines, { ...have, "onnxruntime-gpu": "1.30.0" }).missing,
    ).toEqual(["onnxruntime"]);
    expect(probes.checkRequirements(lines, { chromadb: "1.9.0", numpy: "2.3.0" }).missing).toEqual([
      "onnxruntime",
    ]);
  });

  it("the CUDA 12 and DirectML builds have version lines of their own: the floor of the plain wheel is not held against them", () => {
    const missing = (have: Record<string, string>) =>
      probes.checkRequirements(["onnxruntime>=1.32.0"], have).missing;
    // The newest final releases of both lines on 2026-12-26; no install could lift them to 1.32.0.
    expect(missing({ "onnxruntime-gpu": "1.29.0", "nvidia-cuda-runtime-cu12": "12.9.79" })).toEqual(
      [],
    );
    expect(missing({ "onnxruntime-directml": "1.24.4" })).toEqual([]);
    // An old PyPI build, an old plain wheel and none at all are still missing.
    expect(missing({ "onnxruntime-gpu": "1.29.0" })).toEqual(["onnxruntime"]);
    expect(missing({ onnxruntime: "1.29.0", "nvidia-cuda-runtime-cu12": "12.9.79" })).toEqual([
      "onnxruntime",
    ]);
    expect(missing({ "nvidia-cuda-runtime-cu12": "12.9.79" })).toEqual(["onnxruntime"]);
    const doctor = read("scripts/check-environment.cjs");
    expect(doctor).toContain("probes.heldByOwnLine(pin.name, installed)");
    expect(doctor).toContain("probes.CUDA12_RUNTIME");
  });

  it("a line whose marker does not hold on this PC is skipped, not missing (C3)", () => {
    const aec = 'aec-audio-processing>=1.0.1; python_version < "3.14" and sys_platform == "win32"';
    const on314 = probes.checkRequirements(
      [aec],
      {},
      { platform: "win32", pythonVersion: "3.14.10" },
    );
    expect(on314).toEqual({ missing: [], satisfied: [], skipped: ["aec-audio-processing"] });
    const on313 = probes.checkRequirements(
      [aec],
      {},
      { platform: "win32", pythonVersion: "3.13.1" },
    );
    expect(on313.missing).toEqual(["aec-audio-processing"]);
  });

  it("check-environment asks pip metadata for the alias names and reads the version through them", () => {
    const source = read("scripts/check-environment.cjs");
    expect(source).toContain("probes.distNamesFor(p.name)");
    expect(source).toContain("probes.installedVersionOf(pin.name, installed)");
    expect(source).not.toContain("installed[pin.name]");
  });

  it("the voice stack proves a module with find_spec, so the GPU wheel (same module) passes there too", () => {
    const source = read("scripts/voice-stack.cjs");
    expect(source).toContain("importlib.util.find_spec");
    expect(source).toContain('"onnxruntime"');
    expect(source).not.toMatch(/metadata\.version\(['"]onnxruntime['"]\)/);
  });

  it("setup does not run pip for requirements the venv already satisfies (no CPU wheel beside the GPU one)", () => {
    const source = read("scripts/setup-python.cjs");
    expect(source).toContain("function alreadySatisfied(file)");
    expect(source).toContain(
      'already installed (${countText(options.satisfied.length, "requirement")} met',
    );
    expect(source).toContain("pip not run");
    expect(source).toContain('what: "kernel requirements"');
    expect(source).toContain('what: "capability packages"');
    // the daily newest-release check still installs
    expect(source).toMatch(/const kernelSatisfied = upgradeDue \? null : alreadySatisfied\(req\)/);
    expect(source).toMatch(/const capSatisfied = upgradeDue \? null : alreadySatisfied\(capFile\)/);
    // the GPU wheel that is there says so, with its size
    expect(source).toContain("already installed and the newest, ${installedSizeMb([");
  });
});

describe("C2: the venv is held to the requirement ranges, not to the EXE wheelhouse lock", () => {
  it("a newer compatible release satisfies a >= floor and a range; one outside the ceiling does not", () => {
    const lines = ["httpx>=0.28.1,<1", "uvicorn>=0.40", "ctranslate2>=4.6.0"];
    const have = { httpx: "0.29.0", uvicorn: "0.46.0", ctranslate2: "4.9.1" };
    expect(probes.checkRequirements(lines, have).missing).toEqual([]);
    expect(probes.checkRequirements(lines, { ...have, httpx: "1.0.0" }).missing).toEqual(["httpx"]);
  });

  it("wheelhouseStaged is true only when the Setup EXE's wheelhouse pack is staged", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-wh-"));
    try {
      expect(probes.wheelhouseStaged(dir)).toBe(false);
      mkdirSync(path.join(dir, "resources", "toolchain", "wheelhouse"), { recursive: true });
      expect(probes.wheelhouseStaged(dir)).toBe(false);
      writeFileSync(path.join(dir, "resources", "toolchain", "wheelhouse", "pack.bin"), "x");
      expect(probes.wheelhouseStaged(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the lock comparison runs only where that wheelhouse is staged", () => {
    const source = read("scripts/check-environment.cjs");
    expect(source).toContain("if (win && probes.wheelhouseStaged(root))");
    expect(source).not.toContain("if (win && found) {\n    try {\n      const lock");
  });

  it("the lock is compared with the staged wheel files only: the venv is never asked for the locked names", () => {
    const source = read("scripts/check-environment.cjs");
    expect(source).toContain("probes.wheelhouseMissingWheels(lock, probes.stagedWheelNames(root))");
    expect(source).not.toMatch(/wheelhouseDrift|importlib\.metadata[^\n]*locked/);
    expect(source).not.toContain("the locked wheel is");
    // a missing staged wheel is a warned row (not required), so `npm run setup:python` is never asked to clear it
    const block = source.slice(source.indexOf("probes.wheelhouseMissingWheels"));
    expect(block.slice(0, block.indexOf("catch")).replace(/\s+/g, " ")).toMatch(
      /required: false, warn: true/,
    );
  });
});

describe("C3: a package with no wheel for this Python is one INFO line, never a repeating NOTICE", () => {
  it("setup filters the capability list by marker and the Python version, and says why once", () => {
    const source = read("scripts/setup-python.cjs");
    expect(source).toContain(
      "probes.markerApplies(marker, { platform: process.platform, pythonVersion })",
    );
    expect(source).toContain("no wheel for Python");
    expect(source).toContain("FRIDAY uses pyaec");
    // an older notice of the same package is cleared
    expect(source).toMatch(/noticeCleared\(`package:\$\{pin\.name\}`\);\n\s*\}/);
    // the filtered list is what the import check loops over
    expect(source).toContain("for (const pin of capPins) {");
  });
});

describe("A9: the TensorRT error block and the raw download bar of the semantic-memory model", () => {
  it("the setup probe opens the model on the CPU provider with ONNX Runtime's log kept to errors", () => {
    const source = read("scripts/setup-python.cjs");
    expect(source).toContain("ort.set_default_logger_severity(3)");
    expect(source).toContain("preferred_providers or ['CPUExecutionProvider']");
    expect(source).toContain("os.environ['TQDM_DISABLE'] = '1'");
    // the pins of chroma-model-prefetch.test.ts stay
    expect(source).toContain("DefaultEmbeddingFunction");
  });

  it("the kernel names the CPU provider for the embedding function and keeps ONNX Runtime quiet", () => {
    const source = read("kernel/memory.py");
    expect(source).toContain("def _use_cpu_provider(cls)");
    expect(source).toContain('["CPUExecutionProvider"]');
    expect(source).toContain("set_default_logger_severity(3)");
    expect(source).toContain("_use_cpu_provider(cls)");
  });
});
