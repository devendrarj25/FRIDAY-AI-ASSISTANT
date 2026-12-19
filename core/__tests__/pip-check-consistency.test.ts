/**
 * The Python environment stays consistent (`pip check`): a wheel set installed with --no-deps is closed under the
 * dependencies its own wheels declare (read from PyPI's metadata at run time, never a list in the code), setup runs `pip check`
 * at the end of its step and says the truth, and Doctor repairs a `pip check` row with ways that can address it, stops at once
 * when none can, names the exact pip command (never a Python download), and lets a conflict among optional engine packages
 * stay a notice while one that touches a kernel package stays a blocker. Every page, pip output and process is injected: no
 * network, no GPU, nothing starts on this PC. Windows paths are unverified on Windows.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const req = createRequire(import.meta.url);
const engines = req("../../electron/engine-install.cjs");
const probes = req("../../scripts/doctor-probes.cjs");
const doctorFix = req("../../scripts/doctor-fix.cjs");
const categories = req("../../scripts/setup-categories.cjs");

type Row = Record<string, unknown>;
const hex = (n: number) => n.toString(16).padStart(64, "0");

/** PyPI metadata of the CUDA 12 pair as it is today (requires_dist of the pinned versions). */
const NVRTC_FILE = {
  filename: "nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl",
  size: 76_408_187,
  url: "https://files.pythonhosted.org/packages/aa/nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl",
  digests: { sha256: hex(0x72) },
  yanked: false,
};
const pages = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  "https://pypi.org/pypi/nvidia-cublas-cu12/12.9.2.10/json": {
    info: { requires_dist: ["nvidia-cuda-nvrtc-cu12"] },
  },
  "https://pypi.org/pypi/nvidia-cudnn-cu12/9.29.0.40/json": {
    info: { requires_dist: ["nvidia-cublas-cu12"] },
  },
  "https://pypi.org/pypi/nvidia-cuda-nvrtc-cu12/json": {
    info: { version: "12.9.86" },
    releases: {
      "12.9.86": [NVRTC_FILE],
      // a newer file of another CUDA series must never be taken for a -cu12 package
      "13.0.88": [
        {
          ...NVRTC_FILE,
          filename: "nvidia_cuda_nvrtc_cu12-13.0.88-py3-none-win_amd64.whl",
          digests: { sha256: hex(0x99) },
        },
      ],
    },
  },
  "https://pypi.org/pypi/nvidia-cuda-nvrtc-cu12/12.9.86/json": { info: { requires_dist: null } },
  ...extra,
});
const reader = (table: Record<string, unknown>) => async (url: string) => {
  if (!(url in table)) throw new Error(`pypi.org answered 404 for ${url}`);
  return table[url];
};
const SEEDS = [
  { dist: "nvidia-cublas-cu12", version: "12.9.2.10" },
  { dist: "nvidia-cudnn-cu12", version: "9.29.0.40" },
];

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pipcheck-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Stores an answer the way pin-resolver does (cache/resolved.json). */
function store(id: string, version: string, name: string, sha: string) {
  const file = path.join(root, "cache", "resolved.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const doc = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : { schema: 1, entries: {} };
  doc.entries[id] = { result: { ok: true, version, sha256: sha, size: 10, assetName: name } };
  fs.writeFileSync(file, JSON.stringify(doc));
}
const seedCudaPair = () => {
  store(
    "wheel:nvidia-cublas-cu12",
    "12.9.2.10",
    "nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl",
    hex(1),
  );
  store(
    "wheel:nvidia-cudnn-cu12",
    "9.29.0.40",
    "nvidia_cudnn_cu12-9.29.0.40-py3-none-win_amd64.whl",
    hex(2),
  );
};

describe("the wheel set is closed under its own declared dependencies", () => {
  it("adds the dependency the pinned CUDA 12 pair leaves out, from PyPI's metadata, with the published SHA-256", async () => {
    const got = await engines.wheelClosure(SEEDS, {
      fetchJson: reader(pages()),
      python: "cp314",
    });
    expect(got.ok).toBe(true);
    expect(got.problems).toEqual([]);
    expect(got.wheels).toHaveLength(1);
    expect(got.wheels[0]).toMatchObject({
      dist: "nvidia-cuda-nvrtc-cu12",
      version: "12.9.86",
      sha256: hex(0x72),
      via: "nvidia-cublas-cu12",
    });
  });

  it("stays in the CUDA series of a -cuNN package (a 13.x file never answers for nvrtc-cu12)", () => {
    const pg = pages()["https://pypi.org/pypi/nvidia-cuda-nvrtc-cu12/json"];
    // only the 13.0.88 file exists: nothing of the -cu12 series is there
    const only13 = { ...(pg as Row), releases: { "13.0.88": (pg as any).releases["13.0.88"] } };
    return engines
      .wheelClosure([SEEDS[0]], {
        fetchJson: reader(pages({ "https://pypi.org/pypi/nvidia-cuda-nvrtc-cu12/json": only13 })),
        python: "cp314",
      })
      .then((got: Row) => {
        expect(got["ok"]).toBe(false);
        expect((got["problems"] as string[]).join(" ")).toContain("CUDA 12 series");
      });
  });

  it("leaves out what a marker excludes on Windows or asks only for an extra, and what the environment already has", async () => {
    const table = pages({
      "https://pypi.org/pypi/nvidia-cublas-cu12/12.9.2.10/json": {
        info: {
          requires_dist: [
            'linux-only-lib ; sys_platform == "linux"',
            'extra-lib ; extra == "full"',
            'old-python-lib ; python_version < "3.9"',
            "installed-lib>=1.0",
            "nvidia-cuda-nvrtc-cu12",
          ],
        },
      },
    });
    const got = await engines.wheelClosure([SEEDS[0]], {
      fetchJson: reader(table),
      python: "cp314",
      installed: { "installed-lib": "2.0" },
    });
    expect(got.ok).toBe(true);
    expect(got.wheels.map((w: Row) => w["dist"])).toEqual(["nvidia-cuda-nvrtc-cu12"]);
  });

  it("is not closed when no wheel meets a specifier or a pinned wheel breaks another one's", async () => {
    const none = await engines.wheelClosure([SEEDS[0]], {
      fetchJson: reader(
        pages({
          "https://pypi.org/pypi/nvidia-cublas-cu12/12.9.2.10/json": {
            info: { requires_dist: ["nvidia-cuda-nvrtc-cu12>=99"] },
          },
        }),
      ),
      python: "cp314",
    });
    expect(none.ok).toBe(false);
    expect(none.problems.join(" ")).toMatch(/no final Windows wheel of nvidia-cuda-nvrtc-cu12/);
    const clash = await engines.wheelClosure(SEEDS, {
      fetchJson: reader(
        pages({
          "https://pypi.org/pypi/nvidia-cudnn-cu12/9.29.0.40/json": {
            info: { requires_dist: ["nvidia-cublas-cu12>=13"] },
          },
        }),
      ),
      python: "cp314",
    });
    expect(clash.ok).toBe(false);
    expect(clash.problems.join(" ")).toContain("the set has 12.9.2.10");
  });

  it("reads requirements and specifiers the way pip does", () => {
    expect(engines.parseRequirement("a[x] (>=1.0,<2) ; sys_platform == 'win32'")).toMatchObject({
      name: "a",
      spec: [
        { op: ">=", version: "1.0" },
        { op: "<", version: "2" },
      ],
    });
    expect(engines.parseRequirement("pkg @ https://example.invalid/x.whl")).toBeNull();
    expect(engines.meetsSpec("1.4.9", [{ op: "~=", version: "1.4.2" }])).toBe(true);
    expect(engines.meetsSpec("1.5.0", [{ op: "~=", version: "1.4.2" }])).toBe(false);
    expect(engines.meetsSpec("12.9.86", [{ op: "==", version: "12.*" }])).toBe(true);
    expect(engines.markerHolds('platform_system == "Linux"', { platform_system: "Windows" })).toBe(
      false,
    );
  });

  it("makes the stored bundle carry the dependency: the hashed plan names it, and a bundle with no closure is unchanged", async () => {
    seedCudaPair();
    const closed = await engines.closeBundle("cuda-libs", {
      root,
      python: "cp314",
      fetchJson: reader(pages()),
    });
    expect(closed).toMatchObject({ ok: true, added: ["nvidia-cuda-nvrtc-cu12"] });
    const parts = engines.bundleParts("cuda-libs", root);
    expect(parts.map((p: Row) => p["dist"])).toEqual([
      "nvidia-cublas-cu12",
      "nvidia-cudnn-cu12",
      "nvidia-cuda-nvrtc-cu12",
    ]);
    // the stored answer is what the plan reads: the line carries the SHA-256 PyPI published
    const resolved = Object.fromEntries(
      parts.map((p: Row) => [p["dist"], engines.wheelRecord(p["dist"] as string, { root })]),
    );
    const plan = engines.planWheels(
      { ...engines.PIP_BUNDLES["cuda-libs"], parts },
      Object.fromEntries(
        Object.entries(resolved).map(([k, v]) => [k, { ok: true, ...(v as Row) }]),
      ),
    );
    expect(plan.ok).toBe(true);
    expect(plan.lines).toContain(`nvidia-cuda-nvrtc-cu12==12.9.86 --hash=sha256:${hex(0x72)}`);
    expect(engines.bundleWheelStatus("cuda-libs", { root }).state).toBe("resolved");
    // the same stored closure is reused for the same pinned versions: no page is read the second time
    const again = await engines.closeBundle("cuda-libs", {
      root,
      python: "cp314",
      fetchJson: async () => {
        throw new Error("offline");
      },
    });
    expect(again).toMatchObject({ ok: true, reused: true });
    // a bundle pip resolves itself is never closed here
    expect(await engines.closeBundle("ort-cpu", { root })).toMatchObject({ ok: true, added: [] });
  });

  it("does not report a bundle ready when its dependencies cannot be read", async () => {
    const resolve = async (id: string, opts: { root: string }) => {
      const dist = id.slice(6);
      store(
        id,
        dist === "nvidia-cudnn-cu12" ? "9.29.0.40" : "12.9.2.10",
        `${dist.replace(/-/g, "_")}-1-py3-none-win_amd64.whl`,
        hex(3),
      );
      void opts;
      return { ok: true, sha256: hex(3) };
    };
    const out = await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      python: "cp314",
      resolve,
      closure: true,
      fetchJson: async () => {
        throw new Error("pypi.org answered 503");
      },
    });
    const status = out.bundles["cuda-libs"];
    expect(status.state).toBe("unresolved");
    expect(status.cause).toContain("its declared dependencies could not be resolved");
    expect(status.cause).toContain("503");
  });

  it("closes the CUDA 13 set under its own requirements too (every part lists its dependency inside the set)", async () => {
    const seeds = [
      ["nvidia-cuda-runtime", "13.5.76", null],
      ["nvidia-cuda-nvrtc", "13.5.79", null],
      ["nvidia-nvjitlink", "13.5.80", null],
      ["nvidia-cufft", "12.5.0.65", ["nvidia-nvjitlink"]],
      ["nvidia-curand", "10.4.5.76", ["nvidia-cuda-runtime"]],
      ["nvidia-cublas", "13.11.0.59", ["nvidia-cuda-nvrtc"]],
      ["nvidia-cudnn-cu13", "9.29.0.40", ["nvidia-cublas"]],
    ] as const;
    const table: Record<string, unknown> = {};
    for (const [dist, version, deps] of seeds)
      table[`https://pypi.org/pypi/${dist}/${version}/json`] = { info: { requires_dist: deps } };
    const got = await engines.wheelClosure(
      seeds.map(([dist, version]) => ({ dist, version })),
      { fetchJson: reader(table), python: "cp314" },
    );
    expect(got).toMatchObject({ ok: true, wheels: [] });
  });

  it("builds hashed lines for exactly the requirements pip check names, and says when none can be met", async () => {
    const table = pages({
      "https://pypi.org/pypi/b/json": {
        info: { version: "2.1" },
        releases: {
          "1.0": [
            { ...NVRTC_FILE, filename: "b-1.0-py3-none-any.whl", digests: { sha256: hex(5) } },
          ],
          "2.1": [
            { ...NVRTC_FILE, filename: "b-2.1-py3-none-any.whl", digests: { sha256: hex(6) } },
          ],
        },
      },
      "https://pypi.org/pypi/b/2.1/json": { info: { requires_dist: null } },
    });
    const ok = await engines.requirementWheels(["b>=2"], {
      fetchJson: reader(table),
      python: "cp314",
    });
    expect(ok.ok).toBe(true);
    expect(ok.lines).toEqual([`b==2.1 --hash=sha256:${hex(6)}`]);
    const no = await engines.requirementWheels(["b>=9"], {
      fetchJson: reader(table),
      python: "cp314",
    });
    expect(no.ok).toBe(false);
    expect(no.unsatisfiable).toBe(true);
  });
});

describe("pip check output is read, scoped and answered with the right command", () => {
  const MISSING =
    "nvidia-cublas-cu12 12.9.2.10 requires nvidia-cuda-nvrtc-cu12, which is not installed.";
  const CONFLICT = "chromadb 1.5.9 has requirement numpy>=2.1, but you have numpy 1.26.4.";
  const HALF =
    "WARNING: Ignoring invalid distribution ~umpy (C:\\F\\runtime\\.venv\\Lib\\site-packages)";

  it("parses a missing requirement, a conflict, a half-removed folder, and skips the expected onnxruntime line", () => {
    expect(
      probes.parsePipCheck(
        [
          MISSING,
          CONFLICT,
          HALF,
          "faster-whisper 1.2.1 requires onnxruntime, which is not installed.",
          "No broken requirements found.",
        ].join("\n"),
      ),
    ).toEqual([
      {
        kind: "missing",
        package: "nvidia-cublas-cu12",
        version: "12.9.2.10",
        requirement: "nvidia-cuda-nvrtc-cu12",
        name: "nvidia-cuda-nvrtc-cu12",
      },
      {
        kind: "conflict",
        package: "chromadb",
        version: "1.5.9",
        requirement: "numpy>=2.1",
        name: "numpy",
        have: "1.26.4",
      },
      { kind: "invalid", folder: "~umpy", dir: "C:\\F\\runtime\\.venv\\Lib\\site-packages" },
    ]);
    expect(probes.parsePipCheck("No broken requirements found.")).toEqual([]);
  });

  it("skips the onnxruntime line only while a GPU or DirectML build provides the module", () => {
    const ORT = "faster-whisper 1.2.1 requires onnxruntime, which is not installed.";
    const missing = {
      kind: "missing",
      package: "faster-whisper",
      version: "1.2.1",
      requirement: "onnxruntime",
      name: "onnxruntime",
    };
    // A GPU or DirectML build is installed (any spelling of its name): the line is expected and skipped.
    expect(probes.parsePipCheck(ORT, { "onnxruntime-gpu": "1.32.0", numpy: "2.3.0" })).toEqual([]);
    expect(probes.parsePipCheck(ORT, { onnxruntime_directml: "1.24.4" })).toEqual([]);
    // No ONNX Runtime build at all: a real missing requirement, reported (and so repaired).
    expect(probes.parsePipCheck(ORT, { numpy: "2.3.0" })).toEqual([missing]);
    expect(probes.parsePipCheck(ORT, {})).toEqual([missing]);
    // A listed name with no version is not installed.
    expect(probes.parsePipCheck(ORT, { "onnxruntime-gpu": "" })).toEqual([missing]);
    // Without a pip list the old reading stays.
    expect(probes.parsePipCheck(ORT)).toEqual([]);
  });

  it("Doctor's row reads pip list only when that line is there, and reports it when no build provides onnxruntime", () => {
    const ORT = "faster-whisper 1.2.1 requires onnxruntime, which is not installed.";
    const py = "C:\\F\\runtime\\.venv\\Scripts\\python.exe";
    const runWith =
      (list: unknown[] | null, calls: string[][]) => (_exe: string, args: string[]) => {
        calls.push(args);
        if (args.includes("list"))
          return list ? { status: 0, stdout: JSON.stringify(list) } : { status: 1, stdout: "" };
        return { status: 1, stdout: `${ORT}\n` };
      };
    const none: string[][] = [];
    const bare = probes.pipCheckRow(py, {
      run: runWith([{ name: "numpy", version: "2.3.0" }], none),
    });
    expect(bare.ok).toBe(false);
    expect(bare.found).toContain("requires onnxruntime, which is not installed");
    expect(none.some((a) => a.includes("list"))).toBe(true);
    const gpu: string[][] = [];
    expect(
      probes.pipCheckRow(py, {
        run: runWith([{ name: "onnxruntime-gpu", version: "1.32.0" }], gpu),
      }).ok,
    ).toBe(true);
    // pip list that does not answer keeps the line skipped, as before.
    expect(probes.pipCheckRow(py, { run: runWith(null, []) }).ok).toBe(true);
    // A pip check with no onnxruntime line never asks pip list.
    const quiet: string[][] = [];
    probes.pipCheckRow(py, {
      run: (_exe: string, args: string[]) => {
        quiet.push(args);
        return { status: 0, stdout: "No broken requirements found." };
      },
    });
    expect(quiet.some((a) => a.includes("list"))).toBe(false);
  });

  it("setup's pip check passes the venv's pip list, so a venv with no ONNX Runtime is not read as consistent", () => {
    const setup = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../scripts/setup-python.cjs"),
      "utf8",
    );
    const body = setup.slice(setup.indexOf("function pipCheckNow()"));
    const now = body.slice(0, body.indexOf("\n}\n"));
    expect(now).toContain("const installed = installedVersions();");
    expect(now).toContain("Object.keys(installed).length ? installed : undefined");
  });

  it("scopes an issue among the optional engine packages as optional and anything touching another package as kernel", () => {
    const optional = new Set<string>();
    expect(probes.pipIssueScope(probes.parsePipCheck(MISSING), optional)).toBe("optional");
    expect(probes.pipIssueScope(probes.parsePipCheck(CONFLICT), optional)).toBe("kernel");
    // a kernel package that needs an optional one touches the kernel set
    expect(
      probes.pipIssueScope(
        probes.parsePipCheck(
          "fastapi 0.1 requires nvidia-cuda-nvrtc-cu12, which is not installed.",
        ),
        optional,
      ),
    ).toBe("kernel");
    // a half-removed folder and a line nobody can read are never guessed harmless
    expect(probes.pipIssueScope(probes.parsePipCheck(HALF), optional)).toBe("kernel");
    expect(probes.pipIssueScope(probes.parsePipCheck("something odd"), optional)).toBe("kernel");
    // the Install Manager bundles are optional packages, read from the engine tables, not written here
    expect(probes.optionalPackageNames().has("nvidia-cublas-cu12")).toBe(true);
  });

  it("makes the row: optional is its own id and never required, a kernel conflict is required, both name the pip command", () => {
    const run = (out: string) => () => ({ status: 1, stdout: out });
    const py = "C:\\F\\runtime\\.venv\\Scripts\\python.exe";
    const optional = probes.pipCheckRow(py, { run: run(`${MISSING}\n`), optional: new Set() });
    expect(optional).toMatchObject({
      id: "pip-check-optional",
      required: false,
      ok: false,
      noticeId: "pip-check-optional",
      scope: "optional",
    });
    expect(optional.fix).toBe(
      `${py} -m pip install "nvidia-cuda-nvrtc-cu12" (nvidia-cublas-cu12 12.9.2.10 declares nvidia-cuda-nvrtc-cu12 and it is not installed)`,
    );
    const kernel = probes.pipCheckRow(py, { run: run(`${CONFLICT}\n`), optional: new Set() });
    expect(kernel).toMatchObject({
      id: "pip-check",
      required: true,
      blocker: true,
      scope: "kernel",
    });
    expect(optional.blocker).toBeUndefined();
    expect(kernel.fix).toContain('-m pip install "numpy>=2.1"');
    expect(kernel.fix).toContain("numpy 1.26.4 is installed");
    const half = probes.pipCheckRow(py, { run: run(`${HALF}\n`), optional: new Set() });
    expect(half.fix).toContain("delete the leftover folders that start with ~umpy");
    expect(
      probes.pipCheckRow(py, {
        run: () => ({ status: 0, stdout: "No broken requirements found." }),
      }),
    ).toMatchObject({ id: "pip-check", ok: true, required: true });
  });

  it("is a required item of step 4 for a kernel conflict and a later item for an optional one (the shared readiness rules)", () => {
    expect(categories.blocksBuild({ id: "package:pip-check", stage: 4 })).toBe(true);
    expect(categories.blocksBuild({ id: "package:pip-check-optional", stage: 4 })).toBe(false);
    expect(categories.blocksBuild({ id: "pip-check", phase: "runtimes" })).toBe(true);
    expect(categories.blocksBuild({ id: "pip-check-optional", phase: "runtimes" })).toBe(false);
  });
});

describe("Doctor repairs a pip check row with ways that can address it", () => {
  const mkRow = (id: string, extra: Row = {}): Row => ({
    id,
    name: "Python packages consistent (pip check)",
    phase: "runtimes",
    group: "python-packages",
    required: id === "pip-check",
    blocker: false,
    ok: false,
    intentional: false,
    skipped: null,
    found: "x requires y, which is not installed",
    want: "every installed package satisfies the requirements of the others",
    fix: 'python -m pip install "y"',
    owner: false,
    setupStep: 4,
    ...extra,
  });
  const ctx = () => ({ runId: "r1", platform: "win32", env: {}, root, repo: root });
  const harness = (status: number, stderrTail = "") => {
    const spawn = vi.fn(async () => ({ status, stderrTail }));
    const probe = vi.fn(async (ids: string[]) => ids.map((id) => mkRow(id)));
    return {
      spawn,
      deps: {
        spawn,
        probe,
        log: () => {},
        recordNotice: () => {},
        clearStamp: () => {},
        readNotices: () => [],
        runStartedAt: () => 0,
        refreshPath: () => false,
      },
    };
  };
  const entry = () => doctorFix.CATALOGUE.find((e: Row) => e["id"] === "runtimes");

  it("does not repeat the package installs: its ways install exactly what pip check names, then the declared set", () => {
    const rungs = entry().rungs(ctx(), [mkRow("pip-check")]);
    expect(rungs).toHaveLength(2);
    expect(rungs[0].label).toMatch(/exactly what pip check names.*SHA-256 from PyPI/);
    expect(rungs[1].label).toMatch(/declared set that owns the package/);
    expect(rungs[0].steps[0].args).toContain("--pip-check");
    expect(rungs[1].steps[0].args).toEqual(
      expect.arrayContaining(["--pip-check", "--method", "declared"]),
    );
    // an environment row that is not a pip check keeps the ladder it had
    expect(entry().rungs(ctx(), [mkRow("python-core-imports")])[0].label).toMatch(
      /--phase runtimes/,
    );
  });

  it("stops the ladder at once when a way says nothing here can settle the failure (status 3): one attempt, not three", async () => {
    const h = harness(3, "[FRIDAY] no engine step and no requirements file declares y");
    const ledger = await doctorFix.runFixes([mkRow("pip-check")], ctx(), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(ledger.actions.runtimes.attempts).toHaveLength(1);
    const row = ledger.rows[0];
    expect(row.state).toBe("STILL BROKEN");
    expect(row.blocker).toBe(true);
    expect(row.why).toContain("no engine step");
  });

  it("tries the second way after a plain failure, then stops: two attempts, never the package installs", async () => {
    const h = harness(1, "[FRIDAY] pip could not install them");
    const ledger = await doctorFix.runFixes([mkRow("pip-check")], ctx(), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(ledger.actions.runtimes.attempts.map((a: Row) => a["label"])).toEqual(
      entry()
        .rungs(ctx(), [mkRow("pip-check")])
        .map((r: Row) => r["label"]),
    );
  });

  it("an optional pip check row that stays open is not a blocker", async () => {
    const h = harness(3, "[FRIDAY] no engine step declares y");
    const ledger = await doctorFix.runFixes([mkRow("pip-check-optional")], ctx(), h.deps);
    expect(ledger.rows[0].blocker).toBe(false);
  });

  it("says the exact pip command as the next action, never the Python download page", () => {
    const row = mkRow("pip-check", {
      fix: '"C:\\F\\runtime\\.venv\\Scripts\\python.exe" -m pip install "nvidia-cuda-nvrtc-cu12" (nvidia-cublas-cu12 12.9.2.10 declares it)',
    });
    const next = doctorFix.afterAttemptNext(null, { platform: "win32" }, [], row, ["x"]);
    expect(next).toContain('-m pip install "nvidia-cuda-nvrtc-cu12"');
    expect(next).not.toMatch(/python\.org|Add python\.exe/);
  });

  it("names a pip command for every python-packages and pip row without its own fix (no Python download for a package)", () => {
    const pip = doctorFix.afterAttemptNext(null, { platform: "win32" }, [], {
      id: "pip",
      phase: "runtimes",
      blocker: true,
      ok: false,
    });
    expect(pip).toContain("-m ensurepip --upgrade");
    const pkgs = doctorFix.afterAttemptNext(null, { platform: "win32" }, [], {
      id: "python-core-imports",
      group: "python-packages",
      phase: "runtimes",
      blocker: true,
      ok: false,
    });
    expect(pkgs).toContain("-m pip install -r kernel");
    expect(pkgs).not.toMatch(/python\.org/);
    // the interpreter itself still names its official page
    expect(
      doctorFix.afterAttemptNext(null, { platform: "win32" }, [], {
        id: "python",
        phase: "runtimes",
        group: "python-runtime",
        blocker: true,
        ok: false,
      }),
    ).toContain("https://www.python.org/downloads/windows/");
  });
});

describe.skipIf(process.platform === "win32")(
  "setup-python --pip-check with an injected pip (Linux emulation)",
  () => {
    /** A fake venv python: `pip check` prints what the state file says, `pip install` clears it. */
    function fakeVenv(checkOutput: string, installFixes = true) {
      const ws = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pipcheck-ws-"));
      const bin = path.join(ws, "runtime", ".venv", "bin");
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(ws, "check.txt"), `${checkOutput}\n`);
      fs.writeFileSync(
        path.join(bin, "python"),
        [
          "#!/bin/bash",
          `echo "$@" >> "${ws}/calls.log"`,
          'case "$*" in',
          `  "-m pip check"*) if [ -f "${ws}/fixed" ]; then echo "No broken requirements found."; exit 0; fi; cat "${ws}/check.txt"; exit 1;;`,
          '  *"pip list"*) echo "[]";;',
          `  *"pip install"*) ${installFixes ? `touch "${ws}/fixed"` : "exit 1"};;`,
          "esac",
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      return ws;
    }
    const run = (ws: string, ...args: string[]) =>
      spawnSync(
        process.execPath,
        [path.resolve(__dirname, "../../scripts/setup-python.cjs"), "--pip-check", ...args],
        {
          encoding: "utf8",
          timeout: 120_000,
          env: { ...process.env, FRIDAY_WORKSPACE_ROOT: ws, FRIDAY_ROOT: ws, FRIDAY_OFFLINE: "" },
        },
      );
    const calls = (ws: string) => fs.readFileSync(path.join(ws, "calls.log"), "utf8");
    const notices = (ws: string): Row[] => {
      try {
        const doc = JSON.parse(
          fs.readFileSync(path.join(ws, "runtime", "setup-notices.json"), "utf8"),
        );
        return Array.isArray(doc) ? doc : (doc.notices ?? doc.items ?? []);
      } catch {
        return [];
      }
    };

    it("installs exactly what pip check names, checks again and passes (exit 0)", () => {
      const ws = fakeVenv(
        "nvidia-cublas-cu12 12.9.2.10 requires nvidia-cuda-nvrtc-cu12, which is not installed.",
      );
      try {
        const out = run(ws);
        expect(out.status, out.stdout + out.stderr).toBe(0);
        expect(calls(ws)).toContain("nvidia-cuda-nvrtc-cu12");
        expect(out.stdout).toContain("pip check passes now");
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });

    it("exits 3 when pip check says something no install can settle, and installs nothing", () => {
      const ws = fakeVenv("the moon is in the wrong phase");
      try {
        const out = run(ws);
        expect(out.status, out.stdout + out.stderr).toBe(3);
        expect(calls(ws)).not.toContain("pip install");
        expect(out.stderr).toContain("no install can settle");
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });

    it("the declared method exits 3 when no engine step and no requirements file owns the package", () => {
      const ws = fakeVenv("mystery-pkg 1.0 requires other-mystery, which is not installed.");
      try {
        const out = run(ws, "--method", "declared");
        expect(out.status, out.stdout + out.stderr).toBe(3);
        expect(out.stderr).toContain("no engine step and no requirements file declares");
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });

    it("a pip that cannot install is a real failure (exit 1) recorded as a notice with the exact pip command, never a pass", () => {
      const ws = fakeVenv("mystery-pkg 1.0 requires other-mystery, which is not installed.", false);
      try {
        const out = run(ws);
        expect(out.status, out.stdout + out.stderr).toBe(1);
        const found = notices(ws).find((n) => n["id"] === "package:pip-check");
        expect(found, JSON.stringify(notices(ws))).toBeTruthy();
        expect(String(found?.["repair"])).toContain('-m pip install "other-mystery"');
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    });
  },
);
