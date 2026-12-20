/**
 * Setup records the kernel requirements it just installed in the stamp the app's after-update sync reads
 * (electron/kernel-deps.cjs), so the app never runs its plain `pip install -r` over a list setup already installed: that
 * pip puts the CPU onnxruntime wheel over a GPU build (faster-whisper lists `onnxruntime`), and the next setup then
 * restores the GPU build (hundreds of MB) and its plan counts it as missing. Temp folders only, no pip, no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const setup = fs.readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
const kernelDeps = require_(path.join(root, "electron/kernel-deps.cjs"));

const fn = (signature: string) => {
  const start = setup.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return setup.slice(start, setup.indexOf("\n}\n", start) + 3);
};

const temps: string[] = [];
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});
const temp = () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "friday-kernel-stamp-"));
  temps.push(dir);
  return dir;
};

/** recordKernelDepsStamp with the script's own globals stood in. */
const recorder = (dataRoot: string, req: string) =>
  new Function(
    "require",
    "fs",
    "path",
    "noticeRoot",
    "req",
    "python",
    `${fn("function recordKernelDepsStamp(")}\nreturn recordKernelDepsStamp;`,
  )(
    // The script's own require: `../electron/kernel-deps.cjs` resolves from scripts/, as it does in setup.
    createRequire(path.join(root, "scripts", "setup-python.cjs")),
    fs,
    path,
    () => dataRoot,
    req,
    "/venv/python",
  ) as (deps?: Record<string, unknown>) => boolean;

describe("setup-python: the app's kernel package sync finds the list setup installed", () => {
  it("writes the stamp the app reads, so status() says current and no pip runs at app start", () => {
    const data = temp();
    const req = path.join(temp(), "requirements.txt");
    fs.writeFileSync(req, "# kernel\nfastapi>=0.1\nfaster-whisper>=1.2.1  # listens\n");
    expect(kernelDeps.status({ root: data, file: req }).needed).toBe(true);
    expect(recorder(data, req)({ now: 1000 })).toBe(true);
    const stamp = JSON.parse(fs.readFileSync(path.join(data, kernelDeps.STAMP), "utf8"));
    expect(stamp).toEqual({
      hash: kernelDeps.hashRequirements(req),
      at: 1000,
      python: "/venv/python",
    });
    expect(kernelDeps.status({ root: data, file: req })).toMatchObject({
      needed: false,
      reason: "current",
    });
    // A later change of the list is still synced by the app (only the list setup installed is recorded).
    fs.appendFileSync(req, "newpackage>=1\n");
    expect(kernelDeps.status({ root: data, file: req }).needed).toBe(true);
  });

  it("replaces an older stamp and a remembered failure, and touches nothing else in the data root", () => {
    const data = temp();
    const req = path.join(temp(), "requirements.txt");
    fs.writeFileSync(req, "fastapi>=0.1\n");
    fs.mkdirSync(path.join(data, "updates"), { recursive: true });
    fs.writeFileSync(path.join(data, "updates", "keep.txt"), "user data");
    fs.writeFileSync(
      path.join(data, kernelDeps.STAMP),
      JSON.stringify({ hash: "old", failed: { hash: "x", at: 1, error: "e" } }),
    );
    expect(recorder(data, req)({ now: 5 })).toBe(true);
    const stamp = JSON.parse(fs.readFileSync(path.join(data, kernelDeps.STAMP), "utf8"));
    expect(stamp.hash).toBe(kernelDeps.hashRequirements(req));
    expect(stamp.failed).toBeUndefined();
    expect(fs.readFileSync(path.join(data, "updates", "keep.txt"), "utf8")).toBe("user data");
  });

  it("with no FRIDAY data root, or a stamp that cannot be written, nothing is written and nothing throws", () => {
    const req = path.join(temp(), "requirements.txt");
    fs.writeFileSync(req, "fastapi>=0.1\n");
    expect(recorder("", req)()).toBe(false);
    const broken = {
      mkdirSync: () => {
        throw new Error("read-only");
      },
      writeFileSync: () => {
        throw new Error("read-only");
      },
    };
    expect(recorder(temp(), req)({ fs: broken })).toBe(false);
  });

  it("runs only after the whole kernel list was installed or already met, never after the startup-only fallback", () => {
    const first = setup.indexOf('let installed = installWithMethods(["-r", req], {');
    const flag = setup.indexOf("const kernelListInstalled = installed;");
    const fallback = setup.indexOf("retrying startup packages only");
    const call = setup.indexOf("if (kernelListInstalled) recordKernelDepsStamp();");
    const importsVerified = setup.indexOf('log("verifying imports ...");');
    expect(first).toBeGreaterThan(-1);
    expect(flag).toBeGreaterThan(first);
    expect(flag).toBeLessThan(fallback);
    // Recorded once the core imports and SQLite were verified.
    expect(call).toBeGreaterThan(importsVerified);
  });

  it("a runtimes phase that is still verified (the whole list met) records it too, so a build right after setup leaves no stale stamp", () => {
    const reuse = setup.indexOf("if (stillVerified.reuse) {");
    const reuseEnd = setup.indexOf("finishRun();", reuse);
    const block = setup.slice(reuse, reuseEnd);
    expect(reuse).toBeGreaterThan(-1);
    expect(block).toContain("recordKernelDepsStamp();");
    // The reuse needs every kernel requirement met and the core imports (runtimesVerdict `present`).
    expect(setup).toMatch(/present: kernelOk && state\.satisfied > 0 && state\.missing === 0/);
  });

  it("loads the app's kernel-deps module the way the installed app lays it out (electron/ inside app.asar)", () => {
    const body = fn("function recordKernelDepsStamp(");
    expect(body).toContain('require("./electron-module.cjs").load("kernel-deps.cjs")');
    expect(body).not.toContain('require("../electron/kernel-deps.cjs")');
  });
});
