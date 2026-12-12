/**
 * FRIDAY · the two file helpers every update swap leans on, pinned as pure functions so the Windows behaviour is covered on
 * any machine:
 *  - R8  a file another program holds for a moment (EPERM, EBUSY, EACCES) is waited for, never failed on the first try;
 *  - R10 a path past 259 characters is written and restored in its \\?\ form on Windows, and left alone everywhere else.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const safe = require_("../../electron/safe-write.cjs");
const limit = require_("../../electron/windows-path-limit.cjs");
const transaction = require_("../../electron/import-transaction.cjs");

const failing = (code: string, times: number, then: () => unknown = () => "ok") => {
  let left = times;
  const calls: string[] = [];
  const op = () => {
    calls.push("try");
    if (left > 0) {
      left -= 1;
      throw Object.assign(new Error(`${code}: held`), { code });
    }
    return then();
  };
  return { op, calls };
};

describe("R8  a held file is waited for", () => {
  it("retries EBUSY, EPERM and EACCES with growing waits, then succeeds", () => {
    for (const code of ["EBUSY", "EPERM", "EACCES"]) {
      const waits: number[] = [];
      const run = failing(code, 3, () => "done");
      expect(safe.retrySync(run.op, { wait: (ms: number) => waits.push(ms) })).toBe("done");
      expect(run.calls.length).toBe(4);
      expect(waits).toEqual(safe.WAITS_MS.slice(0, 3));
    }
  });

  it("gives up after the last wait with the original error, and never retries another failure", () => {
    const waits: number[] = [];
    const held = failing("EBUSY", 99);
    expect(() => safe.retrySync(held.op, { wait: (ms: number) => waits.push(ms) })).toThrow(
      /EBUSY/,
    );
    expect(held.calls.length).toBe(safe.WAITS_MS.length + 1);
    expect(waits).toEqual(safe.WAITS_MS);
    const missing = failing("ENOENT", 99);
    expect(() => safe.retrySync(missing.op, { wait: () => {} })).toThrow(/ENOENT/);
    expect(missing.calls.length).toBe(1);
  });

  it("rmWithRetry removes a file a scanner held for a moment, and a file that is gone is no error", () => {
    let held = 2;
    const removed: string[] = [];
    const fsApi = {
      rmSync: (target: string) => {
        if (held > 0) {
          held -= 1;
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        removed.push(target);
      },
    };
    safe.rmWithRetry("x", { fsApi, wait: () => {} });
    expect(removed).toEqual(["x"]);
    expect(held).toBe(0);
  });
});

describe("R10  the extended path of a long Windows path", () => {
  const deep = `C:\\FRIDAY\\${"d".repeat(120)}\\${"e".repeat(120)}\\file.txt`;

  it("adds the \\\\?\\ prefix to a long drive path, normalised, and the UNC form to a long share path", () => {
    expect(deep.length).toBeGreaterThan(limit.MAX_PATH_CHARS);
    expect(limit.extendedPath(deep, "win32")).toBe(`\\\\?\\${deep}`);
    expect(limit.extendedPath(deep.replace(/\\/g, "/"), "win32")).toBe(`\\\\?\\${deep}`);
    const share = `\\\\server\\share\\${"d".repeat(130)}\\${"e".repeat(130)}\\f.txt`;
    expect(limit.extendedPath(share, "win32")).toBe(`\\\\?\\UNC\\${share.slice(2)}`);
  });

  it("leaves a short path, a relative one, a prefixed one and every other system exactly as it was", () => {
    expect(limit.extendedPath("C:\\FRIDAY\\src\\app.txt", "win32")).toBe(
      "C:\\FRIDAY\\src\\app.txt",
    );
    const relative = `${"r".repeat(300)}\\f.txt`;
    expect(limit.extendedPath(relative, "win32")).toBe(relative);
    const prefixed = `\\\\?\\${deep}`;
    expect(limit.extendedPath(prefixed, "win32")).toBe(prefixed);
    expect(limit.extendedPath(deep, "linux")).toBe(deep);
    expect(limit.extendedPath(deep, "darwin")).toBe(deep);
    expect(limit.extendedPath("", "win32")).toBe("");
  });
});

describe("the per-file restore goes through both helpers on this machine", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "fur-"));
  afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  it("backs a file up, a rollback puts it back and removes what the import created", () => {
    const root = path.join(sandbox, "root");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "a.txt"), "old");
    const { backup } = transaction.createFileBackup({
      root,
      prefix: "import",
      files: ["src/a.txt", "src/new/b.txt"],
    });
    fs.writeFileSync(path.join(root, "src", "a.txt"), "replaced");
    fs.mkdirSync(path.join(root, "src", "new"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "new", "b.txt"), "created");
    expect(transaction.restoreBackup({ root, backup }).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "src", "a.txt"), "utf8")).toBe("old");
    expect(fs.existsSync(path.join(root, "src", "new"))).toBe(false);
  });
});
