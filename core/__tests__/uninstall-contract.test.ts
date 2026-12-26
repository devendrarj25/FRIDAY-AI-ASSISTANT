/**
 * What Setup makes and the uninstaller removes, held to the one table (PATHS and phaseTable in electron/friday-contract.cjs):
 * the name lists in installer.nsh and the two PowerShell helpers, the words on the uninstall page, the places on the PC that
 * stay, and the in-app questions. The clean-up step of a keep-uninstall and the rule for start-up entries run for real where
 * this machine has PowerShell. Real Windows tasks, services and NSIS on Windows are unverified until the owner runs them.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

type Row = { path: string; kind: string; action: string; outside?: boolean };
const require_ = createRequire(import.meta.url);
const contract = require_("../../electron/friday-contract.cjs") as {
  PATHS: { path: string; kind: string }[];
  phaseTable: (phase: string, options?: { source: boolean }) => Row[];
  foldersToMake: () => { path: string }[];
  RUNTIMES: { name: string; outside?: string[] }[];
};
type Names = { own: string[]; source: string[]; apart: string[] };
const uninstall = require_("../../electron/app-uninstall.cjs") as {
  uninstallNames: () => Names;
  emptyNames: () => { always: string[]; data: string[] };
  foreignNames: (root: string, options?: Record<string, unknown>) => string[];
  describe: (deps: Record<string, unknown>) => Record<string, unknown>;
  run: (mode: string, deps: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const nsh = read("installer/build/installer.nsh");
const steps = read("installer/build/uninstall-steps.ps1");
const macro = (name: string) => {
  const at = nsh.search(new RegExp(`^!macro ${name}(?=\\s|$)`, "m"));
  expect(at, name).toBeGreaterThan(-1);
  return nsh.slice(at, nsh.indexOf("!macroend", at));
};
const fn = (name: string) => {
  const at = nsh.indexOf(`Function ${name}\n`);
  expect(at, name).toBeGreaterThan(-1);
  return nsh.slice(at, nsh.indexOf("FunctionEnd", at));
};
const listOf = (body: string) =>
  [...body.matchAll(/!insertmacro \S+ "([^"]+)"/g)].map((m) => m[1]!);
const psList = (name: string) => {
  const body = new RegExp(`\\$${name} = @\\(([^)]*)\\)`).exec(steps)?.[1] ?? "";
  return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]!.replace(/\\/g, "/"));
};
const sorted = (names: string[]) => [...names].sort();
const topOf = (at: string) => at.split("/")[0]!;

describe("the lists of Setup and the uninstaller are the contract's", () => {
  const names = uninstall.uninstallNames();

  it("every top name of the contract is on exactly one list, and nothing else is", () => {
    const tops = new Set(contract.PATHS.map((row) => topOf(row.path)));
    const all = [...names.own, ...names.source, ...names.apart];
    expect(sorted(all)).toEqual(sorted([...tops]));
    expect(new Set(all.map((name) => name.toLowerCase())).size).toBe(all.length);
    expect(sorted(listOf(macro("FridayUnNames")))).toEqual(sorted(names.own));
    expect(sorted(listOf(macro("FridayUnSourceNames")))).toEqual(sorted(names.source));
    // The source names count only in FRIDAY's own source folder.
    const listed = fn("un.FridayIsListed");
    expect(listed.indexOf('${If} $FridayUnSource == "1"')).toBeLessThan(
      listed.indexOf("FridayUnSourceNames"),
    );
    for (const name of ["src", "package.json", ".git", "node_modules", ".env*"])
      expect(names.own, name).not.toContain(name);
  });

  it("an erase removes every class of the table: no row of the root is outside the lists", () => {
    for (const source of [false, true]) {
      const known = new Set([...names.own, ...names.apart, ...(source ? names.source : [])]);
      for (const row of contract.phaseTable("uninstall-erase", { source })) {
        if (row.outside || row.action !== "remove") continue;
        const top = topOf(row.path);
        // Names setup and the build make lie only in a source folder.
        if (!source && names.source.includes(top)) continue;
        expect(known.has(top), row.path).toBe(true);
      }
    }
    // The one line the table does not decide by itself: what nobody listed is asked about.
    expect(
      contract.phaseTable("uninstall-erase", { source: true }).filter((r) => r.action === "ask"),
    ).toMatchObject([{ path: "*" }]);
  });

  it("a folder an older FRIDAY only made is hers while nothing is in it; with a file in it, it is named to him", () => {
    const empty = uninstall.emptyNames();
    expect(listOf(macro("FridayUnEmptyNames"))).toEqual(sorted(empty.always));
    expect(listOf(macro("FridayUnEmptyDataNames"))).toEqual(sorted(empty.data));
    // Asked after the name was found on a list, and the project's own folders only where there is no source.
    const own = fn("un.FridayIsOwnName");
    expect(own.lastIndexOf("Call un.FridayIsListed")).toBeLessThan(
      own.indexOf("FridayUnEmptyNames"),
    );
    expect(own.slice(0, own.indexOf("FridayUnEmptyDataNames"))).toMatch(
      /\$\{If\} \$FridayUnSource != "1"\s+!insertmacro $/,
    );
    const root = makeTemp("friday-names-");
    try {
      const put = (at: string) => {
        mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
        writeFileSync(path.join(root, at), at);
      };
      for (const at of ["memory/a", "core/.gitkeep", "ai/x/.gitkeep", "docs/tax.txt"]) put(at);
      for (const at of ["backend/src/server.js", "releases/song.mp3"]) put(at);
      mkdirSync(path.join(root, "experimental", "old"), { recursive: true });
      const names = (source: boolean) => sorted(uninstall.foreignNames(root, { source }));
      expect(names(false)).toEqual(["backend", "docs", "releases"]);
      expect(names(true)).toEqual(["backend"]);
    } finally {
      removeTemp(root);
    }
  });

  it("a keep clears exactly the rows the table clears, and leaves the rows inside them that stay", () => {
    const rows = contract.phaseTable("uninstall-keep");
    const clear = rows.filter((row) => row.action === "clear").map((row) => row.path);
    const tops = clear.filter((at) => !clear.some((o) => o !== at && at.startsWith(o)));
    expect(sorted(psList("clearFolders").map((name) => `${name}/`))).toEqual(sorted(tops));
    const stay = rows
      .filter((row) => row.action === "keep" && tops.some((at) => row.path.startsWith(at)))
      .map((row) => row.path);
    expect(sorted(psList("stayFolders").map((name) => `${name}/`))).toEqual(sorted(stay));
    // Nothing of his is ever cleared.
    for (const row of rows.filter((r) => r.action === "clear")) expect(row.kind).toBe("generated");
  });

  it("start-up entries are looked for in FRIDAY's own folders, all of them, and in none that holds only his files", () => {
    const { always, data } = uninstall.emptyNames();
    const folders = names.own.filter(
      (name) =>
        contract.PATHS.some((row) => row.path === `${name}/`) &&
        ![...always, ...data].includes(name),
    );
    expect(sorted(psList("ownFolders"))).toEqual(sorted(folders));
  });

  it("Setup makes the top folders the table makes, last of all, and FRIDAY Test makes none", () => {
    const wanted = contract
      .foldersToMake()
      .map((row) => row.path.replace(/\/$/, ""))
      .filter((name) => !name.includes("/"));
    expect(sorted(listOf(macro("FridayMakeFolders")))).toEqual(sorted(wanted));
    const install = macro("customInstall");
    const at = install.indexOf("!insertmacro FridayMakeFolders");
    expect(at).toBeGreaterThan(install.lastIndexOf("RMDir"));
    expect(at).toBeGreaterThan(install.indexOf("Call FridayWriteOwnMarks"));
    expect(install.slice(install.lastIndexOf("${If}", at), at)).toContain(
      '"${PRODUCT_NAME}" != "FRIDAY Test"',
    );
  });

  it("names the programs elsewhere on the PC, and never removes one", () => {
    const variables: Record<string, string> = {
      "%LOCALAPPDATA%": "$LOCALAPPDATA",
      "%ProgramFiles%": "$PROGRAMFILES64",
      "%USERPROFILE%": "$PROFILE",
      "%APPDATA%": "$APPDATA",
    };
    const wanted = contract.RUNTIMES.flatMap((one) =>
      (one.outside ?? []).map((at) => [at.replace(/^%[^%]+%/, (v) => variables[v] ?? v), one.name]),
    )
      // An older setup of FRIDAY's own made this one, in her per-user folder: an erase takes it with that folder.
      .filter(([at]) => !at!.startsWith("$LOCALAPPDATA\\FRIDAY\\"));
    const listed = [
      ...macro("FridayUnOutsidePrograms").matchAll(/\$\{Action\} "([^"]+)" "([^"]+)"/g),
    ].map((m) => [m[1], m[2]]);
    expect(listed).toEqual(wanted);
    const code = nsh.replace(/^\s*;.*$/gm, "");
    for (const [at] of listed)
      for (const line of code.split("\n").filter((l) => l.includes(`${at}`)))
        expect(line).not.toMatch(/\b(RMDir|Delete|Rename)\b/);
  });
});

describe("the page says what each choice does before he chooses", () => {
  const page = fn("un.FridayDataPagePre");
  const keep = /"KEEP MY DATA[^"]*"/.exec(page)?.[0] ?? "";
  const erase = /"IF YOU ERASE[^"]*"/.exec(page)?.[0] ?? "";
  // The word on the page for each kind of thing that lies in the folder.
  const words: Record<string, string[]> = {
    settings: ["settings", "keys"],
    data: ["chats", "memory"],
    custom: ["projects", "agents and skills"],
    download: ["models", "downloads"],
    install: ["installations"],
    backup: ["safety copies"],
    shipped: [],
  };

  it("keep: every kind the table keeps is named as kept, what goes is named as removed", () => {
    const [removed, kept] = keep.split("Kept:");
    const rows = contract.phaseTable("uninstall-keep").filter((r) => !r.outside && r.path !== "*");
    const kinds = new Set(rows.filter((r) => r.action === "keep").map((r) => r.kind));
    for (const kind of kinds)
      if (kind !== "generated" && kind !== "program")
        for (const word of words[kind] ?? [`no word for ${kind}`])
          expect(kept, kind).toContain(word);
    expect(removed).toContain("$INSTDIR");
    expect(removed).toContain("caches and start-up entries");
    expect(keep).toContain("into this folder again finds and uses them");
  });

  it("erase: stop first, then all of it with the folder, the separate yes, the next sign-in, and what stays", () => {
    for (const said of [
      "every program, service, scheduled task and start-up entry of FRIDAY is stopped first",
      "and the folder itself",
      "go only after a yes of their own",
      "removed at your next sign-in",
      "elsewhere on this PC stay",
    ])
      expect(erase, said).toContain(said);
    // Keep is what happens when nothing is ticked, and the full path is shown as it is spelled.
    expect(page).toContain("${BST_UNCHECKED}");
    expect(page).not.toContain("${BST_CHECKED}");
    expect(page).toContain('"FRIDAY folder: $FridayUnRoot"');
    expect(page.match(/\$\{NSD_AddStyle\} \$1 128/g)).toHaveLength(2);
    for (const line of page.split("\n").filter((l) => l.includes("NSD_CreateCheckbox")))
      expect(line, "an & in a checkbox label").not.toContain("$FridayUnRoot");
  });
});

describe("the order of an uninstall", () => {
  const body = macro("customUnInstall");

  it("start-up entries, tasks and services go first, then the programs, then the first removal", () => {
    const autostart = body.indexOf("-Step autostart");
    const services = body.indexOf('-ServiceRoot "$FridayUnRoot"');
    const release = body.indexOf('-ReleaseRoot "$FridayUnRoot"');
    const removal = body.search(/^\s*(RMDir|Delete) /m);
    expect(autostart).toBeGreaterThan(body.indexOf("Call un.FridayRefuseUnsafeRoot"));
    expect(autostart).toBeLessThan(services);
    expect(services).toBeLessThan(release);
    expect(release).toBeLessThan(body.indexOf('RMDir /r /REBOOTOK "$FridayUnRoot"'));
    expect(services).toBeLessThan(removal);
    // An update's old uninstaller does none of it, and only an erase of an owned folder looks beyond the program folder.
    const guard = body.slice(body.lastIndexOf("${IfNot}", autostart), autostart);
    expect(guard).toContain("${IfNot} ${isUpdated}");
    const whole = body.indexOf('-Step autostart -AppDir "$INSTDIR" -Root');
    expect(body.slice(body.lastIndexOf("${If}", whole), whole)).toMatch(
      /\$FridayUnMode == "delete"\s+\$\{AndIf\} \$FridayUnOwned == "1"/,
    );
  });

  it("never hands the sweeper a path NSIS cut short: a shortened path names another folder", () => {
    const left = fn("un.FridayRootLeftovers");
    const guard = left.indexOf('StrLen $FridayUnPath "$FridayUnMoreLines"');
    expect(guard).toBeGreaterThan(-1);
    expect(left.slice(guard)).toMatch(/^StrLen .*\n\s*\$\{If\} \$FridayUnPath < 6000\n/);
    // Both lists grow only behind it.
    expect(left.indexOf("StrCpy $FridayUnMore ")).toBeGreaterThan(guard);
    expect(left.indexOf("StrCpy $FridayUnMoreLines ")).toBeGreaterThan(guard);
  });

  it("the caches are emptied only by a keep, only in a folder that is provably FRIDAY's", () => {
    const at = body.indexOf("-Step clear");
    const before = body.slice(body.lastIndexOf('RMDir "$FridayUnRoot\\backup"', at), at);
    expect(before).toContain("${IfNot} ${isUpdated}");
    expect(before).toContain('StrCpy $0 "$FridayUnOwned$FridayUnProven"');
    expect(before).toContain('${If} $0 != "00"');
    const mode = body.lastIndexOf('${If} $FridayUnMode != "delete"', at);
    expect(body.slice(mode, at)).toContain('${AndIf} $FridayUnRoot != ""');
  });

  it("the uninstaller's root guard also refuses a share, a folder in Windows, and one that holds a user folder", () => {
    expect(fn("un.FridayRefuseUnsafeRoot")).toContain("Call un.FridayRootIsShareOrWindows");
    const share = fn("un.FridayRootIsShareOrWindows");
    expect(share).toContain('StrLen $R1 "$WINDIR\\"');
    expect(share).toContain('${If} $R1 == "\\\\"');
    // Compared with the closing backslash, so "D:\Docs" does not hold "D:\Docs-2".
    expect(fn("un.FridayIsRoot")).toContain('StrLen $R1 "$R0\\"');
  });
});

describe("the in-app uninstall asks what the page asks", () => {
  const root = "D:\\मेरा FRIDAY & App (1)";
  const deps = (over: Record<string, unknown> = {}) => ({
    platform: "win32",
    packaged: true,
    execPath: `${root}\\App\\FRIDAY.exe`,
    exists: (file: string) => file === `${root}\\App\\Uninstall FRIDAY.exe`,
    readRegistry: () => root,
    list: () => ["App", "memory", "root.json", "root.json.bak", "README.md", "FRIDAY-FOLDERS.txt"],
    firstLine: () => "# FRIDAY Workspace",
    ...over,
  });
  const erase = async (answers: boolean[], over: Record<string, unknown> = {}) => {
    const asked: { message: string; detail: string; buttons: string[] }[] = [];
    let args = "";
    const result = await uninstall.run("erase", {
      ...deps(over),
      confirm: async (question: (typeof asked)[number]) => {
        asked.push(question);
        return answers.shift() ?? false;
      },
      spawn: (_c: string, _a: string[], options: { env: Record<string, string> }) => {
        args = options.env["FRIDAY_UNINSTALL_ARGS"]!;
        return { unref: () => undefined };
      },
    });
    return { asked, args, result };
  };

  it("one question when everything in the folder is FRIDAY's", async () => {
    const { asked, args } = await erase([true]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.detail).toContain(root);
    expect(args).toBe("/S /DELETEDATA");
  });

  it("says that the data lies in the folder he moved it to, and that an erase does not reach it", async () => {
    const moved = "E:\\New FRIDAY";
    const readRegistry = (_key: string, name: string) => (name === "WorkspacePath" ? moved : root);
    const { asked, args } = await erase([true], { readRegistry });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.detail).toContain(moved);
    expect(asked[0]!.detail).toContain("erases neither of them");
    expect(asked[0]!.detail).not.toContain("FRIDAY's own data folders in");
    // Nothing is claimed as hers there, so no switch takes a whole folder.
    expect(args).toBe("/S /DELETEDATA");
    let kept = "";
    await uninstall.run("keep", {
      ...deps({ readRegistry }),
      confirm: async (question: { detail: string }) => ((kept = question.detail), false),
    });
    expect(kept).toContain(`installations in ${moved} stay`);
  });

  it("files nobody listed are named and need their own yes; without it the switch is not passed", async () => {
    const list = () => ["App", "memory", "tax.txt", "Holiday"];
    const kept = await erase([true, false], { list });
    expect(kept.asked).toHaveLength(2);
    expect(kept.asked[1]!.detail).toContain("tax.txt\nHoliday");
    expect(kept.args).toBe("/S /DELETEDATA");
    expect((await erase([true, true], { list })).args).toBe("/S /DELETEDATA /DELETEOTHERS");
    // A No to the first question asks nothing more and starts nothing.
    const none = await erase([false], { list });
    expect(none.asked).toHaveLength(1);
    expect(none.args).toBe("");
    expect(none.result).toMatchObject({ ok: false, declined: true });
  });

  it("a source folder: the code goes only after a question that says so; a kept folder is not asked about his files", async () => {
    const source = {
      exists: (file: string) =>
        [`${root}\\App\\Uninstall FRIDAY.exe`, `${root}\\scripts\\build-windows.cmd`].includes(
          file,
        ),
      list: () => ["App", "src", "package.json", ".git", ".env.local", "node_modules", "tax.txt"],
    };
    const kept = await erase([true, false], source);
    expect(kept.asked).toHaveLength(2);
    expect(kept.asked[1]!.message).toContain("source code");
    expect(kept.asked[1]!.detail).toContain("package.json");
    expect(kept.args).toBe("/S /DELETEDATA");
    const gone = await erase([true, true, false], source);
    expect(gone.asked).toHaveLength(3);
    expect(gone.asked[2]!.detail).toContain("tax.txt");
    expect(gone.asked[2]!.detail).not.toContain(".env.local");
    expect(gone.args).toBe("/S /DELETEDATA /DELETESOURCE");
  });

  it("the page's own list and the app's give the same answer for the same names", () => {
    const names = uninstall.uninstallNames();
    const probe = (entry: string, source: boolean) =>
      uninstall.foreignNames(root, { source, list: () => [entry], firstLine: () => "" }).length;
    for (const name of names.own) expect(probe(name, false), name).toBe(0);
    for (const name of names.source) {
      expect(probe(name.replace("*", ""), true), name).toBe(0);
      expect(probe(name.replace("*", ""), false), name).toBe(1);
    }
    for (const his of ["My Photos", "memory-old", "memory.zip", "Appendix", "root.jsonx"])
      expect(probe(his, true), his).toBe(1);
    // The endings of a copy, in both.
    const bare = fn("un.FridayBareName");
    for (const ending of [".bak", ".part", ".partial", ".tmp", ".stale", ".swap", ".corrupt-"]) {
      expect(bare).toContain(`== "${ending}"`);
      expect(probe(`root.json${ending}${ending.endsWith("-") ? "17" : ""}`, false), ending).toBe(0);
    }
    // With the numbers of the program and of the write (safe-write.cjs), as a cut write leaves them.
    expect(probe("root.json.4120.7.tmp", false)).toBe(0);
    expect(probe("mine.4120.7.tmp", false)).toBe(1);
    for (const line of ["# FRIDAY Workspace", "# FRIDAY workspace changelog", "cache/"])
      expect(fn("un.FridayIsOwnName")).toContain(`StrCpy $R3 "${line}"`);
  });
});

const shell = (() => {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  return ["pwsh", "powershell"].find((name) => hasCommand(name)) ?? null;
})();

describe("uninstall-steps.ps1", () => {
  const script = path.join(ROOT, "installer/build/uninstall-steps.ps1");

  it("is 7-bit ASCII with CRLF, like its neighbours, and goes on in the 64-bit PowerShell with every argument", () => {
    const raw = readFileSync(script, "latin1");
    expect(/[^\x00-\x7f]/.test(raw)).toBe(false);
    expect(raw.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(steps).toContain("'-Step', $Step");
    expect(steps).toContain("if ($Root) { $again += @('-Root', $Root) }");
    // It never deletes a folder with what is in it, and never walks a link.
    expect(steps.replace(/^\s*#.*$/gm, "")).not.toMatch(/-Recurse/);
  });

  const clear = (root: string, app = path.join(root, "App")) =>
    spawnSync(
      shell!,
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        script,
        "-Step",
        "clear",
        "-AppDir",
        app,
        "-Root",
        root,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );

  it.skipIf(!shell)(
    "a keep empties the caches, keeps his data, and removes a link only as a link",
    () => {
      const base = makeTemp("friday-keep-");
      try {
        const root = path.join(base, "मेरा FRIDAY & App (1)");
        const outside = path.join(base, "outside");
        const put = (at: string) => {
          mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
          writeFileSync(path.join(root, at), at);
        };
        const stay = [
          "App/FRIDAY.exe",
          "cache/stt/model.bin",
          "cache/wheels/a.whl",
          "memory/a",
          "state/friday.chat.v1.json",
          "logs/setup.log",
          "tax.txt",
        ];
        const go = [
          "cache/x/y/z",
          "cache/a.json",
          "cache/downloads/half",
          ".cache/q",
          "temporary/t/1",
        ];
        for (const at of [...stay, ...go]) put(at);
        mkdirSync(outside);
        writeFileSync(path.join(outside, "his.txt"), "his");
        symlinkSync(
          outside,
          path.join(root, "cache", "link"),
          process.platform === "win32" ? "junction" : "dir",
        );
        const run = clear(root);
        expect(`${run.stdout}${run.stderr}`.trim()).toBe("");
        expect(run.status).toBe(0);
        for (const at of stay) expect(readFileSync(path.join(root, at), "utf8"), at).toBe(at);
        for (const at of go) expect(existsSync(path.join(root, at)), at).toBe(false);
        expect(readdirSync(path.join(root, "cache")).sort()).toEqual(["stt", "wheels"]);
        expect(existsSync(path.join(root, "temporary"))).toBe(true);
        expect(readFileSync(path.join(outside, "his.txt"), "utf8")).toBe("his");
      } finally {
        removeTemp(base);
      }
    },
    90_000,
  );

  it.skipIf(!shell)(
    "refuses a folder that is a link, and one the program folder does not lie in",
    () => {
      const base = makeTemp("friday-keep-");
      try {
        const real = path.join(base, "real");
        mkdirSync(path.join(real, "cache"), { recursive: true });
        mkdirSync(path.join(real, "App"));
        writeFileSync(path.join(real, "cache", "a"), "a");
        const link = path.join(base, "link");
        symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
        expect(clear(link).status).toBe(2);
        expect(clear(real, path.join(base, "elsewhere", "App")).status).toBe(2);
        expect(existsSync(path.join(real, "cache", "a"))).toBe(true);
        rmSync(link, { force: true });
      } finally {
        removeTemp(base);
      }
    },
    90_000,
  );

  it.skipIf(!shell)(
    "a start-up entry is FRIDAY's only when it points into her folders, whole names only",
    () => {
      const source = /function Test-PointsAt[\s\S]*?\n {2}\}\n/.exec(steps)![0];
      const targets = ["D:\\R&D\\FRIDAY\\App", "D:\\R&D\\FRIDAY\\runtime"];
      const cases: [string, boolean][] = [
        ['"D:\\R&D\\FRIDAY\\App\\FRIDAY.exe" --hidden', true],
        ["d:/r&d/friday/app/FRIDAY.exe", true],
        ["D:\\R&D\\FRIDAY\\runtime\\.venv\\Scripts\\python.exe", true],
        ["D:\\R&D\\FRIDAY\\App", true],
        ["D:\\R&D\\FRIDAY\\App-notes\\run.cmd", false],
        ["D:\\R&D\\FRIDAY\\TestApp\\FRIDAY.exe", false],
        ["D:\\R&D\\FRIDAY\\my-script.cmd", false],
        ["C:\\Tools\\backup.exe", false],
        ["", false],
      ];
      const quoted = (list: string[]) => list.map((t) => `'${t}'`).join(",");
      const run = spawnSync(
        shell!,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$targets = @(${quoted(targets)}); ${source}; foreach ($t in @(${quoted(cases.map(([t]) => t))})) { Test-PointsAt $t }`,
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      expect(run.stdout.trim().split(/\r?\n/)).toEqual(
        cases.map(([, yes]) => (yes ? "True" : "False")),
      );
    },
    90_000,
  );
});

describe("close-friday.ps1 -ServiceRoot: a keep closes what FRIDAY runs out of the folder, and nothing of his", () => {
  const closer = path.join(ROOT, "installer/build/close-friday.ps1");
  const text = read("installer/build/close-friday.ps1");

  it("looks only in FRIDAY's installations and passes the folder on to the 64-bit PowerShell", () => {
    expect(text).toContain("if ($ServiceRoot) { $again += @('-ServiceRoot', $ServiceRoot) }");
    const named = /foreach \(\$name in @\(([^)]*)\)\) \{ \$serviceRoots/.exec(text)![1]!;
    for (const [, name] of named.matchAll(/'([^']+)'/g)) {
      const row = contract.PATHS.find((one) => one.path === `${name}/`);
      expect(["install", "generated"], name).toContain(row?.kind);
    }
  });

  it.skipIf(!shell)(
    "answers for real command lines",
    () => {
      const wanted = [
        "Test-SkippedPath",
        "Test-PathUnder",
        "Test-CommandLineUnder",
        "Test-ServiceProcess",
      ];
      const lists = ["workerNames", "helperPrefixes", "ownerNames"].map(
        (name) => new RegExp(`\\$${name} = @\\([\\s\\S]*?\\)\\n`).exec(text)![0],
      );
      const fns = wanted.map(
        (name) => new RegExp(`function ${name}[\\s\\S]*?\\n\\}\\n`).exec(text)![0],
      );
      // Paths of this machine's own form: the rules compare with a backslash, so it is part of the names here.
      const base = process.platform === "win32" ? "D:\\F" : "/f";
      const p = (rel: string) => `${base}\\${rel}`;
      const cases: [string, string, string, boolean][] = [
        ["python.exe", p("runtime\\.venv\\python.exe"), "", true],
        ["llama-server.exe", p("engines\\llama\\llama-server.exe"), "", true],
        ["ollama.exe", "/other/ollama", `ollama run ${p("models\\a.gguf")}`, true],
        ["python.exe", "/usr/python", `python ${p("projects\\his.py")}`, false],
        ["python.exe", "/usr/python", `python ${p("runtime\\kernel\\main.py")}`, true],
        ["Code.exe", p("runtime\\Code.exe"), "", false],
        ["game.exe", p("projects\\game.exe"), "", false],
      ];
      const body = [
        "$ancestors = @{}; $skips = @()",
        `$serviceRoots = @('${p("runtime")}', '${p("engines")}'); $modelRoots = @('${p("models")}')`,
        ...lists,
        ...fns,
        ...cases.map(
          ([name, exe, line], n) =>
            `Test-ServiceProcess ([pscustomobject]@{ ProcessId = ${n + 90000}; Name = '${name}'; ExecutablePath = '${exe}'; CommandLine = '${line}' })`,
        ),
      ].join("\n");
      const run = spawnSync(shell!, ["-NoProfile", "-NonInteractive", "-Command", body], {
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(run.stdout.trim().split(/\r?\n/)).toEqual(
        cases.map(([, , , yes]) => (yes ? "True" : "False")),
      );
      expect(existsSync(closer)).toBe(true);
    },
    90_000,
  );
});
