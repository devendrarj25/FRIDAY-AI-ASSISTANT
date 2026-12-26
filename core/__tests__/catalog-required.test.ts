/**
 * The Install Manager calls a row "required" and counts it as a gap when it is missing, so the word must be true: setup,
 * Doctor or the build ask for it themselves, or it comes with Windows or Python. A tool FRIDAY fetches only for a task was
 * called required once (Visual Studio Code, VS Build Tools, the CUDA Toolkit, PyTorch, WebView2) and read as missing on a PC
 * where setup and Doctor had passed.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { catalog } from "../../src/lib/friday/catalog";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const toolkit = JSON.parse(read("config/agent-toolkit.json")) as {
  prefetch: { id: string }[];
  onDemand: { id: string }[];
};
const doctor = read("scripts/check-environment.cjs");
const probes = createRequire(import.meta.url)(path.join(root, "scripts/doctor-probes.cjs"));

/** The Doctor row (or the setup step) that asks for a catalog row whose name differs there. */
const ASKED_BY: Record<string, string> = {
  Python: 'name: "Python"',
  "Node.js LTS": 'name: "Node.js"',
  npm: 'name: "npm"',
  pip: 'name: "pip (in .venv)"',
  "VC++ Redistributable": 'name: "Visual C++ 2015-2022 Redistributable"',
  Ollama: 'name: "Ollama (local models)"',
  "llama.cpp": 'row.id === "llama.cpp"',
};
/** Comes with Windows or Python, so it is never missing beside a working Python. */
const BROUGHT_ALONG = ["SQLite (engine)", "Cron scheduler", "JSON workflow engine"];

describe("what the catalog calls required", () => {
  const packages = ["kernel/requirements.txt", "kernel/requirements-capabilities.txt"]
    .flatMap((file) => read(file).split(/\r?\n/))
    .map((line) => probes.parseRequirement(line)?.name.toLowerCase())
    // Doctor itself says the service works without it (SQLite memory).
    .filter((name) => name && name !== "chromadb");
  const required = catalog.filter((entry) => entry.requirement === "required").map((e) => e.pkg);

  it("is asked for by setup, Doctor or the build, or comes with Windows or Python", () => {
    const unproven = required.filter(
      (pkg) =>
        !toolkit.prefetch.some((row) => row.id === pkg) &&
        !packages.includes(pkg.replace(/ \(.*\)$/, "").toLowerCase()) &&
        !(ASKED_BY[pkg] && doctor.includes(ASKED_BY[pkg]!)) &&
        !BROUGHT_ALONG.includes(pkg) &&
        // The workflow engine reads PyYAML, the driver is setup's own install on an NVIDIA PC (and only there: see
        // `entries()` in installer-engine.ts, which lowers a row this PC cannot use).
        !(pkg === "YAML workflow engine" && packages.includes("pyyaml")) &&
        !(
          pkg === "NVIDIA Driver" && read("scripts/setup-windows.ps1").includes("ensure-gpu-driver")
        ),
    );
    expect(unproven).toEqual([]);
  });

  it("is never something FRIDAY fetches only for a task, and the real basics stay", () => {
    expect(required.filter((pkg) => toolkit.onDemand.some((row) => row.id === pkg))).toEqual([]);
    expect(required).toEqual(
      expect.arrayContaining(["Python", "Node.js LTS", "npm", "Git", "FFmpeg", "FastAPI"]),
    );
    // No row went away with the word.
    for (const pkg of ["Visual Studio Code", "VS Build Tools", "WebView2 Runtime", "Electron"])
      expect(catalog.some((entry) => entry.pkg === pkg)).toBe(true);
  });
});
