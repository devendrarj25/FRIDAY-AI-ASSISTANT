/**
 * FRIDAY · the permanent data-safety proof of the archive route of npm run update:root: a fake FRIDAY folder (a fresh temp
 * dir, no .git) holds the owner's files in every protected area, a fake source archive (a local zip, no network) carries
 * new sources AND hostile entries aimed at those areas, and after every kind of run (--check, a normal update, a second
 * one, --force, a refused one) every owner byte is where it was: same files, same content, same hash. Linux evidence
 * only: the Windows folder run is the owner's to repeat.
 */
import { afterAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const upd = require_(path.resolve(process.cwd(), "scripts/update-root.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-data-safety-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);
const TOP = "FRIDAY-AI-ASSISTANT-main/";

/** A zip of stored entries; the comment is the commit id the way GitHub writes it. */
function makeZip(files: Record<string, string>, comment: string) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [rel, text] of Object.entries(files)) {
    const name = Buffer.from(TOP + rel);
    const data = Buffer.from(text);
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
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  end.write(comment, 22, "latin1");
  return Buffer.concat([...locals, centralBuf, end]);
}

const sources = (version: string): Record<string, string> => ({
  "package.json": `{"name":"friday","version":"${version}"}\n`,
  "package-lock.json": `{"lockfileVersion":3,"v":"${version}"}\n`,
  "config/friday-version.json": `{"major":1,"minor":2,"patch":5,"fourPart":true,"revision":7}\n`,
  "config/kernel.yaml": `version: ${version}\n`,
  "electron/main.cjs": `// main ${version}\n`,
  "scripts/update-root.cjs": `// engine ${version}\n`,
  "src/app.txt": `app ${version}\n`,
});

/** What the owner keeps: one file in each protected area the contract names (docs/FRIDAY_STORAGE_CONTRACT.md). */
const OWNER: Record<string, string> = {
  "conversations/chat-1.json": '{"mine":1}',
  "brain-data/knowledge/k.md": "my knowledge",
  "memory/permanent/m.json": '{"m":1}',
  "database/friday.db": "SQLITE-BYTES",
  "models/local/model.gguf": "MODEL-BYTES",
  "downloads/big.bin": "DOWNLOAD",
  "installer/installers/tool.exe": "INSTALLED",
  "runtime/py/python.exe": "PY",
  "backup/old/x.txt": "OLD BACKUP",
  "data/store.json": '{"d":1}',
  ".env": "SECRET=1",
  "config/github.json": '{"saved":1}',
  "node_modules/dep/index.js": "module.exports = 1;\n",
};

/** The same names with other bytes, as a hostile or careless archive would carry them. */
const HOSTILE: Record<string, string> = Object.fromEntries(
  Object.keys(OWNER).map((rel) => [rel, `OVERWRITTEN ${rel}`]),
);

let n = 0;
const newRoot = () => {
  const root = path.join(sandbox, `r${(n += 1)}`, "FRIDAY");
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, text] of Object.entries(OWNER)) {
    const file = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
};
const zipFile = (files: Record<string, string>, commit: string) => {
  const file = path.join(sandbox, `z${(n += 1)}`, "FRIDAY-AI-ASSISTANT-main.zip");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, makeZip(files, commit));
  return file;
};

/** Every owner file: relative name, size and SHA-256. A missing, added-over or changed byte shows as a different map. */
const ownerBytes = (root: string) =>
  Object.fromEntries(
    Object.keys(OWNER).map((rel) => {
      const file = path.join(root, ...rel.split("/"));
      return [
        rel,
        fs.existsSync(file)
          ? `${fs.statSync(file).size}:${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")}`
          : "MISSING",
      ];
    }),
  );

async function run(root: string, zip: string, options: Record<string, unknown> = {}) {
  const lines: string[] = [];
  const r = await upd.updateRoot(
    { root, source: "local", zip, ...options },
    {
      out: (t: string) => lines.push(t),
      isRunning: () => false,
      runNpm: () => 0,
      width: () => 100,
      sleep: async () => {},
      canAsk: () => false,
      // No network at all: a stray fetch fails loudly instead of reaching GitHub.
      hosts: {
        web: "http://127.0.0.1:1",
        codeload: "http://127.0.0.1:1",
        api: "http://127.0.0.1:1",
      },
    },
  );
  return { ...r, text: lines.join("\n") } as { code: number; text: string };
}

describe("update:root archive route never changes an owner byte", () => {
  it("the fixture really holds the owner's files (the proof is not vacuous)", () => {
    const root = newRoot();
    const bytes = ownerBytes(root);
    expect(Object.keys(bytes).length).toBe(13);
    expect(Object.values(bytes).some((v) => v === "MISSING")).toBe(false);
    expect(new Set(Object.values(bytes)).size).toBe(13);
  });

  it("--check, a normal update, the same commit again and --force leave every owner file as it was", async () => {
    const root = newRoot();
    const before = ownerBytes(root);
    const zip = zipFile(sources("1.0.0"), SHA1);
    const checked = await run(root, zip, { check: true });
    expect(checked.code, checked.text).toBe(0);
    expect(ownerBytes(root)).toEqual(before);
    expect(fs.existsSync(path.join(root, "package.json"))).toBe(false);
    const updated = await run(root, zip);
    expect(updated.code, updated.text).toBe(0);
    expect(fs.readFileSync(path.join(root, "package.json"), "utf8")).toContain("1.0.0");
    expect(ownerBytes(root)).toEqual(before);
    const newer = await run(root, zipFile(sources("1.0.1"), SHA2));
    expect(newer.code, newer.text).toBe(0);
    expect(fs.readFileSync(path.join(root, "src", "app.txt"), "utf8")).toBe("app 1.0.1\n");
    expect(ownerBytes(root)).toEqual(before);
    const forced = await run(root, zip, { force: true });
    expect(forced.code, forced.text).toBe(0);
    expect(ownerBytes(root)).toEqual(before);
  });

  it("an archive that carries files at the owner's names never replaces them, with either keep flag", async () => {
    const hostile = { ...sources("1.0.0"), ...HOSTILE };
    const zip = zipFile(hostile, SHA1);
    for (const options of [{}, { keepLocal: true }, { discardLocal: true }, { force: true }]) {
      const root = newRoot();
      const before = ownerBytes(root);
      const r = await run(root, zip, options);
      // The sources arrive, the owner's names are skipped as protected.
      expect(r.code, `${JSON.stringify(options)}: ${r.text}`).toBe(0);
      expect(fs.readFileSync(path.join(root, "package.json"), "utf8")).toContain("1.0.0");
      expect(r.text).toMatch(/\d+ protected/);
      expect(ownerBytes(root), JSON.stringify(options)).toEqual(before);
      for (const [rel, text] of Object.entries(HOSTILE)) {
        const file = path.join(root, ...rel.split("/"));
        if (fs.existsSync(file)) expect(fs.readFileSync(file, "utf8")).not.toBe(text);
      }
    }
  });

  it("an archive that escapes the folder or is broken is refused and nothing of the owner's changes", async () => {
    const root = newRoot();
    const before = ownerBytes(root);
    const escape = zipFile({ ...sources("1.0.0"), "../../outside.txt": "x" }, SHA1);
    const slipped = await run(root, escape);
    expect(slipped.code, slipped.text).not.toBe(0);
    expect(ownerBytes(root)).toEqual(before);
    expect(fs.existsSync(path.join(path.dirname(path.dirname(root)), "outside.txt"))).toBe(false);
    const broken = path.join(sandbox, `z${(n += 1)}`, "broken.zip");
    fs.mkdirSync(path.dirname(broken), { recursive: true });
    fs.writeFileSync(broken, Buffer.from("not a zip at all, only some bytes"));
    const bad = await run(root, broken);
    expect(bad.code, bad.text).not.toBe(0);
    expect(ownerBytes(root)).toEqual(before);
  });
});
