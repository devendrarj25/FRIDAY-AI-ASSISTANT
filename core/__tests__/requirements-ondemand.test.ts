/**
 * Dependency placement (owner decision D-10): copyleft and heavy voice runtimes are on demand only, the default PDF and
 * Indic text path is permissive, and the hash-locked wheelhouse still follows kernel/requirements.txt alone.
 * Reads the committed files only; no network, no date, no Windows.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const names = (file: string) =>
  read(file)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => /^[A-Za-z0-9_.-]+/.exec(l)?.[0]?.toLowerCase().replace(/_/g, "-") ?? "");

describe("on-demand and default Python requirements", () => {
  it("keeps PyMuPDF (AGPL) out of every default file", () => {
    for (const file of [
      "kernel/requirements.txt",
      "kernel/requirements-capabilities.txt",
      "kernel/requirements-dev.txt",
      "requirements.txt",
    ]) {
      const have = names(file);
      expect(have, file).not.toContain("pymupdf");
    }
    // sherpa-onnx (Apache-2.0, the Kokoro runtime) is the one voice package the setup installs (D-2), never the core file.
    expect(names("kernel/requirements.txt")).not.toContain("sherpa-onnx");
    expect(names("kernel/requirements-ondemand.txt")).not.toContain("sherpa-onnx");
  });

  it("installs sherpa-onnx with the capability extras, as a floor, with every Windows wheel proven for the toolchain Python", () => {
    const caps = read("kernel/requirements-capabilities.txt");
    expect(caps).toMatch(/^sherpa-onnx>=2\.0\.4$/m);
    expect(names("kernel/requirements-capabilities.txt")).toContain("sherpa-onnx");
    // the setup step that checks the voice runtimes lists the same import, and the voice-runtimes phase installs this file
    const setup = read("scripts/setup-python.cjs");
    expect(setup).toContain('module: "sherpa_onnx", pip: "sherpa-onnx"');
    expect(setup).toContain("requirements-capabilities.txt");
    expect(caps).not.toMatch(/^sherpa-onnx.*python_version/m);
  });

  it("lists PyMuPDF alone as a floor in the on-demand file, with the licence reason and the espeak-ng data note", () => {
    const text = read("kernel/requirements-ondemand.txt");
    expect(text).toMatch(/^pymupdf>=2\.2$/m);
    expect(text).not.toMatch(/^sherpa-onnx/m);
    expect(text).toContain("AGPL-3.0");
    expect(text).toContain("espeak-ng");
    expect(text).toMatch(/never by setup-python, the wheelhouse or NSIS repair/);
    for (const line of text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"))) {
      expect(line, `${line} must declare a minimum with >=`).toContain(">=");
    }
  });

  it("makes pdfplumber with pypdfium2 the default PDF path and adds the wake and Indic text packages", () => {
    const caps = read("kernel/requirements-capabilities.txt");
    for (const pin of [
      /^pdfplumber>=0\.11\.11$/m,
      /^pypdfium2>=5\.15\.2$/m,
      /^pymicro-wakeword>=2\.5\.0$/m,
      /^indic-transliteration>=2\.3\.\d+,<2\.4$/m,
      /^indic-num2words>=1\.3\.2\s+# import: num_to_words$/m,
    ]) {
      expect(caps).toMatch(pin);
    }
    // Recorded Python 3.14 wheel gaps: a marker or a rejection, never a failing default install.
    expect(caps).toMatch(/^aec-audio-processing>=[\d.]+; python_version < "3\.14"/m);
    for (const gap of ["kokoro-onnx", "PyAudio"]) expect(caps).toContain(gap);
    expect(names("kernel/requirements-capabilities.txt")).not.toContain("pyaudio");
    expect(names("kernel/requirements-capabilities.txt")).not.toContain("jiwer");
  });

  it("leaves the hash-locked wheelhouse on kernel/requirements.txt alone", () => {
    const lock = JSON.parse(read("config/wheelhouse.lock.json")) as {
      requirements: string;
      wheels: Array<{ name: string; sha256: string }>;
    };
    expect(lock.requirements).toBe("kernel/requirements.txt");
    const locked = new Set(lock.wheels.map((w) => w.name));
    for (const name of ["pymupdf", "sherpa-onnx", "pdfplumber", "pymicro-wakeword"]) {
      expect(locked.has(name), name).toBe(false);
    }
    for (const w of lock.wheels) expect(w.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
