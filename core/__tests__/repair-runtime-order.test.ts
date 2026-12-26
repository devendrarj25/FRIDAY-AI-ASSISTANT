/**
 * Setup's repair of the Python environment (installer/build/repair-runtime.ps1), run whole under PowerShell 7 with a stand-in
 * Python: a working environment is reused, a moved one gets its path put right, an unfilled one is filled, and an old one is
 * never given up before its replacement passed. A visible skip where there is no `pwsh`; Windows itself is unverified.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasCommand } from "./helpers/environment";

const repo = path.resolve(import.meta.dirname, "../..");
const pwsh =
  process.env["FRIDAY_PWSH"] && fs.existsSync(process.env["FRIDAY_PWSH"])
    ? process.env["FRIDAY_PWSH"]
    : hasCommand("pwsh")
      ? "pwsh"
      : "";
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const write = (file: string, text: string, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mode) fs.chmodSync(file, mode);
};

/**
 * The stand-in: an environment "starts" when the python.exe its pyvenv.cfg names is there, has the kernel's packages when
 * `core` lies in it and the voice packages when `voice` does. `pip install` and the fill helper add both, unless NO_PACKAGES.
 */
const PYTHON = `#!/bin/bash
env="$(cd "$(dirname "$0")/.." && pwd)"
echo "$*" >> "$LOG"
cfg="$env/pyvenv.cfg"
if [ -f "$cfg" ]; then
  home="$(sed -n 's/^home = //p' "$cfg" | tr -d '\\r')"
  [ -f "$home/python.exe" ] || exit 103
fi
case "$*" in
  "-m venv "*) d="$3"; mkdir -p "$d/Scripts"; cp "$0" "$d/Scripts/python.exe"
    printf 'home = %s\\r\\nversion = 3.14.2\\r\\n' "$(cd "$(dirname "$0")" && pwd)" > "$d/pyvenv.cfg";;
  *"import fastapi"*) [ -f "$env/core" ];;
  *"import faster_whisper"*) [ -f "$env/voice" ];;
  *"cp%d%d"*) echo cp314;;
  *--has-gpu-build*) [ -f "$env/gpu" ];;
  *runtime_fill.py*|*"pip install"*) [ -z "$NO_PACKAGES" ] || exit 1; touch "$env/core" "$env/voice";;
  *) exit 0;;
esac
`;

function pc() {
  const box = fs.mkdtempSync(path.join(tmpdir(), "friday-repair-"));
  dirs.push(box);
  const root = path.join(box, "मेरा FRIDAY & App (1)");
  const res = path.join(root, "App", "resources");
  for (const name of ["requirements.txt", "requirements-capabilities.txt", "runtime_fill.py"])
    write(path.join(res, "kernel", name), "x\n");
  const helper = path.join(res, "installer", "build", "install-python.ps1");
  write(helper, "");
  fs.copyFileSync(
    path.join(repo, "installer/build/repair-runtime.ps1"),
    path.join(path.dirname(helper), "repair-runtime.ps1"),
  );
  const base = path.join(box, "pc-python");
  write(path.join(base, "python.exe"), PYTHON, 0o755);
  // The helper is started as Windows PowerShell of the system folder: the stand-in answers with the PC's Python, or none.
  write(
    path.join(box, "win", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    '#!/bin/bash\n[ -z "$NO_PYTHON" ] || exit 1\nprintf %s "$BASE/python.exe" > "${@: -1}"\n',
    0o755,
  );
  const env = path.join(root, "runtime", ".venv");
  const log = path.join(box, "log.txt");
  write(log, "");
  const status = path.join(box, "status.txt");
  return {
    root,
    env,
    base,
    /** An environment on `home` that holds `marks`, and one file of its own to follow. */
    plant(home: string, marks: string[]) {
      write(path.join(env, "Scripts", "python.exe"), PYTHON, 0o755);
      write(path.join(env, "pyvenv.cfg"), `home = ${home}\r\nversion = 3.14.2\r\n`);
      for (const mark of ["gpu-libraries", ...marks]) write(path.join(env, mark), "kept");
    },
    repair(extra: Record<string, string> = {}) {
      const run = spawnSync(
        pwsh,
        [
          "-NoProfile",
          "-NonInteractive",
          "-File",
          path.join(path.dirname(helper), "repair-runtime.ps1"),
          "-InstallDir",
          path.join(root, "App"),
          "-StatusFile",
          status,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            TEMP: box,
            SystemRoot: path.join(box, "win"),
            BASE: base,
            LOG: log,
            ...extra,
          },
        },
      );
      return {
        code: run.status,
        status: fs.readFileSync(status, "utf8").trim(),
        said: run.stdout,
        asked: fs.readFileSync(log, "utf8"),
      };
    },
    kept: () => fs.existsSync(path.join(env, "gpu-libraries")),
    asides: () =>
      fs.readdirSync(path.join(root, "runtime")).filter((name) => name.includes(".old-")),
  };
}

describe.skipIf(!pwsh || process.platform === "win32")("Setup repairs the environment", () => {
  it("a healthy one is reused: no new environment, no pip", () => {
    const t = pc();
    t.plant(t.base, ["core", "voice"]);
    const out = t.repair();
    expect([out.code, out.status]).toEqual([0, "ready"]);
    expect(out.asked).not.toMatch(/-m venv|pip install/);
    expect(t.kept()).toBe(true);
  }, 60_000);

  it("no Python can be found: the old environment is still there, whole", () => {
    const t = pc();
    t.plant("/gone", ["core", "voice"]);
    const out = t.repair({ NO_PYTHON: "1" });
    expect([out.code, out.status]).toEqual([4, "python-unavailable"]);
    expect(t.kept()).toBe(true);
    expect(t.asides()).toEqual([]);
  }, 60_000);

  it("the new one cannot be filled (no net): the old one is put back with every package", () => {
    const t = pc();
    t.plant("/gone", ["core", "voice"]);
    const out = t.repair({ NO_PACKAGES: "1" });
    expect([out.code, out.status]).toEqual([8, "requirements-failed"]);
    expect(t.kept()).toBe(true);
    expect(t.asides()).toEqual([]);
  }, 60_000);

  it("the new one passes: it takes the place, and only then the old one goes", () => {
    const t = pc();
    t.plant("/gone", []);
    const out = t.repair();
    expect([out.code, out.status]).toEqual([0, "ready"]);
    expect(t.kept()).toBe(false);
    expect(fs.existsSync(path.join(t.env, "core"))).toBe(true);
    expect(t.asides()).toEqual([]);
  }, 60_000);

  it("the folder moved with its Python: the path is put right and nothing is built or fetched", () => {
    const t = pc();
    const own = path.join("runtime", "FRIDAY_Python", "python");
    write(path.join(t.root, own, "python.exe"), PYTHON, 0o755);
    t.plant(`/old place/${own}`, ["core", "voice"]);
    const out = t.repair({ NO_PYTHON: "1" });
    expect([out.code, out.status]).toEqual([0, "ready"]);
    expect(fs.readFileSync(path.join(t.env, "pyvenv.cfg"), "utf8")).toContain(
      `home = ${path.join(t.root, own)}`,
    );
    expect(out.asked).not.toMatch(/-m venv|pip install/);
    expect(t.kept()).toBe(true);
  }, 60_000);
});

describe.skipIf(!pwsh || process.platform === "win32")("Setup finds a base Python", () => {
  it("FRIDAY's own copies in her folder come first, newest first, and only the x64 build counts", () => {
    const box = fs.mkdtempSync(path.join(tmpdir(), "friday-base-"));
    dirs.push(box);
    const runtime = path.join(box, "मेरा FRIDAY & App (1)", "runtime");
    const plant = (dir: string, version: string, platform: string) =>
      write(
        path.join(runtime, dir, "python.exe"),
        `#!/bin/bash\necho "$0"\necho ${version}\necho ${platform}\n`,
        0o755,
      );
    plant("python-uv/cpython-3.14.9-windows-x86_64-none", "3.14.9", "win-arm64");
    plant("python-uv/cpython-3.14.2-windows-x86_64-none", "3.14.2", "win-amd64");
    plant("python-uv/cpython-3.13.9-windows-x86_64-none", "3.13.9", "win-amd64");
    plant("FRIDAY_Python/python", "3.14.1", "win-amd64");
    const out = path.join(box, "found.txt");
    const run = spawnSync(
      pwsh,
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        path.join(repo, "installer/build/install-python.ps1"),
        "-InstallDir",
        path.join(path.dirname(runtime), "App"),
        "-OutFile",
        out,
      ],
      { encoding: "utf8", env: { ...process.env, TEMP: box } },
    );
    expect(run.status, run.stdout).toBe(0);
    expect(fs.readFileSync(out, "utf8").replaceAll("\\", "/")).toBe(
      path.join(runtime, "python-uv/cpython-3.14.2-windows-x86_64-none/python.exe"),
    );
  }, 60_000);
});
