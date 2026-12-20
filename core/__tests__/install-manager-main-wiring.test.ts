/**
 * The Install Manager's main-process wiring: "Open folder" (`tools:reveal`) opens only the folder main's own last scan
 * found, inside a known home; Cancel answers `{ cancelled, stillRunning }`; a forced scan, a forced newest read and an
 * update tell the catalogue list to read again, with one re-read at a time and no timer. Handler source is cut out of
 * main.cjs and run against fakes; the path rule runs against real folders in a temp directory.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
const preload = fs.readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
const desktop = fs.readFileSync(path.join(root, "src/lib/friday/desktop.ts"), "utf8");
const catalog = require_(path.join(root, "electron/installer-catalog.cjs")) as {
  revealTargetOf: (
    probe: Record<string, unknown> | null,
    deps?: { homes?: unknown[]; platform?: string },
  ) => { ok: boolean; target?: string; kind?: string; error?: string };
};
const budget = require_(path.join(root, "electron/ipc-budget-table.cjs")) as {
  CHANNEL_CLASS: Record<string, string>;
};

const slice = (from: string, to: string) => {
  const start = main.indexOf(from);
  const end = main.indexOf(to, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return main.slice(start, end);
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-reveal-"));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));
const home = path.join(temp, "FRIDAY");
const outside = path.join(temp, "elsewhere");
const binDir = path.join(home, "runtime", "git", "bin");
const exe = path.join(binDir, "git.exe");
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(exe, "");
fs.writeFileSync(path.join(outside, "tool.exe"), "");

describe("revealTargetOf (the Open folder path rule)", () => {
  const homes = [home];
  it("a file inside a home opens its folder with the file selected", () => {
    expect(catalog.revealTargetOf({ installed: true, path: exe }, { homes })).toMatchObject({
      ok: true,
      kind: "file",
      target: fs.realpathSync(exe),
    });
  });
  it("a folder inside a home opens itself", () => {
    expect(catalog.revealTargetOf({ installed: true, path: binDir }, { homes })).toMatchObject({
      ok: true,
      kind: "folder",
    });
  });
  it("the package note in brackets is not part of the path", () => {
    const out = catalog.revealTargetOf(
      { installed: true, path: `${exe} (huggingface_hub)` },
      { homes },
    );
    expect(out).toMatchObject({ ok: true, kind: "file" });
  });
  it("a path outside every known home is refused", () => {
    const out = catalog.revealTargetOf(
      { installed: true, path: path.join(outside, "tool.exe") },
      { homes },
    );
    expect(out).toMatchObject({ ok: false });
    expect(out.error).toMatch(/outside/);
  });
  it("the home itself, or a home that is not absolute, does not count", () => {
    expect(catalog.revealTargetOf({ installed: true, path: home }, { homes })).toMatchObject({
      ok: false,
    });
    expect(
      catalog.revealTargetOf({ installed: true, path: exe }, { homes: ["runtime", "", null] }),
    ).toMatchObject({ ok: false });
  });
  it("a link inside a home that leads outside is judged by where it leads", () => {
    const link = path.join(home, "runtime", "escape");
    try {
      fs.symlinkSync(outside, link, "junction");
    } catch {
      return; // this machine cannot make links: nothing to judge
    }
    expect(catalog.revealTargetOf({ installed: true, path: link }, { homes })).toMatchObject({
      ok: false,
    });
  });
  it("a label, a missing path, a relative path and a missing copy are refused", () => {
    for (const probe of [
      { installed: true, path: "site-packages" },
      { installed: true, path: "per-user runtime" },
      { installed: true, path: path.join(home, "gone", "x.exe") },
      { installed: true, path: null },
      { installed: false, path: exe },
      null,
    ]) {
      expect(catalog.revealTargetOf(probe, { homes }).ok).toBe(false);
    }
  });
});

describe("tools:reveal (main)", () => {
  const block = slice('ipcMain.handle("tools:reveal"', 'ipcMain.handle("tools:run"');
  function harness(tools: Record<string, unknown>[], alias: Record<string, string> = {}) {
    const handlers: Record<string, (e: unknown, a: unknown) => Promise<Record<string, unknown>>> =
      {};
    const shell = {
      showItemInFolder: vi.fn(),
      openPath: vi.fn(async () => ""),
    };
    const fakes = {
      ipcMain: { handle: (name: string, fn: never) => void (handlers[name] = fn) },
      toolchain: {
        lastDetected: () => ({ at: 1, tools }),
        toolById: (id: string) => (alias[id] ? { id: alias[id] } : null),
      },
      paths: { root: () => home },
      getWorkspaceRoot: () => home,
      shell,
      require: (name: string) =>
        name === "./installer-catalog.cjs" ? catalog : (require_(name) as unknown),
    };
    const names = Object.keys(fakes);
    new Function(...names, block)(...names.map((n) => (fakes as never)[n]));
    return { reveal: (pkg: unknown) => handlers["tools:reveal"]!({}, pkg), shell };
  }
  it("opens the folder of the file the last scan found, never a path the page sends", async () => {
    const h = harness([{ id: "git", installed: true, path: exe }]);
    const out = await h.reveal("git");
    expect(out).toMatchObject({ ok: true, path: fs.realpathSync(exe) });
    expect(h.shell.showItemInFolder).toHaveBeenCalledWith(fs.realpathSync(exe));
    expect(block).not.toMatch(/pkg\?\.path|pkg\.path/);
  });
  it("a folder opens with openPath, and its error comes back as the answer", async () => {
    const h = harness([{ id: "git", installed: true, path: binDir }]);
    expect(await h.reveal("git")).toMatchObject({ ok: true });
    expect(h.shell.openPath).toHaveBeenCalledTimes(1);
    h.shell.openPath.mockResolvedValueOnce("no app");
    expect(await h.reveal("git")).toEqual({ ok: false, error: "no app" });
  });
  it("a catalogue name finds its real tool's row", async () => {
    const h = harness([{ id: "transformers", installed: true, path: binDir }], {
      Transformers: "transformers",
    });
    expect(await h.reveal("Transformers")).toMatchObject({ ok: true });
  });
  it("refuses before any scan, for an unlisted row and outside the homes", async () => {
    expect(await harness([]).reveal("git")).toMatchObject({
      ok: false,
      error: "scan this PC first",
    });
    expect(await harness([{ id: "git", installed: true, path: exe }]).reveal("node")).toMatchObject(
      { ok: false },
    );
    const h = harness([{ id: "git", installed: true, path: path.join(outside, "tool.exe") }]);
    expect(await h.reveal("git")).toMatchObject({ ok: false });
    expect(h.shell.showItemInFolder).not.toHaveBeenCalled();
    expect(h.shell.openPath).not.toHaveBeenCalled();
  });
  it("is on the bridge, typed for the page and in the IPC budget table", () => {
    expect(preload).toMatch(/toolsReveal: \(pkg\) => ipcRenderer\.invoke\("tools:reveal"/);
    expect(desktop).toMatch(/toolsReveal\?: \(pkg: string\) => Promise<ToolRevealResult>/);
    expect(desktop).toMatch(/export async function toolsReveal\(pkg: string\)/);
    expect(budget.CHANNEL_CLASS["tools:reveal"]).toBe("quick");
  });
});

describe("tools:cancel answers what really happened", () => {
  it("main hands back cancelJobDetailed's { cancelled, stillRunning }", async () => {
    const block = slice('ipcMain.handle("tools:cancel"', 'ipcMain.handle("tools:reveal"');
    const handlers: Record<string, (e: unknown, a: unknown) => unknown> = {};
    const answer = { cancelled: false, stillRunning: true, reason: "elevated" };
    const cancelJobDetailed = vi.fn(() => answer);
    new Function("ipcMain", "toolchain", block)(
      { handle: (name: string, fn: never) => void (handlers[name] = fn) },
      { cancelJobDetailed },
    );
    expect(handlers["tools:cancel"]!({}, { id: "git", action: "install" })).toBe(answer);
    expect(handlers["tools:cancel"]!({}, null)).toBe(answer);
    expect(cancelJobDetailed).toHaveBeenLastCalledWith({});
  });
});

describe("the catalogue list reads again after a forced scan, a forced newest read and an update", () => {
  const handlersBlock = slice('ipcMain.handle("tools:detect"', "let catalogueResync");
  const resyncBlock = slice("let catalogueResync", "// ---- Install Manager catalogue");
  function harness() {
    const handlers: Record<string, (e: unknown, a: unknown) => Promise<unknown>> = {};
    const sent: [string, Record<string, unknown>][] = [];
    const requestRefresh = vi.fn();
    let resolveDetect: (() => void) | null = null;
    const toolchain = {
      detectTools: vi.fn(
        (opts: { force: boolean }) =>
          new Promise<{ tools: unknown[]; force: boolean }>((resolve) => {
            resolveDetect = () => resolve({ tools: [], force: opts.force });
          }),
      ),
      latestVersions: vi.fn(async () => ({ git: "2.50.0" })),
      lastDetected: () => ({ tools: [] }),
    };
    const fakes = {
      ipcMain: { handle: (name: string, fn: never) => void (handlers[name] = fn) },
      toolchain,
      recordInventory: vi.fn(),
      discoverLocalBuildsAsync: async () => [],
      getInstallerCatalog: () => ({ requestRefresh }),
      send: (channel: string, payload: Record<string, unknown>) => sent.push([channel, payload]),
      log: () => undefined,
    };
    const names = Object.keys(fakes);
    const api = new Function(
      ...names,
      `let latestSeen = null;\n${handlersBlock}\n${resyncBlock}\nreturn { resyncToolCatalogue, seen: () => ({ latestSeen, latestSeenAt }) };`,
    )(...names.map((n) => (fakes as never)[n])) as {
      resyncToolCatalogue: (reason: string) => Promise<void>;
      seen: () => { latestSeen: unknown; latestSeenAt: number | null };
    };
    const finishDetect = () => resolveDetect?.();
    return { handlers, sent, toolchain, requestRefresh, api, finishDetect };
  }
  const changed = (sent: [string, Record<string, unknown>][]) =>
    sent.filter(([channel]) => channel === "installer:catalog-changed").map(([, p]) => p["reason"]);

  it("a forced newest read tells the list; a quiet one does not", async () => {
    const h = harness();
    await h.handlers["tools:latest"]!({}, false);
    expect(changed(h.sent)).toEqual([]);
    await h.handlers["tools:latest"]!({}, true);
    expect(changed(h.sent)).toEqual(["latest"]);
    expect(h.requestRefresh).toHaveBeenCalledWith("manual");
  });
  it("a forced scan tells the list; a quiet one does not", async () => {
    const h = harness();
    const quiet = h.handlers["tools:detect"]!({}, false);
    h.finishDetect();
    await quiet;
    expect(changed(h.sent)).toEqual([]);
    const forced = h.handlers["tools:detect"]!({}, true);
    await Promise.resolve();
    h.finishDetect();
    await forced;
    expect(changed(h.sent)).toEqual(["scan"]);
  });
  it("the re-read scans with force, reads the newest quietly and stores it as the scan's answer", async () => {
    const h = harness();
    const run = h.api.resyncToolCatalogue("update");
    await vi.waitFor(() => expect(h.toolchain.detectTools).toHaveBeenCalledTimes(1));
    h.finishDetect();
    await run;
    expect(h.toolchain.detectTools).toHaveBeenCalledWith({ force: true });
    expect(h.toolchain.latestVersions).toHaveBeenCalledWith({ force: false });
    expect(h.api.seen().latestSeen).toEqual({ git: "2.50.0" });
    expect(typeof h.api.seen().latestSeenAt).toBe("number");
    expect(changed(h.sent)).toEqual(["update"]);
  });
  it("calls during a re-read share one more read: three updates cost two scans and one notice", async () => {
    const h = harness();
    const first = h.api.resyncToolCatalogue("update");
    const second = h.api.resyncToolCatalogue("update");
    const third = h.api.resyncToolCatalogue("update");
    expect(second).toBe(first);
    expect(third).toBe(first);
    for (let i = 0; i < 2; i += 1) {
      await vi.waitFor(() => expect(h.toolchain.detectTools).toHaveBeenCalledTimes(i + 1));
      h.finishDetect();
    }
    await first;
    expect(h.toolchain.detectTools).toHaveBeenCalledTimes(2);
    expect(changed(h.sent)).toEqual(["update"]);
  });
  it("a failed read is logged and still tells the list; no timer is started", async () => {
    const h = harness();
    h.toolchain.latestVersions.mockRejectedValueOnce(new Error("offline"));
    const run = h.api.resyncToolCatalogue("update");
    await vi.waitFor(() => expect(h.toolchain.detectTools).toHaveBeenCalledTimes(1));
    h.finishDetect();
    await expect(run).resolves.toBeUndefined();
    expect(changed(h.sent)).toEqual(["update"]);
    expect(resyncBlock).not.toMatch(/setInterval|setTimeout/);
  });
  it("a call after a read ended starts its own read instead of joining the finished one", async () => {
    const h = harness();
    const first = h.api.resyncToolCatalogue("update");
    await vi.waitFor(() => expect(h.toolchain.detectTools).toHaveBeenCalledTimes(1));
    h.finishDetect();
    await first;
    const second = h.api.resyncToolCatalogue("update");
    expect(second).not.toBe(first);
    await vi.waitFor(() => expect(h.toolchain.detectTools).toHaveBeenCalledTimes(2));
    h.finishDetect();
    await second;
    expect(changed(h.sent)).toEqual(["update", "update"]);
  });
  it("a scan that fails at once never leaves the re-read stuck", async () => {
    const h = harness();
    h.toolchain.detectTools.mockImplementationOnce(() => {
      throw new Error("scan failed");
    });
    await expect(h.api.resyncToolCatalogue("update")).resolves.toBeUndefined();
    const next = h.api.resyncToolCatalogue("update");
    await vi.waitFor(() => expect(h.toolchain.detectTools).toHaveBeenCalledTimes(2));
    h.finishDetect();
    await next;
    expect(changed(h.sent)).toEqual(["update", "update"]);
  });
  it("the preload and the page typings carry the notice", () => {
    expect(preload).toMatch(/onInstallerCatalogChanged: on\("installer:catalog-changed"\)/);
    expect(desktop).toMatch(/export function onInstallerCatalogChanged\(/);
  });
});
