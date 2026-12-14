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
const importer = require_("../../electron/importer.cjs");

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

describe("D-F5  a source file held by another program is waited for, then named", () => {
  it("copyFileWithRetry and retrySync use the waits they are given and keep the default without them", () => {
    const given = [1, 2, 3];
    for (const code of ["EBUSY", "EPERM", "EACCES"]) {
      const waits: number[] = [];
      const calls: string[] = [];
      const fsApi = {
        copyFileSync: () => {
          calls.push("copy");
          throw Object.assign(new Error(`${code}: held`), { code });
        },
      };
      expect(() =>
        safe.copyFileWithRetry("a", "b", {
          fsApi,
          waits: given,
          wait: (ms: number) => waits.push(ms),
        }),
      ).toThrow(new RegExp(code));
      expect(calls.length).toBe(given.length + 1);
      expect(waits).toEqual(given);
    }
    const waits: number[] = [];
    const held = failing("EBUSY", 99);
    expect(() =>
      safe.retrySync(held.op, { waits: given, wait: (ms: number) => waits.push(ms) }),
    ).toThrow(/EBUSY/);
    expect(waits).toEqual(given);
    expect(safe.WAITS_MS).toEqual([15, 30, 60, 120, 240]);
  });

  it("a failure that is not a held file is never retried, whatever the waits", () => {
    let calls = 0;
    const fsApi = {
      copyFileSync: () => {
        calls += 1;
        throw Object.assign(new Error("gone"), { code: "ENOENT" });
      },
    };
    expect(() =>
      safe.copyFileWithRetry("a", "b", { fsApi, waits: [1, 2, 3], wait: () => {} }),
    ).toThrow(/gone/);
    expect(calls).toBe(1);
  });

  describe("applyImport", () => {
    const roots: string[] = [];
    afterAll(() => roots.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
    const temp = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fur-import-"));
      roots.push(dir);
      return dir;
    };
    const stage = async () => {
      const drop = path.join(temp(), "drop");
      fs.mkdirSync(path.join(drop, "hello-skill"), { recursive: true });
      fs.writeFileSync(
        path.join(drop, "hello-skill", "skill.json"),
        JSON.stringify({ id: "hello-skill", name: "Hello Skill", version: "1.0.0" }),
      );
      fs.writeFileSync(
        path.join(drop, "hello-skill", "skill.mjs"),
        "export const run = () => 1;\n",
      );
      const root = temp();
      const scan = await importer.scanImport({ root, source: drop });
      expect(scan.ok, scan.error).toBe(true);
      return { root, scan };
    };
    /** An fs whose copy of the .mjs file reports a held file `times` times (a very large number: always). */
    const heldFs = (times: number) => {
      let left = times;
      const attempts: string[] = [];
      return {
        attempts,
        fsApi: {
          copyFileSync: (from: string, to: string) => {
            if (String(to).endsWith("skill.mjs")) {
              attempts.push(to);
              if (left > 0) {
                left -= 1;
                throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
              }
            }
            fs.copyFileSync(from, to);
          },
        },
      };
    };

    it("a file held a few times is waited for with the longer source waits, and the import succeeds", async () => {
      const { root, scan } = await stage();
      const held = heldFs(3);
      const waits: number[] = [];
      const out = await importer.applyImport({
        root,
        scan,
        keepBackup: false,
        fileIo: { fsApi: held.fsApi, wait: (ms: number) => waits.push(ms) },
      });
      expect(out.ok, out.error).toBe(true);
      expect(waits).toEqual([100, 250, 500]);
      expect(importer.SOURCE_FILE_WAITS_MS).toEqual([100, 250, 500, 1000, 2000, 4000]);
      expect(
        fs.readFileSync(path.join(root, "modules/custom/hello-skill/skill.mjs"), "utf8"),
      ).toMatch(/export const run/);
    });

    it("a file that stays held rolls everything back and says which file, with the command to run again", async () => {
      const { root, scan } = await stage();
      const held = heldFs(1_000_000);
      const waits: number[] = [];
      const out = await importer.applyImport({
        root,
        scan,
        keepBackup: false,
        fileIo: { fsApi: held.fsApi, wait: (ms: number) => waits.push(ms) },
      });
      expect(out.ok).toBe(false);
      expect(out.error).toMatch(
        /^The file modules\/custom\/hello-skill\/skill\.mjs is held by another program \(often FRIDAY\.exe, an editor, or a virus scan\)\. Close it and run npm run update:root again; nothing was changed\./,
      );
      expect(out.error).not.toMatch(/Running from this folder/);
      expect(held.attempts.length).toBe(importer.SOURCE_FILE_WAITS_MS.length + 1);
      expect(waits).toEqual(importer.SOURCE_FILE_WAITS_MS);
      // skill.json was placed before the held file: the rollback removed what this import created
      expect(fs.existsSync(path.join(root, "skills/custom/hello-skill/skill.json"))).toBe(false);
      expect(fs.existsSync(path.join(root, "modules/custom/hello-skill/skill.mjs"))).toBe(false);
    });

    it("on Windows the message also lists the programs running from the folder", async () => {
      const { root, scan } = await stage();
      const out = await importer.applyImport({
        root,
        scan,
        keepBackup: false,
        fileIo: {
          fsApi: heldFs(1_000_000).fsApi,
          wait: () => {},
          platform: "win32",
          runHolders: async () => ({
            stdout: '[{"Name":"FRIDAY.exe","ProcessId":4120},{"Name":"Code.exe","ProcessId":77}]',
            status: 0,
          }),
        },
      });
      expect(out.ok).toBe(false);
      expect(out.error).toMatch(
        /nothing was changed\. Running from this folder: FRIDAY\.exe \(4120\), Code\.exe \(77\)\.$/,
      );
    });

    it("any other failure keeps the old rolled-back message and is not retried", async () => {
      const { root, scan } = await stage();
      let tries = 0;
      const fsApi = {
        copyFileSync: (from: string, to: string) => {
          if (String(to).endsWith("skill.mjs")) {
            tries += 1;
            throw Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" });
          }
          fs.copyFileSync(from, to);
        },
      };
      const out = await importer.applyImport({
        root,
        scan,
        keepBackup: false,
        fileIo: { fsApi, wait: () => {} },
      });
      expect(out.ok).toBe(false);
      expect(out.error).toMatch(/^Import failed and was rolled back: ENOSPC/);
      expect(tries).toBe(1);
      expect(fs.existsSync(path.join(root, "skills/custom/hello-skill/skill.json"))).toBe(false);
    });
  });
});

describe("D-F5  the programs running from the FRIDAY folder, read only", () => {
  it("parses one object, an array, and nothing, and keeps only plain names and numeric ids", () => {
    expect(limit.parseHolders('{"Name":"FRIDAY.exe","ProcessId":4120}')).toEqual([
      { name: "FRIDAY.exe", pid: 4120 },
    ]);
    expect(
      limit.parseHolders(
        '[{"Name":"Code.exe","ProcessId":9},{"Name":"bad;name&.exe","ProcessId":1},{"Name":"node.exe","ProcessId":"x"}]',
      ),
    ).toEqual([{ name: "Code.exe", pid: 9 }]);
    for (const text of ["", "   ", "not json", "null", "{}", "[]", undefined]) {
      expect(limit.parseHolders(text as string)).toEqual([]);
    }
  });

  it("is empty off Windows and never runs the tool there", async () => {
    let ran = 0;
    const run = async () => {
      ran += 1;
      return { stdout: '{"Name":"x.exe","ProcessId":1}', status: 0 };
    };
    expect(await limit.listFolderHolders({ root: "/home/f", platform: "linux", run })).toEqual([]);
    expect(ran).toBe(0);
  });

  it("on Windows asks PowerShell read only, passes the folder through the environment, and never throws", async () => {
    const seen: any[] = [];
    const run = async (command: string, args: string[], options: any) => {
      seen.push({ command, args, options });
      return { stdout: '[{"Name":"FRIDAY.exe","ProcessId":4120}]', status: 0 };
    };
    const root = "D:\\FRIDAY's folder";
    const found = await limit.listFolderHolders({ root, platform: "win32", run });
    expect(found).toEqual([{ name: "FRIDAY.exe", pid: 4120 }]);
    expect(seen[0].command).toMatch(/powershell/i);
    const script = seen[0].args.join(" ");
    expect(script).toMatch(/Get-CimInstance Win32_Process/);
    expect(script).not.toMatch(/Stop-Process|taskkill|Remove-|Set-|Invoke-/);
    expect(script).not.toContain("FRIDAY's folder");
    expect(seen[0].options.env.FRIDAY_HOLDER_ROOT).toBe(root);
    expect(seen[0].options.windowsHide).toBe(true);
    for (const broken of [
      async () => {
        throw new Error("spawn failed");
      },
      async () => ({ stdout: "garbage", status: 1 }),
      async () => ({ stdout: "", status: 0, error: new Error("x") }),
    ]) {
      expect(await limit.listFolderHolders({ root, platform: "win32", run: broken })).toEqual([]);
    }
    expect(await limit.listFolderHolders({ root: "", platform: "win32", run })).toEqual([]);
  });
});
