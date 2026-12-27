/**
 * The model catalogue refresh runs before routing a spoken turn and after a failed one. It walked the model folders,
 * read and re-hashed every catalogue file and wrote them back with synchronous calls on the thread that owns the
 * window. Now the folder scan is asynchronous and remembered for a minute, a catalogue file that did not change is
 * answered from a verified memo (no parse, no SHA-256), an unchanged catalogue is not rewritten, and a failed turn
 * asks for at most one live detection a minute.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const req = createRequire(import.meta.url);
const models = req("../../electron/models.cjs") as {
  localFolders: (o: Record<string, unknown>) => {
    roots: string[];
    models: Array<{ path: string }>;
  };
  localFoldersAsync: (
    o: Record<string, unknown>,
    deps?: { now?: () => number },
  ) => Promise<{ roots: string[]; models: Array<{ path: string; sizeGb: number }> }>;
  forgetLocalFolders: () => void;
};
const store = req("../../electron/model-catalogue-store.cjs") as {
  envelope: (
    id: string,
    records: unknown[],
    at: number,
    rows: unknown[],
    changes: string[],
  ) => unknown;
  commitRecords: (prev: unknown, next: unknown) => { ok: boolean; doc: unknown };
  atomicWrite: (file: string, doc: unknown) => string;
  atomicWriteAsync: (file: string, doc: unknown) => Promise<string>;
  readEnvelope: (file: string) => { ok: boolean; doc?: { fetchedAt: number }; error?: string };
  readEnvelopeAsync: (file: string) => Promise<{ ok: boolean; doc?: unknown; error?: string }>;
  inspectDirAsync: (dir: string, now: number) => Promise<{ count: number; docs: unknown[] }>;
  diffCatalogues: (a: unknown[], b: unknown[]) => unknown;
  needsWrite: (prev: unknown, diff: unknown, at: number) => boolean;
  FRESH_MS: number;
};

const dirs: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-inventory-async-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  models.forgetLocalFolders();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the model folder scan", () => {
  it("answers what the synchronous scan answers, with no synchronous file call, and once a minute", async () => {
    const home = tmp();
    vi.spyOn(os, "homedir").mockReturnValue(home);
    const workspace = tmp();
    const folder = path.join(workspace, "models", "family");
    fs.mkdirSync(folder, { recursive: true });
    for (let i = 0; i < 3000; i += 1) {
      fs.writeFileSync(path.join(folder, i % 10 === 0 ? `m${i}.gguf` : `note${i}.txt`), "x");
    }
    const inPlace = models.localFolders({ workspace });
    const readdirSync = vi.spyOn(fs, "readdirSync");
    const statSync = vi.spyOn(fs, "statSync");
    const readFileSync = vi.spyOn(fs, "readFileSync");
    const existsSync = vi.spyOn(fs, "existsSync");
    let clock = 1_000_000;
    const first = await models.localFoldersAsync({ workspace }, { now: () => clock });
    expect(readdirSync).not.toHaveBeenCalled();
    expect(statSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
    expect(first.roots).toEqual(inPlace.roots);
    expect(first.models.map((m) => m.path).sort()).toEqual(
      inPlace.models.map((m) => m.path).sort(),
    );
    expect(first.models).toHaveLength(300);
    // Within the minute and with no change of a root: no folder is read again.
    const readdir = vi.spyOn(fs.promises, "readdir");
    clock += 30_000;
    expect(await models.localFoldersAsync({ workspace }, { now: () => clock })).toBe(first);
    expect(readdir).not.toHaveBeenCalled();
    // After the minute, or once a model was installed (forgetLocalFolders), it looks again.
    clock += 31_000;
    await models.localFoldersAsync({ workspace }, { now: () => clock });
    expect(readdir).toHaveBeenCalled();
    readdir.mockClear();
    models.forgetLocalFolders();
    await models.localFoldersAsync({ workspace }, { now: () => clock });
    expect(readdir).toHaveBeenCalled();
  });

  it("scans a folder once when two contract names reach it (Models beside models on Windows)", async () => {
    const home = tmp();
    vi.spyOn(os, "homedir").mockReturnValue(home);
    const workspace = tmp();
    const folder = path.join(workspace, "models", "family");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "m.gguf"), "x");
    // The legacy name points at the same folder: a junction on Windows, a symlink elsewhere. On a case-insensitive
    // file system it already is the same folder.
    const alias = path.join(workspace, "Models");
    if (!fs.existsSync(alias)) {
      fs.symlinkSync(
        path.join(workspace, "models"),
        alias,
        process.platform === "win32" ? "junction" : "dir",
      );
    }
    models.forgetLocalFolders();
    const inPlace = models.localFolders({ workspace });
    expect(inPlace.models).toHaveLength(1);
    expect(inPlace.roots).toHaveLength(1);
    const later = await models.localFoldersAsync({ workspace }, { now: () => 5_000_000 });
    expect(later.models).toHaveLength(1);
    expect(later.roots).toEqual(inPlace.roots);
  });

  it("the inventory and the local provider test use the asynchronous scan", () => {
    const source = fs.readFileSync(req.resolve("../../electron/models.cjs"), "utf8");
    const inventory = source.slice(source.indexOf("async function inventory("));
    expect(inventory.slice(0, inventory.indexOf("\n}\n"))).toContain(
      "await localFoldersAsync({ workspace, userData })",
    );
    expect(inventory.slice(0, inventory.indexOf("\n}\n"))).not.toMatch(/localFolders\(\{/);
    expect(source).toContain("ollama.online ? null : await ollamaHeldCached()");
  });
});

describe("the persisted catalogue", () => {
  const row = (id: string) => ({ providerId: "groq", nativeId: id, id: `groq:${id}` });
  const write = async (dir: string, name: string, ids: string[], at = 1000) => {
    const next = store.envelope(name, ids.map(row), at, [], []);
    const committed = store.commitRecords(null, next);
    await store.atomicWriteAsync(path.join(dir, `${name}.json`), committed.doc);
  };

  it("checks each unchanged file once: a second inspection makes no SHA-256 at all", async () => {
    const dir = tmp();
    await write(dir, "groq", ["a", "b"]);
    await write(dir, "openrouter", ["c"]);
    // A file written by an older build, not through this process: read and checked the first time only.
    const next = store.envelope("mistral", [row("d")], 1000, [], []);
    store.atomicWrite(path.join(dir, "mistral.json"), store.commitRecords(null, next).doc);
    const hash = vi.spyOn(crypto, "createHash");
    const readFileSync = vi.spyOn(fs, "readFileSync");
    const first = await store.inspectDirAsync(dir, 2000);
    expect(first.count).toBe(3);
    const afterFirst = hash.mock.calls.length;
    expect(afterFirst).toBe(1);
    const second = await store.inspectDirAsync(dir, 3000);
    expect(second.count).toBe(3);
    expect(hash.mock.calls.length).toBe(afterFirst);
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it("a changed or damaged file is read and checked again", async () => {
    const dir = tmp();
    await write(dir, "groq", ["a"]);
    const file = path.join(dir, "groq.json");
    expect((await store.readEnvelopeAsync(file)).ok).toBe(true);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"a"', '"z"'));
    expect(await store.readEnvelopeAsync(file)).toMatchObject({ ok: false, error: "checksum" });
    expect(store.readEnvelope(file)).toMatchObject({ ok: false, error: "checksum" });
  });

  it("a same-size edit inside one timestamp tick is still caught (the file time is restored to the old one)", async () => {
    const dir = tmp();
    await write(dir, "groq", ["a"]);
    const file = path.join(dir, "groq.json");
    // A whole-second file time, so it can be put back exactly (a Date carries no sub-millisecond part).
    const tick = Math.floor(Date.now() / 1000);
    fs.utimesSync(file, tick, tick);
    expect((await store.readEnvelopeAsync(file)).ok).toBe(true);
    const before = fs.statSync(file);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"a"', '"z"'));
    // A coarse volume keeps the old time for an edit in the same tick: put that exact time back.
    fs.utimesSync(file, tick, tick);
    const after = fs.statSync(file);
    expect([after.mtimeMs, after.size]).toEqual([before.mtimeMs, before.size]);
    expect(await store.readEnvelopeAsync(file)).toMatchObject({ ok: false, error: "checksum" });
    expect(store.readEnvelope(file)).toMatchObject({ ok: false, error: "checksum" });
  });

  it("a racy entry settles once it is confirmed after the window, and then answers without a read", async () => {
    const dir = tmp();
    await write(dir, "groq", ["a"]);
    const file = path.join(dir, "groq.json");
    const mtime = fs.statSync(file).mtimeMs;
    const readFile = vi.spyOn(fs.promises, "readFile");
    // Inside the window: the text is compared, so the file is read (but never hashed again).
    expect((await store.readEnvelopeAsync(file)).ok).toBe(true);
    expect(readFile).toHaveBeenCalledTimes(1);
    const now = vi.spyOn(Date, "now").mockReturnValue(mtime + 10_000);
    expect((await store.readEnvelopeAsync(file)).ok).toBe(true);
    expect(readFile).toHaveBeenCalledTimes(2);
    // Settled: time and size answer alone.
    expect((await store.readEnvelopeAsync(file)).ok).toBe(true);
    expect(readFile).toHaveBeenCalledTimes(2);
    now.mockRestore();
    readFile.mockRestore();
  });

  it("an unchanged catalogue is not rewritten until its stamp is a quarter of the freshness window old", async () => {
    const dir = tmp();
    await write(dir, "groq", ["a", "b"], 1000);
    const previous = await store.readEnvelopeAsync(path.join(dir, "groq.json"));
    const same = store.diffCatalogues([row("a"), row("b")], [row("a"), row("b")]);
    expect(store.needsWrite(previous, same, 2000)).toBe(false);
    expect(store.needsWrite(previous, same, 1000 + store.FRESH_MS / 4)).toBe(true);
    const added = store.diffCatalogues([row("a"), row("b")], [row("a"), row("b"), row("c")]);
    expect(store.needsWrite(previous, added, 2000)).toBe(true);
    expect(store.needsWrite({ ok: false, error: "missing" }, same, 2000)).toBe(true);
  });

  it("main.cjs saves the catalogue asynchronously and limits the after-failure detection to once a minute", () => {
    const main = fs.readFileSync(req.resolve("../../electron/main.cjs"), "utf8");
    const save = main.slice(main.indexOf("async function persistCatalogueSnapshotNow("));
    const body = save.slice(0, save.indexOf("\n}\n"));
    expect(body).toContain("await store.readEnvelopeAsync(file)");
    expect(body).toContain("store.needsWrite(previous, diff, fetchedAt)");
    expect(body).toContain("await store.atomicWriteAsync(file, committed.doc)");
    expect(body).not.toMatch(/store\.atomicWrite\(|store\.readEnvelope\(/);
    expect(main).toContain("const AFTER_FAILURE_REFRESH_MS = 60 * 1000;");
    expect(main).toMatch(/named === "after-failure" &&\s+routableLive &&/);
    expect(main).toContain("const loaded = await seedCatalogueFromDiskAsync();");
  });
});
