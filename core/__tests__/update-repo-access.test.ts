/**
 * Repository access for the update path: the true network cause, a request limit that is not a token problem,
 * public assets through github.com, the releases-permission message and SHA256SUMS.txt as a second digest source.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const sync = require_(path.join(root, "electron/github-sync.cjs"));
const dl = require_(path.join(root, "electron/resilient-download.cjs"));

afterEach(() => vi.unstubAllGlobals());

const sha = (c: string) => c.repeat(64);

describe("update repository access", () => {
  it("names a certificate failure instead of calling it offline-blocked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw Object.assign(new Error("fetch failed"), {
          cause: Object.assign(new Error("self-signed certificate in certificate chain"), {
            code: "SELF_SIGNED_CERT_IN_CHAIN",
          }),
        });
      }),
    );
    const out = await sync.api({ repo: "o/r" }, "/repos/o/r");
    expect(out).toMatchObject({ ok: false, offline: true, cause: "cert" });
    expect(out.error).toMatch(/certificate/i);
    expect(out.error).not.toMatch(/offline or blocked/i);
  });

  it("uses github.com for a public repo without a token and the API URL with one", () => {
    const asset = sync.mapReleaseAsset({
      name: "FRIDAY-Setup-1.0.0.0.exe",
      url: "https://api.github.com/repos/o/r/releases/assets/7",
      browser_download_url: "https://github.com/o/r/releases/download/v1/FRIDAY-Setup-1.0.0.0.exe",
      size: 1,
    });
    expect(sync.assetDownloadUrl(asset, "o/r", "")).toMatch(/^https:\/\/github\.com\//);
    expect(sync.assetDownloadUrl(asset, "o/r", "tok")).toBe(asset.apiUrl);
  });

  it("treats a 403 request limit on a download as a wait, never as a bad token", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", {
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "retry-after": "1" },
        });
      }
      return new Response(Buffer.from("hello"), {
        status: 200,
        headers: { "content-length": "5" },
      });
    });
    const os = require_("node:os");
    const fs = require_("node:fs");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-rl-"));
    const out = await dl.downloadToFile({
      url: "https://github.com/o/r/x.bin",
      dest: path.join(dir, "x.bin"),
      fetchImpl,
      sleep: async () => {},
      expectedBytes: 5,
    });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(out.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("explains a missing Contents permission instead of 'nothing published'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/releases")
          ? new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })
          : new Response(
              JSON.stringify({ full_name: "o/r", private: true, permissions: { pull: true } }),
              { status: 200 },
            ),
      ),
    );
    const out = await sync.testUpdateSource("", { repo: "o/r", token: "tok" });
    expect(out.warning).toMatch(/cannot read its releases/i);
    expect(out.warning).not.toMatch(/No release is published yet/);
  });

  it("verifies from SHA256SUMS.txt alone and refuses a digest the manifest contradicts", async () => {
    const sums = `${sha("a")}  FRIDAY-Setup-1.0.0.0.exe\n`;
    const assets = [
      {
        name: "SHA256SUMS.txt",
        url: "https://github.com/o/r/releases/download/v1/SHA256SUMS.txt",
        bytes: 1,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(sums, { status: 200 })),
    );
    const only = await sync.readReleaseManifest({ repo: "o/r" }, assets);
    expect(sync.expectedChecksum(only.manifest, "FRIDAY-Setup-1.0.0.0.exe")).toBe(sha("a"));

    const withManifest = [
      {
        name: "friday-update.json",
        url: "https://github.com/o/r/releases/download/v1/friday-update.json",
        bytes: 1,
      },
      ...assets,
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("friday-update.json")
          ? new Response(
              JSON.stringify({ assets: [{ name: "FRIDAY-Setup-1.0.0.0.exe", sha256: sha("b") }] }),
              { status: 200 },
            )
          : new Response(sums, { status: 200 }),
      ),
    );
    const both = await sync.readReleaseManifest({ repo: "o/r" }, withManifest);
    expect(sync.expectedChecksum(both.manifest, "FRIDAY-Setup-1.0.0.0.exe")).toBeNull();
  });
});
