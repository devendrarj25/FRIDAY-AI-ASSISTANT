/**
 * When FRIDAY is installed inside its own checkout and the registry entry or
 * settings pointer is gone, the build still finds that folder as the home.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

type Attempt = { kind: string; file: string; args: string[]; decode: string };
const require_ = createRequire(import.meta.url);
const root = require_("../../scripts/friday-root.cjs") as {
  fromOwnCheckout: (project: string) => string | null;
  workspaceRegistryAttempts: (env?: Record<string, string>) => Attempt[];
  workspaceFromOutput: (attempt: Attempt, output: Buffer | string) => string | null;
  readRegistryWorkspace: (
    run: (attempt: Attempt, timeoutMs?: number) => Buffer | null,
    env?: object,
    clock?: { now?: () => number; budgetMs?: number },
  ) => string | null;
};
const appPaths = require_("../../electron/friday-paths.cjs") as typeof root;

const folders: string[] = [];
const folder = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-checkout-"));
  folders.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("own checkout as the FRIDAY home", () => {
  it("is the home when the app and its database sit in it", () => {
    const dir = folder();
    mkdirSync(path.join(dir, "App"), { recursive: true });
    mkdirSync(path.join(dir, "database"), { recursive: true });
    writeFileSync(path.join(dir, "App", "FRIDAY.exe"), "");
    writeFileSync(path.join(dir, "database", "friday.sqlite3"), "");
    expect(root.fromOwnCheckout(dir)).toBe(dir);
  });

  it("is not guessed from a plain source checkout", () => {
    const dir = folder();
    mkdirSync(path.join(dir, "database"), { recursive: true });
    writeFileSync(path.join(dir, "database", "friday.sqlite3"), "");
    expect(root.fromOwnCheckout(dir)).toBeNull();
    expect(root.fromOwnCheckout(folder())).toBeNull();
  });
});

describe("the folder the setup CMD runs in as the FRIDAY home", () => {
  const api = root as unknown as {
    workspaceRootOrDev: (o: { platform: string; project: string; record: boolean }) => {
      root: string;
      development: boolean;
      fromCheckout?: boolean;
    };
    isUsableHome: (project: string) => boolean;
    printable: (value: string) => string;
  };
  const saved = { a: process.env["FRIDAY_WORKSPACE_ROOT"], b: process.env["APPDATA"] };
  beforeEach(() => {
    // No recorded folder: an empty settings location, so the answer does not depend on this machine.
    process.env["APPDATA"] = folder();
  });
  afterEach(() => {
    if (saved.a === undefined) delete process.env["FRIDAY_WORKSPACE_ROOT"];
    else process.env["FRIDAY_WORKSPACE_ROOT"] = saved.a;
    if (saved.b === undefined) delete process.env["APPDATA"];
    else process.env["APPDATA"] = saved.b;
  });

  it("is the home on Windows whatever the folder is called, when no other folder was chosen", () => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    const dir = path.join(folder(), "any name at all");
    mkdirSync(dir);
    const picked = api.workspaceRootOrDev({ platform: "win32", project: dir, record: false });
    expect(picked.root).toBe(dir);
    expect(picked.development).toBe(false);
    expect(picked.fromCheckout).toBe(true);
    expect((picked as { source?: string }).source).toBe("cmd-folder");
    expect((picked as { note?: string }).note).toBeUndefined();
  });

  it("keeps the development folder off Windows", () => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    const dir = folder();
    const picked = api.workspaceRootOrDev({ platform: "linux", project: dir, record: false });
    expect(picked.development).toBe(true);
    expect(picked.root).toBe(path.join(dir, ".friday-dev"));
    expect((picked as { source?: string }).source).toBe("dev");
  });

  it("an explicit folder always wins over the checkout", () => {
    const other = folder();
    process.env["FRIDAY_WORKSPACE_ROOT"] = other;
    const picked = api.workspaceRootOrDev({ platform: "win32", project: folder(), record: false });
    expect(picked.root).toBe(path.resolve(other));
    expect(picked.fromCheckout).toBeUndefined();
    expect((picked as { source?: string }).source).toBe("env");
    expect((picked as { note?: string }).note).toBeUndefined();
  });

  it("a settings pointer to another folder is kept, named in one note, and never switched", () => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    const chosen = folder();
    const appData = process.env["APPDATA"] as string;
    mkdirSync(path.join(appData, "FRIDAY"), { recursive: true });
    writeFileSync(
      path.join(appData, "FRIDAY", "friday-settings.json"),
      JSON.stringify({ workspaceRoot: chosen }),
    );
    const cmd = folder();
    const picked = api.workspaceRootOrDev({ platform: "win32", project: cmd, record: false }) as {
      root: string;
      source: string;
      note?: string;
      development: boolean;
    };
    expect(picked.root).toBe(chosen);
    expect(picked.source).toBe("settings");
    expect(picked.development).toBe(false);
    expect(picked.note).toContain(`the build uses ${chosen} (settings)`);
    expect(picked.note).toContain(`the folder where CMD was opened is ${cmd}`);
    expect(picked.note).toContain(`FRIDAY_WORKSPACE_ROOT="${cmd}"`);
    // the same folder as the CMD folder needs no note
    const same = api.workspaceRootOrDev({
      platform: "win32",
      project: chosen,
      record: false,
    }) as unknown as {
      note?: string;
      source: string;
    };
    expect(same.source).toBe("settings");
    expect(same.note).toBeUndefined();
  });

  it("strips control and escape characters from the printed note and quotes the suggested path", () => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    const appData = process.env["APPDATA"] as string;
    const esc = String.fromCharCode(27);
    expect(api.printable(`a${esc}[31mb\u0000c\u007fd\u0085e\nf`)).toBe("a[31mbcdef");
    const chosen = folder();
    mkdirSync(path.join(appData, "FRIDAY"), { recursive: true });
    writeFileSync(
      path.join(appData, "FRIDAY", "friday-settings.json"),
      JSON.stringify({ workspaceRoot: chosen }),
    );
    const cmd = path.join(folder(), `my folder${esc}[2J`);
    mkdirSync(cmd, { recursive: true });
    const picked = api.workspaceRootOrDev({ platform: "win32", project: cmd, record: false }) as {
      note?: string;
    };
    expect(picked.note).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(picked.note).toContain(`FRIDAY_WORKSPACE_ROOT="${cmd.replace(esc, "")}" and start`);
    // the console line of init-runtime prints through the same filter
    expect(
      readFileSync(path.resolve(import.meta.dirname, "../../scripts/init-runtime.cjs"), "utf8"),
    ).toContain("fridayRoot.printable(picked.note)");
  });

  it("findWorkspaceRoot keeps returning the bare root, and findWorkspaceChoice adds the source", () => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    const lib = root as unknown as {
      findWorkspaceRoot: () => string | null;
      findWorkspaceChoice: () => { root: string; source: string } | null;
    };
    expect(lib.findWorkspaceRoot()).toBeNull();
    expect(lib.findWorkspaceChoice()).toBeNull();
    const other = folder();
    process.env["FRIDAY_WORKSPACE_ROOT"] = other;
    expect(lib.findWorkspaceRoot()).toBe(path.resolve(other));
    expect(lib.findWorkspaceChoice()).toEqual({ root: path.resolve(other), source: "env" });
  });

  it("the development folder fallback records a best-effort notice, never on a hosted runner", () => {
    const src = readFileSync(path.resolve(__dirname, "../../scripts/friday-root.cjs"), "utf8");
    const fn = src.slice(src.indexOf("function recordDevFolderNotice"));
    expect(fn).toContain("other:friday-dev-folder");
    expect(fn).toMatch(/process\.env\.CI \|\| process\.env\.GITHUB_ACTIONS/);
    expect(fn).toMatch(/catch \{/);
  });

  it("exports a sameFolder that ignores case and trailing separators on Windows only", () => {
    const same = (root as unknown as { sameFolder: (a: string, b: string, p?: string) => boolean })
      .sameFolder;
    expect(same("C:\\friday", "C:\\FRIDAY\\", "win32")).toBe(true);
    expect(same("/tmp/a", "/tmp/A", "linux")).toBe(false);
  });

  it("a later run that no longer uses the development folder clears its notice", () => {
    const notices = createRequire(import.meta.url)("../../scripts/setup-notices.cjs") as {
      recordNotice: (e: object, o: object) => string;
      readNotices: (root: string) => Array<{ id: string }>;
    };
    const project = folder();
    const dev = path.join(project, ".friday-dev");
    notices.recordNotice(
      { id: "other:friday-dev-folder", kind: "other", label: "FRIDAY folder", reason: "dev" },
      { root: dev, print: false },
    );
    expect(notices.readNotices(dev).map((n) => n.id)).toContain("other:friday-dev-folder");
    const savedCi = { ci: process.env["CI"], gh: process.env["GITHUB_ACTIONS"] };
    delete process.env["CI"];
    delete process.env["GITHUB_ACTIONS"];
    process.env["FRIDAY_WORKSPACE_ROOT"] = folder();
    try {
      api.workspaceRootOrDev({ platform: "linux", project, record: true });
    } finally {
      if (savedCi.ci !== undefined) process.env["CI"] = savedCi.ci;
      if (savedCi.gh !== undefined) process.env["GITHUB_ACTIONS"] = savedCi.gh;
    }
    expect(notices.readNotices(dev).map((n) => n.id)).not.toContain("other:friday-dev-folder");
  });

  it("never treats program files, node_modules, a test sandbox or an unwritable folder as a home", () => {
    expect(api.isUsableHome("C:\\Program Files\\FRIDAY")).toBe(false);
    expect(api.isUsableHome("C:\\Program Files (x86)\\FRIDAY")).toBe(false);
    expect(api.isUsableHome("C:\\Windows\\System32")).toBe(false);
    expect(api.isUsableHome("D:\\work\\app\\node_modules\\friday")).toBe(false);
    expect(api.isUsableHome("C:\\Users\\a\\AppData\\Local\\Temp\\friday-readiness-abc123")).toBe(
      false,
    );
    expect(api.isUsableHome(path.join(folder(), "does-not-exist"))).toBe(false);
    expect(api.isUsableHome(folder())).toBe(true);
  });

  it("leaves no registry pointer behind on a hosted runner", () => {
    const src = readFileSync(path.resolve(__dirname, "../../scripts/friday-root.cjs"), "utf8");
    const fn = src.slice(
      src.indexOf("function recordWorkspaceRoot"),
      src.indexOf("function workspaceRootOrDev"),
    );
    expect(fn).toMatch(/process\.env\.CI \|\| process\.env\.GITHUB_ACTIONS/);
    expect(fn.indexOf("GITHUB_ACTIONS")).toBeLessThan(fn.indexOf("spawnSync"));
  });
});

describe("the registry pointer keeps a non-ASCII user name", () => {
  const HINDI = "C:\\Users\\\u0926\u0947\u0935\\FRIDAY";
  const regText = (value: string) =>
    `\r\nHKEY_CURRENT_USER\\Software\\FRIDAY\r\n    WorkspacePath    REG_SZ    ${value}\r\n\r\n`;
  const kinds = (list: Attempt[]) => list.map((attempt) => attempt.kind);

  it("reads the UTF-8 bytes of a Hindi folder from the UTF-8 console attempt", () => {
    const seen: string[] = [];
    const found = root.readRegistryWorkspace((attempt) => {
      seen.push(attempt.kind);
      return attempt.kind === "utf8-console" ? Buffer.from(regText(HINDI), "utf8") : null;
    });
    expect(found).toBe(HINDI);
    expect(seen).toEqual(["utf8-console"]);
  });

  it("falls to the Base64 PowerShell read when reg.exe printed OEM-garbled text", () => {
    const garbled = Buffer.from(regText("C:\\Users\\??\\FRIDAY"), "utf8");
    const replaced = Buffer.from(regText("C:\\Users\\\uFFFD\uFFFD\\FRIDAY"), "utf8");
    for (const first of [garbled, replaced]) {
      const found = root.readRegistryWorkspace((attempt) => {
        if (attempt.kind === "utf8-console") return first;
        if (attempt.kind === "powershell")
          return Buffer.from(Buffer.from(HINDI, "utf8").toString("base64") + "\r\n");
        return null;
      });
      expect(found).toBe(HINDI);
    }
  });

  it("still returns the plain read when it is all that works, and null when nothing reads", () => {
    const plain = regText("D:\\FRIDAY");
    expect(
      root.readRegistryWorkspace((attempt) =>
        attempt.kind === "plain" ? Buffer.from(plain) : null,
      ),
    ).toBe("D:\\FRIDAY");
    expect(root.readRegistryWorkspace(() => null)).toBeNull();
    expect(
      root.readRegistryWorkspace(() => {
        throw new Error("spawn failed");
      }),
    ).toBeNull();
  });

  it("builds the UTF-8 console command so cmd keeps its quotes and Base64 stays ASCII", () => {
    const list = root.workspaceRegistryAttempts({ ComSpec: "C:\\Windows\\System32\\cmd.exe" });
    expect(kinds(list)).toEqual(["utf8-console", "powershell", "plain"]);
    expect(list[0]?.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(list[0]?.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(list[0]?.args[3]).toBe(
      "chcp 65001>nul & reg query HKCU\\Software\\FRIDAY /v WorkspacePath",
    );
    expect(list[1]?.args.join(" ")).toContain("ToBase64String");
    expect(list[2]?.args).toEqual(["query", "HKCU\\Software\\FRIDAY", "/v", "WorkspacePath"]);
  });

  it("is the same list and the same parsing in the app copy and in the script copy", () => {
    const env = { ComSpec: "cmd.exe" };
    expect(appPaths.workspaceRegistryAttempts(env)).toEqual(root.workspaceRegistryAttempts(env));
    const samples = [
      Buffer.from(regText(HINDI)),
      Buffer.from("\uFEFF" + regText("D:\\FRIDAY")),
      Buffer.from(Buffer.from(HINDI).toString("base64")),
      Buffer.from("not a registry answer"),
    ];
    for (const attempt of root.workspaceRegistryAttempts(env)) {
      for (const sample of samples) {
        expect(appPaths.workspaceFromOutput(attempt, sample)).toBe(
          root.workspaceFromOutput(attempt, sample),
        );
      }
    }
  });

  it("shares one 5 s deadline: a hung read leaves later reads only the time that is left", () => {
    let clock = 0;
    const given: number[] = [];
    const found = root.readRegistryWorkspace(
      (attempt, timeoutMs = 0) => {
        given.push(timeoutMs);
        if (attempt.kind === "utf8-console") {
          clock += timeoutMs; // hangs until its whole allowance is gone
          return null;
        }
        if (attempt.kind === "powershell") {
          clock += 1000;
          return Buffer.from(Buffer.from(HINDI, "utf8").toString("base64"));
        }
        return null;
      },
      {},
      { now: () => clock },
    );
    expect(found).toBeNull();
    // The first read used the whole budget, so no further read starts.
    expect(given).toEqual([5000]);
  });

  it("falls through at once on a missing value and never exceeds the total budget", () => {
    let clock = 0;
    const given: number[] = [];
    const total = () => clock;
    const found = root.readRegistryWorkspace(
      (attempt, timeoutMs = 0) => {
        given.push(timeoutMs);
        if (attempt.kind === "plain") return Buffer.from(regText("D:\\FRIDAY"));
        clock += attempt.kind === "utf8-console" ? 10 : 1500;
        return null;
      },
      {},
      { now: () => clock },
    );
    expect(found).toBe("D:\\FRIDAY");
    expect(given).toEqual([5000, 4990, 3490]);
    expect(total()).toBeLessThanOrEqual(5000);
    let spent = 0;
    root.readRegistryWorkspace(
      (_attempt, timeoutMs = 0) => {
        spent += timeoutMs;
        clock += timeoutMs;
        return null;
      },
      {},
      { now: () => clock },
    );
    expect(spent).toBeLessThanOrEqual(5000);
  });
});
