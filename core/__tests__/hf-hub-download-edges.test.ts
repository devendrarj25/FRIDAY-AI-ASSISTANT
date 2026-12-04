/**
 * electron/hf-hub-download.cjs edges: a client part file stamped in the future (the clock was set back) is not
 * progress for ever, and the client's cache folder (its `.incomplete` parts and the Xet chunk cache, gigabytes) is
 * removed once FRIDAY's own downloader has finished the files the client gave up on. Fake client only: no Python.
 */
import { afterEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const hub = require_("../../electron/hf-hub-download.cjs");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A client that writes nothing and runs until it is stopped. */
const silentClient = () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    pid: undefined,
    kill: () => setTimeout(() => child.emit("close", 1), 0),
  });
  return child;
};

describe("the client watchdog", () => {
  it("stops a client whose only sign of life is a part file stamped in the future (A4-11)", async () => {
    const dest = mkdtempSync(path.join(tmpdir(), "friday-hub-future-"));
    dirs.push(dest);
    const partDir = path.join(dest, ".cache", "huggingface", "download");
    mkdirSync(partDir, { recursive: true });
    const part = path.join(partDir, "model.bin.abc123.incomplete");
    writeFileSync(part, "");
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000);
    utimesSync(part, future, future);
    const outcome = await Promise.race([
      hub.download({
        repo: "org/repo",
        dest,
        files: [{ name: "model.bin", size: 5, sha256: "" }],
        python: "python",
        stallMs: 300,
        startMs: 300,
        pollMs: 20,
        spawnImpl: () => silentClient(),
      }),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 4000)),
    ]);
    expect(outcome).toMatchObject({ ok: false });
  });
});

describe("the client cache", () => {
  it("is removed whole by discardCache, and an unrelated .cache entry stays (A4-10)", () => {
    const dest = mkdtempSync(path.join(tmpdir(), "friday-hub-cache-"));
    dirs.push(dest);
    const xet = path.join(dest, ".cache", "huggingface", "xet", "chunk");
    mkdirSync(xet, { recursive: true });
    writeFileSync(path.join(xet, "c1"), "x");
    mkdirSync(path.join(dest, ".cache", "friday-release"), { recursive: true });
    hub.discardCache(dest);
    expect(existsSync(path.join(dest, ".cache", "huggingface"))).toBe(false);
    expect(existsSync(path.join(dest, ".cache", "friday-release"))).toBe(true);
    rmSync(path.join(dest, ".cache", "friday-release"), { recursive: true });
    hub.discardCache(dest);
    expect(existsSync(path.join(dest, ".cache"))).toBe(false);
  });

  it("is discarded by the model downloader once its own engine finished the files", () => {
    const source = readFileSync(
      path.join(__dirname, "..", "..", "electron", "model-download.cjs"),
      "utf8",
    );
    const own = source.slice(source.indexOf('if (engine === "own")'));
    const after = own.slice(own.indexOf("const sizes = await"), own.indexOf("if (pin)"));
    expect(after).toMatch(/hub\.discardCache\(dest\)/);
  });
});
