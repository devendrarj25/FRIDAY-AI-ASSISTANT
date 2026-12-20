/**
 * Step 10 tuning kits (owner run of 2026-12-20): the plan table names the true reason a kit is (re)installed before it
 * prints, the fetch-ahead plans the wheels of the Python minor a kit will install on (not the minor its old venv ran on),
 * and FRIDAY's own training wheel cache drops the wheels no kit lock installs any more, with one line of freed size.
 * Temp folders and injected probes only: no network, no uv, no Windows, no date.
 */
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const kit = require_("../../scripts/setup-training.cjs") as {
  installWhy: (
    root: string,
    env: Record<string, unknown>,
    deps?: Record<string, unknown>,
  ) => string;
  renderPlan: (rows: Array<Record<string, unknown>>, opts?: { width?: number }) => string[];
  plannedTags: (
    python: string,
    opts: Record<string, unknown>,
  ) => { python: string; platform: string; freeThreaded: boolean } | null;
  trainingWheelRefs: (
    root: string,
    manifest: Record<string, unknown>,
    repoRoot: string,
    deps?: Record<string, unknown>,
  ) => Array<Record<string, unknown>> | null;
  pruneTrainingWheels: (
    root: string,
    refs: Array<Record<string, unknown>> | null,
    kitNames?: string[],
    deps?: Record<string, unknown>,
  ) => { removed: string[]; freedBytes: number };
  main: (argv: string[], deps: Record<string, unknown>) => { code: number };
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "friday-reasons-"));
  dirs.push(d);
  return d;
};
const WIN = process.arch === "arm64" ? "win_arm64" : "win_amd64";
const H = (c: string) => c.repeat(64);
const lock = (name: string, version: string, hash: string) =>
  `${name}==${version} \\\n    --hash=sha256:${hash}\n`;
const brain = { name: "friday-train-brain", python: "3.13", lock: "brain.lock.txt" };
const lite = { name: "friday-train-lite", python: "3.14", lock: "lite.lock.txt" };

/** A venv of `env` under <root>/training/envs with its record (python version and lock). */
function venv(root: string, env: { name: string }, record: Record<string, unknown>) {
  const dir = path.join(root, "training", "envs", env.name);
  mkdirSync(path.join(dir, "Scripts"), { recursive: true });
  writeFileSync(path.join(dir, "Scripts", "python.exe"), "");
  writeFileSync(path.join(dir, "friday-env.json"), JSON.stringify(record));
}
const shared = (root: string) => {
  const d = path.join(root, "cache", "wheels", "_shared");
  mkdirSync(d, { recursive: true });
  return d;
};

describe("the plan table says why a kit is installed", () => {
  it("install, rebuild on another Python minor (with or without wheels on disk), or a changed lock", () => {
    const root = temp();
    const deps = (minor: string) => ({ platform: "win32", readPyVersion: () => minor });
    expect(kit.installWhy(root, brain, deps("3.13.1"))).toBe("install");
    venv(root, brain, { lockSha256: "old", python: { version: "3.14.2" } });
    expect(kit.installWhy(root, brain, deps("3.14.2"))).toBe("rebuild: 3.14 -> 3.13");
    // The probe is not allowed (an injected fs): the minor the record wrote down at install is read.
    expect(kit.installWhy(root, brain, { platform: "win32", exists: () => true })).toBe(
      "rebuild: 3.14 -> 3.13",
    );
    // A cp314 torch on disk is no help to a 3.13 rebuild; the cp313 torch is.
    writeFileSync(path.join(shared(root), `torch-2.14.1+cu130-cp314-cp314-${WIN}.whl`), "x");
    expect(kit.installWhy(root, brain, deps("3.14.2"))).toBe("rebuild: 3.14 -> 3.13");
    writeFileSync(path.join(shared(root), `torch-2.14.1+cu130-cp313-cp313-${WIN}.whl`), "x");
    expect(kit.installWhy(root, brain, deps("3.14.2"))).toBe(
      "rebuild: 3.14 -> 3.13, wheels on disk",
    );
    // On the right minor with another lock: an update.
    venv(root, brain, { lockSha256: "old", python: { version: "3.13.1" } });
    expect(kit.installWhy(root, brain, deps("3.13.1"))).toBe("update: lock changed");
    // A venv whose Python does not start, and one on the right lock that is not in place: a rebuild, said so.
    expect(kit.installWhy(root, brain, deps(""))).toBe("rebuild: its Python does not start");
    venv(root, brain, { lockSha256: "same", python: { version: "3.13.1" } });
    expect(kit.installWhy(root, { ...brain, lockSha256: "same" }, deps("3.13.1"))).toBe(
      "rebuild: the last install did not finish",
    );
  });

  it("prints the reason in the status column and 'will install' for a fresh kit", () => {
    const table = kit
      .renderPlan([
        {
          env: "friday-train-brain",
          python: "3.13",
          sizeBytes: 8e9,
          status: "install",
          why: "rebuild: 3.14 -> 3.13, wheels on disk",
        },
        {
          env: "friday-train-voice",
          python: "3.13",
          sizeBytes: 1e9,
          status: "install",
          why: "update: lock changed",
        },
        {
          env: "friday-train-memory",
          python: "3.13",
          sizeBytes: 3e9,
          status: "install",
          why: "install",
        },
        { env: "friday-train-lite", python: "3.14", sizeBytes: 1e8, status: "installed" },
      ])
      .join("\n");
    expect(table).toMatch(
      /friday-train-brain\s+3\.13\s+\S+ GB\s+rebuild: 3\.14 -> 3\.13, wheels on disk/,
    );
    expect(table).toMatch(/friday-train-voice\s+3\.13\s+\S+ GB\s+update: lock changed/);
    expect(table).toMatch(/friday-train-memory\s+3\.13\s+\S+ GB\s+will install/);
    expect(table).toMatch(/friday-train-lite\s+3\.14\s+\S+ MB\s+installed/);
    expect(table).not.toMatch(/brain.*will install/);
  });

  it("fits the console: every reason fits 80 columns, and a narrow console wraps the reason under its column", () => {
    const brainRow = {
      env: "friday-train-brain",
      python: "3.13",
      sizeBytes: 8e9,
      status: "install",
    };
    const liteRow = {
      env: "friday-train-lite",
      python: "3.14",
      sizeBytes: 1.5e8,
      status: "installed",
    };
    const reasons = [
      "rebuild: 3.14 -> 3.13, wheels on disk",
      "rebuild: its Python does not start",
      "rebuild: the last install did not finish",
      "update: lock changed",
    ];
    for (const why of reasons) {
      const wide = kit.renderPlan([{ ...brainRow, why }, liteRow], { width: 79 });
      expect(wide).toHaveLength(4);
      for (const l of wide) expect(l.length).toBeLessThanOrEqual(79);
      const narrow = kit.renderPlan([{ ...brainRow, why }, liteRow], { width: 59 });
      for (const l of narrow) expect(l.length).toBeLessThanOrEqual(59);
      // the reason is printed whole, word by word, under the status column
      const at = (narrow[0] ?? "").indexOf("status");
      const text = narrow
        .slice(2)
        .filter((l) => !/friday-train-lite/.test(l))
        .map((l) => l.slice(at).trim())
        .join(" ");
      expect(text).toBe(why);
    }
  });
});

describe("the fetch-ahead plans the minor a kit will install on", () => {
  it("a venv still on Python 3.14 for a 3.13 kit plans cp313 wheels; a venv on the kit's minor keeps its own tags", () => {
    const probe314 = () => ({ stdout: `cp314 ${WIN} 0\n` });
    expect(kit.plannedTags("py", { env: brain, platform: "win32", probe: probe314 })).toEqual({
      python: "cp313",
      platform: WIN,
      freeThreaded: false,
    });
    expect(kit.plannedTags("py", { env: lite, platform: "win32", probe: probe314 })).toEqual({
      python: "cp314",
      platform: WIN,
      freeThreaded: false,
    });
    // No venv yet: the manifest minor, as before.
    const none = () => ({ stdout: "" });
    expect(kit.plannedTags("py", { env: brain, platform: "win32", probe: none })?.python).toBe(
      "cp313",
    );
  });
});

describe("the fetch-ahead plans the minor a kit will install on", () => {
  it("setup's one wheel plan asks for cp313 when the kit's old venv still runs Python 3.14", () => {
    const tmp = temp();
    const root = path.join(tmp, "FRIDAY");
    mkdirSync(path.join(tmp, "locks"), { recursive: true });
    const cpu = lock("torch", "2.15.0+cpu", H("c"));
    writeFileSync(path.join(tmp, "locks", "voice.lock.txt"), cpu);
    const real = JSON.parse(
      readFileSync(path.join(__dirname, "..", "..", "config", "training-envs.json"), "utf8"),
    );
    const voice = {
      name: "friday-train-voice",
      python: "3.13",
      lock: "locks/voice.lock.txt",
      lockSha256: H("d"),
      sizeBytes: 1,
      indexUrl: [],
      extraIndexUrls: [],
      packages: [],
      gpuTorch: "runtime",
    };
    const manifestFile = path.join(tmp, "m.json");
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [voice],
        trainers: { backends: [] },
        gpuTorch: real.gpuTorch,
      }),
    );
    // The venv an earlier lock left on Python 3.14 (its interpreter answers cp314).
    const old = path.join(root, "training", "envs", voice.name);
    mkdirSync(path.join(old, "bin"), { recursive: true });
    writeFileSync(path.join(old, "bin", "python"), "");
    writeFileSync(
      path.join(old, "friday-env.json"),
      JSON.stringify({ lockSha256: "old", python: { version: "3.14.2" } }),
    );
    const calls: Array<{ label: string; args: string[] }> = [];
    kit.main(["--root", root, "--envs", voice.name], {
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
      probeTags: () => ({ stdout: "cp314 linux_x86_64 0\n" }),
      probe: (args: string[]) =>
        args.includes("--generate-hashes")
          ? { status: 0, stdout: lock("torch", "2.15.0+cu132", H("e")) }
          : { status: 0, stdout: "torch==2.15.0+cu132\n" },
      exec: (label: string, args: string[]) => {
        calls.push({ label, args });
        return { status: 1 };
      },
      log: () => {},
      out: () => {},
      tally: () => true,
      notice: () => {},
      clearNotice: () => {},
      dirBytes: () => 1,
    });
    const plan = calls.find((c) => c.label === "large wheels download");
    expect(plan, "the one wheel plan ran").toBeTruthy();
    const planned = JSON.parse(
      readFileSync(plan!.args[plan!.args.indexOf("--wheel-plan") + 1]!, "utf8"),
    );
    expect(planned.groups.length).toBeGreaterThan(0);
    for (const g of planned.groups) expect(g.python).toBe("cp313");
  });
});

describe("FRIDAY's own training wheel cache keeps only what a kit lock installs", () => {
  const setup = () => {
    const repoRoot = temp();
    const root = temp();
    writeFileSync(
      path.join(repoRoot, "brain.lock.txt"),
      lock("torch", "2.14.1+cu130", H("1")) + lock("torchvision", "0.29.1+cu130", H("2")),
    );
    writeFileSync(path.join(repoRoot, "lite.lock.txt"), lock("numpy", "2.4.0", H("3")));
    const manifest = { envs: [brain], liteKit: lite };
    return { repoRoot, root, manifest };
  };

  it("removes the cp314 torch of a kit that moved to Python 3.13 and keeps every referenced wheel", () => {
    const { repoRoot, root, manifest } = setup();
    venv(root, brain, { python: { version: "3.13.1" } });
    const dir = shared(root);
    const old314 = `torch-2.14.1+cu130-cp314-cp314-${WIN}.whl`;
    const dead = [
      old314,
      `torchvision-0.29.1+cu130-cp314-cp314-${WIN}.whl`,
      `torch-2.13.0+cu130-cp313-cp313-${WIN}.whl`,
    ];
    const live = [
      `torch-2.14.1+cu130-cp313-cp313-${WIN}.whl`,
      `torchvision-0.29.1+cu130-cp313-cp313-${WIN}.whl`,
      `numpy-2.4.0-cp314-cp314-${WIN}.whl`,
      "torch-2.14.1+cu130-cp314-cp314-win_amd64.whl.part",
    ];
    for (const f of [...dead, ...live]) writeFileSync(path.join(dir, f), "x".repeat(1000));
    // The same dead wheel hard-linked into the kit's own folder by an earlier run: its bytes go with the last link.
    const own = path.join(root, "cache", "wheels", brain.name);
    mkdirSync(own, { recursive: true });
    linkSync(path.join(dir, old314), path.join(own, old314));
    // Nothing outside the cache is looked at.
    const user = path.join(root, "Downloads");
    mkdirSync(user, { recursive: true });
    writeFileSync(path.join(user, old314), "x");

    const refs = kit.trainingWheelRefs(root, manifest, repoRoot, { platform: "win32" });
    const out = kit.pruneTrainingWheels(root, refs, [brain.name, lite.name]);
    expect(out.removed.sort()).toEqual([...dead, old314].sort());
    expect(out.freedBytes).toBe(3000);
    expect(readdirSync(dir).sort()).toEqual([...live].sort());
    expect(readdirSync(own)).toEqual([]);
    expect(readdirSync(user)).toEqual([old314]);
  });

  it("keeps the old minor's wheels while the kit's venv still runs on it, and prunes nothing without references", () => {
    const { repoRoot, root, manifest } = setup();
    venv(root, brain, { python: { version: "3.14.2" }, gpuTorch: { version: "2.15.0+cu130" } });
    const dir = shared(root);
    const kept = [
      `torch-2.14.1+cu130-cp314-cp314-${WIN}.whl`,
      `torch-2.15.0+cu130-cp313-cp313-${WIN}.whl`,
    ];
    for (const f of kept) writeFileSync(path.join(dir, f), "x");
    const refs = kit.trainingWheelRefs(root, manifest, repoRoot, { platform: "win32" });
    expect(kit.pruneTrainingWheels(root, refs, [brain.name]).removed).toEqual([]);
    // A committed lock that cannot be read: no references, nothing is removed on a guess.
    rmSync(path.join(repoRoot, "lite.lock.txt"));
    expect(kit.trainingWheelRefs(root, manifest, repoRoot, { platform: "win32" })).toBeNull();
    writeFileSync(path.join(dir, `torch-1.0.0-cp312-cp312-${WIN}.whl`), "x");
    expect(kit.pruneTrainingWheels(root, null, [brain.name]).removed).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(3);
  });

  it("meets a lock line and a file name of the same PEP 440 version however each is spelt", () => {
    const root = temp();
    const dir = shared(root);
    const keep = [
      `torch-2.14.0+cu130-cp313-cp313-${WIN}.whl`,
      "foo-1.0-py3-none-any.whl",
      "Bar_Baz-2.0.0.post1-py3-none-any.whl",
    ];
    const drop = `torch-2.13.0-cp313-cp313-${WIN}.whl`;
    for (const f of [...keep, drop]) writeFileSync(path.join(dir, f), "x");
    const refs = [
      {
        tags: { python: "cp313", platform: WIN, freeThreaded: false },
        lockText: "torch==2.14+cu130\nfoo==1.0.0\nbar-baz==2.0.post1\n",
      },
    ];
    expect(kit.pruneTrainingWheels(root, refs, []).removed).toEqual([drop]);
    expect(readdirSync(dir).sort()).toEqual([...keep].sort());
  });

  it("setup names the freed size in one line", () => {
    const { repoRoot, root } = setup();
    const manifestFile = path.join(repoRoot, "m.json");
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [{ ...brain, lockSha256: H("9"), sizeBytes: 1, packages: [] }],
        liteKit: null,
      }),
    );
    venv(root, brain, { python: { version: "3.13.1" } });
    writeFileSync(
      path.join(shared(root), `torch-2.14.1+cu130-cp314-cp314-${WIN}.whl`),
      "x".repeat(2048),
    );
    const logs: string[] = [];
    kit.main(["--root", root], {
      manifestFile,
      repoRoot,
      platform: "win32",
      env: { FRIDAY_SETUP_TRAINING: "0" },
      gpus: [],
      freeBytes: 1e12,
      ramGb: 32,
      exec: () => ({ status: 0 }),
      pruneWheels: true,
      log: (m: string) => logs.push(m),
      out: () => {},
      tally: () => true,
      notice: () => {},
      clearNotice: () => {},
    });
    const lines = logs.filter((l) => /wheel cache/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^ok training wheel cache: removed 1 wheel no kit lock uses any more \(2(\.0)? KB freed\)$/,
    );
    expect(readdirSync(shared(root))).toEqual([]);
  });
});
