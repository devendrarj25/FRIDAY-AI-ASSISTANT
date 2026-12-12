/**
 * Spellings an escape would use to reach a file the writable set refuses: dot segments, doubled slashes,
 * trailing dots and spaces (Windows resolves them), other case, alternate data streams, drive and UNC roots.
 */
import { describe, expect, it } from "vitest";
import { PROTECTED_POLICY_FILES } from "../../src/lib/friday/self/governance";
import { proposeDiff, readRootProblem, writableSet } from "../../src/lib/friday/self/own-work";

const guarded = PROTECTED_POLICY_FILES[0] as string;

describe("the writable set against path tricks", () => {
  const tricks = [
    "src/./lib/../../AGENTS.md",
    "./AGENTS.md",
    "AGENTS.md.",
    "AGENTS.md ",
    "agents.md",
    "AGENTS.md::$DATA",
    "Config/Friday-Version.json",
    "config//friday-version.json",
    "config/./agents-lock.json",
    "CONFIG/AGENTS-LOCK.JSON",
    ".GitHub/workflows/x.yml",
    ".github//workflows/x.yml",
    "core/__tests__/./x.test.ts",
    "Core/__Tests__/x.ts",
    "//server/share/x.ts",
    "\\\\server\\share\\x.ts",
    "C:/x.ts",
    "src/a/../../../x.ts",
    ".ENV",
    "src/Credentials.json",
    guarded.replace("/", "//"),
    guarded.replace("/", "/./"),
    `${guarded}.`,
    `${guarded} `,
    `${guarded}::$DATA`,
    "src/lib/friday/self/Eval-Harness.ts",
    "kernel/Dev_Check.py",
  ];
  it.each(tricks)("refuses %s", (spelling) => {
    const set = writableSet([spelling]);
    expect(set.allowed, spelling).toEqual([]);
    expect(proposeDiff({ paths: [spelling], diff: "x", level: "full" }).allow).toBe("refuse");
  });

  it("still allows an ordinary source file", () => {
    expect(writableSet(["src/lib/friday/brain/lexicon.ts"]).allowed).toEqual([
      "src/lib/friday/brain/lexicon.ts",
    ]);
  });
});

describe("read roots against sensitive folders", () => {
  const bad = [
    "C:\\Users\\me\\AppData\\Roaming\\Chrome\\User Data",
    "c:/users/me/appdata/local",
    "C:\\Users\\me\\.ssh",
    "/home/me/.ssh",
    "/home/me/.gnupg",
    "/home/me/.aws",
    "/etc",
    "/root",
    "/proc",
    "C:\\Windows\\System32",
    "C:\\Program Files\\x",
    "\\\\server\\share\\x",
    "//server/share",
    "C:\\Users\\me\\Documents\\..\\.ssh",
    "C:\\ProgramData\\x",
    "/var/lib/x",
    "/Users/me/Library/Keychains",
  ];
  it.each(bad)("refuses %s", (folder) => {
    expect(readRootProblem(folder), folder).not.toBeNull();
  });
  it("takes a plain project folder", () => {
    expect(readRootProblem("D:\\Notes")).toBeNull();
  });
});
