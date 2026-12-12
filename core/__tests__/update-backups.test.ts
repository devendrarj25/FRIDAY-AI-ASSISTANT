/**
 * The three kinds of saved copy an update leaves (folder snapshot, release backup, source-update backup) are listed
 * together with their restore command, and each restores without deleting the owner's newer data.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Any = any;
const backups = require_("../../scripts/update-backups.cjs") as Any;
const transaction = require_("../../electron/import-transaction.cjs") as Any;
const record = require_("../../electron/update-record.cjs") as Any;

let root = "";
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-backups-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function makeAll() {
  put(
    "backup/update-20260101T000000Z/manifest.json",
    JSON.stringify({
      created: "2026-01-01T00:00:00Z",
      from: "a".repeat(40),
      to: "b".repeat(40),
      finished: true,
      exitCode: 0,
      phase: "applied",
      files: [],
    }),
  );
  put("backup/releases/1.2.5.8-1/memory/notes.txt", "memory before");
  put(
    "backup/releases/1.2.5.8-1/backup.json",
    JSON.stringify({
      at: 1767225600000,
      version: "1.2.5.8",
      product: "friday",
      copied: ["memory"],
    }),
  );
  put("src/app.ts", "old source");
  const saved = transaction.createFileBackup({
    root,
    prefix: "import",
    files: ["src/app.ts", "src/new.ts"],
  });
  return saved;
}

describe("update-backups", () => {
  it("lists all three kinds with their restore command", () => {
    makeAll();
    const list = backups.listAllBackups(root);
    expect(list.map((i: Any) => i.kind).sort()).toEqual([
      "import-backup",
      "release-backup",
      "root-snapshot",
    ]);
    for (const item of list) {
      expect(item.command).toBe(`npm run update:backups -- --restore "${item.id}"`);
      expect(item.id).not.toContain("\\");
    }
    expect(list.find((i: Any) => i.kind === "release-backup").id).toBe("backup/releases/1.2.5.8-1");
    expect(backups.formatList(list)).toContain("restore: npm run update:backups");
    expect(backups.formatList([])).toMatch(/No saved copies/);
  });

  it("restores a source-update backup file by file and leaves everything else", async () => {
    const saved = makeAll();
    put("src/app.ts", "new source");
    put("src/new.ts", "added");
    put("src/mine.ts", "owner");
    const id = `backups/${path.basename(saved.backup)}`;
    const out = await backups.restoreBackup({ root, id });
    expect(out).toMatchObject({ ok: true, code: 0, kind: "import-backup" });
    expect(read("src/app.ts")).toBe("old source");
    expect(fs.existsSync(path.join(root, "src/new.ts"))).toBe(false);
    expect(read("src/mine.ts")).toBe("owner");
    expect(record.lockStatus(root).held).toBe(false);
  });

  it("restores a release backup and keeps the newer data aside", async () => {
    makeAll();
    put("memory/notes.txt", "memory after");
    const out = await backups.restoreBackup({ root, id: "backup/releases/1.2.5.8-1" });
    expect(out).toMatchObject({ ok: true, kind: "release-backup" });
    expect(read("memory/notes.txt")).toBe("memory before");
    const aside = path.join(root, "backup", "rolled-back");
    expect(fs.readdirSync(aside).length).toBe(1);
    expect(
      fs.readFileSync(path.join(aside, fs.readdirSync(aside)[0]!, "memory", "notes.txt"), "utf8"),
    ).toBe("memory after");
  });

  it("refuses anything that is not a saved copy, a missing one, and a busy folder", async () => {
    const saved = makeAll();
    for (const id of [
      "",
      "src",
      "../x",
      "backup/releases/../../etc",
      "backup/update-1",
      "C:\\Windows",
      "backups/import-1/../..",
    ]) {
      const out = await backups.restoreBackup({ root, id });
      expect(out, id).toMatchObject({ ok: false, code: 2 });
    }
    expect((await backups.restoreBackup({ root, id: "backups/import-999" })).code).toBe(2);
    const lock = record.acquireUpdateLock(root, "in-app", { heartbeat: false });
    expect(lock.ok).toBe(true);
    try {
      const busy = await backups.restoreBackup({
        root,
        id: `backups/${path.basename(saved.backup)}`,
      });
      expect(busy).toMatchObject({ ok: false, code: 2 });
      expect(busy.message).toMatch(/Nothing was changed/);
    } finally {
      lock.release();
    }
  });

  it("is in the status the panel reads and in the package scripts", () => {
    const engine = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/update-root.cjs"),
      "utf8",
    );
    expect(engine).toMatch(/out\.backups = require\("\.\/update-backups\.cjs"\)\.listAllBackups/);
    const scripts = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"),
    ).scripts;
    expect(scripts["update:backups"]).toBe("node scripts/update-backups.cjs");
  });
});
