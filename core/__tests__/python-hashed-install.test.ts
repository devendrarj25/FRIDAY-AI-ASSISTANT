/**
 * Python packages install from pinned hashes and a hashed wheel cache: the closure pip resolves is written down with the
 * SHA-256 the index names and installed with --require-hashes; a verified wheel of an earlier run is reused and a half
 * download resumes instead of starting again; every package leaves one ledger record. Everything is injected: no network,
 * no pip, temp folders only, no dependence on today's date.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const engines = require_(path.join(root, "electron/engine-install.cjs"));
const pythonRuntime = require_(path.join(root, "scripts/python-runtime.cjs"));
const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-hashed-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const item = (name: string, version: string, digest: string, url?: string, extra = {}) => ({
  metadata: { name, version },
  is_direct: false,
  download_info: {
    url: url ?? `https://files.pythonhosted.org/${name}-${version}-py3-none-any.whl`,
    archive_info: { hashes: { sha256: digest } },
  },
  ...extra,
});

describe("hashedLinesFromReport", () => {
  it("writes one pinned line per package, from the SHA-256 the index named", () => {
    const out = engines.hashedLinesFromReport({
      install: [
        item("fastapi", "0.165.1", "a".repeat(64)),
        item("Pydantic", "2.14.0", "B".repeat(64)),
      ],
    });
    expect(out.unhashed).toEqual([]);
    expect(out.lines).toEqual([
      `fastapi==0.165.1 --hash=sha256:${"a".repeat(64)}`,
      `Pydantic==2.14.0 --hash=sha256:${"b".repeat(64)}`,
    ]);
  });
  it("names what cannot be pinned: a source archive, a direct URL, a missing or malformed digest", () => {
    const out = engines.hashedLinesFromReport({
      install: [
        item(
          "sdist-only",
          "1.0",
          "a".repeat(64),
          "https://files.pythonhosted.org/sdist-only-1.0.tar.gz",
        ),
        item("local", "1.0", "a".repeat(64), undefined, { is_direct: true }),
        item("nodigest", "1.0", ""),
        item("short", "1.0", "abc"),
        item("fine", "1.0", "c".repeat(64)),
      ],
    });
    expect(out.unhashed).toEqual(["sdist-only", "local", "nodigest", "short"]);
    expect(out.lines).toHaveLength(1);
  });
  it("an empty or unreadable report pins nothing", () => {
    expect(engines.hashedLinesFromReport(null)).toEqual({ lines: [], unhashed: [] });
    expect(engines.hashedLinesFromReport({ install: [] })).toEqual({ lines: [], unhashed: [] });
  });
});

describe("hashedKernelInstall and installWithMethods in setup-python", () => {
  const text = setup.slice(
    setup.indexOf("function hashedKernelInstall("),
    setup.indexOf("const voiceNames = new Set"),
  );
  const installer = setup.slice(
    setup.indexOf("function installWithMethods("),
    setup.indexOf("// A requirement line may end"),
  );
  type Out = {
    done: boolean;
    failed?: boolean;
    nothing?: boolean;
    reason?: string;
    count?: number;
  };
  const harness = (opts: {
    report?: unknown;
    dryStatus?: number;
    installStatus?: number;
    dry?: (args: string[]) => { status: number; stderr?: string };
    files?: Record<string, string>;
    onnx?: { gpu: { name: string; version: string }[]; plain: boolean };
  }) => {
    const dir = tmp();
    const calls: string[][] = [];
    const logs: string[] = [];
    const written: Record<string, string> = {};
    const fs = {
      mkdirSync: () => undefined,
      rmSync: () => undefined,
      readFileSync: (file: string) => {
        if (opts.files && file in opts.files) return opts.files[file];
        if (opts.report === undefined) throw new Error("no report");
        return JSON.stringify(opts.report);
      },
      writeFileSync: (f: string, body: string) => (written[path.basename(f)] = body),
    };
    const make = new Function(
      "engineTables",
      "capture",
      "run",
      "log",
      "fs",
      "path",
      "root",
      "python",
      "base",
      "quietPip",
      "upgradeDue",
      "pipMethods",
      "pipHitHardLimit",
      "takeUpgradeSnapshot",
      "notice",
      "PIP_HARD_STOP_TEXT",
      "console",
      "uvPinnedInstall",
      "prefetchWheelhouse",
      "runtime",
      "onnxBefore",
      `let upgradeTried = false; let pipHardStopped = false;\n${text}\nreturn { hashedKernelInstall, tried: () => upgradeTried };`,
    );
    const made = make(
      () => engines,
      (_e: string, args: string[]) => (
        calls.push(args),
        opts.dry ? opts.dry(args) : { status: opts.dryStatus ?? 0 }
      ),
      (_e: string, args: string[]) => (calls.push(args), { status: opts.installStatus ?? 0 }),
      (l: string) => logs.push(l),
      fs,
      path,
      dir,
      "python",
      [
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "--upgrade-strategy",
        "only-if-needed",
      ],
      {},
      true,
      (extra: string[]) => [{ label: "PyPI wheels only", args: ["m1", ...extra] }],
      () => false,
      () => undefined,
      () => undefined,
      "stopped",
      { error: () => undefined },
      () => false, // uv is not on this PC: pip's methods run
      () => null, // no parallel wheel fetch in this harness
      pythonRuntime,
      opts.onnx ?? { gpu: [], plain: false }, // default: a CPU-only PC, the closure is pinned as it is
    );
    return { ...made, calls, logs, written };
  };

  it("never pins the CPU onnxruntime wheel over a GPU or DirectML build; a CPU-only PC still gets it", () => {
    const report = {
      install: [
        item("onnxruntime", "1.30.0", "b".repeat(64)),
        item("fastapi", "0.165.1", "a".repeat(64)),
      ],
    };
    for (const name of ["onnxruntime-gpu", "onnxruntime-directml"]) {
      const h = harness({ report, onnx: { gpu: [{ name, version: "1.32.0" }], plain: false } });
      h.hashedKernelInstall(["-r", "req.txt"], { what: "kernel requirements" });
      expect(h.written["kernel-pinned.txt"]).toBe(
        `fastapi==0.165.1 --hash=sha256:${"a".repeat(64)}\n`,
      );
    }
    const cpu = harness({ report });
    cpu.hashedKernelInstall(["-r", "req.txt"], { what: "kernel requirements" });
    expect(cpu.written["kernel-pinned.txt"]).toContain("onnxruntime==1.30.0");
  });

  it("resolves once without installing, then installs the pinned list with --require-hashes --no-deps", () => {
    const h = harness({ report: { install: [item("fastapi", "0.165.1", "a".repeat(64))] } });
    const out: Out = h.hashedKernelInstall(["-r", "req.txt"], { what: "kernel requirements" });
    expect(out).toMatchObject({ done: true, count: 1 });
    const [dry, put] = h.calls;
    expect(dry).toEqual(
      expect.arrayContaining(["--dry-run", "--report", "--only-binary=:all:", "--upgrade"]),
    );
    expect(put).toEqual(expect.arrayContaining(["--require-hashes", "--no-deps", "-r"]));
    expect(h.written["kernel-pinned.txt"]).toBe(
      `fastapi==0.165.1 --hash=sha256:${"a".repeat(64)}\n`,
    );
    expect(h.tried()).toBe(true);
    expect(h.logs.join("\n")).toMatch(/1 wheels, each checked against its SHA-256/);
  });
  it("nothing to install is a finished check, not a failure", () => {
    const h = harness({ report: { install: [] } });
    expect(h.hashedKernelInstall(["-r", "req.txt"], {})).toMatchObject({
      done: true,
      nothing: true,
    });
    expect(h.calls).toHaveLength(1);
    expect(h.tried()).toBe(true);
  });
  it("a set that cannot be pinned is not installed unpinned here: the caller is told why", () => {
    const sdist = item("x", "1", "a".repeat(64), "https://files.pythonhosted.org/x-1.tar.gz");
    expect(
      harness({ report: { install: [sdist] } }).hashedKernelInstall(["-r", "r"], {}),
    ).toMatchObject({
      done: false,
      reason: expect.stringMatching(/no pinned wheel for x/),
    });
    expect(harness({ dryStatus: 1 }).hashedKernelInstall(["-r", "r"], {})).toMatchObject({
      done: false,
      reason: expect.stringMatching(/could not resolve a wheel/),
    });
    expect(harness({}).hashedKernelInstall(["-r", "r"], {})).toMatchObject({ done: false });
  });
  const pinTail = (call: string[]) => call[call.indexOf("-r") + 1] ?? "";
  const pyAutoGuiError =
    "ERROR: Could not find a version that satisfies the requirement PyAutoGUI>=0.9.54 (from versions: none)";

  it("one source-only package no longer drops the whole list: the rest stays SHA-256 pinned and the package is left to pip", () => {
    const h = harness({
      report: { install: [item("fastapi", "0.165.1", "a".repeat(64))] },
      files: { "req.txt": "fastapi>=0.1\nPyAutoGUI>=0.9.54\nrequests\n" },
      dry: (args) =>
        args.some((a) => a === "req.txt") ? { status: 1, stderr: pyAutoGuiError } : { status: 0 },
    });
    const out = h.hashedKernelInstall(["-r", "req.txt"], { what: "capability packages" }) as Out & {
      leftover?: string[];
    };
    expect(out).toMatchObject({ done: true, count: 1, leftover: ["PyAutoGUI>=0.9.54"] });
    // The resolution was repeated without the requirement pip named, and the install stays --require-hashes --no-deps.
    const resolves = h.calls.filter((c: string[]) => c.includes("--dry-run"));
    expect(resolves).toHaveLength(2);
    expect(h.written["kernel-resolvable.txt"]).toBe("fastapi>=0.1\nrequests\n");
    expect(h.calls.at(-1)).toEqual(expect.arrayContaining(["--require-hashes", "--no-deps"]));
    expect(pinTail(h.calls.at(-1)!)).toMatch(/kernel-pinned\.txt$/);
    expect(h.written["kernel-pinned.txt"]).toBe(
      `fastapi==0.165.1 --hash=sha256:${"a".repeat(64)}\n`,
    );
    const said = h.logs.join("\n");
    expect(said).toMatch(/NOTE 1 of 3 capability packages has no wheel on PyPI \(PyAutoGUI\)/);
    expect(said).toMatch(/not hash-checked; the other 1 wheels are SHA-256 checked/);
  });

  it("a requirement that fails only through a dependency is found by resolving the roots one at a time", () => {
    // eslint-disable-next-line prefer-const
    let h: ReturnType<typeof harness>;
    const dry = (args: string[]) => {
      if (args.includes("req.txt"))
        return { status: 1, stderr: "ERROR: No matching distribution found for pytweening" };
      // The one-root check fails for the root that needs pytweening; the final resolution passes.
      if (args.some((a) => /kernel-root-check/.test(a)))
        return { status: /toolkit-a/.test(h.written["kernel-root-check.txt"] ?? "") ? 1 : 0 };
      return { status: 0 };
    };
    h = harness({
      report: { install: [item("fastapi", "0.165.1", "a".repeat(64))] },
      files: { "req.txt": "fastapi\ntoolkit-a\n" },
      dry,
    });
    expect(h.hashedKernelInstall(["-r", "req.txt"], {})).toMatchObject({
      done: true,
      leftover: ["toolkit-a"],
    });
    expect(h.written["kernel-resolvable.txt"]).toBe("fastapi\n");
  });

  it("when every requirement fails, or the list is not a plain -r file, the old 'cannot be pinned' answer stays and says what pip said", () => {
    const all = harness({
      files: { "req.txt": "PyAutoGUI>=0.9.54\n" },
      dry: () => ({ status: 1, stderr: pyAutoGuiError }),
    });
    expect(all.hashedKernelInstall(["-r", "req.txt"], {})).toMatchObject({
      done: false,
      reason: expect.stringMatching(
        /could not resolve a wheel for every package \(Could not find a version that satisfies the requirement PyAutoGUI/,
      ),
    });
    const spec = harness({ dry: () => ({ status: 1, stderr: pyAutoGuiError }) });
    expect(spec.hashedKernelInstall(["PyAutoGUI>=0.9.54"], {})).toMatchObject({ done: false });
  });

  it("a hash-free package inside a resolved closure is left to pip too, never the whole closure", () => {
    const sdist = item(
      "legacy",
      "1",
      "a".repeat(64),
      "https://files.pythonhosted.org/legacy-1.tar.gz",
    );
    const h = harness({ report: { install: [item("fastapi", "0.165.1", "a".repeat(64)), sdist] } });
    expect(h.hashedKernelInstall(["-r", "r"], { what: "kernel requirements" })).toMatchObject({
      done: true,
      leftover: ["legacy"],
    });
  });

  it("installWithMethods hands the leftover to plain pip after the pinned install, and a mismatch is still never retried unpinned", () => {
    expect(installer).toMatch(/pinned\.leftover\?\.length/);
    expect(installer).toMatch(/unhashed: true/);
    expect(installer.indexOf("if (pinned.failed) return false;")).toBeLessThan(
      installer.indexOf("pinned.leftover"),
    );
  });

  it("a pinned install that fails stays failed: it is never retried without the hashes", () => {
    const h = harness({
      report: { install: [item("fastapi", "0.165.1", "a".repeat(64))] },
      installStatus: 1,
    });
    expect(h.hashedKernelInstall(["-r", "r"], {})).toMatchObject({ done: true, failed: true });
  });
  it("installWithMethods tries the pinned road first, never for hashed, forced or --no-deps installs, and says what falls back", () => {
    expect(installer).toMatch(/typeof hashedKernelInstall === "function"/);
    expect(installer).toMatch(/--\(require-hashes\|force-reinstall\|no-deps\)/);
    expect(installer).toMatch(/cannot be pinned by SHA-256/);
    expect(installer).toMatch(/not hash-checked by FRIDAY/);
    expect(installer.indexOf("hashedKernelInstall(extra")).toBeLessThan(
      installer.indexOf("pipMethods(extra)"),
    );
  });
});

describe("the hashed wheel cache of installPinnedWheels", () => {
  const body = "wheel-bytes";
  const plan = {
    ok: true,
    lines: [`pkg==1.0 --hash=sha256:${sha(body)}`],
    wheels: [
      {
        dist: "pkg",
        version: "1.0",
        name: "pkg-1.0-py3-none-any.whl",
        bytes: body.length,
        sha256: sha(body),
        url: "https://files.pythonhosted.org/pkg-1.0-py3-none-any.whl",
      },
    ],
  };
  const bundle = { id: "t", parts: [{}], conflicts: [], verifyImport: "" };
  const wheelDir = (r: string) => path.join(r, "runtime", "installers", "pip-pins", "t", "wheels");
  const run = async (r: string, extra: Record<string, unknown> = {}) => {
    const pip: string[][] = [];
    const out = await engines.installPinnedWheels(
      r,
      bundle,
      plan,
      { exe: "python", prefix: [] },
      {
        exec: async (_e: string, args: string[]) => (pip.push(args), { code: 0, output: "" }),
        freeze: async () => new Map(),
        ...extra,
      },
    );
    return { out, pip };
  };

  it("a verified wheel of an earlier run is kept and the plan's other leftovers are removed, a .part is kept to resume", async () => {
    const r = tmp();
    mkdirSync(wheelDir(r), { recursive: true });
    writeFileSync(path.join(wheelDir(r), plan.wheels[0]!.name), body);
    writeFileSync(path.join(wheelDir(r), "old-0.1-py3-none-any.whl"), "stale");
    writeFileSync(path.join(wheelDir(r), `${plan.wheels[0]!.name}.part`), "half");
    writeFileSync(path.join(wheelDir(r), "old-0.1-py3-none-any.whl.part"), "half");
    await run(r);
    expect(existsSync(path.join(wheelDir(r), plan.wheels[0]!.name))).toBe(true);
    expect(existsSync(path.join(wheelDir(r), "old-0.1-py3-none-any.whl"))).toBe(false);
    expect(existsSync(path.join(wheelDir(r), "old-0.1-py3-none-any.whl.part"))).toBe(false);
    expect(existsSync(path.join(wheelDir(r), `${plan.wheels[0]!.name}.part`))).toBe(true);
  });

  it("warm: a cached wheel is not downloaded again and pip download is not run; a missing one comes from the resumable downloader", async () => {
    const r = tmp();
    mkdirSync(wheelDir(r), { recursive: true });
    writeFileSync(path.join(wheelDir(r), plan.wheels[0]!.name), body);
    const fetched: string[] = [];
    const download = async (url: string, dest: string) => (
      fetched.push(url),
      writeFileSync(dest, body)
    );
    const cached = await run(r, { warm: true, download });
    expect(fetched).toEqual([]);
    expect(cached.pip.some((a) => a.includes("download"))).toBe(false);
    expect(cached.pip.some((a) => a.includes("install") && a.includes("--require-hashes"))).toBe(
      true,
    );
    rmSync(wheelDir(r), { recursive: true, force: true });
    const fresh = await run(r, { warm: true, download });
    expect(fetched).toEqual([plan.wheels[0]!.url]);
    expect(fresh.pip.some((a) => a.includes("download"))).toBe(false);
    expect(fresh.out.ok).toBe(true);
  });

  it("warm that cannot fetch falls back to pip download; without warm the downloader is never touched", async () => {
    const r = tmp();
    const download = async () => {
      throw new Error("offline");
    };
    const failed = await run(r, { warm: true, download });
    expect(failed.pip.some((a) => a.includes("download"))).toBe(true);
    const plain = await run(tmp(), {
      download: async () => {
        throw new Error("must not run");
      },
    });
    expect(plain.pip.some((a) => a.includes("download"))).toBe(true);
  });
});

describe("setup-python records every package it installed or checked", () => {
  it("writes pip:<name> with action, version, newest, checkedAt and runId, and one inventory path for the venv", () => {
    const start = setup.indexOf("function recordPipPackages(");
    const code = setup.slice(start, setup.indexOf("\n}\n", start) + 3);
    const items: Record<string, any> = {};
    const inventory: Record<string, any> = {};
    const dir = tmp();
    const req = path.join(dir, "requirements.txt");
    writeFileSync(req, "fastapi>=0.165.1\nuvicorn>=0.40\nnewpkg>=1\nnot-installed>=1\n");
    const made = new Function(
      "noticeRoot",
      "require",
      "fs",
      "path",
      "engineTables",
      "olderVersion",
      "parsePins",
      "sitePackagesDir",
      "process",
      "pipBefore",
      "countText",
      `${code}\nreturn recordPipPackages;`,
    )(
      () => dir,
      () => ({
        setItem: (id: string, patch: any) => ((items[id] = patch), true),
        recordInventory: (id: string, entry: any) => ((inventory[id] = entry), true),
      }),
      { existsSync: () => true },
      path,
      () => engines,
      (a: string, b: string) => engines.comparePep440(a, b) < 0,
      (file: string) =>
        readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => ({ name: l.split(">=")[0], spec: l })),
      () => "/venv/Lib/site-packages",
      { env: { FRIDAY_RUN_ID: "run-7" } },
      { fastapi: "0.160.0", uvicorn: "0.41.0" },
      require_(path.join(root, "scripts/console-table.cjs")).countText,
    );
    made([req], {
      installedNow: { FastAPI: "0.165.1", uvicorn: "0.41.0", newpkg: "1.0" },
      newest: { uvicorn: "0.42.0", fastapi: "1.0.0rc1" },
      checked: true,
    });
    expect(items["pip:fastapi"]).toMatchObject({
      action: "update",
      version: "0.165.1",
      newest: "0.165.1",
      runId: "run-7",
      kind: "package",
    });
    expect(items["pip:uvicorn"]).toMatchObject({ action: "reuse", newest: "0.42.0" });
    expect(items["pip:newpkg"]).toMatchObject({ action: "install" });
    expect(items["pip:not-installed"]).toBeUndefined();
    expect(items["pip:fastapi"].checkedAt).toMatch(/^20\d\d-/);
    expect(inventory["pip:venv"]).toMatchObject({
      home: "friday-python-env",
      path: "/venv/Lib/site-packages",
      version: "3 packages",
    });
  });
});
