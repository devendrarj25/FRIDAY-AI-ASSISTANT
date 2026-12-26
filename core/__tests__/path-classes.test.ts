/**
 * FRIDAY · one table decides whose every path is (PATHS in electron/friday-contract.cjs). The update, the packing, the
 * uninstaller, Git, the maps and FRIDAY herself read it, so this holds what they rely on: each tracked file has one class and
 * lies in a place of hers, the longest row wins, no package can write into a place of the owner, and each phase says what
 * happens to each row.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");

type Row = {
  path: string;
  kind: string;
  about: string;
  make?: boolean;
  by?: string;
  floor?: boolean;
  retired?: boolean;
  clear?: boolean;
  area?: string;
  extra?: string;
};
type Line = {
  path: string;
  kind: string;
  about: string;
  action: string;
  words: string;
  outside?: boolean;
};
const contract = require_("../../electron/friday-contract.cjs") as {
  PATHS: Row[];
  KINDS: Record<string, { hers: boolean; pack: boolean; phases: Record<string, string> }>;
  PHASES: Record<string, string>;
  RUNTIMES: { id: string; name: string; place?: string; was?: string[]; outside?: string[] }[];
  SOURCE_LAYOUT: { version: number; paths: Row[] };
  classOf: (rel: string) => Row & { make: boolean; floor: boolean };
  isHers: (rel: string) => boolean;
  mayPlace: (rel: string, incoming?: unknown) => { ok: boolean; kind: string; reason: string };
  isNeverPlaced: (rel: string) => boolean;
  foldersToMake: () => Row[];
  folderMap: (audience?: string) => (Row & { label: string; group: string; title: string })[];
  phaseTable: (phase: string, options?: { source?: boolean }) => Line[];
  packList: (top: string) => string[];
  ignoreList: () => string[];
};
const arrange = require_("../../scripts/arrange-project.cjs") as {
  trackedFiles: () => string[] | null;
  faults: (files?: string[] | null) => { rule: string; path: string; say: string }[];
};
const { gitignoreMatcher } = require_("../../electron/importer.cjs") as {
  gitignoreMatcher: (root: string) => (rel: string) => boolean;
};
const kind = (rel: string) => contract.classOf(rel).kind;
const hasGit = fs.existsSync(path.join(ROOT, ".git"));

/** A place of the owner for every row of the table that is his, as a file in it. */
const ownerFiles = contract.PATHS.filter((row) =>
  ["settings", "data", "custom", "download", "install", "backup"].includes(row.kind),
).map((row) =>
  row.path.endsWith("/")
    ? `${row.path}his own/मेरी file (1).json`
    : row.path.endsWith("*")
      ? row.path.replace("*", "-his.json")
      : row.path,
);

describe("whose a path is", () => {
  it("gives every tracked file one class, and only classes that ship", () => {
    const files = arrange.trackedFiles() ?? [];
    if (hasGit) expect(files.length).toBeGreaterThan(5000);
    expect(files.filter((file) => !contract.isHers(file))).toEqual([]);
  });

  it("lists no path twice and names only kinds that exist", () => {
    const names = contract.PATHS.map((row) => row.path.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const row of contract.PATHS) {
      expect(contract.KINDS[row.kind], row.path).toBeTruthy();
      expect(row.about.length, row.path).toBeGreaterThan(3);
      expect(row.path, row.path).not.toMatch(/\\|^\/|\.\./);
    }
  });

  it("takes the longest row, blind to slashes and capital letters", () => {
    const wanted: Record<string, string> = {
      "config/kernel.yaml": "shipped",
      "Config\\Kernel.YAML": "shipped",
      "config/kernel.yaml.bak": "shipped",
      "config/kernel.yaml.new": "settings",
      "config/a-name-nobody-listed.json": "settings",
      "config/provider-keys.json.corrupt-2026": "settings",
      "config/connector-imports/mail.json": "custom",
      "config/voice/pronunciation-map.json": "shipped",
      ".env": "settings",
      ".env.local": "settings",
      "skills/core/a/skill.json": "shipped",
      "skills/custom/a/skill.json": "custom",
      "skills/experimental/a/skill.json": "custom",
      "skills/loose.json": "custom",
      "plugins/data/a/x.json": "data",
      "tools/network/dns-lookup/tool.json": "shipped",
      "tools/network/http-client/tool.json": "custom",
      "modules/ai/x/manifest.json": "custom",
      "models/friday-core/x.gguf": "download",
      "models/adapters/mine/a.bin": "data",
      "cache/stt/small/model.bin": "download",
      "cache/chroma/x": "generated",
      "runtime/.venv/pyvenv.cfg": "install",
      "runtime/.venv.new/pyvenv.cfg": "install",
      "installer/installers/a.exe": "install",
      "installer/build/installer.nsh": "source",
      "resources/icons/friday.ico": "shipped",
      "resources/icons/mine.ico": "custom",
      "resources/builtins.json": "generated",
      "assets/images/a.png": "custom",
      "debug/reports/utterances/a.wav": "data",
      "debug/diagnostics/a.json": "generated",
      "logs/agent-undo/a": "data",
      "logs/main.log": "generated",
      "state/friday.chat.v1.json": "data",
      "glossary/learned.json": "data",
      "Restored/a.txt": "data",
      "testing/memory-bench/owner-bench.json": "custom",
      "testing/memory-bench/synthetic.json": "source",
      "App/FRIDAY.exe": "program",
      app: "program",
      "core/services/x": "data",
      "core/discovery.ts": "source",
      "FRIDAY-FOLDERS.txt": "generated",
      "workspace.json.bak": "generated",
      "permissions.json.28986.17.tmp": "generated",
      "config/kernel.yaml.812.tmp": "shipped",
      "kaagaz.28986.17.tmp": "unknown",
      "my own folder/x": "unknown",
      "notes.md": "unknown",
      "": "unknown",
    };
    expect(Object.fromEntries(Object.keys(wanted).map((rel) => [rel, kind(rel)]))).toEqual(wanted);
  });

  it("the same table lies in config/project-structure.json for the kernel, the updater and other tools", () => {
    const mirror = JSON.parse(
      fs.readFileSync(path.join(ROOT, "config/project-structure.json"), "utf8"),
    );
    expect(mirror.version).toBe(3);
    expect(mirror.paths).toEqual(JSON.parse(JSON.stringify(contract.PATHS)));
    expect(Object.keys(mirror.kinds)).toEqual(Object.keys(contract.KINDS));
  });
});

describe("what a package may lay down", () => {
  /** A newer FRIDAY: this table and what a release after it could add. */
  const newer = {
    version: 4,
    paths: [
      ...contract.PATHS,
      { path: "config/new-in-the-next-release.json", kind: "shipped" },
      { path: "tools/astronomy/", kind: "shipped" },
      { path: "gadgets/", kind: "source" },
      // What a wrong or a hostile package could say.
      { path: "memory/", kind: "source" },
      { path: "skills/custom/", kind: "shipped" },
      { path: "config/provider-keys.json", kind: "shipped" },
      { path: "models/", kind: "source" },
    ],
  };

  it("brings the new names of a newer release", () => {
    for (const rel of [
      "config/new-in-the-next-release.json",
      "tools/astronomy/stars/tool.json",
      "gadgets/a.cjs",
      "src/routes/new.tsx",
      "config/kernel.yaml",
    ]) {
      expect(contract.mayPlace(rel, newer), rel).toMatchObject({ ok: true });
      expect(contract.isNeverPlaced(rel), rel).toBe(false);
    }
    // Without the package's own table only what this version knows is placed.
    expect(contract.mayPlace("config/new-in-the-next-release.json").ok).toBe(false);
    expect(contract.mayPlace("config/kernel.yaml").ok).toBe(true);
    // A name neither table lists is not brought.
    expect(contract.mayPlace("config/his.json", newer).ok).toBe(false);
  });

  it("never writes into a place of the owner, whatever the package says", () => {
    expect(ownerFiles.length).toBeGreaterThan(120);
    const open = new Set(["resources/", "resources/icons/", "config/", "releases/"]);
    for (const rel of ownerFiles) {
      expect(contract.mayPlace(rel, newer).ok, rel).toBe(false);
      expect(contract.mayPlace(rel).ok, rel).toBe(false);
    }
    for (const row of contract.PATHS)
      if (!contract.KINDS[row.kind]!.hers && row.floor !== false)
        expect(
          contract.isNeverPlaced(row.path.replace(/\/$/, "/x").replace("*", "x")),
          row.path,
        ).toBe(true);
    for (const rel of open) expect(contract.classOf(rel).floor, rel).toBe(false);
  });

  it("never writes outside the folder", () => {
    const all = { version: 9, paths: [{ path: "x", kind: "source" }] };
    for (const rel of ["../x", "a/../../x", "/etc/x", "C:/x", "C:\\x", "\\\\pc\\share\\x", "", "."])
      expect(contract.mayPlace(rel, all).ok, rel).toBe(false);
  });

  it("reads a broken table as none", () => {
    for (const broken of [
      null,
      7,
      {},
      { paths: "x" },
      { paths: [null, { path: 3 }, { path: "src/", kind: "nonsense" }] },
    ])
      expect(contract.mayPlace("src/a.ts", broken).ok).toBe(true);
  });
});

describe("the folders that are made", () => {
  it("stand before their children and each names the file that uses it", () => {
    const made = contract.foldersToMake().map((row) => row.path);
    made.forEach((at, i) => {
      const parent = at.replace(/[^/]+\/$/, "");
      if (made.includes(parent)) expect(made.indexOf(parent), at).toBeLessThan(i);
    });
    for (const at of [
      "projects/",
      "library/",
      "memory/",
      "state/",
      "runtime/",
      "backup/",
      "skills/custom/",
    ])
      expect(made).toContain(at);
    for (const at of ["providers/", "ai/", "conversations/", "frontend/", "tools/manifests/"]) {
      expect(made).not.toContain(at);
      expect(contract.classOf(at).retired, at).toBe(true);
    }
  });

  it("the owner's map has no old name and says for each folder whose it is", () => {
    const rows = contract.folderMap();
    expect(rows.length).toBeGreaterThan(80);
    expect(rows.filter((row) => row.retired)).toEqual([]);
    for (const row of rows) expect(row.label && row.title, row.path).toBeTruthy();
    expect(contract.folderMap("docs")).toHaveLength(contract.PATHS.length);
  });
});

describe("what each phase does with each place", () => {
  const actions = (phase: string, source = false) =>
    new Map(contract.phaseTable(phase, { source }).map((line) => [line.path, line.action]));

  it("answers for every row, for the names nobody listed and for what lies outside the folder", () => {
    for (const phase of Object.keys(contract.PHASES)) {
      const lines = contract.phaseTable(phase, { source: true });
      const said = lines.map((line) => line.path);
      for (const row of contract.PATHS) expect(said, `${phase} ${row.path}`).toContain(row.path);
      expect(said).toContain("*");
      for (const line of lines) expect(line.words, `${phase} ${line.path}`).toBeTruthy();
      // A program of the PC always stays; what an erase takes outside the folder lies in FRIDAY's own folder there.
      const taken = lines.filter((line) => line.outside && line.action !== "keep");
      if (phase !== "uninstall-erase") expect(taken).toEqual([]);
      for (const line of taken) expect(line.path).toMatch(/^%LOCALAPPDATA%\\FRIDAY\\/);
    }
    expect(() => contract.phaseTable("repair")).toThrow(/Unknown phase/);
  });

  it("an install, an update and a reinstall never take anything of his away", () => {
    for (const phase of ["install", "update", "reinstall", "uninstall-keep"]) {
      const taken = contract
        .phaseTable(phase, { source: true })
        .filter((line) =>
          ["settings", "data", "custom", "download", "install", "backup", "unknown"].includes(
            line.kind,
          ),
        )
        .filter((line) => !["make", "keep", "check"].includes(line.action));
      expect(taken, phase).toEqual([]);
    }
  });

  it("keep my data takes the program and what can be made again, and nothing else", () => {
    const lines = contract.phaseTable("uninstall-keep", { source: true });
    const gone = lines.filter((line) => line.action !== "keep").map((line) => line.path);
    expect(gone).toEqual([
      ".cache/",
      "App/",
      "cache/",
      "cache/downloads/",
      "temporary/",
      "temporary/downloads/",
      "temporary/processing/",
    ]);
    // Gigabytes of models that hear lie inside the cache and stay.
    expect(actions("uninstall-keep").get("cache/stt/")).toBe("keep");
    // FRIDAY Test has an uninstaller of its own.
    expect(actions("uninstall-keep").get("TestApp/")).toBe("keep");
  });

  it("erase everything takes all, but asks for the names FRIDAY does not know", () => {
    const lines = contract.phaseTable("uninstall-erase", { source: true });
    const left = lines.filter((line) => line.action !== "remove" && !line.outside);
    expect(left.map((line) => [line.path, line.action])).toEqual([["*", "ask"]]);
    // FRIDAY Test in the same folder keeps its program and data, and the words say so.
    for (const name of ["TestApp/", "profiles/"])
      expect(lines.find((line) => line.path === name)?.words).toContain("unless FRIDAY Test");
    // Outside the folder only her own files go, never a program of the PC.
    expect(
      lines.filter((line) => line.outside && line.action === "remove").map((line) => line.path),
    ).toEqual(["%LOCALAPPDATA%\\FRIDAY\\tools\\tessdata"]);
    // The source is named only where the folder is the source folder too.
    expect(actions("uninstall-erase").has("src/")).toBe(false);
    expect(actions("uninstall-erase", true).get("src/")).toBe("remove");
  });

  it("an update replaces the program and, in a source folder, everything of hers", () => {
    expect(actions("update").get("App/")).toBe("replace");
    expect(actions("update", true).get("src/")).toBe("replace");
    expect(actions("update", true).get("config/kernel.yaml")).toBe("replace");
    expect(actions("update", true).get("config/")).toBe("keep");
    expect(actions("install").get("memory/")).toBe("make");
    expect(actions("reinstall").get("runtime/")).toBe("check");
  });
});

describe("the places of the runtimes", () => {
  it("have one place each, in the folder and known to the table, or are named as outside", () => {
    const ids = contract.RUNTIMES.map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const one of contract.RUNTIMES) {
      expect(one.place || one.outside?.length, one.id).toBeTruthy();
      for (const at of [one.place, ...(one.was ?? [])].filter(Boolean) as string[])
        expect(["install", "download"], `${one.id} ${at}`).toContain(kind(at));
      for (const at of one.outside ?? []) expect(at).toMatch(/^%[A-Za-z]+%\\/);
    }
  });
});

describe("Git and the package hold only what is hers", () => {
  let base = "";
  beforeEach(() => {
    base = makeTemp("friday-path-classes-");
  });
  afterEach(() => removeTemp(base));

  it("the updaters' own reader of .gitignore hides no shipped file and shows none of his", () => {
    const hidden = gitignoreMatcher(ROOT);
    expect((arrange.trackedFiles() ?? []).filter((file) => hidden(file))).toEqual([]);
    expect(ownerFiles.filter((file) => !hidden(file))).toEqual([".git/his own/मेरी file (1).json"]);
  });

  it.skipIf(!hasGit)("Git itself answers the same", () => {
    const asked = ownerFiles.filter((file) => !file.startsWith(".git/"));
    const said = spawnSync(
      "git",
      ["-c", "core.quotepath=off", "check-ignore", "--no-index", "-z", "--stdin"],
      {
        cwd: ROOT,
        input: asked.join("\0"),
        encoding: "utf8",
      },
    );
    expect(said.stdout.split("\0").filter(Boolean)).toEqual(asked);
  });

  it("the check finds a file without a class, one in his place, a double, a left-over name and a dead file", () => {
    // A small repository with the real contract and the real check in it.
    const put = (rel: string, body: string | Buffer) => {
      const file = path.join(base, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    };
    for (const rel of ["electron/friday-contract.cjs", "scripts/arrange-project.cjs"])
      put(rel, fs.readFileSync(path.join(ROOT, rel)));
    const bad: Record<string, string> = {
      "gadgets/a.cjs": "class",
      "skills/custom/x/skill.json": "place",
      "docs/One.txt": "double",
      "docs/notes - Copy.txt": "name",
      "electron/Helpers/x.cjs": "name",
      "memory/.gitkeep": "stray",
      "electron/nobody-calls-me.cjs": "unused",
    };
    for (const rel of Object.keys(bad)) put(rel, `// ${rel}\n`);
    put("docs/One.txt", "the same words");
    put("docs/two.txt", "the same words");
    put("my own notes/x.md", "his, not tracked, so nobody minds");
    const lines = () => {
      const run = spawnSync(process.execPath, ["scripts/arrange-project.cjs"], {
        cwd: base,
        encoding: "utf8",
      });
      expect(run.status).toBe(1);
      return run.stdout;
    };
    // Without .git the record of the last update says which files are FRIDAY's.
    const tracked = [...Object.keys(bad), "docs/two.txt"];
    put(
      "system/update-archive.json",
      JSON.stringify({ files: Object.fromEntries(tracked.map((f) => [f, "x"])) }),
    );
    const byRecord = lines();
    const expectAll = (out: string) => {
      for (const [rel, rule] of Object.entries(bad))
        expect(out, rel).toMatch(
          new RegExp(
            `${rule}\\s+${rel.split("/x.cjs")[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
          ),
        );
      expect(out).not.toContain("my own notes");
    };
    expectAll(byRecord);
    if (!hasGit) return;
    execFileSync("git", ["init", "-q"], { cwd: base });
    execFileSync("git", ["add", "-f", ...tracked], { cwd: base, stdio: "ignore" });
    expectAll(lines());
  });
});
