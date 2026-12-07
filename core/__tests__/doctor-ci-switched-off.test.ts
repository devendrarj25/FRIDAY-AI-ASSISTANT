/**
 * Replays the hosted `package-windows` job (CI, FRIDAY_PREFETCH=0, engines and models not fetched, uv missing): Doctor must
 * not turn items of a switched-off phase into build blockers, and the packs row must reflect only its own result. A required
 * item of a phase that DID run still fails the run. Fake notices and steps; no network, no real PC. Linux unit tests only.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctorMod = require_(path.join(root, "scripts/doctor.cjs"));
const cats = require_(path.join(root, "scripts/setup-categories.cjs"));
const stack = require_(path.join(root, "scripts/voice-stack.cjs"));

const CI_ENV = { CI: "true", GITHUB_ACTIONS: "true", FRIDAY_PREFETCH: "0" };
const stamps = {
  fresh: () => ({ minutes: 3, by: "setup" }),
  record: () => true,
  clear: () => true,
};
const ok = () => ({ status: 0 });
const steps = [
  { name: "speech, voice and chat models", run: ok, stamp: "models", needsPrefetch: true },
  { name: "voice files load and speak", run: () => ({ status: 1 }), tier: "notice" },
  { name: "packs that ship inside the EXE", run: ok, stamp: "packs" },
];
const logNotices = [
  {
    id: "runtime:ollama-setup",
    kind: "runtime",
    label: "Engine installer: ollama-setup",
    reason: "missing — run node scripts/setup-python.cjs --phase voice-models",
    repair: "node scripts/setup-python.cjs --phase engines",
  },
  { id: "voice:stt-base", kind: "voice", label: "Voice file: stt-base", reason: "missing" },
  { id: "model:faster-whisper-small", kind: "model", label: "faster-whisper-small", reason: "x" },
  {
    id: "training-kit-friday-train-voice",
    kind: "runtime",
    label: "Training kit friday-train-voice",
    reason: "uv was not found",
  },
];
const run = async (env: Record<string, string>, list: object[], over: object[] = steps) => {
  const lines: string[] = [];
  const result = await doctorMod.runDoctor(over, (l: string) => lines.push(l), env, {
    readNotices: () => list,
    platform: "linux",
    stamps,
  });
  return { result, text: lines.join("\n"), flat: lines.join(" ").replace(/\s+/g, " ") };
};

describe("hosted CI with the downloads switched off", () => {
  it("has no blocker and passes: engines, voice, models and the training kit are later items", async () => {
    const { result, text } = await run(CI_ENV, logNotices);
    expect(text).not.toMatch(/DOCTOR FAIL|NOT READY FOR BUILD|blockers? still broken/);
    expect(text).toMatch(/DOCTOR PASS/);
    expect(result.ok).toBe(true);
    expect(result.blockerItems).toEqual([]);
  });

  it("the packs row shows its own verified result, not a model or voice item", async () => {
    const { result } = await run(CI_ENV, logNotices);
    const packs = result.rows.find(
      (r: { name: string }) => r.name === "packs that ship inside the EXE",
    );
    expect(packs.notice).toBeUndefined();
    expect(packs.state).toBe("KEPT");
    expect(packs.what).toMatch(/^verified by /);
  });

  it("the same notices still block when the engine phase was NOT switched off", async () => {
    const { result, text } = await run({}, logNotices.slice(0, 1));
    expect(result.ok).toBe(false);
    expect(text).toContain("NOT READY FOR BUILD");
    expect(text).toContain("Engine installer: ollama-setup");
  });

  it("a required item of a phase that ran still fails the run, even with the prefetch off", async () => {
    const failedPacks = [
      steps[0]!,
      { name: "packs that ship inside the EXE", run: () => ({ status: 1 }), tier: "blocker" },
    ];
    const { result, text } = await run(CI_ENV, logNotices, failedPacks);
    expect(result.ok).toBe(false);
    expect(text).toContain("NOT READY FOR BUILD");
    expect(text).toContain("packs that ship inside the EXE");
    const toolchain = {
      id: "pack:stage-toolchain",
      label: "Packs for the EXE",
      state: "failed",
      stage: 9,
    };
    expect(cats.blocksBuild(toolchain, CI_ENV)).toBe(true);
    expect(cats.blocksBuild({ id: "runtime:python", stage: 4, state: "failed" }, CI_ENV)).toBe(
      true,
    );
  });
});

describe("the engine requirement follows the phase switch", () => {
  const engine = {
    id: "runtime:ollama-setup",
    kind: "runtime",
    label: "Engine installer: ollama-setup",
  };
  it("is required by default and later when FRIDAY_PREFETCH or FRIDAY_PREFETCH_OLLAMA is 0", () => {
    expect(cats.blocksBuild(engine, {})).toBe(true);
    expect(cats.blocksBuild(engine, { FRIDAY_PREFETCH: "0" })).toBe(false);
    expect(cats.blocksBuild(engine, { FRIDAY_PREFETCH_OLLAMA: "0" })).toBe(false);
  });
});

describe("the voice-stack disk rows of a switched-off prefetch", () => {
  it("are INFO (later), not WARN, and record no notice", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ci-off-"));
    try {
      const rows = stack.inventory({ root: dir, env: { ...process.env, ...CI_ENV }, python: "" });
      const disk = rows.filter((r: { layer: string }) => r.layer === "disk");
      expect(disk.some((r: { name: string }) => r.name === "ollama-setup")).toBe(true);
      expect(disk.filter((r: { state: string }) => r.state === "WARN")).toEqual([]);
      expect(
        stack.noticeEntries(rows).filter((n: { id: string }) => /^(runtime|voice):/.test(n.id)),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
