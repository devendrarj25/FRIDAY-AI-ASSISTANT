/**
 * When FRIDAY is installed inside its own checkout and the registry entry or
 * settings pointer is gone, the build still finds that folder as the home.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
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

// electron-builder's per-user install location key is Software\<APP_GUID>: the v5 UUID of the appId in
// electron-builder's own namespace (NsisTarget.js). The constant in scripts/friday-root.cjs must equal it.
const { UUID } = require_("builder-util-runtime") as {
  UUID: { parse(value: string): unknown; v5(name: string, namespace: unknown): string };
};
const appGuid = String(
  UUID.v5("dev.friday.desk", UUID.parse("50e065bc-3134-11e6-9bab-38c9862bdaf3")),
);

const folders: string[] = [];
const folder = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-checkout-"));
  folders.push(dir);
  return dir;
};
const withData = (dir: string) => {
  mkdirSync(path.join(dir, "memory"), { recursive: true });
  writeFileSync(path.join(dir, "memory", "m.json"), "{}");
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

  it("with FRIDAY_USE_CMD_FOLDER=0 a settings pointer to another folder is kept, named in one note, and never switched", () => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    process.env["FRIDAY_USE_CMD_FOLDER"] = "0";
    onTestFinished(() => {
      delete process.env["FRIDAY_USE_CMD_FOLDER"];
    });
    const chosen = withData(folder());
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
    expect(picked.note).not.toContain("FRIDAY_USE_CMD_FOLDER=1");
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
    delete process.env["FRIDAY_USE_CMD_FOLDER"];
    const appData = process.env["APPDATA"] as string;
    const esc = String.fromCharCode(27);
    expect(api.printable(`a${esc}[31mb\u0000c\u007fd\u0085e\nf`)).toBe("a[31mbcdef");
    const chosen = withData(
      path.join(folder(), process.platform === "win32" ? "old folder" : `old folder${esc}[2J`),
    );
    mkdirSync(path.join(appData, "FRIDAY"), { recursive: true });
    writeFileSync(
      path.join(appData, "FRIDAY", "friday-settings.json"),
      JSON.stringify({ workspaceRoot: chosen }),
    );
    // Windows cannot create a folder whose name holds a control character: there the stripping is covered by the
    // printable() assertion above, and this folder only proves the quoting of the suggested path.
    const cmd = folder();
    const picked = api.workspaceRootOrDev({ platform: "win32", project: cmd, record: false }) as {
      note?: string;
    };
    expect(picked.note).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(picked.note).toContain(`FRIDAY_WORKSPACE_ROOT="${chosen.replace(esc, "")}"`);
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

  it("judges a CMD folder by its place and never by its name", () => {
    const saved = {
      pf: process.env["ProgramFiles"],
      sr: process.env["SystemRoot"],
    };
    process.env["ProgramFiles"] = "C:\\Program Files";
    process.env["SystemRoot"] = "C:\\Windows";
    try {
      const ok = [
        "FRIDAY",
        "FRIDAY-AI-ASSISTANT",
        "my friday",
        "X",
        "\u092b\u094d\u0930\u093e\u0907\u0921\u0947",
        "a\\b\\c\\d\\e",
      ];
      for (const name of ok) {
        const dir = path.join(folder(), name);
        mkdirSync(dir, { recursive: true });
        expect(api.isUsableHome(dir), name).toBe(true);
      }
      // A parent called Windows or Program Files below another folder is a normal place; only the drive-level ones are not.
      const nested = path.join(folder(), "Windows", "Program Files", "my friday");
      mkdirSync(nested, { recursive: true });
      expect(api.isUsableHome(nested)).toBe(true);
      expect(api.isUsableHome("C:\\Windows\\friday")).toBe(false);
      expect(api.isUsableHome("c:\\program files\\x")).toBe(false);
      expect(api.isUsableHome("D:\\")).toBe(false);
      expect(api.isUsableHome("\\\\server\\share\\FRIDAY")).toBe(false);
    } finally {
      if (saved.pf === undefined) delete process.env["ProgramFiles"];
      else process.env["ProgramFiles"] = saved.pf;
      if (saved.sr === undefined) delete process.env["SystemRoot"];
      else process.env["SystemRoot"] = saved.sr;
    }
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

describe("the CMD folder against a saved FRIDAY folder pointer", () => {
  type Pick = { root: string; source: string; note?: string; development: boolean };
  const api = root as unknown as {
    workspaceRootOrDev: (o: object) => Pick;
    holdsFridayData: (dir: string) => boolean;
  };
  const keys = [
    "FRIDAY_WORKSPACE_ROOT",
    "FRIDAY_USE_CMD_FOLDER",
    "APPDATA",
    "CI",
    "GITHUB_ACTIONS",
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  beforeEach(() => {
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    delete process.env["FRIDAY_USE_CMD_FOLDER"];
    delete process.env["CI"];
    delete process.env["GITHUB_ACTIONS"];
    process.env["APPDATA"] = folder();
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k] as string;
    }
  });
  const pick = (
    project: string,
    pointer: string | null,
    recorded: string[],
    persist = true,
    extra: Record<string, unknown> = {},
  ) =>
    api.workspaceRootOrDev({
      platform: "win32",
      project,
      record: true,
      persist,
      deps: { readRegistry: () => pointer, recordRoot: (r: string) => recorded.push(r), ...extra },
    });
  const settingsWith = (workspaceRoot: string) => {
    const dir = path.join(process.env["APPDATA"] as string, "FRIDAY");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "friday-settings.json");
    writeFileSync(file, JSON.stringify({ workspaceRoot, theme: "glass" }));
    return file;
  };

  it("a missing pointer folder on a drive that is not connected is used for this run only and never overwritten", () => {
    const cmd = folder();
    const gone = path.join(folder(), "gone");
    const settings = settingsWith(gone);
    const before = readFileSync(settings, "utf8");
    const recorded: string[] = [];
    const got = pick(cmd, gone, recorded, true, { driveReady: () => false });
    expect(got.root).toBe(cmd);
    expect(got.source).toBe("cmd-override");
    expect(got.note).toContain(`the saved folder ${gone} is missing (unplugged drive?)`);
    expect(got.note).toContain("is not connected");
    expect(got.note).toContain("the saved pointer is kept");
    expect(got.note).toContain("FRIDAY_WORKSPACE_ROOT");
    expect(got.note).not.toContain("FRIDAY_USE_CMD_FOLDER");
    expect(recorded).toEqual([]);
    expect(readFileSync(settings, "utf8")).toBe(before);
  });

  it("a missing pointer folder on a drive that is present is stale: both pointers name the CMD folder, once", () => {
    const cmd = folder();
    const gone = path.join(folder(), "gone");
    const settings = settingsWith(gone);
    const recorded: string[] = [];
    const got = pick(cmd, gone, recorded, true, { driveReady: () => true });
    expect(got.root).toBe(cmd);
    expect(got.development).toBe(false);
    expect(got.source).toBe("cmd-override");
    expect(got.note).toContain(`the saved folder ${gone} no longer exists`);
    expect(got.note).toContain(`so the saved pointer now names the CMD folder ${cmd}`);
    expect(got.note).toContain("nothing was deleted or moved");
    expect(got.note).not.toContain("unplugged");
    expect(recorded).toEqual([cmd]);
    const rewritten = JSON.parse(readFileSync(settings, "utf8"));
    expect(rewritten.workspaceRoot).toBe(cmd);
    expect(rewritten.theme).toBe("glass");
    // The same process never rewrites the pointer a second time.
    pick(cmd, gone, recorded, true, { driveReady: () => true });
    expect(recorded).toEqual([cmd]);
  });

  it("a stale pointer on a present drive is kept with FRIDAY_USE_CMD_FOLDER=0 and on a hosted runner", () => {
    for (const env of [
      { FRIDAY_USE_CMD_FOLDER: "0" },
      { CI: "true" },
      { GITHUB_ACTIONS: "true" },
    ]) {
      Object.assign(process.env, env);
      try {
        const cmd = folder();
        const gone = path.join(folder(), "gone");
        const settings = settingsWith(gone);
        const before = readFileSync(settings, "utf8");
        const recorded: string[] = [];
        const got = pick(cmd, gone, recorded, true, { driveReady: () => true });
        expect(got.root).toBe(cmd);
        expect(recorded).toEqual([]);
        expect(readFileSync(settings, "utf8")).toBe(before);
        if (env.FRIDAY_USE_CMD_FOLDER) expect(got.note).toContain("the saved pointer is kept");
        else expect(got.note).toContain("so this run uses the CMD folder");
      } finally {
        for (const k of Object.keys(env)) delete process.env[k];
      }
    }
  });

  it("names the drive or share of a folder with Windows rules on any machine, and a drive that throws is not ready", () => {
    const api2 = root as unknown as {
      driveRootOf: (value: string, platform?: string) => string;
      driveReady: (
        value: string,
        deps?: { statSync?: (p: string) => { isDirectory(): boolean } },
      ) => boolean;
    };
    expect(api2.driveRootOf("D:\\FRIDAY", "win32")).toBe("D:\\");
    expect(api2.driveRootOf("e:\\deep\\FRIDAY-AI-ASSISTANT", "win32")).toBe("e:\\");
    expect(api2.driveRootOf("\\\\server\\share\\FRIDAY", "win32")).toBe("\\\\server\\share\\");
    expect(api2.driveRootOf("/srv/friday", "linux")).toBe("/");
    const seen: string[] = [];
    const ok = (p: string) => {
      seen.push(p);
      return { isDirectory: () => true };
    };
    expect(api2.driveReady(os.tmpdir(), { statSync: ok })).toBe(true);
    for (const code of ["ENOENT", "EBUSY", "EACCES", "UNKNOWN"])
      expect(
        api2.driveReady("Z:\\FRIDAY", {
          statSync: () => {
            throw Object.assign(new Error(code), { code });
          },
        }),
      ).toBe(false);
    expect(api2.driveReady(os.tmpdir())).toBe(true);
  });

  it("a pointer folder that is there but unreadable, or opted out, keeps the pointer and says why plainly", () => {
    const cmd = folder();
    const gone = path.join(folder(), "gone");
    const settings = settingsWith(gone);
    const before = readFileSync(settings, "utf8");
    const recorded: string[] = [];
    const locked = pick(cmd, gone, recorded, true, {
      driveReady: () => true,
      folderGone: () => false,
    });
    expect(locked.root).toBe(cmd);
    expect(locked.note).toContain("cannot be read now");
    expect(locked.note).toContain("the saved pointer is kept");
    expect(locked.note).not.toContain("unplugged");
    expect(locked.note).not.toContain("no longer exists");
    expect(recorded).toEqual([]);
    expect(readFileSync(settings, "utf8")).toBe(before);
    process.env["FRIDAY_USE_CMD_FOLDER"] = "0";
    try {
      const kept = pick(cmd, gone, recorded, true, { driveReady: () => true });
      expect(kept.note).toContain("no longer exists");
      expect(kept.note).toContain("FRIDAY_USE_CMD_FOLDER=0 keeps the saved pointer");
      expect(kept.note).not.toContain("unplugged");
      expect(recorded).toEqual([]);
      expect(readFileSync(settings, "utf8")).toBe(before);
    } finally {
      delete process.env["FRIDAY_USE_CMD_FOLDER"];
    }
  });

  it("a folder is gone only when the drive answers ENOENT or ENOTDIR, never on access denied or busy", () => {
    const api3 = root as unknown as {
      folderGone: (
        value: string,
        deps?: { statSync?: (p: string) => { isDirectory(): boolean } },
      ) => boolean;
      driveReady: (
        value: string,
        deps?: { platform?: string; statSync?: (p: string) => { isDirectory(): boolean } },
      ) => boolean;
    };
    const throwing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    expect(api3.folderGone("D:\\FRIDAY", { statSync: throwing("ENOENT") })).toBe(true);
    expect(api3.folderGone("D:\\FRIDAY", { statSync: throwing("ENOTDIR") })).toBe(true);
    for (const code of ["EACCES", "EPERM", "EBUSY", "UNKNOWN"])
      expect(api3.folderGone("D:\\FRIDAY", { statSync: throwing(code) })).toBe(false);
    expect(api3.folderGone(os.tmpdir())).toBe(false);
    expect(api3.folderGone(path.join(folder(), "never-made"))).toBe(true);
    // The drive is named by the caller's platform: a Windows path is checked at its drive letter on any machine.
    const seen: string[] = [];
    api3.driveReady("D:\\FRIDAY", {
      platform: "win32",
      statSync: (p: string) => {
        seen.push(p);
        return { isDirectory: () => true };
      },
    });
    expect(seen).toEqual(["D:\\"]);
  });

  it("an empty folder the installer owns (OwnedRoot, AdoptedRoot, program folder parent) is kept", () => {
    const cmd = folder();
    const mine = folder();
    const run = (values: Record<string, string>) => {
      const recorded: string[] = [];
      const got = api.workspaceRootOrDev({
        platform: "win32",
        project: cmd,
        record: true,
        persist: true,
        deps: {
          readRegistry: () => mine,
          readRegistryValue: (key: string, name: string) => values[`${key}|${name}`] ?? null,
          recordRoot: (r: string) => recorded.push(r),
        },
      });
      return { got, recorded };
    };
    for (const values of [
      { "Software\\FRIDAY|OwnedRoot": mine },
      { "Software\\FRIDAY|AdoptedRoot": mine },
      { [`Software\\${appGuid}|InstallLocation`]: path.join(mine, "App") },
    ]) {
      const { got, recorded } = run(values);
      expect(got.root).toBe(mine);
      expect(got.note).toContain(`FRIDAY_WORKSPACE_ROOT="${cmd}"`);
      expect(got.note).not.toContain("FRIDAY_USE_CMD_FOLDER");
      expect(recorded).toEqual([]);
    }
    const other = run({ "Software\\FRIDAY|OwnedRoot": folder() });
    expect(other.got.source).toBe("cmd-override");
    expect(other.recorded).toEqual([cmd]);
  });

  it("no pointer at all records the CMD folder, but only when asked to persist", () => {
    const cmd = folder();
    const recorded: string[] = [];
    expect(pick(cmd, null, recorded).source).toBe("cmd-folder");
    expect(recorded).toEqual([cmd]);
    const readOnly: string[] = [];
    expect(pick(cmd, null, readOnly, false).root).toBe(cmd);
    expect(pick(cmd, folder(), readOnly, false).source).toBe("cmd-override");
    pick(cmd, withData(folder()), readOnly, false);
    expect(readOnly).toEqual([cmd, cmd]);
  });

  it("reads the registry once per decision and only the setup entries persist", () => {
    let reads = 0;
    const cmd = folder();
    api.workspaceRootOrDev({
      platform: "win32",
      project: cmd,
      record: false,
      deps: {
        readRegistry: () => {
          reads += 1;
          return path.join(folder(), "gone");
        },
      },
    });
    expect(reads).toBe(1);
    const dir = path.resolve(import.meta.dirname, "../../scripts");
    for (const file of ["init-runtime.cjs", "setup-python.cjs"])
      expect(readFileSync(path.join(dir, file), "utf8")).toContain(
        "workspaceRootOrDev({ persist: true })",
      );
    for (const file of ["doctor.cjs", "check-environment.cjs", "prefetch-models.cjs"])
      expect(readFileSync(path.join(dir, file), "utf8")).not.toContain("persist: true");
  });

  it("an empty pointer folder is stale: the CMD folder wins and is recorded", () => {
    const cmd = folder();
    const empty = folder();
    const recorded: string[] = [];
    const got = pick(cmd, empty, recorded);
    expect(got.root).toBe(cmd);
    expect(got.source).toBe("cmd-override");
    expect(recorded).toEqual([cmd]);
    expect(api.holdsFridayData(empty)).toBe(false);
  });

  it("a pointer that holds data no longer overrides the CMD folder: pointers repaired once, old data untouched", () => {
    const cmd = folder();
    const old = withData(folder());
    const settingsFile = path.join(
      process.env["APPDATA"] as string,
      "FRIDAY",
      "friday-settings.json",
    );
    mkdirSync(path.dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify({ workspaceRoot: old, keep: 1 }));
    const recorded: string[] = [];
    const got = pick(cmd, old, recorded);
    expect(got.root).toBe(cmd);
    expect(got.source).toBe("cmd-override");
    expect(got.note).toContain(`the CMD folder ${cmd} is the FRIDAY folder`);
    expect(got.note).toContain(`the saved FRIDAY folder ${old} (registry) differed`);
    expect(got.note).toContain("the saved pointer now names the CMD folder");
    expect(got.note).toContain(
      `the data in ${old} was left in place (nothing was deleted or moved)`,
    );
    expect(got.note).toContain(`FRIDAY_WORKSPACE_ROOT="${old}"`);
    expect(recorded).toEqual([cmd]);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toEqual({ workspaceRoot: cmd, keep: 1 });
    // the old folder and its data are untouched
    expect(readFileSync(path.join(old, "memory", "m.json"), "utf8")).toBe("{}");
    // a second decision in the same process does not rewrite the pointer again
    pick(cmd, old, recorded);
    expect(recorded).toEqual([cmd]);
  });

  it("the pointer is repaired also for callers that do not persist, but not on a hosted runner", () => {
    const cmd = folder();
    const old = withData(folder());
    const recorded: string[] = [];
    expect(pick(cmd, old, recorded, false).root).toBe(cmd);
    expect(recorded).toEqual([cmd]);
    process.env["CI"] = "true";
    const cmd2 = folder();
    const ci: string[] = [];
    const got = pick(cmd2, old, ci, false);
    expect(got.root).toBe(cmd2);
    expect(got.note).toContain("the saved pointer is not changed in this run");
    expect(ci).toEqual([]);
  });

  it("FRIDAY_USE_CMD_FOLDER=0 is the only opt-out and keeps the pointer with its note", () => {
    const cmd = folder();
    const old = withData(folder());
    process.env["FRIDAY_USE_CMD_FOLDER"] = "0";
    const recorded: string[] = [];
    const got = pick(cmd, old, recorded);
    expect(got.root).toBe(old);
    expect(got.source).toBe("registry");
    expect(got.note).toContain(`FRIDAY_WORKSPACE_ROOT="${cmd}"`);
    expect(recorded).toEqual([]);
    // no opt-in is needed any more: other values do not change anything
    process.env["FRIDAY_USE_CMD_FOLDER"] = "yes";
    expect(pick(cmd, old, []).root).toBe(cmd);
  });

  it("the same folder stays byte-identical: no note, no rewrite", () => {
    const cmd = withData(folder());
    const recorded: string[] = [];
    const got = pick(cmd, cmd, recorded);
    expect(got).toEqual({ root: cmd, development: false, source: "registry" });
    expect(recorded).toEqual([]);
  });

  it("the env folder wins over everything, and other platforms stay unchanged", () => {
    const cmd = folder();
    const other = folder();
    process.env["FRIDAY_WORKSPACE_ROOT"] = other;
    process.env["FRIDAY_USE_CMD_FOLDER"] = "1";
    const recorded: string[] = [];
    expect(pick(cmd, folder(), recorded).source).toBe("env");
    delete process.env["FRIDAY_WORKSPACE_ROOT"];
    const linux = api.workspaceRootOrDev({
      platform: "linux",
      project: cmd,
      record: false,
      deps: { readRegistry: () => null },
    });
    expect(linux.development).toBe(true);
    expect(recorded).toEqual([]);
  });
});

describe("the installer registry key", () => {
  it("is the electron-builder APP_GUID of the appId, in the script and nowhere else spelled differently", () => {
    const source = readFileSync(path.join(__dirname, "../../scripts/friday-root.cjs"), "utf8");
    expect(source).toContain(`const APP_GUID = "${appGuid}";`);
    expect(source).not.toContain("Software\\\\dev.friday.desk");
    const yml = readFileSync(path.join(__dirname, "../../electron-builder.yml"), "utf8");
    expect(yml).toMatch(/^appId: dev\.friday\.desk$/m);
  });
});

/**
 * The installed app loads these scripts from <root>\App\resources\scripts. That folder is program files, never the
 * CMD folder: an older build recorded it as WorkspacePath (the uninstaller then tried to move the program's resources
 * out as "data"). A pointer that names program files means the folder that holds App.
 */
describe("a packaged FRIDAY's resources folder", () => {
  type Pick = { root: string; source: string; note?: string; development: boolean };
  type Mapped = { root: string } | null;
  const api = root as unknown as {
    workspaceRootOrDev: (o: object) => Pick;
    isUsableHome: (project: string) => boolean;
    isPackagedResources: (project: string) => boolean;
    programPointerRoot: (value: string) => Mapped;
    fromPackagedProgram: (project: string) => string | null;
  };
  const app = appPaths as unknown as {
    programPointerRoot: (
      value: string,
      o?: { platform?: string; exists?: (p: string) => boolean },
    ) => Mapped;
  };
  const keys = [
    "FRIDAY_WORKSPACE_ROOT",
    "FRIDAY_USE_CMD_FOLDER",
    "APPDATA",
    "CI",
    "GITHUB_ACTIONS",
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  beforeEach(() => {
    for (const k of keys) delete process.env[k];
    process.env["APPDATA"] = folder();
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k] as string;
    }
  });
  /** <home>\App with FRIDAY.exe and resources\app.asar, plus the copy of the scripts the build ships. */
  const installed = (home: string, programName = "App") => {
    const program = path.join(home, programName);
    const resources = path.join(program, "resources");
    mkdirSync(path.join(resources, "scripts"), { recursive: true });
    mkdirSync(path.join(resources, "config"), { recursive: true });
    writeFileSync(path.join(program, "FRIDAY.exe"), "");
    writeFileSync(path.join(resources, "app.asar"), "");
    writeFileSync(path.join(resources, "scripts", "build-windows.cmd"), "");
    writeFileSync(path.join(resources, "config", "toolchain-versions.json"), "{}");
    return { program, resources };
  };

  it("is never a usable CMD folder, while the same folder without app.asar still is", () => {
    const { resources } = installed(folder());
    expect(api.isPackagedResources(resources)).toBe(true);
    expect(api.isUsableHome(resources)).toBe(false);
    const plain = folder();
    expect(api.isPackagedResources(plain)).toBe(false);
    expect(api.isUsableHome(plain)).toBe(true);
  });

  it("the installed app returns its own folder and never writes a pointer, with or without record", () => {
    const home = withData(folder());
    const { resources } = installed(home);
    for (const record of [true, false]) {
      for (const pointer of [resources, withData(folder()), null]) {
        const recorded: string[] = [];
        const got = api.workspaceRootOrDev({
          platform: "win32",
          project: resources,
          record,
          persist: true,
          deps: { readRegistry: () => pointer, recordRoot: (r: string) => recorded.push(r) },
        });
        expect(got.root).toBe(home);
        expect(got.source).toBe("own-program");
        expect(got.development).toBe(false);
        expect(recorded).toEqual([]);
      }
    }
  });

  it("with nothing beside App, the saved FRIDAY folder is kept as it is and nothing is written", () => {
    const { resources } = installed(folder());
    const data = withData(folder());
    const settingsFile = path.join(
      process.env["APPDATA"] as string,
      "FRIDAY",
      "friday-settings.json",
    );
    mkdirSync(path.dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify({ workspaceRoot: data }));
    const recorded: string[] = [];
    const got = api.workspaceRootOrDev({
      platform: "win32",
      project: resources,
      record: false,
      deps: { readRegistry: () => data, recordRoot: (r: string) => recorded.push(r) },
    });
    expect(got.root).toBe(data);
    expect(got.source).toBe("registry");
    expect(recorded).toEqual([]);
    expect(JSON.parse(readFileSync(settingsFile, "utf8")).workspaceRoot).toBe(data);
  });

  it("reads a pointer to program files as the folder that holds App, and leaves data inside App alone", () => {
    const home = folder();
    const { program, resources } = installed(home);
    expect(api.programPointerRoot(resources)).toEqual({ root: home });
    expect(api.programPointerRoot(path.join(resources, "scripts"))).toEqual({ root: home });
    expect(api.programPointerRoot(program)).toEqual({ root: home });
    // Any other folder inside App is an older layout's data folder, whatever it holds (no mark at all, or only
    // conversations): it is not reinterpreted, so the uninstaller's keep guard still moves it out.
    mkdirSync(path.join(program, "locales"));
    expect(api.programPointerRoot(path.join(program, "locales"))).toBeNull();
    const chats = path.join(program, "chats-root");
    mkdirSync(path.join(chats, "conversations"), { recursive: true });
    expect(api.programPointerRoot(chats)).toBeNull();
    expect(app.programPointerRoot(chats)).toBeNull();
    // The program folder itself with one of FRIDAY's data folders in it is a data folder too.
    const dataProgram = installed(folder()).program;
    mkdirSync(path.join(dataProgram, "brain-data"));
    expect(api.programPointerRoot(dataProgram)).toBeNull();
    expect(app.programPointerRoot(dataProgram)).toBeNull();
    // FRIDAY Test's program folder follows the same rule.
    const testHome = folder();
    expect(api.programPointerRoot(installed(testHome, "TestApp").resources)).toEqual({
      root: testHome,
    });
    // A root an older layout left inside App holds data: it is not reinterpreted (its own guard moves it out).
    const legacy = path.join(program, "data-root");
    mkdirSync(path.join(legacy, "database"), { recursive: true });
    writeFileSync(path.join(legacy, "database", "friday.sqlite3"), "");
    expect(api.programPointerRoot(legacy)).toBeNull();
    // A normal FRIDAY folder, and an App folder that is no program folder, are used as they are.
    expect(api.programPointerRoot(home)).toBeNull();
    const notProgram = path.join(folder(), "App");
    mkdirSync(path.join(notProgram, "resources"), { recursive: true });
    expect(api.programPointerRoot(path.join(notProgram, "resources"))).toBeNull();
    // A portable run's resources under %TEMP% name no FRIDAY folder.
    const portable = path.join(folder(), "resources");
    mkdirSync(portable);
    writeFileSync(path.join(portable, "app.asar"), "");
    expect(api.programPointerRoot(portable)).toEqual({ root: "" });
    expect(api.fromPackagedProgram(portable)).toBeNull();
  });

  it("the app copy and the script copy read every pointer the same way", () => {
    const home = folder();
    const { program, resources } = installed(home);
    const legacy = path.join(program, "data-root");
    mkdirSync(path.join(legacy, "memory"), { recursive: true });
    const portable = path.join(folder(), "resources");
    mkdirSync(portable);
    writeFileSync(path.join(portable, "app.asar"), "");
    for (const value of [
      resources,
      path.join(resources, "scripts"),
      program,
      legacy,
      home,
      portable,
    ]) {
      expect(app.programPointerRoot(value), value).toEqual(api.programPointerRoot(value));
    }
    // Windows spellings, read without touching a disk.
    const disk = new Set([
      "D:\\FRIDAY-AI-ASSISTANT\\App\\FRIDAY.exe",
      "D:\\FRIDAY-AI-ASSISTANT\\App\\resources\\app.asar",
      "D:\\App\\FRIDAY.exe",
      "D:\\App\\resources\\app.asar",
    ]);
    // Windows names are case-insensitive.
    const exists = (p: string) => [...disk].some((file) => file.toLowerCase() === p.toLowerCase());
    const win = (value: string) => app.programPointerRoot(value, { platform: "win32", exists });
    expect(win("D:\\FRIDAY-AI-ASSISTANT\\App\\resources")).toEqual({
      root: "D:\\FRIDAY-AI-ASSISTANT",
    });
    expect(win("d:\\FRIDAY-AI-ASSISTANT\\app\\Resources\\")).toEqual({
      root: "d:\\FRIDAY-AI-ASSISTANT",
    });
    expect(win("D:\\FRIDAY-AI-ASSISTANT")).toBeNull();
    // A program folder straight on a drive has no FRIDAY folder above it that may be named.
    expect(win("D:\\App\\resources")).toEqual({ root: "" });
    expect(win("D:\\App")).toEqual({ root: "" });
    // A folder inside the program folder that is not its packaged resources is left to the uninstaller's guard.
    expect(win("D:\\FRIDAY-AI-ASSISTANT\\App\\locales")).toBeNull();
  });

  it("a CMD run in the root repairs a pointer that names its program files, and moves nothing", () => {
    const cmd = withData(folder());
    const { resources } = installed(cmd);
    const settingsFile = path.join(
      process.env["APPDATA"] as string,
      "FRIDAY",
      "friday-settings.json",
    );
    mkdirSync(path.dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify({ workspaceRoot: resources, keep: 1 }));
    const recorded: string[] = [];
    const got = api.workspaceRootOrDev({
      platform: "win32",
      project: cmd,
      record: false,
      deps: { readRegistry: () => resources, recordRoot: (r: string) => recorded.push(r) },
    });
    expect(got.root).toBe(cmd);
    expect(got.source).toBe("registry");
    expect(got.note).toBeUndefined();
    expect(recorded).toEqual([cmd]);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toEqual({ workspaceRoot: cmd, keep: 1 });
    expect(readFileSync(path.join(resources, "app.asar"), "utf8")).toBe("");
  });
});
