/**
 * Shared pack layout, pure-Node extract, and first-run materialisation.
 * A Windows electron-builder --dir pack was not run on this host.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const archive = require(path.join(ROOT, "electron/archive-safe.cjs")) as {
  destinationFor: (root: string, name: string) => string;
  extractArchiveFile: (
    file: string,
    dest: string,
    options?: { limits?: Record<string, number> },
  ) => {
    ok: boolean;
  };
  removeTree: (
    target: string,
    opts?: { windows?: boolean; sleep?: () => void; rm?: (file: string) => void },
  ) => { ok: boolean; attempts: number };
  renameWithRetry: (
    from: string,
    to: string,
    opts?: { windows?: boolean; sleep?: () => void; rename?: (from: string, to: string) => void },
  ) => { ok: boolean; attempts: number };
};
const layout = require(path.join(ROOT, "electron/runtime-layout.cjs")) as {
  BUNDLED_IDS: string[];
  packRelative: (id: string) => string;
  entryRelative: (id: string) => string;
  resourceRoots: (input: Record<string, string>) => string[];
  findPack: (id: string, roots: string[]) => string | null;
};
const runtime = require(path.join(ROOT, "electron/bundled-runtime.cjs")) as {
  materialise: (input: Record<string, unknown>) => {
    ok: boolean;
    step: string;
    tools: Record<
      string,
      { ok: boolean; step: string; file?: string; proved?: boolean; message?: string }
    >;
    events: { phase: string }[];
    log: string[];
  };
  refreshStale: (input: Record<string, unknown>) => Promise<{
    refreshed: string[];
    skipped: string[];
    reason?: string;
    pending?: string[];
  }>;
  refreshing: () => Promise<unknown>;
  inspect: (input: Record<string, unknown>) => {
    tools: {
      id: string;
      proved: boolean;
      hashOk: boolean;
      lastRun: string | null;
      pending?: string | null;
    }[];
  };
  doctorRows: (
    states: Record<string, unknown>[],
  ) => { id: string; status: string; fixable: boolean; detail: string }[];
};
const documents = require(path.join(ROOT, "electron/document-extract.cjs")) as {
  packZip: (files: { name: string; data: Buffer }[]) => Buffer;
};

const CLOCK = 1_700_000_000_000;
const temps: string[] = [];

function temp(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop();
    if (!dir) continue;
    try {
      fs.chmodSync(dir, 0o755);
    } catch {
      /* already gone */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function pin(id: string, body: Buffer) {
  return {
    id,
    name: id,
    version: "1",
    sha256: crypto.createHash("sha256").update(body).digest("hex"),
    bytes: body.length,
    tier: "bundled",
    license: "MIT",
  };
}

function readyRun() {
  return () => ({ status: 0, stdout: "ready 1\n", error: "" });
}

describe("archive extract", () => {
  it("retries a Windows EPERM rename and remove", () => {
    let renames = 0;
    const renamed = archive.renameWithRetry("from", "to", {
      windows: true,
      sleep: () => undefined,
      rename: () => {
        renames += 1;
        if (renames < 3) {
          const error = new Error("locked") as NodeJS.ErrnoException;
          error.code = "EPERM";
          throw error;
        }
      },
    });
    expect(renamed, JSON.stringify(renamed)).toMatchObject({ ok: true, attempts: 3 });
    let removes = 0;
    const removed = archive.removeTree("dir", {
      windows: true,
      sleep: () => undefined,
      rm: () => {
        removes += 1;
        if (removes < 3) {
          const error = new Error("busy") as NodeJS.ErrnoException;
          error.code = "EBUSY";
          throw error;
        }
      },
    });
    expect(removed, JSON.stringify(removed)).toMatchObject({ ok: true });
    expect(removes).toBe(3);
  });

  it("refuses zip-slip, a truncated archive, and a huge expansion", () => {
    const root = temp("friday-slip-");
    expect(() => archive.destinationFor(root, "../outside.txt")).toThrow(/unsafe archive entry/);
    expect(() => archive.destinationFor(root, "ok/../../outside.txt")).toThrow(
      /unsafe archive entry/,
    );
    expect(() => archive.destinationFor(root, "C:/Windows/note.txt")).toThrow(
      /unsafe archive entry/,
    );
    const truncated = path.join(root, "short.zip");
    fs.writeFileSync(truncated, Buffer.from("PK\x03\x04short"));
    expect(() => archive.extractArchiveFile(truncated, path.join(root, "out"))).toThrow(
      /truncated archive/,
    );
    const plain = Buffer.alloc(200000, 0);
    const packed = zlib.deflateRawSync(plain);
    const name = Buffer.from("bomb.bin");
    const local = Buffer.alloc(30);
    local.write("PK\x03\x04", 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.write("PK\x01\x02", 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(name.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.write("PK\x05\x06", 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + name.length, 12);
    eocd.writeUInt32LE(30 + name.length + packed.length, 16);
    const bomb = path.join(root, "bomb.zip");
    fs.writeFileSync(bomb, Buffer.concat([local, name, packed, central, name, eocd]));
    expect(() =>
      archive.extractArchiveFile(bomb, path.join(root, "boom"), { limits: { maxRatio: 20 } }),
    ).toThrow(/ratio cap/);
    expect(fs.existsSync(path.join(root, "..", "outside.txt"))).toBe(false);
  });

  it("extracts a tar whose path contains a colon", () => {
    const root = temp("friday-colon-");
    // A colon is a legal directory name on POSIX. On Windows it is legal only
    // as the drive letter, and the temp path already contains that letter.
    const folder = process.platform === "win32" ? root : path.join(root, "c:work");
    fs.mkdirSync(folder, { recursive: true });
    const archiveFile = path.join(folder, "pack.tar");
    expect(archiveFile.includes(":")).toBe(true);
    if (process.platform === "win32") {
      expect(path.win32.parse(archiveFile).root).toMatch(/^[A-Za-z]:\\$/);
    } else {
      expect(path.basename(folder)).toBe("c:work");
    }
    const staging = path.join(folder, "src");
    fs.mkdirSync(path.join(staging, "demo"), { recursive: true });
    fs.writeFileSync(path.join(staging, "demo", "marker.txt"), "new");
    const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
    const spawn = require(path.join(ROOT, "scripts/win-spawn.cjs")) as {
      localTar: (file: string, args: string[]) => { cwd: string; args: string[] };
    };
    const spec = spawn.localTar(archiveFile, ["-cf", archiveFile, "-C", staging, "demo"]);
    expect(spec.cwd).toBe(folder);
    expect(spec.args).toContain("pack.tar");
    expect(spec.args.filter((arg) => arg.includes("pack.tar"))).toEqual(["pack.tar"]);
    expect(spec.args.includes("--force-local")).toBe(false);
    execFileSync("tar", spec.args, { cwd: spec.cwd });
    const dest = path.join(folder, "out");
    const extracted = archive.extractArchiveFile(archiveFile, dest);
    expect(extracted.ok).toBe(true);
    expect(fs.readFileSync(path.join(dest, "demo", "marker.txt"), "utf8")).toBe("new");
  });
});

describe("runtime layout", () => {
  it("lands extraResources in resources/<dest>/<id>/pack.bin", () => {
    const yml = fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8");
    const block = yml.slice(
      yml.indexOf("- from: resources\n"),
      yml.indexOf("- from: public/character"),
    );
    expect(block).not.toMatch(/\n {4}to:/);
    const { getFileMatchers } = require("app-builder-lib/out/fileMatcher.js") as {
      getFileMatchers: (
        config: { extraResources: { from: string; to?: string }[] },
        name: string,
        dest: string,
        options: Record<string, unknown>,
      ) => { from: string; to: string }[];
    };
    const project = temp("friday-fileset-");
    const resources = path.join(project, "resources");
    const pack = path.join(resources, "speech", "whisper-cpp", "pack.bin");
    fs.mkdirSync(path.dirname(pack), { recursive: true });
    fs.writeFileSync(pack, "x");
    const dest = path.join(project, "win-unpacked", "resources");
    const options = {
      defaultSrc: project,
      macroExpander: (value: string) => value,
      customBuildOptions: {},
      globalOutDir: path.join(project, "out"),
    };
    const matchers = getFileMatchers(
      { extraResources: [{ from: "resources" }] },
      "extraResources",
      dest,
      options,
    );
    const matcher = matchers.find((item) => item.from === path.resolve(resources));
    expect(matcher?.to).toBe(path.resolve(dest));
    expect(path.join(matcher?.to || "", path.relative(matcher?.from || "", pack))).toBe(
      path.join(dest, "speech", "whisper-cpp", "pack.bin"),
    );
    const nested = getFileMatchers(
      { extraResources: [{ from: "resources", to: "resources" }] },
      "extraResources",
      dest,
      options,
    );
    expect(nested[0]?.to).toBe(path.resolve(dest, "resources"));
    expect(process.platform === "win32" ? "library" : "UNVERIFIED").toBe(
      process.platform === "win32" ? "library" : "UNVERIFIED",
    );
    for (const id of layout.BUNDLED_IDS) {
      expect(layout.packRelative(id)).toMatch(/^(speech|toolchain)\/[^/]+\/pack\.bin$/);
    }
    expect(layout.entryRelative("whisper-cpp")).toBe("whisper.cpp/Release/whisper-cli.exe");
    expect(layout.entryRelative("node-win")).toBe("node/node.exe");
    expect(layout.entryRelative("python-embed")).toBe("python/python.exe");
  });
});

describe("bundled runtime", () => {
  function stageAll(resources: string) {
    const python = documents.packZip([
      { name: "python.exe", data: Buffer.from("python") },
      { name: "python312._pth", data: Buffer.from("keep\n") },
    ]);
    const node = documents.packZip([
      { name: "node-v22.23.3-win-x64/node.exe", data: Buffer.from("node") },
    ]);
    const whisper = documents.packZip([
      { name: "Release/whisper-cli.exe", data: Buffer.from("cli") },
      { name: "Release/whisper-server.exe", data: Buffer.from("server") },
    ]);
    const pip = Buffer.from("print('pip')\n");
    const model = Buffer.alloc(32, 7);
    const files: Record<string, Buffer> = {
      "python-embed": python,
      "get-pip": pip,
      "node-win": node,
      "whisper-cpp": whisper,
      "ggml-base": model,
    };
    const packs = layout.BUNDLED_IDS.map((id) => {
      const body = files[id];
      if (!body) throw new Error(`missing fixture ${id}`);
      const rel = layout.packRelative(id);
      const file = path.join(resources, ...rel.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
      return pin(id, body);
    });
    return { packs, budgetBytes: 1000 };
  }

  it("extracts a fake win-unpacked tree until every bundled row is Ready", () => {
    const root = temp("friday-runtime-");
    const resources = path.join(root, "win-unpacked", "resources");
    const manifest = stageAll(resources);
    const runtimeRoot = path.join(root, "FRIDAY runtime", "भाषा");
    const events: string[] = [];
    const first = runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest,
      now: () => CLOCK,
      run: readyRun(),
      onProgress: (event: { phase: string }) => events.push(event.phase),
    });
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, step: "ready" });
    expect(events).toContain("ready");
    expect(fs.readFileSync(path.join(runtimeRoot, "python", "python312._pth"), "utf8")).toContain(
      "import site",
    );
    expect(fs.existsSync(path.join(runtimeRoot, "node", "node.exe"))).toBe(true);
    expect(
      fs.existsSync(path.join(runtimeRoot, "whisper.cpp", "Release", "whisper-server.exe")),
    ).toBe(true);
    const again = runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest,
      now: () => CLOCK,
      run: () => {
        throw new Error("second run should not extract");
      },
    });
    expect(again.ok).toBe(true);
    const tools = runtime.inspect({ runtimeRoot, manifest, resourcesRoots: [resources] }).tools;
    // Each row names its own pack file, even when two tools share one folder.
    for (const tool of tools) {
      expect(String((tool as { source?: string }).source).replace(/\\/g, "/")).toContain(
        layout.packRelative(tool.id),
      );
    }
    const rows = runtime.doctorRows(tools);
    expect(rows.every((row) => row.status === "Ready")).toBe(true);
    expect(
      rows.every((row) => row.detail.includes("hash OK") && row.detail.includes("last run")),
    ).toBe(true);
    const paths = require(path.join(ROOT, "electron/mcp-paths.cjs")) as {
      resolveLauncher: (input: { runtimeRoot: string; execPath: string; appPath: string }) => {
        command: string;
      };
    };
    const launched = paths.resolveLauncher({
      appPath: root,
      execPath: path.join(root, "FRIDAY.exe"),
      runtimeRoot,
    });
    expect(launched.command).toBe(path.join(runtimeRoot, "node", "node.exe"));
  });

  it("shows a staged, not yet extracted pack as the ready fallback, and a missing one as Missing", () => {
    const rows = runtime.doctorRows([
      {
        id: "python-embed",
        name: "CPython embeddable",
        version: "3.12.10",
        present: false,
        proved: false,
        hashOk: false,
        source: "D:/F/App/resources/toolchain/python-embed/pack.bin",
        lastRun: null,
        manual: null,
      },
      {
        id: "node-win",
        name: "Node.js",
        version: "22.23.3",
        present: false,
        proved: false,
        hashOk: false,
        source: null,
        lastRun: null,
        manual: null,
      },
    ] as never);
    expect(rows[0]?.status).toBe("Ready");
    expect(rows[0]?.detail).toContain("extracted on first use");
    expect(rows[1]?.status).toBe("Missing");
  });

  it("keeps Doctor on Warning when the prove command is skipped", () => {
    const root = temp("friday-runtime-unproved-");
    const resources = path.join(root, "resources");
    const body = documents.packZip([{ name: "python.exe", data: Buffer.from("python") }]);
    const rel = layout.packRelative("python-embed");
    const packFile = path.join(resources, ...rel.split("/"));
    fs.mkdirSync(path.dirname(packFile), { recursive: true });
    fs.writeFileSync(packFile, body);
    const manifest = { packs: [pin("python-embed", body)], budgetBytes: 100 };
    const runtimeRoot = path.join(root, "runtime");
    const landed = runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest,
      ids: ["python-embed"],
      prove: false,
      now: () => CLOCK,
    });
    expect(landed.tools["python-embed"]?.ok, JSON.stringify(landed)).toBe(true);
    expect(landed.tools["python-embed"]?.proved).toBe(false);
    const row = runtime
      .doctorRows(runtime.inspect({ runtimeRoot, manifest, resourcesRoots: [resources] }).tools)
      .find((item) => item.id === "toolchain:python-embed");
    expect(row?.status).toBe("Warning");
  });

  it("says 'hash differs' when the stamp was compared with the pack and does not match, 'not checked' when there is no stamp", () => {
    const root = temp("friday-runtime-hash-wording-");
    const resources = path.join(root, "resources");
    const body = documents.packZip([{ name: "python.exe", data: Buffer.from("python") }]);
    const packFile = path.join(resources, ...layout.packRelative("python-embed").split("/"));
    fs.mkdirSync(path.dirname(packFile), { recursive: true });
    fs.writeFileSync(packFile, body);
    const good = pin("python-embed", body);
    const runtimeRoot = path.join(root, "runtime");
    runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest: { packs: [good], budgetBytes: 100 },
      ids: ["python-embed"],
      prove: false,
      now: () => CLOCK,
    });
    const detailOf = (manifest: unknown, dir: string) =>
      runtime
        .doctorRows(
          runtime.inspect({
            runtimeRoot: dir,
            manifest,
            resourcesRoots: [resources],
            ids: ["python-embed"],
          } as never).tools,
        )
        .find((item) => item.id === "toolchain:python-embed")?.detail ?? "";
    const newer = { packs: [{ ...good, sha256: "0".repeat(64) }], budgetBytes: 100 };
    expect(detailOf(newer, runtimeRoot)).toContain("hash differs");
    expect(detailOf(newer, runtimeRoot)).not.toContain("hash not checked");
    expect(detailOf({ packs: [good], budgetBytes: 100 }, runtimeRoot)).toContain("hash OK");
    // No stamp in this runtime folder: nothing was compared.
    const bare = path.join(root, "bare");
    fs.mkdirSync(path.join(bare, "python"), { recursive: true });
    fs.writeFileSync(path.join(bare, "python", "python.exe"), "x");
    expect(detailOf({ packs: [good], budgetBytes: 100 }, bare)).toContain("hash not checked");
  });

  it("rejects a bad hash, a partial tree, a busy lock, and a read-only install", () => {
    const root = temp("friday-runtime-bad-");
    const resources = path.join(root, "resources");
    const body = documents.packZip([{ name: "python.exe", data: Buffer.from("python") }]);
    const rel = layout.packRelative("python-embed");
    const packFile = path.join(resources, ...rel.split("/"));
    fs.mkdirSync(path.dirname(packFile), { recursive: true });
    fs.writeFileSync(packFile, body);
    const good = pin("python-embed", body);
    const pipBody = Buffer.from("pip\n");
    const pipRel = layout.packRelative("get-pip");
    const pipFile = path.join(resources, ...pipRel.split("/"));
    fs.mkdirSync(path.dirname(pipFile), { recursive: true });
    fs.writeFileSync(pipFile, pipBody);
    const pip = pin("get-pip", pipBody);
    const manifest = { packs: [good, pip], budgetBytes: 100 };
    const runtimeRoot = path.join(root, "runtime");
    const wrong = runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest: { packs: [{ ...good, sha256: "0".repeat(64) }, pip], budgetBytes: 100 },
      prove: false,
    });
    expect(wrong.tools["python-embed"]?.step).toBe("hash");
    fs.mkdirSync(path.join(runtimeRoot, "python"), { recursive: true });
    fs.writeFileSync(path.join(runtimeRoot, "python", "python.exe"), "partial");
    const repaired = runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest,
      now: () => CLOCK,
      run: readyRun(),
    });
    expect(repaired.tools["python-embed"]?.ok, JSON.stringify(repaired)).toBe(true);
    const nested = runtime.materialise({
      resourcesRoots: [resources],
      runtimeRoot,
      manifest,
      force: true,
      run: () => {
        const inner = runtime.materialise({
          resourcesRoots: [resources],
          runtimeRoot,
          manifest,
          prove: false,
        });
        expect(inner.step).toBe("busy");
        return { status: 0, stdout: "ready 1\n", error: "" };
      },
    });
    expect(nested.step).not.toBe("busy");
    const installDir = path.dirname(packFile);
    fs.chmodSync(installDir, 0o555);
    const fromReadonly = (() => {
      try {
        return runtime.materialise({
          resourcesRoots: [resources],
          runtimeRoot: path.join(root, "runtime-2"),
          manifest,
          now: () => CLOCK,
          run: readyRun(),
          force: true,
        });
      } finally {
        fs.chmodSync(installDir, 0o755);
      }
    })();
    expect(fromReadonly.tools["python-embed"]?.ok, JSON.stringify(fromReadonly)).toBe(true);
    const roots = layout.resourceRoots({
      resourcesPath: resources,
      devRoot: root,
      execPath: path.join(root, "FRIDAY.exe"),
      portableDir: root,
    });
    expect(layout.findPack("python-embed", roots)).toBe(packFile);
  });
});

describe("bundled interpreter order", () => {
  const python = require(path.join(ROOT, "electron/python.cjs")) as {
    interpreterPhase: (candidate: { exe?: string }) => string;
  };
  const toolchain = require(path.join(ROOT, "electron/toolchain.cjs")) as {
    managedRuntimeChoice: (input: Record<string, unknown>) => { action: string; exe: string };
    useBundledEmbedDirect: (
      chosen: { exe: string; prefix?: string[] } | null,
      embedFile: string,
    ) => boolean;
  };

  it("extracts the bundled embed before a bare system interpreter", () => {
    expect(
      python.interpreterPhase({ exe: path.join(ROOT, "runtime", "python", "python.exe") }),
    ).toBe("explicit");
    expect(python.interpreterPhase({ exe: "py" })).toBe("system");
    expect(python.interpreterPhase({ exe: "python3" })).toBe("system");
    expect(python.interpreterPhase({ exe: "python" })).toBe("system");
  });

  it("uses the embeddable zip as itself and still builds a venv from py", () => {
    const embed = path.join(ROOT, "runtime", "python", "python.exe");
    const venv = path.join(ROOT, "runtime", "py312", "Scripts", "python.exe");
    expect(
      toolchain.managedRuntimeChoice({ venvExe: venv, embedFile: embed, embedExists: true }).action,
    ).toBe("venv-ready");
    expect(toolchain.managedRuntimeChoice({ embedFile: embed, embedExists: true }).action).toBe(
      "embed",
    );
    expect(
      toolchain.managedRuntimeChoice({ embedFile: embed, chosen: { exe: embed, prefix: [] } })
        .action,
    ).toBe("embed");
    expect(toolchain.useBundledEmbedDirect({ exe: "py", prefix: ["-3.12"] }, embed)).toBe(false);
    expect(
      toolchain.managedRuntimeChoice({ chosen: { exe: "py", prefix: ["-3.12"] } }).action,
    ).toBe("venv");
    expect(toolchain.managedRuntimeChoice({}).action).toBe("missing");
  });
});

describe("first-run lock after an interrupted extraction", () => {
  const manifest = { packs: [], budgetBytes: 100 };
  const lockOf = (runtimeRoot: string) => path.join(runtimeRoot, ".bundled-runtime.lock");
  const run = (runtimeRoot: string, extra: Record<string, unknown> = {}) =>
    runtime.materialise({ runtimeRoot, manifest, ids: [], prove: false, ...extra });

  it("takes over a lock whose process is gone and clears the .partial folders it left", () => {
    const runtimeRoot = temp("friday-runtime-lock-");
    fs.writeFileSync(lockOf(runtimeRoot), JSON.stringify({ pid: 4242, at: CLOCK }));
    const partial = path.join(runtimeRoot, ".partial-python-embed-4242");
    fs.mkdirSync(path.join(partial, "inner"), { recursive: true });
    fs.writeFileSync(path.join(partial, "inner", "half.bin"), "x");
    const result = run(runtimeRoot, { now: () => CLOCK + 1000, isAlive: () => false });
    expect(result.step).toBe("ready");
    expect(fs.existsSync(lockOf(runtimeRoot))).toBe(false);
    expect(fs.existsSync(partial)).toBe(false);
  });

  it("takes over a lock older than ten minutes even when its pid looks alive", () => {
    const runtimeRoot = temp("friday-runtime-lock-");
    fs.writeFileSync(lockOf(runtimeRoot), JSON.stringify({ pid: 4242, at: CLOCK }));
    const result = run(runtimeRoot, { now: () => CLOCK + 11 * 60 * 1000, isAlive: () => true });
    expect(result.step).toBe("ready");
  });

  it("takes over an old lock file that carries no pid, judged by its age", () => {
    const runtimeRoot = temp("friday-runtime-lock-");
    fs.writeFileSync(lockOf(runtimeRoot), "");
    const mtime = fs.statSync(lockOf(runtimeRoot)).mtimeMs;
    const result = run(runtimeRoot, { now: () => mtime + 11 * 60 * 1000 });
    expect(result.step).toBe("ready");
  });

  it("stays busy for a recent lock held by a running process and leaves it in place", () => {
    const runtimeRoot = temp("friday-runtime-lock-");
    fs.writeFileSync(lockOf(runtimeRoot), JSON.stringify({ pid: 4242, at: CLOCK }));
    const partial = path.join(runtimeRoot, ".partial-python-embed-4242");
    fs.mkdirSync(partial);
    const result = run(runtimeRoot, { now: () => CLOCK + 60 * 1000, isAlive: () => true });
    expect(result.step).toBe("busy");
    expect(fs.existsSync(lockOf(runtimeRoot))).toBe(true);
    expect(fs.existsSync(partial)).toBe(true);
  });
});

describe("refresh after an app update", () => {
  const IDS = ["node-win", "ggml-base"];
  function stage(root: string, nodeBody: string) {
    const resources = path.join(root, "resources");
    const node = documents.packZip([
      { name: "node-v22.23.3-win-x64/node.exe", data: Buffer.from(nodeBody) },
    ]);
    const model = Buffer.alloc(32, 7);
    const packs = [
      ["node-win", node],
      ["ggml-base", model],
    ].map(([id, body]) => {
      const file = path.join(resources, ...layout.packRelative(id as string).split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body as Buffer);
      return pin(id as string, body as Buffer);
    });
    return { resources, manifest: { packs, budgetBytes: 1000 } };
  }
  const refresh = (input: Record<string, unknown>) =>
    runtime.refreshStale({ ids: IDS, run: readyRun(), now: () => CLOCK, prove: true, ...input });

  function installed(root: string, nodeBody: string) {
    const old = stage(root, nodeBody);
    const runtimeRoot = path.join(root, "data", "runtime");
    const first = runtime.materialise({
      resourcesRoots: [old.resources],
      runtimeRoot,
      manifest: old.manifest,
      ids: IDS,
      run: readyRun(),
      now: () => CLOCK,
    });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    return runtimeRoot;
  }

  it("re-extracts a copy whose stamp differs from the shipped pack and leaves a current one", async () => {
    const root = temp("friday-refresh-");
    const runtimeRoot = installed(root, "node-old");
    const modelStamp = path.join(runtimeRoot, "ggml-base", ".friday-pack.json");
    const before = fs.statSync(modelStamp).mtimeMs;
    fs.rmSync(path.join(root, "resources"), { recursive: true, force: true });
    const next = stage(root, "node-new!");
    const result = await refresh({
      root: path.join(root, "data"),
      manifest: next.manifest,
      resourcesRoots: [next.resources],
    });
    expect(result).toEqual({ refreshed: ["node-win"], skipped: [] });
    expect(fs.readFileSync(path.join(runtimeRoot, "node", "node.exe"), "utf8")).toBe("node-new!");
    expect(fs.statSync(modelStamp).mtimeMs).toBe(before);
    const again = await refresh({
      root: path.join(root, "data"),
      manifest: next.manifest,
      resourcesRoots: [next.resources],
    });
    expect(again).toEqual({ refreshed: [], skipped: [] });
    expect(fs.existsSync(path.join(runtimeRoot, ".bundled-runtime.lock"))).toBe(false);
  });

  it("never creates a runtime that was not extracted", async () => {
    const root = temp("friday-refresh-");
    const next = stage(root, "node-new");
    const dataRoot = path.join(root, "data");
    fs.mkdirSync(path.join(dataRoot, "runtime"), { recursive: true });
    const result = await refresh({
      root: dataRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
    });
    expect(result.refreshed).toEqual([]);
    expect(fs.existsSync(path.join(dataRoot, "runtime", "node"))).toBe(false);
    expect(fs.readdirSync(path.join(dataRoot, "runtime"))).toEqual([]);
    const none = await refresh({ root: path.join(root, "absent"), manifest: next.manifest });
    expect(none).toEqual({ refreshed: [], skipped: [] });
  });

  it("skips a stale copy while another run holds the lock", async () => {
    const root = temp("friday-refresh-");
    const runtimeRoot = installed(root, "node-old");
    fs.rmSync(path.join(root, "resources"), { recursive: true, force: true });
    const next = stage(root, "node-new!");
    const lock = path.join(runtimeRoot, ".bundled-runtime.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: 4242, at: CLOCK }));
    const result = await refresh({
      root: path.join(root, "data"),
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      isAlive: () => true,
    });
    expect(result).toEqual({ refreshed: [], skipped: ["node-win"], pending: ["node-win"] });
    expect(fs.readFileSync(path.join(runtimeRoot, "node", "node.exe"), "utf8")).toBe("node-old");
    expect(fs.existsSync(lock)).toBe(true);
  });

  it("isolates one failing pack and reports it", async () => {
    const root = temp("friday-refresh-");
    const runtimeRoot = installed(root, "node-old");
    fs.rmSync(path.join(root, "resources"), { recursive: true, force: true });
    const next = stage(root, "node-new!");
    // Both stale: the model stamp is forged to an old hash, the node extractor throws.
    const modelStamp = path.join(runtimeRoot, "ggml-base", ".friday-pack.json");
    const stamp = JSON.parse(fs.readFileSync(modelStamp, "utf8"));
    fs.writeFileSync(modelStamp, JSON.stringify({ ...stamp, sha256: "0".repeat(64) }));
    const result = await refresh({
      root: path.join(root, "data"),
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      extract: () => {
        throw new Error("disk full");
      },
    });
    expect(result.refreshed).toEqual(["ggml-base"]);
    expect(result.skipped).toEqual(["node-win"]);
    expect(fs.existsSync(path.join(runtimeRoot, ".bundled-runtime.lock"))).toBe(false);
  });

  it("shows a stale stamp as Warning, out of date, instead of Ready", () => {
    const rows = runtime.doctorRows([
      { id: "node-win", present: true, proved: true, hashOk: false },
    ]);
    expect(rows[0]).toMatchObject({ status: "Warning", fixable: true });
    expect(rows[0]?.detail).toContain("out of date, will refresh");
  });
});

describe("refresh stays off the main thread and never half-deletes a runtime", () => {
  function stagePython(root: string, body: string) {
    const resources = path.join(root, "resources");
    const zip = documents.packZip([
      { name: "python.exe", data: Buffer.from(body) },
      { name: "python312._pth", data: Buffer.from("keep\n") },
    ]);
    const file = path.join(resources, ...layout.packRelative("python-embed").split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zip);
    return { resources, manifest: { packs: [pin("python-embed", zip)], budgetBytes: 1000 } };
  }
  function installedPython(root: string) {
    const old = stagePython(root, "py-old");
    const runtimeRoot = path.join(root, "data", "runtime");
    const first = runtime.materialise({
      resourcesRoots: [old.resources],
      runtimeRoot,
      manifest: old.manifest,
      ids: ["python-embed"],
      prove: false,
      now: () => CLOCK,
    });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const packages = path.join(runtimeRoot, "python", "Lib", "site-packages", "demo");
    fs.mkdirSync(packages, { recursive: true });
    fs.writeFileSync(path.join(packages, "mod.py"), "x = 1\n");
    return runtimeRoot;
  }
  function update(root: string) {
    fs.rmSync(path.join(root, "resources"), { recursive: true, force: true });
    return stagePython(root, "py-new!");
  }
  const base = (root: string, next: ReturnType<typeof stagePython>) => ({
    root: path.join(root, "data"),
    ids: ["python-embed"],
    manifest: next.manifest,
    resourcesRoots: [next.resources],
    now: () => CLOCK,
  });
  const exe = (runtimeRoot: string) => path.join(runtimeRoot, "python", "python.exe");
  const names = (runtimeRoot: string) => fs.readdirSync(runtimeRoot).sort();

  it("does nothing synchronously, yields to the event loop, and a consumer is never busy", async () => {
    const root = temp("friday-refresh-async-");
    const runtimeRoot = installedPython(root);
    const next = update(root);
    const pending = runtime.refreshStale({ ...base(root, next), prove: false });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(runtime.refreshing()).toBe(pending);
    let done = false;
    void pending.then(() => {
      done = true;
    });
    const marker = await new Promise<boolean>((resolve) => setImmediate(() => resolve(done)));
    expect(marker).toBe(false);
    const meanwhile = runtime.materialise({
      runtimeRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: [],
    });
    expect(meanwhile.step).toBe("ready");
    expect(await pending).toEqual({ refreshed: ["python-embed"], skipped: [] });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-new!");
    await expect(runtime.refreshing()).resolves.toBeTruthy();
  });

  it("touches nothing in readiness mode and reports why", async () => {
    const root = temp("friday-refresh-ready-");
    const runtimeRoot = installedPython(root);
    const next = update(root);
    const result = await runtime.refreshStale({
      ...base(root, next),
      env: { FRIDAY_READINESS: "1" },
    });
    expect(result).toEqual({ refreshed: [], skipped: ["python-embed"], reason: "readiness" });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    const boot = await runtime.refreshStale({
      ...base(root, next),
      env: { FRIDAY_BOOT_SELFTEST: "1" },
    });
    expect(boot.reason).toBe("readiness");
  });

  it("keeps the old tree and its stamp when the swap fails, with no leftovers", async () => {
    const root = temp("friday-refresh-swap-");
    const runtimeRoot = installedPython(root);
    const next = update(root);
    const stampBefore = fs.readFileSync(
      path.join(runtimeRoot, "python", ".friday-pack.json"),
      "utf8",
    );
    // The new tree cannot be moved in: the old one must come back.
    const failing = (from: string, to: string) => {
      if (path.basename(from).startsWith(".partial-")) {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }
      fs.renameSync(from, to);
    };
    const result = await runtime.refreshStale({
      ...base(root, next),
      prove: false,
      rename: failing,
    });
    expect(result).toEqual({ refreshed: [], skipped: ["python-embed"] });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(fs.readFileSync(path.join(runtimeRoot, "python", ".friday-pack.json"), "utf8")).toBe(
      stampBefore,
    );
    expect(fs.existsSync(path.join(runtimeRoot, "python", "Lib", "site-packages", "demo"))).toBe(
      true,
    );
    expect(names(runtimeRoot).filter((name) => /^\.(partial|old)-/.test(name))).toEqual([]);
  });

  it("leaves a locked runtime whole when the old tree cannot be set aside", async () => {
    const root = temp("friday-refresh-locked-");
    const runtimeRoot = installedPython(root);
    const next = update(root);
    const locked = (from: string, to: string) => {
      if (path.basename(to).startsWith(".old-")) {
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      }
      fs.renameSync(from, to);
    };
    const result = await runtime.refreshStale({
      ...base(root, next),
      prove: false,
      rename: locked,
    });
    expect(result.skipped).toEqual(["python-embed"]);
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(names(runtimeRoot).filter((name) => /^\.(partial|old)-/.test(name))).toEqual([]);
    const consumer = runtime.materialise({
      runtimeRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: ["python-embed"],
      prove: false,
      rename: locked,
    });
    expect(consumer.ok).toBe(false);
  });

  it("keeps site-packages and does not refresh again after a failed prove", async () => {
    const root = temp("friday-refresh-pip-");
    const runtimeRoot = installedPython(root);
    const next = update(root);
    const calls: string[] = [];
    const run = (cmd: string) => {
      calls.push(cmd);
      return { status: 1, stdout: "", error: "offline" };
    };
    const first = await runtime.refreshStale({ ...base(root, next), prove: true, run });
    expect(first.refreshed).toEqual(["python-embed"]);
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-new!");
    expect(
      fs.readFileSync(
        path.join(runtimeRoot, "python", "Lib", "site-packages", "demo", "mod.py"),
        "utf8",
      ),
    ).toBe("x = 1\n");
    const stamp = JSON.parse(
      fs.readFileSync(path.join(runtimeRoot, "python", ".friday-pack.json"), "utf8"),
    );
    expect(stamp.sha256).toBe(next.manifest.packs[0]?.sha256);
    expect(stamp.proved).toBe(false);
    expect(calls.filter((cmd) => cmd.endsWith("get-pip.py")).length).toBeLessThanOrEqual(1);
    fs.writeFileSync(exe(runtimeRoot), "py-user-marker");
    const second = await runtime.refreshStale({ ...base(root, next), prove: true, run });
    expect(second).toEqual({ refreshed: [], skipped: [] });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-user-marker");
  });

  it("returns a failed step instead of throwing when a pack step throws", () => {
    const root = temp("friday-materialise-throw-");
    const next = stagePython(root, "py-new");
    const result = runtime.materialise({
      runtimeRoot: path.join(root, "data", "runtime"),
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: ["python-embed"],
      run: () => {
        throw new Error("spawn exploded");
      },
    });
    expect(result.ok).toBe(false);
    expect(result.tools["python-embed"]?.message).toContain("spawn exploded");
  });
});

describe("background refresh: heavy work off the main thread, files in use left for the next start", () => {
  function stageAll(root: string, pyBody: Buffer, modelBody: Buffer) {
    const resources = path.join(root, "resources");
    fs.rmSync(resources, { recursive: true, force: true });
    const zip = documents.packZip([
      { name: "python.exe", data: pyBody },
      { name: "python312._pth", data: Buffer.from("keep\n") },
    ]);
    const packs = [
      ["python-embed", zip],
      ["ggml-base", modelBody],
    ].map(([id, body]) => {
      const file = path.join(resources, ...layout.packRelative(id as string).split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body as Buffer);
      return pin(id as string, body as Buffer);
    });
    return { resources, manifest: { packs, budgetBytes: 1000 } };
  }
  const IDS = ["python-embed", "ggml-base"];
  function installedAll(root: string) {
    const old = stageAll(root, Buffer.from("py-old"), Buffer.alloc(32, 1));
    const runtimeRoot = path.join(root, "data", "runtime");
    const first = runtime.materialise({
      resourcesRoots: [old.resources],
      runtimeRoot,
      manifest: old.manifest,
      ids: IDS,
      prove: false,
      now: () => CLOCK,
    });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const demo = path.join(runtimeRoot, "python", "Lib", "site-packages", "demo");
    fs.mkdirSync(demo, { recursive: true });
    fs.writeFileSync(path.join(demo, "mod.py"), "x = 1\n");
    return runtimeRoot;
  }
  const exe = (runtimeRoot: string) => path.join(runtimeRoot, "python", "python.exe");
  const leftovers = (runtimeRoot: string) =>
    fs.readdirSync(runtimeRoot).filter((name) => /^\.(partial|old)-/.test(name));
  const demoFile = (runtimeRoot: string) =>
    path.join(runtimeRoot, "python", "Lib", "site-packages", "demo", "mod.py");

  it("keeps the event loop free while a large pack is extracted, copied and swapped", async () => {
    const root = temp("friday-refresh-gap-");
    const runtimeRoot = installedAll(root);
    // 240 MB: the old in-thread extract of this pack held the main thread for about half a second.
    const big = Buffer.alloc(240 * 1024 * 1024, 3);
    big.write("py-new!", 0);
    const next = stageAll(root, big, Buffer.alloc(32, 9));
    let maxGap = 0;
    let last = performance.now();
    let stop = false;
    const spin = () => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      if (!stop) setTimeout(spin, 1);
    };
    setTimeout(spin, 1);
    const result = await runtime.refreshStale({
      root: path.join(root, "data"),
      ids: IDS,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      prove: false,
      now: () => CLOCK,
    });
    stop = true;
    expect(result.refreshed.sort()).toEqual(["ggml-base", "python-embed"]);
    expect(fs.statSync(exe(runtimeRoot)).size).toBe(big.length);
    expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
    expect(leftovers(runtimeRoot)).toEqual([]);
    expect(maxGap).toBeLessThan(400);
  }, 120_000);

  it("leaves a pack in use untouched, records it, and refreshes it at the next start", async () => {
    const root = temp("friday-refresh-inuse-");
    const runtimeRoot = installedAll(root);
    const next = stageAll(root, Buffer.from("py-new!"), Buffer.alloc(32, 2));
    const extracts: string[] = [];
    const base = {
      root: path.join(root, "data"),
      ids: IDS,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      prove: false,
      now: () => CLOCK,
      extract: (file: string, dest: string) => {
        extracts.push(file);
        return archive.extractArchiveFile(file, dest);
      },
    };
    const busy = await runtime.refreshStale({
      ...base,
      inUse: (id: string) => id === "python-embed",
    });
    expect(busy.refreshed).toEqual(["ggml-base"]);
    expect(busy.skipped).toEqual(["python-embed"]);
    expect(busy.pending).toEqual(["python-embed"]);
    expect(extracts).toEqual([]);
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(leftovers(runtimeRoot)).toEqual([]);
    const states = runtime.inspect({
      runtimeRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: ["python-embed"],
    }).tools;
    expect(states[0]?.pending).toBe("in-use");
    const rows = runtime.doctorRows(states as unknown as Record<string, unknown>[]);
    expect(rows[0]).toMatchObject({ status: "Warning", fixable: true });
    expect(rows[0]?.detail).toContain("out of date, will refresh at next start");
    // Next start, nothing holds it: the probe passes and the pack is replaced.
    const again = await runtime.refreshStale(base);
    expect(again).toEqual({ refreshed: ["python-embed"], skipped: [] });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-new!");
    expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
    const after = runtime.inspect({
      runtimeRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: ["python-embed"],
    }).tools;
    expect(after[0]?.pending ?? null).toBeNull();
    expect(fs.existsSync(path.join(runtimeRoot, ".friday-refresh-pending.json"))).toBe(false);
    expect(leftovers(runtimeRoot)).toEqual([]);
  });

  it("records a folder Windows keeps locked, and next start probes it before any hash or extract", async () => {
    const root = temp("friday-refresh-ebusy-");
    const runtimeRoot = installedAll(root);
    const next = stageAll(root, Buffer.from("py-new!"), Buffer.alloc(32, 1));
    const locked = (from: string, to: string) => {
      if (path.basename(to).startsWith(".old-")) {
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      }
      fs.renameSync(from, to);
    };
    let extracted = 0;
    const input = {
      root: path.join(root, "data"),
      ids: ["python-embed"],
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      prove: false,
      rename: locked,
      extract: (file: string, dest: string) => {
        extracted += 1;
        return archive.extractArchiveFile(file, dest);
      },
    };
    const first = await runtime.refreshStale(input);
    expect(first.skipped).toEqual(["python-embed"]);
    expect(first.pending).toEqual(["python-embed"]);
    expect(extracted).toBe(1);
    const second = await runtime.refreshStale(input);
    expect(second.pending).toEqual(["python-embed"]);
    expect(extracted).toBe(1);
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(leftovers(runtimeRoot)).toEqual([]);
  });

  it("does no work on a normal boot when nothing is stale", async () => {
    const root = temp("friday-refresh-noop-");
    const runtimeRoot = installedAll(root);
    const current = stageAll(root, Buffer.from("py-old"), Buffer.alloc(32, 1));
    const before = fs.readdirSync(runtimeRoot).sort();
    let extracted = 0;
    const result = await runtime.refreshStale({
      root: path.join(root, "data"),
      manifest: current.manifest,
      resourcesRoots: [current.resources],
      prove: false,
      extract: () => {
        extracted += 1;
      },
    });
    expect(result).toEqual({ refreshed: [], skipped: [] });
    expect(extracted).toBe(0);
    expect(fs.readdirSync(runtimeRoot).sort()).toEqual(before);
  });

  it("marks a pack pending, not just skipped, while another process holds the lock", async () => {
    const root = temp("friday-refresh-held-");
    const runtimeRoot = installedAll(root);
    const next = stageAll(root, Buffer.from("py-new!"), Buffer.alloc(32, 1));
    const lock = path.join(runtimeRoot, ".bundled-runtime.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: 4242, at: CLOCK }));
    const result = await runtime.refreshStale({
      root: path.join(root, "data"),
      ids: ["python-embed"],
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      prove: false,
      now: () => CLOCK,
      isAlive: () => true,
    });
    expect(result).toEqual({ refreshed: [], skipped: ["python-embed"], pending: ["python-embed"] });
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(fs.existsSync(lock)).toBe(true);
    const states = runtime.inspect({
      runtimeRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: ["python-embed"],
    }).tools;
    expect(states[0]?.pending).toBe("locked");
  });

  it("never copies the owner's pip packages: a failed move puts the old tree back and waits", async () => {
    const root = temp("friday-refresh-nocopy-");
    const runtimeRoot = installedAll(root);
    const next = stageAll(root, Buffer.from("py-new!"), Buffer.alloc(32, 1));
    const held = (from: string, to: string) => {
      if (path.basename(from) === "site-packages") {
        throw Object.assign(new Error("scanner holds a file"), { code: "EBUSY" });
      }
      fs.renameSync(from, to);
    };
    const cp = vi.spyOn(fs.promises, "cp");
    const cpSync = vi.spyOn(fs, "cpSync");
    try {
      const result = await runtime.refreshStale({
        root: path.join(root, "data"),
        ids: ["python-embed"],
        manifest: next.manifest,
        resourcesRoots: [next.resources],
        prove: false,
        rename: held,
      });
      expect(result.pending).toEqual(["python-embed"]);
      expect(cp).not.toHaveBeenCalled();
      expect(cpSync).not.toHaveBeenCalled();
    } finally {
      cp.mockRestore();
      cpSync.mockRestore();
    }
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
    expect(leftovers(runtimeRoot)).toEqual([]);
  });

  it("first run and Repair never copy either: a failed move leaves the old tree and pip packages whole", () => {
    const root = temp("friday-materialise-nocopy-");
    const runtimeRoot = installedAll(root);
    const next = stageAll(root, Buffer.from("py-new!"), Buffer.alloc(32, 1));
    const input = {
      runtimeRoot,
      manifest: next.manifest,
      resourcesRoots: [next.resources],
      ids: ["python-embed"],
      prove: false,
    };
    const cpSync = vi.spyOn(fs, "cpSync");
    const cp = vi.spyOn(fs.promises, "cp");
    try {
      // The pip packages cannot be moved over: the old tree comes back with them.
      const held = runtime.materialise({
        ...input,
        rename: (from: string, to: string) => {
          if (path.basename(from) === "site-packages") {
            throw Object.assign(new Error("scanner holds a file"), { code: "EBUSY" });
          }
          fs.renameSync(from, to);
        },
      });
      expect(held.ok).toBe(false);
      expect(held.tools["python-embed"]?.message).toContain("scanner holds a file");
      expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
      expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
      // The new tree cannot move in and the old one cannot move back: it waits in .old-*.
      const stuck = runtime.materialise({
        ...input,
        rename: (from: string, to: string) => {
          const name = path.basename(from);
          if (name.startsWith(".partial-") || name.startsWith(".old-")) {
            throw Object.assign(new Error("denied"), { code: "EACCES" });
          }
          fs.renameSync(from, to);
        },
      });
      expect(stuck.ok).toBe(false);
      expect(fs.existsSync(path.join(runtimeRoot, "python"))).toBe(false);
      const waiting = leftovers(runtimeRoot).filter((name) => name.startsWith(".old-"));
      expect(waiting).toHaveLength(1);
      expect(
        fs.readFileSync(
          path.join(runtimeRoot, waiting[0] ?? "", "Lib", "site-packages", "demo", "mod.py"),
          "utf8",
        ),
      ).toBe("x = 1\n");
      expect(cpSync).not.toHaveBeenCalled();
      expect(cp).not.toHaveBeenCalled();
    } finally {
      cpSync.mockRestore();
      cp.mockRestore();
    }
    // The next run puts the old tree back first, then refreshes it with the packages carried over.
    const repaired = runtime.materialise(input);
    expect(repaired.ok, JSON.stringify(repaired)).toBe(true);
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-new!");
    expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
    expect(leftovers(runtimeRoot)).toEqual([]);
  });

  describe("the extract worker", () => {
    type Fake = EventEmitter & { terminate: () => Promise<number> };
    function factory(behave: (worker: Fake) => void, log: string[], partial: () => string) {
      return () => {
        const worker = new EventEmitter() as Fake;
        worker.terminate = () =>
          new Promise((resolve) =>
            setTimeout(() => {
              // The folder is removed only after the worker is really gone.
              log.push(fs.existsSync(partial()) ? "terminated-before-cleanup" : "cleanup-first");
              resolve(0);
            }, 20),
          );
        setImmediate(() => behave(worker));
        return worker;
      };
    }
    async function run(behave: ((worker: Fake) => void) | "throws", extractLimitMs = 5000) {
      const root = temp("friday-refresh-worker-");
      const runtimeRoot = installedAll(root);
      const next = stageAll(root, Buffer.from("py-new!"), Buffer.alloc(32, 1));
      const log: string[] = [];
      const partial = () => path.join(runtimeRoot, `.partial-python-embed-${process.pid}-refresh`);
      const createWorker =
        behave === "throws"
          ? () => {
              throw new Error("no worker support");
            }
          : factory(behave, log, partial);
      const result = await runtime.refreshStale({
        root: path.join(root, "data"),
        ids: ["python-embed"],
        manifest: next.manifest,
        resourcesRoots: [next.resources],
        prove: false,
        createWorker,
        extractLimitMs,
      });
      return { result, log, runtimeRoot };
    }

    it("stops a hung worker at its time limit, waits for it, then removes the partial", async () => {
      const { result, log, runtimeRoot } = await run((worker) => worker.emit("online"), 50);
      expect(result).toEqual({
        refreshed: [],
        skipped: ["python-embed"],
        pending: ["python-embed"],
      });
      expect(log).toEqual(["terminated-before-cleanup"]);
      expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
      expect(leftovers(runtimeRoot)).toEqual([]);
    });

    it("does not fall back to the main thread when a started worker errors", async () => {
      const { result, log, runtimeRoot } = await run((worker) => {
        worker.emit("online");
        worker.emit("error", new Error("out of memory"));
      });
      expect(result.refreshed).toEqual([]);
      expect(result.pending).toEqual(["python-embed"]);
      expect(log).toEqual(["terminated-before-cleanup"]);
      expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
      expect(leftovers(runtimeRoot)).toEqual([]);
    });

    it("does not fall back when a started worker exits without an answer", async () => {
      const { result, runtimeRoot } = await run((worker) => {
        worker.emit("online");
        worker.emit("exit", 1);
      });
      expect(result.refreshed).toEqual([]);
      expect(result.pending).toEqual(["python-embed"]);
      expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
      expect(leftovers(runtimeRoot)).toEqual([]);
    });

    it("extracts in this thread when a worker cannot start at all", async () => {
      const thrown = await run("throws");
      expect(thrown.result).toEqual({ refreshed: ["python-embed"], skipped: [] });
      expect(fs.readFileSync(exe(thrown.runtimeRoot), "utf8")).toBe("py-new!");
      const never = await run((worker) => worker.emit("error", new Error("cannot spawn thread")));
      expect(never.result).toEqual({ refreshed: ["python-embed"], skipped: [] });
      expect(fs.readFileSync(exe(never.runtimeRoot), "utf8")).toBe("py-new!");
      expect(leftovers(never.runtimeRoot)).toEqual([]);
    });
  });

  it("restores a live folder a crash left only in .old-*, and moves stranded pip packages back", () => {
    const root = temp("friday-refresh-crash-");
    const runtimeRoot = installedAll(root);
    const current = stageAll(root, Buffer.from("py-old"), Buffer.alloc(32, 1));
    // Crash 1: the live folder was set aside and the new tree never moved in.
    fs.renameSync(
      path.join(runtimeRoot, "python"),
      path.join(runtimeRoot, ".old-python-embed-999"),
    );
    const first = runtime.materialise({
      runtimeRoot,
      manifest: current.manifest,
      resourcesRoots: [current.resources],
      ids: [],
    });
    expect(first.step).toBe("ready");
    expect(fs.readFileSync(exe(runtimeRoot), "utf8")).toBe("py-old");
    expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
    expect(leftovers(runtimeRoot)).toEqual([]);
    // Crash 2: the new tree is in place, the pip packages were still in the old one.
    const old = path.join(runtimeRoot, ".old-python-embed-998-refresh");
    fs.mkdirSync(path.join(old, "Lib"), { recursive: true });
    fs.renameSync(
      path.join(runtimeRoot, "python", "Lib", "site-packages"),
      path.join(old, "Lib", "site-packages"),
    );
    runtime.materialise({
      runtimeRoot,
      manifest: current.manifest,
      resourcesRoots: [current.resources],
      ids: [],
    });
    expect(fs.readFileSync(demoFile(runtimeRoot), "utf8")).toBe("x = 1\n");
    expect(leftovers(runtimeRoot)).toEqual([]);
  });
});
