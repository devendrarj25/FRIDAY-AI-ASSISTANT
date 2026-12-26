import { describe, expect, it, vi } from "vitest";
import nodeFs from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const root = resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const paths = require_(resolve(root, "electron/friday-paths.cjs"));
const contract = require_(resolve(root, "electron/friday-contract.cjs"));

/**
 * Single-folder architecture: one selected folder is the canonical home of the
 * whole application. These tests guard that invariant at the source level so a
 * future change cannot quietly scatter FRIDAY data across the machine again.
 */
describe("canonical FRIDAY folder", () => {
  it("resolves every FRIDAY-owned area inside the selected root", () => {
    const home = process.platform === "win32" ? "C:\\FRIDAY-test" : "/tmp/friday-test-root";
    paths.setRoot(home);
    expect(paths.root()).toBe(resolve(home));
    for (const name of [
      "app",
      "config",
      "database",
      "memory",
      "models",
      "voices",
      "browser",
      "downloads",
      "sandbox",
      "logs",
      "backups",
      "runtime",
      "cache",
    ]) {
      expect(paths.dir(name).startsWith(resolve(home))).toBe(true);
    }
    paths.setRoot(null);
  });

  it("never invents a home folder when nothing has been selected", () => {
    paths.setRoot(null);
    expect(paths.hasRoot()).toBe(false);
    expect(paths.dir("config")).not.toContain("FRIDAY-test");
  });

  it("keeps FRIDAY subsystems on the path service instead of raw AppData joins", () => {
    for (const file of [
      "electron/screen-vision.cjs",
      "electron/browser-live.cjs",
      "electron/python.cjs",
    ]) {
      const source = readFileSync(resolve(root, file), "utf8");
      expect(source).toContain("friday-paths.cjs");
    }
  });

  it("does not guess a FRIDAY folder in the user's home from setup scripts", () => {
    for (const file of ["scripts/init-runtime.cjs", "scripts/env-registry.cjs"]) {
      const source = readFileSync(resolve(root, file), "utf8");
      expect(source).not.toMatch(/homedir\(\),\s*"FRIDAY"/);
      // The exe install location may still be probed; a *data* folder there may not.
      expect(source).not.toMatch(/APPDATA[^\n]*"FRIDAY",\s*"data"/);
    }
  });

  it("initialises the selected folder through ensureStructure, not a second list", () => {
    const source = readFileSync(resolve(root, "scripts/init-runtime.cjs"), "utf8");
    expect(source).toContain("friday-paths.cjs");
    expect(source).toContain("ensureStructure");
    expect(source).toContain("installBundledModel");
    expect(source).not.toMatch(/const folders = \[/);
  });

  it("creates nothing new when ensureStructure runs twice on the same root", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-ensure-twice-"));
    const first = paths.ensureStructure(folder);
    expect(first.created.length).toBeGreaterThan(0);
    const second = paths.ensureStructure(folder);
    expect(second.created).toEqual([]);
    // integrity.json asks only for folders that are made: a name of an older layout is not missing.
    paths.setRoot(folder);
    expect(paths.madeFolders()).toContain(join(folder, "memory"));
    expect(paths.madeFolders()).not.toContain(join(folder, "frontend"));
    expect(paths.madeFolders().filter((at: string) => !existsSync(at))).toEqual([]);
    paths.setRoot(null);
    rmSync(folder, { recursive: true, force: true });
  });

  it("does not rename the Git kernel/ or src/ trees into backend/ or frontend/", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-checkout-"));
    mkdirSync(join(folder, "kernel"));
    writeFileSync(join(folder, "kernel", "main.py"), "print('kernel')\n");
    writeFileSync(join(folder, "kernel", "requirements.txt"), "fastapi>=0.115\n");
    mkdirSync(join(folder, "src", "lib", "friday"), { recursive: true });
    mkdirSync(join(folder, "src", "routes"), { recursive: true });
    writeFileSync(join(folder, "src", "routes", "index.tsx"), "export {}\n");
    paths.setRoot(folder);
    expect(paths.dir("backend")).toBe(resolve(join(folder, "backend")));
    expect(paths.dir("frontend")).toBe(resolve(join(folder, "frontend")));
    const result = paths.ensureStructure(folder);
    paths.setRoot(null);
    expect(existsSync(join(folder, "kernel", "requirements.txt"))).toBe(true);
    expect(existsSync(join(folder, "kernel", "main.py"))).toBe(true);
    expect(existsSync(join(folder, "src", "routes"))).toBe(true);
    // Two empty folders of the older layout: known where they exist, not made any more.
    expect(existsSync(join(folder, "backend"))).toBe(false);
    expect(existsSync(join(folder, "frontend"))).toBe(false);
    expect(existsSync(join(folder, "kernel", "api"))).toBe(false);
    expect(result.migrated.some((row: { from: string }) => row.from === "kernel")).toBe(false);
    expect(result.migrated.some((row: { from: string }) => row.from === "src")).toBe(false);
    rmSync(folder, { recursive: true, force: true });
  });

  it("puts a stolen FastAPI tree back from backend/ to kernel/", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-stolen-kernel-"));
    mkdirSync(join(folder, "backend"));
    writeFileSync(join(folder, "backend", "main.py"), "print('kernel')\n");
    writeFileSync(join(folder, "backend", "requirements.txt"), "fastapi>=0.115\n");
    expect(paths.resolveKernelSource(folder)).toBe(resolve(join(folder, "backend")));
    const restored = paths.restoreCheckoutCollisions(folder);
    expect(restored).toEqual([{ from: "backend", to: "kernel" }]);
    expect(existsSync(join(folder, "kernel", "requirements.txt"))).toBe(true);
    expect(existsSync(join(folder, "backend", "requirements.txt"))).toBe(false);
    expect(paths.resolveKernelSource(folder)).toBe(resolve(join(folder, "kernel")));
    rmSync(folder, { recursive: true, force: true });
  });

  it("ensureStructure restores a stolen kernel and makes no second folder for it", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-stolen-ensure-"));
    mkdirSync(join(folder, "backend"));
    writeFileSync(join(folder, "backend", "main.py"), "print('kernel')\n");
    writeFileSync(join(folder, "backend", "requirements.txt"), "fastapi>=0.115\n");
    const result = paths.ensureStructure(folder);
    expect(result.restored).toEqual([{ from: "backend", to: "kernel" }]);
    expect(existsSync(join(folder, "kernel", "main.py"))).toBe(true);
    expect(existsSync(join(folder, "backend"))).toBe(false);
    expect(existsSync(join(folder, "kernel", "api"))).toBe(false);
    rmSync(folder, { recursive: true, force: true });
  });

  it("leaves his own folders with everyday names alone, in a new folder and in one FRIDAY already uses", () => {
    const his = [
      "kernel/api/note.txt",
      "src/main.js",
      "server/index.js",
      "ui/page.html",
      "tests/a.js",
      "documentation/x.md",
      "tmp/draft.txt",
      "temp/film.mkv",
      "db/dump.sql",
    ];
    for (const used of [false, true]) {
      const folder = mkdtempSync(join(tmpdir(), "friday-his-names-"));
      if (used) {
        paths.ensureStructure(folder);
        writeFileSync(join(folder, "workspace.json"), "{}");
      }
      for (const rel of his) {
        mkdirSync(join(folder, rel, ".."), { recursive: true });
        writeFileSync(join(folder, rel), rel);
      }
      const result = paths.ensureStructure(folder);
      expect(result.migrated).toEqual([]);
      for (const rel of his) expect(readFileSync(join(folder, rel), "utf8"), rel).toBe(rel);
      // FRIDAY's own stand beside them: nothing of hers is put into his, and his is not swept as her scratch.
      for (const rel of ["temporary/downloads", "database/backups"])
        expect(existsSync(join(folder, rel)), rel).toBe(true);
      expect(readdirSync(join(folder, "tmp"))).toEqual(["draft.txt"]);
      expect(readdirSync(join(folder, "db"))).toEqual(["dump.sql"]);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("still brings the database and the scratch folder of an older FRIDAY to their names", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-old-names-"));
    writeFileSync(join(folder, "workspace.json"), "{}");
    for (const rel of ["db/friday.sqlite3", "temp/old.bin"]) {
      mkdirSync(join(folder, rel, ".."), { recursive: true });
      writeFileSync(join(folder, rel), rel);
    }
    expect(paths.ensureStructure(folder).migrated).toEqual([
      { from: "db", to: "database" },
      { from: "temp", to: "temporary" },
    ]);
    expect(readFileSync(join(folder, "database", "friday.sqlite3"), "utf8")).toBe(
      "db/friday.sqlite3",
    );
    rmSync(folder, { recursive: true, force: true });
  });

  it("treats friday.sqlite3 and legacy friday.db as existing database data", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-existing-"));
    mkdirSync(join(folder, "database"));
    expect(paths.describeExisting(folder)).not.toContain("database");
    writeFileSync(join(folder, "database", "friday.sqlite3"), "x");
    expect(paths.describeExisting(folder)).toContain("database");
    rmSync(join(folder, "database", "friday.sqlite3"));
    writeFileSync(join(folder, "database", "friday.db"), "x");
    expect(paths.describeExisting(folder)).toContain("database");
    rmSync(folder, { recursive: true, force: true });
  });
});

/** Every entry under `folder` as `relative/path` (directories end in `/`), sorted. */
function treeOf(folder: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const rel = relative(folder, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        out.push(`${rel}/`);
        walk(full);
      } else out.push(rel);
    }
  };
  walk(folder);
  return out.sort();
}

describe("ensureStructure is idempotent and never destructive (D8)", () => {
  it("yields an identical tree when it runs twice", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-tree-twice-"));
    paths.ensureStructure(folder);
    const first = treeOf(folder);
    const second = paths.ensureStructure(folder);
    expect(treeOf(folder)).toEqual(first);
    expect(second.created).toEqual([]);
    expect(second.migrated).toEqual([]);
    rmSync(folder, { recursive: true, force: true });
  });

  it("uses a differently cased Models folder in place and never makes a second one", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-case-alias-"));
    mkdirSync(join(folder, "Models", "whisper"), { recursive: true });
    writeFileSync(join(folder, "Models", "whisper", "weights.bin"), "w");
    const result = paths.ensureStructure(folder);
    const names = readdirSync(folder).filter((name) => name.toLowerCase() === "models");
    expect(names).toEqual(["Models"]);
    expect(existsSync(join(folder, "Models", "whisper", "weights.bin"))).toBe(true);
    expect(result.created).not.toContain("models");
    expect(result.migrated).toEqual([]);
    paths.setRoot(folder);
    // A disk that tells the spellings apart must answer with the folder that exists; a disk that folds case
    // (Windows) may answer with either spelling, because both open the same single folder.
    const folds = existsSync(join(folder, "models"));
    const answered = paths.dir("models");
    expect(folds ? answered.toLowerCase() : answered).toBe(
      folds ? join(folder, "Models").toLowerCase() : join(folder, "Models"),
    );
    paths.setRoot(null);
    paths.ensureStructure(folder);
    expect(readdirSync(folder).filter((name) => name.toLowerCase() === "models")).toEqual([
      "Models",
    ]);
    rmSync(folder, { recursive: true, force: true });
  });

  it("finds an entry through a lowercase alias with one shared helper", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-find-entry-"));
    mkdirSync(join(folder, "Skills", "Core"), { recursive: true });
    expect(paths.findEntry(folder, "skills/core")).toBe(join(folder, "Skills", "Core"));
    expect(paths.findEntry(folder, "skills/core", { exact: true })).toBeNull();
    expect(paths.findEntry(folder, "Skills/Core", { exact: true })).toBe(
      join(folder, "Skills", "Core"),
    );
    expect(paths.findEntry(folder, "skills/missing")).toBeNull();
    rmSync(folder, { recursive: true, force: true });
  });

  it("never creates backend/ or frontend/ in a checkout-shaped root", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-checkout-shaped-"));
    writeFileSync(join(folder, "package.json"), "{}\n");
    mkdirSync(join(folder, "src"));
    mkdirSync(join(folder, "kernel"));
    writeFileSync(join(folder, "kernel", "notes.txt"), "kept");
    const result = paths.ensureStructure(folder);
    expect(existsSync(join(folder, "backend"))).toBe(false);
    expect(existsSync(join(folder, "frontend"))).toBe(false);
    expect(existsSync(join(folder, "kernel", "notes.txt"))).toBe(true);
    expect(existsSync(join(folder, "src"))).toBe(true);
    expect(result.created).not.toContain("backend");
    expect(result.created).not.toContain("frontend");
    expect(result.migrated).toEqual([]);
    expect(existsSync(join(folder, "models"))).toBe(true);
    rmSync(folder, { recursive: true, force: true });
  });

  it("counts a symlinked or dangling child as existing and leaves it alone", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-link-child-"));
    const outside = mkdtempSync(join(tmpdir(), "friday-link-target-"));
    writeFileSync(join(outside, "keep.txt"), "kept");
    symlinkSync(outside, join(folder, "downloads"), "junction");
    symlinkSync(join(outside, "gone"), join(folder, "logs"), "junction");
    const result = paths.ensureStructure(folder);
    expect(lstatSync(join(folder, "downloads")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(folder, "logs")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    expect(existsSync(join(outside, "gone"))).toBe(false);
    expect(result.created).not.toContain("downloads");
    expect(result.created).not.toContain("logs");
    expect(result.existing).toContain("downloads");
    expect(result.existing).toContain("logs");
    rmSync(folder, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("never removes or renames away anything that was already there", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-nothing-removed-"));
    const seed: Record<string, string> = {
      "models/a.bin": "a",
      "Memory/m.db": "m",
      "Config/friday-settings.json": "{}",
      "custom-user-folder/note.txt": "n",
      "skills/mine/skill.md": "s",
      "loose.txt": "l",
    };
    for (const [rel, body] of Object.entries(seed)) {
      mkdirSync(join(folder, rel, ".."), { recursive: true });
      writeFileSync(join(folder, rel), body);
    }
    const before = treeOf(folder);
    paths.ensureStructure(folder);
    const after = new Set(treeOf(folder));
    for (const entry of before) expect(after.has(entry)).toBe(true);
    for (const [rel, body] of Object.entries(seed)) {
      expect(readFileSync(join(folder, rel), "utf8")).toBe(body);
    }
    rmSync(folder, { recursive: true, force: true });
  });
});

/** A disk that tells `Models` from `models` (Linux). Windows and macOS fold case, so these cases do not apply. */
const caseSensitive = (() => {
  const probe = mkdtempSync(join(tmpdir(), "friday-case-probe-"));
  try {
    writeFileSync(join(probe, "a"), "x");
    return !existsSync(join(probe, "A"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

describe("path service: one scan, alias order, links and checkout roots", () => {
  it("dir() reads the root once per call, not once per missing candidate", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-dir-scan-"));
    for (let i = 0; i < 40; i += 1) mkdirSync(join(folder, `entry-${i}`));
    paths.setRoot(folder);
    const spy = vi.spyOn(nodeFs, "readdirSync");
    try {
      for (const name of ["backend", "models", "installer", "logs"]) {
        spy.mockClear();
        const found = paths.dir(name);
        expect(found.startsWith(resolve(folder))).toBe(true);
        const rootScans = spy.mock.calls.filter(
          (call) => resolve(String(call[0])) === resolve(folder),
        );
        expect(rootScans.length).toBeLessThanOrEqual(1);
      }
    } finally {
      spy.mockRestore();
      paths.setRoot(null);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.skipIf(!caseSensitive)(
    "migrates data/models even when a differently cased Models folder exists, and keeps both folders' files",
    () => {
      const folder = mkdtempSync(join(tmpdir(), "friday-both-models-"));
      mkdirSync(join(folder, "Models"), { recursive: true });
      writeFileSync(join(folder, "Models", "upper.bin"), "upper");
      mkdirSync(join(folder, "data", "models"), { recursive: true });
      writeFileSync(join(folder, "data", "models", "legacy.bin"), "legacy");
      paths.setRoot(folder);
      // The alias order wins: the real second store comes before the case-only spelling.
      expect(paths.dir("models")).toBe(join(folder, "data", "models"));
      const result = paths.ensureStructure(folder);
      paths.setRoot(null);
      expect(result.migrated).toContainEqual({ from: "data/models", to: "models" });
      expect(readFileSync(join(folder, "models", "legacy.bin"), "utf8")).toBe("legacy");
      expect(readFileSync(join(folder, "Models", "upper.bin"), "utf8")).toBe("upper");
      rmSync(folder, { recursive: true, force: true });
    },
  );

  it("still never moves a case-only spelling and never leaves two models folders on a folding disk", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-case-only-"));
    mkdirSync(join(folder, "Models"), { recursive: true });
    writeFileSync(join(folder, "Models", "m.bin"), "m");
    const result = paths.ensureStructure(folder);
    expect(result.migrated).toEqual([]);
    expect(readFileSync(join(folder, "Models", "m.bin"), "utf8")).toBe("m");
    expect(readdirSync(folder).filter((name) => name.toLowerCase() === "models")).toEqual([
      "Models",
    ]);
    rmSync(folder, { recursive: true, force: true });
  });

  it("verifyRoot reports a folder whose real path is outside the root", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-verify-link-"));
    const outside = mkdtempSync(join(tmpdir(), "friday-verify-outside-"));
    mkdirSync(join(folder, "memory"));
    symlinkSync(outside, join(folder, "downloads"), "junction");
    symlinkSync(join(outside, "gone"), join(folder, "logs"), "junction");
    const verdict = paths.verifyRoot(folder);
    expect(verdict.ok).toBe(true);
    expect([...verdict.outside].sort()).toEqual(["downloads", "logs"]);
    expect(paths.verifyRoot(mkdtempSync(join(tmpdir(), "friday-verify-clean-"))).outside).toEqual(
      [],
    );
    rmSync(folder, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("never creates a folder through a link, whether its target is inside or outside the root", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-no-through-"));
    const outside = mkdtempSync(join(tmpdir(), "friday-no-through-out-"));
    symlinkSync(outside, join(folder, "updates"), "junction");
    symlinkSync(outside, join(folder, "tools"), "junction");
    const result = paths.ensureStructure(folder);
    expect(readdirSync(outside)).toEqual([]);
    expect(lstatSync(join(folder, "updates")).isSymbolicLink()).toBe(true);
    expect(result.created.some((entry: string) => /^(updates|tools)\//.test(entry))).toBe(false);
    expect(result.existing).toContain("updates");
    paths.ensureStructure(folder);
    expect(readdirSync(outside)).toEqual([]);
    rmSync(folder, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  /** A folder that holds FRIDAY's source code too, as the owner has it. */
  const sourceFolder = (name: string, bom = "") => {
    const folder = join(mkdtempSync(join(tmpdir(), "friday-source-")), name);
    mkdirSync(folder);
    writeFileSync(join(folder, "package.json"), `${bom}${JSON.stringify({ name: "friday" })}\n`);
    for (const top of ["src", "kernel", "docs", "scripts"]) mkdirSync(join(folder, top));
    return folder;
  };

  it("makes the whole tree in the CMD folder, whatever its name, and again nothing the second time", () => {
    for (const name of [
      "मेरा FRIDAY & App (1)",
      "my friday (2)",
      "App",
      "x",
      "FRIDAY".padEnd(80, "-long"),
    ]) {
      const folder = sourceFolder(name);
      const result = paths.ensureStructure(folder);
      expect(result.failed).toEqual([]);
      for (const rel of contract.requiredFolders())
        expect(lstatSync(join(folder, ...rel.split("/"))).isDirectory(), rel).toBe(true);
      // No folder of an older layout, and nothing in the source folders that the table does not name.
      for (const none of ["backend", "frontend", "providers", "docs/Docs", "src/lib"])
        expect(existsSync(join(folder, none)), none).toBe(false);
      const before = treeOf(folder);
      const again = paths.ensureStructure(folder);
      expect(again.created).toEqual([]);
      expect(again.guide).toBe(false);
      expect(treeOf(folder)).toEqual(before);
      rmSync(join(folder, ".."), { recursive: true, force: true });
    }
  });

  it("renames nothing of his in a source folder: a new place is made beside his folder", () => {
    const folder = sourceFolder("source", "\uFEFF");
    const his = {
      "tmp/note.txt": "t",
      "tests/mine.py": "p",
      "data/tasks/list.json": "[]",
      "config/browser/profile.json": "{}",
      "Projects/house/plan.txt": "h",
    };
    for (const [rel, body] of Object.entries(his)) {
      mkdirSync(join(folder, rel, ".."), { recursive: true });
      writeFileSync(join(folder, rel), body);
    }
    const result = paths.ensureStructure(folder);
    expect(result.migrated).toEqual([]);
    for (const [rel, body] of Object.entries(his))
      expect(readFileSync(join(folder, rel), "utf8"), rel).toBe(body);
    // His `tmp` is no scratch of FRIDAY's: hers is made beside it, under the name the service and the sweep use too.
    expect(existsSync(join(folder, "tmp", "downloads"))).toBe(false);
    expect(existsSync(join(folder, "temporary", "downloads"))).toBe(true);
    expect(readdirSync(folder).filter((name) => name.toLowerCase() === "projects")).toHaveLength(1);
    rmSync(join(folder, ".."), { recursive: true, force: true });
  });

  it("names a folder it could not make and goes on with the others", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-failed-"));
    writeFileSync(join(folder, "library"), "a file of his with that name");
    const result = paths.ensureStructure(folder);
    expect(result.failed.map((row: { path: string }) => row.path)).toContain("library/items");
    expect(readFileSync(join(folder, "library"), "utf8")).toBe("a file of his with that name");
    expect(existsSync(join(folder, "workspace"))).toBe(true);
    rmSync(folder, { recursive: true, force: true });
  });
});

describe("FRIDAY-FOLDERS.txt", () => {
  const NAME = contract.FOLDERS_TEXT;
  it("says where his things are, from the one table, without any path of this PC", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-guide-"));
    expect(paths.ensureStructure(folder).guide).toBe(true);
    const text = readFileSync(join(folder, NAME), "utf8");
    expect(text.startsWith("\uFEFF")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text).not.toContain(folder);
    expect(text).not.toMatch(/[A-Z]:\\/);
    for (const row of contract.folderMap("owner").filter((one: { make?: boolean }) => one.make))
      expect(text).toContain(`${row.path.replace(/\//g, "\\")} `);
    for (const group of ["state", "config", "security", "models", "library", "projects"])
      expect(text.split("WHAT HAPPENS TO THEM")[0]).toContain(`  ${group}\\`);
    rmSync(folder, { recursive: true, force: true });
  });

  it("is made new when it is gone or changed, and left alone when it is a link or a folder", () => {
    const folder = mkdtempSync(join(tmpdir(), "friday-guide-again-"));
    paths.ensureStructure(folder);
    const text = readFileSync(join(folder, NAME), "utf8");
    writeFileSync(join(folder, NAME), "old");
    paths.ensureStructure(folder);
    expect(readFileSync(join(folder, NAME), "utf8")).toBe(text);
    const outside = join(mkdtempSync(join(tmpdir(), "friday-guide-out-")), "x.txt");
    writeFileSync(outside, "his");
    rmSync(join(folder, NAME));
    symlinkSync(outside, join(folder, NAME));
    expect(paths.ensureStructure(folder).guide).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("his");
    rmSync(join(folder, NAME));
    mkdirSync(join(folder, NAME));
    expect(paths.ensureStructure(folder).guide).toBe(false);
    rmSync(folder, { recursive: true, force: true });
  });
});

describe("the installer's registry pointer in the app (async read)", () => {
  type Attempt = { kind: string; file: string; args: string[] };
  type Done = (err: Error | null, stdout?: Buffer) => void;
  const HINDI = "C:\\Users\\\u0926\u0947\u0935\\FRIDAY";
  const regText = (value: string) =>
    Buffer.from(
      `\r\nHKEY_CURRENT_USER\\Software\\FRIDAY\r\n    WorkspacePath    REG_SZ    ${value}\r\n`,
    );
  const fakeExec =
    (answers: Record<string, Buffer | "error" | "hang">, log: string[] = []) =>
    (file: string, args: string[], options: Record<string, unknown>, done: Done) => {
      const attempt = (paths.workspaceRegistryAttempts() as Attempt[]).find(
        (item) => item.file === file && item.args.join(" ") === args.join(" "),
      );
      log.push(attempt ? attempt.kind : "unknown");
      expect(options["windowsHide"]).toBe(true);
      expect(options["encoding"]).toBe("buffer");
      const answer = answers[attempt?.kind ?? ""];
      if (answer === "hang") return;
      if (!answer || answer === "error") return done(new Error("failed"));
      done(null, answer);
    };

  it("returns the Hindi folder from the UTF-8 console read in one attempt", async () => {
    const log: string[] = [];
    const found = await paths.readRegistryWorkspace({
      execFile: fakeExec({ "utf8-console": regText(HINDI) }, log),
    });
    expect(found).toBe(HINDI);
    // All three reads start together; the first clean answer wins.
    expect(log).toEqual(["utf8-console", "powershell", "plain"]);
  });

  it("goes on to PowerShell Base64 when the console read is garbled or fails", async () => {
    const b64 = Buffer.from(Buffer.from(HINDI, "utf8").toString("base64"));
    for (const first of [regText("C:\\Users\\??\\FRIDAY"), "error" as const]) {
      const log: string[] = [];
      const found = await paths.readRegistryWorkspace({
        execFile: fakeExec({ "utf8-console": first, powershell: b64 }, log),
      });
      expect(found).toBe(HINDI);
      expect(log).toEqual(["utf8-console", "powershell", "plain"]);
    }
  });

  it("falls back to the plain read, and to null when nothing answers or a call hangs", async () => {
    expect(
      await paths.readRegistryWorkspace({ execFile: fakeExec({ plain: regText("D:\\FRIDAY") }) }),
    ).toBe("D:\\FRIDAY");
    expect(await paths.readRegistryWorkspace({ execFile: fakeExec({}) })).toBeNull();
    vi.useFakeTimers();
    try {
      const pending = paths.readRegistryWorkspace({
        execFile: fakeExec({ "utf8-console": "hang", powershell: "hang", plain: "hang" }),
        timeoutMs: 100,
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for a slow read when another one already gave a clean answer", async () => {
    vi.useFakeTimers();
    try {
      const found = paths.readRegistryWorkspace({
        execFile: fakeExec({
          "utf8-console": "hang",
          powershell: "hang",
          plain: regText("D:\\FRIDAY"),
        }),
      });
      // No timer is advanced: the plain read answered and that settles the whole read.
      expect(await found).toBe("D:\\FRIDAY");
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a clean answer over a garbled one that came first, and keeps the garbled one only as the last resort", async () => {
    const garbled = regText("C:\\Users\\??\\FRIDAY");
    const b64 = Buffer.from(Buffer.from(HINDI, "utf8").toString("base64"));
    expect(
      await paths.readRegistryWorkspace({
        execFile: fakeExec({ "utf8-console": garbled, plain: garbled, powershell: b64 }),
      }),
    ).toBe(HINDI);
    expect(
      await paths.readRegistryWorkspace({ execFile: fakeExec({ "utf8-console": garbled }) }),
    ).toBe("C:\\Users\\??\\FRIDAY");
  });

  it("settles within one timeout when every read hangs, and at once when every read is empty", async () => {
    vi.useFakeTimers();
    try {
      let settledAt = -1;
      const started = Date.now();
      const all = paths
        .readRegistryWorkspace({
          execFile: fakeExec({ "utf8-console": "hang", powershell: "hang", plain: "hang" }),
          timeoutMs: 4000,
        })
        .then((value: string | null) => {
          settledAt = Date.now() - started;
          return value;
        });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await all).toBeNull();
      expect(settledAt).toBeLessThanOrEqual(5000);
      expect(await paths.readRegistryWorkspace({ execFile: fakeExec({}) })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the app's own root beats a different recorded pointer", () => {
  const present =
    (...names: string[]) =>
    (target: string) =>
      names.includes(target);

  it("names the folder the program runs from when its data sits beside it", () => {
    expect(
      paths.ownRoot({
        execPath: "D:\\FRIDAY\\App\\FRIDAY.exe",
        platform: "win32",
        exists: present("D:\\FRIDAY\\database"),
      }),
    ).toBe("D:\\FRIDAY");
    expect(
      paths.ownRoot({
        execPath: "D:\\Any Name\\TestApp\\FRIDAY.exe",
        platform: "win32",
        exists: present("D:\\Any Name\\root.json"),
      }),
    ).toBe("D:\\Any Name");
  });

  it("names nothing for a program folder with no data beside it, another folder name, a drive root or another OS", () => {
    const none = () => false;
    const call = (execPath: string, platform = "win32", exists: (t: string) => boolean = none) =>
      paths.ownRoot({ execPath, platform, exists });
    expect(call("D:\\FRIDAY\\App\\FRIDAY.exe")).toBe("");
    expect(call("D:\\FRIDAY\\bin\\FRIDAY.exe", "win32", () => true)).toBe("");
    expect(call("D:\\App\\FRIDAY.exe", "win32", () => true)).toBe("");
    expect(call("/opt/FRIDAY/App/FRIDAY", "linux", () => true)).toBe("");
    expect(call("")).toBe("");
  });

  it("compares folder spellings without case or a trailing backslash", () => {
    expect(paths.sameFolder("D:\\FRIDAY\\", "d:\\friday")).toBe(true);
    expect(paths.sameFolder("D:\\FRIDAY", "D:\\FRIDAY-AI-ASSISTANT")).toBe(false);
    expect(paths.sameFolder("D:\\FRIDAY", null)).toBe(false);
  });

  it("publishes the app's own folder before the registry pointer is read, repairs the pointer behind it and never deletes the old data", () => {
    const main = nodeFs.readFileSync(resolve(root, "electron/main.cjs"), "utf8");
    const repair = main.slice(
      main.indexOf("async function repairWorkspacePointer"),
      main.indexOf("async function resolveWorkspaceRoot"),
    );
    const resolver = main.slice(
      main.indexOf("async function resolveWorkspaceRoot"),
      main.indexOf("function getWorkspaceRoot"),
    );
    // The own folder is the root as soon as it is known; the registry is not on that road any more.
    const ownAt = resolver.indexOf("paths.ownRoot(");
    const publishOwn = resolver.indexOf("return publish(own);");
    const awaitedRegistry = resolver.indexOf("await readRegistryWorkspace()");
    expect(ownAt).toBeGreaterThan(-1);
    expect(publishOwn).toBeGreaterThan(ownAt);
    expect(publishOwn).toBeLessThan(awaitedRegistry);
    expect(awaitedRegistry).toBeLessThan(resolver.indexOf("if (fromRegistry) {"));
    expect(resolver).toContain("void repairWorkspacePointer(own, recorded, settled);");
    expect(resolver).toContain("PORTABLE_RUN ?");
    // The pointer is rewritten to the own folder after the registry read, with the same log line as before.
    expect(repair.indexOf("await readRegistryWorkspace()")).toBeGreaterThan(-1);
    expect(repair.indexOf("writeRegistryWorkspace(own)")).toBeGreaterThan(
      repair.indexOf("await readRegistryWorkspace()"),
    );
    expect(repair).toContain("is left as it is (its data is not moved or deleted)");
    expect(repair).toContain("paths.sameFolder(own, fromRegistry)");
    expect(`${repair}${resolver}`).not.toMatch(/rmSync|unlink|rmdir/);
  });
});

describe("a saved pointer that names the program's own files", () => {
  it("is read as the folder that holds App, rewritten to it at start, and nothing is moved", () => {
    const main = nodeFs.readFileSync(resolve(root, "electron/main.cjs"), "utf8");
    const resolver = main.slice(
      main.indexOf("async function resolveWorkspaceRoot"),
      main.indexOf("function getWorkspaceRoot"),
    );
    const healer = resolver.slice(resolver.indexOf("const healed = (value, where) => {"));
    expect(healer).toContain("paths.programPointerRoot(value)");
    // The registry pointer and the settings pointer both pass through it, after the sandbox and existence checks.
    expect(resolver).toContain('healed(settled(await readRegistryWorkspace()), "registry")');
    expect(resolver).toContain('healed(settled(readSettings().workspaceRoot), "settings")');
    // The folder that holds App is used and the pointer that named program files is rewritten to it.
    expect(healer).toMatch(/if \(where === "registry"\) writeRegistryWorkspace\(home\);/);
    expect(healer).toMatch(
      /else writeSettings\(\{ \.\.\.readSettings\(\), workspaceRoot: home \}\);/,
    );
    // Program files of a portable run name no folder: FRIDAY asks instead of using them.
    expect(healer).toMatch(/if \(!home\) \{[\s\S]*?return null;/);
    expect(healer.slice(0, healer.indexOf("const fromRegistry"))).not.toMatch(
      /rmSync|unlink|rmdir|renameSync/,
    );
  });

  it("maps <root>\\App\\resources and the program folder to <root>, and leaves data inside App alone", () => {
    const disk = new Set(
      [
        "D:\\FRIDAY-AI-ASSISTANT\\App\\FRIDAY.exe",
        "D:\\FRIDAY-AI-ASSISTANT\\App\\resources\\app.asar",
        "D:\\Old\\App\\FRIDAY.exe",
        "D:\\Old\\App\\data\\database\\friday.sqlite3",
        "C:\\Users\\me\\AppData\\Local\\Temp\\2abc\\resources\\app.asar",
      ].map((file) => file.toLowerCase()),
    );
    const read = (value: string) =>
      paths.programPointerRoot(value, {
        platform: "win32",
        exists: (p: string) => disk.has(p.toLowerCase()),
      });
    expect(read("D:\\FRIDAY-AI-ASSISTANT\\App\\resources")).toEqual({
      root: "D:\\FRIDAY-AI-ASSISTANT",
    });
    expect(read("D:\\FRIDAY-AI-ASSISTANT\\App\\resources\\scripts")).toEqual({
      root: "D:\\FRIDAY-AI-ASSISTANT",
    });
    expect(read("D:\\FRIDAY-AI-ASSISTANT\\App")).toEqual({ root: "D:\\FRIDAY-AI-ASSISTANT" });
    expect(read("D:\\FRIDAY-AI-ASSISTANT")).toBeNull();
    expect(read("D:\\Old\\App\\data")).toBeNull();
    expect(read("C:\\Users\\me\\AppData\\Local\\Temp\\2abc\\resources")).toEqual({ root: "" });
    expect(read("")).toBeNull();
  });
});
