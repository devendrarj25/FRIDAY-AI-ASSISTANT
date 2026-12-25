/**
 * The Python stage of setup after the audit: the module a package is imported as is named in the requirements file and read
 * by BOTH setup-python and check-environment (indic-num2words is imported as num_to_words), the four packages the plan
 * lists (sounddevice, rapidocr, markitdown; pyrnnoise stays out on purpose), a flag set from CMD with a trailing space still counts, edge-tts is
 * an optional runner, and a pip stop at the 30 minute limit ends step 4 cleanly (exit 124, "continue later") instead of
 * running the later steps on an unfinished environment. Every PC touch is injected; nothing here runs pip.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const setup = read("scripts/setup-python.cjs");
const check = read("scripts/check-environment.cjs");
const runtimeSource = read("scripts/python-runtime.cjs");
const caps = read("kernel/requirements-capabilities.txt");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs")) as {
  envFlag: (value: unknown) => boolean;
  parseRequirement: (line: string) => { name: string; importName?: string } | null;
  repairPhaseOf: (row: Record<string, unknown>) => string;
  pythonRepairStep: (input: Record<string, unknown>) => unknown;
};

describe("a flag typed in CMD (`set FRIDAY_OFFLINE=1 && ...` keeps a trailing space) still counts", () => {
  it("envFlag trims and only accepts 1", () => {
    expect(probes.envFlag("1")).toBe(true);
    expect(probes.envFlag("1 ")).toBe(true);
    expect(probes.envFlag(" 1\r")).toBe(true);
    expect(probes.envFlag("0")).toBe(false);
    expect(probes.envFlag("")).toBe(false);
    expect(probes.envFlag(undefined)).toBe(false);
  });

  it("no switch of the Python stage is compared with an untrimmed 1", () => {
    for (const [name, text] of [
      ["setup-python.cjs", setup],
      ["check-environment.cjs", check],
      ["python-runtime.cjs", runtimeSource],
    ] as const) {
      expect(
        text.match(/FRIDAY_(OFFLINE|FORCE|PREFETCH|FOLDER_ANNOUNCED|PYPI_MIRROR)\s*[!=]==?\s*"1"/g),
        `${name} must read its switches through envFlag`,
      ).toBeNull();
    }
  });
});

describe("the import name of a package is a hint in the requirements file", () => {
  it("indic-num2words is imported as num_to_words, and the hint is read by both readers", () => {
    expect(caps).toMatch(/^indic-num2words>=1\.3\.2\s+# import: num_to_words$/m);
    expect(probes.parseRequirement("indic-num2words>=1.3.2  # import: num_to_words")).toMatchObject(
      { name: "indic-num2words", importName: "num_to_words" },
    );
    expect(probes.parseRequirement("numpy>=2.5.4")?.importName).toBeUndefined();
    // setup-python already reads the hint; check-environment now uses the same one.
    expect(setup).toContain("importName: hint[1]");
    expect(check).toMatch(/pin\.importName\s*\|\|\s*MODULE\[pin\.name\]/);
  });
});

describe("the packages the plan lists are in the capability list", () => {
  const names = caps
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+#.*$/, "").trim())
    .filter((l) => l && !l.startsWith("#"));
  it("lists sounddevice, rapidocr and markitdown with a floor, and no torch, copyleft or pyrnnoise (a recorded decision)", () => {
    for (const name of ["sounddevice", "rapidocr", "markitdown"]) {
      expect(
        names.some((l) => new RegExp(`^${name}>=\\d`).test(l)),
        `${name} is listed`,
      ).toBe(true);
    }
    for (const pin of names) expect(pin).toContain(">=");
    expect(caps).not.toMatch(/^(torch|pymupdf|piper-tts|kokoro-onnx|phonemizer|pyrnnoise)/im);
  });
});

describe("edge-tts is an optional runner", () => {
  it("the voice-runtimes check lists it as required: false (cloud voice is opt-in)", () => {
    expect(setup).toMatch(
      /\{ id: "edge-tts", module: "edge_tts", pip: "edge-tts", required: false \}/,
    );
    expect(setup).toMatch(/id: "faster-whisper"[^\n]*required: true/);
  });
});

describe("the phase text says what step 7 really fetches", () => {
  it("names the memory model and the tier's fallback chat file, not a generic fallback", () => {
    const line = setup.slice(setup.indexOf('"local-models",'), setup.indexOf('"voice-runtimes",'));
    expect(line).toContain("memory model");
    expect(line).not.toContain("the fallback chat model and the memory model");
    expect(line).toMatch(/tier/);
  });
});

describe("a mirror method says what checks the files", () => {
  it("a hashed list is checked by pip, an unhashed one has no hash check", () => {
    expect(setup).toContain("hashes checked by pip");
    expect(setup).toContain("opt-in, no hash check");
    expect(setup).toMatch(/extra\.includes\("--require-hashes"\)/);
  });
});

describe("pip stopped at the 30 minute limit ends step 4 cleanly", () => {
  // The two declarations sit above the phase switch (a run of only the later phases reads them); the functions stay here.
  const declarations = setup.slice(
    setup.indexOf("const PIP_HARD_STOP_TEXT"),
    setup.indexOf("let pipHardStopped = false;") + "let pipHardStopped = false;".length,
  );
  const text = `${declarations}\n${setup.slice(
    setup.indexOf("// The step host (scripts/live-console.cjs)"),
    setup.indexOf("// A requirement line may end"),
  )}`;

  function harness() {
    const calls: string[][] = [];
    const notices: Array<Record<string, string>> = [];
    const logs: string[] = [];
    const errors: string[] = [];
    let clock = 1_000_000;
    const exits: number[] = [];
    const run = (_exe: string, args: string[]) => {
      calls.push(args);
      clock += 30 * 60_000;
      return { status: 124 };
    };
    const made = new Function(
      "run",
      "notice",
      "log",
      "console",
      "Date",
      "require",
      "python",
      "pipMethods",
      "upgradeDue",
      "installedSizeMb",
      "process",
      "onnxBefore",
      `${text}\nreturn { installWithMethods, exitIfPipStopped, stopped: () => pipHardStopped };`,
    )(
      run,
      (entry: Record<string, string>) => notices.push(entry),
      (line: string) => logs.push(line),
      { error: (line: string) => errors.push(line), log: () => {} },
      { now: () => clock },
      (name: string) => {
        if (name === "./live-console.cjs") return { limitsFor: () => ({ hardMs: 30 * 60_000 }) };
        if (name === "./doctor-probes.cjs") return probes;
        throw new Error(`unexpected require ${name}`);
      },
      "python",
      (extra: string[]) =>
        [1, 2, 3].map((n) => ({ label: `method ${n}`, args: [`m${n}`, ...extra] })),
      false,
      () => 0,
      {
        exit: (code: number) => {
          exits.push(code);
          throw new Error(`exit ${code}`);
        },
      },
      // No GPU build of ONNX Runtime in this venv: pip's own resolution runs unchanged.
      null,
    ) as {
      installWithMethods: (extra: string[]) => boolean;
      exitIfPipStopped: () => void;
      stopped: () => boolean;
    };
    return { ...made, calls, notices, logs, errors, exits };
  }

  it("after the stop no later pip call starts (a second 30 minutes is never spent), and exit is 124 with a continue-later line", () => {
    const h = harness();
    expect(h.installWithMethods(["-r", "kernel"])).toBe(false);
    expect(h.stopped()).toBe(true);
    expect(h.calls).toHaveLength(1);
    // the capability list, a single package and the GPU libraries all call installWithMethods again
    expect(h.installWithMethods(["-r", "caps"])).toBe(false);
    expect(h.installWithMethods(["sherpa-onnx>=2.0.3"])).toBe(false);
    expect(h.calls).toHaveLength(1);
    expect(() => h.exitIfPipStopped()).toThrow("exit 124");
    expect(h.exits).toEqual([124]);
    const said = [...h.logs, ...h.errors].join("\n");
    expect(said).toMatch(/continue later/i);
    expect(said).toContain("npm run setup");
    expect(said).toMatch(/step 4/);
  });

  it("exitIfPipStopped does nothing while pip has not been stopped", () => {
    const h = harness();
    expect(() => h.exitIfPipStopped()).not.toThrow();
    expect(h.exits).toEqual([]);
  });

  it("the kernel, capability and GPU library steps all end through it (no exit 0, no per-package retries on a stopped pip)", () => {
    expect(setup).not.toMatch(
      /if \(!installed && pipHardStopped\) \{[\s\S]{0,600}process\.exit\(0\)/,
    );
    expect(setup).toMatch(
      /if \(!installed && pipHardStopped\) \{[\s\S]{0,300}exitIfPipStopped\(\)/,
    );
    const capBlock = setup.slice(
      setup.indexOf('what: "capability packages"'),
      setup.indexOf("the capability list did not install as one set"),
    );
    expect(capBlock).toContain("exitIfPipStopped()");
    const gpu = setup.slice(setup.indexOf("installing the pinned CUDA 12 libraries"));
    expect(gpu.slice(0, 2500)).toContain("exitIfPipStopped()");
  });
});

describe("the offline per-package fallback does not spend 17 x 6 methods on a dead index", () => {
  it("asks whether pypi.org answers before it installs the capability packages one by one", () => {
    const block = setup.slice(
      setup.indexOf("the capability list did not install as one set"),
      setup.indexOf("for (const pin of capPins)"),
    );
    expect(block).toMatch(/reachSync\(\["pypi\.org"\]\)/);
    expect(block).toMatch(/state === "down"/);
  });
});

describe("the semantic-memory model download has a limit", () => {
  it("runs under the step host with an idle and a hard limit, not unbounded", () => {
    const at = setup.indexOf('"semantic-memory model"');
    const call = setup.slice(at, at + 900);
    expect(call).toMatch(/idleMs:\s*\d/);
    expect(call).toMatch(/hardMs:\s*\d/);
  });
});

describe("the CUDA 12 libraries row repairs in the gpu-libs phase", () => {
  it("repairPhaseOf places it (the runtimes phase installs no GPU library)", () => {
    expect(
      probes.repairPhaseOf({ name: "CUDA 12 libraries (cuBLAS, cuDNN)", group: "local-models" }),
    ).toBe("gpu-libs");
  });
});

describe("a repair never starts while pip's 30 minute stop is open", () => {
  it("pythonRepairStep returns null with the stop open, and the broken rows otherwise", () => {
    const row = { name: "Python package: numpy", group: "python-packages" };
    expect(probes.pythonRepairStep({ brokenPython: [row], win: true })).not.toBeNull();
    expect(
      probes.pythonRepairStep({ brokenPython: [row], win: true, pipStopOpen: true }),
    ).toBeNull();
  });
});

describe("the closing table counts what pip really downloaded", () => {
  const runtime = require_(path.join(root, "scripts/python-runtime.cjs")) as {
    SITE_BYTES_SCRIPT: string;
    bytesGrown: (before: unknown, after: unknown) => number;
  };

  it("the growth of site-packages is never negative, and an unreadable size counts 0", () => {
    expect(runtime.bytesGrown(100, 350)).toBe(250);
    expect(runtime.bytesGrown(500, 100)).toBe(0);
    expect(runtime.bytesGrown(undefined, 40)).toBe(40);
    expect(runtime.bytesGrown("x", "y")).toBe(0);
  });

  it.skipIf(!hasCommand("python3"))("the size script prints one whole number", () => {
    const out = spawnSync("python3", ["-I", "-c", runtime.SITE_BYTES_SCRIPT], { encoding: "utf8" });
    expect(out.status).toBe(0);
    expect(String(out.stdout).trim()).toMatch(/^\d+$/);
  });

  it("the runtimes tally and the voice-runtimes tally both carry bytes", () => {
    const flat = setup.replace(/\s+/g, " ");
    expect(flat).toContain(
      "installedBytes = Math.max(installedBytes, runtime.bytesGrown(siteBytesBefore, siteBytes()))",
    );
    expect(flat).toMatch(/failed: done\.missing, bytes: installedBytes,/);
    expect(flat).toContain("bytes: runtime.bytesGrown(siteBefore, siteBytes())");
  });
});

describe("setup log gap fixes (vendor check record, NVIDIA card read, Python floor notice)", () => {
  const ps = read("scripts/setup-windows.ps1");
  const fn = (name: string) => {
    const start = ps.indexOf(`function ${name}`);
    return ps.slice(start, ps.indexOf("\nfunction ", start + 10));
  };

  it("Write-VendorLatest names a tool as checked only after a comparison found nothing newer", () => {
    const body = fn("Write-VendorLatest");
    const named = body.indexOf("Set-ToolChecked");
    // The compare is by number (a .windows.N revision counts) and an unreadable one is said, never kept silently.
    expect(named).toBeGreaterThan(body.indexOf("Compare-ToolVersion $latest.Version $installed"));
    expect(named).toBeGreaterThan(body.indexOf("if ($order -gt 0)"));
    expect(body.match(/Set-ToolChecked/g)).toHaveLength(1);
    expect(body).toContain("if ($null -eq $order)");
    expect(body).toContain("cannot be compared with");
    expect(body).not.toContain("[version]");
    expect(body.indexOf("is the latest release")).toBeGreaterThan(
      body.indexOf("if ($null -eq $order)"),
    );
  });

  it("the Python floor notice names the true reason and is recorded after the floor installed", () => {
    const body = fn("Install-PythonDirect");
    expect(body).toContain("could not be read");
    expect(body).toContain("named no usable release");
    expect(body).toContain("failed");
    const notice = body.indexOf("'runtime:python-floor'");
    expect(notice).toBeGreaterThan(
      body.indexOf("Install-Package $file", body.indexOf("$floor/python-")),
    );
  });

  it("nvidiaCard accepts a recorded NVIDIA row without nvidia-smi memory and falls back to nvidia-smi -L", () => {
    const body = setup.slice(
      setup.indexOf("function nvidiaCard()"),
      setup.indexOf("function nvidiaDriverVersion"),
    );
    expect(body).not.toContain("vramSource");
    // the record's NVIDIA verdict (a card counts whatever its memory source) is final, present or absent (W3)
    expect(body).toContain("recordedNvidiaVerdict(");
    expect(body).toContain("present: verdict.present");
    expect(body).toContain('capture("nvidia-smi", ["-L"])');
    // the probe is reached only when there is no verdict (no record, or a failed NVIDIA group), and its answer is memoised
    expect(body.indexOf("recordedNvidiaVerdict(")).toBeLessThan(
      body.indexOf('capture("nvidia-smi"'),
    );
  });

  it("the ps1 stays 7-bit ASCII with CRLF line ends", () => {
    const bytes = readFileSync(path.join(root, "scripts/setup-windows.ps1"));
    expect(bytes.some((b) => b > 127)).toBe(false);
    expect(/(^|[^\r])\n/.test(bytes.toString("latin1"))).toBe(false);
  });
});

describe("a venv set aside says why in one line that covers every cause", () => {
  it("the line names a Python that no longer starts, a 32-bit or ARM64 build AND one below the floor", () => {
    const at = setup.indexOf("runtime.setAsideBrokenVenv(");
    expect(at).toBeGreaterThan(-1);
    const line = setup.slice(at, at + 600);
    expect(line).toContain(
      "no longer starts, was built on a non-x64 Python or is below the supported floor",
    );
    expect(line).toContain("older than ${versions.pythonMinimum}");
    expect(line).toContain("removed or upgraded");
    expect(line).toContain("32-bit or ARM64");
    expect(line).toContain("it was moved to ${brokenVenv} and a new one is created");
  });
});

describe("the CUDA 12 libraries are recorded on nvidia/cublas, not the shared nvidia/ folder", () => {
  const ledger = require_(path.join(root, "scripts/setup-ledger.cjs")) as {
    setItem: (id: string, patch: Record<string, unknown>, opts: Record<string, unknown>) => boolean;
    recordInventory: (
      id: string,
      entry: Record<string, unknown>,
      opts: Record<string, unknown>,
    ) => boolean;
    isVerified: (id: string, opts: Record<string, unknown>) => boolean;
  };

  it("every package:cuda-libs record passes CUDA_LIBS_FOLDER, which is nvidia/cublas", () => {
    expect(setup).toMatch(/const CUDA_LIBS_FOLDER = path\.join\("nvidia", "cublas"\);/);
    const calls = setup.split(/recordItem\(\s*"package:cuda-libs",/).slice(1);
    expect(calls.length).toBe(3);
    for (const call of calls) {
      const args = call.slice(0, call.indexOf(");"));
      expect(args).toContain("CUDA_LIBS_FOLDER");
      expect(args).not.toMatch(/"nvidia",?\s*$/);
    }
  });

  it("a GPU ONNX Runtime bundle added under nvidia/ leaves the record verified; a nvidia/ record would not be", () => {
    const fridayRoot = mkdtempSync(path.join(tmpdir(), "friday-cuda-libs-"));
    try {
      const nvidia = path.join(fridayRoot, "runtime", ".venv", "Lib", "site-packages", "nvidia");
      for (const part of ["cublas", "cudnn"]) {
        mkdirSync(path.join(nvidia, part, "bin"), { recursive: true });
        writeFileSync(path.join(nvidia, part, "__init__.py"), "");
      }
      const opts = { root: fridayRoot, pc: "" };
      const record = (id: string, where: string) => {
        ledger.setItem(id, { state: "verified", stage: "runtimes", kind: "package" }, opts);
        ledger.recordInventory(
          id,
          { kind: "package", version: "x", path: where, home: "friday-python-env" },
          opts,
        );
      };
      const cublas = path.join(nvidia, "cublas");
      record("package:cuda-libs", cublas);
      record("package:cuda-libs-on-parent", nvidia);
      expect(ledger.isVerified("package:cuda-libs", opts)).toBe(true);
      expect(ledger.isVerified("package:cuda-libs-on-parent", opts)).toBe(true);
      // The GPU ONNX Runtime bundle installs its own folders beside cuBLAS and cuDNN.
      mkdirSync(path.join(nvidia, "cuda_runtime", "bin"), { recursive: true });
      expect(ledger.isVerified("package:cuda-libs", opts)).toBe(true);
      expect(ledger.isVerified("package:cuda-libs-on-parent", opts)).toBe(false);
      // A cuBLAS folder that is gone is still caught.
      rmSync(path.join(nvidia, "cublas"), { recursive: true, force: true });
      expect(ledger.isVerified("package:cuda-libs", opts)).toBe(false);
    } finally {
      rmSync(fridayRoot, { recursive: true, force: true });
    }
  });
});
