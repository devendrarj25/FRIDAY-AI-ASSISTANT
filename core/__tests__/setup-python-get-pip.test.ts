/**
 * pip is bootstrapped only from the pinned get-pip.py (size and SHA-256 of the get-pip pack in
 * the toolchain record the build resolved): the copy FRIDAY ships first, then the commit the resolver named. The
 * manifest holds no size, SHA-256 or address of it. The moving hosts (bootstrap.pypa.io, the main branch) are gone, and
 * a file that does not match is deleted and never run.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const RECORD = {
    version: "26.0",
    sha256: "ab".repeat(32),
    bytes: 2_220_000,
    url: `https://raw.githubusercontent.com/pypa/get-pip/${"c0".repeat(20)}/public/get-pip.py`,
    digestSource: "first-seen",
  };

  /** A data root whose toolchain record (`cache/toolchain-packs.json`) names the get-pip pack the build resolved. */
  const rootWithRecord = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-gp-root-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, "cache"), { recursive: true });
    writeFileSync(
      path.join(dir, "cache", "toolchain-packs.json"),
      JSON.stringify({ schema: 1, packs: { "get-pip": RECORD } }),
    );
    return dir;
  };

  it("the manifest names the pack and its source row, and holds no size, SHA-256 or address", () => {
    expect(pack.sourceRow).toBe("FRIDAY pip bootstrap");
    for (const key of ["sha256", "bytes", "url", "mirrors", "version"])
      expect(pack, key).not.toHaveProperty(key);
    expect(JSON.stringify(pack)).not.toMatch(/[0-9a-f]{40}/);
  });

  it("is the get-pip pack the build resolved: its size, SHA-256 and address, read from the record", () => {
    const saved = process.env["FRIDAY_ROOT"];
    process.env["FRIDAY_ROOT"] = rootWithRecord();
    try {
      const pin = runtime.getPipPin();
      expect(pin.sha256).toBe(RECORD.sha256);
      expect(pin.bytes).toBe(RECORD.bytes);
      expect(pin.urls).toEqual([RECORD.url]);
      for (const url of pin.urls) expect(url).toContain("c0".repeat(20));
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = saved;
    }
  });

  it("with nothing resolved yet the pin is empty and accepts no file", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "friday-gp-empty-"));
    dirs.push(empty);
    const saved = process.env["FRIDAY_ROOT"];
    process.env["FRIDAY_ROOT"] = empty;
    try {
      const pin = runtime.getPipPin();
      expect(pin.sha256).not.toMatch(/^[0-9a-f]{64}$/);
      expect(runtime.isPinnedGetPip(path.join(root, "package.json"), pin)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = saved;
    }
  });

  it("unresolved: an empty pin with a reason, never the string undefined or an address list holding one", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "friday-gp-none-"));
    dirs.push(empty);
    const pin = runtime.getPipPin({ root: empty });
    expect(pin).toMatchObject({ sha256: "", bytes: -1, urls: [], shipped: [] });
    expect(String(pin.reason).length).toBeGreaterThan(10);
    expect(JSON.stringify(pin)).not.toContain("undefined");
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

describe("an unresolved get-pip pack is said, not skipped (source)", () => {
  it("logs the reason once, before the methods that need no download, and only when no address was resolved", () => {
    const at = setup.indexOf("if (!getPipPin.urls.length && getPipPin.reason)");
    expect(at).toBeGreaterThan(-1);
    expect(setup.slice(at, at + 160)).toContain("getPipPin.reason");
    expect(at).toBeGreaterThan(setup.indexOf("if (!pipReady()) {"));
    expect(at).toBeLessThan(setup.indexOf("ensurepip (bundled with CPython)"));
  });
});

describe("no readable manifest", () => {
  it("gives an empty pin that accepts no file", () => {
    const pin = runtime.getPipPin(path.join(tmpdir(), "friday-no-such-manifest.json"));
    expect(pin.urls).toEqual([]);
    expect(runtime.isPinnedGetPip(path.join(root, "package.json"), pin)).toBe(false);
  });
});
