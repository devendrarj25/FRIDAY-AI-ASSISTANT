/**
 * FRIDAY · what a source archive or folder never lays over the FRIDAY folder, and what a failed apply leaves to recover.
 *  - A local zip or folder of a used FRIDAY folder carries the owner's gitignored settings (config/friday-settings.json,
 *    permissions.json...): they are never placed, never enter the baseline, and a later archive never moves them away.
 *  - A folder source never stages installs, model weights or backups.
 *  - A swap that fails and cannot be undone is never reported as rolled back: its journal stays open and the next start
 *    or update puts the old files back.
 *  - The archive route keeps the scripts it started with after it replaces them (the baseline is still written).
 * Temporary folders only; local zips; no network, no clock, no Windows.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const upd = require_(path.join(base, "scripts/update-root.cjs"));
const su = require_(path.join(base, "electron/source-update.cjs"));
const importer = require_(path.join(base, "electron/importer.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-owner-files-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));
let n = 0;
const fresh = (name = "FRIDAY") => {
  const dir = path.join(sandbox, `r${(n += 1)}`, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

type Entry = { name: string; data?: string };
/** A zip of stored entries; `comment` is the commit id the way GitHub writes it. */
function makeZip(entries: Entry[], comment = "") {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22 + comment.length);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  end.write(comment, 22, "latin1");
  return Buffer.concat([...locals, centralBuf, end]);
}

const TOP = "FRIDAY-AI-ASSISTANT-main/";
const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);
/** What the repository's own .gitignore says about the settings area (the same lines, trimmed to this test). */
const GITIGNORE = [
  "node_modules/",
  "config/friday-settings.json",
  "config/permissions.json",
  "config/provider-keys.json",
  "config/providers.json",
  "",
].join("\n");
const sourceTree = (version: string, extra: Record<string, string> = {}) => ({
  ".gitignore": GITIGNORE,
  "package.json": `{"name":"friday","version":"${version}"}\n`,
  "config/friday-version.json": `{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":7}\n`,
  "config/kernel.yaml": `version: ${version}\n`,
  "electron/main.cjs": `// main ${version}\n`,
  "scripts/update-root.cjs": `// engine ${version}\n`,
  "src/app.txt": `app ${version}\n`,
  ...extra,
});
const zipOf = (files: Record<string, string>, commit = "") =>
  makeZip(
    Object.entries(files).map(([name, data]) => ({ name: TOP + name, data })),
    commit,
  );
const stage = (buf: Buffer) => {
  const file = path.join(sandbox, `z${(n += 1)}`, "FRIDAY-AI-ASSISTANT-main.zip");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return file;
};
const write = (root: string, rel: string, text: string) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (root: string, rel: string) =>
  fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, ...rel.split("/")));
const dead = "http://127.0.0.1:1";

type Engine = {
  updateRoot: (
    options: Record<string, unknown>,
    deps: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};
type Outcome = { code: number; text: string };
function runWith(engine: Engine, root: string, options: Record<string, unknown>): Promise<Outcome> {
  const lines: string[] = [];
  return engine
    .updateRoot(
      { root, source: undefined, ...options },
      {
        out: (t: string) => lines.push(t),
        isRunning: () => false,
        runNpm: () => 0,
        width: () => 100,
        hosts: { web: dead, codeload: dead, api: dead },
        canAsk: () => false,
      },
    )
    .then((r: Record<string, unknown>) => ({ code: Number(r["code"]), text: lines.join("\n") }));
}
const run = (root: string, options: Record<string, unknown>) => runWith(upd, root, options);
const baselineOf = (root: string) =>
  JSON.parse(read(root, "system/update-archive.json")) as { files: Record<string, string> };

describe("the archive route never lays the owner's gitignored settings over this folder", () => {
  it("a local zip of a used folder: the owner's settings stay byte for byte, a new one is not added, neither enters the baseline", async () => {
    const root = fresh();
    write(root, "config/friday-settings.json", '{"mine":"current"}');
    const before = fs.readFileSync(path.join(root, "config", "friday-settings.json"));
    const file = stage(
      zipOf(
        sourceTree("1.0.0", {
          "config/friday-settings.json": '{"mine":"OLD FOLDER"}',
          "config/permissions.json": '{"allow":"everything"}',
        }),
        SHA1,
      ),
    );
    const r = await run(root, { zip: file });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(fs.readFileSync(path.join(root, "config", "friday-settings.json")).equals(before)).toBe(
      true,
    );
    expect(exists(root, "config/permissions.json")).toBe(false);
    const files = baselineOf(root).files;
    expect(Object.keys(files)).toContain("src/app.txt");
    expect(Object.keys(files)).not.toContain("config/friday-settings.json");
    expect(Object.keys(files)).not.toContain("config/permissions.json");
    expect(r.text).toMatch(/2 protected/);
  });

  it("a baseline an older run wrote with a settings file in it: the next archive without that file leaves it in config/", async () => {
    const root = fresh();
    expect((await run(root, { zip: stage(zipOf(sourceTree("1.0.0"), SHA1)) })).code).toBe(0);
    // An older engine recorded the settings as source (the poisoned baseline of a local run).
    write(root, "config/friday-settings.json", '{"mine":"settings"}');
    write(root, ".gitignore", GITIGNORE);
    const crypto = await import("node:crypto");
    const hash = crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(root, "config", "friday-settings.json")))
      .digest("hex");
    const record = JSON.parse(read(root, "system/update-archive.json"));
    record.files["config/friday-settings.json"] = hash;
    fs.writeFileSync(path.join(root, "system", "update-archive.json"), JSON.stringify(record));
    fs.rmSync(path.join(root, "system", "update-archive.json.bak"), { force: true });

    const r = await run(root, { zip: stage(zipOf(sourceTree("1.0.1"), SHA2)) });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.1\n");
    expect(read(root, "config/friday-settings.json")).toBe('{"mine":"settings"}');
    const snaps = fs.readdirSync(path.join(root, "backup")).filter((d) => d.startsWith("update-"));
    for (const snap of snaps) {
      expect(exists(root, `backup/${snap}/removed/config/friday-settings.json`)).toBe(false);
    }
    expect(r.text).not.toMatch(/gone upstream/);
  });

  it("a name only this folder's own .gitignore names is not moved away either, even when the archive has no .gitignore", async () => {
    const root = fresh();
    const plain = (version: string) => {
      const tree: Record<string, string> = sourceTree(version);
      delete tree[".gitignore"];
      return tree;
    };
    expect((await run(root, { zip: stage(zipOf(plain("1.0.0"), SHA1)) })).code).toBe(0);
    write(root, ".gitignore", GITIGNORE);
    write(root, "config/permissions.json", '{"mine":1}');
    const crypto = await import("node:crypto");
    const record = JSON.parse(read(root, "system/update-archive.json"));
    record.files["config/permissions.json"] = crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(root, "config", "permissions.json")))
      .digest("hex");
    fs.writeFileSync(path.join(root, "system", "update-archive.json"), JSON.stringify(record));
    fs.rmSync(path.join(root, "system", "update-archive.json.bak"), { force: true });
    const r = await run(root, { zip: stage(zipOf(plain("1.0.1"), SHA2)) });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "config/permissions.json")).toBe('{"mine":1}');
  });

  it("a source file that is gone upstream and not ignored is still moved aside (the rule is narrow)", async () => {
    const root = fresh();
    const first = stage(zipOf(sourceTree("1.0.0", { "src/old.txt": "old\n" }), SHA1));
    expect((await run(root, { zip: first })).code).toBe(0);
    const r = await run(root, { zip: stage(zipOf(sourceTree("1.0.1"), SHA2)) });
    expect(r.code, r.text).toBe(0);
    expect(exists(root, "src/old.txt")).toBe(false);
  });
});

describe.skipIf(!fs.existsSync(path.join(base, ".git")))(
  "the repository's own .gitignore never hides a file an update places",
  () => {
    it("every tracked file the .gitignore matcher names is one no update places anyway", () => {
      const { isNeverPlaced } = require_(path.join(base, "electron/friday-contract.cjs"));
      const listed = spawnSync("git", ["ls-files"], { cwd: base, encoding: "utf8" });
      expect(listed.status, listed.stderr).toBe(0);
      const tracked = listed.stdout.split(/\r?\n/).filter(Boolean);
      expect(tracked.length).toBeGreaterThan(100);
      const ignored = importer.gitignoreMatcher(base);
      // A GitHub archive carries the .gitignore beside the files: a source file it named would never be updated again.
      const hidden = tracked.filter((rel: string) => ignored(rel) && !isNeverPlaced(rel));
      expect(hidden).toEqual([]);
    });
  },
);

describe("a folder brought in as a repository source", () => {
  const usedFolder = () => {
    const src = fresh("FRIDAY-OLD");
    for (const [rel, text] of Object.entries(sourceTree("1.0.0"))) write(src, rel, text);
    write(src, "models/local/x.gguf", "WEIGHTS");
    write(src, "models/cloud/index.ts", "export {};\n");
    write(src, "App/FRIDAY.exe", "EXE");
    write(src, "runtime/py/python.exe", "PY");
    write(src, "backup/update-1/files/a.txt", "OLD BACKUP");
    write(src, "conversations/chat.json", '{"chat":1}');
    write(src, "config/friday-settings.json", '{"mine":"OLD FOLDER"}');
    write(src, "node_modules/x/index.js", "dep");
    return src;
  };

  it("stages the source and none of the installs, weights, backups, data or gitignored settings", async () => {
    const root = fresh();
    const src = usedFolder();
    const scan = await importer.scanImport({ root, source: src, layout: "repo", sourceOnly: true });
    expect(scan.ok, scan.error).toBe(true);
    const staged = importer.walk(scan.contentRoot).map((f: { path: string }) => f.path);
    expect(staged).toContain("src/app.txt");
    expect(staged).toContain("electron/main.cjs");
    expect(staged).toContain(".gitignore");
    for (const name of [
      // Nothing of FRIDAY's lies in models/ any more, so an old source file there is not staged either.
      "models/cloud/index.ts",
      "models/local/x.gguf",
      "App/FRIDAY.exe",
      "runtime/py/python.exe",
      "backup/update-1/files/a.txt",
      "conversations/chat.json",
      "config/friday-settings.json",
      "node_modules/x/index.js",
    ]) {
      expect(staged).not.toContain(name);
    }
    expect(fs.existsSync(path.join(scan.contentRoot, "App"))).toBe(false);
    expect(fs.existsSync(path.join(scan.contentRoot, "runtime"))).toBe(false);
  });

  it("a folder brought in for anything else is copied as before (an import, a repository merge that adds missing placeholders)", async () => {
    for (const options of [{}, { layout: "repo" }]) {
      const root = fresh();
      const src = usedFolder();
      const scan = await importer.scanImport({ root, source: src, ...options });
      expect(scan.ok, scan.error).toBe(true);
      const staged = importer.walk(scan.contentRoot).map((f: { path: string }) => f.path);
      expect(staged).toContain("conversations/chat.json");
      expect(staged).toContain("config/friday-settings.json");
      expect(staged).not.toContain("node_modules/x/index.js");
    }
  });

  it("npm run update:root from a used FRIDAY folder: its settings and installs never reach this folder", async () => {
    const root = fresh();
    write(root, "config/friday-settings.json", '{"mine":"current"}');
    const src = usedFolder();
    const r = await run(root, { zip: src });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "src/app.txt")).toBe("app 1.0.0\n");
    expect(read(root, "config/friday-settings.json")).toBe('{"mine":"current"}');
    for (const name of ["App/FRIDAY.exe", "runtime/py/python.exe", "models/local/x.gguf"]) {
      expect(exists(root, name)).toBe(false);
    }
    const leftovers = fs.existsSync(path.join(root, "updates"))
      ? fs.readdirSync(path.join(root, "updates"))
      : [];
    for (const name of leftovers) {
      expect(fs.existsSync(path.join(root, "updates", name, "App"))).toBe(false);
    }
  });

  it("the shared .gitignore matcher reads folders, files and `!` lines", () => {
    const dir = fresh("gi");
    write(dir, ".gitignore", "build/\n*.log\n!keep.log\n/config/a.json\n");
    const ignored = importer.gitignoreMatcher(dir);
    expect(ignored("build/x.js")).toBe(true);
    expect(ignored("build", true)).toBe(true);
    expect(ignored("build")).toBe(false);
    expect(ignored("src/x.log")).toBe(true);
    expect(ignored("src/keep.log")).toBe(false);
    expect(ignored("config/a.json")).toBe(true);
    expect(ignored("other/config/a.json")).toBe(false);
    expect(ignored("src/app.txt")).toBe(false);
  });
});

describe("the in-app source update never lays the owner's gitignored settings either", () => {
  it("a source zip carrying config/friday-settings.json leaves the owner's copy and adds no new one", async () => {
    const root = fresh();
    write(root, "config/friday-settings.json", '{"mine":"current"}');
    write(root, "src/app.txt", "old\n");
    const file = stage(
      zipOf(
        sourceTree("2.0.0", {
          "config/friday-settings.json": '{"mine":"OLD FOLDER"}',
          "config/provider-keys.json": '{"k":"x"}',
        }),
      ),
    );
    const result = await su.applySourceZip({
      root,
      importer,
      tag: "v2.0.0",
      download: async () => ({ ok: true, file, bytes: fs.statSync(file).size }),
      archiveProblem: () => "",
    });
    expect(result.ok, result.error).toBe(true);
    expect(read(root, "src/app.txt")).toBe("app 2.0.0\n");
    expect(read(root, "config/friday-settings.json")).toBe('{"mine":"current"}');
    expect(exists(root, "config/provider-keys.json")).toBe(false);
  });
});

describe("a swap that fails and cannot be put back", () => {
  /** applyImport with a copy that fails on the second file and a backup that is out of reach while it fails. */
  const failingImporter = (root: string) => {
    let copies = 0;
    const away: string[] = [];
    const fsApi = {
      ...fs,
      copyFileSync: (from: string, to: string) => {
        if (to.startsWith(path.join(root, "src"))) {
          copies += 1;
          if (copies === 2) {
            // Held by a scanner: the saved copies cannot be read while the restore runs.
            const backups = path.join(root, "backups");
            const name = fs.readdirSync(backups).find((d) => d.startsWith("import-"))!;
            const files = path.join(backups, name, "files");
            fs.renameSync(files, `${files}.away`);
            away.push(files);
            throw Object.assign(new Error("disk said no"), { code: "EIO" });
          }
        }
        return fs.copyFileSync(from, to);
      },
    };
    return {
      importer: {
        ...importer,
        applyImport: (options: Record<string, unknown>) =>
          importer.applyImport({ ...options, fileIo: { fsApi, wait: () => {} } }),
      },
      bringBack: () => {
        for (const files of away) fs.renameSync(`${files}.away`, files);
      },
    };
  };
  const seed = (root: string) => {
    write(root, "src/a.txt", "A old\n");
    write(root, "src/b.txt", "B old\n");
    write(root, "memory/note.txt", "mine");
  };
  const newSources = () =>
    stage(
      makeZip([
        { name: "FRIDAY-abc/src/a.txt", data: "A new\n" },
        { name: "FRIDAY-abc/src/b.txt", data: "B new\n" },
        { name: "FRIDAY-abc/src/c.txt", data: "C new\n" },
      ]),
    );

  it("is not reported as rolled back; the journal stays open with the backup named, and recovery puts the old files back", async () => {
    const root = fresh();
    seed(root);
    const file = newSources();
    const broken = failingImporter(root);
    const result = await su.applySourceZip({
      root,
      importer: broken.importer,
      tag: "v2",
      download: async () => ({ ok: true, file, bytes: fs.statSync(file).size }),
      archiveProblem: () => "",
    });
    expect(result.ok).toBe(false);
    expect(result.rolledBack).toBe(false);
    expect(result.recoveryPending).toBe(true);
    expect(result.error).not.toMatch(/was rolled back/);
    expect(result.error).toMatch(/could not all be put back/);
    expect(result.backup && fs.existsSync(result.backup)).toBe(true);
    const journal = su.readJournal(root);
    expect(journal.state).toBe("running");
    expect(journal.backup).toBe(result.backup);
    expect(journal.steps.find((s: { name: string }) => s.name === "swap").status).toBe("failed");
    expect(read(root, "memory/note.txt")).toBe("mine");

    broken.bringBack();
    const recovered = su.recoverSourceApply({ root, importer, alive: () => false });
    expect(recovered.recovered).toBe("rolled-back");
    expect(read(root, "src/a.txt")).toBe("A old\n");
    expect(read(root, "src/b.txt")).toBe("B old\n");
    expect(exists(root, "src/c.txt")).toBe(false);
    expect(su.readJournal(root).state).toBe("rolled-back");
    expect(read(root, "memory/note.txt")).toBe("mine");
  });

  it("a later staged apply puts the old files back first instead of overwriting the open journal", async () => {
    const root = fresh();
    seed(root);
    const broken = failingImporter(root);
    const first = newSources();
    const failed = await su.applySourceZip({
      root,
      importer: broken.importer,
      tag: "v2",
      download: async () => ({ ok: true, file: first, bytes: fs.statSync(first).size }),
      archiveProblem: () => "",
    });
    expect(failed.recoveryPending).toBe(true);
    broken.bringBack();
    // The pruning of the working area never removes the backup a pending recovery needs.
    su.pruneUpdates({ root, keep: 1 });
    expect(fs.existsSync(failed.backup)).toBe(true);
    const zip = stage(makeZip([{ name: "FRIDAY-abc/src/d.txt", data: "D new\n" }]));
    const scan = await importer.scanImport({ root, source: zip, layout: "repo" });
    const result = await su.applyStaged({ root, importer, scan, tag: "v3" });
    expect(result.ok, result.error).toBe(true);
    expect(read(root, "src/a.txt")).toBe("A old\n");
    expect(read(root, "src/b.txt")).toBe("B old\n");
    expect(exists(root, "src/c.txt")).toBe(false);
    expect(read(root, "src/d.txt")).toBe("D new\n");
  });

  it("an apply whose copy fails but whose restore works is still rolled back and closed", async () => {
    const root = fresh();
    seed(root);
    const file = newSources();
    let copies = 0;
    const fsApi = {
      ...fs,
      copyFileSync: (from: string, to: string) => {
        if (to.startsWith(path.join(root, "src")) && (copies += 1) === 2) {
          throw Object.assign(new Error("disk said no"), { code: "EIO" });
        }
        return fs.copyFileSync(from, to);
      },
    };
    const result = await su.applySourceZip({
      root,
      importer: {
        ...importer,
        applyImport: (options: Record<string, unknown>) =>
          importer.applyImport({ ...options, fileIo: { fsApi, wait: () => {} } }),
      },
      tag: "v2",
      download: async () => ({ ok: true, file, bytes: fs.statSync(file).size }),
      archiveProblem: () => "",
    });
    expect(result.ok).toBe(false);
    expect(result.recoveryPending).toBeUndefined();
    expect(result.error).toMatch(/rolled back/);
    expect(su.readJournal(root).state).toBe("failed");
    expect(read(root, "src/a.txt")).toBe("A old\n");
    expect(read(root, "src/b.txt")).toBe("B old\n");
  });
});

describe("the archive route keeps the scripts it started with", () => {
  it("new scripts of another shape (atomic-json, setup-readiness) are not called by the run that wrote them; the baseline is written", async () => {
    // The engine runs out of the folder it updates, as `npm run update:root` does: a copy of scripts/ and electron/.
    const root = fresh();
    for (const dir of ["scripts", "electron", "config"]) {
      fs.cpSync(path.join(base, dir), path.join(root, dir), { recursive: true });
    }
    fs.copyFileSync(path.join(base, "package.json"), path.join(root, "package.json"));
    fs.symlinkSync(path.join(base, "node_modules"), path.join(root, "node_modules"), "junction");
    const local = createRequire(path.join(root, "scripts", "update-root.cjs"));
    const engine = local(path.join(root, "scripts", "update-root.cjs"));
    const file = stage(
      zipOf(
        sourceTree("1.0.0", {
          "scripts/atomic-json.cjs": "module.exports = {};\n",
          "scripts/setup-readiness.cjs":
            'module.exports = { pendingRefresh: () => ["NEWLY WRITTEN ENGINE"], rerecordPackages: () => {} };\n',
        }),
        SHA1,
      ),
    );
    const r = await runWith(engine, root, { zip: file, keepExtra: true, force: true });
    expect(r.code, r.text).toBe(0);
    expect(read(root, "scripts/atomic-json.cjs")).toBe("module.exports = {};\n");
    expect(read(root, "scripts/setup-readiness.cjs")).toMatch(/NEWLY WRITTEN ENGINE/);
    expect(r.text).not.toMatch(/baseline/i);
    expect(r.text).not.toMatch(/NEWLY WRITTEN ENGINE/);
    expect(baselineOf(root).files["src/app.txt"]).toBeTruthy();
  });
});
