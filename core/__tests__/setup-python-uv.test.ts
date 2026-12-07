/**
 * The kernel's hash-pinned wheel install goes through uv first (parallel downloads, the same SHA-256 list) and falls back
 * to pip's methods with the same list. scripts/setup-python.cjs runs on load, so its source is pinned here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const source = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");

describe("setup-python: the pinned wheels go through uv first", () => {
  const start = source.indexOf("function hashedKernelInstall(");
  const body = source.slice(start, source.indexOf("const voiceNames", start));

  it("tries uv before any pip method, with the same pinned list", () => {
    const uv = body.indexOf("uvPinnedInstall(file, options)");
    const pip = body.indexOf('pipMethods(["--no-deps", "--require-hashes", "-r", file])');
    expect(uv).toBeGreaterThan(-1);
    expect(pip).toBeGreaterThan(uv);
  });

  it("asks uv for hashes, wheels only, no dependency drift, and many downloads at once", () => {
    expect(source).toContain(
      '"--require-hashes",\n      "--no-deps",\n      "--only-binary",\n      ":all:"',
    );
    // uv's own default (50 at once) is kept unless the owner sets a value: a forced lower number is a throttle.
    expect(source).not.toMatch(
      /UV_CONCURRENT_DOWNLOADS: String\(env\.UV_CONCURRENT_DOWNLOADS \|\| "/,
    );
    expect(source).toContain("...(env.UV_CONCURRENT_DOWNLOADS");
    expect(source).toContain("FRIDAY_PIP_ONLY");
  });

  it("says that pip takes over when uv fails, and never reports a pass without the exit code", () => {
    expect(source).toContain("pip installs the same pinned list next");
    expect(source).toMatch(/result && result\.status === 0\)\s*\{\s*console\.log\(/);
  });
});
