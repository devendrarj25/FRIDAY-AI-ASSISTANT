/**
 * Floors, not pins: every Python and npm dependency is a `>=` floor (a caret for npm) at the newest stable release,
 * the only exceptions carry a one-line reason, the 7-day age rule is gone from the code, the generated caches
 * (package-lock.json, config/wheelhouse.lock.json, the training locks) follow the manifests, and a package update that
 * breaks the kernel is rolled back to the saved set.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const json = <T>(file: string) => JSON.parse(read(file)) as T;

type Pkg = {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides: Record<string, string>;
  engines: { node: string; npm: string };
};
const pkg = json<Pkg>("package.json");
const versions = json<Record<string, unknown>>("config/toolchain-versions.json");

const REQUIREMENT_FILES = [
  "kernel/requirements.txt",
  "kernel/requirements-capabilities.txt",
  "kernel/requirements-dev.txt",
  "kernel/requirements-ondemand.txt",
];

/** [{ line, comment (the comment lines right above it) }] for every requirement line of a file. */
function requirementLines(file: string) {
  const out: Array<{ file: string; line: string; above: string }> = [];
  let above: string[] = [];
  for (const raw of read(file).split(/\r?\n/)) {
    const text = raw.trim();
    if (!text) {
      above = [];
    } else if (text.startsWith("#")) {
      above.push(text);
    } else if (!text.startsWith("-r ")) {
      out.push({ file, line: text, above: above.join("\n") });
      above = [];
    }
  }
  return out;
}
const allRequirements = REQUIREMENT_FILES.flatMap(requirementLines);

const parts = (v: string) =>
  v
    .split(/[+-]/)[0]!
    .split(".")
    .map((n) => Number(n) || 0);
function atLeast(version: string, floor: string): boolean {
  const a = parts(version);
  const b = parts(floor);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

describe("Python requirements are floors", () => {
  it("has requirement lines in every file", () => {
    for (const file of REQUIREMENT_FILES) {
      expect(requirementLines(file).length, file).toBeGreaterThan(0);
    }
    expect(read("requirements.txt")).toContain("-r kernel/requirements.txt");
  });

  it("writes every line as a `>=` floor; an upper cap or a marker has a reason comment above it", () => {
    for (const { file, line, above } of allRequirements) {
      const spec = line.replace(/\s+#.*$/, "");
      expect(spec, `${file}: ${line}`).toMatch(/^[A-Za-z0-9._-]+(\[[^\]]+\])?\s*>=\s*[0-9]/);
      expect(spec.split(";")[0], `${file}: ${line} must not use ==, ~= or ===`).not.toMatch(
        /==|~=/,
      );
      if (/<|;/.test(spec)) {
        // A cap or an environment marker without a reason is a pin in disguise; platform markers are plain scoping.
        const platformOnly = /^[^;]+;\s*sys_platform\s*==\s*"win32"\s*$/.test(spec);
        if (!platformOnly) {
          expect(above.length, `${file}: ${line} needs a reason comment`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("leaves av without an upper bound and points at the decoder that makes PyAV 19 safe", () => {
    const av = allRequirements.find((r) => r.line.startsWith("av>="));
    expect(av?.line).toBe("av>=18.1.1");
    expect(av?.above).toContain("faster-whisper 1.2.1");
    expect(av?.above).toContain("PyAV 19 removed");
    expect(av?.above).toContain("kernel/audio_decode.py");
    expect(existsSync(path.join(ROOT, "kernel/audio_decode.py"))).toBe(true);
  });

  it("keeps the aec-audio-processing marker only with its reason (no Python 3.14 wheel on PyPI)", () => {
    const aec = allRequirements.find((r) => r.line.startsWith("aec-audio-processing"));
    expect(aec?.line).toContain('python_version < "3.14"');
    expect(aec?.above).toContain("no Python 3.14 wheel");
  });

  it("holds exactly the caps and markers it documents and no others", () => {
    const capped = allRequirements
      .filter((r) => /<|;\s*python_version/.test(r.line.replace(/\s+#.*$/, "")))
      .map((r) => r.line.split(/[>=<;\s]/)[0])
      .sort();
    // aec-audio-processing: a marker for the missing cp314 wheel; indic-transliteration: `<2.4`, 2.5.0 and newer have
    // no Windows file. Each one is a cap of config/version-caps.json.
    expect([...new Set(capped)]).toEqual(["aec-audio-processing", "indic-transliteration"]);
    // The test-only copy in kernel/requirements-dev.txt carries the very same cap, never a second one.
    const indicLines = allRequirements
      .filter((r) => r.line.startsWith("indic-transliteration"))
      .map((r) => r.line.replace(/\s+#.*$/, ""));
    expect(indicLines.length).toBe(2);
    // A Dependabot floor bump may move the floor; the cap stays the one documented cap.
    for (const line of indicLines) expect(line).toMatch(/^indic-transliteration>=2\.3\.\d+,<2\.4$/);
    const capIds = json<{ caps: Array<{ id: string }> }>("config/version-caps.json").caps.map(
      (c) => c.id,
    );
    expect(capIds).toContain("aec-audio-processing-python-3-14");
    expect(capIds).toContain("indic-transliteration-below-2-4");
  });

  it("is followed by the wheelhouse lock: every floor is met by the locked wheel", () => {
    const lock = json<{ wheels: Array<{ name: string; version: string }> }>(
      "config/wheelhouse.lock.json",
    );
    const lockedByName = new Map<string, string[]>();
    for (const w of lock.wheels) {
      lockedByName.set(w.name, [...(lockedByName.get(w.name) ?? []), w.version]);
    }
    let checked = 0;
    for (const { line } of requirementLines("kernel/requirements.txt")) {
      const m = /^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?\s*>=\s*([0-9][^,;\s]*)/.exec(line);
      if (!m) continue;
      const name = m[1]!.toLowerCase().replace(/[-_.]+/g, "-");
      for (const version of lockedByName.get(name) ?? []) {
        expect(atLeast(version, m[2]!), `${name} ${version} vs floor ${m[2]}`).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
});

describe("npm dependencies are caret floors", () => {
  const all = { ...pkg.dependencies, ...pkg.devDependencies };

  it("has no exact pin: every range is a caret floor (nitro's newest release is still a prerelease label)", () => {
    const plain = (range: string) => range.replace(/^npm:@?[^@]+@/, "");
    expect(Object.entries(all).filter(([, range]) => /^\d/.test(plain(range)))).toEqual([]);
    for (const [name, spec] of Object.entries(all)) {
      const range = plain(spec);
      expect(range, name).toMatch(/^\^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
      if (name !== "nitro") expect(range, `${name} is stable`).not.toContain("-");
    }
  });

  it("holds only the typescript JavaScript-API cap (config/version-caps.json) and follows the newest release everywhere else", () => {
    // `typescript` is the official TypeScript 6 compat package (the JavaScript API); the type check runs 7.
    expect(all["typescript"]).toBe("npm:@typescript/typescript6@^6.0.2");
    expect(all["typescript-native"]).toBe("npm:typescript@^7.0.2");
    // The rest follow the newest release: each stays on its major line and never drops below the floor it reached,
    // so a Dependabot minor or patch bump passes and a downgrade or a silent major jump fails.
    const floors: Array<[string, RegExp, string]> = [
      ["@xyflow/react", /^\^13\.\d+\.\d+$/, "13.0.3"],
      ["nitro", /^\^3\.\d+\.\d+-rc$/, "3.0.261103"],
      ["elkjs", /^\^0\.12\.\d+$/, "0.12.2"],
      ["electron-builder", /^\^26\.\d+\.\d+$/, "26.18.1"],
    ];
    for (const [name, line, floor] of floors) {
      const range = String(all[name]);
      expect(range, name).toMatch(line);
      expect(
        atLeast(range.replace(/^\^/, "").replace(/-.*$/, ""), floor),
        `${name} ${range} vs floor ${floor}`,
      ).toBe(true);
    }
    expect(all["vite"]).toMatch(/^\^8\./);
    expect(all["electron"]).toMatch(/^\^45\./);
  });

  it("writes every override as an open floor at the fixed release", () => {
    for (const [name, range] of Object.entries(pkg.overrides)) {
      expect(range, name).toMatch(/^>=\d+\.\d+\.\d+$/);
    }
    expect(Object.keys(pkg.overrides).length).toBeGreaterThan(0);
  });

  it("follows the newest LTS: engines.node and engines.npm are the open floors of config/toolchain-versions.json", () => {
    // Node 26 (Lithium, 26.15.0) is the newest LTS and ships npm 11.21.3 (nodejs.org dist index, 2026-12-15).
    expect(pkg.engines.node).toBe(">=26.15.0");
    expect(pkg.engines.npm).toBe(">=11.21.3");
    expect(pkg.engines.node).toBe(`>=${versions["nodeMinimum"]}`);
    expect(pkg.engines.npm).toBe(`>=${versions["npmMinimum"]}`);
    expect(String(versions["nodeMinimum"]).startsWith(`${versions["nodeLine"]}.`)).toBe(true);
    expect(String(versions["nodeMinimum"]).split(".")[0]).toBe("26");
  });

  it("is followed by package-lock.json (a generated cache): root ranges equal package.json and every locked version satisfies them", () => {
    const lock = json<{
      packages: Record<
        string,
        {
          version?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        }
      >;
    }>("package-lock.json");
    const rootEntry = lock.packages[""]!;
    expect(rootEntry.dependencies ?? {}).toEqual(pkg.dependencies);
    expect(rootEntry.devDependencies ?? {}).toEqual(pkg.devDependencies);
    for (const [name, range] of Object.entries(all)) {
      const locked = lock.packages[`node_modules/${name}`]?.version;
      expect(locked, `${name} locked`).toBeTruthy();
      if (/^\^/.test(range)) {
        const floor = range.slice(1);
        expect(atLeast(locked!, floor), `${name} ${locked} vs ${range}`).toBe(true);
        expect(locked!.split(".")[0], `${name} stays in its major`).toBe(floor.split(".")[0]);
      }
    }
  });
});

describe("config/toolchain-versions.json", () => {
  it("names the Node line, the Python candidates and the offline fallback, with reasons", () => {
    expect(versions["nodeLine"]).toBe("26");
    // The candidates, newest first; scripts/python-fit.cjs picks the one every kernel package fits, no list refuses one.
    expect(versions["pythonPrefer"]).toEqual(["3.15", "3.14", "3.13", "3.12"]);
    expect(versions["pythonFallback"]).toBe("3.14");
    expect(versions["pythonNever"]).toBeUndefined();
    expect(versions["pythonMinimum"]).toBe("3.12.10");
    // The SQLite floor is the newest one every supported python.org build bundles (3.12.10 ships 3.49.1).
    expect(versions["sqliteMinimum"]).toBe("3.49.1");
    const reasons = versions["reasons"] as Record<string, string>;
    for (const key of [
      "nodeMinimum",
      "npmMinimum",
      "pythonPrefer",
      "pythonFallback",
      "sqliteMinimum",
      "gitMinimum",
      "powershellMinimum",
      "electronMinimum",
      "vcRedistMinimum",
    ]) {
      expect(String(reasons[key] ?? "").length, key).toBeGreaterThan(10);
    }
  });

  it("no longer carries the pins that are resolved at run time", () => {
    for (const key of ["installerPins", "installerNext", "tessdataHin", "tessdataBest"]) {
      expect(Object.keys(versions), key).not.toContain(key);
    }
  });
});

describe("the 7-day age rule is gone from the code", () => {
  it("leaves no age gate, cutoff or date limit in the scripts that owned one", () => {
    for (const file of [
      "scripts/pin-freshness.cjs",
      "scripts/wheelhouse.cjs",
      "scripts/setup-training.cjs",
      "scripts/python-runtime.cjs",
      "scripts/setup-python.cjs",
    ]) {
      const text = read(file);
      for (const gone of [
        "MIN_PIN_AGE_DAYS",
        "uploadedCutoff",
        "exclude-newer",
        "uploaded-prior-to",
      ]) {
        expect(text, `${file} ${gone}`).not.toContain(gone);
      }
    }
    expect(read("scripts/pin-freshness.cjs")).not.toMatch(/\b7 days\b|seven days/i);
  });

  it("keeps the training manifest free of a lock date and an upload cutoff", () => {
    const manifest = json<Record<string, unknown>>("config/training-envs.json");
    expect(Object.keys(manifest)).not.toContain("lockDate");
    expect(Object.keys(manifest)).not.toContain("uploadCutoff");
  });
});

describe("a package update that breaks the kernel is rolled back", () => {
  const runtime = require_("../../scripts/python-runtime.cjs") as {
    rollbackToSnapshot: (input: Record<string, unknown>) => {
      rolledBack: boolean;
      healthy: boolean;
      restored: boolean;
      reason: string;
      packages: Array<{ name: string; before: string | null; after: string | null }>;
    };
    rollbackNoticeText: (outcome: Record<string, unknown>) => string;
    phaseRepairCommand: (phase: string) => string;
    repairCommandFor: (kind: string) => string;
    CORE_IMPORT_PROBE: string;
  };
  const SNAPSHOT = "fastapi==0.162.5\npydantic==2.14.4\n";
  const FROZEN_AFTER = "fastapi==0.165.1\npydantic==2.14.4\nnewthing==1.0.0\n";

  function stub(probeResults: number[]) {
    const calls: string[][] = [];
    let probe = 0;
    const capture = (_exe: string, args: string[]) => {
      calls.push(args);
      if (args[0] === "-c") {
        const status = probeResults[Math.min(probe, probeResults.length - 1)]!;
        probe += 1;
        return {
          status,
          stdout: "",
          stderr: status ? "Traceback...\nImportError: cannot import name 'x' from 'fastapi'" : "",
        };
      }
      if (args.includes("freeze")) return { status: 0, stdout: FROZEN_AFTER, stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const installs: string[][] = [];
    const install = (_exe: string, args: string[]) => {
      installs.push(args);
      return { status: 0 };
    };
    return { capture, install, calls, installs };
  }

  it("does nothing when the core import check passes", () => {
    const s = stub([0]);
    const out = runtime.rollbackToSnapshot({
      python: "python",
      snapshotFile: "before.txt",
      capture: s.capture,
      install: s.install,
      readFile: () => SNAPSHOT,
      exists: () => true,
    });
    expect(out).toMatchObject({ rolledBack: false, healthy: true });
    expect(s.installs).toEqual([]);
  });

  it("reinstalls the saved freeze when the injected health check fails, then checks again", () => {
    const s = stub([1, 0]);
    const out = runtime.rollbackToSnapshot({
      python: "python",
      snapshotFile: "before.txt",
      capture: s.capture,
      install: s.install,
      readFile: () => SNAPSHOT,
      exists: () => true,
    });
    expect(out.rolledBack).toBe(true);
    expect(out.restored).toBe(true);
    expect(out.healthy).toBe(true);
    expect(s.installs).toHaveLength(1);
    expect(s.installs[0]).toContain("--no-deps");
    expect(s.installs[0]![s.installs[0]!.indexOf("-r") + 1]).toBe("before.txt");
    expect(s.calls.filter((a) => a[0] === "-c").length).toBe(2);
    expect(s.calls.find((a) => a[0] === "-c")![1]).toBe(runtime.CORE_IMPORT_PROBE);
  });

  it("names the package that changed and the reason, for the notice", () => {
    const s = stub([1, 0]);
    const out = runtime.rollbackToSnapshot({
      python: "python",
      snapshotFile: "before.txt",
      capture: s.capture,
      install: s.install,
      readFile: () => SNAPSHOT,
      exists: () => true,
    });
    expect(out.packages.map((p) => p.name)).toEqual(["fastapi", "newthing"]);
    expect(out.reason).toContain("ImportError");
    const text = runtime.rollbackNoticeText(out);
    expect(text).toContain("fastapi 0.162.5 -> 0.165.1");
    expect(text).toContain("ImportError");
    expect(text).toContain("earlier set was restored");
  });

  it("reports an unhealthy kernel when the restore does not help, and when there is no saved set", () => {
    const s = stub([1, 1]);
    const out = runtime.rollbackToSnapshot({
      python: "python",
      snapshotFile: "before.txt",
      capture: s.capture,
      install: s.install,
      readFile: () => SNAPSHOT,
      exists: () => true,
    });
    expect(out).toMatchObject({ rolledBack: true, healthy: false });
    const none = stub([1]);
    const missing = runtime.rollbackToSnapshot({
      python: "python",
      snapshotFile: "before.txt",
      capture: none.capture,
      install: none.install,
      exists: () => false,
    });
    expect(missing).toMatchObject({ rolledBack: false, healthy: false });
    expect(none.installs).toEqual([]);
  });

  it("names the exact phase command as the repair, never a bare `npm run doctor`", () => {
    expect(runtime.phaseRepairCommand("runtimes")).toBe(
      "node scripts/setup-python.cjs --phase runtimes",
    );
    expect(runtime.repairCommandFor("model")).toBe(
      "node scripts/setup-python.cjs --phase local-models",
    );
    expect(runtime.repairCommandFor("voice")).toBe(
      "node scripts/setup-python.cjs --phase voice-runtimes",
    );
    expect(runtime.repairCommandFor("package")).toBe(
      "node scripts/setup-python.cjs --phase runtimes",
    );
  });

  it("is wired into setup-python: the rollback runs through the shared helper and records a notice", () => {
    const setup = read("scripts/setup-python.cjs");
    expect(setup).toContain("runtime.rollbackToSnapshot({");
    expect(setup).toContain('id: "package:upgrade-rolled-back"');
    expect(setup).toContain("runtime.rollbackNoticeText(outcome)");
    expect(setup).toContain("runtime.repairCommandFor(entry && entry.kind)");
    expect(setup).not.toContain('{ repair: "npm run doctor", ...entry }');
  });
});
