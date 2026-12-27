/**
 * FRIDAY · locally built assets are wired into the running app
 *
 * The modules that find a CMD build next to the install (local-sources, staged-assets, install-inventory) were finished
 * but had no caller in electron/main.cjs. These tests pin the production callers, the new channel installer:adopt-local
 * (handler, budget class, preload, page) and run the real main-process functions against fakes: no registry, no
 * network, no clock and nothing of this checkout.
 */
import { installPart } from "./helpers/install-page-source";
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const main = read("electron/main.cjs");
const preload = read("electron/preload.cjs");
const page = installPart("LocalBuildsPanel.tsx");
const table = require(path.join(root, "electron/ipc-budget-table.cjs")) as {
  CHANNEL_CLASS: Record<string, string>;
};

/** The source of one top-level function of main.cjs, found by its name and balanced braces. */
function functionSource(name: string): string {
  const start = main.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  expect(start, `${name} is declared in main.cjs`).toBeGreaterThanOrEqual(0);
  const open = main.indexOf("{", main.indexOf(")", start));
  let depth = 0;
  for (let i = open; i < main.length; i += 1) {
    if (main[i] === "{") depth += 1;
    else if (main[i] === "}") {
      depth -= 1;
      if (depth === 0) return main.slice(start, i + 1);
    }
  }
  throw new Error(`${name} is not closed`);
}

function build<T>(name: string, scope: Record<string, unknown>): T {
  const names = Object.keys(scope);
  const make = new Function(...names, `return (${functionSource(name)});`);
  return make(...names.map((key) => scope[key])) as T;
}

/** The text of one ipcMain.handle(channel, ...) block, up to the next top-level statement. */
function handlerSource(channel: string, closed = false): string {
  const start = main.indexOf(`ipcMain.handle("${channel}"`);
  expect(start, `${channel} is handled in main.cjs`).toBeGreaterThanOrEqual(0);
  if (closed) return main.slice(start, main.indexOf("\n});", start) + 4);
  const next = main.indexOf("\nipcMain.handle(", start + 1);
  return main.slice(start, next < 0 ? undefined : next);
}

describe("a change of the folder copies the old one before the boot steps seed the new one", () => {
  const body = (name: string) => {
    const start = main.indexOf(`async function ${name}(`);
    return main.slice(start, main.indexOf("\n}\n", start));
  };
  const at = (source: string, needle: string) => {
    const index = source.indexOf(needle);
    expect(index, needle).toBeGreaterThanOrEqual(0);
    return index;
  };
  const change = body("changeFridayFolder");
  const copyAt = at(change, "await migrateWorkspaceData(previousRoot, resolvedRoot)");

  it("copies first, then writes the config and the boot data", () => {
    expect(at(change, "ensureCanonicalConfig(resolvedRoot);")).toBeGreaterThan(copyAt);
    expect(at(change, "ensureRootFiles(resolvedRoot")).toBeGreaterThan(copyAt);
    expect(at(change, "runDataBootSteps(resolvedRoot);")).toBeGreaterThan(copyAt);
    expect(at(change, "restartKernel();")).toBeGreaterThan(
      at(change, "runDataBootSteps(resolvedRoot);"),
    );
  });

  it("creates the folders before the copy, so the copy has somewhere to go", () => {
    const copy = body("migrateWorkspaceData");
    expect(at(copy, "paths.ensureStructure(to);")).toBeLessThan(
      at(copy, "rootMove.copyOwn(from, to"),
    );
    expect(at(change, "paths.ensureStructure(resolvedRoot);")).toBeGreaterThan(copyAt);
  });

  it("adopts staged downloads and local builds into free places only after the copy", () => {
    expect(at(change, "await adoptStagedDownloads(resolvedRoot)")).toBeGreaterThan(copyAt);
  });
});

describe("adoptStagedDownloads logs every item by its result", () => {
  const run = async (report: unknown, off = false) => {
    const lines: string[] = [];
    const adopt = vi.fn(async () => report);
    const fn = build<(root: string) => Promise<unknown>>("adoptStagedDownloads", {
      stagedAssets: { adopt },
      localBuildsOn: () => !off,
      log: (line: string) => lines.push(line),
      process: { env: { PATH: "x" } },
    });
    await fn("/r");
    return { lines: lines.join("\n"), adopt };
  };

  it("names adopted, in-place, skipped with the reason, and failed items", async () => {
    const { lines } = await run({
      moved: [],
      failed: [{ item: "models/c", error: "disk full" }],
      items: [
        { id: "models/a", origin: "/b", result: "adopted", reason: "copied" },
        {
          id: "models/b",
          origin: "/r",
          result: "in-place",
          reason: "build root is the install root",
        },
        { id: "models/d", origin: "/b", result: "skipped", reason: "not verified" },
        { id: "models/c", origin: "/b", result: "skipped", reason: "failed: disk full" },
      ],
    });
    expect(lines).toMatch(/models\/a.*adopted/);
    expect(lines).toMatch(/models\/b.*in place/);
    expect(lines).toMatch(/models\/d.*skipped.*not verified/);
    expect(lines).toMatch(/models\/c.*disk full/);
  });

  it("turns build roots off for this call when install.useLocalBuilds is off", async () => {
    const { adopt } = await run({ moved: [], failed: [], items: [] }, true);
    const options = (adopt.mock.calls[0] as unknown[])[1] as { env: Record<string, string> };
    expect(options.env["FRIDAY_LOCAL_BUNDLES"]).toBe("0");
    expect(options.env["PATH"]).toBe("x");
  });

  it("passes no override when local builds are on", async () => {
    const { adopt } = await run({ moved: [], failed: [], items: [] });
    const options = (adopt.mock.calls[0] as unknown[])[1] as { env?: unknown } | undefined;
    expect(options?.env).toBeUndefined();
  });

  it("never throws", async () => {
    const lines: string[] = [];
    const fn = build<(root: string) => Promise<unknown>>("adoptStagedDownloads", {
      stagedAssets: {
        adopt: async () => {
          throw new Error("boom");
        },
      },
      localBuildsOn: () => true,
      log: (line: string) => lines.push(line),
      process: { env: {} },
    });
    await expect(fn("/r")).resolves.toBeNull();
    expect(lines.join("\n")).toContain("boom");
  });
});

describe("production callers", () => {
  it("main.cjs calls discoverLocalBundles, adopt, and passes localSources to writeInventory", () => {
    expect(main.match(/localSources\.discoverLocalBundles\(/g)?.length ?? 0).toBeGreaterThanOrEqual(
      1,
    );
    expect(main).toMatch(/stagedAssets\.adopt\(/);
    const record = functionSource("recordInventory");
    expect(record).toMatch(/installInventory\.writeInventoryAsync\([^;]*localSources:/s);
  });

  it("recordInventory hands the inventory a reader of local builds that honours the setting", () => {
    const written: Array<{ options: { localSources?: () => unknown[] } }> = [];
    const entries = [{ origin: "installers", dir: "/r/installer/installers/1", bundle: {} }];
    const record = build<(scan: unknown) => void>("recordInventory", {
      getWorkspaceRoot: () => "/r",
      installInventory: {
        writeInventoryAsync: async (_root: string, _scan: unknown, options: never) =>
          written.push({ options }),
      },
      discoverLocalBuilds: () => entries,
      latestSeen: null,
      productVersion: () => "1.0.0.0",
      readinessTrace: { backgroundWorkAllowed: () => false },
      runPostUpdateModelCheck: () => undefined,
    });
    record({ tools: [{ id: "git" }] });
    expect(written).toHaveLength(1);
    expect(written[0]?.options.localSources?.()).toBe(entries);
  });

  it("discoverLocalBuilds reads the stored toggle and the app version, and remembers a short while", () => {
    const calls: unknown[][] = [];
    let now = 1000;
    let toggle = true;
    const memo = { key: "", at: 0, entries: [] as unknown[] };
    const discover = build<(root?: string) => unknown[]>("discoverLocalBuilds", {
      getWorkspaceRoot: () => "/r",
      localSources: {
        discoverLocalBundles: (...args: unknown[]) => {
          calls.push(args);
          return [{ origin: "installers", dir: "/d", bundle: {} }];
        },
      },
      ownerPrefToggle: () => toggle,
      productVersion: () => "1.2.5.8",
      localBuildsMemo: memo,
      LOCAL_BUILDS_MEMO_MS: 30_000,
      Date: { now: () => now },
    });
    expect(discover()).toHaveLength(1);
    expect(discover()).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("/r");
    expect(calls[0]?.[1]).toMatchObject({ useLocalBuilds: true, appVersion: "1.2.5.8" });
    toggle = false;
    discover();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[1]).toMatchObject({ useLocalBuilds: false });
    now += 60_000;
    discover();
    expect(calls).toHaveLength(3);
    expect(discover("")).toEqual([]);
  });
});

describe("installer:catalog rows carry localSource, additively", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-local-rows-"));
  fs.mkdirSync(path.join(dir, "models", "friday-ear"), { recursive: true });
  fs.writeFileSync(path.join(dir, "models", "friday-ear", "model.bin"), "0123456789");
  const entry = {
    origin: "installers",
    dir,
    bundle: {
      models: [
        {
          fridayId: "friday-ear",
          dir: "models/friday-ear",
          files: [{ path: "model.bin", bytes: 10 }],
        },
        {
          fridayId: "friday-gone",
          dir: "models/friday-gone",
          files: [{ path: "m.bin", bytes: 4 }],
        },
        {
          fridayId: "friday-short",
          dir: "models/friday-ear",
          files: [{ path: "model.bin", bytes: 99 }],
        },
      ],
    },
  };
  const rows = [
    { id: "voice:friday-ear", kind: "voice-model", installed: false },
    { id: "voice:friday-gone", kind: "voice-model", installed: false },
    { id: "voice:friday-short", kind: "voice-model", installed: false },
    { id: "git", kind: "tool", installed: true },
  ];
  const withLocal = build<
    (catalog: unknown, entries: unknown[]) => { rows: Array<Record<string, unknown>> }
  >("catalogWithLocalSources", {
    installInventory: require(path.join(root, "electron/install-inventory.cjs")),
    getWorkspaceRoot: () => null,
  });

  it("adds { origin, dir } only to a row a bundle holds with its files on this PC", () => {
    const out = withLocal({ ok: true, rows }, [entry]);
    expect(out.rows[0]?.["localSource"]).toEqual({ origin: "installers", dir });
    expect("localSource" in (out.rows[1] ?? {})).toBe(false);
    expect("localSource" in (out.rows[2] ?? {})).toBe(false);
    expect("localSource" in (out.rows[3] ?? {})).toBe(false);
  });

  it("returns the catalog as it was when nothing is found or the catalog is not a list", () => {
    const catalog = { ok: true, rows };
    expect(withLocal(catalog, [])).toBe(catalog);
    const broken = { ok: false };
    expect(withLocal(broken, [entry])).toBe(broken);
  });

  it("the handler wraps the existing catalog read and starts no job", () => {
    const handler = handlerSource("installer:catalog");
    expect(handler).toContain("catalogWithLocalSources(");
    expect(handler).toContain("getInstallerCatalog().catalog()");
    expect(handler).not.toMatch(/runJob/);
  });
});

describe("installer:adopt-local: handler, budget class, preload, page", () => {
  it("is a long job with no deadline, in the preload and handled in main", () => {
    expect(table.CHANNEL_CLASS["installer:adopt-local"]).toBe("long-job");
    expect(preload).toMatch(
      /adoptLocalBuilds: \(\) => ipcRenderer\.invoke\("installer:adopt-local"\)/,
    );
    expect(main).toContain('ipcMain.handle("installer:adopt-local"');
  });

  it("the handler adopts for the chosen folder and returns the per-item rows", async () => {
    const adopt = vi.fn(async (_root: string) => ({
      moved: [],
      failed: [],
      sources: ["/b"],
      items: [{ id: "models/a", origin: "/b", result: "adopted", reason: "copied" }],
    }));
    const memo = { key: "k", at: 5, entries: [1] as unknown[] };
    let handle: ((...args: unknown[]) => Promise<Record<string, unknown>>) | null = null;
    const body = handlerSource("installer:adopt-local", true);
    const make = new Function(
      "ipcMain",
      "getWorkspaceRoot",
      "localBuildsOn",
      "adoptStagedDownloads",
      "localBuildsMemo",
      `${body}`,
    );
    make(
      { handle: (_c: string, fn: typeof handle) => (handle = fn) },
      () => "/r",
      () => true,
      async (r: string) => adopt(r),
      memo,
    );
    const out = await handle!();
    expect(out).toMatchObject({
      ok: true,
      off: false,
      items: [{ id: "models/a", result: "adopted" }],
    });
    expect(memo.at).toBe(0);
  });

  it("says so when no folder is chosen or local builds are off, and adopts nothing", async () => {
    const adopt = vi.fn();
    const body = handlerSource("installer:adopt-local", true);
    const make = (root: string | null, on: boolean) => {
      let handle: (() => Promise<Record<string, unknown>>) | null = null;
      new Function(
        "ipcMain",
        "getWorkspaceRoot",
        "localBuildsOn",
        "adoptStagedDownloads",
        "localBuildsMemo",
        body,
      )(
        { handle: (_c: string, fn: () => Promise<Record<string, unknown>>) => (handle = fn) },
        () => root,
        () => on,
        adopt,
        { key: "", at: 0, entries: [] },
      );
      return handle!();
    };
    expect(await make(null, true)).toMatchObject({ ok: false, items: [] });
    expect(await make("/r", false)).toMatchObject({ ok: true, off: true, items: [] });
    expect(adopt).not.toHaveBeenCalled();
  });

  it("the page shows the found line, the toggle and the button, in plain words", () => {
    expect(page).toContain("Found on this PC (from a local build)");
    expect(page).toContain("Use local builds");
    expect(page).toContain("installUseLocalBuilds");
    expect(page).toContain("adoptLocalBuilds");
    const copy = page.slice(page.indexOf("function LocalBuildsPanel"));
    expect(copy).not.toMatch(/bundle/i);
  });
});

describe("a model already in its canonical place is not downloaded again", () => {
  const pins = require(path.join(root, "electron/voice-pins.cjs")) as {
    writeMarker: (dir: string, repo: string, pin: unknown) => void;
    readMarker: (dir: string) => unknown;
    MARKER: string;
  };
  const download = require(path.join(root, "electron/model-download.cjs")) as {
    auditPinnedFolder: unknown;
  };
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const FILES = { "config.json": "{}", "sub/model.bin": "weights-v1" };
  const pin = {
    revision: "d".repeat(40),
    files: Object.fromEntries(
      Object.entries(FILES).map(([name, text]) => [
        name,
        { sha256: sha(text), bytes: text.length },
      ]),
    ),
  };

  it("models:download asks the one folder audit about the pinned files before any source is tried", () => {
    const handler = handlerSource("models:download");
    const check = handler.indexOf("pinnedModelInPlace(");
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(handler.indexOf("modelDownload.downloadModel("));
    const body = functionSource("pinnedModelInPlace");
    expect(body).toMatch(/modelDownload\.auditPinnedFolder\(/);
    // One implementation of "is this folder certified": no second hashing path in main.cjs.
    expect(main).not.toMatch(/installInventory\.adoptByHash\(/);
  });

  const folder = (stale: boolean, withMarker = true, resolved = true) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-inplace-"));
    const target = path.join(dir, "m");
    for (const [name, text] of Object.entries(FILES)) {
      const file = path.join(target, ...name.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    if (withMarker) {
      pins.writeMarker(target, "o/pinned", pin);
      if (stale) {
        const file = path.join(target, pins.MARKER);
        const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
        fs.writeFileSync(
          file,
          JSON.stringify({ ...record, verifiedAt: "2000-01-01T00:00:00.000Z" }),
        );
      }
    }
    const hashFile = vi.fn(async (file: string) => sha(fs.readFileSync(file, "utf8")));
    const fn = build<
      (
        modelId: string,
        folderId: string,
        dir: string,
        sources: unknown[],
        deps?: unknown,
      ) => Promise<unknown>
    >("pinnedModelInPlace", {
      path,
      modelDownload: download,
      voicePins: {
        pinForRepo: (repo: string) => (repo === "o/pinned" ? pin : null),
        // The commit the resolver stored for the repository (no network); none means the source chain resolves it.
        resolvedPin: (repo: string) =>
          resolved && repo === "o/pinned" ? { revision: pin.revision } : null,
        readMarker: pins.readMarker,
      },
    });
    const run = (sources: unknown[] = [{ kind: "hf-repo", repo: "o/pinned" }]) =>
      fn("m", "m", dir, sources, { hashFile });
    return { dir, run, hashFile };
  };

  it("a certified folder (fresh record) is in place and is not hashed at all", async () => {
    const { dir, run, hashFile } = folder(false);
    try {
      expect(await run()).toMatchObject({
        ok: true,
        via: "in-place",
        path: path.join(dir, "m"),
        skipped: true,
      });
      expect(hashFile).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a stale record is hashed once per file, then the folder is in place", async () => {
    const { dir, run, hashFile } = folder(true);
    try {
      expect(await run()).toMatchObject({ ok: true, via: "in-place" });
      expect(hashFile).toHaveBeenCalledTimes(Object.keys(FILES).length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a folder whose repository the resolver has not answered yet falls through, hashing nothing", async () => {
    const { dir, run, hashFile } = folder(false, true, false);
    try {
      expect(await run()).toBe(null);
      expect(hashFile).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a same-size corrupt file under a stale record falls through to the download chain", async () => {
    const { dir, run } = folder(true);
    try {
      fs.writeFileSync(path.join(dir, "m", "sub", "model.bin"), "weights-v9");
      expect(await run()).toBe(null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no record, another repo or no source falls through without hashing anything", async () => {
    const bare = folder(false, false);
    try {
      expect(await bare.run()).toBe(null);
      expect(bare.hashFile).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(bare.dir, { recursive: true, force: true });
    }
    const other = folder(false);
    try {
      expect(await other.run([{ kind: "hf-repo", repo: "o/other" }])).toBe(null);
      expect(await other.run([])).toBe(null);
      expect(other.hashFile).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(other.dir, { recursive: true, force: true });
    }
  });
});

describe("one matcher for the catalog and the inventory (reviewer finding 4)", () => {
  it("catalogWithLocalSources has no private copy of the file check", () => {
    const body = functionSource("catalogWithLocalSources");
    expect(body).toContain("installInventory.localSourceFor(");
    expect(body).not.toMatch(/statSync|baseRootsOf/);
  });

  it("names the FRIDAY folder so a model already inside it is not shown as a local build", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-local-home-"));
    try {
      fs.mkdirSync(path.join(dir, "models", "friday-home"), { recursive: true });
      fs.writeFileSync(path.join(dir, "models", "friday-home", "m.bin"), "abcd");
      const entry = {
        origin: "installers",
        dir: path.join(dir, "installer", "installers", "1.0.0.0"),
        bundle: {
          models: [
            {
              fridayId: "friday-home",
              dir: "models/friday-home",
              files: [{ path: "m.bin", bytes: 4 }],
            },
          ],
        },
      };
      const withLocal = (home: string | null) =>
        build<(c: unknown, e: unknown[]) => { rows: Array<Record<string, unknown>> }>(
          "catalogWithLocalSources",
          {
            installInventory: require(path.join(root, "electron/install-inventory.cjs")),
            getWorkspaceRoot: () => home,
          },
        );
      const rows = [{ id: "voice:friday-home", kind: "voice-model", installed: true }];
      expect("localSource" in (withLocal(null)({ ok: true, rows }, [entry]).rows[0] ?? {})).toBe(
        true,
      );
      expect("localSource" in (withLocal(dir)({ ok: true, rows }, [entry]).rows[0] ?? {})).toBe(
        false,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("adoptStagedDownloads reports the sweep and installer:adopt-local carries it", () => {
  it("logs the swept partial copies", async () => {
    const lines: string[] = [];
    const fn = build<(root: string) => Promise<unknown>>("adoptStagedDownloads", {
      stagedAssets: {
        adopt: async () => ({ moved: [], failed: [], items: [], swept: ["models/a/m.bin.part1x"] }),
      },
      localBuildsOn: () => true,
      log: (line: string) => lines.push(line),
      process: { env: {} },
    });
    await fn("/r");
    expect(lines.join("\n")).toMatch(/swept.*models\/a\/m\.bin\.part1x/);
  });

  it("the handler hands the swept list to the page with the items", async () => {
    const body = handlerSource("installer:adopt-local", true);
    let handle: (() => Promise<Record<string, unknown>>) | null = null;
    new Function(
      "ipcMain",
      "getWorkspaceRoot",
      "localBuildsOn",
      "adoptStagedDownloads",
      "localBuildsMemo",
      body,
    )(
      { handle: (_c: string, fn: () => Promise<Record<string, unknown>>) => (handle = fn) },
      () => "/r",
      () => true,
      async () => ({ moved: [], failed: [], items: [], sources: [], swept: ["x/y.part1"] }),
      { key: "", at: 0, entries: [] },
    );
    expect(await handle!()).toMatchObject({ ok: true, swept: ["x/y.part1"] });
  });
});

describe("workspace:set does not call the same folder in another case a move", () => {
  const same = (a: string, b: string, platform: string, real: (p: string) => string = (p) => p) =>
    build<(a: string, b: string, o?: unknown) => boolean>("sameWorkspaceFolder", {
      path: path.win32,
      fs: { realpathSync: { native: (p: string) => p } },
      process: { platform: "linux" },
    })(a, b, { platform, realpath: real });

  it("folds case after realpath on win32 only", () => {
    expect(same("c:\\friday", "C:\\FRIDAY", "win32")).toBe(true);
    expect(same("c:\\friday\\", "C:\\Friday", "win32")).toBe(true);
    expect(same("C:\\friday", "C:\\other", "win32")).toBe(false);
    expect(same("c:\\friday", "C:\\FRIDAY", "linux")).toBe(false);
  });

  it("compares what a link points to", () => {
    const real = (p: string) => (p.toLowerCase() === "d:\\link" ? "C:\\Friday" : p);
    expect(same("D:\\Link", "c:\\FRIDAY", "win32", real)).toBe(true);
  });

  it("falls back to the plain path when the folder cannot be read", () => {
    const boom = () => {
      throw new Error("gone");
    };
    expect(same("c:\\a", "C:\\A", "win32", boom)).toBe(true);
  });

  it("the handler uses it for the move check", () => {
    const handler = handlerSource("workspace:set");
    expect(handler).toContain("sameWorkspaceFolder(previousRoot, resolvedRoot)");
    expect(handler).not.toContain("path.resolve(previousRoot) !== resolvedRoot");
  });
});
