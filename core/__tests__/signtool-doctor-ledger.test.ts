/**
 * The Windows SDK signtool row and the ledger records Doctor reads: the newest SDK package is read from winget's listing
 * at run time, installed only when a signing certificate is configured and signtool is missing or older, and recorded once;
 * Doctor and the environment check read a record of the same run at its recorded path and version and start nothing again.
 * All probes are injected; no Windows, no winget, no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const signing = require_("../../scripts/ensure-signtool.cjs");
const book = require_("../../scripts/doctor-ledger.cjs");
const ledger = require_("../../scripts/setup-ledger.cjs");

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-sign-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LISTING = `Name                                  Id                                   Version        Source
------------------------------------------------------------------------------------------------
Windows Software Development Kit 10.0.9600  Microsoft.WindowsSDK.10.0.9600    10.0.9600.1    winget
Windows Software Development Kit 10.0.22621 Microsoft.WindowsSDK.10.0.22621   10.0.22621.2   winget
Windows Software Development Kit 10.0.26100 Microsoft.WindowsSDK.10.0.26100   10.0.26100.7   winget
`;

function sdk(base: string, version: string) {
  const dir = path.join(base, "Windows Kits", "10", "bin", version, "x64");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "signtool.exe"), "x");
}

describe("the newest Windows SDK from winget's listing", () => {
  it("orders package ids by number, not text", () => {
    const ids = signing.parseSdkIds(LISTING).map((e: { id: string }) => e.id);
    expect(ids[0]).toBe("Microsoft.WindowsSDK.10.0.26100");
    expect(ids).toHaveLength(3);
    expect(signing.parseSdkIds("nothing here")).toEqual([]);
  });

  it("decides reuse, update and install by value", () => {
    const newest = { id: "x", version: "10.0.26100" };
    expect(signing.decide(null, newest)).toBe("install");
    expect(signing.decide({ version: "10.0.22621.0" }, newest)).toBe("update");
    expect(signing.decide({ version: "10.0.26100.0" }, newest)).toBe("reuse");
    expect(signing.decide({ version: "10.0.26100.0" }, null)).toBe("reuse");
  });
});

describe("ensureSigntool", () => {
  const withCert = (env: Record<string, string>) => ({ ...env, CSC_LINK: "cert.pfx" });

  it("installs nothing without a signing certificate", () => {
    const base = temp();
    let asked = 0;
    const out = signing.ensureSigntool({
      platform: "win32",
      env: { "ProgramFiles(x86)": base, ProgramFiles: base },
      capture: () => {
        asked += 1;
        return LISTING;
      },
      install: () => {
        throw new Error("must not install");
      },
      log: () => {},
    });
    expect(asked).toBe(0);
    expect(out).toMatchObject({ applies: true, ok: true, action: "none" });
  });

  it("reuses a current SDK silently and records it once; the same run does not ask winget again", () => {
    const base = temp();
    const root = temp();
    sdk(base, "10.0.26100.0");
    const env = withCert({ "ProgramFiles(x86)": base, ProgramFiles: base, FRIDAY_RUN_ID: "r1" });
    const lines: string[] = [];
    let asked = 0;
    const deps = {
      platform: "win32",
      env,
      root,
      capture: () => {
        asked += 1;
        return LISTING;
      },
      install: () => {
        throw new Error("must not install");
      },
      log: (l: string) => lines.push(l),
    };
    const first = signing.ensureSigntool(deps);
    expect(first).toMatchObject({ ok: true, action: "reuse", version: "10.0.26100.0" });
    const again = signing.ensureSigntool(deps);
    expect(again).toMatchObject({ ok: true, action: "reuse" });
    expect(asked).toBe(1);
    expect(lines).toEqual([]);
    const seen = book.vouched([signing.LEDGER_ID], { root, env });
    expect(seen).toMatchObject({ version: "10.0.26100.0", action: "reuse", newest: "10.0.26100" });
  });

  it("updates an older SDK with the newest package id and records the result", () => {
    const base = temp();
    const root = temp();
    sdk(base, "10.0.9600.0");
    const env = withCert({ "ProgramFiles(x86)": base, ProgramFiles: base, FRIDAY_RUN_ID: "r2" });
    const installed: string[] = [];
    const out = signing.ensureSigntool({
      platform: "win32",
      env,
      root,
      capture: () => LISTING,
      install: (id: string) => {
        installed.push(id);
        sdk(base, "10.0.26100.0");
        return { ok: true };
      },
      log: () => {},
    });
    expect(installed).toEqual(["Microsoft.WindowsSDK.10.0.26100"]);
    expect(out).toMatchObject({ ok: true, action: "update", version: "10.0.26100.0" });
  });

  it("keeps an installed SDK and says so when winget gives no listing; fails truthfully with none", () => {
    const base = temp();
    sdk(base, "10.0.22621.0");
    const env = withCert({ "ProgramFiles(x86)": base, ProgramFiles: base });
    const lines: string[] = [];
    const kept = signing.ensureSigntool({
      platform: "win32",
      env,
      root: temp(),
      capture: () => "",
      log: (l: string) => lines.push(l),
    });
    expect(kept).toMatchObject({ ok: true, action: "reuse", version: "10.0.22621.0" });
    expect(lines[0]).toMatch(
      /signtool 10\.0\.22621\.0 in use; the newest Windows SDK was not read/,
    );
    const none = signing.ensureSigntool({
      platform: "win32",
      env: withCert({ "ProgramFiles(x86)": temp(), ProgramFiles: temp() }),
      root: temp(),
      capture: () => "",
      log: () => {},
    });
    expect(none.ok).toBe(false);
  });

  it("does nothing off Windows", () => {
    expect(signing.ensureSigntool({ platform: "linux" })).toMatchObject({ applies: false });
  });
});

describe("what Doctor reads from the ledger", () => {
  it("vouches for a verified item of this run at its recorded path, and for nothing else", () => {
    const root = temp();
    const file = path.join(root, "electron.exe");
    writeFileSync(file, "bin");
    const record = (runId: string) => {
      ledger.setItem(
        "electron-binary",
        {
          state: "verified",
          stage: "node-deps",
          kind: "tool",
          version: "45.6.1",
          action: "reuse",
          newest: "45.6.1",
          checkedAt: new Date(1700000000000).toISOString(),
          runId,
        },
        { root },
      );
      ledger.recordInventory(
        "electron-binary",
        { kind: "tool", version: "45.6.1", path: file, home: "" },
        { root },
      );
    };
    record("run-a");
    const env = { FRIDAY_RUN_ID: "run-a" };
    expect(book.vouched(["electron-binary"], { root, env })).toMatchObject({
      version: "45.6.1",
      path: file,
      action: "reuse",
    });
    // another run, no run id, a changed file and a missing file are each not vouched for
    expect(book.vouched(["electron-binary"], { root, env: { FRIDAY_RUN_ID: "run-b" } })).toBeNull();
    expect(book.vouched(["electron-binary"], { root, env: {} })).toBeNull();
    expect(book.vouched(["nsis-tools"], { root, env })).toBeNull();
    utimesSync(file, new Date(), new Date(Date.now() + 60000));
    expect(book.vouched(["electron-binary"], { root, env })).toBeNull();
    rmSync(file);
    expect(book.vouched(["electron-binary"], { root, env })).toBeNull();
  });
});
