import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * Every Python series FRIDAY names (winget id, choco and scoop names, embed stem, the managed runtime, the typed
 * fallbacks) is derived from ONE answer: the python-fit answer kept under the data root and validated by the toolchain
 * pack, else `pythonFallback`, else the first of `pythonPrefer`. The fixtures run the same code with python-fit at
 * 3.13 and at 3.15.
 */
const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const pack = require_(path.join(ROOT, "electron/toolchain-pack.cjs"));
const alt = require_(path.join(ROOT, "electron/alt-package-managers.cjs"));
const bootstrap = require_(path.join(ROOT, "electron/python-bootstrap.cjs"));
const toolchain = require_(path.join(ROOT, "electron/toolchain.cjs"));
const voice = require_(path.join(ROOT, "electron/voice-install.cjs"));
const python = require_(path.join(ROOT, "electron/python.cjs"));
const runtime = require_(path.join(ROOT, "scripts/python-runtime.cjs"));
const versions = require_(path.join(ROOT, "config/toolchain-versions.json"));

const made: string[] = [];
const savedRoot = process.env["FRIDAY_ROOT"];
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = savedRoot;
});

/** A data root that keeps a python-fit answer for `minor`, written the way scripts/python-fit.cjs writes it. */
function rootFitting(minor: string): string {
  const root = mkdtempSync(path.join(tmpdir(), "friday-series-"));
  made.push(root);
  mkdirSync(path.join(root, "cache"), { recursive: true });
  writeFileSync(
    path.join(root, "cache", "python-fit.json"),
    JSON.stringify({
      schema: 1,
      minor,
      checkedAt: "2026-12-04T00:00:00.000Z",
      inputs: "0123456789abcdef",
    }),
  );
  return root;
}

describe("one python-fit answer names every Python series", () => {
  it("pythonSeries follows the kept answer for 3.13 and for 3.15", () => {
    for (const minor of ["3.13", "3.15"]) {
      const policy = pack.versionPolicy(undefined, { root: rootFitting(minor) });
      expect(pack.pythonSeries(policy)).toBe(minor);
    }
  });

  it("without an answer it is pythonFallback, and without that the first of pythonPrefer", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "friday-series-"));
    made.push(empty);
    expect(pack.pythonSeries(pack.versionPolicy(undefined, { root: empty }))).toBe(
      versions.pythonFallback,
    );
    const odd = pack.versionPolicy({ ...versions, pythonFallback: "3.99" }, { root: empty });
    expect(pack.pythonSeries(odd)).toBe(odd.pythonPrefer[0]);
  });

  it("names the winget, choco, scoop, stem and venv of a series", () => {
    expect(pack.pythonNames("3.15")).toEqual({
      series: "3.15",
      winget: "Python.Python.3.15",
      choco: "python315",
      scoop: "versions/python315",
      stem: "python315",
      venv: "py315",
    });
    expect(pack.pythonNames("3.13.9").winget).toBe("Python.Python.3.13");
  });

  it("an unreadable version takes the stem of the series, not a typed one", () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.13");
    expect(pack.embedStem("")).toBe("python313");
    process.env["FRIDAY_ROOT"] = rootFitting("3.15");
    expect(pack.embedStem(undefined)).toBe("python315");
    expect(pack.embedStem("3.14.2")).toBe("python314");
  });

  it("the choco and scoop names of the Python row follow it", () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.13");
    expect(alt.ALT["Python"]).toEqual({ choco: "python313", scoop: "versions/python313" });
    expect(alt.commandFor("choco", "Python", "install")?.[1][1]).toBe("python313");
    process.env["FRIDAY_ROOT"] = rootFitting("3.15");
    expect(alt.commandFor("scoop", "Python", "install")?.[1]).toEqual([
      "install",
      "versions/python315",
    ]);
  });

  it("the standalone venv folder of no minor is the series, not py312", () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.15");
    expect(bootstrap.venvDirName("")).toBe("py315");
    expect(bootstrap.venvDirName("3.13")).toBe("py313");
  });

  it("the managed runtime asks for the series, and the Hugging Face runner tries the allowed series newest first", () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.13");
    expect(toolchain.managedPythonSeries()).toBe("3.13");
    expect(toolchain.hfRunnerMinors()).toEqual(["3.13", "3.12"]);
    process.env["FRIDAY_ROOT"] = rootFitting("3.15");
    expect(toolchain.managedPythonSeries()).toBe("3.15");
    expect(toolchain.hfRunnerMinors()[0]).toBe("3.15");
  });

  it("the typed floors come from the config, and a damaged install uses the shared last resort", () => {
    expect(python.MINIMUM).toBe(versions.pythonMinimum);
    expect(
      voice.proveInterpreter({ version: "3.12.9", hasPip: true, exe: "C:\\py\\python.exe" }).ok,
    ).toBe(false);
    expect(
      voice.proveInterpreter({
        version: versions.pythonMinimum,
        hasPip: true,
        exe: "C:\\py\\python.exe",
      }).ok,
    ).toBe(true);
    expect(pack.lastResort().pythonMinimum).toBe("3.12.10");
    expect(pack.lastResort().pythonPrefer).toContain(pack.lastResort().pythonFallback);
  });
});

describe("the winget list of the setup follows the allowed series", () => {
  it("names the series of the version first, then every allowed series newest first", () => {
    expect(runtime.wingetIds("3.13.9", ["3.13", "3.12"])).toEqual([
      "Python.Python.3.13",
      "Python.Python.3.12",
    ]);
    expect(runtime.wingetIds("3.15.0", ["3.15", "3.14", "3.13", "3.12"])).toEqual([
      "Python.Python.3.15",
      "Python.Python.3.14",
      "Python.Python.3.13",
      "Python.Python.3.12",
    ]);
  });

  it("no winget id is typed in the setup runtime, the kernel catalog or the installer helper", () => {
    const text = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
    expect(text("scripts/python-runtime.cjs")).not.toMatch(/"Python\.Python\.3\.\d+"/);
    expect(text("kernel/runtimes.py")).not.toMatch(/"Python\.Python\.3\.\d+"/);
    const helper = text("installer/build/install-python.ps1");
    expect(helper).not.toMatch(/"Python\.Python\.3\.\d+"/);
    expect(helper).toContain("function Winget-Ids");
    expect(helper).toContain("Recorded-PythonVersion");
    expect(helper).toContain("resources\\config\\toolchain-versions.json");
  });
});

describe("llama-cpp-python follows the wheel index, not a typed series", () => {
  const index = (...tags: string[]) =>
    tags.map((tag) => `llama_cpp_python-0.3.38-${tag}-${tag}-win_amd64.whl`).join("\n");
  const reader = (table: Record<string, string>) => async (backend: string) => table[backend] ?? "";

  it("an interpreter below the newest allowed series is never checked", async () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.14");
    const read = async () => {
      throw new Error("no network for an older series");
    };
    expect(await toolchain.llamaWheelPlan("3.12.10", ["cpu"], read)).toEqual({ series: "" });
  });

  it("takes the newest allowed series every needed index has, for python-fit at 3.14 and at 3.15", async () => {
    const table = { cpu: index("cp312", "cp313"), cu124: index("cp312") };
    process.env["FRIDAY_ROOT"] = rootFitting("3.14");
    expect(await toolchain.llamaWheelPlan("3.14.2", ["cpu"], reader(table))).toEqual({
      series: "3.13",
    });
    expect(await toolchain.llamaWheelPlan("3.14.2", ["cpu", "cu124"], reader(table))).toEqual({
      series: "3.12",
    });
    process.env["FRIDAY_ROOT"] = rootFitting("3.15");
    expect(await toolchain.llamaWheelPlan("3.15.0", ["cpu"], reader(table))).toEqual({
      series: "3.13",
    });
  });

  it("keeps the interpreter when it has a wheel, when an index cannot be read, and says none when no series has one", async () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.14");
    const full = { cpu: index("cp314"), cu124: index("cp314") };
    expect(await toolchain.llamaWheelPlan("3.14.2", ["cpu", "cu124"], reader(full))).toEqual({
      series: "",
    });
    expect(await toolchain.llamaWheelPlan("3.14.2", ["cpu"], reader({}))).toEqual({ series: "" });
    // One build for every Python 3, as the project publishes it now: no second Python is asked for.
    const any = "<a>llama_cpp_python-0.3.37-py3-none-win_amd64.whl</a>";
    const old = "<a>llama_cpp_python-0.3.4-cp312-cp312-win_amd64.whl</a>";
    const mixed = { cpu: `${old}${any}`, cu124: any };
    expect(await toolchain.llamaWheelPlan("3.14.2", ["cpu", "cu124"], reader(mixed))).toEqual({
      series: "",
    });
    expect(
      await toolchain.llamaWheelPlan("3.14.2", ["cpu"], reader({ cpu: index("cp310") })),
    ).toEqual({ series: "", none: true });
  });

  it("the strategy asks for the managed runtime of the series the plan names", async () => {
    process.env["FRIDAY_ROOT"] = rootFitting("3.14");
    const asked: string[] = [];
    const out = await toolchain.llamaCppStrategy({
      resolvePython: async () => ({ exe: "python", prefix: [] }),
      ensureManagedPython: async (series: string) => {
        asked.push(series);
        return { exe: "managed", prefix: [] };
      },
      llamaWheelPlan: async () => ({ series: "3.13" }),
      facts: null,
      run: async (cmd: string) => (cmd === "nvidia-smi" ? "" : "3.14"),
    });
    expect(asked).toEqual(["3.13"]);
    expect(out).toMatchObject({ ok: true, backend: "cpu", python: { exe: "managed" } });
    expect(out.note).toContain("managed Python 3.13 runtime");
  });
});
