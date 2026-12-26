/**
 * An update that adds a Python package to kernel/requirements.txt gets it
 * installed once, in the background, into the managed environment — and a
 * failure never repeats on every start or blocks it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const deps = require_(path.resolve(import.meta.dirname, "../../electron/kernel-deps.cjs"));

let root = "";
let file = "";
const python = { exe: "py", prefix: ["-3"], executable: "C:/FRIDAY/py312/python.exe" };
const write = (text: string) => fs.writeFileSync(file, text);
/** A fake interpreter: the core import check fails (unless `importable`), pip reports what it installed. */
const ok =
  (calls: string[][], { importable = false, out = "Successfully installed fastapi-1.0.0" } = {}) =>
  async (_exe: string, args: string[]) => {
    if (args.includes("-c")) return { code: importable ? 0 : 1, out: "" };
    calls.push(args);
    return { code: 0, out };
  };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-deps-"));
  file = path.join(root, "requirements.txt");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("requirements hash", () => {
  it("ignores comments, blank lines and line endings but not a new package", () => {
    write("fastapi>=1\n# note\n\npy7zr>=1 # inline\n");
    const first = deps.hashRequirements(file);
    write("fastapi>=1\r\npy7zr>=1\r\n");
    expect(deps.hashRequirements(file)).toBe(first);
    write("fastapi>=1\npy7zr>=1\nnewpkg>=2\n");
    expect(deps.hashRequirements(file)).not.toBe(first);
  });
});

describe("syncing after an update", () => {
  it("installs on the first run, records it, and then does nothing", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    const first = await deps.syncKernelDeps({ root, file, python, run: ok(calls) });
    expect(first).toMatchObject({ ok: true, installed: true });
    expect(calls[0]).toEqual([
      "-3",
      "-m",
      "pip",
      "install",
      "--disable-pip-version-check",
      "--prefer-binary",
      "-r",
      file,
    ]);
    const again = await deps.syncKernelDeps({ root, file, python, run: ok(calls) });
    expect(again).toMatchObject({ ok: true, skipped: true, current: true });
    expect(calls).toHaveLength(1);
  });

  it("installs again only when the requirements changed", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    await deps.syncKernelDeps({ root, file, python, run: ok(calls) });
    write("fastapi>=1\nnewpkg>=2\n");
    expect(deps.status({ root, file })).toMatchObject({
      needed: true,
      reason: "requirements changed",
    });
    const out = await deps.syncKernelDeps({ root, file, python, run: ok(calls) });
    expect(out.installed).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("remembers a failure for a day, then tries again, and keeps the old record", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    await deps.syncKernelDeps({ root, file, python, run: ok(calls) });
    write("fastapi>=1\nbroken>=9\n");
    const now = 1_000_000;
    const fail = async () => ({ code: 1, out: "ERROR: no matching distribution for broken" });
    const out = await deps.syncKernelDeps({ root, file, python, run: fail, now });
    expect(out.ok).toBe(false);
    expect(out.error).toContain("no matching distribution");
    expect(deps.status({ root, file, now: now + 3_600_000 })).toMatchObject({
      needed: false,
      reason: "failed recently",
    });
    expect(deps.status({ root, file, now: now + 25 * 3_600_000 }).needed).toBe(true);
    // The earlier success is still on record.
    const stamp = JSON.parse(fs.readFileSync(path.join(root, deps.STAMP), "utf8"));
    expect(stamp.hash).toBeTruthy();
    expect(stamp.failed.error).toContain("broken");
  });

  it("an environment that took the place of the recorded one is looked at again; a moved folder is not", async () => {
    write("fastapi>=1\n");
    const env = path.join(root, "runtime", ".venv");
    const plant = () => {
      fs.mkdirSync(path.join(env, "bin"), { recursive: true });
      fs.writeFileSync(path.join(env, "pyvenv.cfg"), "home = /x\n");
    };
    plant();
    const own = { exe: path.join(env, "bin", "python"), prefix: [] };
    await deps.syncKernelDeps({ root, file, python: own, run: ok([]) });
    const stamp = fs.readFileSync(path.join(root, deps.STAMP), "utf8");
    expect(JSON.parse(stamp)).toMatchObject({ env: "runtime/.venv" });
    expect(stamp).not.toContain(root);
    expect(deps.status({ root, file }).reason).toBe("current");
    const moved = `${root} नया`;
    fs.renameSync(root, moved);
    expect(deps.status({ root: moved, file: path.join(moved, path.relative(root, file)) })).toEqual(
      expect.objectContaining({ reason: "current" }),
    );
    fs.renameSync(moved, root);
    fs.rmSync(env, { recursive: true });
    plant();
    expect(deps.status({ root, file })).toMatchObject({
      needed: true,
      reason: "the environment is a new one",
    });
  });

  it("never writes into a Python of the PC", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    const pc = { exe: "py", prefix: ["-3"], managed: false };
    const out = await deps.syncKernelDeps({ root, file, python: pc, run: ok(calls) });
    expect(out).toMatchObject({ ok: true, skipped: true });
    expect(out.reason).toContain("belongs to this PC");
    expect(calls).toEqual([]);
  });

  it("does nothing, and says why, without a managed Python or a requirements file", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    expect(await deps.syncKernelDeps({ root, file, python: null, run: ok(calls) })).toMatchObject({
      ok: true,
      skipped: true,
    });
    expect(
      await deps.syncKernelDeps({
        root,
        file: path.join(root, "none.txt"),
        python,
        run: ok(calls),
      }),
    ).toMatchObject({ ok: true, skipped: true });
    expect(calls).toHaveLength(0);
  });
});

describe("what counts as a change", () => {
  it("pip finding everything already satisfied installs nothing and asks for no restart", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    const satisfied = ok(calls, { out: "Requirement already satisfied: fastapi in site-packages" });
    const out = await deps.syncKernelDeps({ root, file, python, run: satisfied });
    expect(out).toMatchObject({ ok: true, installed: false, packages: [] });
    // The hash is recorded, so it is not tried again.
    expect(deps.status({ root, file }).needed).toBe(false);
  });

  it("a missing stamp on a Python that already imports the core packages is recorded silently", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    const out = await deps.syncKernelDeps({
      root,
      file,
      python,
      run: ok(calls, { importable: true }),
    });
    expect(out).toMatchObject({ ok: true, installed: false, recorded: true });
    expect(calls).toHaveLength(0);
    expect(deps.status({ root, file }).needed).toBe(false);
  });

  it("a real install names the packages pip installed", async () => {
    write("fastapi>=1\n");
    const calls: string[][] = [];
    const out = await deps.syncKernelDeps({
      root,
      file,
      python,
      run: ok(calls, {
        out: "Collecting x\nSuccessfully installed py7zr-0.22.0 pybcj-1.0.2 ruamel.yaml-0.18.6",
      }),
    });
    expect(out).toMatchObject({
      ok: true,
      installed: true,
      packages: ["py7zr", "pybcj", "ruamel.yaml"],
    });
  });

  it("parses nothing from output without the success line", () => {
    expect(
      deps.installedPackages("Requirement already satisfied: a\nRequirement already satisfied: b"),
    ).toEqual([]);
    expect(deps.installedPackages("")).toEqual([]);
  });
});

describe("running pip", () => {
  it("reports the exit code and output of a real process, and never throws", async () => {
    const done = await deps.runPip(process.execPath, ["-e", "console.log('hello')"]);
    expect(done.code).toBe(0);
    expect(done.out).toContain("hello");
    const missing = await deps.runPip(path.join(root, "no-such-python"), []);
    expect(missing.code).toBeLessThan(0);
  });

  it("stops a run that hangs", async () => {
    const out = await deps.runPip(process.execPath, ["-e", "setTimeout(()=>{},20000)"], {
      timeoutMs: 300,
    });
    expect(out.code).toBe(-2);
    expect(out.out).toContain("timed out");
  }, 10_000);
});

describe("wired into the installed app only", () => {
  const main = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../electron/main.cjs"),
    "utf8",
  );
  it("runs a minute after start and asks for a restart when packages were installed", () => {
    expect(main).toContain('id: "kernel-deps"');
    expect(main).toContain(
      "if (app.isPackaged) setTimeout(() => void syncKernelDepsNow(), 60_000)",
    );
    expect(main).toContain("New Python packages were installed for this version");
  });
});

describe("the first start of the portable EXE's own Python", () => {
  /** A fake interpreter: the core import fails until `pip install` has run, as in a fresh embedded Python. */
  const fresh = (pipExit = 0) => {
    const calls: string[][] = [];
    let installed = false;
    const run = async (_exe: string, args: string[]) => {
      calls.push(args);
      if (args.includes("pip")) {
        if (pipExit === 0) installed = true;
        return {
          code: pipExit,
          out: pipExit === 0 ? "ok" : "no network\nERROR: could not reach pypi",
        };
      }
      return { code: installed ? 0 : 1, out: "" };
    };
    return { calls, run };
  };

  it("installs requirements.txt when the core packages do not import, checks again and records it", async () => {
    write("fastapi>=0.1\nuvicorn\n");
    const { calls, run } = fresh();
    const out = await deps.ensureCoreImportable({ root, file, python, run });
    expect(out).toMatchObject({ ok: true, ready: true, installed: true });
    expect(calls.map((c) => (c.includes("pip") ? "pip" : "import"))).toEqual([
      "import",
      "pip",
      "import",
    ]);
    expect(calls[1]).toEqual(expect.arrayContaining(["-3", "-m", "pip", "install", "-r", file]));
    expect(deps.status({ root, file }).needed).toBe(false);
  });

  it("does nothing when the core packages already import", async () => {
    write("fastapi\n");
    const calls: string[][] = [];
    const run = async (_exe: string, args: string[]) => {
      calls.push(args);
      return { code: 0, out: "" };
    };
    const out = await deps.ensureCoreImportable({ root, file, python, run });
    expect(out).toMatchObject({ ok: true, ready: true, installed: false });
    expect(calls).toHaveLength(1);
  });

  it("reports the reason when pip fails, and never throws", async () => {
    write("fastapi\n");
    const { run } = fresh(1);
    const out = await deps.ensureCoreImportable({ root, file, python, run });
    expect(out.ok).toBe(false);
    expect(out.ready).toBe(false);
    expect(out.error).toContain("could not reach pypi");
    expect(await deps.ensureCoreImportable({ root, file: "", python, run })).toMatchObject({
      ok: false,
    });
    expect(await deps.ensureCoreImportable({ root, file, python: null, run })).toMatchObject({
      ok: false,
    });
  });

  it("main.cjs prepares the portable Python before the kernel starts, with a line on the boot screen", () => {
    const main = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../electron/main.cjs"),
      "utf8",
    );
    const spawnAt = main.indexOf("kernel = spawn(python, [...pythonPrefix, entry]");
    const prep = main.indexOf("await preparePortablePython(root, resolvedPython, resourcePaths);");
    expect(prep).toBeGreaterThan(-1);
    expect(prep).toBeLessThan(spawnAt);
    // The same for an environment whose install was cut, and never for a Python of the PC.
    const gate = main.slice(main.lastIndexOf("  if (\n", prep), prep).replace(/\s+/g, " ");
    expect(gate).toBe(
      " if ( (PORTABLE_RUN || resolvedPython?.ready === false) && resolvedPython?.managed !== false && resolvedPython && app.isPackaged && !app.__fridayQuitting ) { ",
    );
    // Bounded, and ended by a quit: the window and the boot list never wait on pip for ever.
    expect(main).toContain("PORTABLE_PYTHON_BUDGET_MS");
    expect(main).toContain('"Preparing the portable Python environment"');
  });
});
