/**
 * One build recipe. The CMD wrapper, FRIDAY Release, and FRIDAY Test Build
 * must run these phases in this order. Named differences are options.
 */
import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const pipeline = require(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  PHASES: string[];
  PHASE_COMMANDS: Record<string, string[]>;
  GITHUB_ASSET_LIMIT: number;
  parseArgs: (argv: string[]) => {
    channel: string;
    targets: string[];
    version: string;
    publish: boolean;
    from: string;
    through: string;
    strict: boolean;
  };
  assertNotSkipped: (phase: string, detail: string, options: { strict?: boolean }) => void;
  selectedPhases: (options: { from: string; through: string }) => string[];
  commandsFor: (phases?: string[]) => string[];
  installerBounds: (manifest: { budgetBytes: number; packs: unknown[] }) => {
    floor: number;
    ceiling: number;
    assetLimit: number;
  };
  assertPackagedLayout: (input: {
    releaseDir: string;
    manifest: unknown;
    targets: string[];
    env?: Record<string, string | undefined>;
  }) => {
    ok: boolean;
  };
  runtimeSmokePlan: (manifest?: unknown) => {
    python: { command: string[] };
    getPip: { command: string[] } | null;
    whisper: { command: string[] };
    sandbox: { command: string[] };
    mcp: { command: string[]; expect: string; also?: string };
    node: { command: string[] } | null;
    model: { kind: string; file: string } | null;
  };
};

const stage = require(path.join(ROOT, "scripts/stage-toolchain.cjs")) as {
  stagePlan: (manifest: unknown) => {
    packs: { id: string; dest: string; bytes: number }[];
    sum: number;
  };
};

function manifest() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "config/toolchain-manifest.json"), "utf8"));
}

/** The decimal bytes the resolver records for each bundled pack of a build (config pins no size; sums stay in the budget). */
const RESOLVED_BYTES: Record<string, number> = {
  "python-embed": 11_000_000,
  "get-pip": 2_500_000,
  "node-win": 31_000_000,
  "whisper-cpp": 4_500_000,
  "ggml-base": 148_000_000,
};

/** The manifest as the build sees it after the resolver ran: each bundled pack carries its address, digest and size. */
function resolvedManifest() {
  const data = manifest() as { budgetBytes: number; packs: Array<Record<string, unknown>> };
  for (const pack of data.packs) {
    if (pack["tier"] !== "bundled") continue;
    const id = String(pack["id"]);
    pack["url"] = `https://example.invalid/${id}/pack.bin`;
    pack["sha256"] = crypto.createHash("sha256").update(id).digest("hex");
    pack["bytes"] = RESOLVED_BYTES[id];
    pack["digestSource"] = "official";
  }
  return data;
}

describe("build pipeline", () => {
  it("lists one phase order for every caller", () => {
    expect(pipeline.PHASES).toEqual([
      "prepare-environment",
      "verify-versions",
      "stage-toolchain",
      "build-renderer",
      "package",
      "packaged-requires",
      "sign-hook",
      "manifest",
      "verify-artifacts",
      "verify-boot",
      "readiness",
      "packaged-self-check",
      "installer-smoke",
    ]);
    const flat = pipeline.commandsFor();
    expect(flat.indexOf("scripts/check-engines.cjs")).toBeLessThan(
      flat.indexOf("scripts/release-engine.cjs heal"),
    );
    expect(flat.indexOf("scripts/release-engine.cjs heal")).toBeLessThan(
      flat.indexOf("scripts/release-engine.cjs verify"),
    );
    expect(flat.indexOf("scripts/packaged-requires.cjs")).toBeGreaterThan(
      flat.indexOf("scripts/electron-pack.cjs"),
    );
    expect(flat.indexOf("scripts/packaged-requires.cjs")).toBeLessThan(
      flat.indexOf("scripts/readiness-test.cjs --pack"),
    );
    expect(flat.indexOf("scripts/verify-build.cjs")).toBeLessThan(
      flat.indexOf("scripts/readiness-test.cjs --pack"),
    );
    expect(flat).toContain("npm ci --no-audit --no-fund");
    expect(flat).toContain("scripts/windows-installer-smoke.ps1");
    expect(flat).toContain("python.exe -m pip --version");
    expect(flat.indexOf("scripts/readiness-test.cjs --pack")).toBeLessThan(
      flat.indexOf("python.exe -m pip --version"),
    );
  });

  it("parses the owner-facing targets and the named differences", () => {
    const cmd = pipeline.parseArgs([
      "node",
      "build-pipeline.cjs",
      "--channel",
      "production",
      "dir",
    ]);
    expect(cmd.channel).toBe("production");
    expect(cmd.targets).toEqual(["dir"]);
    const test = pipeline.parseArgs([
      "node",
      "build-pipeline.cjs",
      "--channel",
      "test",
      "--version",
      "1.0.1.2-test.4",
      "--targets",
      "nsis,portable",
      "--publish",
    ]);
    expect(test.channel).toBe("test");
    expect(test.version).toBe("1.0.1.2-test.4");
    expect(test.publish).toBe(true);
    expect(test.targets).toEqual(["nsis", "portable"]);
    expect(() => pipeline.parseArgs(["node", "x", "--channel", "beta"])).toThrow(/channel/);
  });

  it("--strict turns a skipped phase into a failure; without it a skip stays allowed", () => {
    const strict = pipeline.parseArgs(["node", "x", "--strict"]);
    const loose = pipeline.parseArgs(["node", "x"]);
    expect(strict).toMatchObject({ strict: true });
    expect(loose).toMatchObject({ strict: false });
    const skip = "not run: the installer check runs on Windows when an NSIS target was packaged";
    expect(() => pipeline.assertNotSkipped("installer-smoke", skip, strict)).toThrow(
      /installer-smoke did not run/,
    );
    expect(() => pipeline.assertNotSkipped("installer-smoke", skip, loose)).not.toThrow();
    expect(() =>
      pipeline.assertNotSkipped("installer-smoke", "installer smoke passed", strict),
    ).not.toThrow();
  });

  it("a partial range is still the same phase list, not a second recipe", () => {
    const options = pipeline.parseArgs([
      "node",
      "x",
      "--from",
      "build-renderer",
      "--through",
      "package",
    ]);
    expect(pipeline.selectedPhases(options)).toEqual(["build-renderer", "package"]);
  });

  it("derives the installer floor from the toolchain budget and stays under 2 GiB", () => {
    // The config pins no size: the floor follows what the resolver recorded for this build.
    const bounds = pipeline.installerBounds(resolvedManifest());
    const plan = stage.stagePlan(resolvedManifest());
    expect(plan.sum).toBe(Object.values(RESOLVED_BYTES).reduce((total, bytes) => total + bytes, 0));
    expect(plan.sum).toBeLessThan(manifest().budgetBytes);
    // A manifest nothing resolved plans no bytes and so no floor (the build resolves first).
    expect(stage.stagePlan(manifest()).sum).toBe(0);
    expect(bounds.floor).toBe(Math.floor(plan.sum * 0.7));
    expect(bounds.ceiling).toBeLessThan(pipeline.GITHUB_ASSET_LIMIT);
    expect(bounds.floor).toBeGreaterThan(100_000_000);
    expect(bounds.assetLimit).toBe(2147483648);
  });

  it("copies staged packs into resources/<dest>, not a nested resources folder", async () => {
    const yaml = require("js-yaml") as { load: (text: string) => unknown };
    const { getFileMatchers } = require("app-builder-lib/out/fileMatcher.js") as {
      getFileMatchers: (
        config: unknown,
        name: string,
        destination: string,
        options: Record<string, unknown>,
      ) => Array<{
        from: string;
        to: string;
        isEmpty: () => boolean;
        prependPattern: (pattern: string) => void;
        createFilter: () => (file: string, stat: { isDirectory: () => boolean }) => boolean;
      }>;
    };
    const { copyDir } = require("builder-util/out/fs.js") as {
      copyDir: (
        src: string,
        destination: string,
        options?: { filter?: (file: string, stat: { isDirectory: () => boolean }) => boolean },
      ) => Promise<void>;
    };
    const config = yaml.load(fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8"));
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "friday-extra-"));
    for (const rel of [
      "resources/toolchain/python-embed/pack.bin",
      "resources/speech/whisper-cpp/pack.bin",
      "resources/icons/friday.ico",
    ]) {
      const file = path.join(project, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(rel));
    }
    const resourcesDir = path.join(project, "win-unpacked", "resources");
    const matchers = getFileMatchers(config, "extraResources", resourcesDir, {
      macroExpander: (value: string) => value,
      customBuildOptions: {},
      globalOutDir: path.join(project, "out"),
      defaultSrc: project,
    });
    const resourcesMatcher = matchers.find(
      (matcher) => matcher.from === path.join(project, "resources"),
    );
    expect(resourcesMatcher, "resources extraResource").toBeTruthy();
    expect(resourcesMatcher?.to).toBe(resourcesDir);
    if (!resourcesMatcher) throw new Error("resources extraResource missing");
    if (resourcesMatcher.isEmpty()) resourcesMatcher.prependPattern("**/*");
    await copyDir(resourcesMatcher.from, resourcesMatcher.to, {
      filter: resourcesMatcher.createFilter(),
    });
    for (const rel of [
      "toolchain/python-embed/pack.bin",
      "speech/whisper-cpp/pack.bin",
      "icons/friday.ico",
    ]) {
      expect(fs.existsSync(path.join(resourcesDir, rel)), rel).toBe(true);
      expect(fs.existsSync(path.join(resourcesDir, "resources", rel)), `nested ${rel}`).toBe(false);
    }
    const main = fs.readFileSync(path.join(ROOT, "electron/main.cjs"), "utf8");
    expect(main).toContain('path.join(process.resourcesPath || "", "icons", "friday.ico")');
  });

  it("rejects a small installer and a missing staged pack", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pack-"));
    const release = path.join(root, "release");
    fs.mkdirSync(release, { recursive: true });
    const body = Buffer.alloc(64, 1);
    fs.writeFileSync(path.join(release, "FRIDAY-Setup-1.0.1.2.exe"), body);
    fs.writeFileSync(path.join(release, "FRIDAY-Portable-1.0.1.2.exe"), body);
    const data = manifest();
    expect(() =>
      pipeline.assertPackagedLayout({
        releaseDir: release,
        manifest: data,
        targets: ["nsis", "portable"],
      }),
    ).toThrow(/refusing a small EXE/);

    const plan = stage.stagePlan(data);
    for (const pack of plan.packs) {
      const dir = path.join(release, "win-unpacked", "resources", pack.dest, pack.id);
      fs.mkdirSync(dir, { recursive: true });
      // A sparse file of the pinned size: the layout check compares every pack.bin with the manifest.
      const file = path.join(dir, "pack.bin");
      fs.writeFileSync(file, "");
      fs.truncateSync(file, pack.bytes);
    }
    const big = Buffer.alloc(boundsSafe(data), 2);
    fs.writeFileSync(path.join(release, "FRIDAY-Setup-1.0.1.2.exe"), big);
    fs.writeFileSync(path.join(release, "FRIDAY-Portable-1.0.1.2.exe"), big);
    // The offline Python wheelhouse is a required pack of the app too.
    expect(() =>
      pipeline.assertPackagedLayout({
        releaseDir: release,
        manifest: data,
        targets: ["nsis", "portable"],
        env: {},
      }),
    ).toThrow(/wheelhouse/);
    const wheelDir = path.join(release, "win-unpacked", "resources", "toolchain", "wheelhouse");
    fs.mkdirSync(wheelDir, { recursive: true });
    fs.writeFileSync(path.join(wheelDir, "pack.bin"), Buffer.alloc(8));
    try {
      expect(
        pipeline.assertPackagedLayout({
          releaseDir: release,
          manifest: data,
          targets: ["nsis", "portable"],
          env: {},
        }).ok,
      ).toBe(true);
    } finally {
      // The two fake installers are over 140 MB each: never leave them in the temp folder.
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("names the clean-runner probes for Python, whisper.cpp, and the sandbox", () => {
    const plan = pipeline.runtimeSmokePlan();
    expect(plan.python.command).toEqual(["python.exe", "-m", "pip", "--version"]);
    expect(plan.getPip?.command).toEqual(["python.exe", "get-pip.py"]);
    expect(plan.mcp.also).toBe("FRIDAY is not running");
    expect(plan.whisper.command[0]).toContain("whisper-cli");
    expect(plan.sandbox.command[0]).toBe("python.exe");
    expect(plan.mcp.command).toEqual(["node", "electron/friday-mcp.cjs"]);
    expect(plan.mcp.expect).toBe("initialize");
    expect(plan.node?.command).toEqual(["node.exe", "--version"]);
    expect(plan.model?.kind).toBe("header");
    expect(plan.model?.file).toBe("ggml-base.bin");
  });

  it("keeps the CMD pack, FRIDAY Release, and FRIDAY Test Build on one phase list", () => {
    const cmd = fs.readFileSync(path.join(ROOT, "scripts/build-windows.cmd"), "utf8");
    const release = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
    const testBuild = fs.readFileSync(path.join(ROOT, ".github/workflows/test-build.yml"), "utf8");
    expect(cmd).toContain("--channel production");
    expect(cmd).not.toContain("--from");
    expect(cmd).not.toContain("--through");
    // Both workflows build through the friday-build action, which runs the wrapper through verify-versions and
    // then from stage-toolchain.
    const action = fs.readFileSync(
      path.join(ROOT, ".github/actions/friday-build/action.yml"),
      "utf8",
    );
    expect(action).toContain("--through verify-versions");
    expect(action).toContain("--from stage-toolchain");
    for (const src of [release, testBuild]) {
      expect(src).toContain("uses: ./.github/actions/friday-build");
    }
    expect(release).toMatch(/channel: production\n\s+caller: release\n/);
    expect(testBuild).toMatch(/channel: test\n\s+caller: test\n/);
    const head = pipeline.selectedPhases({
      from: "prepare-environment",
      through: "verify-versions",
    });
    const tail = pipeline.selectedPhases({ from: "stage-toolchain", through: "installer-smoke" });
    expect([...head, ...tail]).toEqual(pipeline.PHASES);
  });

  it("points the CMD wrapper and the npm pack scripts at this pipeline", () => {
    const cmd = fs.readFileSync(path.join(ROOT, "scripts/build-windows.cmd"), "utf8");
    expect(cmd).toContain("build-pipeline.cjs");
    expect(cmd).toContain("Node.js at the engines floor of package.json");
    expect(cmd).not.toMatch(/Node\.js \d+\.\d+\.\d+/);
    expect(cmd).not.toContain('if exist "release\\"');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    for (const name of ["build:all", "release:package", "build:portable"]) {
      expect(pkg.scripts[name], name).toContain("scripts/build-pipeline.cjs");
    }
    const source = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    expect(source).toContain("npm cache verify");
    expect(source).toContain("registry.npmjs.org");
    expect(source).toContain("CSC_LINK");
    expect(source).toContain("unsigned build");
    expect(source).toContain("sign-windows.ps1");
    expect(source.indexOf("scripts/release-engine.cjs heal")).toBeLessThan(
      source.indexOf("scripts/electron-pack.cjs"),
    );
    expect(cmd).toContain("%*");
    expect(source).toContain("FRIDAY_OFFLINE");
    expect(fs.readFileSync(path.join(ROOT, "scripts/stage-toolchain.cjs"), "utf8")).toContain(
      "offline build:",
    );
  });

  it("exports every win-spawn name the prepare step calls", () => {
    const spawn = require(path.join(ROOT, "scripts/win-spawn.cjs")) as Record<
      string,
      (...args: unknown[]) => { status: number | null }
    >;
    const source = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    const match = source.match(/const \{([^}]+)\} = require\("\.\/win-spawn\.cjs"\)/);
    expect(match).toBeTruthy();
    const names = String(match?.[1] || "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    expect(names).toContain("spawnDirect");
    for (const name of names) {
      expect(typeof spawn[name], name).toBe("function");
    }
    const spawnDirect = spawn["spawnDirect"];
    if (!spawnDirect) throw new Error("spawnDirect is not exported");
    const result = spawnDirect(process.execPath, ["-e", "process.exit(0)"]);
    expect(result.status).toBe(0);
  });

  it("passes a .cmd launch to cmd.exe without a second round of quotes", () => {
    const spawn = require(path.join(ROOT, "scripts/win-spawn.cjs")) as {
      windowsCmdInvocation: (
        cmd: string,
        args?: string[],
      ) => { file: string; args: string[]; windowsVerbatimArguments: boolean };
    };
    const cmd = "C:\\Program Files\\FRIDAY\\gh.cmd";
    const launch = spawn.windowsCmdInvocation(cmd, ["release", "view", "v1.1.1.2"]);
    expect(launch.windowsVerbatimArguments).toBe(true);
    expect(launch.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    const operand = launch.args[3] || "";
    expect(operand.startsWith('"')).toBe(true);
    expect(operand.endsWith('"')).toBe(true);
    const last = operand.lastIndexOf('"');
    const runnable = operand.slice(1, last) + operand.slice(last + 1);
    expect(runnable.startsWith(`"${cmd}"`)).toBe(true);
    expect(runnable).toContain('"release" "view" "v1.1.1.2"');
    const runnerCmd = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\friday-resume-8Yytwd\\gh.cmd";
    const rejected = spawn.windowsCmdInvocation(runnerCmd, ["release", "view", "v1.1.1.2"]);
    expect(rejected.args[3]).toBe(`""${runnerCmd}" "release" "view" "v1.1.1.2""`);
    expect(rejected.windowsVerbatimArguments).toBe(true);
  });

  it("skips the packaged self-check off Windows and fails a missing unpack", () => {
    const checker = pipeline as unknown as {
      runPackagedSelfCheck: (input: Record<string, unknown>) => string;
      signingStatusLines: (env?: NodeJS.ProcessEnv) => string[];
      parseArgs: (argv: string[]) => { offline: boolean };
    };
    expect(checker.runPackagedSelfCheck({ platform: "linux" })).toMatch(
      /^not run: the packaged self-check runs on Windows only/,
    );
    expect(() =>
      checker.runPackagedSelfCheck({
        platform: "win32",
        unpackDir: path.join(os.tmpdir(), "friday-missing-unpack"),
      }),
    ).toThrow(/packaged app directory is missing/);
    const secret = "pfx-password-must-not-appear";
    const lines = checker.signingStatusLines({ CSC_KEY_PASSWORD: secret });
    expect(lines.join("\n")).not.toContain(secret);
    expect(lines.join("\n")).toMatch(/SmartScreen/);
    const remover = pipeline as unknown as {
      REMOVE_OPTIONS: { maxRetries: number; retryDelay: number; force: boolean };
      removeTree: (target: string) => void;
    };
    expect(remover.REMOVE_OPTIONS.maxRetries).toBe(5);
    expect(remover.REMOVE_OPTIONS.retryDelay).toBe(100);
    const locked = fs.mkdtempSync(path.join(os.tmpdir(), "friday-rm-"));
    fs.writeFileSync(path.join(locked, "keep.txt"), "x");
    remover.removeTree(locked);
    expect(fs.existsSync(locked)).toBe(false);
    const offline = checker.parseArgs(["node", "x", "--offline"]);
    expect(offline.offline).toBe(true);
  });

  it("runs the packaged probes from an extracted layout and fails a bad probe", () => {
    const checker = pipeline as unknown as {
      runPackagedSelfCheck: (input: Record<string, unknown>) => string;
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-self-"));
    const unpack = path.join(root, "win-unpacked");
    const body = Buffer.from("pack");
    const sha = crypto.createHash("sha256").update(body).digest("hex");
    const manifest = {
      budgetBytes: 100,
      packs: [
        {
          id: "python-embed",
          tier: "bundled",
          sha256: sha,
          bytes: body.length,
          license: "MIT",
        },
        {
          id: "whisper-cpp",
          tier: "bundled",
          sha256: sha,
          bytes: body.length,
          license: "MIT",
        },
      ],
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
    const ran: string[] = [];
    const commands: string[][] = [];
    const detail = checker.runPackagedSelfCheck({
      platform: "win32",
      unpackDir: unpack,
      root,
      manifest,
      extract: (_pack: string, dest: string) => {
        if (dest.endsWith("python")) fs.writeFileSync(path.join(dest, "python.exe"), "");
        else {
          fs.mkdirSync(path.join(dest, "Release"), { recursive: true });
          fs.writeFileSync(path.join(dest, "Release", "whisper-cli.exe"), "");
        }
      },
      runner: (probe: { name: string; command?: string[]; stdin?: string; expect?: string }) => {
        ran.push(probe.name);
        commands.push(probe.command || []);
        if (probe.name === "mcp") expect(probe.stdin || "").toContain("initialize");
        return { status: 0, stdout: probe.expect || "ok" };
      },
    });
    expect(ran).toEqual(["python", "sandbox", "whisper", "mcp"]);
    expect(commands[0]).toEqual(["python.exe", "-m", "pip", "--version"]);
    expect(commands[1]?.[0]).toBe("python.exe");
    expect(commands[2]?.join(" ")).toMatch(/-h$/);
    // The probe runs the packaged copy (app.asar.unpacked), not the checkout's electron/friday-mcp.cjs.
    expect(commands[3]?.[1]).toBe(
      path.join(unpack, "resources", "app.asar.unpacked", "electron", "friday-mcp.cjs"),
    );
    expect(detail).toContain("python ok");
    expect(detail).toContain("mcp ok");
    expect(() =>
      checker.runPackagedSelfCheck({
        platform: "win32",
        unpackDir: unpack,
        root,
        manifest,
        workDir: path.join(root, "again"),
        extract: () => {},
        runner: (probe: { name: string }) => ({
          status: probe.name === "whisper" ? 1 : 0,
          stdout: "initialize",
        }),
      }),
    ).toThrow(/whisper failed \(1\): initialize/);
  });

  it("bootstraps pip from the pinned script and flattens the Node zip before the probes", () => {
    const checker = pipeline as unknown as {
      runPackagedSelfCheck: (input: Record<string, unknown>) => string;
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pip-"));
    const unpack = path.join(root, "win-unpacked");
    const body = Buffer.from("pack-bytes");
    const sha = crypto.createHash("sha256").update(body).digest("hex");
    const pack = (id: string) => ({
      id,
      tier: "bundled",
      sha256: sha,
      bytes: body.length,
      license: "MIT",
    });
    const manifest = {
      budgetBytes: 1000,
      packs: [
        { ...pack("python-embed"), version: "3.13.5" },
        pack("get-pip"),
        pack("whisper-cpp"),
        pack("node-win"),
      ],
    };
    for (const rel of [
      "resources/toolchain/python-embed/pack.bin",
      "resources/toolchain/get-pip/pack.bin",
      "resources/speech/whisper-cpp/pack.bin",
      "resources/app.asar.unpacked/electron/friday-mcp.cjs",
      "resources/toolchain/node-win/pack.bin",
    ]) {
      const file = path.join(unpack, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
    const commands: string[][] = [];
    const detail = checker.runPackagedSelfCheck({
      platform: "win32",
      unpackDir: unpack,
      root,
      manifest,
      extract: (_packFile: string, dest: string) => {
        if (dest.endsWith("python")) fs.writeFileSync(path.join(dest, "python.exe"), "");
        else if (dest.endsWith("whisper")) fs.writeFileSync(path.join(dest, "whisper-cli.exe"), "");
        else if (dest.endsWith("node")) {
          const nested = path.join(dest, "node-v22.23.5-win-x64");
          fs.mkdirSync(nested, { recursive: true });
          fs.writeFileSync(path.join(nested, "node.exe"), "");
        }
      },
      runner: (probe: {
        name: string;
        command?: string[];
        cwd?: string;
        expect?: string;
        stdin?: string;
      }) => {
        commands.push(probe.command || []);
        if (probe.name === "node" && probe.cwd) {
          expect(fs.existsSync(path.join(probe.cwd, "node.exe"))).toBe(true);
        }
        if (probe.name === "mcp") expect(probe.stdin || "").toContain("initialize");
        return { status: 0, stdout: probe.expect || "ok" };
      },
    });
    const pythonDir = path.join(root, "self-check", "python");
    expect(fs.readFileSync(path.join(pythonDir, "get-pip.py")).equals(body)).toBe(true);
    // The stem comes from the pack that was staged (3.13.5), never from a typed minor or the series FRIDAY takes now.
    const pth = fs.readFileSync(path.join(pythonDir, "python313._pth"), "utf8");
    expect(pth).toContain("python313.zip");
    expect(pth).toMatch(/^import site$/m);
    expect(pth).not.toMatch(/^#import site/m);
    expect(commands[0]).toEqual(["python.exe", "get-pip.py"]);
    expect(commands[1]).toEqual(["python.exe", "-m", "pip", "--version"]);
    expect(commands.map((command) => command.join(" ")).join("\n")).toContain("whisper-cli.exe -h");
    expect(detail).toContain("get-pip ok");
    expect(detail).toContain("python ok");
    expect(detail).toContain("node ok");
  });

  it("runs the speech self-test with the bundled Python and names why it failed", () => {
    const checker = pipeline as unknown as {
      runPackagedSelfCheck: (input: Record<string, unknown>) => string;
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-stt-check-"));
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
    const run = (speech: { status: number; stdout: string }, workDir: string) =>
      checker.runPackagedSelfCheck({
        platform: "win32",
        unpackDir: unpack,
        root,
        manifest,
        workDir: path.join(root, workDir),
        extract: (_pack: string, dest: string) => {
          if (dest.endsWith("python")) fs.writeFileSync(path.join(dest, "python.exe"), "");
          else fs.writeFileSync(path.join(dest, "whisper-cli.exe"), "");
        },
        runner: (probe: { name: string; command?: string[]; expect?: string }) => {
          if (probe.name !== "stt-self-test") return { status: 0, stdout: probe.expect || "ok" };
          expect(probe.command?.slice(1)).toEqual([stt, "--self-test"]);
          return speech;
        },
      });
    expect(run({ status: 0, stdout: '{"ok": true}' }, "ok")).toContain("stt-self-test ok");
    expect(run({ status: 1, stdout: '{"skipped": "no model"}' }, "skip")).toContain(
      "stt-self-test not run",
    );
    expect(() =>
      run({ status: 1, stdout: "ModuleNotFoundError: No module named 'voice_runtime'" }, "broken"),
    ).toThrow(/stt-self-test failed \(1\): .*voice_runtime/);
    // The verdict is the JSON answer, not the word "skipped": stt.py writes `"skipped": false` on every real run.
    expect(run({ status: 0, stdout: '{"ok": true, "skipped": false}' }, "real")).toContain(
      "stt-self-test ok",
    );
    expect(run({ status: 0, stdout: '{"ok": true, "skipped": false}' }, "real2")).not.toContain(
      "not run",
    );
    expect(() =>
      run(
        { status: 1, stdout: '{"ok": false, "skipped": false, "error": "model-missing: x"}' },
        "fail",
      ),
    ).toThrow(/stt-self-test failed \(1\): .*model-missing/);
    // A crash whose log line holds "skipped" before its traceback is a failure, never a skip.
    expect(() =>
      run(
        {
          status: 1,
          stdout:
            "stt: decode patch skipped: X\nTraceback (most recent call last):\nRuntimeError: boom",
        },
        "crash",
      ),
    ).toThrow(/stt-self-test failed \(1\): .*boom/);
    // Exit 0 with no answer, or an answer that is not ok, is not a pass.
    expect(() => run({ status: 0, stdout: "av is not installed; skipped" }, "noanswer")).toThrow(
      /stt-self-test failed \(0, no answer\)/,
    );
    expect(() => run({ status: 0, stdout: '{"ok": false, "skipped": false}' }, "notok")).toThrow(
      /stt-self-test failed \(0, ok is not true\)/,
    );
    // A skip names its cause from the answer.
    expect(
      run(
        {
          status: 0,
          stdout:
            'noise\n{"ok": true, "skipped": true, "reason": "faster-whisper is not installed"}',
        },
        "skip2",
      ),
    ).toContain("stt-self-test not run (faster-whisper is not installed)");
    expect(run({ status: 1, stdout: '{"skipped": "no model"}' }, "skip3")).toContain(
      "stt-self-test not run (no model)",
    );
    // The bare packaged Python (pip only) once answered audio-invalid with exit 1: that answer stays a failure here,
    // and kernel/stt.py now answers the missing wheel as a named skip, which keeps 12/13 a pass with its cause.
    expect(() =>
      run(
        {
          status: 1,
          stdout: '{"ok": false, "skipped": false, "local": true, "sttClass": "audio-invalid"}',
        },
        "audio-invalid",
      ),
    ).toThrow(/stt-self-test failed \(1\): .*audio-invalid/);
    expect(
      run(
        {
          status: 0,
          stdout:
            '{"ok": true, "skipped": true, "local": true, "reason": "numpy and faster-whisper are not installed", "engine": "none"}',
        },
        "bare-python",
      ),
    ).toContain("stt-self-test not run (numpy and faster-whisper are not installed)");
    expect(
      run(
        {
          status: 0,
          stdout: '{"ok": true, "skipped": true, "reason": "numpy is not installed"}',
        },
        "numpy-only",
      ),
    ).toContain("stt-self-test not run (numpy is not installed)");
  });

  it("proves the packed wheelhouse resolves offline for the packaged Python, and says why when it does not run", () => {
    const checker = pipeline as unknown as {
      runPackagedSelfCheck: (input: Record<string, unknown>) => string;
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-wheelhouse-check-"));
    try {
      const unpack = path.join(root, "win-unpacked");
      const body = Buffer.from("pack-bytes");
      const sha = crypto.createHash("sha256").update(body).digest("hex");
      const pack = (id: string) => ({
        id,
        tier: "bundled",
        sha256: sha,
        bytes: body.length,
        license: "MIT",
      });
      const withPip = {
        budgetBytes: 1000,
        wheelhouse: { lock: "config/wheelhouse.lock.json", budgetBytes: 1000 },
        packs: [
          { ...pack("python-embed"), version: "3.13.5" },
          pack("get-pip"),
          pack("whisper-cpp"),
        ],
      };
      for (const rel of [
        "resources/toolchain/python-embed/pack.bin",
        "resources/toolchain/get-pip/pack.bin",
        "resources/speech/whisper-cpp/pack.bin",
        "resources/toolchain/wheelhouse/pack.bin",
        "resources/app.asar.unpacked/electron/friday-mcp.cjs",
      ]) {
        const file = path.join(unpack, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body);
      }
      const extractWith =
        (tags: string[]) =>
        (_pack: string, dest: string): void => {
          fs.mkdirSync(dest, { recursive: true });
          if (dest.endsWith("python")) fs.writeFileSync(path.join(dest, "python.exe"), "");
          else if (dest.endsWith("whisper"))
            fs.writeFileSync(path.join(dest, "whisper-cli.exe"), "");
          else if (dest.endsWith("wheelhouse")) {
            const wheels = [
              { filename: "a-1-py3-none-any.whl", tags: ["cp312", "cp313"] },
              { filename: "b-1-cp313-cp313-win_amd64.whl", tags: ["cp313"] },
              { filename: "c-1-cp312-cp312-win_amd64.whl", tags: ["cp312"] },
            ];
            fs.writeFileSync(
              path.join(dest, "wheelhouse.json"),
              JSON.stringify({ schema: 1, pythonTags: tags, wheels }),
            );
            for (const tag of tags) {
              fs.writeFileSync(path.join(dest, `requirements-${tag}.txt`), "");
              fs.writeFileSync(path.join(dest, `constraints-${tag}.txt`), "");
            }
          }
        };
      type Probe = { name: string; command?: string[]; cwd?: string; expect?: string };
      let n = 0;
      const run = (
        extra: Record<string, unknown>,
        answer: (probe: Probe) => { status: number; stdout: string } | undefined = () => undefined,
        tags = ["cp312", "cp313"],
      ) => {
        const seen: Probe[] = [];
        n += 1;
        const detail = checker.runPackagedSelfCheck({
          platform: "win32",
          unpackDir: unpack,
          root,
          manifest: withPip,
          env: {},
          workDir: path.join(root, `work-${n}`),
          extract: extractWith(tags),
          runner: (probe: Probe) => {
            seen.push(probe);
            return answer(probe) || { status: 0, stdout: probe.expect || "ok" };
          },
          ...extra,
        });
        return { detail, seen };
      };

      const online = run({});
      const names = online.seen.map((probe) => probe.name);
      expect(names).toContain("wheelhouse");
      // pip comes from get-pip and is proven by the python probe before the wheelhouse resolves.
      expect(names.indexOf("wheelhouse")).toBeGreaterThan(names.indexOf("get-pip"));
      expect(names.indexOf("wheelhouse")).toBeGreaterThan(names.indexOf("python"));
      const probe = online.seen.find((p) => p.name === "wheelhouse") as Probe;
      const command = probe.command || [];
      const house = path.join(root, `work-1`, "wheelhouse");
      expect(command[0]).toBe(path.join(root, "work-1", "python", "python.exe"));
      expect(command.slice(1, 4)).toEqual(["-m", "pip", "install"]);
      for (const flag of ["--dry-run", "--no-index", "--isolated", "--require-hashes"]) {
        expect(command).toContain(flag);
      }
      expect(command[command.indexOf("--find-links") + 1]).toBe(house);
      expect(command[command.indexOf("-r") + 1]).toBe(path.join(house, "requirements-cp313.txt"));
      expect(command[command.indexOf("-c") + 1]).toBe(path.join(house, "constraints-cp313.txt"));
      // Nothing in the probe can reach an index: no --index-url, no --extra-index-url.
      expect(command.join(" ")).not.toMatch(/index-url|https?:/);
      expect(online.detail).toContain("wheelhouse resolves (2 wheels, cp313)");

      // A wheelhouse pip cannot resolve fails the self-check with pip's own words.
      expect(() =>
        run({}, (p) =>
          p.name === "wheelhouse"
            ? { status: 1, stdout: "ERROR: ResolutionImpossible: numpy" }
            : undefined,
        ),
      ).toThrow(/packaged self-check: wheelhouse failed \(1\): .*ResolutionImpossible/);
      // A pack without the packaged Python's series is a failure, never a pass.
      expect(() => run({}, undefined, ["cp312"])).toThrow(
        /wheelhouse failed: the pack has no cp313 set for the packaged Python 3\.13\.5/,
      );
      // Offline: no pip, no probe, and the line says why.
      const offline = run({ offline: true });
      expect(offline.seen.some((p) => p.name === "wheelhouse")).toBe(false);
      expect(offline.detail).toContain("wheelhouse not run: offline build");
      // Switched off, or a manifest with no wheelhouse: nothing to prove.
      const off = run({ env: { FRIDAY_WHEELHOUSE: "0" } });
      expect(off.seen.some((p) => p.name === "wheelhouse")).toBe(false);
      expect(off.detail).toContain("wheelhouse not staged");
      const none = run({ manifest: { ...withPip, wheelhouse: undefined } });
      expect(none.seen.some((p) => p.name === "wheelhouse")).toBe(false);
      expect(none.detail).toContain("wheelhouse not staged");
      // No get-pip pack: the embeddable Python has no pip to resolve with.
      const noPip = run({
        manifest: { ...withPip, packs: withPip.packs.filter((p) => p.id !== "get-pip") },
      });
      expect(noPip.seen.some((p) => p.name === "wheelhouse")).toBe(false);
      expect(noPip.detail).toContain("wheelhouse not run: pip is not bundled in this build");
      // The committed manifest carries no Python version (the real build reads it): the series comes from the unpacked
      // embeddable Python itself (python313.zip), never a failure for want of a version.
      const unversioned = {
        ...withPip,
        packs: withPip.packs.map((p) =>
          p.id === "python-embed" ? { ...pack("python-embed") } : p,
        ),
      };
      const withStem =
        (stem: string | null) =>
        (file: string, dest: string): void => {
          extractWith(["cp312", "cp313"])(file, dest);
          if (stem && dest.endsWith("python")) fs.writeFileSync(path.join(dest, stem), "");
        };
      const fromStem = run({ manifest: unversioned, extract: withStem("python313.zip") });
      const stemProbe = fromStem.seen.find((p) => p.name === "wheelhouse") as Probe;
      expect(stemProbe.command![stemProbe.command!.indexOf("-r") + 1]).toMatch(
        /requirements-cp313\.txt$/,
      );
      expect(fromStem.detail).toContain("wheelhouse resolves (2 wheels, cp313)");
      expect(() => run({ manifest: unversioned, extract: withStem("python314.zip") })).toThrow(
        /wheelhouse failed: the pack has no cp314 set for the packaged Python 3\.14 /,
      );
      // No version and no stdlib zip: a failure that names the cause, never a guessed series (not even the _pth the
      // self-check wrote for its own default).
      expect(() => run({ manifest: unversioned, extract: withStem(null) })).toThrow(
        /wheelhouse failed: the packaged Python version is unknown/,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("names the official and test differences and keeps new checks in the pipeline", () => {
    const release = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
    const testBuild = fs.readFileSync(path.join(ROOT, ".github/workflows/test-build.yml"), "utf8");
    const smoke = fs.readFileSync(path.join(ROOT, "scripts/windows-installer-smoke.ps1"), "utf8");
    expect(release).toMatch(/channel: production\n\s+caller: release\n/);
    expect(testBuild).toMatch(/channel: test\n\s+caller: test\n/);
    expect(testBuild).toContain("--prerelease");
    expect(testBuild).toContain("Keep only the last 3 TEST prereleases");
    expect(testBuild).toContain("select(.isPrerelease)");
    expect(testBuild).toContain("gh release delete");
    expect(testBuild).toContain("official (non-prerelease) releases are never");
    expect(release).toContain("merged tree is not the validated tree");
    const publish = release.slice(release.indexOf("\n  publish:\n"));
    expect(publish).not.toContain("npm test");
    expect(publish).toContain("--require-reuse");
    expect(publish.indexOf("npm run typecheck")).toBeLessThan(
      publish.indexOf("Build with the shared pipeline"),
    );
    const notesAt = publish.indexOf("- name: Restore reviewed release notes before packaging");
    expect(notesAt).toBeGreaterThan(publish.indexOf("Require a fresh green PR Validation"));
    expect(publish.slice(notesAt, notesAt + 400)).toContain("guard-notes");
    const verifyAt = publish.indexOf("- name: Verify version/documentation synchronization");
    expect(verifyAt).toBeGreaterThan(-1);
    expect(verifyAt).toBeLessThan(publish.indexOf("Build with the shared pipeline"));
    expect(smoke).toContain("Assert-NoInstallOrphans");
    expect(smoke).toContain("Verify-UpdateManifest");
    expect(smoke).toContain("kernel health");
    expect(smoke).toContain('ArgumentList @("/S"');
    expect(fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8")).toContain(
      '"-ReleaseDir"',
    );
    expect(testBuild).toContain("uses: ./.github/actions/friday-build");
    expect(testBuild).not.toContain("windows-installer-smoke.ps1");
  });
});

function boundsSafe(data: { budgetBytes: number; packs: unknown[] }) {
  return pipeline.installerBounds(data).floor;
}

describe("npm ci is not repeated for node_modules that setup just installed", () => {
  const current = (
    pipeline as unknown as {
      nodeModulesCurrent: (root: string, env?: Record<string, string>) => boolean;
    }
  ).nodeModulesCurrent;

  function checkout(order: { modules: number; manifest: number }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-npm-"));
    const touch = (file: string, seconds: number) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "{}");
      const at = new Date(Date.now() - seconds * 1000);
      fs.utimesSync(file, at, at);
    };
    touch(path.join(dir, "package.json"), order.manifest);
    touch(path.join(dir, "package-lock.json"), order.manifest);
    touch(path.join(dir, "node_modules", ".package-lock.json"), order.modules);
    touch(path.join(dir, "node_modules", "electron", "path.txt"), order.modules);
    touch(path.join(dir, "node_modules", "vite", "bin", "vite.js"), order.modules);
    touch(path.join(dir, "node_modules", "electron-builder", "cli.js"), order.modules);
    return dir;
  }

  it("skips only when node_modules is newer than both manifests and Electron is in place", () => {
    const fresh = checkout({ modules: 10, manifest: 60 });
    const stale = checkout({ modules: 60, manifest: 10 });
    try {
      expect(current(fresh)).toBe(true);
      expect(current(stale)).toBe(false);
      expect(current(fresh, { FRIDAY_FORCE_NPM_CI: "1" })).toBe(false);
      fs.rmSync(path.join(fresh, "node_modules", "electron", "path.txt"));
      expect(current(fresh)).toBe(false);
      expect(current(path.join(fresh, "missing"))).toBe(false);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
      fs.rmSync(stale, { recursive: true, force: true });
    }
  });

  it("does not skip npm ci when vite's script is missing, and runs vite through node so no command link is needed ('vite is not recognized')", () => {
    const dir = checkout({ modules: 10, manifest: 60 });
    try {
      expect(current(dir)).toBe(true);
      fs.rmSync(path.join(dir, "node_modules", "vite", "bin", "vite.js"));
      expect(current(dir)).toBe(false);
      const missing = (pipeline as unknown as { missingBuildTools: (root: string) => string[] })
        .missingBuildTools;
      expect(missing(dir)).toEqual(["vite"]);
      const read = (file: string) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
      expect(read("package.json")).toContain(
        '"build:desktop": "node node_modules/vite/bin/vite.js build --config vite.electron.config.ts"',
      );
      expect(read("scripts/check-environment.cjs")).toContain('group: "node-deps"');
      // The repair moved from the environment check to the one fix engine (doctor-fix: the `deps` entry), same call.
      expect(read("scripts/doctor-fix.cjs")).toContain("npmCi(process.cwd(), true)");
      expect(read("scripts/build-pipeline.cjs")).toContain("installing the dependencies again");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the renderer build does not depend on a shell-resolved PATH ('node' / 'vite' is not recognized)", () => {
  const spawnLib = require("../../scripts/win-spawn.cjs") as {
    cleanEnv: (env: Record<string, string>, platform?: string) => Record<string, string>;
    viteBuildPlan: (root: string) => { file: string; args: string[]; present: boolean };
  };
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");

  it("gives every child one Path key with each folder once on Windows, and leaves other systems alone", () => {
    const clean = spawnLib.cleanEnv(
      { Path: "C:\\a;C:\\b\\", PATH: "c:\\a;C:\\c", X: "1" },
      "win32",
    );
    expect(Object.keys(clean).filter((key) => key.toLowerCase() === "path")).toEqual(["Path"]);
    expect(clean["Path"]).toBe("C:\\a;C:\\b\\;C:\\c");
    expect(clean["X"]).toBe("1");
    expect(spawnLib.cleanEnv({ PATH: "/a:/b", Y: "2" }, "linux")).toEqual({
      PATH: "/a:/b",
      Y: "2",
    });
  });

  it("starts vite's own script with this node, so no npm, cmd.exe or command link is involved", () => {
    const plan = spawnLib.viteBuildPlan(path.join(__dirname, "../.."));
    expect(plan.file).toBe(process.execPath);
    expect(plan.args.slice(1)).toEqual(["build", "--config", "vite.electron.config.ts"]);
    expect(String(plan.args[0]).replace(/\\/g, "/")).toContain("node_modules/vite/bin/vite.js");
    for (const file of [
      "scripts/build-pipeline.cjs",
      "scripts/verify-boot.cjs",
      "scripts/env-registry.cjs",
    ]) {
      expect(read(file), file).not.toMatch(/"run",\s*"build:desktop"/);
    }
    expect(read("scripts/build-pipeline.cjs")).toContain("spawnViteBuild(root)");
    // Doctor's repair of node_modules starts npm as node + npm-cli.js too, not as npm.cmd through cmd.exe.
    expect(read("scripts/env-registry.cjs")).toContain(
      'require("./win-spawn.cjs").spawnNpm(args, options)',
    );
    // The environment check asks cmd.exe itself whether it finds node and npm, as a note and never a stop.
    const check = read("scripts/check-environment.cjs");
    expect(check).toContain('group: "shell-path"');
    expect(check).toContain("where node && where npm");
    expect(check).toMatch(/name: "Shell PATH \(cmd\.exe\)",\s*required: false/);
    // The packager's child gets the cleaned environment (the core budget is layered under the process environment).
    expect(read("scripts/electron-pack.cjs")).toMatch(
      /cleanEnv\(\{\s*\.\.\.require\("\.\/core-env\.cjs"\)\.buildJobsEnv\(\),\s*\.\.\.process\.env,\s*\}\)/,
    );
  });
});

describe("placing a CMD build is a row of the READY table, not a phase", () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
  const placing = pipeline as unknown as {
    placedRow: (
      options: ReturnType<typeof pipeline.parseArgs>,
      report: { ok: boolean; phases: unknown[] },
      root?: string,
      deps?: {
        env?: Record<string, string>;
        home?: string;
        place?: (input: Record<string, unknown>) => Record<string, unknown>;
      },
    ) => { name: string; status: string; detail: string } | null;
  };
  const cmd = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
  const green = { ok: true, phases: [] };

  it("adds one `placed` row after a whole green CMD run, with the release folder and the FRIDAY folder", () => {
    const seen: Record<string, unknown>[] = [];
    const row = placing.placedRow(cmd, green, "/checkout", {
      env: {},
      home: "/home/friday",
      place: (input) => (
        seen.push(input),
        { status: "placed", dir: "/home/friday/installer/installers/1.2.5.8" }
      ),
    });
    expect(row).toEqual({
      name: "placed",
      status: "ok",
      detail: "/home/friday/installer/installers/1.2.5.8",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ caller: "cmd", root: "/home/friday" });
    expect(String(seen[0]!["releaseDir"]).replace(/\\/g, "/")).toBe("/checkout/release");
  });

  it("is a SKIP row for FRIDAY_PLACE_BUILD=0 and CI, and never asks for the FRIDAY folder then", () => {
    for (const env of [{ FRIDAY_PLACE_BUILD: "0" }, { CI: "true" }]) {
      const row = placing.placedRow(cmd, green, "/checkout", {
        env,
        place: () => {
          throw new Error("must not place");
        },
      });
      expect(row?.status).toBe("skipped");
      expect(row?.detail).toMatch(/^skipped: /);
    }
  });

  it("is absent after a failed or partial run, and a SKIP for any caller but the CMD build", () => {
    const place = () => ({ status: "placed", dir: "x" });
    expect(placing.placedRow(cmd, { ok: false, phases: [] }, "/c", { env: {}, place })).toBeNull();
    const partial = pipeline.parseArgs(["node", "x", "--caller", "cmd", "--through", "package"]);
    expect(placing.placedRow(partial, green, "/c", { env: {}, place })).toBeNull();
    for (const caller of ["npm", "release", "test", "node"]) {
      const options = pipeline.parseArgs(["node", "x", "--caller", caller]);
      expect(placing.placedRow(options, green, "/c", { env: {}, place })?.status).toBe("skipped");
    }
  });

  it("keeps the 13 phases and the `build N/13` heads: `placed` is not a phase", () => {
    expect(pipeline.PHASES).toHaveLength(13);
    expect(pipeline.PHASES).not.toContain("placed");
    expect(read("scripts/build-pipeline.cjs")).toContain(
      "build ${index + 1}/${phases.length}: ${phase}",
    );
  });

  it("main() adds the row only to the printed table, after the report file was written", () => {
    const source = read("scripts/build-pipeline.cjs");
    const main = source.slice(source.indexOf("async function main()"));
    expect(main).toContain("placedRow(");
    expect(main.indexOf("runPipeline(options)")).toBeLessThan(main.indexOf("placedRow("));
    expect(main.indexOf("placedRow(")).toBeLessThan(main.indexOf("readySummary(options"));
  });
});

describe("the manifest phase names who is building (--caller), so a local test run is not labelled by guesswork", () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
  const naming = pipeline as unknown as {
    manifestCaller: (options: { caller: string; channel: string }, env?: object) => string;
    manifestArgs: (
      options: { caller: string; channel: string; releaseType?: string },
      input: { version: string; notes?: boolean; env?: object },
    ) => string[];
  };
  const opts = (caller: string, channel: string) => ({ caller, channel });

  it("a local run is `cmd` for every caller and both channels", () => {
    for (const caller of ["cmd", "npm", "node", "release", "test", "pr-validation"]) {
      for (const channel of ["production", "test"])
        expect(naming.manifestCaller(opts(caller, channel), {}), `${caller}/${channel}`).toBe(
          "cmd",
        );
    }
    // A CI variable alone, without a hosted workflow, does not make a local run a release.
    expect(naming.manifestCaller(opts("node", "test"), { CI: "1" })).toBe("cmd");
  });

  it("a hosted workflow is `release` or `test` by its channel", () => {
    const env = { GITHUB_ACTIONS: "true" };
    expect(naming.manifestCaller(opts("release", "production"), env)).toBe("release");
    expect(naming.manifestCaller(opts("pr-validation", "production"), env)).toBe("release");
    expect(naming.manifestCaller(opts("test", "test"), env)).toBe("test");
    expect(naming.manifestCaller(opts("node", "test"), env)).toBe("test");
  });

  it("passes --caller, the version, the channel, the notes and the type to release-manifest", () => {
    const local = naming.manifestArgs(opts("node", "test"), {
      version: "1.2.3-test.1",
      notes: true,
      env: {},
    });
    expect(local).toEqual([
      "--version",
      "1.2.3-test.1",
      "--channel",
      "test",
      "--caller",
      "cmd",
      "--notes",
      "release-notes.md",
    ]);
    const hosted = naming.manifestArgs(
      { ...opts("release", "production"), releaseType: "feature" },
      { version: "1.2.5.8", env: { GITHUB_ACTIONS: "true" } },
    );
    expect(hosted).toEqual([
      "--version",
      "1.2.5.8",
      "--channel",
      "stable",
      "--caller",
      "release",
      "--type",
      "feature",
    ]);
  });

  it("the manifest phase uses that argument builder", () => {
    const source = read("scripts/build-pipeline.cjs");
    const phase = source.slice(source.indexOf('if (phase === "manifest")'));
    expect(phase.slice(0, phase.indexOf('if (phase === "verify-artifacts")'))).toContain(
      "manifestArgs(",
    );
  });
});

describe("the packed app carries exactly the plan", () => {
  const layout = require(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
    packLayoutProblems: (input: {
      resourcesDir: string;
      plan: unknown;
      manifest: unknown;
      env?: Record<string, string>;
      fsImpl?: unknown;
    }) => string[];
  };
  const data = resolvedManifest();
  const plan = stage.stagePlan(data);
  const FILE = -1;
  const SYMLINK = -2;

  /** A resources folder as a map of "toolchain/<id>" to the pack.bin size; the files are never written. */
  function fakeFs(tree: Record<string, Record<string, number>>) {
    return {
      readdirSync: (dir: string) => {
        const key = path.basename(dir);
        const entries = tree[key];
        if (!entries) throw new Error("ENOENT");
        // A Dirent: FILE is a plain file, SYMLINK a link (isDirectory is false for both), anything else a folder.
        return Object.entries(entries).map(([name, bytes]) => ({
          name,
          isDirectory: () => bytes !== FILE && bytes !== SYMLINK,
        }));
      },
      statSync: (file: string) => {
        const id = path.basename(path.dirname(file));
        const dest = path.basename(path.dirname(path.dirname(file)));
        const bytes = tree[dest]?.[id];
        if (bytes === undefined) throw new Error("ENOENT");
        return { size: bytes };
      },
    };
  }
  function tree(extra: Record<string, Record<string, number>> = {}) {
    const out: Record<string, Record<string, number>> = { toolchain: {}, speech: {} };
    for (const pack of plan.packs) (out[pack.dest] as Record<string, number>)[pack.id] = pack.bytes;
    for (const [dest, entries] of Object.entries(extra)) Object.assign(out[dest] ?? {}, entries);
    return out;
  }
  const check = (t: ReturnType<typeof tree>, env: Record<string, string> = {}) =>
    layout.packLayoutProblems({
      resourcesDir: "/r/resources",
      plan,
      manifest: data,
      env,
      fsImpl: fakeFs(t),
    });

  it("accepts the plan with its pinned sizes and the wheelhouse folder", () => {
    expect(check(tree({ toolchain: { wheelhouse: 123 } }))).toEqual([]);
    expect(check(tree())).toEqual([]);
  });

  it("refuses a pack id that is not in the plan, in toolchain and in speech", () => {
    const problems = check(tree({ toolchain: { "old-pack": 5 }, speech: { "ggml-large": 5 } }));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("toolchain/old-pack is not a pack of the plan");
    expect(problems[1]).toContain("speech/ggml-large is not a pack of the plan");
  });

  it("ignores plain files and links beside the pack folders (LICENSE-NOTICES.txt ships from resources)", () => {
    expect(
      check(tree({ toolchain: { "LICENSE-NOTICES.txt": FILE }, speech: { "README.txt": FILE } })),
    ).toEqual([]);
    expect(check(tree({ toolchain: { "linked-pack": SYMLINK } }))).toEqual([]);
    // a real foreign folder next to the notice still fails
    const problems = check(tree({ toolchain: { "LICENSE-NOTICES.txt": FILE, "old-pack": 5 } }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("toolchain/old-pack is not a pack of the plan");
  });

  it("refuses a wheelhouse folder while the wheelhouse is switched off", () => {
    const problems = check(tree({ toolchain: { wheelhouse: 5 } }), { FRIDAY_WHEELHOUSE: "0" });
    expect(problems.join("\n")).toContain("toolchain/wheelhouse is not a pack of the plan");
  });

  it("refuses a pack.bin whose size differs from the manifest", () => {
    const first = plan.packs[0] as { id: string; dest: string; bytes: number };
    const cut = tree({ [first.dest]: { [first.id]: first.bytes - 1 } });
    const problems = check(cut);
    expect(problems).toEqual([
      `${first.dest}/${first.id}/pack.bin is ${first.bytes - 1} bytes, the manifest pins ${first.bytes} — the pack is cut or was swapped; refusing it inside the EXE`,
    ]);
  });

  it("leaves a missing folder or file to the missing-pack check", () => {
    expect(check({ toolchain: {} })).toEqual([]);
    expect(check({})).toEqual([]);
  });

  it("assertPackagedLayout reports a foreign pack and a wrong size from a real folder", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pack-plan-"));
    try {
      const release = path.join(work, "release");
      const resources = path.join(release, "win-unpacked", "resources");
      const put = (dest: string, id: string, bytes: number) => {
        const dir = path.join(resources, dest, id);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "pack.bin");
        fs.writeFileSync(file, "");
        fs.truncateSync(file, bytes);
      };
      for (const pack of plan.packs) put(pack.dest, pack.id, pack.bytes);
      put("toolchain", "stray-pack", 4);
      const first = plan.packs[0] as { id: string; dest: string; bytes: number };
      put(first.dest, first.id, first.bytes + 1);
      try {
        pipeline.assertPackagedLayout({
          releaseDir: release,
          manifest: data,
          targets: ["nsis", "portable"],
          env: { FRIDAY_WHEELHOUSE: "0" },
        });
        throw new Error("assertPackagedLayout accepted a foreign pack");
      } catch (error) {
        const text = (error as Error).message;
        expect(text).toContain("toolchain/stray-pack is not a pack of the plan");
        expect(text).toContain(`${first.dest}/${first.id}/pack.bin is ${first.bytes + 1} bytes`);
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Build audit F3: portable-only manifests, signing order, --targets, exact version selection, probe timeouts,
// custom items and the npm lock stamp. Every case below failed on the code before the matching fix.
// ---------------------------------------------------------------------------------------------------------------
type Build = {
  parseArgs: (argv: string[]) => { targets: string[] };
  verifyModeFor: (targets: string[]) => string;
  manifestArgs: (
    options: { caller: string; channel: string; targets?: string[] },
    input: { version: string; env?: object },
  ) => string[];
  readySummary: (
    options: { from: string; through: string },
    report: object,
    root: string,
    fsImpl?: object,
  ) => string[];
  releaseArtifacts: (
    releaseDir: string,
    version: string,
  ) => { setup: string | null; portable: string | null };
  assertPackagedLayout: (input: Record<string, unknown>) => { setup: string | null };
  runPackagedSelfCheck: (input: Record<string, unknown>) => string;
  defaultSelfCheckRunner: (probe: Record<string, unknown>) => {
    status: number | null;
    stdout: string;
    timedOut?: boolean;
  };
  builderChildEnv: (
    options: { sign?: string },
    env: Record<string, string | undefined>,
  ) => Record<string, string | undefined>;
  signHook: (
    options: { sign?: string },
    root: string,
    deps: { run: (file: string, args: string[], extra: Record<string, unknown>) => unknown },
  ) => string;
  updateMetadataProblems: (releaseDir: string) => string[];
  nodeModulesCurrent: (root: string, env?: Record<string, string>) => boolean;
  writeLockStamp: (root: string) => string;
  untrackedBuiltins: (input: {
    root: string;
    trees: Record<string, { id: string; path: string }[]>;
    git: (args: string[]) => { status: number | null; stdout: string };
  }) => string[];
  checkCustomItems: (input: Record<string, unknown>) => { items: string[]; action: string };
};
const build = pipeline as unknown as Build;
const tmpDir = (label: string) => fs.mkdtempSync(path.join(os.tmpdir(), `friday-${label}-`));

describe("--targets is validated, and nsis wins over dir", () => {
  const parse = (...args: string[]) => build.parseArgs(["node", "x", ...args]);

  it("accepts nsis, portable and dir and refuses anything else with the list", () => {
    expect(parse("--targets", "nsis,portable").targets).toEqual(["nsis", "portable"]);
    expect(parse("--targets", "portable").targets).toEqual(["portable"]);
    expect(() => parse("--targets", "nsis,msi")).toThrow(/nsis, portable, dir/);
    expect(() => parse("--targets", "zip")).toThrow(/msi|zip/);
    expect(parse("--targets", "nsis nsis,portable").targets).toEqual(["nsis", "portable"]);
  });

  it("verifies the strictest set: an installer is verified whenever nsis is a target", () => {
    expect(build.verifyModeFor(["dir"])).toBe("dir");
    expect(build.verifyModeFor(["nsis"])).toBe("nsis");
    expect(build.verifyModeFor(["portable"])).toBe("portable");
    expect(build.verifyModeFor(["nsis", "portable"])).toBe("all");
    expect(build.verifyModeFor(["dir", "nsis"])).toBe("nsis");
    expect(build.verifyModeFor(["dir", "portable"])).toBe("portable");
    expect(build.verifyModeFor(["dir", "nsis", "portable"])).toBe("all");
  });
});

describe("a portable-only production build reaches a verified manifest", () => {
  const manifestLib = require(path.join(ROOT, "scripts/release-manifest.cjs")) as {
    build: (input: Record<string, unknown>) => { assets: { name: string; kind: string }[] };
  };
  const VERSION = "9.8.7.6";

  function releaseWith(files: string[]) {
    const dir = tmpDir("portable-only");
    const release = path.join(dir, "release");
    fs.mkdirSync(release);
    for (const name of files) fs.writeFileSync(path.join(release, name), "bytes");
    return { dir, release };
  }
  const run = (release: string, extra: Record<string, unknown> = {}) =>
    manifestLib.build({
      version: VERSION,
      releaseDir: release,
      outDir: release,
      syncLatest: false,
      resourcesDir: path.join(release, "no-resources"),
      fridayRoot: null,
      commit: null,
      env: {},
      ...extra,
    });

  it("accepts the portable asset as the primary artifact when the targets lack nsis", () => {
    const { dir, release } = releaseWith([`FRIDAY-Portable-${VERSION}.exe`]);
    try {
      const manifest = run(release, { targets: ["portable"] });
      expect(manifest.assets.map((a) => a.kind)).toEqual(["portable"]);
      expect(fs.existsSync(path.join(release, "friday-update.json"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still refuses a stable manifest with no installer when nsis was a target (or no target is named)", () => {
    const { dir, release } = releaseWith([`FRIDAY-Portable-${VERSION}.exe`]);
    try {
      expect(() => run(release)).toThrow(/no installer found/);
      expect(() => run(release, { targets: ["nsis", "portable"] })).toThrow(/no installer found/);
      expect(() => run(release, { targets: ["portable"] })).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the pipeline hands the targets to the manifest only when nsis is not one of them", () => {
    const base = { caller: "cmd", channel: "production" };
    expect(
      build.manifestArgs({ ...base, targets: ["portable"] }, { version: VERSION, env: {} }),
    ).toEqual([
      "--version",
      VERSION,
      "--channel",
      "stable",
      "--caller",
      "cmd",
      "--targets",
      "portable",
    ]);
    expect(
      build.manifestArgs({ ...base, targets: ["nsis", "portable"] }, { version: VERSION, env: {} }),
    ).not.toContain("--targets");
  });

  it("verify-build --manifest takes the portable row when the mode is portable (script source)", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/verify-build.cjs"), "utf8");
    const gate = source.slice(source.indexOf("if (requireManifest)"));
    expect(gate).toContain("wantsInstaller");
    expect(gate).toMatch(/wantsInstaller \? "installer" : "portable"/);
  });
});

describe("the ready table lists the test installer too", () => {
  it("matches FRIDAY-Test-Setup, FRIDAY-Setup and the portable file", () => {
    const releaseFiles = [
      "FRIDAY-Test-Setup-1.2.3.4-test.1.exe",
      "FRIDAY-Setup-1.2.3.4.exe",
      "FRIDAY-Portable-1.2.3.4.exe",
      "latest.yml",
    ];
    const lines = build.readySummary(
      { from: "prepare-environment", through: "installer-smoke" },
      { ok: true, phases: [], notices: [] },
      "/nowhere",
      {
        readdirSync: () => releaseFiles,
        statSync: () => ({ size: 100 * 1048576 }),
        existsSync: () => false,
      },
    );
    const text = lines.join("\n");
    expect(text).toContain("FRIDAY-Test-Setup-1.2.3.4-test.1.exe");
    expect(text).toContain("FRIDAY-Setup-1.2.3.4.exe");
    expect(text).toContain("FRIDAY-Portable-1.2.3.4.exe");
    expect(text).not.toContain("latest.yml");
  });
});

describe("the current version's installer is chosen by its exact name", () => {
  it("never takes an older build's installer left in release/", () => {
    const dir = tmpDir("exact");
    try {
      for (const name of [
        "FRIDAY-Setup-1.2.5.7.exe",
        "FRIDAY-Portable-1.2.5.7.exe",
        "FRIDAY-Setup-1.2.5.8.exe",
        "FRIDAY-Portable-1.2.5.8.exe",
        "FRIDAY-Test-Setup-1.2.5.8-test.1.exe",
      ])
        fs.writeFileSync(path.join(dir, name), "x");
      expect(build.releaseArtifacts(dir, "1.2.5.8")).toEqual({
        setup: "FRIDAY-Setup-1.2.5.8.exe",
        portable: "FRIDAY-Portable-1.2.5.8.exe",
      });
      expect(build.releaseArtifacts(dir, "1.2.5.8-test.1").setup).toBe(
        "FRIDAY-Test-Setup-1.2.5.8-test.1.exe",
      );
      expect(build.releaseArtifacts(dir, "1.2.5.9")).toEqual({ setup: null, portable: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("assertPackagedLayout with a version refuses a release/ that holds only an older build", () => {
    const dir = tmpDir("exact-layout");
    try {
      const data = manifest();
      const plan = stage.stagePlan(data);
      for (const pack of plan.packs) {
        const folder = path.join(dir, "win-unpacked", "resources", pack.dest, pack.id);
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, "pack.bin"), "");
        fs.truncateSync(path.join(folder, "pack.bin"), pack.bytes);
      }
      const big = Buffer.alloc(boundsSafe(data), 2);
      fs.writeFileSync(path.join(dir, "FRIDAY-Setup-1.2.5.7.exe"), big);
      expect(() =>
        build.assertPackagedLayout({
          releaseDir: dir,
          manifest: data,
          targets: ["nsis"],
          version: "1.2.5.8",
          env: { FRIDAY_WHEELHOUSE: "0" },
        }),
      ).toThrow(/Setup EXE is missing/);
      fs.writeFileSync(path.join(dir, "FRIDAY-Setup-1.2.5.8.exe"), big);
      expect(
        build.assertPackagedLayout({
          releaseDir: dir,
          manifest: data,
          targets: ["nsis"],
          version: "1.2.5.8",
          env: { FRIDAY_WHEELHOUSE: "0" },
        }).setup,
      ).toBe("FRIDAY-Setup-1.2.5.8.exe");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the production callers pass the version, and the smoke phase uses the same selector", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    expect(source).toMatch(/assertPackagedLayout\(\{[^}]*version:/s);
    const smoke = source.slice(source.indexOf('if (phase === "installer-smoke")'));
    expect(smoke.slice(0, smoke.indexOf("throw new Error(`unknown phase"))).toContain(
      "releaseArtifacts(",
    );
    expect(smoke).not.toMatch(/readdirSync\(releaseDir\)\.find/);
  });
});

describe("packaged self-check probes that can hang have a timeout and a clear failure", () => {
  const body = Buffer.from("pack");
  const sha = crypto.createHash("sha256").update(body).digest("hex");
  function unpacked() {
    const root = tmpDir("selfcheck-timeout");
    const unpack = path.join(root, "win-unpacked");
    for (const rel of [
      "resources/toolchain/python-embed/pack.bin",
      "resources/speech/whisper-cpp/pack.bin",
      "resources/app.asar.unpacked/electron/friday-mcp.cjs",
    ]) {
      fs.mkdirSync(path.dirname(path.join(unpack, rel)), { recursive: true });
      fs.writeFileSync(path.join(unpack, rel), body);
    }
    fs.mkdirSync(path.join(unpack, "resources", "kernel"), { recursive: true });
    fs.writeFileSync(path.join(unpack, "resources", "kernel", "stt.py"), "");
    const data = {
      budgetBytes: 100,
      packs: ["python-embed", "whisper-cpp"].map((id) => ({
        id,
        tier: "bundled",
        sha256: sha,
        bytes: body.length,
        license: "MIT",
      })),
    };
    return { root, unpack, data };
  }

  it("gives get-pip 120 s and the speech self-test 300 s, and names a timeout as one", () => {
    const { root, unpack, data } = unpacked();
    try {
      const seen: Record<string, unknown>[] = [];
      build.runPackagedSelfCheck({
        platform: "win32",
        root,
        unpackDir: unpack,
        manifest: data,
        extract: () => undefined,
        runner: (probe: Record<string, unknown>) => {
          seen.push(probe);
          return probe["name"] === "stt-self-test"
            ? { status: 0, stdout: '{"ok": true, "skipped": false}' }
            : { status: 0, stdout: "initialize" };
        },
      });
      const stt = seen.find((p) => p["name"] === "stt-self-test");
      expect(stt?.["timeoutMs"]).toBe(300_000);
      for (const probe of seen.filter((p) => p["name"] !== "stt-self-test")) {
        expect(probe["timeoutMs"], String(probe["name"])).toBeGreaterThanOrEqual(30_000);
      }
      expect(() =>
        build.runPackagedSelfCheck({
          platform: "win32",
          root,
          unpackDir: unpack,
          manifest: data,
          extract: () => undefined,
          runner: (probe: Record<string, unknown>) =>
            probe["name"] === "python"
              ? { status: null, stdout: "", timedOut: true }
              : { status: 0, stdout: "initialize" },
        }),
      ).toThrow(/python timed out after \d+ s/);
      expect(() =>
        build.runPackagedSelfCheck({
          platform: "win32",
          root,
          unpackDir: unpack,
          manifest: data,
          extract: () => undefined,
          runner: (probe: Record<string, unknown>) =>
            probe["name"] === "stt-self-test"
              ? { status: null, stdout: "", timedOut: true }
              : { status: 0, stdout: "initialize" },
        }),
      ).toThrow(/stt-self-test timed out after 300 s/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("the default runner kills a probe that outlives its timeout and says so", () => {
    const out = build.defaultSelfCheckRunner({
      command: [process.execPath, "-e", "setTimeout(() => {}, 20000)"],
      cwd: os.tmpdir(),
      timeoutMs: 400,
    });
    expect(out.timedOut).toBe(true);
    expect(out.status).not.toBe(0);
  });
});

describe("signing: sign off means unsigned, the password stays off the command line, signed files are not signed twice", () => {
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

  it("takes the certificate out of the electron-builder environment when signing is off", () => {
    const env = {
      CSC_LINK: "C:\\keys\\friday.pfx",
      WIN_CSC_LINK: "C:\\keys\\friday.pfx",
      CSC_KEY_PASSWORD: "p",
      WIN_CSC_KEY_PASSWORD: "p",
      FRIDAY_PFX: "C:\\keys\\friday.pfx",
      PATH: "/usr/bin",
    };
    const off = build.builderChildEnv({ sign: "off" }, env);
    for (const key of Object.keys(env).filter((name) => name !== "PATH")) {
      expect(off[key], key).toBeUndefined();
    }
    expect(off["PATH"]).toBe("/usr/bin");
    expect(build.builderChildEnv({ sign: "false" }, env)["CSC_LINK"]).toBeUndefined();
    // auto keeps the certificate: the inline hook may sign what electron-builder writes.
    expect(build.builderChildEnv({ sign: "auto" }, env)["CSC_LINK"]).toBe("C:\\keys\\friday.pfx");
    // the caller's own environment object is never edited
    expect(env.CSC_LINK).toBe("C:\\keys\\friday.pfx");
  });

  it("the package phase runs electron-pack with that environment", () => {
    const source = read("scripts/build-pipeline.cjs");
    const phase = source.slice(source.indexOf('if (phase === "package")'));
    expect(phase.slice(0, phase.indexOf('if (phase === "packaged-requires")'))).toMatch(
      /runNode\("scripts\/electron-pack\.cjs", packArgs, root, \{[^}]*childEnv: builderChildEnv\(/,
    );
  });

  it("passes the PFX password to the signing script through the environment, never as an argument", () => {
    const dir = tmpDir("sign-hook");
    try {
      fs.mkdirSync(path.join(dir, "release"));
      const pfx = path.join(dir, "friday.pfx");
      fs.writeFileSync(pfx, "pfx");
      const calls: { file: string; args: string[]; extra: Record<string, unknown> }[] = [];
      const saved = { ...process.env };
      process.env["CSC_LINK"] = pfx;
      process.env["CSC_KEY_PASSWORD"] = "s3cret-value";
      try {
        const detail = build.signHook({ sign: "auto" }, dir, {
          run: (file, args, extra) => {
            calls.push({ file, args, extra });
            return { status: 0 };
          },
        });
        expect(detail).toBe("signed");
      } finally {
        for (const key of ["CSC_LINK", "CSC_KEY_PASSWORD"]) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      }
      expect(calls).toHaveLength(1);
      const call = calls[0] as (typeof calls)[number];
      expect(call.args.join(" ")).not.toContain("s3cret-value");
      expect(call.args).not.toContain("-PfxPassword");
      expect((call.extra["env"] as Record<string, string>)["CSC_KEY_PASSWORD"]).toBe(
        "s3cret-value",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sign-windows.ps1 skips a file that already has a Valid Authenticode signature, and says so", () => {
    const text = read("scripts/sign-windows.ps1");
    expect(text).toContain("Get-AuthenticodeSignature");
    const loop = text.slice(text.indexOf("foreach ($exe in $targets)"));
    const check = loop.indexOf("Get-AuthenticodeSignature");
    const sign = loop.indexOf("& $signtool sign @signKey");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(sign);
    expect(loop).toMatch(/already signed/i);
    expect(loop).toMatch(/-eq "Valid"[\s\S]*continue/);
    // a file signed by someone else's chain is never trusted blindly: the expected publisher is still checked
    expect(loop).toContain("ExpectedPublisher");
    const bytes = fs.readFileSync(path.join(ROOT, "scripts/sign-windows.ps1"));
    expect(bytes.every((byte) => byte < 128)).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  describe("after signing, latest.yml and the block map still describe the installer", () => {
    const NAME = "FRIDAY-Setup-1.2.3.4.exe";
    const zlib = require("node:zlib") as typeof import("node:zlib");
    function release(
      bytes: Buffer,
      over: { size?: number; sha512?: string; mapSize?: number } = {},
    ) {
      const dir = tmpDir("sign-meta");
      fs.writeFileSync(path.join(dir, NAME), bytes);
      const sha512 = over.sha512 ?? crypto.createHash("sha512").update(bytes).digest("base64");
      fs.writeFileSync(
        path.join(dir, "latest.yml"),
        [
          "version: 1.2.3.4",
          "files:",
          `  - url: ${NAME}`,
          `    sha512: ${sha512}`,
          `    size: ${over.size ?? bytes.length}`,
          `path: ${NAME}`,
          `sha512: ${sha512}`,
          "releaseDate: '2026-01-01T00:00:00.000Z'",
          "",
        ].join("\n"),
      );
      const mapSize = over.mapSize ?? bytes.length;
      fs.writeFileSync(
        path.join(dir, `${NAME}.blockmap`),
        zlib.gzipSync(
          JSON.stringify({
            version: "2",
            files: [{ name: "file", offset: 0, checksums: ["a"], sizes: [mapSize] }],
          }),
        ),
      );
      return dir;
    }

    it("is clean when the installer was not modified after electron-builder wrote them", () => {
      const dir = release(Buffer.from("installer bytes"));
      try {
        expect(build.updateMetadataProblems(dir)).toEqual([]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("names the checksum, the size and the block map when the installer changed afterwards", () => {
      const original = Buffer.from("installer bytes");
      const dir = release(original);
      try {
        fs.writeFileSync(path.join(dir, NAME), Buffer.concat([original, Buffer.from("signature")]));
        const problems = build.updateMetadataProblems(dir).join("\n");
        expect(problems).toMatch(/latest\.yml .*sha512/i);
        expect(problems).toMatch(/latest\.yml .*size/i);
        expect(problems).toMatch(/block map/i);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("the signing phase runs that check after the signer and fails on a mismatch", () => {
      const dir = tmpDir("sign-order");
      try {
        const original = Buffer.from("installer bytes");
        fs.mkdirSync(path.join(dir, "release"));
        const releaseDir = path.join(dir, "release");
        const src = release(original);
        for (const name of fs.readdirSync(src))
          fs.copyFileSync(path.join(src, name), path.join(releaseDir, name));
        fs.rmSync(src, { recursive: true, force: true });
        const pfx = path.join(dir, "friday.pfx");
        fs.writeFileSync(pfx, "pfx");
        const saved = process.env["CSC_LINK"];
        process.env["CSC_LINK"] = pfx;
        try {
          expect(() =>
            build.signHook({ sign: "auto" }, dir, {
              run: () => {
                fs.appendFileSync(path.join(releaseDir, NAME), "signature");
                return { status: 0 };
              },
            }),
          ).toThrow(/signing changed .*latest\.yml/is);
          // a signer that left the installer alone (it was signed inline) passes
          fs.writeFileSync(path.join(releaseDir, NAME), original);
          expect(build.signHook({ sign: "auto" }, dir, { run: () => ({ status: 0 }) })).toBe(
            "signed",
          );
        } finally {
          if (saved === undefined) delete process.env["CSC_LINK"];
          else process.env["CSC_LINK"] = saved;
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe("node_modules is current only when it matches package-lock.json, not only by file times", () => {
  function checkout(lockWants: string, installed: string) {
    const dir = tmpDir("lock-stamp");
    const put = (file: string, text: string, ageSeconds: number) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      const at = new Date(Date.now() - ageSeconds * 1000);
      fs.utimesSync(file, at, at);
    };
    // A repository ZIP unpacked over the folder keeps the OLD file times: the lock is older than node_modules.
    put(path.join(dir, "package.json"), '{"name":"x","dependencies":{"a":"2.0.0"}}', 600);
    put(
      path.join(dir, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { "": {}, "node_modules/a": { version: lockWants } },
      }),
      600,
    );
    put(
      path.join(dir, "node_modules", ".package-lock.json"),
      JSON.stringify({ packages: { "node_modules/a": { version: installed } } }),
      10,
    );
    for (const file of ["electron/path.txt", "vite/bin/vite.js", "electron-builder/cli.js"])
      put(path.join(dir, "node_modules", file), "x", 10);
    return dir;
  }

  it("is stale when the lock wants a newer package than the one installed (old file times)", () => {
    const dir = checkout("2.0.0", "1.0.0");
    try {
      expect(build.nodeModulesCurrent(dir, {})).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is current when the installed versions match the lock, with or without a stamp", () => {
    const dir = checkout("2.0.0", "2.0.0");
    try {
      expect(build.nodeModulesCurrent(dir, {})).toBe(true);
      const stamp = build.writeLockStamp(dir);
      expect(stamp).toMatch(/^[0-9a-f]{64}$/);
      expect(
        fs.readFileSync(path.join(dir, "node_modules", ".friday-lock-sha"), "utf8").trim(),
      ).toBe(
        crypto
          .createHash("sha256")
          .update(fs.readFileSync(path.join(dir, "package-lock.json")))
          .digest("hex"),
      );
      expect(build.nodeModulesCurrent(dir, {})).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a stamp of another lock makes it stale even when the versions look the same", () => {
    const dir = checkout("2.0.0", "2.0.0");
    try {
      fs.writeFileSync(path.join(dir, "node_modules", ".friday-lock-sha"), "0".repeat(64));
      expect(build.nodeModulesCurrent(dir, {})).toBe(false);
      build.writeLockStamp(dir);
      expect(build.nodeModulesCurrent(dir, {})).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a package the lock wants that is not installed at all is stale; an optional platform package is not", () => {
    const dir = checkout("2.0.0", "2.0.0");
    try {
      const lock = path.join(dir, "package-lock.json");
      const data = JSON.parse(fs.readFileSync(lock, "utf8"));
      data.packages["node_modules/b"] = { version: "1.0.0" };
      data.packages["node_modules/@x/darwin-only"] = {
        version: "1.0.0",
        optional: true,
        os: ["darwin"],
      };
      const write = () => {
        fs.writeFileSync(lock, JSON.stringify(data));
        const old = new Date(Date.now() - 600_000);
        fs.utimesSync(lock, old, old);
      };
      write();
      expect(build.nodeModulesCurrent(dir, {})).toBe(false);
      delete data.packages["node_modules/b"];
      write();
      expect(build.nodeModulesCurrent(dir, {})).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("npmCi records the stamp after a good install (source pin)", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    const fn = source.slice(
      source.indexOf("function npmCi("),
      source.indexOf("function cleanOutputs"),
    );
    expect(fn.match(/writeLockStamp\(root\)/g)?.length).toBe(2);
  });
});

describe("custom items of the owner inside the capability trees are detected at build time", () => {
  const trees = {
    skills: [
      { id: "skill.tracked", path: "skills/custom/tracked" },
      { id: "skill.mine", path: "skills/custom/mine" },
    ],
    tools: [{ id: "tool.mine", path: "tools/mine/one" }],
    plugins: [],
  };
  const tracked = [
    "skills/custom/tracked/manifest.json",
    "skills/custom/tracked/run.py",
    "tools/other/x.json",
  ];
  const gitWith =
    (files: string[], status = 0) =>
    (args: string[]) =>
      args[0] === "ls-files"
        ? { status, stdout: `${files.join("\0")}\0` }
        : { status: 1, stdout: "" };

  function checkoutWithGit() {
    const root = tmpDir("custom-items");
    fs.mkdirSync(path.join(root, ".git"));
    return root;
  }

  it("lists the items that git does not track", () => {
    const root = checkoutWithGit();
    try {
      expect(build.untrackedBuiltins({ root, trees, git: gitWith(tracked) })).toEqual([
        "skills/custom/mine",
        "tools/mine/one",
      ]);
      // a prefix alone is not a tracked item: skills/custom/tracked-two is not skills/custom/tracked
      expect(
        build.untrackedBuiltins({
          root,
          trees: { skills: [{ id: "s", path: "skills/custom/tracked-two" }] },
          git: gitWith(tracked),
        }),
      ).toEqual(["skills/custom/tracked-two"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("never fails when git is missing, errors, or the folder is not a repository", () => {
    const root = checkoutWithGit();
    const bare = tmpDir("custom-items-bare");
    try {
      expect(
        build.untrackedBuiltins({ root, trees, git: () => ({ status: null, stdout: "" }) }),
      ).toEqual([]);
      expect(build.untrackedBuiltins({ root, trees, git: gitWith([], 128) })).toEqual([]);
      expect(
        build.untrackedBuiltins({
          root,
          trees,
          git: () => {
            throw new Error("spawn git ENOENT");
          },
        }),
      ).toEqual([]);
      expect(build.untrackedBuiltins({ root: bare, trees, git: gitWith(tracked) })).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it("a local build prints one notice line, records other:custom-items, and clears it when none are left", () => {
    const root = checkoutWithGit();
    const notices = tmpDir("custom-notices");
    try {
      const lines: string[] = [];
      const run = (files: string[], env: Record<string, string>) =>
        build.checkCustomItems({
          root,
          trees,
          env,
          git: gitWith(files),
          noticeRoot: notices,
          log: (line: string) => lines.push(line),
        });
      const first = run(tracked, {});
      expect(first.items).toEqual(["skills/custom/mine", "tools/mine/one"]);
      expect(first.action).toBe("notice");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("these custom items of yours will ship inside the EXE");
      expect(lines[0]).toContain("skills/custom/mine");
      const record = JSON.parse(
        fs.readFileSync(path.join(notices, "runtime", "setup-notices.json"), "utf8"),
      );
      const list = Array.isArray(record) ? record : record.notices;
      expect(list.map((n: { id: string }) => n.id)).toContain("other:custom-items");

      const cleared = run([...tracked, "skills/custom/mine/a", "tools/mine/one/a"], {});
      expect(cleared.items).toEqual([]);
      const after = JSON.parse(
        fs.readFileSync(path.join(notices, "runtime", "setup-notices.json"), "utf8"),
      );
      const left = Array.isArray(after) ? after : after.notices;
      expect(left.map((n: { id: string }) => n.id)).not.toContain("other:custom-items");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(notices, { recursive: true, force: true });
    }
  });

  it("names at most ten items in the line", () => {
    const root = checkoutWithGit();
    const notices = tmpDir("custom-notices-many");
    try {
      const many = {
        skills: Array.from({ length: 14 }, (_, i) => ({
          id: `s${i}`,
          path: `skills/custom/m${String(i).padStart(2, "0")}`,
        })),
      };
      const lines: string[] = [];
      const out = build.checkCustomItems({
        root,
        trees: many,
        env: {},
        git: gitWith([]),
        noticeRoot: notices,
        log: (line: string) => lines.push(line),
      });
      expect(out.items).toHaveLength(14);
      expect(lines[0]).toContain("skills/custom/m09");
      expect(lines[0]).not.toContain("skills/custom/m10");
      expect(lines[0]).toMatch(/4 more/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(notices, { recursive: true, force: true });
    }
  });

  it("a hosted or CI build fails with the list: a release comes from tracked files only", () => {
    const root = checkoutWithGit();
    const notices = tmpDir("custom-notices-ci");
    try {
      for (const env of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
        expect(() =>
          build.checkCustomItems({
            root,
            trees,
            env,
            git: gitWith(tracked),
            noticeRoot: notices,
            log: () => {},
          }),
        ).toThrow(/skills\/custom\/mine[\s\S]*tools\/mine\/one/);
      }
      // nothing untracked: a CI build passes
      expect(
        build.checkCustomItems({
          root,
          trees: { skills: [{ id: "s", path: "skills/custom/tracked" }] },
          env: { CI: "true" },
          git: gitWith(tracked),
          noticeRoot: notices,
          log: () => {},
        }).items,
      ).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(notices, { recursive: true, force: true });
    }
  });

  it("the package phase runs it right after the builtins list is written, before electron-pack", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    const phase = source.slice(source.indexOf('if (phase === "package")'));
    const body = phase.slice(0, phase.indexOf('if (phase === "packaged-requires")'));
    expect(body.indexOf("writeBuiltins(")).toBeGreaterThan(-1);
    expect(body.indexOf("checkCustomItems(")).toBeGreaterThan(body.indexOf("writeBuiltins("));
    expect(body.indexOf("checkCustomItems(")).toBeLessThan(body.indexOf("electron-pack.cjs"));
  });
});
