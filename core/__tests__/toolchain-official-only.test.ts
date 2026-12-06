/**
 * A job marked `officialOnly` (a tool with no pinned hash, or fetchPolicy official-only) is fetched from the vendor's
 * own address only: never from a mirror or FRIDAY's release copy, even when the official source fails. Pinned
 * downloads that carry a sha256 never name a branch that can move (`resolve/main`, `resolve/master`, `latest`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const undici = require_("undici");
const manifest = JSON.parse(
  readFileSync(path.join(root, "config/toolchain-manifest.json"), "utf8"),
);

const realUndici = undici.fetch;
const realFetch = globalThis.fetch;
let tmp = "";
let requested: string[] = [];

/** The vendor's release list: the newest MinGit, with the digest GitHub published for the zip. */
const ASSET =
  "https://github.com/git-for-windows/git/releases/download/v2.99.0.windows.1/MinGit-2.99.0-64-bit.zip";
const release = {
  tag_name: "v2.99.0.windows.1",
  draft: false,
  prerelease: false,
  assets: [
    {
      name: "MinGit-2.99.0-64-bit.zip",
      state: "uploaded",
      browser_download_url: ASSET,
      size: 1234,
      digest: `sha256:${"ab".repeat(32)}`,
    },
  ],
};

beforeAll(() => {
  undici.fetch = async (url: string, init?: unknown) => {
    if (String(url).startsWith("https://api.github.com/repos/git-for-windows/git/releases")) {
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
    if (String(url).startsWith("https://api.github.com/")) throw new Error("network down");
    return globalThis.fetch(url, init as RequestInit);
  };
  globalThis.fetch = (async (url: string) => {
    requested.push(String(url));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  tmp = mkdtempSync(path.join(tmpdir(), "friday-official-only-"));
});
afterAll(() => {
  undici.fetch = realUndici;
  globalThis.fetch = realFetch;
  rmSync(tmp, { recursive: true, force: true });
});

async function run(officialOnly: boolean) {
  requested = [];
  vendor.clearFeedCache();
  const events: { line?: string; error?: string }[] = [];
  const result = await toolchain.runJob(
    { id: "MinGit", action: "install", root: tmp, ...(officialOnly ? { officialOnly } : {}) },
    (e: { line?: string; error?: string }) => events.push(e),
  );
  return {
    result,
    requested: [...requested],
    text: events.map((e) => e.line || e.error || "").join("\n"),
  };
}

describe("officialOnly jobs", () => {
  it("never touch a mirror or the release copy, even when the official source fails", async () => {
    const out = await run(true);
    expect(out.result.ok).toBe(false);
    expect(out.requested.some((u) => u === ASSET)).toBe(true);
    expect(out.requested.every((u) => !/npmmirror|huaweicloud|devendrarj25/.test(u))).toBe(true);
    expect(out.text).toMatch(/only the official source was tried/);
  }, 120_000);

  it("keep the mirrors for a job that is not marked (the contrast case)", async () => {
    const out = await run(false);
    expect(out.requested.some((u) => /npmmirror|huaweicloud/.test(u))).toBe(true);
  }, 120_000);
});

describe("downloads are never a moving address", () => {
  it("the manifest holds no address, digest or mirror: the resolver fills them from the version it read", () => {
    for (const pack of manifest.packs)
      for (const key of ["url", "mirrors", "sha256", "bytes", "version"])
        expect(pack[key], `${pack.id}.${key}`).toBeUndefined();
  });

  it("no row of the catalogue names an address or a digest of its own", () => {
    for (const tool of toolchain.TOOLS) {
      if (tool.extension) continue;
      expect(tool.sha256 && tool.installerUrl && !tool.release, tool.id).toBeFalsy();
    }
  });

  it("any whisper.cpp weight address in the data files names a commit, never main", () => {
    const devtools = readFileSync(path.join(root, "config/tool-sources/devtools.json"), "utf8");
    const catalog = readFileSync(path.join(root, "src/lib/friday/catalog.ts"), "utf8");
    for (const text of [devtools, catalog]) {
      expect(text).not.toMatch(/whisper\.cpp\/resolve\/main\//);
      for (const match of text.matchAll(/whisper\.cpp\/resolve\/([^/]+)\//g))
        // The data rows take the commit the Hugging Face API reported ({version}, the same revision their digest page
        // is read at); the static catalogue keeps a literal commit.
        expect(match[1]).toMatch(
          text === devtools ? /^(?:[0-9a-f]{40}|\{version\})$/ : /^[0-9a-f]{40}$/,
        );
    }
    const rows = JSON.parse(devtools).rows as Record<
      string,
      { sources: Array<{ kind: string }>; download?: { urlTemplate: string } }
    >;
    for (const [id, row] of Object.entries(rows)) {
      if (!row.download?.urlTemplate.includes("whisper.cpp/resolve/{version}/")) continue;
      expect(row.sources[0]?.kind, id).toBe("hf-api");
    }
  });
});
