/**
 * The training kit on a PC with an NVIDIA card (owner run, 2026-12-06): CUDA torch for the envs whose lock holds the CPU
 * build and for LLaMA-Factory, the local Python before any network call, the quiet uv runs with their cache on the FRIDAY
 * drive, one plan table and one tally for every env, and one closing row for a small download. Every PC touch is injected:
 * no network, no uv, no GPU, temp folders only.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
type Policy = Record<string, unknown>;
type Pick = { tag?: string; version?: string; none?: boolean; reason?: string };
type Step = { label: string; args: string[]; opts?: { env?: Record<string, string> } | undefined };
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  parseDriverCuda: (text: string) => string;
  cudaFromDriver: (driver: string, table?: string[][]) => string;
  cudaNumber: (text: string) => number;
  gpuTagCandidates: (o: {
    cuda: string;
    cap: number;
    available?: string[];
    policy?: Policy;
  }) => string[];
  probeTorchTag: (o: Record<string, unknown>) => { ok: boolean; version?: string };
  resolveTorchTag: (ctx: Record<string, unknown>, minor: string, packages: string[]) => Pick;
  torchPackagesOf: (lock: string, names?: string[]) => string[];
  torchOverlayArgs: (
    uv: string,
    python: string,
    tag: string,
    packages: string[],
    policy?: Policy,
    fresh?: boolean,
  ) => string[];
  torchCard: (gpus: unknown[]) => unknown;
  gpuTorchPolicy: (m: unknown) => Policy;
  resolveMissingPythons: (
    root: string,
    minors: string[],
    deps: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  main: (
    argv: string[],
    deps: Record<string, unknown>,
  ) => {
    code: number;
    rows: { env: string; status: string; reason: string }[];
    results: { env: string; status: string }[];
  };
};
const real = JSON.parse(readFileSync(path.join(repo, "config", "training-envs.json"), "utf8"));
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const GB = 1024 ** 3;

describe("which CUDA torch a card gets", () => {
  it("reads the CUDA version nvidia-smi prints, else a driver table (never a pinned torch version)", () => {
    expect(
      kit.parseDriverCuda("| NVIDIA-SMI 610.12  Driver Version: 610.12  CUDA Version: 13.2 |"),
    ).toBe("13.2");
    expect(kit.parseDriverCuda("no card")).toBe("");
    expect(kit.cudaFromDriver("610.12")).toBe("13.0");
    expect(kit.cudaFromDriver("572.1")).toBe("12.8");
    expect(kit.cudaFromDriver("527.41")).toBe("");
    expect(kit.cudaNumber("13.2")).toBe(132);
    expect(kit.cudaNumber("cu126")).toBe(126);
  });

  it("tries the newest tag the driver covers first, from the index listing of the run or the manifest list", () => {
    const policy = kit.gpuTorchPolicy(real);
    expect(kit.gpuTagCandidates({ cuda: "13.2", cap: 7.5, policy })).toEqual([
      "cu132",
      "cu130",
      "cu129",
      "cu128",
    ]);
    expect(
      kit.gpuTagCandidates({
        cuda: "13.2",
        cap: 7.5,
        policy,
        available: ["cu130", "cu136", "cu90"],
      }),
    ).toEqual(["cu130"]);
    expect(kit.gpuTagCandidates({ cuda: "", cap: 7.5, policy })).toEqual([]);
  });

  it("keeps Blackwell on cu128 or newer and a card below capability 7.5 on cu126 (the last builds with kernels for it)", () => {
    const policy = kit.gpuTorchPolicy(real);
    expect(kit.gpuTagCandidates({ cuda: "12.6", cap: 12, policy })).toEqual([]);
    expect(kit.gpuTagCandidates({ cuda: "13.0", cap: 12, policy }).at(-1)).toBe("cu128");
    expect(kit.gpuTagCandidates({ cuda: "13.2", cap: 6.1, policy })[0]).toBe("cu126");
  });

  it("asks the index with uv pip compile (no install) and needs the tag's own build in the answer", () => {
    const seen: { args: string[]; input: string }[] = [];
    const run =
      (tag: string, stdout: string, status = 0) =>
      (args: string[], input: string) => {
        seen.push({ args, input });
        return { status, stdout: stdout.replace("TAG", tag) };
      };
    const policy = kit.gpuTorchPolicy(real);
    const base = { uv: "uv", minor: "3.14", platform: "win32", policy };
    const good = kit.probeTorchTag({
      ...base,
      tag: "cu132",
      packages: ["torch", "torchvision"],
      run: run("cu132", "torch==2.15.0+TAG\ntorchvision==0.29.2+TAG\n"),
    });
    expect(good).toEqual({ ok: true, version: "2.15.0+cu132" });
    const args = seen[0]!.args.join(" ");
    expect(args).toContain(
      "pip compile --no-config --quiet --python-version 3.14 --python-platform windows",
    );
    expect(args).toContain(
      "--index https://download.pytorch.org/whl/cu132 --default-index https://pypi.org/simple",
    );
    expect(seen[0]!.input).toBe("torch\ntorchvision\n");
    // PyPI's CPU build (no +tag) or a failed resolve is not a CUDA build
    expect(
      kit.probeTorchTag({
        ...base,
        tag: "cu126",
        packages: ["torch"],
        run: run("cu126", "torch==2.15.0\n"),
      }),
    ).toEqual({ ok: false });
    expect(
      kit.probeTorchTag({ ...base, tag: "cu126", packages: ["torch"], run: run("cu126", "", 1) }),
    ).toEqual({ ok: false });
  });

  it("falls to the next tag when the newest has no wheel for this Python, and reports it when none has", () => {
    const policy = kit.gpuTorchPolicy(real);
    const card = { vendor: "nvidia", driver: "610.12", computeCap: 7.5 };
    const tried: string[] = [];
    const only = (ok: string) => (args: string[]) => {
      const tag = args[args.indexOf("--index") + 1]!.split("/").at(-1)!;
      tried.push(tag);
      return { status: tag === ok ? 0 : 1, stdout: tag === ok ? `torch==2.14.1+${tag}\n` : "" };
    };
    const ctx = (run: unknown, extra = {}) => ({
      card,
      policy,
      uv: "uv",
      platform: "win32",
      run,
      driverCuda: "13.2",
      ...extra,
    });
    expect(kit.resolveTorchTag(ctx(only("cu130")), "3.14", ["torch"])).toEqual({
      tag: "cu130",
      version: "2.14.1+cu130",
    });
    expect(tried).toEqual(["cu132", "cu130"]);
    expect(kit.resolveTorchTag(ctx(only("cu999")), "3.14", ["torch"]).reason).toMatch(
      /no CUDA torch wheel/,
    );
    expect(kit.resolveTorchTag(ctx(only("cu130"), { card: null }), "3.14", ["torch"])).toEqual({
      none: true,
    });
  });

  it("recognises the torch family of a lock and builds the overlay command (reinstall only those)", () => {
    const lock =
      "torch==2.15.0+cpu \\\n    --hash=sha256:aa\ntorchvision==0.29.2+cpu \\\n    --hash=sha256:bb\n";
    expect(kit.torchPackagesOf(lock)).toEqual(["torch", "torchvision"]);
    expect(kit.torchPackagesOf("torchao==0.18.0 \\\n")).toEqual([]);
    const args = kit.torchOverlayArgs("uv", "/e/bin/python", "cu132", ["torch", "torchvision"]);
    expect(args.join(" ")).toContain("--reinstall-package torch --reinstall-package torchvision");
    expect(args.join(" ")).toContain("--index https://download.pytorch.org/whl/cu132");
    expect(args).toContain("--quiet");
    expect(args).not.toContain("--require-hashes");
    expect(args.slice(-2)).toEqual(["torch", "torchvision"]);
    expect(kit.torchOverlayArgs("uv", "p", "cu132", ["torch"], undefined, true)).not.toContain(
      "--reinstall-package",
    );
  });
});

describe("a Windows PC with a GPU: the whole run", () => {
  let tmp = "";
  let root = "";
  let manifestFile = "";
  const lf = real.trainers.backends.find((b: { id: string }) => b.id === "llamafactory");
  const card = {
    vendor: "nvidia",
    name: "RTX 2060",
    driver: "610.12",
    computeCap: 7.5,
    // LLaMA-Factory needs 12 GB of video memory (its `requires`); this PC has a card that can run it.
    vramTotalMb: 16384,
  };
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "friday-gpu-"));
    root = path.join(tmp, "D", "FRIDAY");
    mkdirSync(path.join(tmp, "config", "training-envs"), { recursive: true });
    const mk = (name: string, lockText: string, extra: Record<string, unknown> = {}) => {
      const lock = `config/training-envs/${name}.lock.txt`;
      writeFileSync(path.join(tmp, lock), lockText);
      return {
        name,
        python: "3.14",
        lock,
        lockSha256: sha(lockText),
        sizeBytes: 1,
        indexUrl: [],
        extraIndexUrls: [],
        packages: [],
        ...extra,
      };
    };
    const cpu = "torch==2.15.0+cpu \\\n    --hash=sha256:" + "a".repeat(64) + "\n";
    const plain = "x==1 \\\n    --hash=sha256:" + "b".repeat(64) + "\n";
    manifestFile = path.join(tmp, "m.json");
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [
          mk("friday-train-brain", plain, { requires: { gpu: "nvidia", minDriver: "527.41" } }),
          mk("friday-train-voice", cpu, { gpuTorch: "runtime" }),
        ],
        liteKit: mk("friday-train-lite", plain),
        trainers: { backends: [lf] },
        gpuTorch: real.gpuTorch,
      }),
    );
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  const run = (
    over: Record<string, unknown> = {},
    argv: string[] = [],
    probeOk: (tag: string) => boolean = (tag) => tag === "cu132",
  ) => {
    const calls: Step[] = [];
    const logs: string[] = [];
    const notices: { id: string }[] = [];
    const tallies: { counts: Record<string, number>; skipped: { item: string }[] }[] = [];
    const result = kit.main(["--root", root, ...argv], {
      manifestFile,
      repoRoot: tmp,
      platform: "linux",
      env: {},
      uv: "uv",
      freeBytes: 500 * GB,
      ramGb: 32,
      gpus: [card],
      driverCuda: "13.2",
      findPython: () => ({ path: "/py/python", via: "test" }),
      probe: (args: string[]) => {
        const tag = args[args.indexOf("--index") + 1]!.split("/").at(-1)!;
        return {
          status: probeOk(tag) ? 0 : 1,
          stdout: probeOk(tag) ? `torch==2.15.0+${tag}\n` : "",
        };
      },
      exec: (label: string, args: string[], opts?: Step["opts"]) => {
        calls.push({ label, args, opts });
        if (label.endsWith("llamafactory") && args.includes("install")) {
          const bin = path.join(root, "training", "envs", "friday-train-llamafactory", "bin");
          mkdirSync(bin, { recursive: true });
          writeFileSync(path.join(bin, "llamafactory-cli"), "");
          writeFileSync(path.join(bin, "python"), "");
        }
        if (label.endsWith("venv")) {
          const bin = path.join(args.at(-1)!, "bin");
          mkdirSync(bin, { recursive: true });
          writeFileSync(path.join(bin, "python"), "");
        }
        return { status: 0 };
      },
      log: (m: string) => logs.push(m),
      out: () => {},
      tally: (
        _n: string,
        counts: Record<string, number>,
        o: { skippedRows: { item: string }[] },
      ) => {
        tallies.push({ counts, skipped: o.skippedRows });
        return true;
      },
      notice: (n: { id: string }) => notices.push(n),
      clearNotice: () => {},
      dirBytes: () => 1,
      ...over,
    });
    return { calls, logs, notices, tallies, result };
  };

  it("puts the CUDA torch over the locked CPU one, installs LLaMA-Factory on it, and counts all of them", () => {
    const { calls, logs, tallies, result } = run();
    expect(result.code).toBe(0);
    const labels = calls.map((c) => c.label);
    expect(labels).toContain("friday-train-voice torch cu132");
    expect(labels.indexOf("friday-train-voice torch cu132")).toBeGreaterThan(
      labels.indexOf("friday-train-voice packages"),
    );
    // the brain lock keeps its own (hashed) cu126 build: no overlay for it
    expect(labels).not.toContain("friday-train-brain torch cu132");
    const lfLabels = labels.filter((l) => l.startsWith("friday-train-llamafactory"));
    expect(lfLabels).toEqual([
      "friday-train-llamafactory venv",
      "friday-train-llamafactory torch cu132",
      "friday-train-llamafactory llamafactory",
    ]);
    const record = JSON.parse(
      readFileSync(
        path.join(root, "training", "envs", "friday-train-voice", "friday-env.json"),
        "utf8",
      ),
    );
    expect(record.gpuTorch).toMatchObject({
      tag: "cu132",
      version: "2.15.0+cu132",
      newest: "2.15.0+cu132",
    });
    expect(Date.parse(record.gpuTorch.checkedAt)).toBeGreaterThan(0);
    expect(logs.some((l) => /^ok friday-train-voice: CUDA torch 2\.15\.0\+cu132/.test(l))).toBe(
      true,
    );
    // brain, voice, LLaMA-Factory and lite: four installed, none skipped
    expect(tallies[0]!.counts).toMatchObject({ installed: 4, skipped: 0 });
    expect(result.rows.map((r) => r.env)).toEqual([
      "friday-train-brain",
      "friday-train-voice",
      "friday-train-llamafactory",
      "friday-train-lite",
    ]);
  });

  it("no CUDA torch tag resolves for the LLaMA-Factory trainer: the reason is a recorded notice, not only a log line", () => {
    const { logs, notices } = run({}, [], () => false);
    expect(
      logs.some((l) => /NOTE friday-train-llamafactory: no CUDA torch wheel.*PyPI's torch/.test(l)),
    ).toBe(true);
    const n = notices.find((x) => x.id === "tool:training-gpu-torch-friday-train-llamafactory");
    expect(n).toMatchObject({ kind: "tool", stage: 10, repair: "npm run setup:training" });
  });

  it("does it once: a kept env with the CUDA build recorded makes no uv call, a CPU one is upgraded", () => {
    run();
    const again = run();
    expect(again.calls).toEqual([]);
    expect(again.result.results.map((r) => r.status)).toEqual(["kept", "kept", "kept", "kept"]);
    const file = path.join(root, "training", "envs", "friday-train-voice", "friday-env.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    delete saved.gpuTorch;
    writeFileSync(file, JSON.stringify(saved));
    const upgrade = run();
    expect(upgrade.calls.map((c) => c.label)).toEqual(["friday-train-voice torch cu132"]);
  });

  it("keeps the CPU torch on a PC without an NVIDIA card (the Lite kit only) and plans no probe", () => {
    let probed = 0;
    const { calls } = run({ gpus: [], probe: () => ((probed += 1), { status: 1, stdout: "" }) }, [
      "--envs",
      "voice",
    ]);
    expect(probed).toBe(0);
    expect(calls.some((c) => c.label.includes("torch"))).toBe(false);
  });

  it("a card with no CUDA wheel for it is a notice, the CPU torch stays, and only --strict fails", () => {
    const soft = run({}, [], () => false);
    expect(soft.result.code).toBe(0);
    expect(soft.notices.map((n) => n.id)).toContain("tool:training-gpu-torch-friday-train-voice");
    expect(soft.logs.some((l) => l.includes("the CPU torch stays"))).toBe(true);
    expect(soft.calls.some((c) => c.label.includes("torch cu"))).toBe(false);
    // LLaMA-Factory still installs, from PyPI, with a NOTE
    expect(soft.calls.some((c) => c.label === "friday-train-llamafactory llamafactory")).toBe(true);
    rmSync(root, { recursive: true, force: true });
    expect(run({}, ["--strict"], () => false).result.code).toBe(1);
  });

  it("a failed overlay install is a notice too", () => {
    const failing = run({
      exec: (label: string, args: string[]) => {
        if (label.endsWith("venv")) {
          const bin = path.join(args.at(-1)!, "bin");
          mkdirSync(bin, { recursive: true });
          writeFileSync(path.join(bin, "python"), "");
        }
        return { status: label.includes("torch cu") ? 1 : 0 };
      },
    });
    expect(failing.result.code).toBe(0);
    expect(failing.notices.some((n) => n.id === "tool:training-gpu-torch-friday-train-voice")).toBe(
      true,
    );
  });
});

describe("uv runs quiet with its cache on the FRIDAY drive, and every env is announced", () => {
  it("passes the run environment (cache under <root>/cache/uv) to every uv step", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "friday-uvq-"));
    try {
      const lockText = "x==1 \\\n    --hash=sha256:" + "c".repeat(64) + "\n";
      mkdirSync(path.join(tmp, "config", "training-envs"), { recursive: true });
      const lock = "config/training-envs/friday-train-lite.lock.txt";
      writeFileSync(path.join(tmp, lock), lockText);
      const file = path.join(tmp, "m.json");
      writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          envs: [],
          liteKit: {
            name: "friday-train-lite",
            python: "3.14",
            lock,
            lockSha256: sha(lockText),
            sizeBytes: 1,
            packages: [],
          },
        }),
      );
      const seen: Step[] = [];
      const root = path.join(tmp, "D", "FRIDAY");
      kit.main(["--root", root], {
        manifestFile: file,
        repoRoot: tmp,
        platform: "linux",
        env: {},
        uv: "uv",
        gpus: [],
        freeBytes: 500 * GB,
        exec: (label: string, args: string[], opts: Step["opts"]) => {
          seen.push({ label, args, opts });
          return { status: 0 };
        },
        log: () => {},
        out: () => {},
        tally: () => true,
        notice: () => {},
        clearNotice: () => {},
        dirBytes: () => 1,
      });
      const uvSteps = seen.filter((s) => s.args[0] === "uv");
      expect(uvSteps).toHaveLength(2);
      for (const step of uvSteps) {
        expect(step.args).toContain("--quiet");
        expect(step.opts?.env?.["UV_CACHE_DIR"]).toBe(path.join(root, "cache", "uv"));
        expect(step.opts?.env?.["UV_NO_PROGRESS"]).toBe("1");
      }
      expect(existsSync(root)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("a local Python comes before any network call (G34)", () => {
  it("asks the official source only for a minor that no local interpreter answers", async () => {
    const asked: string[] = [];
    const logs: string[] = [];
    const specs = await kit.resolveMissingPythons("D:\\FRIDAY", ["3.14", "3.13"], {
      findPython: (minor: string) => (minor === "3.14" ? { path: "uv find", via: "uv" } : null),
      resolve: async (minor: string) => {
        asked.push(minor);
        return { spec: null, notice: `no standalone Python ${minor} was resolved (502)` };
      },
      log: (m: string) => logs.push(m),
    });
    expect(asked).toEqual(["3.13"]);
    expect(specs).toEqual({});
    expect(logs).toEqual(["NOTE no standalone Python 3.13 was resolved (502)"]);
    const none = await kit.resolveMissingPythons("D:\\FRIDAY", ["3.14", "3.13"], {
      findPython: () => ({ path: "p", via: "uv" }),
      resolve: async () => {
        throw new Error("the network must not be asked");
      },
    });
    expect(none).toEqual({});
  });
});
