/**
 * A venv whose base Python was removed or upgraded keeps its folder but its interpreter no longer starts: pip
 * bootstrap then failed for ever ("Reinstall Python"). The dead venv is MOVED aside (never deleted: it holds the
 * owner's site-packages) and a new one is made. A FRIDAY_PYTHON written with quotes is honoured like the helper does.
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const runtime = require_("../../scripts/python-runtime.cjs");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function venvIn() {
  const parent = mkdtempSync(path.join(tmpdir(), "friday-venv-"));
  dirs.push(parent);
  const dest = path.join(parent, ".venv", "bin", "python");
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, "not a real interpreter\n");
  mkdirSync(path.join(parent, ".venv", "lib", "site-packages", "mine"), { recursive: true });
  return { parent, dest };
}

describe("a venv whose interpreter no longer starts", () => {
  it("is moved aside with its site-packages and reported", () => {
    const { parent, dest } = venvIn();
    const moved = runtime.setAsideBrokenVenv({
      dest,
      usable: () => false,
      now: () => 1700000000000,
    });
    expect(moved).toMatch(/\.venv\.old-1700000000000$/);
    expect(existsSync(path.join(parent, ".venv"))).toBe(false);
    expect(existsSync(path.join(moved, "lib", "site-packages", "mine"))).toBe(true);
    expect(readdirSync(parent)).toHaveLength(1);
  });

  it("is left alone while its interpreter runs, or when it does not exist", () => {
    const { parent, dest } = venvIn();
    expect(runtime.setAsideBrokenVenv({ dest, usable: () => true })).toBe("");
    expect(existsSync(path.join(parent, ".venv"))).toBe(true);
    expect(
      runtime.setAsideBrokenVenv({ dest: path.join(parent, "none", ".venv", "bin", "python") }),
    ).toBe("");
  });

  it("a folder that cannot be moved is reported as no move and never throws", () => {
    const { dest } = venvIn();
    const move = () => {
      throw new Error("EBUSY");
    };
    expect(runtime.setAsideBrokenVenv({ dest, usable: () => false, rename: move })).toBe("");
  });

  it("a failed move prints one line instead of failing silently", () => {
    const { dest } = venvIn();
    const lines: string[] = [];
    const move = () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    runtime.setAsideBrokenVenv({
      dest,
      usable: () => false,
      rename: move,
      log: (line: string) => lines.push(line),
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("EBUSY");
  });

  it("only a real non-zero exit counts as broken; a timeout or spawn error keeps the venv", () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const ask = (result: object) => runtime.interpreterRuns("python", { spawn: () => result, log });
    expect(ask({ status: 0 })).toBe(true);
    expect(ask({ status: 1 })).toBe(false);
    expect(lines).toHaveLength(0);
    expect(ask({ status: null, error: Object.assign(new Error("t"), { code: "ETIMEDOUT" }) })).toBe(
      true,
    );
    expect(ask({ status: null, error: Object.assign(new Error("n"), { code: "ENOENT" }) })).toBe(
      true,
    );
    expect(ask({ status: null, signal: "SIGTERM" })).toBe(true);
    expect(lines).toHaveLength(3);
  });

  it("a venv on a Python below the floor is moved aside (never deleted); one at or above the floor stays", () => {
    const versions = JSON.parse(
      require_("node:fs").readFileSync(
        path.resolve(__dirname, "../../config/toolchain-versions.json"),
        "utf8",
      ),
    );
    const floor = String(versions.pythonMinimum).split(".").map(Number);
    // a fake interpreter answering for its own version, the way the probe's exit code does
    const python = (version: number[]) => (_exe: string, args: string[]) => {
      const m = /<\((\d+),(\d+),(\d+)\)/.exec(args[1] ?? "");
      const want = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
      const below = version[0]! - want[0]! || version[1]! - want[1]! || version[2]! - want[2]!;
      return { status: below < 0 ? 87 : 0 };
    };
    const moved: string[] = [];
    const aside = (version: number[]) =>
      runtime.setAsideBrokenVenv({
        dest: __filename,
        usable: (exe: string) =>
          runtime.interpreterRuns(exe, { spawn: python(version), log: () => {}, host: "linux" }),
        rename: (from: string, to: string) => moved.push(`${from} -> ${to}`),
        now: () => 1,
      });
    expect(aside([3, 11, 9])).toMatch(/\.old-1$/);
    expect(moved).toHaveLength(1);
    expect(aside(floor)).toBe("");
    expect(aside([3, 14, 2])).toBe("");
    expect(moved).toHaveLength(1);
  });

  it("setup-python repairs it before it decides whether to create the venv (source)", () => {
    const src = require_("node:fs").readFileSync(
      path.resolve(__dirname, "../../scripts/setup-python.cjs"),
      "utf8",
    );
    expect(src.indexOf("setAsideBrokenVenv(")).toBeGreaterThan(-1);
    expect(src.indexOf("setAsideBrokenVenv(")).toBeLessThan(
      src.indexOf("creating isolated virtual environment"),
    );
  });
});

describe("FRIDAY_PYTHON written with quotes", () => {
  it("is read without the quotes by the candidate list", () => {
    const saved = process.env["FRIDAY_PYTHON"];
    process.env["FRIDAY_PYTHON"] = '"C:\\Python314\\python.exe"';
    try {
      expect(runtime.namedPython()).toBe("C:\\Python314\\python.exe");
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_PYTHON"];
      else process.env["FRIDAY_PYTHON"] = saved;
    }
  });
});
