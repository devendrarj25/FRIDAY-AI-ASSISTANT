/**
 * Every runtime has one place, one list of places, one honest check, and survives a move of the FRIDAY folder:
 *   - electron/python-places.cjs: where FRIDAY's Python lives, what an interpreter is asked, and the repair of an environment
 *     whose base Python moved with the folder (rename, copy, a Hindi name with spaces and signs);
 *   - electron/tool-places.cjs: Playwright's browser and the stores of Ollama and Hugging Face.
 * Temp folders only. The Windows shapes are files laid out as Windows has them; the real Windows starter is unverified.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const places = req(path.join(repo, "electron/python-places.cjs"));
const tools = req(path.join(repo, "electron/tool-places.cjs"));
const python = req(path.join(repo, "electron/python.cjs"));

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const temp = () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "friday-places-"));
  dirs.push(dir);
  return dir;
};
const write = (file: string, text = "") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const UV = "cpython-3.14.2-windows-x86_64-none";

/** `<root>/runtime/.venv` as Windows has it, made on `home`. */
function windowsEnv(root: string, home: string, version = "3.14.2") {
  const env = path.join(root, "runtime", ".venv");
  write(path.join(env, "Scripts", "python.exe"), "starter");
  write(path.join(env, "Lib", "site-packages", "fastapi", "__init__.py"), "kept");
  write(
    path.join(env, "pyvenv.cfg"),
    `home = ${home}\r\ninclude-system-site-packages = false\r\nversion = ${version}\r\nexecutable = ${home}\\python.exe\r\n`,
  );
  return env;
}
const repair = (env: string, prove = () => true, extra = {}) =>
  places.repairEnvironmentSync(env, path.dirname(env), { platform: "win32", prove, ...extra });
const cfgOf = (env: string) => fs.readFileSync(path.join(env, "pyvenv.cfg"), "utf8");

describe("an environment that points to an old place is repaired, not built again", () => {
  it("the folder was renamed: the same Python in the new place is written in, every package stays", () => {
    const root = path.join(temp(), "मेरा FRIDAY & App (1)");
    const base = path.join(root, "runtime", "python-uv", UV);
    write(path.join(base, "python.exe"));
    const env = windowsEnv(root, `D:\\old name\\runtime\\python-uv\\${UV}`);
    const asked: string[] = [];
    const out = repair(env, ((exe: string) => asked.push(exe) > 0) as never);
    expect(out).toMatchObject({ state: "repaired", to: base });
    expect(asked).toEqual([path.join(env, "Scripts", "python.exe")]);
    expect(places.environmentFacts(env).home).toBe(base);
    expect(cfgOf(env)).toContain(`executable = ${path.join(base, "python.exe")}`);
    expect(cfgOf(env)).not.toContain("old name");
    expect(fs.existsSync(path.join(env, "Lib", "site-packages", "fastapi", "__init__.py"))).toBe(
      true,
    );
    expect(repair(env)).toEqual({ state: "same" });
  });

  it("a copied folder uses its own Python, never the old folder's, though that one still answers", () => {
    const box = temp();
    const old = path.join(box, "old", "runtime", "FRIDAY_Python", "python");
    write(path.join(old, "python.exe"));
    const root = path.join(box, "new");
    const own = path.join(root, "runtime", "FRIDAY_Python", "python");
    write(path.join(own, "python.exe"));
    const env = windowsEnv(root, old);
    expect(repair(env)).toMatchObject({ state: "repaired", from: old, to: own });
  });

  it("a proof that fails puts the old path back, byte for byte", () => {
    const root = temp();
    write(path.join(root, "runtime", "python-uv", UV, "python.exe"));
    const env = windowsEnv(root, `D:\\old\\runtime\\python-uv\\${UV}`);
    const before = cfgOf(env);
    expect(repair(env, () => false)).toMatchObject({ state: "failed" });
    expect(cfgOf(env)).toBe(before);
    expect(fs.readdirSync(env).filter((n) => n.startsWith("pyvenv"))).toEqual(["pyvenv.cfg"]);
  });

  it("a Python of the PC that is there is left alone; one that is gone is replaced by the same series only", () => {
    const root = temp();
    const pc = path.join(temp(), "Python314");
    write(path.join(pc, "python.exe"));
    write(path.join(root, "runtime", "python-uv", UV, "python.exe"));
    const env = windowsEnv(root, pc);
    expect(repair(env)).toEqual({ state: "same" });
    fs.rmSync(pc, { recursive: true });
    expect(repair(env)).toMatchObject({
      state: "repaired",
      to: path.join(root, "runtime", "python-uv", UV),
    });
    const other = windowsEnv(temp(), path.join(temp(), "Python313"), "3.13.1");
    const newer = path.join(temp(), "python.exe");
    write(newer);
    expect(repair(other, () => true, { others: [{ exe: newer, version: "3.14.2" }] })).toEqual({
      state: "same",
    });
    expect(
      repair(other, () => true, { others: [{ exe: newer, version: "3.13.9" }] }),
    ).toMatchObject({ state: "repaired", to: path.dirname(newer) });
  });

  it("another environment is never taken as a base: a home that names itself would start itself for ever", () => {
    const root = temp();
    const env = windowsEnv(root, "D:\\gone\\Python314");
    const own = path.join(env, "Scripts", "python.exe");
    const before = cfgOf(env);
    expect(repair(env, () => true, { others: [{ exe: own, version: "3.14.2" }] })).toEqual({
      state: "same",
    });
    expect(cfgOf(env)).toBe(before);
  });

  it("setup repairs every environment of a moved folder before it judges one or sets one aside", () => {
    const root = temp();
    const runtime = req(path.join(repo, "scripts/python-runtime.cjs"));
    const home = "D:\\old name\\runtime\\FRIDAY_Python\\python";
    const kernel = path.join(root, "runtime", ".venv");
    const kit = path.join(root, "training", "envs", "friday-train-lite");
    for (const env of [kernel, kit])
      write(path.join(env, "pyvenv.cfg"), `home = ${home}\nversion = 3.14.2\n`);
    if (process.platform !== "win32") for (const env of [kernel, kit]) fs.mkdirSync(`${env}/bin`);
    const exe = process.platform === "win32" ? "python.exe" : "python3";
    write(path.join(root, "runtime", "FRIDAY_Python", "python", exe));
    runtime.repairMovedEnvironments(root, { prove: () => true, log: () => {} });
    for (const env of [kernel, kit])
      expect(places.environmentFacts(env).home).toBe(
        path.join(root, "runtime", "FRIDAY_Python", "python"),
      );
    // The order in the script itself: it used to set the environment aside first, so nothing was left to repair.
    const setup = fs.readFileSync(path.join(repo, "scripts/setup-python.cjs"), "utf8");
    const at = (text: string) => {
      expect(setup.indexOf(text), text).toBeGreaterThan(-1);
      return setup.indexOf(text);
    };
    expect(at("runtime.repairMovedEnvironments(")).toBeLessThan(at("= runtimesStillVerified();"));
    expect(at("runtime.repairMovedVenv(venv, python)")).toBeLessThan(
      at("runtime.setAsideBrokenVenv("),
    );
  });

  it("an environment whose base Python is gone does not count as one, though python.exe is there", () => {
    const root = temp();
    const env = path.join(root, "runtime", ".venv");
    const exe = python.runtimeVenvPython(root);
    write(exe);
    expect(python.resolveManagedPython(root).exe).toBe(exe);
    write(path.join(env, "pyvenv.cfg"), `home = ${path.join(root, "gone")}\nversion = 3.14.2\n`);
    expect(python.resolveManagedPython(root).exe).toBeNull();
  });

  it.skipIf(process.platform === "win32" || !hasCommand("python3"))(
    "a real environment on a real copy of a base starts again after a rename",
    () => {
      const box = temp();
      const first = path.join(box, "एक & दो (1)");
      const base = path.join(first, "runtime", "python-uv", "cpython-3.13.0-linux-x86_64-gnu");
      // The base is a starter in its own folder: what moves with the FRIDAY folder is the folder, as with a standalone Python.
      const real = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], {
        encoding: "utf8",
      }).stdout.trim();
      write(path.join(base, "bin", "python3"), `#!/bin/sh\nexec "${real}" "$@"\n`);
      fs.chmodSync(path.join(base, "bin", "python3"), 0o755);
      const env = path.join(first, "runtime", ".venv");
      write(path.join(env, "pyvenv.cfg"), `home = ${path.join(base, "bin")}\nversion = 3.13.0\n`);
      fs.mkdirSync(path.join(env, "bin"));
      fs.symlinkSync(path.join(base, "bin", "python3"), path.join(env, "bin", "python"));
      const second = path.join(box, "नया नाम");
      fs.renameSync(first, second);
      const moved = path.join(second, "runtime", ".venv");
      const starts = (exe: string) => spawnSync(exe, ["-c", "print(1)"]).status === 0;
      expect(starts(path.join(moved, "bin", "python"))).toBe(false);
      expect(
        places.repairEnvironmentSync(moved, path.join(second, "runtime"), { prove: starts }),
      ).toMatchObject({ state: "repaired" });
      expect(starts(path.join(moved, "bin", "python"))).toBe(true);
    },
  );
});

describe("one list of places and one question", () => {
  it("FRIDAY's own Pythons, newest first; a junction without a patch number is never taken", () => {
    const runtime = path.join(temp(), "runtime");
    for (const name of [UV, "cpython-3.13.9-windows-x86_64-none", "cpython-3.14-windows-x86_64"])
      write(path.join(runtime, "python-uv", name, "python.exe"));
    write(path.join(runtime, "FRIDAY_Python", "python", "python.exe"));
    expect(
      places.ownBases(runtime, { platform: "win32" }).map((b: { label: string }) => b.label),
    ).toEqual([`python-uv/${UV}`, "python-uv/cpython-3.13.9-windows-x86_64-none", "FRIDAY_Python"]);
  });

  it("the answer names the missing core packages; a 32-bit or ARM64 Windows Python never fits", () => {
    const said = places.readProbe("C:\\p\\python.exe\r\n3.14.2\r\nwin-amd64\r\nfastapi,yaml\r\n");
    expect(said).toEqual({
      executable: "C:\\p\\python.exe",
      version: "3.14.2",
      platform: "win-amd64",
      missing: ["fastapi", "yaml"],
    });
    expect(places.readProbe("Python was not found; run without arguments")).toBeNull();
    expect(["win-amd64", "win32", "win-arm64"].map((p) => places.platformFits(p, "win32"))).toEqual(
      [true, false, false],
    );
  });

  it("a Python FRIDAY starts reads no other program's PYTHONHOME or PYTHONPATH", () => {
    const env = places.isolatedPythonEnv({ PATH: "x", PythonHome: "C:\\other", PYTHONPATH: "y" });
    expect(env).toEqual({ PATH: "x", PYTHONNOUSERSITE: "1" });
  });
});

describe("what FRIDAY recorded with a full path stays true when the folder moves", () => {
  const installs = req(path.join(repo, "electron/managed-install.cjs"));
  const managedPath = req(path.join(repo, "electron/managed-path.cjs"));

  it("a recorded place is read inside the folder as it is now; a place of the PC stays", () => {
    const root = path.join(temp(), "नया नाम (2)");
    write(path.join(root, "runtime", "CMake", "bin", "cmake.exe"));
    const now = path.join(root, "runtime", "CMake", "bin");
    expect(installs.placeNow(root, "D:\\old name\\runtime\\CMake\\bin")).toBe(now);
    expect(installs.placeNow(root, now)).toBe(now);
    expect(installs.placeNow(root, "C:\\Program Files\\CMake\\bin")).toBe(
      "C:\\Program Files\\CMake\\bin",
    );
  });

  it("a copied folder never puts the old folder's tool in front of PATH, and a gone one leaves the record", () => {
    const box = temp();
    const [old, root] = [path.join(box, "old"), path.join(box, "copy")];
    for (const at of [old, root]) write(path.join(at, "runtime", "CMake", "bin", "cmake.exe"));
    const record = path.join(root, "runtime", "managed-path.json");
    write(
      record,
      JSON.stringify({ first: [path.join(old, "runtime", "CMake", "bin"), path.join(box, "x")] }),
    );
    const env = { PATH: "/pc" };
    managedPath.applyManagedPath(root, [], env, { platform: "linux" });
    expect(env.PATH.split(path.delimiter)[0]).toBe(path.join(root, "runtime", "CMake", "bin"));
    expect(JSON.parse(fs.readFileSync(record, "utf8")).first).toEqual([
      path.join(root, "runtime", "CMake", "bin"),
    ]);
  });

  it("the Node and the Python the EXE unpacked are the Install Manager's own rows: nothing is fetched twice", () => {
    const root = temp();
    const node = { id: "FRIDAY Node", archiveBin: "node-v24.1.0-win-x64/node.exe" };
    expect(installs.installedBin(root, node)).toBeNull();
    const bin = path.join(root, "runtime", "node", "node.exe");
    write(bin);
    write(
      path.join(root, "runtime", "node", ".friday-pack.json"),
      JSON.stringify({ id: "node-win", version: "24.1.0" }),
    );
    expect(installs.installedBin(root, node)).toEqual({ bin, version: "24.1.0", marker: null });
    expect(managedPath.managedBinDirs(root, [node])).toEqual([path.dirname(bin)]);
  });

  it("FRIDAY's own FFmpeg is found, after the one of the PC", () => {
    const root = temp();
    const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const bin = path.join(root, "runtime", "engines", "ffmpeg", "n8.1", "ffmpeg-n8.1", "bin");
    write(path.join(bin, exe));
    expect(managedPath.managedBinDirs(root, [])).toEqual([bin]);
    expect(managedPath.withManagedPath("/pc/ffmpeg", [bin]).split(path.delimiter)[0]).toBe(
      "/pc/ffmpeg",
    );
  });
});

describe("the stores of the browser, Ollama and Hugging Face", () => {
  const facts = (home: string, extra: Record<string, string> = {}) => ({
    home,
    platform: "win32",
    env: { LOCALAPPDATA: path.join(home, "AppData", "Local"), ...extra },
  });
  const whereOf = (root: string, options: object) =>
    Object.fromEntries(
      tools
        .toolPlaces({ root, ...options })
        .map((row: { id: string; where: string }) => [row.id, row.where]),
    );

  it("nothing on the PC: all three go into the FRIDAY folder", () => {
    const root = temp();
    const rows = tools.toolPlaces({ root, ...facts(temp()) });
    expect(rows.map((r: { dir: string }) => path.relative(root, r.dir))).toEqual([
      path.join("runtime", "browsers"),
      path.join("models", "ollama"),
      path.join("models", "huggingface"),
    ]);
  });

  it("what the PC already has is used where it is; what lies in the FRIDAY folder and the owner's word go first", () => {
    const root = temp();
    const home = temp();
    write(path.join(home, "AppData", "Local", "ms-playwright", "chromium-1200", "x"));
    write(path.join(home, ".ollama", "models", "manifests", "registry.ollama.ai", "x"));
    expect(whereOf(root, facts(home))).toEqual({
      browsers: "pc",
      "ollama-models": "pc",
      huggingface: "root",
    });
    write(path.join(root, "runtime", "browsers", "chromium-1201", "x"));
    expect(whereOf(root, facts(home))["browsers"]).toBe("root");
    expect(whereOf(root, facts(home, { OLLAMA_MODELS: "E:\\mine" }))["ollama-models"]).toBe(
      "owner",
    );
  });

  it("an Ollama that starts itself at every sign-in keeps its own store, so no model is fetched twice", () => {
    const home = temp();
    const APPDATA = path.join(home, "AppData", "Roaming");
    write(
      path.join(
        APPDATA,
        ...["Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Ollama.lnk"],
      ),
    );
    expect(whereOf(temp(), facts(home, { APPDATA }))["ollama-models"]).toBe("pc");
  });

  it("the variables follow the FRIDAY folder; the owner's own are never written", () => {
    const options = facts(temp(), { HF_HOME: "E:\\hf" });
    const [one, two] = [temp(), temp()];
    const { env, ...rest } = options;
    tools.applyToolPlaces({ root: one, env, ...rest });
    expect((env as Record<string, string>)["OLLAMA_MODELS"]).toBe(
      path.join(one, "models", "ollama"),
    );
    tools.applyToolPlaces({ root: two, env, ...rest });
    expect((env as Record<string, string>)["OLLAMA_MODELS"]).toBe(
      path.join(two, "models", "ollama"),
    );
    expect((env as Record<string, string>)["HF_HOME"]).toBe("E:\\hf");
  });
});
