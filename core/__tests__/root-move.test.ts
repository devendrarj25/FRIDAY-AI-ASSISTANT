/**
 * FRIDAY · change of the FRIDAY folder: copy, compare, and only then the change. Real files, real SQLite, folders whose
 * names hold spaces, Hindi and signs.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Any = any;
const require_ = createRequire(import.meta.url);
const move = require_("../../electron/root-move.cjs") as Any;
const paths = require_("../../electron/friday-paths.cjs") as Any;
const contract = require_("../../electron/friday-contract.cjs") as Any;

let base = "";
let from = "";
let to = "";
const put = (root: string, rel: string, body: string | Buffer = rel) => {
  const full = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
  return full;
};
const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");
const has = (root: string, rel: string) => fs.existsSync(path.join(root, ...rel.split("/")));
/** Every file below a folder with its content. */
const contents = (root: string) => {
  const out: Record<string, string> = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true }) as Any[]) {
    const full = path.join(entry.parentPath, entry.name);
    if (entry.isFile())
      out[path.relative(root, full).replace(/\\/g, "/")] = fs.readFileSync(full, "latin1");
  }
  return out;
};
const HIS = [
  "state/friday.chat.v1.json",
  "config/friday-settings.json",
  "config/provider-keys.json",
  "security/voiceprint.json",
  "memory/daily/2026-12-26.md",
  "brain-data/personality/identity.txt",
  "library/items/फ़ोटो (1).png",
  "plugins/installed/mine/index.cjs",
  "skills/custom/mine/SKILL.md",
  "logs/agent-undo/a.json",
  "glossary/learned.json",
  "models/local/mine.gguf",
  "runtime/.venv/pyvenv.cfg",
];
const SHIPPED = require_("../../electron/legacy-items.json").shipped as Record<string, Any>;
const HERS = Object.keys(SHIPPED["plugins/core"])[0]!;
const NOT_COPIED = [
  "logs/main.log",
  "cache/x.bin",
  "installer/installers/FRIDAY-Setup.exe",
  "App/FRIDAY.exe",
  `plugins/core/${HERS}/index.cjs`,
  "backup/releases/1/x.json",
  "temporary/y",
];
const quick = { waits: [1, 1], free: async () => Number.MAX_SAFE_INTEGER };

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-root-move-"));
  from = path.join(base, "my friday (2)");
  to = path.join(base, "मेरा FRIDAY & App (1)");
  fs.mkdirSync(from);
  fs.mkdirSync(to);
  for (const rel of [...HIS, ...NOT_COPIED]) put(from, rel);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("copyOwn", () => {
  it("brings everything of his, nothing of hers and nothing that can be made again, and leaves the old folder as it was", async () => {
    put(from, "holiday.txt");
    const before = contents(from);
    paths.ensureStructure(to);
    const report = await move.copyOwn(from, to, quick);
    expect(report.failed).toEqual([]);
    expect(report.ok).toBe(true);
    for (const rel of HIS) expect(read(to, rel), rel).toBe(rel);
    for (const rel of NOT_COPIED) expect(has(to, rel), rel).toBe(false);
    expect(report.unknown).toEqual(["holiday.txt"]);
    expect(report.files).toBe(HIS.length);
    const after = contents(from);
    delete after["system/root-move.json"];
    expect(after).toEqual(before);
    expect(Object.keys(contents(to)).filter((name) => name.includes("partial"))).toEqual([]);
  });

  it("carries one file of every class that goes along, and of no other", async () => {
    const rows = contract.PATHS.filter((row: Any) => row.path.endsWith("/"));
    for (const row of rows) put(from, `${row.path}zz-probe.bin`, row.path);
    await move.copyOwn(from, to, quick);
    for (const row of rows) {
      const fits = contract.classOf(`${row.path}zz-probe.bin`);
      expect(has(to, `${row.path}zz-probe.bin`), row.path).toBe(
        // What lies between the built-in items and is none of them is his.
        (fits.move ?? contract.KINDS[fits.kind].move) || row.path.slice(0, -1) in SHIPPED,
      );
    }
  });

  it("carries his item from between FRIDAY's own, his edited settings file and any name of his; names what it leaves", async () => {
    const released = Object.keys(SHIPPED["skills/core"])[0]!;
    const his = [
      "skills/core/mera-skill/SKILL.md",
      "skills/core/mera-skill/data/list.json",
      "tools/developer/mytool/manifest.json",
      "workflows/core/note.txt",
      "library/items/notes-shm",
      "backend/server.js",
    ];
    for (const rel of his) put(from, rel);
    put(from, "config/kernel.yaml", "automation:\n  mine: true\n");
    const same = fs.readFileSync(path.join(__dirname, "../../config/models.yaml"));
    put(from, "config/models.yaml", same);
    // Hers, and changed by hand: not carried as his, but he is told.
    put(from, `skills/core/${released}/SKILL.md`, "---\nname: x\ndescription: y\n---\nmine");
    const left = [
      "docs/tax.txt",
      "core/mine.ts",
      "releases/song.mp3",
      "package.json",
      "holiday.txt",
    ];
    for (const rel of left) put(from, rel);
    fs.symlinkSync(path.join(base, "elsewhere"), path.join(from, "training"), "junction");
    const report = await move.copyOwn(from, to, quick);
    expect(report.ok).toBe(true);
    for (const rel of his) expect(read(to, rel), rel).toBe(rel);
    expect(read(to, "config/kernel.yaml")).toContain("mine: true");
    // One he never touched comes new with the program.
    expect(has(to, "config/models.yaml")).toBe(false);
    expect(has(to, `skills/core/${released}`)).toBe(false);
    expect([...report.stays].sort()).toEqual(
      [
        "backup/",
        "core/mine.ts",
        "docs/",
        "holiday.txt",
        "package.json",
        `plugins/core/${HERS}`,
        "releases/",
        `skills/core/${released}`,
        "training",
      ].sort(),
    );
    // The page names it: he removes the old folder himself after this.
    const page = fs.readFileSync(path.join(__dirname, "../../src/lib/friday/desktop.ts"), "utf8");
    expect(page).toContain("Not copied, only in the old folder:");
    expect(fs.readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8")).toContain(
      "...copied });",
    );
  });

  const REPO = path.resolve(__dirname, "../..");
  it.skipIf(!fs.existsSync(path.join(REPO, ".git")))(
    "calls no tracked item or setting of FRIDAY's source folder his",
    async () => {
      const own = await move.listOwn(REPO);
      const tree = /^(?:agents|skills|tools|modules|plugins|workflows|config)\//;
      const { execFileSync } = require_("node:child_process");
      const tracked = new Set(
        String(execFileSync("git", ["ls-files"], { cwd: REPO, maxBuffer: 1 << 26 })).split("\n"),
      );
      expect(own.files.filter((file: Any) => tree.test(file.rel) && tracked.has(file.rel))).toEqual(
        [],
      );
    },
  );

  it("asks a database whether it is whole, with what still waits in its -wal, and lets nothing of another one lie beside it", async () => {
    const file = path.join(from, "database", "friday.sqlite3");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const open = new DatabaseSync(file);
    open.exec("PRAGMA journal_mode=WAL; CREATE TABLE chats(t TEXT)");
    open.prepare("INSERT INTO chats VALUES (?)").run("नमस्ते");
    expect(fs.statSync(`${file}-wal`).size).toBeGreaterThan(0);
    put(to, "database/friday.sqlite3-wal", "left over from another database");
    const report = await move.copyOwn(from, to, quick);
    open.close();
    expect(report.failed).toEqual([]);
    const copy = new DatabaseSync(path.join(to, "database", "friday.sqlite3"));
    expect(copy.prepare("SELECT t FROM chats").all()).toEqual([{ t: "नमस्ते" }]);
    copy.close();
    expect(read(report.setAside, "database/friday.sqlite3-wal")).toBe(
      "left over from another database",
    );
  });

  it("does not switch for a copied database that is not whole, and names one that was damaged before", async () => {
    const file = path.join(from, "database", "friday.sqlite3");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    new DatabaseSync(file).close();
    fs.writeFileSync(file, Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(4096)]));
    const damaged = await move.copyOwn(from, to, quick);
    expect(damaged.ok).toBe(true);
    expect(damaged.notes[0]).toContain("friday.sqlite3 was already damaged");
    const bad = await move.copyOwn(from, to, {
      ...quick,
      check: async (name: string) => (name.startsWith(to) ? "row 1 missing" : "ok"),
    });
    expect(bad.ok).toBe(false);
    expect(bad.failed[0].error).toContain("row 1 missing");
  });

  it("puts another file that has the name aside, never over it", async () => {
    put(to, "state/friday.chat.v1.json", "chats of the other folder");
    const report = await move.copyOwn(from, to, { ...quick, now: () => 7 });
    expect(read(to, "state/friday.chat.v1.json")).toBe("state/friday.chat.v1.json");
    expect(read(to, "backup/before-copy-7/state/friday.chat.v1.json")).toBe(
      "chats of the other folder",
    );
    expect(report.setAside).toContain("before-copy-7");
  });

  it("finds what was written or removed while it copied", async () => {
    let pass = 0;
    const wal = put(from, "database/x.sqlite3-wal", "w");
    const report = await move.copyOwn(from, to, {
      ...quick,
      idle: async () => {
        pass += 1;
        if (pass !== 2) return;
        put(from, "state/friday.chat.v1.json", "one more message");
        fs.rmSync(wal);
      },
    });
    expect(report.ok).toBe(true);
    expect(read(to, "state/friday.chat.v1.json")).toBe("one more message");
    expect(has(to, "database/x.sqlite3-wal")).toBe(false);
  });

  it("says when the data never comes to rest", async () => {
    let n = 0;
    const report = await move.copyOwn(from, to, {
      ...quick,
      idle: async () => void put(from, "state/busy.json", "x".repeat((n += 1))),
    });
    expect(report.ok).toBe(false);
    expect(report.failed[0].error).toContain("kept changing");
  });

  it("stops for a full drive before it writes anything", async () => {
    const report = await move.copyOwn(from, to, { ...quick, free: async () => 1024 });
    expect(report.ok).toBe(false);
    expect(report.failed[0].error).toMatch(/free and the data needs/);
    expect(contents(to)).toEqual({});
  });

  it("refuses a folder inside the old one, and a link on the way", async () => {
    const inner = path.join(from, "workspace", "new");
    fs.mkdirSync(inner, { recursive: true });
    expect((await move.copyOwn(from, inner, quick)).failed[0].error).toContain("lies inside");
    expect(move.unfinished(from)).toBeNull();
    const elsewhere = path.join(base, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(to, "memory"), "junction");
    const report = await move.copyOwn(from, to, quick);
    expect(report.ok).toBe(false);
    expect(report.failed[0].error).toContain("is a link");
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it("goes on after a cut: the half file is written again, what arrived is kept", async () => {
    // Cut before the change: some files are there, one is half under its temporary name.
    const cut = await move.copyOwn(from, to, {
      ...quick,
      onProgress: ({ folder }: Any) => {
        if (folder === "state") throw new Error("power cut");
      },
    });
    expect(cut.ok).toBe(false);
    expect(move.unfinished(from)).toMatchObject({ to });
    expect(move.follow(from)).toBe(from);
    put(to, "state/friday.chat.v1.json.copy.partial", "half");
    const kept = path.join(to, "models", "local", "mine.gguf");
    put(to, "models/local/mine.gguf", "models/local/mine.gguf");
    const time = fs.statSync(path.join(from, "models", "local", "mine.gguf")).mtime;
    fs.utimesSync(kept, time, time);
    const inode = fs.statSync(kept).ino;
    const again = await move.copyOwn(from, to, quick);
    expect(again.ok).toBe(true);
    expect(fs.statSync(kept).ino).toBe(inode);
    expect(read(to, "state/friday.chat.v1.json")).toBe("state/friday.chat.v1.json");
    expect(has(to, "state/friday.chat.v1.json.copy.partial")).toBe(false);
    move.settle(from, to, { copied: true });
    expect(move.unfinished(from)).toBeNull();
    expect(move.follow(from)).toBe(to);
  });
});

describe("where the data is now", () => {
  it("follows the folders he chose in turn, ends a circle, and starts again when he comes back", () => {
    const third = path.join(base, "third");
    fs.mkdirSync(third);
    move.settle(from, to);
    move.settle(to, third);
    expect(move.follow(from)).toBe(third);
    move.settle(third, from);
    expect(move.follow(from)).toBe(from);
    expect(move.follow(to)).toBe(from);
    fs.writeFileSync(move.journalFile(from), JSON.stringify({ schema: 1, phase: "moved", to }));
    expect(move.follow(from)).toBe(from);
  });

  it("a damaged journal changes nothing", () => {
    put(from, "system/root-move.json", "{");
    expect(move.follow(from)).toBe(from);
    expect(move.unfinished(from)).toBeNull();
  });
});

describe("changeFridayFolder in the main process", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8");
  const functionText = (name: string) => {
    const start = source.indexOf(`async function ${name}(`);
    expect(start, name).toBeGreaterThan(0);
    return source.slice(start, source.indexOf("\n}\n", start) + 2);
  };

  /** The real function with recorders around it; `copy` is what the copy answers. */
  const harness = (copy: Any, ownRoot = "") => {
    const calls: string[] = [];
    const note =
      (name: string, answer?: Any) =>
      (...args: Any[]) => {
        calls.push(`${name}${typeof args[0] === "string" ? ` ${args[0]}` : ""}`);
        return answer;
      };
    const scope: Record<string, Any> = {
      migrateWorkspaceData: async (a: string, b: string) => (calls.push(`copy ${a} ${b}`), copy),
      setWorkspaceRoot: note("set"),
      PORTABLE_RUN: false,
      process,
      paths: { ownRoot: () => ownRoot, ensureStructure: note("tree") },
      rootMove: { settle: (a: string, b: string) => calls.push(`settle ${a} ${b}`) },
      primeSecretStores: async () => undefined,
      screenVision: { setRoot: () => undefined },
      camera: { setRoot: () => undefined },
      ensureCanonicalConfig: note("config"),
      ensureRootFiles: () => undefined,
      productVersion: () => "1",
      runDataBootSteps: async () => undefined,
      modelCheckState: {},
      adoptStagedDownloads: async () => undefined,
      providerHealth: new Map(),
      rebuildRootIndexes: () => undefined,
      startWatching: () => undefined,
      initSelfMaintenance: () => undefined,
      restartKernel: note("kernel"),
      reloadPages: (done: Any) => calls.push(`reload ${done ? done.phase : "-"}`),
      send: note("send"),
      log: () => undefined,
    };
    const names = Object.keys(scope);
    const make = new Function(
      ...names,
      `let changingFolder = false; let folderEpoch = 0; let routableCache;
       const change = ${functionText("changeFridayFolder")};
       return { change, epoch: () => folderEpoch };`,
    );
    return { calls, ...make(...names.map((name) => scope[name])) } as Any;
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("stays in the old folder when the copy did not arrive whole", async () => {
    const h = harness({ ok: false });
    expect(await h.change("/new", { previousRoot: "/old", decision: "copy" })).toBe("/old");
    await settled();
    expect(h.calls).toEqual(["copy /old /new"]);
    expect(h.epoch()).toBe(0);
  });

  it("changes after the copy, tells the folder the app lies in, and loads the pages again", async () => {
    const h = harness({ ok: true, copied: ["state"] }, "/app-home");
    expect(await h.change("/new", { previousRoot: "/old", decision: "copy" })).toBe("/new");
    await settled();
    expect(h.calls).toEqual([
      "copy /old /new",
      "set /new",
      "settle /old /new",
      "settle /app-home /new",
      "settle /new /new",
      "tree /new",
      "config /new",
      "kernel",
      "reload done",
    ]);
    expect(h.epoch()).toBe(1);
  });

  it("the first choice of a folder copies nothing and keeps the page", async () => {
    const h = harness(null);
    expect(await h.change("/new")).toBe("/new");
    await settled();
    expect(h.calls.some((call: string) => /^(copy|reload)/.test(call))).toBe(false);
    expect(h.epoch()).toBe(0);
  });
});
