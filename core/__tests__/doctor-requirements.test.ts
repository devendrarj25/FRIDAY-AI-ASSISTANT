/**
 * The environment check reads kernel/requirements*.txt (audit F2): a range like the shipped `av` line keeps its upper
 * bound, a PEP 508 marker on python_version and sys_platform decides whether a line applies on this PC, and the free
 * disk row mirrors the 25 GB line of setup. Pure functions of scripts/doctor-probes.cjs; no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const env = path.join(root, "scripts/check-environment.cjs");

// The PyAV range is read from the file the kernel ships, so a floor moved there moves this test with it.
const AV_LINE = readFileSync(path.join(root, "kernel/requirements.txt"), "utf8")
  .split("\n")
  .find((line) => line.startsWith("av>="))!;
const AV = /^av>=(\d+\.\d+\.\d+)$/.exec(AV_LINE)!;

describe("parseRequirement keeps every clause of the specifier", () => {
  it("reads the shipped av range as a range, not as one version", () => {
    expect(AV, AV_LINE).not.toBeNull();
    const pin = probes.parseRequirement(AV_LINE);
    expect(pin).toMatchObject({ name: "av", operator: ">=", version: AV[1] });
    // One clause: av has no upper bound (kernel/audio_decode.py makes PyAV 19 and newer safe).
    expect(pin.clauses).toEqual([{ op: ">=", version: AV[1] }]);
    expect(pin.want).toBe(AV_LINE);
  });

  it("reads extras, == and a marker; ignores comments and bare names", () => {
    const pin = probes.parseRequirement('uvicorn[standard]==0.30.1 ; sys_platform == "win32"');
    expect(pin).toMatchObject({ name: "uvicorn", extras: "[standard]", operator: "==" });
    expect(pin.marker).toBe('sys_platform == "win32"');
    expect(probes.parseRequirement("# comment")).toBeNull();
    expect(probes.parseRequirement("somepkg")).toBeNull();
    expect(probes.parseRequirement("pkg<3")).toBeNull();
  });

  it("every line of the shipped requirement files parses to a pin", () => {
    for (const file of ["kernel/requirements.txt", "kernel/requirements-capabilities.txt"]) {
      const lines = readFileSync(path.join(root, file), "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
      for (const line of lines) expect(probes.parseRequirement(line), line).not.toBeNull();
    }
  });
});

describe("requirementSatisfied honours both bounds", () => {
  const clauses = probes.parseRequirement(AV_LINE).clauses;
  const [floorMajor, floorMinor, floorPatch] = (AV![1] as string).split(".").map(Number) as [
    number,
    number,
    number,
  ];
  it.each([
    [`${floorMajor}.${floorMinor}.${floorPatch}`, true],
    [`${floorMajor}.9.9`, true],
    [`${floorMajor + 1}.0.0`, true],
    ["19.0.2", true],
    ["20.1.0", true],
    [`${floorMajor}.${floorMinor}.${floorPatch - 1}`, false],
    ["", false],
  ])("av %s -> %s", (have, expected) => {
    expect(probes.requirementSatisfied(have, clauses)).toBe(expected);
  });

  it("supports ==, == with a wildcard, ~=, != and a single floor", () => {
    const sat = (spec: string, have: string) =>
      probes.requirementSatisfied(have, probes.parseRequirement(`x${spec}`).clauses);
    expect(sat("==1.2.3", "1.2.3")).toBe(true);
    expect(sat("==1.2.3", "1.2.4")).toBe(false);
    expect(sat("==1.2.*", "1.2.9")).toBe(true);
    expect(sat("==1.2.*", "1.3.0")).toBe(false);
    expect(sat("~=1.4.2", "1.4.9")).toBe(true);
    expect(sat("~=1.4.2", "1.5.0")).toBe(false);
    expect(sat("~=1.4", "1.9")).toBe(true);
    expect(sat(">=1.0,!=1.5", "1.5")).toBe(false);
    expect(sat(">=2.0", "11.0")).toBe(true);
  });
});

describe("markerApplies evaluates python_version and sys_platform", () => {
  const m = 'python_version < "3.14" and sys_platform == "win32"';
  it("applies on Windows with Python 3.13, not on 3.14 or on Linux", () => {
    expect(probes.markerApplies(m, { platform: "win32", pythonVersion: "3.13.1" })).toBe(true);
    expect(probes.markerApplies(m, { platform: "win32", pythonVersion: "3.14.0" })).toBe(false);
    expect(probes.markerApplies(m, { platform: "linux", pythonVersion: "3.13.1" })).toBe(false);
  });

  it("python_version is major.minor: 3.9 < 3.14 and 3.10 > 3.9", () => {
    expect(probes.markerApplies('python_version < "3.14"', { pythonVersion: "3.9.1" })).toBe(true);
    expect(probes.markerApplies('python_version >= "3.10"', { pythonVersion: "3.9.1" })).toBe(
      false,
    );
  });

  it("supports or, and an empty marker; an unknown variable or version keeps the line applying", () => {
    expect(
      probes.markerApplies('sys_platform == "linux" or sys_platform == "win32"', {
        platform: "win32",
      }),
    ).toBe(true);
    expect(probes.markerApplies("", {})).toBe(true);
    expect(probes.markerApplies('extra == "x"', { platform: "win32" })).toBe(true);
    expect(probes.markerApplies('python_version < "3.14"', { platform: "win32" })).toBe(true);
  });
});

describe("a pin whose marker excludes this PC is one intentional ok row, never dropped", () => {
  const aec = () =>
    probes.parseRequirement(
      'aec-audio-processing>=1.0.1; python_version < "3.14" and sys_platform == "win32"',
    );

  it("names the Python series, the stand-in and the marker, and clears the stale notices", () => {
    const row = probes.markerExcludedRow(aec(), { platform: "win32", pythonVersion: "3.14" });
    expect(row).toMatchObject({
      name: "Python package: aec-audio-processing",
      required: false,
      intentional: true,
      info: true,
      ok: true,
      group: "python-packages",
    });
    expect(row.found).toBe(
      "not needed on Python 3.14: no build of aec-audio-processing for it; FRIDAY uses pyaec (echo canceller)",
    );
    expect(row.want).toBe(
      'only where its marker applies (python_version < "3.14" and sys_platform == "win32")',
    );
    expect(row.clearNotices).toEqual([
      "python:aec-audio-processing",
      "package:aec-audio-processing",
    ]);
  });

  it("is null where the marker applies or the pin has none", () => {
    expect(
      probes.markerExcludedRow(aec(), { platform: "win32", pythonVersion: "3.13.1" }),
    ).toBeNull();
    expect(
      probes.markerExcludedRow(probes.parseRequirement("httpx>=0.28"), {
        platform: "win32",
        pythonVersion: "3.14",
      }),
    ).toBeNull();
  });

  it("is the envRow shape of an intentional pass: no fix, never open", () => {
    const row = probes.markerExcludedRow(aec(), { platform: "win32", pythonVersion: "3.14" });
    const out = probes.envRow(row);
    expect(out).toMatchObject({ ok: true, intentional: true, fix: null, blocker: false });
    expect(out.id).toBe("python:aec-audio-processing");
  });

  it("check-environment asks the python-fit series when no venv exists, and lists the excluded pin", () => {
    const src = readFileSync(env, "utf8");
    expect(src).toContain("found ? found.version : runtime.fitSeries()");
    expect(src).toContain("probes.markerExcludedRow(");
    // the ok intentional row clears the notices an earlier run recorded for the same package
    const at = src.indexOf("function recordRowNotices()");
    expect(src.slice(at, at + 900)).toContain("clearNotices");
  });
});

describe("the free-disk row mirrors setup's 25 GB line", () => {
  // One GB of disk is 1e9 bytes: the unit of setup's PC check, the plan and this row.
  const GB = 1e9;
  it("is ok at 25 GB, a notice-sized gap below, nothing when unknown", () => {
    expect(probes.diskRow(30 * GB, "D:\\FRIDAY")).toMatchObject({ ok: true });
    const low = probes.diskRow(12 * GB, "D:\\FRIDAY");
    expect(low.ok).toBe(false);
    expect(low.found).toMatch(/12(\.0)? GB free/);
    expect(low.want).toMatch(/25 GB/);
    expect(probes.diskRow(null, "D:\\FRIDAY")).toBeNull();
    expect(probes.diskRow(Number.NaN, "D:\\FRIDAY")).toBeNull();
  });

  it("uses the same threshold as Get-DiskLevel in setup-windows.ps1", () => {
    const ps1 = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
    const config = JSON.parse(
      readFileSync(path.join(root, "config/setup-thresholds.json"), "utf8"),
    );
    expect(ps1).toMatch(/\$FreeGb -lt \$line\.Low\) \{ return 'low' \}/);
    expect(ps1).toContain("setup-thresholds.json");
    expect(probes.DISK_NEED_GB).toBe(config.diskLowGb);
    expect(probes.DISK_NEED_GB).toBe(25);
  });
});

describe("a check row can carry its own notice kind", () => {
  it("noticeKind overrides the group's kind, so the id is the one setup records", () => {
    expect(
      probes.noticeIdOf({ group: "toolchain", noticeId: "low-disk", noticeKind: "runtime" }),
    ).toBe("runtime:low-disk");
    expect(probes.noticeIdOf({ group: "toolchain", noticeId: "git" })).toBe("tool:git");
  });
});

describe("check-environment wiring (source pins; the file cannot be required)", () => {
  const src = readFileSync(env, "utf8");
  const block = (name: string) => {
    const at = src.indexOf(`name: ${name}`);
    expect(at, name).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf("\n  });", at));
  };

  it("brokenPython only counts required rows, so a missing chromadb never re-runs the full setup", () => {
    const at = src.indexOf("const brokenPython = checks.filter(");
    expect(src.slice(at, src.indexOf(");", at))).toMatch(/c\.required/);
  });

  it("the Hindi OCR row has the notice id setup records, and an honest fix", () => {
    const hindi = block('"Tesseract language pack: Hindi (hin)"');
    expect(hindi).toContain('noticeId: "tesseract-language-pack-hindi-hin"');
    expect(hindi).toContain('fix: "npm run setup"');
    expect(hindi).not.toContain('fix: "npm run doctor"');
  });

  it("the Ollama and Moonshine rows share the id the model step records", () => {
    expect(block('"Ollama (local models)"')).toContain('noticeId: "ollama"');
    expect(block('"Speech model: English streaming (Moonshine)"')).toContain(
      'noticeId: "moonshine-en"',
    );
  });

  it("rows that never apply here are WARN, not 'SKIPPED ... this run does not install it'", () => {
    for (const name of [
      '"FRIDAY folder location"',
      '"Windows long paths"',
      '"Speech and chat models"',
      '"Electron binary runnable"',
    ])
      expect(block(name), name).toContain("warn: true");
  });

  it("requirement pins and markers come from doctor-probes", () => {
    expect(src).toContain("probes.parseRequirement(");
    expect(src).toContain("probes.markerApplies(");
    expect(src).toContain("probes.requirementSatisfied(");
    expect(src).toContain("probes.diskRow(");
  });
});

describe.runIf(process.platform !== "win32")(
  "a Doctor pass clears the Hindi pack notice setup recorded",
  () => {
    it("runs check-environment with a fake tesseract that has hin and the notice is gone", async () => {
      const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { spawnSync } = await import("node:child_process");
      const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
      const home = mkdtempSync(path.join(tmpdir(), "friday-home-"));
      const bin = mkdtempSync(path.join(tmpdir(), "friday-tess-"));
      try {
        writeFileSync(
          path.join(bin, "tesseract"),
          `${"#!"}/bin/sh\nif [ "$1" = "--list-langs" ]; then printf 'List of available languages (2):\\neng\\nhin\\n'; else echo "tesseract 5.4.0"; fi\n`,
          { mode: 0o755 },
        );
        const id = "tool:tesseract-language-pack-hindi-hin";
        notices.recordNotice(
          { id, kind: "tool", label: "Tesseract Hindi data", reason: "x" },
          { root: home, print: false },
        );
        expect(notices.readNotices(home).map((n: { id: string }) => n.id)).toContain(id);
        spawnSync(process.execPath, [env], {
          cwd: root,
          encoding: "utf8",
          timeout: 170000,
          env: {
            ...process.env,
            PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}`,
            FRIDAY_WORKSPACE_ROOT: home,
            FRIDAY_REACH_PROBE: "0",
            FRIDAY_PREFETCH: "1",
            CI: "",
            GITHUB_ACTIONS: "",
          },
        });
        expect(notices.readNotices(home).map((n: { id: string }) => n.id)).not.toContain(id);
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(bin, { recursive: true, force: true });
      }
    }, 180_000);
  },
);
