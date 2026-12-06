/**
 * Network edges of the update engine: the proxy Chromium would choose for the hand-walked redirects, the token
 * scope report, the per-tag manifest cache, the estimated size of an archive without Content-Length, and the
 * conditional (ETag) list request. Fakes only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const net = require_(path.join(base, "electron/net-fetch.cjs"));
const sync = require_(path.join(base, "electron/github-sync.cjs"));
const dl = require_(path.join(base, "electron/resilient-download.cjs"));

afterEach(() => {
  vi.unstubAllGlobals();
  net.resetElectronProxy();
  sync.manifestCache.clear();
});

describe("the proxy Chromium would use (PAC, WPAD, system settings)", () => {
  beforeEach(() => net.resetElectronProxy());

  it("reads Chromium's answer list", () => {
    expect(net.parseProxyList("PROXY proxy.corp:8080; DIRECT")).toEqual([
      { type: "proxy", url: "http://proxy.corp:8080" },
      { type: "direct" },
    ]);
    expect(net.parseProxyList("HTTPS secure.corp:443")).toEqual([
      { type: "proxy", url: "https://secure.corp:443" },
    ]);
    expect(net.parseProxyList("SOCKS5 s:1080; PROXY p:3128")[0].type).toBe("socks");
    expect(net.parseProxyList("DIRECT")).toEqual([{ type: "direct" }]);
    expect(net.parseProxyList("")).toEqual([]);
  });

  it("asks for the first non-SOCKS hop and remembers it per host for a few minutes", async () => {
    const asked: string[] = [];
    let t = 1_000;
    const deps = {
      env: {},
      now: () => t,
      resolve: async (url: string) => {
        asked.push(url);
        return "SOCKS5 s:1080; PROXY pac.corp:8080; DIRECT";
      },
    };
    expect(await net.electronProxyFor("https://api.github.com/repos/o/r", deps)).toEqual({
      via: "proxy",
      url: "http://pac.corp:8080",
    });
    expect(await net.electronProxyFor("https://api.github.com/repos/o/r/releases", deps)).toEqual({
      via: "proxy",
      url: "http://pac.corp:8080",
    });
    expect(asked).toHaveLength(1);
    t += 6 * 60_000;
    await net.electronProxyFor("https://api.github.com/x", deps);
    expect(asked).toHaveLength(2);
  });

  it("goes direct when the rules say so, and leaves it alone with a proxy variable, on loopback or without Chromium", async () => {
    const direct = { env: {}, resolve: async () => "DIRECT" };
    expect(await net.electronProxyFor("https://objects.githubusercontent.com/f", direct)).toEqual({
      via: "direct",
    });
    expect(
      await net.electronProxyFor("https://x.example/", {
        ...direct,
        env: { HTTPS_PROXY: "http://p:1" },
      }),
    ).toEqual({ via: "unknown" });
    expect(await net.electronProxyFor("http://127.0.0.1:8765/", direct)).toEqual({
      via: "unknown",
    });
    expect(await net.electronProxyFor("https://x.example/", { env: {}, resolve: null })).toEqual({
      via: "unknown",
    });
    expect(
      await net.electronProxyFor("https://x.example/", {
        env: {},
        resolve: async () => {
          throw new Error("boom");
        },
      }),
    ).toEqual({ via: "unknown" });
  });

  it("builds one proxy agent per proxy address", () => {
    const a = net.dispatcherFor({ via: "proxy", url: "http://pac.corp:8080" });
    const b = net.dispatcherFor({ via: "proxy", url: "http://pac.corp:8080" });
    expect(a).toBe(b);
    expect(net.dispatcherFor({ via: "unknown" })).toBeNull();
    expect(net.dispatcherFor({ via: "direct" })).toBeTruthy();
  });
});

describe("token scopes and request budget", () => {
  it("judges a classic token by its scopes and a fine-grained one by the answer", () => {
    const r = sync.tokenScopeReport;
    expect(r({ token: "", scopes: undefined, repoPrivate: true })).toMatchObject({
      kind: "none",
      sufficient: false,
    });
    expect(r({ token: "", scopes: undefined, repoPrivate: false })).toMatchObject({
      kind: "none",
      sufficient: true,
    });
    expect(r({ token: "t", scopes: undefined, repoPrivate: true })).toMatchObject({
      kind: "fine-grained",
      sufficient: true,
    });
    expect(r({ token: "t", scopes: ["repo", "workflow"], repoPrivate: true })).toMatchObject({
      kind: "classic",
      sufficient: true,
    });
    const narrow = r({ token: "t", scopes: ["public_repo"], repoPrivate: true });
    expect(narrow.sufficient).toBe(false);
    expect(narrow.message).toMatch(/repo scope/);
    expect(r({ token: "t", scopes: ["public_repo"], repoPrivate: false }).sufficient).toBe(true);
    expect(r({ token: "t", scopes: [], repoPrivate: false }).sufficient).toBe(false);
  });

  it("api() returns the scopes, the budget and the ETag, and a 304 keeps them", async () => {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        n += 1;
        if (init?.headers?.["if-none-match"]) return new Response(null, { status: 304 });
        return new Response(JSON.stringify([{ tag_name: "v1" }]), {
          status: 200,
          headers: {
            etag: '"abc"',
            "x-oauth-scopes": "repo, workflow",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "4999",
            "x-ratelimit-reset": "100",
          },
        });
      }),
    );
    const first = await sync.api(
      { repo: "o/r", token: "tok-scope" },
      "/repos/o/r/releases?per_page=100&page=1",
    );
    expect(first).toMatchObject({ ok: true, scopes: ["repo", "workflow"], etag: '"abc"' });
    expect(first.rate).toEqual({ limit: 5000, remaining: 4999, resetAt: 100_000 });
    const second = await sync.api(
      { repo: "o/r", token: "tok-scope" },
      "/repos/o/r/releases?per_page=100&page=1",
    );
    expect(second).toMatchObject({
      ok: true,
      cached: true,
      scopes: ["repo", "workflow"],
      etag: '"abc"',
    });
    expect(second.body).toEqual([{ tag_name: "v1" }]);
    expect(n).toBe(2);
  });
});

describe("release manifest cache", () => {
  it("reads a tag's manifest and checksum list once per asset set", async () => {
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        reads += 1;
        return String(url).includes("sums")
          ? new Response(`${"a".repeat(64)}  FRIDAY-Setup-1.exe\n`, { status: 200 })
          : new Response(
              JSON.stringify({ assets: [{ name: "FRIDAY-Setup-1.exe", sha256: "a".repeat(64) }] }),
              { status: 200 },
            );
      }),
    );
    const assets = [
      {
        name: "friday-update.json",
        id: 11,
        bytes: 40,
        url: "https://github.com/o/r/releases/download/v1/friday-update.json",
      },
      {
        name: "SHA256SUMS.txt",
        id: 12,
        bytes: 40,
        url: "https://github.com/o/r/releases/download/v1/sums",
      },
    ];
    const a = await sync.readReleaseManifest({ repo: "o/r" }, assets);
    const afterFirst = reads;
    const b = await sync.readReleaseManifest({ repo: "o/r" }, assets);
    expect(a.status).toBe("ok");
    expect(b).toEqual(a);
    expect(reads).toBe(afterFirst);
    // A re-published release has new asset ids: it is read again.
    await sync.readReleaseManifest(
      { repo: "o/r" },
      assets.map((x) => ({ ...x, id: x.id + 100 })),
    );
    expect(reads).toBeGreaterThan(afterFirst);
  });

  it("does not keep a failed read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("blip");
      }),
    );
    const assets = [
      { name: "friday-update.json", id: 21, bytes: 1, url: "https://github.com/o/r/x.json" },
    ];
    const out = await sync.readReleaseManifest({ repo: "o/r" }, assets);
    expect(out.status).toBe("unreadable");
    expect(sync.manifestCache.size).toBe(0);
  });
});

describe("estimated size for an archive without Content-Length", () => {
  let dir = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-est-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("shows a guess marked estimated, grows it when the file is bigger, and ends on the true size", async () => {
    const data = Buffer.alloc(300_000, 7);
    data.write("PK\u0003\u0004", 0, "binary");
    const fetchImpl = async () => {
      let sent = 0;
      const body = new ReadableStream({
        async pull(controller) {
          if (sent >= data.length) return controller.close();
          controller.enqueue(data.subarray(sent, sent + 50_000));
          sent += 50_000;
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/zip" } });
    };
    const events: any[] = [];
    let t = 0;
    const realNow = Date.now;
    Date.now = () => (t += 300);
    try {
      const out = await dl.downloadToFile({
        url: "https://github.com/o/r/archive/refs/tags/v1.zip",
        dest: path.join(dir, "a.zip"),
        part: path.join(dir, ".download-q.part"),
        resume: false,
        estimatedBytes: 200_000,
        fetchImpl,
        sleep: async () => {},
        freeSpace: async () => null,
        onProgress: (e: any) => events.push(e),
      });
      expect(out.ok).toBe(true);
    } finally {
      Date.now = realNow;
    }
    const mid = events.find((e) => e.received > 0 && e.received < 190_000);
    expect(mid.totalEstimated).toBe(true);
    expect(mid.total).toBe(200_000);
    const grown = events.find((e) => e.received > 200_000 && e.totalEstimated);
    expect(grown.total).toBeGreaterThan(grown.received);
    expect(grown.percent).toBeLessThanOrEqual(99);
    const last = events.at(-1);
    expect(last).toMatchObject({
      received: 300_000,
      total: 300_000,
      totalEstimated: false,
      percent: 100,
    });
  });
});
