/**
 * The opt-in training kit's manifest (config/training-envs.json) against its hash locks
 * (config/training-envs/*.lock.txt): every package is in the lock with hashes, the lock SHA-256 matches, the locks are
 * generated caches of the newest releases that resolve together (no date limit and no age rule), no GPL package is in any
 * env, the one LGPL package is the documented one, and the runtime kernel requirements know nothing about the kit.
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
type Manifest = { version: number; envs: Env[]; liteKit: Env };
const manifest = JSON.parse(read("config/training-envs.json")) as Manifest;
/** The Python minor every kernel package fits when PyPI cannot be read: what scripts/python-fit.cjs answers offline. */
const fitFallback = (
  JSON.parse(read("config/toolchain-versions.json")) as { pythonFallback: string }
).pythonFallback;
const capIds = (
  JSON.parse(read("config/version-caps.json")) as { caps: Array<{ id: string }> }
).caps.map((c) => c.id);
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
      expect(env.python).toMatch(/^3\.\d+$/);
      expect(env.lock).toBe(`config/training-envs/${env.name}.lock.txt`);
      expect(env.sizeBytes).toBeGreaterThan(500_000_000);
      expect(env.lockSha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(readdirSync(path.join(root, "config", "training-envs")).sort()).toEqual(
      [...manifest.envs, manifest.liteKit].map((e) => path.basename(e.lock)).sort(),
    );
  });

  it("locks torch per env: the CUDA 12.6 build for brain, the CPU build for voice and memory", () => {
    expect(byName("friday-train-brain").torch).toMatch(/^\d+\.\d+\.\d+\+cu126$/);
    expect(byName("friday-train-voice").torch).toMatch(/^\d+\.\d+\.\d+\+cpu$/);
    expect(byName("friday-train-memory").torch).toMatch(/^\d+\.\d+\.\d+\+cpu$/);
    for (const env of manifest.envs) {
      const torch = env.packages.find((p) => p.name === "torch");
      expect(torch?.version).toBe(env.torch);
    }
    expect(byName("friday-train-brain").requires).toEqual({
      gpu: "nvidia",
      minComputeCap: 7.5,
      minDriver: JSON.parse(read("config/gpu-driver-floors.json")).nvidia.unusableBelow,
    });
    expect(byName("friday-train-brain").requires?.minDriver).toBe("527.41");
  });

  it("holds the headline packages, each at the version its lock file names", () => {
    const has = (env: string, name: string) => {
      const entry = byName(env).packages.find((p) => p.name === name);
      expect(entry, `${env} ${name}`).toBeTruthy();
      expect(lockEntries(lockText(byName(env))).has(`${name}==${entry?.version}`)).toBe(true);
    };
    for (const name of [
      "unsloth",
      "transformers",
      "trl",
      "datasets",
      "peft",
      "accelerate",
      "bitsandbytes",
      "xformers",
      "triton-windows",
    ]) {
      has("friday-train-brain", name);
    }
    for (const name of ["transformers", "datasets", "jiwer", "ctranslate2", "sherpa-onnx"]) {
      has("friday-train-voice", name);
    }
    for (const name of ["sentence-transformers", "transformers", "docling"]) {
      has("friday-train-memory", name);
    }
  });

  it("is a set of generated caches: no lock date, no upload cutoff and no date limit in any lock", () => {
    expect(Object.keys(manifest)).not.toContain("lockDate");
    expect(Object.keys(manifest)).not.toContain("uploadCutoff");
    for (const env of [...manifest.envs, manifest.liteKit]) {
      const head = lockText(env).split("\n").slice(0, 4).join("\n");
      expect(head).not.toContain("exclude-newer");
    }
  });

  it("names the reason of each cap the brain env keeps (xformers below 0.0.36, torchvision below 0.29.2)", () => {
    const reasons = (
      byName("friday-train-brain") as unknown as { capReasons: Record<string, string> }
    ).capReasons;
    expect(Object.keys(reasons).sort()).toEqual(["torchvision", "xformers"]);
    expect(reasons["xformers"]).toContain("mslk");
    expect(reasons["torchvision"]).toContain("CUDA 12.6");
    const head = lockText(byName("friday-train-brain")).split("\n").slice(0, 3).join("\n");
    expect(head).toContain("xformers<0.0.36");
    expect(head).toContain("torchvision<0.29.2");
  });
});

describe("the Python of the training kit", () => {
  const all = () => [...manifest.envs, manifest.liteKit];

  it("is the minor python-fit answers (its offline answer), unless an env has a machine-checked cap entry", () => {
    for (const env of all()) {
      const held = capIds.includes(`training-python-${env.name}`);
      if (held) expect(env.python, env.name).not.toBe(fitFallback);
      else expect(env.python, env.name).toBe(fitFallback);
    }
  });

  it("is a minor, not a patch: no typed 3.12 and no pinned patch in the manifest", () => {
    for (const env of all()) {
      expect(env.python, env.name).not.toBe("3.12.15");
      expect(env.python, env.name).not.toMatch(/^3\.\d+\.\d+/);
    }
    expect(JSON.stringify(manifest)).not.toMatch(/cp312|3\.12\.15/);
  });

  it("is the Python each lock was compiled for: the header and the uv command carry the same minor", () => {
    for (const env of all()) {
      const head = lockText(env).split("\n").slice(0, 4).join("\n");
      expect(head, env.name).toContain(`CPython ${env.python} `);
      expect(head, env.name).toContain(`--python-version ${env.python} `);
      expect(head, env.name).toContain("--only-binary :all:");
    }
  });

  it("the memory env holds the real scikit-network (0.33.x), not the 2020 fallback uv picks on a Python with no wheel for it", () => {
    const memory = lockEntries(lockText(byName("friday-train-memory")));
    expect([...memory.keys()].filter((k) => k.startsWith("scikit-network=="))).toEqual([
      "scikit-network==0.33.5",
    ]);
  });

  it("every env that is not on the newest fit has its own cap entry with a lift condition", () => {
    const caps = (
      JSON.parse(read("config/version-caps.json")) as {
        caps: Array<{ id: string; lift?: { kind: string } }>;
      }
    ).caps;
    for (const env of all()) {
      if (env.python === fitFallback) continue;
      const entry = caps.find((c) => c.id === `training-python-${env.name}`);
      expect(entry, env.name).toBeTruthy();
      expect(entry?.lift?.kind, env.name).toBeTruthy();
    }
  });
});

describe("the Lite kit", () => {
  const lite = manifest.liteKit;

  it("is a small torch-free env with jiwer, gguf and the CTranslate2 converter, locked like the others", () => {
    expect(lite.name).toBe("friday-train-lite");
    expect(lite.python).toMatch(/^3\.\d+$/);
    expect(lite.lock).toBe("config/training-envs/friday-train-lite.lock.txt");
    expect(lite.sizeBytes).toBeLessThan(500_000_000);
    expect(lite.torch).toBeNull();
    for (const name of ["jiwer", "ctranslate2", "gguf"]) {
      expect(
        lite.packages.find((p) => p.name === name),
        name,
      ).toBeTruthy();
    }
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

  it("has no GPL package and names llama-quantize as external", () => {
    for (const p of lite.packages) {
      expect(p.uploadedAt, p.name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.licenceClass, p.name).not.toBe("gpl");
    }
    expect(JSON.stringify((lite as unknown as { external: unknown }).external)).toContain(
      "llama-quantize",
    );
  });

  it("the policy of the Full kit is data: 6 GB video memory, 60 GB free disk, three envs", () => {
    const policy = (manifest as unknown as { kitPolicy: Record<string, unknown> }).kitPolicy;
    expect(policy).toMatchObject({
      fullKit: ["friday-train-brain", "friday-train-voice", "friday-train-memory"],
      minVramMb: 6000,
      minFreeDiskGb: 60,
      // capability-driven (R10): the CPU envs need memory and disk, no card; LLaMA-Factory has its own floors
      minRamGb: 16,
      cpuEnvMinFreeDiskGb: 25,
      trainerMinVramMb: 12000,
      trainerMinFreeDiskGb: 80,
      switch: "FRIDAY_SETUP_TRAINING",
    });
    for (const name of ["friday-train-voice", "friday-train-memory"]) {
      const env = manifest.envs.find((e) => e.name === name) as unknown as {
        requires: Record<string, unknown>;
      };
      expect(env.requires, name).toEqual({ minRamGb: 16, minFreeDiskGb: 25 });
    }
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

describe("licence classes and isolation (no age rule)", () => {
  it("every package records the PyPI upload date of its base version, as information", () => {
    for (const env of manifest.envs) {
      for (const p of env.packages) {
        expect(p.uploadedAt, `${env.name} ${p.name}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(p.uploadedAt, `${env.name} ${p.name}`).not.toBe("1970-01-01");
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
