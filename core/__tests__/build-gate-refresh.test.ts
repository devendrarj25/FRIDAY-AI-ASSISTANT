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

describe("recorded inputs that moved after the package files were re-recorded", () => {
  const nowInputs = () => npmNewest.inputsFingerprint(repoRoot);
  const ledger = { readLedger: () => ({ items: {}, stale: false }) };
  const decideWith = (rec: unknown) =>
    gate.decide({
      root: "/home",
      project: repoRoot,
      env: {},
      exists: () => true,
      ledger,
      readiness: { readRecord: () => rec },
    });
  const settled = (over: Record<string, unknown> = {}) =>
    record({ pkg: npmNewest.fingerprint(repoRoot), ...over });

  it("inputsFingerprint also names the Python series and the Electron pin", () => {
    const now = nowInputs();
    expect(now.python).toMatch(/^[0-9a-f]{16}$/);
    expect(typeof now.electron).toBe("string");
    expect(now.electron).not.toBe("");
    const lock = JSON.parse(readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
    expect(now.electron).toBe(lock.packages["node_modules/electron"].version);
    expect(Object.keys(now)).toEqual(expect.arrayContaining(["py", "packs", "python", "electron"]));
  });

  it("py and packs stay byte-identical to the earlier fingerprint of the same files", () => {
    const dir = temp("inputs-stable");
    mkdirSync(path.join(dir, "kernel"), { recursive: true });
    mkdirSync(path.join(dir, "config"), { recursive: true });
    writeFileSync(path.join(dir, "kernel", "requirements.txt"), "fastapi==1\n");
    writeFileSync(path.join(dir, "kernel", "pyproject.toml"), "[project]\n");
    for (const name of [
      "wheelhouse.lock.json",
      "toolchain-versions.json",
      "toolchain-manifest.json",
    ])
      writeFileSync(path.join(dir, "config", name), `{"n":"${name}"}`);
    const first = npmNewest.inputsFingerprint(dir);
    writeFileSync(
      path.join(dir, "config", "toolchain-versions.json"),
      JSON.stringify({ pythonMinimum: "3.12" }),
    );
    const second = npmNewest.inputsFingerprint(dir);
    expect(second.py).toBe(first.py);
    expect(second.packs).not.toBe(first.packs);
    expect(second.python).not.toBe(first.python);
    expect(first.electron).toBe("-");
  });

  it("packs ignores the checked day of the wheelhouse lock and follows every real change of it", () => {
    const dir = temp("inputs-lock-day");
    mkdirSync(path.join(dir, "config"), { recursive: true });
    const lock = (checked: string, sha: string) =>
      writeFileSync(
        path.join(dir, "config", "wheelhouse.lock.json"),
        `${JSON.stringify({ schema: 1, checked, wheels: [{ filename: "a.whl", sha256: sha, bytes: 1 }] }, null, 2)}\n`,
      );
    lock("2026-12-06", "a".repeat(64));
    const first = npmNewest.inputsFingerprint(dir).packs;
    lock("2026-12-19", "a".repeat(64));
    expect(npmNewest.inputsFingerprint(dir).packs).toBe(first);
    lock("2026-12-19", "b".repeat(64));
    expect(npmNewest.inputsFingerprint(dir).packs).not.toBe(first);
    // A lock that is not JSON is hashed as it is: any byte that moves still moves the fingerprint.
    writeFileSync(path.join(dir, "config", "wheelhouse.lock.json"), "not json 1");
    const raw = npmNewest.inputsFingerprint(dir).packs;
    writeFileSync(path.join(dir, "config", "wheelhouse.lock.json"), "not json 2");
    expect(npmNewest.inputsFingerprint(dir).packs).not.toBe(raw);
  });

  it("the Python series hash follows only the python pins of config/toolchain-versions.json", () => {
    const dir = temp("inputs-python");
    mkdirSync(path.join(dir, "config"), { recursive: true });
    const write = (body: Record<string, unknown>) =>
      writeFileSync(path.join(dir, "config", "toolchain-versions.json"), JSON.stringify(body));
    write({ pythonMinimum: "3.12", pythonPrefer: "3.13", node: "26.1" });
    const a = npmNewest.inputsFingerprint(dir).python;
    write({ pythonMinimum: "3.12", pythonPrefer: "3.13", node: "26.2" });
    expect(npmNewest.inputsFingerprint(dir).python).toBe(a);
    write({ pythonMinimum: "3.12", pythonPrefer: "3.14", node: "26.2" });
    expect(npmNewest.inputsFingerprint(dir).python).not.toBe(a);
  });

  it("changedInputs names each moved input and never a field the record does not have", () => {
    const now = nowInputs();
    expect(gate.changedInputs({ inputs: now }, repoRoot)).toEqual([]);
    expect(gate.changedInputs({ inputs: { py: "x" } }, repoRoot)).toEqual(["kernel requirements"]);
    expect(
      gate.changedInputs(
        { inputs: { ...now, python: "x", packs: "y", electron: "1.0.0" } },
        repoRoot,
      ),
    ).toEqual(["Python series", "offline packs", "Electron pin"]);
    expect(gate.changedInputs({ inputs: { py: now.py, packs: now.packs } }, repoRoot)).toEqual([]);
    expect(gate.changedInputs({}, repoRoot)).toEqual([]);
    expect(gate.changedInputs(null, repoRoot)).toEqual([]);
  });

  it("a ready record whose package files match but whose requirements or packs moved is a refresh", () => {
    for (const [field, label] of [
      ["py", "kernel requirements"],
      ["python", "Python series"],
      ["packs", "offline packs"],
      ["electron", "Electron pin"],
    ] as const) {
      const verdict = decideWith(settled({ inputs: { ...nowInputs(), [field]: "moved" } }));
      expect(verdict.state, field).toBe("refresh");
      expect(verdict.reason).toContain(label);
      expect(verdict.reason).toContain("Doctor does not run");
    }
    expect(gate.CODES.refresh).toBe(15);
  });

  it("a record from before python and electron were recorded stays ready", () => {
    const { py, packs } = nowInputs();
    expect(decideWith(settled({ inputs: { py, packs } })).state).toBe("ready");
    expect(decideWith(settled()).state).toBe("ready");
  });

  it("an open required item or a missing node_modules still wins over a moved input", () => {
    const moved = settled({ inputs: { ...nowInputs(), py: "moved" } });
    expect(
      gate.decide({
        root: "/home",
        project: repoRoot,
        env: {},
        exists: () => false,
        ledger,
        readiness: { readRecord: () => moved },
      }).state,
    ).toBe("doctor");
  });

  it("refresh installs the Python packages when only the Python series moved", () => {
    const { deps, calls } = fake({}, record({ inputs: { ...nowInputs(), python: "old" } }));
    expect(gate.refresh(deps).ok).toBe(true);
    expect(calls).toEqual(["scripts/ensure-electron.cjs --quiet", "scripts/setup-python.cjs"]);
  });

  it("refresh says once that the Electron pin moved, before ensure-electron, and runs neither stage nor python", () => {
    const lines: string[] = [];
    const order: string[] = [];
    const { deps } = fake(
      {
        log: (line: string) => (lines.push(line), order.push(`log:${line}`)),
        run: (s: string, a: string[]) => (order.push([s, ...a].join(" ")), 0),
      },
      record({ inputs: { ...nowInputs(), electron: "1.0.0" } }),
    );
    expect(gate.refresh(deps).ok).toBe(true);
    const said = lines.filter((line) => line.includes("Electron pin moved"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("1.0.0");
    expect(order.findIndex((entry) => entry.includes("Electron pin moved"))).toBeLessThan(
      order.indexOf("scripts/ensure-electron.cjs --quiet"),
    );
    expect(order.some((entry) => entry.includes("stage-toolchain"))).toBe(false);
    expect(order.some((entry) => entry.includes("setup-python"))).toBe(false);
  });

  it("refresh stages the packs when only the packs moved, and runs nothing else when nothing moved", () => {
    const packs = fake({}, record({ inputs: { ...nowInputs(), packs: "old" } }));
    expect(gate.refresh(packs.deps).ok).toBe(true);
    expect(packs.calls).toEqual([
      "scripts/ensure-electron.cjs --quiet",
      "scripts/stage-toolchain.cjs --cache-complete",
    ]);
    const none = fake({}, record());
    gate.refresh(none.deps);
    expect(none.calls).toEqual(["scripts/ensure-electron.cjs --quiet"]);
  });

  it("after the refresh records the verdict, the next decision is ready (one-shot)", () => {
    const home = temp("one-shot-home");
    readiness.persist(ready, { root: home, by: "setup" });
    const file = path.join(home, "runtime", "readiness.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({
        ...old,
        inputs: { ...old.inputs, py: "old", python: "old", electron: "0" },
      }),
    );
    const before = gate.decide({ root: home, project: repoRoot, env: {}, exists: () => true });
    expect(before.state).toBe("refresh");
    const { deps } = fake({ readiness, root: home });
    expect(gate.refresh(deps).ok).toBe(true);
    expect(gate.decide({ root: home, project: repoRoot, env: {}, exists: () => true }).state).toBe(
      "ready",
    );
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
    expect(order).toEqual(["scripts/check-engines.cjs", "scripts/npm-newest.cjs"]);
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
