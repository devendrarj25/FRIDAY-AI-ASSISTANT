/**
 * The credential store writes through safe-write (fsync, rename retry, rolling .bak) and reads its .bak when the
 * main file is torn, so a power cut or an antivirus lock never makes every saved key unusable.
 * Synthetic entries only; no real secret.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const secretBox = require("../../electron/secret-box.cjs");

describe("credential store durability", () => {
  let dir = "";
  let file = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cred-"));
    file = path.join(dir, "credentials.json");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps a rolling .bak and leaves no temp file behind", async () => {
    await secretBox.setEntry(file, "a", "one", { allowPlain: true });
    await secretBox.setEntry(file, "b", "two", { allowPlain: true });
    expect(fs.existsSync(`${file}.bak`)).toBe(true);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("a torn main file is read from the .bak instead of being called corrupt", async () => {
    await secretBox.setEntry(file, "a", "one", { allowPlain: true });
    await secretBox.setEntry(file, "b", "two", { allowPlain: true });
    fs.writeFileSync(file, '{"a":{"enc":"x'); // power cut: half a file
    expect(secretBox.readEntries(file).values.a).toBe("one");
    const saved = await secretBox.setEntry(file, "c", "three", { allowPlain: true });
    expect(saved.ok).toBe(true);
    const values = secretBox.readEntries(file).values;
    expect(values.a).toBe("one");
    expect(values.c).toBe("three");
  });

  it("a file with no good copy at all is still never overwritten", async () => {
    fs.writeFileSync(file, "{not json");
    const saved = await secretBox.setEntry(file, "a", "one", { allowPlain: true });
    expect(saved.ok).toBe(false);
    expect(saved.code).toBe("corrupt");
    expect(fs.readFileSync(file, "utf8")).toBe("{not json");
  });

  it("retries a rename an antivirus lock refused", async () => {
    const real = fs.renameSync;
    let refused = 0;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (refused < 1 && String(to) === file) {
        refused += 1;
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      }
      return real(from, to);
    });
    const saved = await secretBox.setEntry(file, "a", "one", { allowPlain: true });
    expect(saved.ok).toBe(true);
    expect(refused).toBe(1);
  });
});
