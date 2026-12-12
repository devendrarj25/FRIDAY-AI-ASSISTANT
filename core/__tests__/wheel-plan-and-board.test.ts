/**
 * Step 10 tuning kits (owner run, 2026-12-11): the big wheels are planned once for every kit and fetched ahead together
 * into the shared folder (no kit downloads a torch by itself), and the download board redraws its rows in place with the
 * speed and sizes of its own counters. Injected pages, runners and streams only: no network, no Windows.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const kit = require_("../../scripts/setup-training.cjs") as {
  wheelPlanGroups: (kits: Array<Record<string, unknown>>) => Array<{
    kit: string;
    kind: string;
    python: string;
    lockText: string;
    indexes: string[];
  }>;
  preloadLargeWheels: (c: Record<string, unknown>) => number;
  boardStep: (env: unknown) => Record<string, unknown>;
  main: (argv: string[], deps: Record<string, unknown>) => { code: number };
};
const ff = require_("../../scripts/fetch-file.cjs") as {
  fetchWheelGroups: (
    groups: Array<Record<string, unknown>>,
    outDir: string,
    hooks: Record<string, unknown>,
  ) => Promise<number>;
};
const boardLib = require_("../../scripts/download-board.cjs") as {
  DownloadBoard: new (o: Record<string, unknown>) => {
    start: (p: Array<Record<string, unknown>>) => void;
    update: (id: string, e: Record<string, unknown>) => void;
    draw: (force?: boolean) => void;
    stop: () => void;
    tty: boolean;
    total: () => { speed: number; bytesDone: number; bytesTotal: number };
  };
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "friday-plan-"));
  dirs.push(d);
  return d;
};
const H314 = "1".repeat(64);
const H313 = "2".repeat(64);
const HVISION = "3".repeat(64);
const HCPU = "4".repeat(64);
const lock = (name: string, version: string, ...hashes: string[]) =>
  `${name}==${version} \\\n${hashes.map((h) => `    --hash=sha256:${h}`).join(" \\\n")}\n`;
const CUDA = "https://download.pytorch.org/whl/cu130";
const PYPI = "https://pypi.org/simple";
const tags = (python: string) => ({ python, platform: "win_amd64", freeThreaded: false });

describe("the one download plan of the training kits", () => {
  const torchCuda = lock("torch", "2.14.1+cu130", H314, H313);
  const brain = {
    name: "friday-train-brain",
    tags: tags("cp314"),
    indexes: [CUDA],
    lockText: torchCuda + lock("torchvision", "0.29.1+cu130", HVISION),
    overlay: null,
  };
  // The voice and memory locks hold no torch once the CUDA overlay is chosen: their torch is the overlay group.
  const voice = {
    name: "friday-train-voice",
    tags: tags("cp314"),
    indexes: [PYPI],
    lockText: lock("numpy", "2.0.0", HCPU),
    overlay: { lockText: torchCuda, indexes: [CUDA, PYPI] },
  };
  const memory = { ...voice, name: "friday-train-memory", tags: tags("cp313") };
  const lite = {
    name: "friday-train-lite",
    tags: tags("cp314"),
    indexes: [PYPI],
    lockText: lock("numpy", "2.0.0", HCPU),
    overlay: null,
  };

  it("names a group for every kit that has a large wheel, with its own ABI, and none for a lock without one", () => {
    const groups = kit.wheelPlanGroups([brain, voice, memory, lite]);
    expect(groups.map((g) => [g.kit, g.kind, g.python])).toEqual([
      ["friday-train-brain", "lock", "cp314"],
      ["friday-train-voice", "cuda", "cp314"],
      ["friday-train-memory", "cuda", "cp313"],
    ]);
    // voice's lock text has nothing large; its torch is the CUDA group (the cause of the second 3 GB download)
    expect(groups.find((g) => g.kit === "friday-train-voice")!.lockText).toContain("torch==");
  });

  it("one group for two kits with the same wheel set", () => {
    const twin = { ...voice, name: "friday-train-twin" };
    const groups = kit.wheelPlanGroups([voice, twin]);
    expect(groups).toHaveLength(1);
  });

  it("fetches each distinct file once: the cp314 torch for brain and voice, the cp313 torch for memory", async () => {
    const out = temp();
    const pageFor = (url: string) => {
      const name = url.split("/").at(-2);
      const link = (file: string, sha: string) =>
        `<a href="/whl/${file}#sha256=${sha}">${file}</a>`;
      if (name === "torch")
        return Promise.resolve(
          link("torch-2.14.1+cu130-cp313-cp313-win_amd64.whl", H313) +
            link("torch-2.14.1+cu130-cp314-cp314-win_amd64.whl", H314),
        );
      if (name === "torchvision")
        return Promise.resolve(link("torchvision-0.29.1+cu130-cp314-cp314-win_amd64.whl", HVISION));
      return Promise.resolve("");
    };
    let fetched: Array<{ out: string }> = [];
    const groups = kit.wheelPlanGroups([brain, voice, memory, lite]).map((g, i) => ({
      lockText: g.lockText,
      python: g.python,
      platform: "win_amd64",
      freeThreaded: false,
      indexes: g.indexes,
      list: path.join(out, `list-${i}.txt`),
    }));
    const code = await ff.fetchWheelGroups(groups, out, {
      page: pageFor,
      fetch: (rows: Array<{ out: string }>) => {
        fetched = rows;
        return Promise.resolve(0);
      },
    });
    expect(code).toBe(0);
    expect(fetched.map((r) => path.basename(r.out)).sort()).toEqual([
      "torch-2.14.1+cu130-cp313-cp313-win_amd64.whl",
      "torch-2.14.1+cu130-cp314-cp314-win_amd64.whl",
      "torchvision-0.29.1+cu130-cp314-cp314-win_amd64.whl",
    ]);
    // each kit's list names its own lock lines
    expect(readFileSync(path.join(out, "list-0.txt"), "utf8")).toContain("torchvision==0.29.1");
    expect(readFileSync(path.join(out, "list-1.txt"), "utf8")).toContain("torch==2.14.1+cu130");
    expect(readFileSync(path.join(out, "list-2.txt"), "utf8")).toContain("torch==2.14.1+cu130");
  });

  it("a failed fetch is the exit code of the plan and writes no list", async () => {
    const out = temp();
    const list = path.join(out, "l.txt");
    const code = await ff.fetchWheelGroups(
      [{ lockText: torchCuda, python: "cp314", platform: "win_amd64", indexes: [CUDA], list }],
      out,
      {
        page: () =>
          Promise.resolve(`<a href="/w/torch-2-cp314-cp314-win_amd64.whl#sha256=${H314}">x</a>`),
        fetch: () => Promise.resolve(1),
      },
    );
    expect(code).toBe(1);
    expect(() => readFileSync(list)).toThrow();
  });
});

describe("the wheel steps run on the console, not behind the live line", () => {
  it("a large-wheel fetch asks for its board: no watched folder, no limit, the board's own output", () => {
    expect(kit.boardStep({ A: "1" })).toEqual({ env: { A: "1" }, board: true });
    const root = temp();
    let opts: Record<string, unknown> | undefined;
    kit.preloadLargeWheels({
      uv: "uv",
      platform: "win32",
      probeTags: () => ({ stdout: "cp314 win_amd64 0\n" }),
      env: { name: "friday-train-voice", python: "3.14", indexUrl: [] },
      dir: "/env",
      lockFile: "/lock.txt",
      python: "/env/python",
      root,
      uvEnv: { X: "1" },
      log: () => {},
      exists: () => false,
      readFile: () => "",
      exec: (_l: string, _a: string[], o: Record<string, unknown>) => {
        opts ??= o;
        return { status: 0 };
      },
    });
    expect(opts).toMatchObject({ board: true });
    expect(opts).not.toHaveProperty("watch");
    expect(opts).not.toHaveProperty("limit");
  });
});

describe("a kit with a CUDA torch overlay fetches it through the shared folder", () => {
  it("plans every kit first, then fetches the overlay wheels before the overlay installs", () => {
    const tmp = temp();
    const root = path.join(tmp, "D", "FRIDAY");
    mkdirSync(path.join(tmp, "config", "training-envs"), { recursive: true });
    const cpu = lock("torch", "2.15.0+cpu", HCPU);
    writeFileSync(path.join(tmp, "config", "training-envs", "voice.lock.txt"), cpu);
    const sha = require_("node:crypto").createHash("sha256").update(cpu).digest("hex");
    const manifestFile = path.join(tmp, "m.json");
    const real = JSON.parse(
      readFileSync(path.join(__dirname, "..", "..", "config", "training-envs.json"), "utf8"),
    );
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [
          {
            name: "friday-train-voice",
            python: "3.14",
            lock: "config/training-envs/voice.lock.txt",
            lockSha256: sha,
            sizeBytes: 1,
            indexUrl: [],
            extraIndexUrls: [],
            packages: [],
            gpuTorch: "runtime",
          },
        ],
        trainers: { backends: [] },
        gpuTorch: real.gpuTorch,
      }),
    );
    const calls: Array<{ label: string; args: string[] }> = [];
    const result = kit.main(["--root", root, "--envs", "friday-train-voice"], {
      manifestFile,
      repoRoot: tmp,
      platform: "linux",
      env: {},
      uv: "uv",
      freeBytes: 500 * 1024 ** 3,
      ramGb: 32,
      gpus: [
        { vendor: "nvidia", name: "RTX", driver: "610.12", computeCap: 7.5, vramTotalMb: 16384 },
      ],
      driverCuda: "13.2",
      largeWheels: true,
      findPython: () => ({ path: "/py/python", via: "test" }),
      probeTags: () => ({ stdout: "cp314 win_amd64 0\n" }),
      probe: (args: string[]) =>
        args.includes("--generate-hashes")
          ? { status: 0, stdout: lock("torch", "2.15.0+cu132", H314) }
          : { status: 0, stdout: "torch==2.15.0+cu132\n" },
      exec: (label: string, args: string[]) => {
        calls.push({ label, args });
        if (label.endsWith("venv")) {
          const bin = path.join(args.at(-1)!, "bin");
          mkdirSync(bin, { recursive: true });
          writeFileSync(path.join(bin, "python"), "");
        }
        if (args.includes("--lock-wheels")) {
          const list = args[args.indexOf("--list") + 1]!;
          mkdirSync(path.dirname(list), { recursive: true });
          writeFileSync(list, "");
        }
        return { status: 0 };
      },
      log: () => {},
      out: () => {},
      tally: () => true,
      notice: () => {},
      clearNotice: () => {},
      dirBytes: () => 1,
    });
    expect(result.code).toBe(0);
    const labels = calls.map((c) => c.label);
    const plan = labels.indexOf("large wheels download");
    expect(plan).toBeGreaterThanOrEqual(0);
    expect(plan).toBeLessThan(labels.indexOf("friday-train-voice venv"));
    expect(calls[plan]!.args).toContain("--wheel-plan");
    const planned = JSON.parse(
      readFileSync(calls[plan]!.args[calls[plan]!.args.indexOf("--wheel-plan") + 1]!, "utf8"),
    );
    expect(planned.groups).toHaveLength(1);
    expect(planned.groups[0].python).toBe("cp314");
    expect(planned.groups[0].indexes[0]).toMatch(/\/whl\/cu132$/);
    // the overlay's own wheels come through the pool before uv installs the CUDA torch
    const fetch = labels.indexOf("friday-train-voice CUDA torch download");
    expect(fetch).toBeGreaterThan(labels.indexOf("friday-train-voice packages"));
    expect(fetch).toBeLessThan(labels.indexOf("friday-train-voice torch cu132"));
  });
});

describe("the download board on a console", () => {
  const stream = () => {
    const writes: string[] = [];
    return {
      writes,
      isTTY: true,
      columns: 100,
      write: (text: string) => (writes.push(String(text)), true),
    };
  };
  const make = (s: ReturnType<typeof stream>) => {
    let t = 0;
    const b = new boardLib.DownloadBoard({
      stream: s,
      env: { WT_SESSION: "x", FORCE_COLOR: "1" },
      now: () => (t += 300),
      intervalMs: 10_000,
    });
    return b;
  };

  it("redraws the rows in place: every frame goes up over the last one, none is appended", () => {
    const s = stream();
    const b = make(s);
    expect(b.tty).toBe(true);
    b.start([{ id: "torch-2.14.1-cp314-win_amd64.whl", approxBytes: 2e9 }]);
    for (let i = 1; i <= 5; i += 1) {
      b.update("torch-2.14.1-cp314-win_amd64.whl", {
        progress: i * 10,
        bytesDone: i * 2e8,
        bytesTotal: 2e9,
        speedMbps: 12,
      });
      b.draw(true);
    }
    b.stop();
    const frames = s.writes.filter((w) => w.includes("\x1b[K"));
    expect(frames.length).toBeGreaterThanOrEqual(5);
    // the first frame is drawn where the cursor is; every later one starts by moving up over the lines before it
    expect(frames[0]).not.toMatch(/\x1b\[\d+A/);
    for (const f of frames.slice(1)) expect(f).toMatch(/\x1b\[2A|\x1b\[1A/);
  });

  it("the sizes and speed of the ALL line are the rows' own counters", () => {
    const s = stream();
    const b = make(s);
    b.start([
      { id: "a.whl", approxBytes: 2e9 },
      { id: "b.whl", approxBytes: 1e9 },
    ]);
    b.update("a.whl", { progress: 40, bytesDone: 8e8, bytesTotal: 2e9, speedMbps: 12 });
    b.update("b.whl", { progress: 10, bytesDone: 1e8, bytesTotal: 1e9, speedMbps: 4 });
    const total = b.total();
    expect(total.bytesDone).toBe(9e8);
    expect(total.bytesTotal).toBe(3e9);
    // a smoothed rate of the running files added up, in MB/s (never a rate of a reserved file size)
    expect(total.speed).toBeGreaterThan(1);
    expect(total.speed).toBeLessThan(20);
    b.stop();
  });
});

describe("wheel rows on the download board name the Python tag", () => {
  const { wheelLabel } = require_("../../scripts/fetch-file.cjs") as {
    wheelLabel: (file: string) => string;
  };
  it("shows cp314 and cp313 so two different wheels never look like one file fetched twice", () => {
    const a = wheelLabel("torch-2.14.1+cu130-cp314-cp314-win_amd64.whl");
    const b = wheelLabel("torch-2.14.1+cu130-cp313-cp313-win_amd64.whl");
    expect(a).toBe("torch 2.14.1+cu130 cp314");
    expect(b).toBe("torch 2.14.1+cu130 cp313");
    expect(a).not.toBe(b);
    expect(wheelLabel("nvidia_cublas_cu12-12.9-py3-none-win_amd64.whl")).toBe(
      "nvidia_cublas_cu12-12.9-py3-none-win_amd64.whl",
    );
  });
});
