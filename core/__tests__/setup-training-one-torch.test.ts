/**
 * One CUDA torch download per PC (owner run, 2026-12-20: the tuning kits pulled a 2 GB CUDA torch twice, once for cp314
 * and once for cp313). Every kit that takes a CUDA torch is on ONE Python minor, and an overlay is held to the torch the
 * brain kit takes for the PC's tag, so the shared wheel folder holds one file that every kit installs. Every PC touch is
 * injected: no network, no uv, no GPU, temp folders only.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
type Step = { label: string; args: string[] };
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  closureTorch: (lockText: string, tag: string) => string;
  heldTorchSpecs: (names: string[], version: string) => string[];
  torchOverlayArgs: (
    uv: string,
    python: string,
    tag: string,
    packages: string[],
    policy?: Record<string, unknown>,
    fresh?: boolean,
    specs?: string[] | null,
  ) => string[];
  main: (
    argv: string[],
    deps: Record<string, unknown>,
  ) => { code: number; results: { env: string; status: string }[] };
};
type Env = {
  name: string;
  python: string;
  gpuTorch?: string;
  indexUrl: string[];
  purpose: string;
};
const real = JSON.parse(readFileSync(path.join(repo, "config", "training-envs.json"), "utf8")) as {
  envs: Env[];
  trainers: { backends: Array<{ id: string; install?: { python: string } }> };
  gpuTorch: Record<string, unknown>;
};
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const GB = 1024 ** 3;
const minor = (v: string) => /^(\d+\.\d+)/.exec(v)?.[1] ?? "";

describe("the kits that take a CUDA torch share one Python minor", () => {
  it("brain (CUDA index), every gpuTorch runtime kit and LLaMA-Factory are on the same minor", () => {
    const cuda = real.envs.filter(
      (e) => e.gpuTorch === "runtime" || /\/whl\/cu\d+$/.test(e.indexUrl[0] ?? ""),
    );
    expect(cuda.map((e) => e.name).sort()).toEqual([
      "friday-train-brain",
      "friday-train-memory",
      "friday-train-voice",
    ]);
    const lf = real.trainers.backends.find((b) => b.id === "llamafactory");
    const minors = new Set([...cuda.map((e) => minor(e.python)), minor(lf!.install!.python)]);
    expect([...minors]).toHaveLength(1);
  });

  it("the brain kit is on a Python minor Unsloth lists for training (3.11 to 3.13) and says why", () => {
    const brain = real.envs.find((e) => e.name === "friday-train-brain") as Env & {
      pythonReason?: string;
    };
    expect(["3.11", "3.12", "3.13"]).toContain(brain.python);
    expect(brain.pythonReason).toMatch(/Unsloth/);
    expect(brain.pythonReason).toMatch(/once/);
  });

  it("the voice kit says what it really does: the Whisper LoRA, on the CPU or the PC's one CUDA torch", () => {
    const voice = real.envs.find((e) => e.name === "friday-train-voice")!;
    expect(voice.gpuTorch).toBe("runtime");
    expect(voice.purpose).toMatch(/Whisper LoRA/);
    expect(voice.purpose).toMatch(/one CUDA torch/);
  });
});

describe("the overlay held to the brain kit's torch", () => {
  it("closureTorch reads the CUDA torch of one tag out of a compiled closure, nothing else", () => {
    const lock = `x==1 \\\n    --hash=sha256:${"a".repeat(64)}\ntorch==2.14.1+cu130 \\\n    --hash=sha256:${"b".repeat(64)}\n`;
    expect(kit.closureTorch(lock, "cu130")).toBe("2.14.1+cu130");
    expect(kit.closureTorch(lock, "cu132")).toBe("");
    expect(kit.closureTorch("torch==2.16.0+cpu \\\n", "cu130")).toBe("");
    expect(kit.closureTorch(lock, "cpu")).toBe("");
  });

  it("heldTorchSpecs pins torch to the public version and leaves its companions to the resolver", () => {
    expect(kit.heldTorchSpecs(["torch", "torchvision"], "2.14.1+cu130")).toEqual([
      "torch==2.14.1",
      "torchvision",
    ]);
    expect(kit.heldTorchSpecs(["torch"], "")).toEqual(["torch"]);
  });

  it("torchOverlayArgs installs the held specs but reinstalls by name", () => {
    const args = kit.torchOverlayArgs(
      "uv",
      "/py",
      "cu130",
      ["torch", "torchvision"],
      real.gpuTorch,
      false,
      ["torch==2.14.1", "torchvision"],
    );
    expect(args).toContain("torch==2.14.1");
    expect(args.filter((a) => a === "--reinstall-package")).toHaveLength(2);
    expect(args[args.indexOf("--reinstall-package") + 1]).toBe("torch");
    expect(args.slice(-2)).toEqual(["torch==2.14.1", "torchvision"]);
    // without specs the names are the requirements, as before
    expect(kit.torchOverlayArgs("uv", "/py", "cu130", ["torch"], real.gpuTorch).at(-1)).toBe(
      "torch",
    );
  });
});

describe("a Windows PC with a card: brain, voice and memory install ONE CUDA torch", () => {
  let tmp = "";
  let root = "";
  let manifestFile = "";
  const card = {
    vendor: "nvidia",
    name: "RTX 2060",
    driver: "621.47",
    computeCap: 7.5,
    vramTotalMb: 6144,
  };
  const NEWEST = "2.16.0";
  const BRAIN = "2.14.1";
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "friday-one-torch-"));
    root = path.join(tmp, "D", "FRIDAY");
    mkdirSync(path.join(tmp, "config", "training-envs"), { recursive: true });
    const mk = (name: string, lockText: string, extra: Record<string, unknown> = {}) => {
      const lock = `config/training-envs/${name}.lock.txt`;
      writeFileSync(path.join(tmp, lock), lockText);
      return {
        name,
        python: "3.13",
        lock,
        lockSha256: sha(lockText),
        sizeBytes: 1,
        indexUrl: [],
        extraIndexUrls: [],
        packages: [],
        ...extra,
      };
    };
    const head = (inputs: string) => `# x\n# Inputs: ${inputs}\n# r\n# i\n`;
    const cpu = (inputs: string) =>
      `${head(inputs)}torch==2.15.0+cpu \\\n    --hash=sha256:${"a".repeat(64)}\ntorchvision==0.29.2+cpu \\\n    --hash=sha256:${"c".repeat(64)}\n`;
    const brainLock = `${head("unsloth torch")}torch==2.14.1+cu126 \\\n    --hash=sha256:${"d".repeat(64)}\n`;
    manifestFile = path.join(tmp, "m.json");
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [
          mk("friday-train-brain", brainLock, {
            indexUrl: ["https://download.pytorch.org/whl/cu126"],
            extraIndexUrls: ["https://pypi.org/simple"],
            requires: { gpu: "nvidia", minDriver: "527.41" },
          }),
          mk("friday-train-voice", cpu("torch jiwer"), { gpuTorch: "runtime" }),
          mk("friday-train-memory", cpu("torch docling"), { gpuTorch: "runtime" }),
        ],
        liteKit: mk(
          "friday-train-lite",
          `${head("jiwer")}x==1 \\\n    --hash=sha256:${"b".repeat(64)}\n`,
        ),
        trainers: { backends: [] },
        gpuTorch: real.gpuTorch,
      }),
    );
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  const run = (brainCompiles = true) => {
    const calls: Step[] = [];
    const logs: string[] = [];
    const inputs: string[] = [];
    kit.main(
      ["--root", root, "--envs", "friday-train-brain,friday-train-voice,friday-train-memory"],
      {
        manifestFile,
        repoRoot: tmp,
        platform: "linux",
        env: {},
        uv: "uv",
        freeBytes: 500 * GB,
        ramGb: 32,
        gpus: [card],
        driverCuda: "13.0",
        findPython: () => ({ path: "/py/python", via: "test" }),
        // The PyTorch index of cu130: the newest torch is NEWEST; a request held to BRAIN resolves to it.
        probe: (args: string[], input = "") => {
          inputs.push(String(input));
          const at = args.indexOf("--index");
          const tag = at >= 0 ? args[at + 1]!.split("/").at(-1)! : "";
          if (tag !== "cu130") return { status: 1, stdout: "" };
          const held = /torch==(\S+)/.exec(String(input));
          return { status: 0, stdout: `torch==${held ? held[1] : NEWEST}+cu130\n` };
        },
        // Only the brain closure compiles (for the PC's tag, as setup does); the other kits use their committed locks.
        compileLock: ({ env }: { env: { name: string; indexUrl?: string[] } }) => {
          if (!brainCompiles || env.name !== "friday-train-brain")
            return { ok: false, reason: "offline" };
          const tag = (env.indexUrl?.[0] ?? "").split("/").at(-1);
          const text = `# compiled\ntorch==${BRAIN}+${tag} \\\n    --hash=sha256:${"e".repeat(64)}\n`;
          return { ok: true, text, sha256: sha(text) };
        },
        exec: (label: string, args: string[]) => {
          calls.push({ label, args });
          if (label.endsWith("venv")) {
            const bin = path.join(args.at(-1)!, "bin");
            mkdirSync(bin, { recursive: true });
            writeFileSync(path.join(bin, "python"), "");
          }
          return { status: 0 };
        },
        log: (m: string) => logs.push(m),
        out: () => {},
        tally: () => true,
        notice: () => {},
        clearNotice: () => {},
        dirBytes: () => 1,
      },
    );
    return { calls, logs, inputs };
  };

  const overlay = (calls: Step[], env: string) =>
    calls.find((c) => c.label === `${env} torch cu130`)?.args ?? [];

  it("voice and memory take the brain kit's torch for the tag, not the newest of the index", () => {
    const { calls, logs } = run();
    for (const env of ["friday-train-voice", "friday-train-memory"]) {
      const args = overlay(calls, env);
      expect(args, env).toContain(`torch==${BRAIN}`);
      expect(args, env).not.toContain("torch");
      const record = JSON.parse(
        readFileSync(path.join(root, "training", "envs", env, "friday-env.json"), "utf8"),
      );
      expect(record.gpuTorch, env).toMatchObject({ tag: "cu130", version: `${BRAIN}+cu130` });
    }
    expect(logs.some((l) => /one CUDA tag for this PC: cu130 .*Python 3\.13\)/.test(l))).toBe(true);
    expect(logs.join("\n")).not.toMatch(/does not resolve/);
  });

  it("with no brain closure the overlays take the newest torch of the tag, as before", () => {
    const { calls } = run(false);
    const args = overlay(calls, "friday-train-voice");
    expect(args.slice(-2)).toEqual(["torch", "torchvision"]);
    expect(args.join(" ")).not.toMatch(/torch==/);
  });
});
