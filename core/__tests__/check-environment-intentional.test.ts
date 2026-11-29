/**
 * Q6: the environment check does not count a planned skip as broken, and the repair runs only the phases that are broken.
 * `check-environment.cjs` has a top-level return and cannot be required, so the rules live in doctor-probes.cjs and the
 * script is pinned by its source. The table prints only what needs a look, and never cuts a word.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");

type Row = Record<string, unknown>;
const row = (over: Row): Row => ({
  name: "x",
  ok: false,
  required: true,
  group: "local-models",
  ...over,
});

describe("an intentional row is never a problem", () => {
  it("is in no bucket of classifyChecks, so it is neither MISSING, NOTICE nor warned", () => {
    const list = [
      row({ name: "core", intentional: true }),
      row({ name: "real" }),
      row({ name: "warn", required: false, warn: true }),
    ];
    const out = probes.classifyChecks(list);
    expect(out.notices.map((c: Row) => c["name"])).toEqual(["real"]);
    expect(out.warned.map((c: Row) => c["name"])).toEqual(["warn"]);
    expect(out.blockers).toEqual([]);
    expect(
      probes.environmentExitCode([row({ intentional: true })], { strict: true, noticesFail: true }),
    ).toBe(0);
  });

  it("isIntentional reads the flag and nothing else", () => {
    expect(probes.isIntentional(row({ intentional: true }))).toBe(true);
    expect(probes.isIntentional(row({}))).toBe(false);
    expect(probes.isIntentional(null)).toBe(false);
  });
});

describe("the repair runs only the broken phases", () => {
  const phases = (rows: Row[], extra = {}) =>
    probes.modelRepair(rows, { supportsPhase: true, ...extra });

  it("maps a broken row to its phase by its phase field or its id", () => {
    expect(probes.repairPhaseOf(row({ phase: "voice-packs" }))).toBe("voice-packs");
    expect(probes.repairPhaseOf(row({ name: "Chat model in Ollama: qwen3.5:4b" }))).toBe(
      "ollama-models",
    );
    expect(probes.repairPhaseOf(row({ noticeId: "llamacpp-runtime" }))).toBe("engines");
    expect(probes.repairPhaseOf(row({ noticeId: "stt-small" }))).toBe("voice-models");
    expect(probes.repairPhaseOf(row({ noticeId: "vad-silero" }))).toBe("voice-packs");
    expect(probes.repairPhaseOf(row({ noticeId: "bge-m3" }))).toBe("local-models");
    expect(probes.repairPhaseOf(row({ noticeId: "something-new" }))).toBe("");
  });

  it("passes the canonical phases in order, once each, and skips an intentional row", () => {
    const out = phases([
      row({ noticeId: "stt-small" }),
      row({ name: "Chat model in Ollama: qwen3.5:4b" }),
      row({ noticeId: "stt-tiny" }),
      row({ noticeId: "friday-core-e4b", intentional: true }),
    ]);
    expect(out.args).toEqual(["--phase", "ollama-models,voice-models"]);
    expect(out.broken).toHaveLength(3);
  });

  it("a broken Python package adds the runtimes phase in front; an unknown row means all phases (no flag)", () => {
    expect(phases([row({ noticeId: "stt-small" })], { pythonBroken: true }).args).toEqual([
      "--phase",
      "runtimes,voice-models",
    ]);
    expect(phases([], { pythonBroken: true }).args).toEqual(["--phase", "runtimes"]);
    expect(phases([row({ noticeId: "something-new" })]).args).toEqual([]);
  });

  it("without --phase support in setup-python.cjs the call has no flag (the whole block, as before)", () => {
    expect(
      probes.modelRepair([row({ noticeId: "stt-small" })], { supportsPhase: false }).args,
    ).toEqual([]);
    expect(probes.setupPythonSupportsPhase('const a = argv.includes("--phase");')).toBe(true);
    expect(probes.setupPythonSupportsPhase("no flags here")).toBe(false);
  });

  it("is wired in the script: the repair uses the probe, never the old unconditional call", () => {
    expect(src).toContain("probes.pythonRepairStep(");
    expect(readFileSync(path.join(root, "scripts/doctor-probes.cjs"), "utf8")).toContain(
      "modelRepair(brokenModels",
    );
    expect(src).toContain("probes.setupPythonSupportsPhase(");
    expect(src).toMatch(
      /c\.group === "local-models" &&\s*!c\.ok &&\s*c\.required &&\s*!probes\.isIntentional\(c\)/,
    );
  });
});

describe("the table prints what needs a look", () => {
  it("--summary prints only the rows that are not PASS or INFO, then one count line", () => {
    expect(src).toContain("FRIDAY_VERBOSE");
    expect(src).toMatch(/environment check: all \$\{checks.length\} components pass/);
    expect(src).toMatch(/needsLook|rowsShown|visible/);
  });

  it("clipWords never cuts a word and a clipped value ends at a word boundary", () => {
    const text = "ctranslate2==4.9.0 from config/wheelhouse.lock.json (the locked wheel is 4.9.0)";
    for (const n of [20, 30, 41, 60]) {
      const out = probes.clipWords(text, n) as string;
      expect(out.length).toBeLessThanOrEqual(n);
      const body = out.replace(/…$/, "");
      expect(text.startsWith(body)).toBe(true);
      expect(text[body.length] === " " || body === text).toBe(true);
    }
  });
});
