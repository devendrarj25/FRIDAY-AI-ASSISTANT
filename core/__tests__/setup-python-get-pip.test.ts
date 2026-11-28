/**
 * pip is bootstrapped only from the pinned get-pip.py (size and SHA-256 of the get-pip pack in
 * config/toolchain-manifest.json): the copy FRIDAY ships first, then the pinned commit and its mirror. The moving
 * hosts (bootstrap.pypa.io, the main branch) are gone, and a file that does not match is deleted and never run.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const runtime = require_(path.join(root, "scripts/python-runtime.cjs"));
const manifest = JSON.parse(
  readFileSync(path.join(root, "config/toolchain-manifest.json"), "utf8"),
);
const pack = manifest.packs.find((p: { id: string }) => p.id === "get-pip");
const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the get-pip pin", () => {
  it("is the get-pip pack of the manifest: its size, SHA-256 and the pinned URLs", () => {
    const pin = runtime.getPipPin();
    expect(pin.sha256).toBe(pack.sha256);
    expect(pin.bytes).toBe(pack.bytes);
    expect(pin.urls).toEqual([pack.url, ...pack.mirrors]);
    for (const url of pin.urls) expect(url).toContain("fa4e90301bf000c36309f3ad79c3ac720b55d6df");
  });

  it("accepts only a file with the pinned size and hash", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-gp-"));
    dirs.push(dir);
    const body = Buffer.from("print('pip')\n");
    const file = path.join(dir, "g.py");
    writeFileSync(file, body);
    const pin = {
      sha256: createHash("sha256").update(body).digest("hex"),
      bytes: body.length,
    };
    expect(runtime.isPinnedGetPip(file, pin)).toBe(true);
    expect(runtime.isPinnedGetPip(file, { ...pin, bytes: body.length + 1 })).toBe(false);
    expect(runtime.isPinnedGetPip(file, { ...pin, sha256: "0".repeat(64) })).toBe(false);
    expect(runtime.isPinnedGetPip(path.join(dir, "missing.py"), pin)).toBe(false);
  });
});

describe("setup-python bootstraps pip only from the pinned file (source)", () => {
  it("names no moving host and runs a file only after the pin check", () => {
    expect(setup).not.toContain("bootstrap.pypa.io");
    expect(setup).not.toContain("get-pip/main/");
    expect(setup).toContain("runtime.getPipPin()");
    const download = setup.slice(setup.indexOf("function downloadGetPip"));
    const body = download.slice(0, download.indexOf("\nif (!pipReady())"));
    expect(body.indexOf("isPinnedGetPip(")).toBeGreaterThan(-1);
    expect(body.indexOf("isPinnedGetPip(")).toBeLessThan(body.indexOf("run(python, [file])"));
    expect(body).toContain("rmSync(file");
    expect(setup).toContain("shippedGetPip");
  });
});

describe("no readable manifest", () => {
  it("gives an empty pin that accepts no file", () => {
    const pin = runtime.getPipPin(path.join(tmpdir(), "friday-no-such-manifest.json"));
    expect(pin.urls).toEqual([]);
    expect(runtime.isPinnedGetPip(path.join(root, "package.json"), pin)).toBe(false);
  });
});
