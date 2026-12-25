/**
 * Build guards: a re-run while FRIDAY from release\win-unpacked is open, the free space on the build drive, the packaged
 * self-check offline and against the packaged launcher, the closing hints, and the one build path in package.json.
 * Everything is injected: no Windows, no network, no real process is touched.
 */
import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const pipeline = require(path.join(ROOT, "scripts/build-pipeline.cjs")) as any;

const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `friday-guard-${name}-`));

describe("a re-run while FRIDAY from release is still open", () => {
  it("only lists processes on Windows, and matches by folder path, not by image name", () => {
    const calls: string[][] = [];
    const run = (_cmd: string, args: string[]) => {
      calls.push(args);
      return {
        status: 0,
        stdout: "4120|FRIDAY.exe\r\n77|Uninstall FRIDAY.exe\r\nbad\r\n999|self.exe\r\n",
      };
    };
    expect(pipeline.processesUnder("/x/release", { platform: "linux", run })).toEqual([]);
    expect(calls).toHaveLength(0);
    const found = pipeline.processesUnder("C:\\f\\release", { platform: "win32", run, pid: 999 });
    expect(found).toEqual([
      { pid: 4120, name: "FRIDAY.exe" },
      { pid: 77, name: "Uninstall FRIDAY.exe" },
    ]);
    expect(calls[0]?.join(" ")).toMatch(/ExecutablePath/);
    expect(calls[0]?.join(" ")).toMatch(/StartsWith/);
  });

  it("stops each found process by pid (tree), never by image name", () => {
    const seen: [string, string[]][] = [];
    const run = (cmd: string, args: string[]) => {
      seen.push([cmd, args]);
      return cmd === "powershell" ? { status: 0, stdout: "4120|FRIDAY.exe\n" } : { status: 0 };
    };
    const names = pipeline.stopProcessesUnder("C:\\f\\release", { platform: "win32", run });
    expect(names).toEqual(["FRIDAY.exe"]);
    const kill = seen.find(([cmd]) => cmd === "taskkill");
    expect(kill?.[1]).toEqual(["/pid", "4120", "/T", "/F"]);
    expect(seen.some(([, args]) => args.includes("/IM"))).toBe(false);
  });

  it("turns a locked removal into a message that names what to close", () => {
    const busy = Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    expect(() =>
      pipeline.cleanOutputs("/r", {
        platform: "linux",
        log: () => undefined,
        remove: () => {
          throw busy;
        },
      }),
    ).toThrow(/Close FRIDAY \(release\\win-unpacked\).*run the build again/s);
    const other = new Error("boom");
    expect(() =>
      pipeline.cleanOutputs("/r", {
        platform: "linux",
        log: () => undefined,
        remove: () => {
          throw other;
        },
      }),
    ).toThrow("boom");
  });

  it("waits longer for a scanner to let go before it reports a locked folder", () => {
    const busy = Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    const lines: string[] = [];
    let calls = 0;
    const removed: string[] = [];
    pipeline.cleanOutputs("/r", {
      platform: "linux",
      log: (line: string) => lines.push(line),
      remove: (dir: string) => {
        calls += 1;
        // the first removal of release\ fails, the second (the longer wait) succeeds; dist-desktop is clear at once
        if (calls === 1) throw busy;
        removed.push(path.basename(dir));
      },
    });
    expect(removed).toEqual(["release", "dist-desktop"]);
    expect(
      lines.filter((l) => l.includes("waiting up to 15 s for antivirus or Explorer")),
    ).toHaveLength(1);
    // the real remover's longer budget is about 15 s of linear back-off, and the short one is untouched
    const budget = pipeline.REMOVE_PATIENT_OPTIONS;
    expect(
      budget.retryDelay * ((budget.maxRetries * (budget.maxRetries + 1)) / 2),
    ).toBeGreaterThanOrEqual(15000);
    expect(pipeline.REMOVE_OPTIONS.maxRetries).toBe(5);
    // a failure that stays locked after the long wait still names what to close
    expect(() =>
      pipeline.cleanOutputs("/r", {
        platform: "linux",
        log: () => undefined,
        remove: () => {
          throw busy;
        },
        removePatiently: () => {
          throw busy;
        },
      }),
    ).toThrow(/Close FRIDAY/);
  });

  it("clears release and dist-desktop when nothing is locked", () => {
    const removed: string[] = [];
    pipeline.cleanOutputs("/r", {
      platform: "linux",
      log: () => undefined,
      remove: (dir: string) => removed.push(path.basename(dir)),
    });
    expect(removed).toEqual(["release", "dist-desktop"]);
  });
});

describe("free space on the drive the build writes to", () => {
  it("stops a Windows build with the drive, the free and the needed size", () => {
    const text = pipeline.buildDiskProblem("C:\\src\\FRIDAY", {
      platform: "win32",
      freeBytes: () => 3e9,
    });
    expect(text).toMatch(/free 3\.0 GB on .*the build needs \d+ GB/);
  });

  it("passes with enough space, an unknown size, and on other systems", () => {
    const need = pipeline.BUILD_NEED_GB * 1e9;
    expect(pipeline.buildDiskProblem("C:\\s", { platform: "win32", freeBytes: () => need })).toBe(
      "",
    );
    expect(pipeline.buildDiskProblem("C:\\s", { platform: "win32", freeBytes: () => null })).toBe(
      "",
    );
    expect(pipeline.buildDiskProblem("/s", { platform: "linux", freeBytes: () => 1 })).toBe("");
  });

  it("counts the old release and dist-desktop the build deletes first as free space", () => {
    const sized = (bytes: Record<string, number>) => (dir: string) =>
      bytes[path.basename(dir)] ?? 0;
    expect(
      pipeline.buildDiskProblem("C:\\s", {
        platform: "win32",
        freeBytes: () => 12e9,
        outputBytes: sized({ release: 4e9 }),
      }),
    ).toBe("");
    expect(
      pipeline.buildDiskProblem("C:\\s", {
        platform: "win32",
        freeBytes: () => 12e9,
        outputBytes: sized({ release: 1e9, "dist-desktop": 0.5e9 }),
      }),
    ).toMatch(/free 13\.5 GB on .*the build needs/);
  });

  it("runs before the first step of the prepare phase", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    const at = source.indexOf('if (phase === "prepare-environment") {');
    const block = source.slice(at, at + 400);
    expect(block.indexOf("buildDiskProblem(root)")).toBeGreaterThan(-1);
    expect(block.indexOf("buildDiskProblem(root)")).toBeLessThan(block.indexOf("applyBuildCache"));
  });
});

describe("the packaged self-check", () => {
  const body = Buffer.from("pack");
  const sha = crypto.createHash("sha256").update(body).digest("hex");
  const pack = (id: string) => ({
    id,
    tier: "bundled",
    sha256: sha,
    bytes: body.length,
    license: "MIT",
  });
  function layout(withMcp = true) {
    const root = tmp("selfcheck");
    const unpack = path.join(root, "win-unpacked");
    const files = [
      "resources/toolchain/python-embed/pack.bin",
      "resources/toolchain/get-pip/pack.bin",
      "resources/speech/whisper-cpp/pack.bin",
      ...(withMcp ? ["resources/app.asar.unpacked/electron/friday-mcp.cjs"] : []),
    ];
    for (const rel of files) {
      fs.mkdirSync(path.dirname(path.join(unpack, rel)), { recursive: true });
      fs.writeFileSync(path.join(unpack, rel), body);
    }
    const manifest = {
      budgetBytes: 1000,
      packs: [{ ...pack("python-embed"), version: "3.13.5" }, pack("get-pip"), pack("whisper-cpp")],
    };
    return { root, unpack, manifest };
  }
  const input = (
    l: ReturnType<typeof layout>,
    extra: Record<string, unknown>,
    seen: string[][],
  ) => ({
    platform: "win32",
    root: l.root,
    unpackDir: l.unpack,
    manifest: l.manifest,
    extract: () => undefined,
    runner: (probe: { name: string; command: string[]; cwd: string; expect?: string }) => {
      seen.push([probe.name, ...probe.command, probe.cwd]);
      return { status: 0, stdout: probe.expect || "ok" };
    },
    ...extra,
  });

  it("does not download pip when the build is offline (option or FRIDAY_OFFLINE)", () => {
    for (const extra of [{ offline: true }, { env: { FRIDAY_OFFLINE: "1" } }]) {
      const l = layout();
      const seen: string[][] = [];
      try {
        const detail = pipeline.runPackagedSelfCheck(input(l, extra, seen));
        expect(seen.some((row) => row[0] === "get-pip")).toBe(false);
        expect(detail).toContain("get-pip not run: offline");
        expect(detail).toContain("python ok");
      } finally {
        fs.rmSync(l.root, { recursive: true, force: true });
      }
    }
  });

  it("still probes get-pip on an online build", () => {
    const l = layout();
    const seen: string[][] = [];
    try {
      pipeline.runPackagedSelfCheck(input(l, { env: {} }, seen));
      expect(seen.some((row) => row[0] === "get-pip")).toBe(true);
    } finally {
      fs.rmSync(l.root, { recursive: true, force: true });
    }
  });

  it("runs the mcp probe from the packaged app.asar.unpacked copy", () => {
    const l = layout();
    const seen: string[][] = [];
    try {
      pipeline.runPackagedSelfCheck(input(l, { offline: true }, seen));
      const mcp = seen.find((row) => row[0] === "mcp") as string[];
      const dir = path.join(l.unpack, "resources", "app.asar.unpacked", "electron");
      expect(mcp[2]).toBe(path.join(dir, "friday-mcp.cjs"));
      expect(mcp[3]).toBe(dir);
      expect(mcp[3]).not.toBe(l.root);
    } finally {
      fs.rmSync(l.root, { recursive: true, force: true });
    }
  });

  it("fails when the packaged launcher is missing, even if the checkout has one", () => {
    const l = layout(false);
    try {
      expect(() => pipeline.runPackagedSelfCheck(input(l, { offline: true }, []))).toThrow(
        /mcp failed: .*friday-mcp\.cjs is missing from the packaged app/,
      );
    } finally {
      fs.rmSync(l.root, { recursive: true, force: true });
    }
  });
});

describe("the closing hints follow what was built", () => {
  function table(files: string[], unpacked = false) {
    const root = tmp("ready");
    const release = path.join(root, "release");
    fs.mkdirSync(release, { recursive: true });
    for (const name of files) fs.writeFileSync(path.join(release, name), "x");
    if (unpacked) {
      fs.mkdirSync(path.join(release, "win-unpacked"), { recursive: true });
      fs.writeFileSync(path.join(release, "win-unpacked", "FRIDAY.exe"), "x");
    }
    const options = { from: pipeline.PHASES[0], through: pipeline.PHASES.at(-1) };
    const report = {
      ok: true,
      phases: pipeline.PHASES.map((name: string) => ({ name, status: "ok", detail: "" })),
    };
    try {
      return pipeline
        .readySummary(options, report, root, fs, { env: { COLUMNS: "120" }, hash: () => "abc" })
        .join("\n");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("Setup only: an Install hint and no Portable hint", () => {
    const text = table(["FRIDAY-Setup-1.2.5.8.exe"], true);
    expect(text).toMatch(/Install\s*:/);
    expect(text).not.toMatch(/Portable\s*:/);
    expect(text).toContain("ready to install");
  });

  it("Portable only: a Portable hint and no Install hint", () => {
    const text = table(["FRIDAY-Portable-1.2.5.8.exe"], true);
    expect(text).toMatch(/Portable\s*:/);
    expect(text).not.toMatch(/Install\s*:/);
  });

  it("both files: both hints", () => {
    const text = table(["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"], true);
    expect(text).toMatch(/Install\s*:/);
    expect(text).toMatch(/Portable\s*:/);
  });

  it("unpacked folder only: says where it is and does not claim an installer", () => {
    const text = table([], true);
    expect(text).toMatch(/Run\s*:.*win-unpacked/);
    expect(text).not.toMatch(/Install\s*:|Portable\s*:/);
    expect(text).not.toContain("ready to install");
    expect(text).toContain("FRIDAY BUILD READY");
  });
});

describe("one guarded build path", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  it("build:exe goes through the pipeline, like desktop:build", () => {
    expect(pkg.scripts["build:exe"]).toContain("scripts/build-pipeline.cjs");
    expect(pkg.scripts["build:exe"]).not.toContain("builder/cli.mjs");
  });
  it("the builder CLI exe step (and so friday:release) runs the pipeline, not the bare packer", () => {
    const cli = fs.readFileSync(path.join(ROOT, "builder/cli.mjs"), "utf8");
    const exe = cli.slice(cli.indexOf("  exe() {"), cli.indexOf("  zip() {"));
    expect(exe).toContain("scripts/build-pipeline.cjs");
    expect(exe).not.toMatch(/run\("node scripts\/electron-pack\.cjs/);
    expect(exe).not.toContain("npm run build:desktop");
  });
});

describe("packing runs under an idle and a hard time limit", () => {
  function withActivityStub(status: number) {
    const activity = require(path.join(ROOT, "scripts/with-activity.cjs")) as any;
    const original = activity.withActivityCommand;
    const calls: Array<{ args: string[]; timing: Record<string, unknown> }> = [];
    activity.withActivityCommand = (
      _label: string,
      _watch: string[],
      _cmd: string,
      args: string[],
      _opts: unknown,
      timing: Record<string, unknown>,
    ) => {
      calls.push({ args, timing });
      return { status };
    };
    return { calls, restore: () => (activity.withActivityCommand = original) };
  }

  it("hands electron-pack.cjs 15 min idle and 90 min hard to the live line; other steps keep no limit", () => {
    const root = tmp("pack-limits");
    const stub = withActivityStub(0);
    try {
      expect(pipeline.runNode("scripts/electron-pack.cjs", [], root, { childEnv: {} })).toEqual({
        notice: false,
      });
      pipeline.runNode("scripts/verify-deps.cjs", [], root, {});
    } finally {
      stub.restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
    expect(stub.calls[0]!.args[0]).toBe(path.join(root, "scripts/electron-pack.cjs"));
    expect(stub.calls[0]!.timing).toEqual({
      summary: true,
      idleMs: 15 * 60_000,
      hardMs: 90 * 60_000,
    });
    expect(stub.calls[1]!.timing).toEqual({ summary: true });
    expect(pipeline.STEP_LIMITS["scripts/electron-pack.cjs"]).toEqual({
      idleMs: 15 * 60_000,
      hardMs: 90 * 60_000,
    });
  });

  it("a pack stopped by its limit fails and says so; any other exit keeps its plain failure", () => {
    const root = tmp("pack-stopped");
    const stopped = withActivityStub(124);
    try {
      expect(() =>
        pipeline.runNode("scripts/electron-pack.cjs", [], root, { childEnv: {} }),
      ).toThrow(
        /electron-pack\.cjs failed \(124\): stopped by its time limit \(no progress for 15 min, or 90 min in all\)/,
      );
    } finally {
      stopped.restore();
    }
    const failed = withActivityStub(2);
    try {
      expect(() =>
        pipeline.runNode("scripts/electron-pack.cjs", [], root, { childEnv: {} }),
      ).toThrow(/^scripts\/electron-pack\.cjs failed \(2\)$/);
    } finally {
      failed.restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
