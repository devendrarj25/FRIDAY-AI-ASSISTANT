/**
 * `npm ci` in the build and in Doctor runs under the same limit and the same three-source ladder as setup
 * (scripts/setup-windows.ps1): the default registry, registry.npmjs.org, then the npmmirror mirror. A step that makes no
 * progress ends with exit 124 (STEP_LIMITS "npm-ci" in scripts/live-console.cjs) and the next source is tried; `npm cache
 * verify` runs once, after the first failure, and is limited too. Everything below is injected: no npm, no network.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
type Call = {
  label: string;
  watch: string[];
  cmd: string;
  args: string[];
  options: { cwd?: string };
  timing: { limit?: string; summary?: boolean; idleMs?: number; hardMs?: number };
};
type Run = (
  label: string,
  watch: string[],
  cmd: string,
  args: string[],
  options: Call["options"],
  timing: Call["timing"],
) => { status: number | null };
type Deps = { run?: Run; log?: (line: string) => void };
const pipeline = require(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  NPM_CI_REGISTRIES: string[];
  npmCi: (root: string, force?: boolean, deps?: Deps) => void;
  npmCiAttempt: (root: string, registry: string, deps?: Deps) => { status: number | null };
  npmCiFallbacks: (root: string, deps?: Deps) => { status: number | null };
};
const doctor = require(path.join(ROOT, "scripts/doctor.cjs")) as {
  dependencies: (deps?: Record<string, unknown>) => { status: number | null };
};

function scripted(statuses: (number | null)[]) {
  const calls: Call[] = [];
  const run: Run = (label, watch, cmd, args, options, timing) => {
    calls.push({ label, watch, cmd, args, options, timing });
    return { status: statuses[calls.length - 1] ?? 1 };
  };
  return { calls, run };
}
const registryOf = (call: Call) => {
  const at = call.args.indexOf("--registry");
  return at === -1 ? "" : (call.args[at + 1] as string);
};
const isCacheVerify = (call: Call) => call.args[0] === "cache";
const installs = (calls: Call[]) => calls.filter((call) => !isCacheVerify(call));

describe("the npm ci ladder of the build and Doctor", () => {
  it("names the three sources in the order setup uses", () => {
    expect(pipeline.NPM_CI_REGISTRIES).toEqual([
      "",
      "https://registry.npmjs.org/",
      "https://registry.npmmirror.com/",
    ]);
  });

  it("runs one attempt under the npm-ci limit, watching node_modules", () => {
    const { calls, run } = scripted([0]);
    expect(pipeline.npmCiAttempt("/work", "", { run }).status).toBe(0);
    const call = calls[0] as Call;
    expect(call.cmd).toBe("npm");
    expect(call.args).toEqual(["ci", "--no-audit", "--no-fund"]);
    expect(call.timing.limit).toBe("npm-ci");
    expect(call.watch).toEqual([path.join("/work", "node_modules")]);
    expect(call.options.cwd).toBe("/work");
    const mirror = scripted([0]);
    pipeline.npmCiAttempt("/work", "https://registry.npmmirror.com/", { run: mirror.run });
    expect(registryOf(mirror.calls[0] as Call)).toBe("https://registry.npmmirror.com/");
  });

  it("falls back to npmjs, then the mirror, and stops at the first success", () => {
    const logs: string[] = [];
    // cache verify (0) comes first, then the npmjs attempt (124), then the mirror attempt (0)
    const some = scripted([0, 124, 0]);
    const result = pipeline.npmCiFallbacks("/work", {
      run: some.run,
      log: (line) => logs.push(line),
    });
    expect(result.status).toBe(0);
    expect(installs(some.calls).map(registryOf)).toEqual([
      "https://registry.npmjs.org/",
      "https://registry.npmmirror.com/",
    ]);
    expect(logs.join("\n")).toMatch(/no progress/i);
    const early = scripted([0, 0]);
    expect(pipeline.npmCiFallbacks("/work", { run: early.run, log: () => {} }).status).toBe(0);
    expect(installs(early.calls).map(registryOf)).toEqual(["https://registry.npmjs.org/"]);
    const none = scripted([0, 124, 1]);
    expect(pipeline.npmCiFallbacks("/work", { run: none.run, log: () => {} }).status).toBe(1);
    expect(installs(none.calls)).toHaveLength(2);
  });

  it("limits npm cache verify too, and runs it once", () => {
    const { calls, run } = scripted([0, 0]);
    pipeline.npmCiFallbacks("/work", { run, log: () => {} });
    const verify = calls.filter(isCacheVerify);
    expect(verify).toHaveLength(1);
    expect((verify[0] as Call).args).toEqual(["cache", "verify"]);
    expect((verify[0] as Call).timing.idleMs).toBeGreaterThan(0);
    expect((verify[0] as Call).timing.hardMs).toBeGreaterThan(0);
  });

  it("npmCi stamps the lock after a good first or a good fallback attempt, and throws when every source fails", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-npmci-"));
    try {
      const modules = path.join(dir, "node_modules");
      fs.mkdirSync(modules);
      fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
      const stamps = () => fs.readdirSync(modules);
      const clear = () => {
        for (const name of stamps()) fs.rmSync(path.join(modules, name), { force: true });
      };
      const first = scripted([0]);
      pipeline.npmCi(dir, true, { run: first.run, log: () => {} });
      expect(first.calls).toHaveLength(1);
      expect(stamps().length).toBeGreaterThan(0);
      clear();
      // first attempt fails (124), cache verify, npmjs fails, mirror works
      const later = scripted([124, 0, 124, 0]);
      pipeline.npmCi(dir, true, { run: later.run, log: () => {} });
      expect(installs(later.calls).map(registryOf)).toEqual([
        "",
        "https://registry.npmjs.org/",
        "https://registry.npmmirror.com/",
      ]);
      expect(stamps().length).toBeGreaterThan(0);
      clear();
      const dead = scripted([124, 0, 124, 124]);
      expect(() => pipeline.npmCi(dir, true, { run: dead.run, log: () => {} })).toThrow(
        /npm ci failed/,
      );
      expect(stamps()).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Doctor's dependencies step uses the same ladder instead of its own copy", () => {
    const attempts: string[] = [];
    const fake = {
      nodeModulesCurrent: () => false,
      npmCiAttempt: (_root: string, registry: string) => {
        attempts.push(`attempt:${registry}`);
        return { status: 124 };
      },
      npmCiFallbacks: () => {
        attempts.push("fallbacks");
        return { status: 0 };
      },
    };
    expect(doctor.dependencies({ pipeline: fake, root: "/work" }).status).toBe(0);
    expect(attempts).toEqual(["attempt:", "fallbacks"]);
    const source = fs.readFileSync(path.join(ROOT, "scripts/doctor.cjs"), "utf8");
    expect(source).not.toContain("registry.npmjs.org");
  });
});
