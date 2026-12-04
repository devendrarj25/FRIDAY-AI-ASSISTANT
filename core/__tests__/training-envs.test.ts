/**
 * The opt-in training kit's manifest (config/training-envs.json) against its hash locks
 * (config/training-envs/*.lock.txt): every package is in the lock with hashes, the lock SHA-256 matches, every package
 * is at least 7 days old at the LOCK date written in the manifest (never today's date), no GPL package is in any env,
 * the one LGPL package is the documented one, and the runtime kernel requirements know nothing about the kit.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

type Pkg = {
  name: string;
  version: string;
  licence: string;
  licenceClass: string;
  uploadedAt: string;
};
type Env = {
  name: string;
  python: string;
  lock: string;
  lockSha256: string;
  torch: string;
  sizeBytes: number;
  indexUrl: string[];
  extraIndexUrls: string[];
  requires?: { gpu: string; minComputeCap: number; minDriver: string };
  packages: Pkg[];
};
type Manifest = { version: number; lockDate: string; envs: Env[]; liteKit: Env };
const manifest = JSON.parse(read("config/training-envs.json")) as Manifest;
const byName = (name: string) => manifest.envs.find((e) => e.name === name) as Env;

/** name==version -> hash count, from a pip hash-lock file (comment lines ignored). */
function lockEntries(text: string): Map<string, number> {
  const out = new Map<string, number>();
  let key = "";
  for (const raw of text.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_.-]+)==(\S+) \\$/.exec(raw);
    if (m) {
      key = `${(m[1] as string).toLowerCase().replace(/_/g, "-")}==${m[2]}`;
      out.set(key, 0);
    } else if (key && /^\s+--hash=sha256:[0-9a-f]{64}( \\)?$/.test(raw)) {
      out.set(key, (out.get(key) as number) + 1);
    }
  }
  return out;
}

const lockText = (env: Env) => read(env.lock);
const sha256Lf = (text: string) =>
  createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");

describe("training envs manifest", () => {
  it("lists the three environments with the pinned Python and a lock path each", () => {
    expect(manifest.version).toBe(1);
    expect(manifest.envs.map((e) => e.name)).toEqual([
      "friday-train-brain",
      "friday-train-voice",
      "friday-train-memory",
    ]);
    for (const env of manifest.envs) {
      expect(env.python).toBe("3.12.15");
      expect(env.lock).toBe(`config/training-envs/${env.name}.lock.txt`);
      expect(env.sizeBytes).toBeGreaterThan(500_000_000);
      expect(env.lockSha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(readdirSync(path.join(root, "config", "training-envs")).sort()).toEqual(
      [...manifest.envs, manifest.liteKit].map((e) => path.basename(e.lock)).sort(),
    );
  });

  it("pins torch per env: CUDA 12.6 for brain, CPU for voice and memory", () => {
    expect(byName("friday-train-brain").torch).toBe("2.14.1+cu126");
    expect(byName("friday-train-voice").torch).toBe("2.14.1+cpu");
    expect(byName("friday-train-memory").torch).toBe("2.14.1+cpu");
    for (const env of manifest.envs) {
      const torch = env.packages.find((p) => p.name === "torch");
      expect(torch?.version).toBe(env.torch);
    }
    expect(byName("friday-train-brain").requires).toEqual({
      gpu: "nvidia",
      minComputeCap: 7.5,
      minDriver: "525.60",
    });
  });

  it("pins the owner's headline versions", () => {
    const has = (env: string, name: string, version: string) =>
      expect(byName(env).packages.find((p) => p.name === name)?.version).toBe(version);
    has("friday-train-brain", "unsloth", "2026.11.9");
    has("friday-train-brain", "transformers", "5.17.0");
    has("friday-train-brain", "trl", "1.15.0");
    has("friday-train-brain", "datasets", "4.8.5");
    has("friday-train-brain", "peft", "0.22.0");
    has("friday-train-brain", "accelerate", "1.16.0");
    has("friday-train-brain", "bitsandbytes", "0.50.2");
    has("friday-train-brain", "xformers", "0.0.35");
    has("friday-train-brain", "triton-windows", "3.9.0.post30");
    has("friday-train-voice", "transformers", "5.24.0");
    has("friday-train-voice", "datasets", "5.2.0");
    has("friday-train-voice", "jiwer", "4.0.0");
    has("friday-train-voice", "ctranslate2", "4.9.1");
    has("friday-train-voice", "sherpa-onnx", "2.0.3");
    has("friday-train-memory", "sentence-transformers", "6.3.0");
    has("friday-train-memory", "transformers", "5.24.0");
    has("friday-train-memory", "docling", "2.151.1");
  });
});

describe("the Lite kit", () => {
  const lite = manifest.liteKit;

  it("is a small torch-free env with jiwer, gguf and the CTranslate2 converter, locked like the others", () => {
    expect(lite.name).toBe("friday-train-lite");
    expect(lite.python).toBe("3.12.15");
    expect(lite.lock).toBe("config/training-envs/friday-train-lite.lock.txt");
    expect(lite.sizeBytes).toBeLessThan(500_000_000);
    expect(lite.torch).toBeNull();
    const has = (name: string, version: string) =>
      expect(lite.packages.find((p) => p.name === name)?.version).toBe(version);
    has("jiwer", "4.0.0");
    has("ctranslate2", "4.9.1");
    has("gguf", "0.19.0");
    expect(lite.packages.some((p) => /^(torch|transformers|nvidia-)/.test(p.name))).toBe(false);
    const text = lockText(lite);
    expect(sha256Lf(text)).toBe(lite.lockSha256);
    const entries = lockEntries(text);
    expect([...entries.keys()].sort()).toEqual(
      lite.packages.map((p) => `${p.name}==${p.version}`).sort(),
    );
    for (const [pin, hashes] of entries) expect(hashes, pin).toBeGreaterThan(0);
    expect(text).toContain("--python-platform windows");
    expect(text).not.toMatch(/[A-Za-z]:\\|\/home\/|\/tmp\//);
  });

  it("is at least 7 days old at the lock date, has no GPL package and names llama-quantize as external", () => {
    const cutoff = Date.parse(manifest.lockDate) - 7 * 86_400_000;
    for (const p of lite.packages) {
      expect(Date.parse(p.uploadedAt), p.name).toBeLessThanOrEqual(cutoff);
      expect(p.licenceClass, p.name).not.toBe("gpl");
    }
    expect(JSON.stringify((lite as unknown as { external: unknown }).external)).toContain(
      "llama-quantize",
    );
  });

  it("the policy of the Full kit is data: 6 GB video memory, 60 GB free disk, three envs", () => {
    const policy = (manifest as unknown as { kitPolicy: Record<string, unknown> }).kitPolicy;
    expect(policy).toEqual({
      fullKit: ["friday-train-brain", "friday-train-voice", "friday-train-memory"],
      minVramMb: 6000,
      minFreeDiskGb: 60,
      switch: "FRIDAY_SETUP_TRAINING",
    });
  });
});

describe("manifest against the locks", () => {
  for (const env of manifest.envs) {
    it(`${env.name}: the lock hashes to the manifest value and holds every package with hashes`, () => {
      const text = lockText(env);
      expect(sha256Lf(text)).toBe(env.lockSha256);
      const entries = lockEntries(text);
      const wanted = env.packages.map((p) => `${p.name}==${p.version}`).sort();
      expect([...entries.keys()].sort()).toEqual(wanted);
      for (const [pin, hashes] of entries) expect(hashes, pin).toBeGreaterThan(0);
    });
  }

  it("the brain lock avoids the placeholder mslk package (xformers 0.0.35)", () => {
    const brain = lockEntries(lockText(byName("friday-train-brain")));
    expect([...brain.keys()].some((k) => k.startsWith("mslk=="))).toBe(false);
    expect(brain.has("xformers==0.0.35")).toBe(true);
  });

  it("every lock is a Windows lock and carries no local path", () => {
    for (const env of manifest.envs) {
      const text = lockText(env);
      expect(text).toContain("--python-platform windows");
      expect(text).not.toMatch(/[A-Za-z]:\\|\/home\/|\/tmp\//);
    }
  });
});

describe("7-day rule, licence classes and isolation", () => {
  it("every package is at least 7 days old at the manifest lock date", () => {
    const limit = Date.parse(manifest.lockDate) - 7 * 86_400_000;
    expect(Number.isFinite(limit)).toBe(true);
    for (const env of manifest.envs) {
      for (const p of env.packages) {
        expect(p.uploadedAt, `${env.name} ${p.name}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(
          Date.parse(p.uploadedAt),
          `${env.name} ${p.name} ${p.uploadedAt}`,
        ).toBeLessThanOrEqual(limit);
      }
    }
  });

  it("no GPL package; LGPL only for unsloth-zoo in the optional brain env; classes are known", () => {
    const known = new Set(["permissive", "weak-copyleft", "custom", "lgpl"]);
    for (const env of manifest.envs) {
      for (const p of env.packages) {
        expect(known.has(p.licenceClass), `${p.name} ${p.licenceClass}`).toBe(true);
        expect(p.licence.length).toBeGreaterThan(0);
        expect(/(^|[^L])GPL/.test(p.licence), `${p.name} ${p.licence}`).toBe(false);
        if (p.licenceClass === "lgpl") {
          expect(`${env.name}:${p.name}`).toBe("friday-train-brain:unsloth-zoo");
        }
      }
    }
    for (const name of ["friday-train-voice", "friday-train-memory"]) {
      expect(byName(name).packages.some((p) => p.licenceClass === "lgpl")).toBe(false);
    }
  });

  it("mergekit and Argilla are in none of the envs, and the heavy Linux-only tools stay out", () => {
    const banned = [
      "mergekit",
      "argilla",
      "vllm",
      "vosk",
      "piper-tts",
      "kokoro-onnx",
      "silero-vad",
      "dvc",
    ];
    for (const env of manifest.envs) {
      const names = new Set(env.packages.map((p) => p.name));
      for (const b of banned) expect(names.has(b), `${env.name} ${b}`).toBe(false);
    }
  });

  it("the voice and memory envs use the CPU torch index and the brain env the cu126 index", () => {
    expect(byName("friday-train-brain").indexUrl).toEqual([
      "https://download.pytorch.org/whl/cu126",
    ]);
    expect(byName("friday-train-voice").extraIndexUrls).toEqual([
      "https://download.pytorch.org/whl/cpu",
    ]);
    expect(byName("friday-train-memory").extraIndexUrls).toEqual([
      "https://download.pytorch.org/whl/cpu",
    ]);
  });

  it("the runtime kernel requirements know nothing about the training kit", () => {
    const trainingOnly = [
      "unsloth",
      "trl",
      "bitsandbytes",
      "peft",
      "sentence-transformers",
      "docling",
      "mlflow",
      "ragas",
      "jiwer",
      "ctranslate2",
    ];
    for (const file of [
      "kernel/requirements.txt",
      "kernel/requirements-dev.txt",
      "kernel/requirements-capabilities.txt",
    ]) {
      const names = read(file)
        .split(/\r?\n/)
        .filter((l) => l.trim() && !l.trim().startsWith("#"))
        .map((l) => /^[A-Za-z0-9_.-]+/.exec(l.trim())?.[0]?.toLowerCase().replace(/_/g, "-") ?? "");
      for (const t of trainingOnly) expect(names, `${file} ${t}`).not.toContain(t);
      expect(names, file).not.toContain("torch");
    }
  });

  it("package.json starts the kit with one script", () => {
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> })
      .scripts;
    expect(scripts["setup:training"]).toBe("node scripts/setup-training.cjs");
  });
});
