/**
 * F7: older Portable copies are offered only after a healthy start, never removed by themselves, and a removal
 * touches only files that were listed (never the running file, the rollback file, a newer file or anything else).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const pu = require_(path.join(base, "electron/portable-update.cjs"));

let dir = "";
let home = "";
let appDir = "";
let dl = "";
const put = (folder: string, name: string, age: number) => {
  const file = path.join(folder, name);
  fs.writeFileSync(file, Buffer.alloc(2048, 1));
  const t = new Date(Date.now() - age * 1000);
  fs.utimesSync(file, t, t);
  return file;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-prune-"));
  home = path.join(dir, "home");
  appDir = path.join(dir, "app");
  dl = path.join(home, "updates", "installers");
  fs.mkdirSync(dl, { recursive: true });
  fs.mkdirSync(appDir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function scene(state: "done" | "pending", healthy: boolean) {
  const oldest = put(appDir, "FRIDAY-Portable-1.0.0.0.exe", 5000);
  const from = put(appDir, "FRIDAY-Portable-1.1.0.0.exe", 4000);
  const running = put(appDir, "FRIDAY-Portable-1.2.0.0.exe", 100);
  const stale = put(dl, "FRIDAY-Portable-0.9.0.0.exe", 9000);
  put(dl, "FRIDAY-Setup-1.1.0.0.exe", 4000); // an installer, not a Portable file
  put(appDir, "FRIDAY-Portable-9.9.9.9.exe.part", 4000); // a half copy
  const newer = put(appDir, "FRIDAY-Portable-2.0.0.0.exe", -500); // newer than the running one
  pu.beginUpdate({
    home,
    from,
    to: running,
    version: "1.2.0.0",
    fromVersion: "1.1.0.0",
    sha256: "x",
  });
  if (state === "done") pu.settle({ home, running });
  if (healthy) expect(pu.markHealthy({ home, running })).toBe(true);
  return { oldest, from, running, stale, newer };
}

describe("older Portable copies", () => {
  it("are not offered before the update settled, before a healthy start, or from another running file", () => {
    const a = scene("pending", false);
    const dirs = [appDir, dl];
    expect(pu.olderCopies({ home, running: a.running, dirs })).toEqual([]);
    pu.settle({ home, running: a.running });
    expect(pu.olderCopies({ home, running: a.running, dirs })).toEqual([]);
    expect(pu.markHealthy({ home, running: a.from })).toBe(false);
    expect(pu.markHealthy({ home, running: a.running })).toBe(true);
    expect(pu.olderCopies({ home, running: a.from, dirs })).toEqual([]);
    expect(pu.olderCopies({ home, running: a.running, dirs }).length).toBe(2);
  });

  it("list only older Portable EXE files: not the running file, the rollback file, a newer file, a part or a Setup", () => {
    const a = scene("done", true);
    const got = pu.olderCopies({ home, running: a.running, dirs: [appDir, dl] });
    expect(got.map((c: { file: string }) => c.file).sort()).toEqual([a.oldest, a.stale].sort());
    expect(got[0].file).toBe(a.stale); // oldest first
  });

  it("removal needs the listed path: the running file, the rollback file and strangers are refused, the rest goes", () => {
    const a = scene("done", true);
    const outsider = path.join(dir, "keep-me-portable.exe");
    fs.writeFileSync(outsider, "x");
    const out = pu.pruneCopies({
      home,
      running: a.running,
      dirs: [appDir, dl],
      files: [a.running, a.from, a.newer, outsider, a.oldest, a.stale],
    });
    expect(out.ok).toBe(false);
    expect(out.removed.sort()).toEqual([a.oldest, a.stale].sort());
    expect(out.failed.length).toBe(4);
    for (const kept of [a.running, a.from, a.newer, outsider])
      expect(fs.existsSync(kept)).toBe(true);
    expect(fs.existsSync(a.oldest)).toBe(false);
    expect(fs.existsSync(a.stale)).toBe(false);
  });

  it("removes nothing when the list is empty or the start was not healthy", () => {
    const a = scene("done", false);
    const out = pu.pruneCopies({ home, running: a.running, dirs: [appDir, dl], files: [a.oldest] });
    expect(out.removed).toEqual([]);
    expect(fs.existsSync(a.oldest)).toBe(true);
  });
});

describe("the wiring is owner-confirmed and never automatic", () => {
  const main = fs.readFileSync(path.join(base, "electron/main.cjs"), "utf8");
  it("prunes only inside the handler that asks first, and the health check only marks", () => {
    const at = main.indexOf('ipcMain.handle("github:portable-prune"');
    expect(at).toBeGreaterThan(0);
    const body = main.slice(at, main.indexOf("function updateStateSnapshot", at));
    expect(body).toMatch(/askOwner\(/);
    expect(body.indexOf("askOwner(")).toBeLessThan(body.indexOf("pruneCopies("));
    expect(main.match(/pruneCopies\(/g)?.length).toBe(1);
    expect(main).toMatch(/markHealthy\(/);
  });
  it("the page lists and asks; the removal button is the only caller", () => {
    const ui = fs.readFileSync(
      path.join(base, "src/components/friday/settings/updates/PortableCopies.tsx"),
      "utf8",
    );
    expect(ui.match(/githubPortablePrune\(/g)?.length).toBe(1);
    expect(ui).toMatch(/onClick=\{remove\}/);
    expect(ui).not.toMatch(/useEffect\(\(\) => \{[^}]*githubPortablePrune/);
  });
});
