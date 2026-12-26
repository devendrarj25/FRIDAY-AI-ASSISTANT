/**
 * FRIDAY · the pure-Node archive reader (electron/archive-safe.cjs) that every update, release and toolkit archive passes.
 * Names a Windows disk cannot hold (a colon, a trailing dot or space, control characters, reserved device names), two names
 * that land on one file (exact or case-only twins, a file and a folder of one name), and a member whose bytes do not match the
 * checksum of the zip directory are refused with the existing "unsafe archive entry" / "truncated archive" wording, which
 * the importer treats as final. The golden test has the real shape of the GitHub main.zip, so a real update is never refused.
 * No network, no clock, no Windows.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const archive = require_("../../electron/archive-safe.cjs");
const importer = require_("../../electron/importer.cjs");

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-arc-safe-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));
let counter = 0;
const fresh = () => path.join(sandbox, `out-${(counter += 1)}`);

type Member = {
  name: string;
  data?: string | Buffer;
  /** 0 stored, 8 deflated; default: deflated when it shrinks, like git archive. */
  method?: 0 | 8;
  mode?: number;
  /** The CRC written to the central directory, when a test wants it wrong. */
  centralCrc?: number;
  /** The raw bytes written for the member, when a test corrupts them after the CRC was taken. */
  rawPacked?: Buffer;
  sizes?: { compressed?: number; uncompressed?: number; offset?: number };
};

/** The extended-timestamp extra field `git archive` writes: header 0x5455, 5 bytes in the local header, the same here. */
const timestampExtra = () => {
  const extra = Buffer.alloc(9);
  extra.writeUInt16LE(0x5455, 0);
  extra.writeUInt16LE(5, 2);
  extra.writeUInt8(1, 4);
  extra.writeUInt32LE(1_765_000_000, 5);
  return extra;
};

/** A zip written the way codeload writes main.zip: flags 0, a 9 byte extra in both headers, comment = the commit id. */
function makeZip(members: Member[], comment = "") {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name, "utf8");
    const data = Buffer.from(member.data ?? "");
    const isDir = member.name.endsWith("/");
    const deflated = zlib.deflateRawSync(data);
    const method = isDir ? 0 : (member.method ?? (deflated.length < data.length ? 8 : 0));
    const packed = member.rawPacked ?? (method === 8 ? deflated : data);
    const crc = zlib.crc32(data) >>> 0;
    const extra = timestampExtra();
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(10, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    locals.push(local, name, extra, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(member.mode ? 0x0317 : 0, 4);
    central.writeUInt16LE(10, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(member.centralCrc ?? crc, 16);
    central.writeUInt32LE(member.sizes?.compressed ?? packed.length, 20);
    central.writeUInt32LE(member.sizes?.uncompressed ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(member.mode ? (member.mode << 16) >>> 0 : 0, 38);
    central.writeUInt32LE(member.sizes?.offset ?? offset, 42);
    centrals.push(central, name, extra);
    offset += 30 + name.length + extra.length + packed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22 + comment.length);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  end.write(comment, 22, "latin1");
  return Buffer.concat([...locals, centralBuf, end]);
}

/** A ustar archive of regular files and folders (a name ending in "/" is a folder). */
function makeTar(members: { name: string; data?: string }[]) {
  const blocks: Buffer[] = [];
  for (const member of members) {
    const data = Buffer.from(member.data ?? "");
    const isDir = member.name.endsWith("/");
    const header = Buffer.alloc(512);
    header.write(member.name, 0, "utf8");
    header.write("0000644\0", 100, "ascii");
    header.write("0000000\0", 108, "ascii");
    header.write("0000000\0", 116, "ascii");
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
    header.write("00000000000\0", 136, "ascii");
    header.write("        ", 148, "ascii");
    header.write(isDir ? "5" : "0", 156, "ascii");
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const extract = (buf: Buffer) => archive.extractArchiveBuffer(buf, fresh());
const refused = (members: Member[], pattern: RegExp) =>
  expect(() => extract(makeZip(members))).toThrow(pattern);

/** What the real main.zip holds: one top folder, folders as entries, deflated and stored members, hidden folders. */
function mainZipShape() {
  const top = "FRIDAY-AI-ASSISTANT-main";
  const text = (n: number) => `line of the file ${n}\n`.repeat(40);
  const members: Member[] = [
    { name: `${top}/` },
    { name: `${top}/.editorconfig`, data: text(1) },
    { name: `${top}/.gitattributes`, data: "* text=auto eol=lf\n" },
    { name: `${top}/.github/` },
    { name: `${top}/.github/CODEOWNERS`, data: text(2) },
    { name: `${top}/.github/ISSUE_TEMPLATE/` },
    { name: `${top}/.github/ISSUE_TEMPLATE/bug_report.yml`, data: text(3) },
    { name: `${top}/.github/actions/` },
    { name: `${top}/.github/actions/checkout/` },
    { name: `${top}/.github/actions/checkout/action.yml`, data: text(4) },
    { name: `${top}/.github/workflows/` },
    { name: `${top}/.github/workflows/pr-validation.yml`, data: text(5) },
    { name: `${top}/AGENTS.md`, data: text(6) },
    { name: `${top}/package.json`, data: '{"name":"friday","version":"1.0.0"}\n' },
    { name: `${top}/scripts/` },
    { name: `${top}/scripts/update-root.cjs`, data: text(7), mode: 0o100755 },
    { name: `${top}/src/` },
    { name: `${top}/src/routes/` },
    { name: `${top}/src/routes/[id].tsx`, data: text(8) },
    { name: `${top}/src/routes/$layout.tsx`, data: text(9) },
    { name: `${top}/src/@types/` },
    { name: `${top}/src/@types/global.d.ts`, data: text(10) },
    { name: `${top}/docs/` },
    { name: `${top}/docs/user guide.md`, data: text(11) },
    { name: `${top}/docs/reseña.md`, data: text(12) },
    { name: `${top}/docs/.keep`, data: "" },
    { name: `${top}/Makefile.in`, data: "all:\n" },
    { name: `${top}/LICENSE`, data: text(13) },
    { name: `${top}/readme.txt`, data: text(14) },
    { name: `${top}/README.md`, data: text(15) },
    { name: `${top}/src/.hidden/` },
    { name: `${top}/src/.hidden/..config`, data: "x" },
    {
      name: `${top}/assets/photo.bin`,
      data: Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919 + (i >> 3)) % 251)),
      method: 0,
    },
  ];
  return { top, members };
}

describe("golden: the real shape of the GitHub main.zip", () => {
  it("extracts completely: folders, stored and deflated members, hidden folders, the comment and the mode bits", () => {
    const { top, members } = mainZipShape();
    const dest = fresh();
    const out = archive.extractArchiveBuffer(
      makeZip(members, "6885aa67fab342a9cf3a1e79ef66abb3a1b24a46"),
      dest,
    );
    const files = members.filter((m) => !m.name.endsWith("/"));
    expect(out).toEqual({ ok: true, via: "zip", files: files.length });
    for (const member of files) {
      expect(
        fs.readFileSync(path.join(dest, member.name)).equals(Buffer.from(member.data ?? "")),
      ).toBe(true);
    }
    expect(fs.statSync(path.join(dest, top, ".github", "workflows")).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(dest, top, ".editorconfig"))).toBe(true);
    expect(fs.existsSync(path.join(dest, top, "src", ".hidden", "..config"))).toBe(true);
  });

  it("accepts the same archive when a folder entry comes after its files, and when zlib has no crc32", () => {
    const { members } = mainZipShape();
    const late = [
      ...members.filter((m) => !m.name.endsWith("/")),
      ...members.filter((m) => m.name.endsWith("/")),
    ];
    expect(extract(makeZip(late)).ok).toBe(true);
    const buf = makeZip(members);
    const original = zlib.crc32;
    try {
      (zlib as { crc32?: unknown }).crc32 = undefined;
      expect(extract(buf).ok).toBe(true);
      const at = buf.indexOf("text=auto");
      buf[at] = buf[at]! ^ 0xff;
      expect(() => extract(buf)).toThrow(/failed its checksum/);
    } finally {
      zlib.crc32 = original;
    }
  });

  it("accepts the bytes of a Windows Explorer or PowerShell zip: backslash separators and a trailing folder entry", () => {
    const out = extract(
      makeZip([
        { name: "app\\" },
        { name: "app\\a.txt", data: "a" },
        { name: "app\\sub\\b.txt", data: "b" },
      ]),
    );
    expect(out.files).toBe(2);
  });
});

describe("names a Windows disk cannot hold are refused as unsafe", () => {
  it("a colon in any segment, including an alternate data stream", () => {
    refused([{ name: "app/file.txt:evil" }], /unsafe archive entry: app\/file.txt:evil/);
    refused([{ name: "app/a:b/c.txt", data: "x" }], /unsafe archive entry/);
    refused([{ name: "C:/Windows/x.txt", data: "x" }], /unsafe archive entry/);
  });

  it("a segment that ends in a dot or a space, but never a name that only starts with one", () => {
    for (const name of [
      "app/dir./f.txt",
      "app/f.txt.",
      "app/f.txt ",
      "app/dir /f.txt",
      "app/.../f.txt",
    ]) {
      refused([{ name, data: "x" }], /unsafe archive entry/);
    }
    for (const name of [
      ".github/x.yml",
      ".editorconfig",
      "app/..hidden",
      "app/.a.b/c.txt",
      "a b/c d.txt",
    ]) {
      expect(extract(makeZip([{ name, data: "x" }])).files).toBe(1);
    }
  });

  it("control characters and the characters Windows reserves in a file name", () => {
    for (const bad of ["\u0001", "\u001f", "\t", "\n", "<", ">", '"', "|", "?", "*"]) {
      refused([{ name: `app/na${bad}me.txt`, data: "x" }], /unsafe archive entry/);
    }
  });

  it("keeps refusing a reserved device name, a traversal, an absolute path and a link", () => {
    for (const name of [
      "app/NUL.txt",
      "app/com1",
      "../x.txt",
      "app/../../x.txt",
      "/etc/x",
      "app/lpt9.log",
    ]) {
      refused([{ name, data: "x" }], /unsafe archive entry/);
    }
    refused([{ name: "app/link", data: "target", mode: 0o120777 }], /unsafe archive entry/);
  });
});

describe("two names that land on one file are refused (zip and tar)", () => {
  it("an exact duplicate and a case-only duplicate", () => {
    refused(
      [
        { name: "a/x.txt", data: "1" },
        { name: "a/x.txt", data: "2" },
      ],
      /unsafe archive entry: a\/x.txt/,
    );
    refused(
      [
        { name: "a/README.md", data: "1" },
        { name: "a/readme.MD", data: "2" },
      ],
      /unsafe archive entry/,
    );
  });

  it("a file and a folder of one name, in either order, and a file with a file as its parent", () => {
    refused([{ name: "a", data: "1" }, { name: "a/" }], /unsafe archive entry/);
    refused([{ name: "a/" }, { name: "a", data: "1" }], /unsafe archive entry/);
    refused(
      [
        { name: "a", data: "1" },
        { name: "a/b.txt", data: "2" },
      ],
      /unsafe archive entry/,
    );
    refused(
      [
        { name: "a/b.txt", data: "2" },
        { name: "A", data: "1" },
      ],
      /unsafe archive entry/,
    );
  });

  it("two folders that differ only in case, but a folder listed twice is harmless", () => {
    refused(
      [
        { name: "Src/a.txt", data: "1" },
        { name: "src/b.txt", data: "2" },
      ],
      /unsafe archive entry/,
    );
    refused([{ name: "Src/" }, { name: "src/" }], /unsafe archive entry/);
    expect(
      extract(makeZip([{ name: "src/" }, { name: "src/" }, { name: "src/a.txt", data: "1" }]))
        .files,
    ).toBe(1);
  });

  it("the same rules hold for a tar archive", () => {
    const tarExtract = (members: { name: string; data?: string }[]) =>
      archive.extractArchiveBuffer(makeTar(members), fresh());
    expect(
      tarExtract([
        { name: "a/" },
        { name: "a/x.txt", data: "1" },
        { name: ".github/y.yml", data: "2" },
      ]).files,
    ).toBe(2);
    expect(() =>
      tarExtract([
        { name: "a/x.txt", data: "1" },
        { name: "a/x.txt", data: "2" },
      ]),
    ).toThrow(/unsafe archive entry/);
    expect(() =>
      tarExtract([
        { name: "a/x.txt", data: "1" },
        { name: "A/X.txt", data: "2" },
      ]),
    ).toThrow(/unsafe archive entry/);
    expect(() => tarExtract([{ name: "a", data: "1" }, { name: "a/" }])).toThrow(
      /unsafe archive entry/,
    );
    expect(() => tarExtract([{ name: "a/f.txt:s", data: "1" }])).toThrow(/unsafe archive entry/);
    expect(() => tarExtract([{ name: "a/f.", data: "1" }])).toThrow(/unsafe archive entry/);
  });

  it("each extraction starts with an empty name set", () => {
    const buf = makeZip([{ name: "a/x.txt", data: "1" }]);
    expect(extract(buf).ok).toBe(true);
    expect(extract(buf).ok).toBe(true);
  });
});

describe("a member whose bytes do not match the zip directory is refused", () => {
  it("a stored member with a flipped byte fails its checksum", () => {
    const buf = makeZip([{ name: "a/x.txt", data: "hello world", method: 0 }]);
    const at = buf.indexOf("hello world");
    buf[at] = buf[at]! ^ 0xff;
    expect(() => extract(buf)).toThrow(/truncated archive: a\/x.txt failed its checksum/);
  });

  it("a deflated member whose directory checksum is wrong fails", () => {
    const data = "payload ".repeat(200);
    expect(() =>
      extract(makeZip([{ name: "a/x.txt", data, method: 8, centralCrc: 12345 }])),
    ).toThrow(/truncated archive: a\/x.txt failed its checksum/);
  });

  it("a deflated member that inflates to different bytes of the same length fails", () => {
    const swapped = zlib.deflateRawSync(Buffer.from("B".repeat(300)));
    const buf = makeZip([
      { name: "a/x.txt", data: "A".repeat(300), method: 8, rawPacked: swapped },
    ]);
    expect(() => extract(buf)).toThrow(/failed its checksum/);
  });

  it("an empty file is fine, and the importer treats the refusal as final (no external extractor)", async () => {
    expect(extract(makeZip([{ name: "a/empty.txt", data: "" }])).files).toBe(1);
    const zip = path.join(sandbox, "bad-crc.zip");
    fs.writeFileSync(
      zip,
      makeZip([{ name: "a/x.txt", data: "x".repeat(50), method: 0, centralCrc: 7 }]),
    );
    const result = await importer.extractZipDetailed(zip, fresh());
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/failed its checksum/);
    const dup = path.join(sandbox, "dup.zip");
    fs.writeFileSync(
      dup,
      makeZip([
        { name: "a/x.txt", data: "1" },
        { name: "a/X.txt", data: "2" },
      ]),
    );
    const dupResult = await importer.extractZipDetailed(dup, fresh());
    expect(dupResult.ok).toBe(false);
    expect(dupResult.error).toMatch(/unsafe archive entry/);
  });

  it("a zip64 member is named as unsupported, not as an unsafe or oversized one", () => {
    const sentinel = 0xffffffff;
    for (const sizes of [
      { uncompressed: sentinel },
      { compressed: sentinel },
      { offset: sentinel },
    ]) {
      const buf = makeZip([{ name: "a/big.bin", data: "x", sizes }]);
      let message = "";
      try {
        extract(buf);
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message).toMatch(/unsupported zip64 member/);
      expect(message).not.toMatch(/unsafe archive entry|expands past|truncated archive/);
    }
  });
});

describe("the caps and the symlink refusal stay", () => {
  it("entries, member size and the expansion ratio are still limited", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ name: `a/f${i}.txt`, data: "x" }));
    expect(() =>
      archive.extractArchiveBuffer(makeZip(many), fresh(), { limits: { maxEntries: 5 } }),
    ).toThrow(/above the cap/);
    expect(() =>
      archive.extractArchiveBuffer(makeZip([{ name: "a/b.txt", data: "y".repeat(500) }]), fresh(), {
        limits: { maxMemberBytes: 100 },
      }),
    ).toThrow(/expands past/);
    expect(() =>
      archive.extractArchiveBuffer(
        makeZip([{ name: "a/b.txt", data: "z".repeat(100_000), method: 8 }]),
        fresh(),
      ),
    ).toThrow(/ratio cap/);
  });
});

describe("a full disk while an archive is unpacked", () => {
  it("ends at once with one plain reason: no other tool is tried, and the target stays untouched", async () => {
    const zip = path.join(sandbox, "full.zip");
    fs.writeFileSync(zip, makeZip([{ name: "a.txt", data: "a" }]));
    const target = fresh();
    const full = Object.assign(new Error("ENOSPC: no space left on device, write"), {
      code: "ENOSPC",
    });
    const write = vi.spyOn(archive, "extractArchiveFile").mockImplementation(() => {
      throw full;
    });
    try {
      expect(await importer.extractZipDetailed(zip, target)).toEqual({
        ok: false,
        error: "the disk is full, there is no room to unpack it",
      });
    } finally {
      write.mockRestore();
    }
    expect(fs.existsSync(target)).toBe(false);
  });
});
