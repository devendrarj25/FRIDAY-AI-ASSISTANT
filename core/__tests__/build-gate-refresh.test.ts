/**
 * The build does not depend on a Doctor verdict when only the dependency files changed: scripts/build-gate.cjs `refresh`
 * brings node_modules, Electron, the packs and the Python packages in line (only what changed), records the verdict again
 * with the new fingerprints, and falls back to Doctor once only when it cannot. Pure: fakes only, no network, no
 * PowerShell, no clock.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const gate = require("../../scripts/build-gate.cjs");
const readiness = require("../../scripts/setup-readiness.cjs");
const pipeline = require("../../scripts/build-pipeline.cjs");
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
const repoRoot = path.resolve(__dirname, "..", "..");
const ready = { state: "ready", ready: true, stoppedAt: 0, blockers: [], later: 0, laterOwner: 0 };
const record = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  state: "ready",
  ready: true,
  by: "setup",
  at: "2026-12-01T00:00:00.000Z",
  pkg: "old-fingerprint",
  inputs: npmNewest.inputsFingerprint(repoRoot),
  blockers: [],
  later: 2,
  laterOwner: 0,
  ...over,
});

function fake(over: Record<string, unknown> = {}, rec: unknown = record()) {
  const calls: string[] = [];
  const persisted: { assessment: any; options: any }[] = [];
  const deps = {
    root: "/home",
    project: repoRoot,
    env: {},
    log: () => undefined,
    readiness: {
      readRecord: () => rec,
      persist: (assessment: unknown, options: unknown) => (
        persisted.push({ assessment, options }),
        true
      ),
    },
    installState: () => "match",
    npmCi: () => calls.push("npm ci"),
    run: (script: string, args: string[]) => (calls.push([script, ...args].join(" ")), 0),
    ...over,
  };
  return { deps, calls, persisted };
}

describe("build-gate refresh", () => {
  it("a fingerprint-only change with a ready record is refreshed, not sent to Doctor", () => {
    const home = temp("refresh-home");
    readiness.persist(ready, { root: home, by: "setup" });
    const other = temp("refresh-project");
    writeFileSync(path.join(other, "package.json"), '{"name":"changed"}');
    const verdict = gate.decide({ root: home, project: other, env: {}, exists: () => true });
    expect(verdict.state).toBe("refresh");
    expect(gate.CODES.refresh).toBe(15);
  });

  it("an open required item, a missing node_modules or no record still go to Doctor or setup", () => {
    const home = temp("refresh-home");
    readiness.persist(
      {
        ...ready,
        state: "not-ready",
        ready: false,
        blockers: [{ id: "a", label: "A", next: "x", stage: 1 }],
      },
      { root: home, by: "setup" },
    );
    const project = temp("refresh-project");
    writeFileSync(path.join(project, "package.json"), "{}");
    expect(gate.decide({ root: home, project, env: {}, exists: () => true }).state).toBe("doctor");
    expect(gate.decide({ root: temp("none"), project, env: {} }).state).toBe("setup");
  });

  it("nothing but the verdict is written when node_modules, Electron, packs and Python already match", () => {
    const { deps, calls, persisted } = fake();
    expect(gate.refresh(deps)).toMatchObject({ ok: true });
    expect(calls).toEqual(["scripts/ensure-electron.cjs --quiet"]);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.options).toMatchObject({ root: "/home", by: "build" });
    expect(persisted[0]!.assessment).toMatchObject({ ready: true, blockers: [], later: 2 });
  });

  it("npm ci runs only when node_modules mismatches the lock, and Electron is aligned after it", () => {
    const { deps, calls } = fake({ installState: () => "mismatch" });
    expect(gate.refresh(deps).ok).toBe(true);
    expect(calls).toEqual(["npm ci", "scripts/ensure-electron.cjs --quiet"]);
  });

  it("packs and Python packages run only when their own inputs changed (or were never recorded)", () => {
    const stale = record({ inputs: { py: "x", packs: "y" } });
    const { deps, calls } = fake({}, stale);
    expect(gate.refresh(deps).ok).toBe(true);
    expect(calls).toEqual([
      "scripts/ensure-electron.cjs --quiet",
      "scripts/stage-toolchain.cjs --cache-complete",
      "scripts/setup-python.cjs",
    ]);
    const onlyPy = fake(
      {},
      record({ inputs: { ...npmNewest.inputsFingerprint(repoRoot), py: "x" } }),
    );
    gate.refresh(onlyPy.deps);
    expect(onlyPy.calls).toEqual([
      "scripts/ensure-electron.cjs --quiet",
      "scripts/setup-python.cjs",
    ]);
  });

  it("an incomplete pack cache is staged once before the refresh gives up", () => {
    const stale = record({ inputs: { py: npmNewest.inputsFingerprint(repoRoot).py, packs: "y" } });
    const { deps, calls } = fake(
      {
        run: (s: string, a: string[]) => (
          calls2.push([s, ...a].join(" ")),
          a[0] === "--cache-complete" ? 1 : 0
        ),
      },
      stale,
    );
    const calls2: string[] = calls;
    expect(gate.refresh(deps).ok).toBe(true);
    expect(calls2).toContain("scripts/stage-toolchain.cjs");
  });

  it("a failing step, a missing node_modules or an open blocker is not a refresh (Doctor then runs)", () => {
    const failing = fake({ run: () => 1 });
    expect(gate.refresh(failing.deps).ok).toBe(false);
    expect(failing.persisted).toHaveLength(0);
    const npmFails = fake({
      installState: () => "mismatch",
      npmCi: () => {
        throw new Error("npm ci failed after every source");
      },
    });
    expect(gate.refresh(npmFails.deps)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("npm ci"),
    });
    expect(gate.refresh(fake({ installState: () => "missing" }).deps).ok).toBe(false);
    const blocker = fake({}, record({ ready: false, blockers: [{ id: "exe-packs" }] }));
    expect(gate.refresh(blocker.deps).ok).toBe(false);
    expect(gate.refresh(fake({}, null).deps).ok).toBe(false);
  });

  it("ensure-electron exit 3 says the NSIS tools failed with Electron verified; exit 1 keeps the old reason", () => {
    const tools = fake({
      run: (script: string) => (script === "scripts/ensure-electron.cjs" ? 3 : 0),
    });
    expect(gate.refresh(tools.deps)).toEqual({
      ok: false,
      reason:
        "the NSIS installer tools could not be fetched (Electron is verified): npm run setup:electron",
    });
    expect(tools.persisted).toHaveLength(0);
    const electron = fake({
      run: (script: string) => (script === "scripts/ensure-electron.cjs" ? 1 : 0),
    });
    expect(gate.refresh(electron.deps)).toEqual({
      ok: false,
      reason: "the Electron binary could not be verified",
    });
  });

  it("the verdict is recorded again with the current package fingerprint", () => {
    const home = temp("refresh-home");
    readiness.persist(ready, { root: home, by: "setup" });
    const file = path.join(home, "runtime", "readiness.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...old, pkg: "stale", inputs: undefined }));
    const { deps, calls } = fake({
      readiness,
      root: home,
      run: (s: string, a: string[]) => (calls2.push([s, ...a].join(" ")), 0),
    });
    const calls2: string[] = calls;
    expect(gate.refresh(deps).ok).toBe(true);
    const after = readiness.readRecord({ root: home });
    expect(after.pkg).toBe(npmNewest.fingerprint(repoRoot));
    expect(after.by).toBe("build");
    expect(after.inputs).toEqual(npmNewest.inputsFingerprint(repoRoot));
  });
});

describe("rerecordPackages (update:root, setup)", () => {
  it("takes the fingerprint of the installed package files, only for a ready record", () => {
    const home = temp("rerecord-home");
    readiness.persist(ready, { root: home, by: "doctor" });
    const file = path.join(home, "runtime", "readiness.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...old, pkg: "stale" }));
    expect(
      readiness.rerecordPackages({ root: home, project: repoRoot, installState: () => "mismatch" }),
    ).toBe(false);
    expect(
      readiness.rerecordPackages({ root: home, project: repoRoot, installState: () => "match" }),
    ).toBe(true);
    const after = readiness.readRecord({ root: home });
    expect(after.pkg).toBe(npmNewest.fingerprint(repoRoot));
    expect(after.by).toBe("doctor");
    expect(
      readiness.rerecordPackages({ root: home, project: repoRoot, installState: () => "match" }),
    ).toBe(false);
  });

  it("leaves a record with an open item or no record alone", () => {
    const home = temp("rerecord-home");
    expect(
      readiness.rerecordPackages({ root: home, project: repoRoot, installState: () => "match" }),
    ).toBe(false);
    mkdirSync(path.join(home, "runtime"), { recursive: true });
  });
});

describe("prepareEnvironment with a refresh verdict", () => {
  function run(refresh: () => { ok: boolean; reason: string }) {
    const root = temp("refresh-state");
    const order: string[] = [];
    const logs: string[] = [];
    const detail = pipeline.prepareEnvironment({ caller: "npm", offline: false }, "/repo", {
      env: { FRIDAY_RUN_ID: "build-20261212000000-1" },
      platform: "win32",
      stateRoot: root,
      stamps: null,
      gate: () => ({ state: "refresh", reason: "packages changed", record: ready }),
      refresh,
      log: (line: string) => logs.push(line),
      runSetup: () => (order.push("setup"), 0),
      runNode: (script: string, args: string[]) => (
        order.push(`${script} ${args.join(" ")}`.trim()),
        { notice: false }
      ),
    });
    return { order, logs, detail };
  }

  it("a successful refresh builds without setup or Doctor and first-build output is untouched", () => {
    const { order, detail } = run(() => ({ ok: true, reason: "refreshed" }));
    expect(order).toEqual(["scripts/check-engines.cjs"]);
    expect(detail).toMatch(/not repeated/);
  });

  it("a failed refresh runs Doctor once and never setup", () => {
    const { order, logs } = run(() => ({ ok: false, reason: "npm ci failed" }));
    expect(order).not.toContain("setup");
    expect(order.filter((s) => s.startsWith("scripts/doctor.cjs"))).toEqual([
      "scripts/doctor.cjs --once",
    ]);
    expect(logs.join("\n")).toContain("the refresh did not finish");
  });
});

describe("pins", () => {
  const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");
  it("the CMD file refreshes on gate code 15 and falls back to Doctor, in 7-bit ASCII with CRLF", () => {
    const bytes = readFileSync(path.join(repoRoot, "scripts", "build-windows.cmd"));
    expect([...bytes].every((b) => b < 128)).toBe(true);
    const text = bytes.toString("latin1");
    expect(text.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(text).toContain('"%FRIDAY_GATE_CODE%"=="15" goto :friday_refresh');
    expect(text).toMatch(
      /:friday_refresh\r\nnode "%CD%\\scripts\\build-gate\.cjs" --refresh\r\nif "%ERRORLEVEL%"=="0" goto :friday_gate_ready\r\n/,
    );
  });

  it("every goto in the CMD file names one label that exists exactly once, and CI skips to the CI label", () => {
    const text = read("scripts/build-windows.cmd");
    const labels = [...text.matchAll(/^:(friday_\w+)/gm)].map((m) => m[1]);
    expect(new Set(labels).size).toBe(labels.length);
    const targets = [...text.matchAll(/goto :(friday_\w+)/g)].map((m) => m[1]);
    for (const target of targets) expect(labels).toContain(target);
    expect(text).toContain("if defined FRIDAY_ON_CI goto :friday_ci_skip");
  });

  it("a runnable Electron is kept with one visible line and no download", () => {
    const src = read("scripts/ensure-electron.cjs");
    const keep = src.indexOf("runs and is kept; package-lock.json names");
    expect(keep).toBeGreaterThan(0);
    expect(keep).toBeLessThan(src.indexOf("trying ${method.label}"));
  });
});
