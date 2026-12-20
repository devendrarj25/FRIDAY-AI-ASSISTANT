/**
 * The packaged self-check of the build runs kernel/stt.py --self-test with the bundled embeddable Python, which carries no
 * speech packages by design, so it answers "not run". The installed app runs the ear with the runtime venv of this PC, so
 * the build checks that one too (on CUDA when setup proved speech on the card). Its result is a notice in the line, never
 * a stop. Injected runner, temp folders only.
 */
import { afterEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const pipeline = require(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  runPackagedSelfCheck: (input: Record<string, unknown>) => string;
};

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

type Probe = { name: string; command?: string[]; env?: Record<string, string>; expect?: string };

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-stt-venv-"));
  dirs.push(root);
  const unpack = path.join(root, "win-unpacked");
  const body = Buffer.from("pack-bytes");
  const sha = crypto.createHash("sha256").update(body).digest("hex");
  const manifest = {
    budgetBytes: 1000,
    packs: ["python-embed", "whisper-cpp"].map((id) => ({
      id,
      tier: "bundled",
      sha256: sha,
      bytes: body.length,
      license: "MIT",
    })),
  };
  for (const rel of [
    "resources/toolchain/python-embed/pack.bin",
    "resources/speech/whisper-cpp/pack.bin",
    "resources/app.asar.unpacked/electron/friday-mcp.cjs",
  ]) {
    const file = path.join(unpack, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  const stt = path.join(unpack, "resources/kernel/stt.py");
  fs.mkdirSync(path.dirname(stt), { recursive: true });
  fs.writeFileSync(stt, "");
  const venv = path.join(root, "runtime", "Scripts", "python.exe");
  fs.mkdirSync(path.dirname(venv), { recursive: true });
  fs.writeFileSync(venv, "");
  // The FRIDAY folder of this PC: setup's speech weights live in <dataRoot>/cache/stt/<size>.
  const dataRoot = path.join(root, "friday-data");
  const placeModel = (size: string) => {
    const dir = path.join(dataRoot, "cache", "stt", size);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ["config.json", "model.bin"]) fs.writeFileSync(path.join(dir, name), "w");
    return dir;
  };
  const small = placeModel("small");
  const run = (
    runtime: { status: number; stdout: string } | null,
    extra: Record<string, unknown> = {},
  ) => {
    const probes: Probe[] = [];
    const detail = pipeline.runPackagedSelfCheck({
      platform: "win32",
      unpackDir: unpack,
      root,
      manifest,
      workDir: path.join(root, `work-${Math.random().toString(36).slice(2)}`),
      venvPython: venv,
      sttCuda: false,
      dataRoot,
      sttPlan: "small",
      extract: (_pack: string, dest: string) => {
        if (dest.endsWith("python")) fs.writeFileSync(path.join(dest, "python.exe"), "");
        else fs.writeFileSync(path.join(dest, "whisper-cli.exe"), "");
      },
      runner: (probe: Probe) => {
        probes.push(probe);
        if (probe.name === "stt-self-test")
          return {
            status: 0,
            stdout: '{"ok": true, "skipped": true, "reason": "faster-whisper is not installed"}',
          };
        if (probe.name === "stt-self-test-runtime") return runtime;
        return { status: 0, stdout: probe.expect || "ok" };
      },
      ...extra,
    });
    return { detail, probes };
  };
  return { run, stt, venv, dataRoot, placeModel, small };
}

describe("the build checks the speech ear with the Python the app uses", () => {
  it("a runtime venv is checked second, with FRIDAY_STT_CUDA=1 when setup proved speech on the card", () => {
    const f = fixture();
    const { detail, probes } = f.run(
      { status: 0, stdout: '{"ok": true, "skipped": false}' },
      { sttCuda: true },
    );
    const second = probes.find((p) => p.name === "stt-self-test-runtime");
    expect(second?.command).toEqual([f.venv, f.stt, "--self-test"]);
    expect(second?.env?.["FRIDAY_STT_CUDA"]).toBe("1");
    expect(detail).toContain(
      "stt-self-test not run (faster-whisper is not installed): the bundled Python carries no speech packages (the app uses <root>\\runtime); checked with the runtime venv on CUDA: ok",
    );
  });

  it("a runtime venv that fails is a NOTICE with its cause, and the build goes on", () => {
    const f = fixture();
    const { detail, probes } = f.run({
      status: 1,
      stdout: "Traceback (most recent call last):\nOSError: cudnn64_9.dll could not be loaded",
    });
    expect(
      probes.find((p) => p.name === "stt-self-test-runtime")?.env?.["FRIDAY_STT_CUDA"],
    ).toBeUndefined();
    expect(detail).toMatch(
      /checked with the runtime venv: failed \(1\): .*cudnn64_9\.dll could not be loaded/,
    );
    expect(detail).toContain("NOTICE checked with the runtime venv");
  });

  it("no runtime venv on this PC keeps the embed line and says so; nothing else runs", () => {
    const f = fixture();
    const { detail, probes } = f.run(null, { venvPython: "" });
    expect(probes.some((p) => p.name === "stt-self-test-runtime")).toBe(false);
    expect(detail).toContain("stt-self-test not run (faster-whisper is not installed)");
    expect(detail).toContain("no runtime venv on this PC to check it with");
  });

  it("a skip of the runtime check names its own cause", () => {
    const f = fixture();
    const { detail } = f.run({
      status: 0,
      stdout: '{"ok": true, "skipped": true, "reason": "no model"}',
    });
    expect(detail).toContain("checked with the runtime venv: not run (no model)");
  });

  it("the check opens the model folder setup placed, with FRIDAY_ROOT, the size and its path", () => {
    const f = fixture();
    const { detail, probes } = f.run({ status: 0, stdout: '{"ok": true, "skipped": false}' });
    const env = probes.find((p) => p.name === "stt-self-test-runtime")?.env || {};
    expect(env["FRIDAY_ROOT"]).toBe(f.dataRoot);
    expect(env["FRIDAY_STT_MODEL"]).toBe("small");
    expect(env["FRIDAY_STT_MODEL_PATH"]).toBe(f.small);
    expect(detail).toContain("checked with the runtime venv: ok (small)");
  });

  it("the size setup's GPU speech proof was planned for is the one checked (large-v3-turbo on a card)", () => {
    const f = fixture();
    const turbo = f.placeModel("large-v3-turbo");
    const record = path.join(f.dataRoot, "runtime", "gpu-smoke.json");
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(
      record,
      JSON.stringify({
        proof: { ok: true, level: "model", size: "large-v3-turbo", plannedSize: "large-v3-turbo" },
      }),
    );
    const { detail, probes } = f.run(
      { status: 0, stdout: '{"ok": true, "skipped": false}' },
      { sttPlan: undefined, sttCuda: undefined },
    );
    const env = probes.find((p) => p.name === "stt-self-test-runtime")?.env || {};
    expect(env["FRIDAY_STT_MODEL"]).toBe("large-v3-turbo");
    expect(env["FRIDAY_STT_MODEL_PATH"]).toBe(turbo);
    expect(env["FRIDAY_STT_CUDA"]).toBe("1");
    expect(detail).toContain("checked with the runtime venv on CUDA: ok (large-v3-turbo)");
  });

  it("a planned size that is not on disk opens the nearest size that is, as setup's probe does", () => {
    const f = fixture();
    const { probes } = f.run(
      { status: 0, stdout: '{"ok": true, "skipped": false}' },
      { sttPlan: "large-v3-turbo" },
    );
    const env = probes.find((p) => p.name === "stt-self-test-runtime")?.env || {};
    expect(env["FRIDAY_STT_MODEL"]).toBe("small");
    expect(env["FRIDAY_STT_MODEL_PATH"]).toBe(f.small);
  });

  it("no speech model on disk says so plainly and runs nothing (no raw hub error)", () => {
    const f = fixture();
    fs.rmSync(path.join(f.dataRoot, "cache"), { recursive: true, force: true });
    const { detail, probes } = f.run({
      status: 0,
      stdout:
        '{"ok": true, "skipped": true, "reason": "model-missing: Cannot find an appropriate cached snapshot folder"}',
    });
    expect(probes.some((p) => p.name === "stt-self-test-runtime")).toBe(false);
    expect(detail).toContain(
      "checked with the runtime venv: not run (no speech model is on disk in <root>\\cache\\stt; npm run setup fetches it)",
    );
    expect(detail).not.toContain("cached snapshot folder");
  });
});
