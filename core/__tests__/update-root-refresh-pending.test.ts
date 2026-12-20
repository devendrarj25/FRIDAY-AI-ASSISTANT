/**
 * An update says which of Electron and the packs for the EXE the build has to refresh, from the inputs that changed only,
 * and keeps the committed lockfile as the one authority (one line on the npm packages row). Fakes only: temp folders,
 * no network, no PowerShell, no clock, no Windows.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const readiness = require("../../scripts/setup-readiness.cjs");
const npmNewest = require("../../scripts/npm-newest.cjs");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (name: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), `friday-${name}-`));
  made.push(dir);
  return dir;
};
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

function project(lockElectron: string, installed: string | null) {
  const dir = temp("pending-project");
  put(
    path.join(dir, "package-lock.json"),
    JSON.stringify({ packages: { "node_modules/electron": { version: lockElectron } } }),
  );
  put(path.join(dir, "config", "wheelhouse.lock.json"), "{}");
  if (installed)
    put(path.join(dir, "node_modules", "electron", "dist", "version"), `${installed}\n`);
  return dir;
}
function home(packs: string | undefined, pc = "") {
  const dir = temp("pending-home");
  const raw: Record<string, unknown> = {
    schema: 1,
    state: "ready",
    ready: true,
    blockers: [],
    pc,
    inputs: packs === undefined ? undefined : { py: "-", packs },
  };
  put(path.join(dir, "runtime", "readiness.json"), JSON.stringify(raw));
  return dir;
}

describe("update-root pending refresh", () => {
  it("lists Electron only when the lock names another release than the binary", () => {
    const stale = project("45.6.1", "45.7.0");
    const same = project("45.6.1", "v45.6.1");
    const none = project("45.6.1", null);
    expect(readiness.pendingRefresh({ project: stale, root: temp("x") })).toEqual([
      "electron binary",
    ]);
    expect(readiness.pendingRefresh({ project: same, root: temp("x") })).toEqual([]);
    expect(readiness.pendingRefresh({ project: none, root: temp("x") })).toEqual([
      "electron binary",
    ]);
    expect(
      readiness.pendingRefresh({ project: stale, root: temp("x"), packageFilesChanged: false }),
    ).toEqual([]);
  });

  it("lists the packs only when their fingerprint differs from the recorded one", () => {
    const proj = project("1.0.0", "1.0.0");
    const now = npmNewest.inputsFingerprint(proj).packs;
    const pc = require("../../scripts/setup-ledger.cjs").currentPc(undefined);
    expect(readiness.pendingRefresh({ project: proj, root: home(now, pc) })).toEqual([]);
    expect(readiness.pendingRefresh({ project: proj, root: home("0".repeat(16), pc) })).toEqual([
      "offline packs",
    ]);
    // A record without fingerprints is no baseline: nothing is listed, the build checks once.
    expect(readiness.pendingRefresh({ project: proj, root: home(undefined, pc) })).toEqual([]);
  });

  it("never writes: the record and the project stay as they were", () => {
    const proj = project("2.0.0", "1.0.0");
    const dir = home("0".repeat(16));
    const before = readFileSync(path.join(dir, "runtime", "readiness.json"), "utf8");
    readiness.pendingRefresh({ project: proj, root: dir });
    expect(readFileSync(path.join(dir, "runtime", "readiness.json"), "utf8")).toBe(before);
  });

  it("update-root prints the lock policy line and records the extra pending labels", () => {
    const source = readFileSync(
      path.resolve(__dirname, "..", "..", "scripts", "update-root.cjs"),
      "utf8",
    );
    expect(source).toMatch(
      /const LOCK_POLICY =\s+"the committed package-lock\.json stays the authority/,
    );
    expect(source).toMatch(/lockfile unchanged; \$\{LOCK_POLICY\}/);
    expect(source).toMatch(
      /lockfile unchanged for the installed packages \(node_modules already matches it\); \$\{LOCK_POLICY\}/,
    );
    expect(source).toMatch(/pendingRefresh\(\{\s*project: root,\s*packageFilesChanged/);
  });

  it("the Python row says the build refreshes the packages (no Doctor), and the no-.git policy has its own line", () => {
    const source = readFileSync(
      path.resolve(__dirname, "..", "..", "scripts", "update-root.cjs"),
      "utf8",
    );
    expect(source).toContain(
      "the requirements changed; run npm run setup:python; the build refreshes the Python packages (no Doctor needed)",
    );
    expect(source).not.toContain("the build gate runs Doctor once");
    expect(source).toMatch(
      /const LOCK_POLICY_LATEST =\s+"lockfile brought to newest stable inside the ranges \(scripts\/npm-newest\.cjs\), then installed with npm ci"/,
    );
    // A running FRIDAY gets one consistent answer: never "run again" or "nothing was stopped" while the run goes on.
    expect(source).not.toContain("Nothing was stopped");
    expect(source).not.toContain(
      "before the build so no file is held open, then run the update again",
    );
    expect(source).toContain("Close FRIDAY now? [Y/n]");
    expect(source).toContain("start it again after the build.");
    expect(source).toContain(
      "The update and the build go on; files it holds (the kernel's Python packages, the llama.cpp engine) may stay at their current version until the next setup or build; installing the new EXE needs FRIDAY closed.",
    );
    expect(source).toContain(
      'detail: "running (installed copy), kept open; close it before installing"',
    );
    const archive = readFileSync(
      path.resolve(__dirname, "..", "..", "scripts", "update-root-archive.cjs"),
      "utf8",
    );
    expect(archive).not.toContain("Nothing was stopped");
    expect(archive).toContain("E.runningFridayGate(");
  });

  it("says the inputs differ from this PC's last verdict, not that the update changed the binary", () => {
    const source = readFileSync(
      path.resolve(__dirname, "..", "..", "scripts", "update-root.cjs"),
      "utf8",
    );
    expect(source).toContain(
      "inputs differ from this PC's last verdict; npm run build:win refreshes it (no Doctor needed)",
    );
    expect(source).not.toContain("changed by the update; npm run build:win refreshes it");
    // Both rows stay: the label of each pending refresh is still a NOTICE row and goes on the pending list.
    expect(source).toMatch(
      /for \(const label of extra\)[\s\S]{0,300}state: "NOTICE",\s+what: label/,
    );
  });
});
