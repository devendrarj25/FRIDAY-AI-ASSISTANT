/**
 * An install that does not come from winget: the vendor's official feed names
 * the installer and its SHA-256, the downloader fetches it (following the
 * vendor's CDN redirect), the digest is checked, the archive is unpacked, the
 * tool is recorded and put on PATH. A wrong digest installs nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const installs = require_(path.join(root, "electron/managed-install.cjs"));
const undici = require_("undici");

/** A zip with a central directory; `descriptor` writes sizes after the data, as many vendors do. */
function makeZip(files: Record<string, string>, descriptor = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBuf = Buffer.from(name);
    const flags = descriptor ? 0x8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6);
    local.writeUInt32LE(descriptor ? 0 : data.length, 18);
    local.writeUInt32LE(descriptor ? 0 : data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const chunk = Buffer.concat([local, nameBuf, data]);
    locals.push(chunk);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(flags, 8);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    offset += chunk.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const zip = makeZip({ "cmd/git.exe": "echo git", "README.txt": "hello" }, true);
// A newer release whose program is missing: it cannot start, so the update must be rolled back.
const brokenZip = makeZip({ "README.txt": "no program in here" }, true);

/** The release the fake vendor lists now; the files it serves follow `served`. */
let version = "2.99.0";
let served: Buffer = zip;
const assetUrl = (v: string) =>
  `https://github.com/git-for-windows/git/releases/download/v${v}.windows.1/MinGit-${v}-64-bit.zip`;
const cdnUrl = (v: string) => `https://objects.githubusercontent.com/mingit-${v}.zip`;
let digest = sha(zip);
let feedDown = false;

const realUndici = undici.fetch;
const realFetch = globalThis.fetch;
let tmp = "";

beforeAll(() => {
  undici.fetch = async (url: string, init?: { method?: string }) => {
    // Only the vendor's pages go down; the files of a release stay reachable (the staged-pack case downloads one).
    if (feedDown && !/mingit/i.test(String(url))) throw new Error("network down");
    if (String(url).startsWith("https://api.github.com/repos/git-for-windows/git/releases")) {
      const release = {
        tag_name: `v${version}.windows.1`,
        draft: false,
        prerelease: false,
        assets: [
          {
            name: `MinGit-${version}-64-bit.zip`,
            state: "uploaded",
            browser_download_url: assetUrl(version),
            size: served.length,
            digest: `sha256:${digest}`,
          },
        ],
      };
      // The resolver lists the releases; the vendor feed and the digest page ask for one release.
      const body = String(url).includes("?per_page=") ? [release] : release;
      return {
        ok: true,
        status: 200,
        url: "",
        headers: new Headers(),
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    }
    // The download itself goes through fetchCompat, which prefers a replaced undici fetch: hand it to the stub below.
    if (String(url).startsWith("https://api.github.com/")) {
      return { ok: false, status: 404, url: "", json: async () => ({}), text: async () => "" };
    }
    return globalThis.fetch(url, init);
  };
  // The download itself: the vendor URL redirects to a CDN host, then serves the bytes.
  globalThis.fetch = (async (url: string, init: { method?: string } = {}) => {
    const u = String(url);
    const wanted = [version, "2.98.0"].find((v) => u === assetUrl(v) || u === cdnUrl(v));
    if (wanted && u === assetUrl(wanted))
      return new Response(null, { status: 302, headers: { location: cdnUrl(wanted) } });
    if (wanted) {
      const body = wanted === "2.98.0" ? zip : served;
      return init.method === "HEAD"
        ? new Response(null, {
            status: 200,
            headers: { "content-length": String(body.length), "accept-ranges": "none" },
          })
        : new Response(new Uint8Array(body), {
            status: 200,
            headers: { "content-length": String(body.length) },
          });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  tmp = mkdtempSync(path.join(tmpdir(), "friday-install-"));
});
afterAll(() => {
  undici.fetch = realUndici;
  globalThis.fetch = realFetch;
  rmSync(tmp, { recursive: true, force: true });
});

type Event = { phase?: string; line?: string; error?: string; ok?: boolean };
async function install(id: string, at = tmp, action = "install") {
  const events: Event[] = [];
  vendor.clearFeedCache();
  const result = await toolchain.runJob({ id, action, root: at }, (e: Event) => events.push(e));
  return { result, events, text: events.map((e) => e.line || e.error || "").join("\n") };
}

describe("official-feed install", () => {
  it("takes the vendor's installer, checks its digest, unpacks, records and exposes it", async () => {
    const { result, text, events } = await install("MinGit");
    expect(text).toContain("newest official release is 2.99.0");
    expect(result.ok, text).toBe(true);
    expect(events.at(-1)?.phase).toBe("Done");
    const found = installs.installedBin(
      tmp,
      toolchain.TOOLS.find((t: { id: string }) => t.id === "MinGit"),
    );
    expect(found.version).toBe("2.99.0");
    expect(existsSync(found.bin)).toBe(true);
    const scan = await toolchain.detectTools({ force: true, root: tmp });
    const row = scan.tools.find((t: { id: string }) => t.id === "MinGit");
    expect([row.installed, row.version]).toEqual([true, "2.99.0"]);
    const managed = toolchain.applyManagedPath(tmp);
    expect(managed.dirs).toContain(path.dirname(found.bin));
  }, 120_000);

  it("refuses a file whose digest is not the one the vendor published", async () => {
    rmSync(path.join(tmp, "runtime"), { recursive: true, force: true });
    rmSync(path.join(tmp, "downloads"), { recursive: true, force: true });
    digest = "0".repeat(64);
    try {
      const { result, text } = await install("MinGit");
      expect(result.ok).toBe(false);
      expect(text).toMatch(/hash|sha|did not match|failed/i);
      expect(existsSync(path.join(tmp, "runtime", "MinGit", "cmd", "git.exe"))).toBe(false);
    } finally {
      digest = sha(zip);
    }
  }, 120_000);

  it("with every source down and nothing stored, nothing is installed from an unproven address", async () => {
    const empty = mkdtempSync(path.join(tmpdir(), "friday-empty-"));
    feedDown = true;
    try {
      const { result, text } = await install("MinGit", empty);
      expect(text).not.toContain("newest official release");
      expect(result.ok).toBe(false);
      expect(existsSync(path.join(empty, "runtime", "MinGit", "cmd", "git.exe"))).toBe(false);
    } finally {
      feedDown = false;
      rmSync(empty, { recursive: true, force: true });
    }
  }, 120_000);

  it("offline, the staged pack of the build is used, with a notice (the pin is no longer the first road)", async () => {
    const staged = mkdtempSync(path.join(tmpdir(), "friday-staged-"));
    mkdirSync(path.join(staged, "cache"), { recursive: true });
    writeFileSync(
      path.join(staged, "cache", "toolchain-packs.json"),
      JSON.stringify({
        schema: 1,
        packs: {
          mingit: {
            version: "2.98.0",
            sha256: sha(zip),
            bytes: zip.length,
            url: assetUrl("2.98.0"),
            digestSource: "official",
          },
        },
      }),
    );
    feedDown = true;
    try {
      const { result, text } = await install("MinGit", staged);
      expect(result.ok, text).toBe(true);
      expect(text).toMatch(/staged pack 2\.98\.0/);
      expect(text).not.toContain("newest official release");
      const found = installs.installedBin(
        staged,
        toolchain.TOOLS.find((t: { id: string }) => t.id === "MinGit"),
      );
      expect(found.version).toBe("2.98.0");
    } finally {
      feedDown = false;
      rmSync(staged, { recursive: true, force: true });
    }
  }, 120_000);

  it("a newer release whose program does not start is rolled back: the previous copy is restored", async () => {
    const at = mkdtempSync(path.join(tmpdir(), "friday-rollback-"));
    try {
      const first = await install("MinGit", at);
      expect(first.result.ok, first.text).toBe(true);
      version = "3.0.0";
      served = brokenZip;
      digest = sha(brokenZip);
      const second = await install("MinGit", at, "update");
      expect(second.text).toContain("newest official release is 3.0.0");
      expect(second.text).toMatch(/failed its health check.*2\.99\.0 restored/);
      expect(existsSync(path.join(at, "runtime", "MinGit", "cmd", "git.exe"))).toBe(true);
      expect(existsSync(path.join(at, "runtime", "MinGit.previous"))).toBe(false);
      const found = installs.installedBin(
        at,
        toolchain.TOOLS.find((t: { id: string }) => t.id === "MinGit"),
      );
      expect(found.version).toBe("2.99.0");
    } finally {
      version = "2.99.0";
      served = zip;
      digest = sha(zip);
      rmSync(at, { recursive: true, force: true });
    }
  }, 120_000);

  it("reads a zip whose sizes sit in a data descriptor", () => {
    const out = mkdtempSync(path.join(tmpdir(), "friday-zip-"));
    const file = path.join(out, "a.zip");
    require_("node:fs").writeFileSync(
      file,
      makeZip({ "bin/tool.exe": "payload", "docs/a.txt": "x" }, true),
    );
    toolchain.extractZip(file, path.join(out, "x"));
    expect(require_("node:fs").readFileSync(path.join(out, "x", "bin", "tool.exe"), "utf8")).toBe(
      "payload",
    );
    rmSync(out, { recursive: true, force: true });
  });
});
