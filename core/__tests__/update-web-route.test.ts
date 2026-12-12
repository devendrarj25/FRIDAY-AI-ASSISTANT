/**
 * Updating FRIDAY itself without a token: the latest release is read through the GitHub API first; when the API
 * answers 403/429 (or is unreachable) the github.com pages (releases.atom and the release's file list) answer at once,
 * with no wait, and the shared limit gate keeps the next reads off the API until it resets. A bad digest is refused.
 * Every host is a fixture served through an injected fetch; nothing touches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const sync = require_("../../electron/github-sync.cjs");
const assets = require_("../../electron/github-assets.cjs");
const vendor = require_("../../electron/vendor-sources.cjs");

const REPO = "o/r";
const SETUP = "FRIDAY-Setup-1.2.5.8.exe";
const GOOD = Buffer.from("setup bytes");
const goodSha = require_("node:crypto").createHash("sha256").update(GOOD).digest("hex");

const atom = `<feed><entry><id>x</id><updated>2026-12-01T10:00:00Z</updated>
<link rel="alternate" type="text/html" href="https://github.com/${REPO}/releases/tag/v1.2.5.8"/>
<title>FRIDAY 1.2.5.8</title><content type="html">&lt;p&gt;Faster updates&lt;/p&gt;</content></entry>
<entry><id>y</id><updated>2026-11-01T10:00:00Z</updated>
<link rel="alternate" type="text/html" href="https://github.com/${REPO}/releases/tag/v1.2.5.7"/>
<title>FRIDAY 1.2.5.7</title><content type="html"></content></entry></feed>`;
const fragment = (tag: string) =>
  `<ul><li><a href="/${REPO}/releases/download/${tag}/FRIDAY-Setup-${tag.slice(1)}.exe">x</a></li>
<li><a href="/${REPO}/releases/download/${tag}/SHA256SUMS.txt">sums</a></li></ul>`;

type Seen = string[];
function net(
  opts: { api?: number; web?: boolean; sums?: string | undefined } = {},
  seen: Seen = [],
) {
  const reply = (
    status: number,
    body = "",
    headers: Record<string, string> = {},
    finalUrl = "",
  ) => ({
    ok: status >= 200 && status < 300,
    status,
    url: finalUrl,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: async () => body,
    json: async () => JSON.parse(body),
    body: null,
  });
  return vi.fn(async (url: string, init: { headers?: Record<string, string> } = {}) => {
    seen.push(url);
    if ("authorization" in (init.headers || {})) throw new Error("a token was sent");
    if (url.startsWith("https://api.github.com/")) {
      if (opts.api === 200)
        return reply(
          200,
          JSON.stringify([{ tag_name: "v1.2.5.8", name: "FRIDAY 1.2.5.8", assets: [] }]),
        );
      if (opts.api === 403)
        return reply(403, "{}", {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "9999999999",
        });
      throw new Error("fetch failed");
    }
    if (!opts.web) return reply(503);
    if (url.endsWith("/releases/latest"))
      return reply(200, "", {}, `https://github.com/${REPO}/releases/tag/v1.2.5.8`);
    if (url.endsWith("/releases.atom")) return reply(200, atom);
    if (url.includes("/expanded_assets/"))
      return reply(200, fragment(decodeURIComponent(url.split("/").pop()!)));
    if (url.endsWith("SHA256SUMS.txt")) return reply(200, opts.sums ?? `${goodSha}  ${SETUP}\n`);
    if (url.endsWith(".exe")) return reply(206, "", { "content-range": "bytes 0-0/52428800" });
    return reply(404);
  });
}

beforeEach(() => {
  vendor.resetGithubGates();
  sync.manifestCache.clear();
  vendor.setGithubLimitAnnouncer(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vendor.resetGithubGates();
});

const LIST = `/repos/${REPO}/releases?per_page=100`;

describe("the latest release of FRIDAY", () => {
  it("is read from the API first, and github.com is not touched", async () => {
    const seen: Seen = [];
    vi.stubGlobal("fetch", net({ api: 200 }, seen));
    const got = await sync.api({ repo: REPO }, LIST);
    expect(got.ok).toBe(true);
    expect(got.viaWeb).toBeUndefined();
    expect(got.body[0].tag_name).toBe("v1.2.5.8");
    expect(seen.every((u) => u.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("comes from the github.com pages at once when the API answers 403, and the next read skips the API", async () => {
    const seen: Seen = [];
    vi.stubGlobal("fetch", net({ api: 403, web: true }, seen));
    const t0 = Date.now();
    const got = await sync.api({ repo: REPO }, LIST);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(got).toMatchObject({ ok: true, viaWeb: true });
    expect(got.body.map((r: { tag_name: string }) => r.tag_name)).toEqual(["v1.2.5.8", "v1.2.5.7"]);
    expect(got.body[0]).toMatchObject({ name: "FRIDAY 1.2.5.8", body: "Faster updates" });
    const exe = got.body[0].assets.find((a: { name: string }) => a.name === SETUP);
    expect(exe).toMatchObject({
      browser_download_url: `https://github.com/${REPO}/releases/download/v1.2.5.8/${SETUP}`,
      size: 52428800,
    });
    const apiCalls = seen.filter((u) => u.startsWith("https://api.github.com/")).length;
    expect(apiCalls).toBe(1);
    await sync.api({ repo: REPO }, `/repos/${REPO}/releases/tags/v1.2.5.8`);
    expect(seen.filter((u) => u.startsWith("https://api.github.com/")).length).toBe(1);
  });

  it("is checked end to end through the web route (checkUpdate)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-web-"));
    try {
      vi.stubGlobal("fetch", net({ api: 403, web: true }));
      await sync.writeConfig(root, { repo: REPO, channel: "release" });
      const out = await sync.checkUpdate(root, { currentVersion: "1.2.5.7" });
      expect(out.ok).toBe(true);
      expect(out.ref).toBe("v1.2.5.8");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls back at once when the API is unreachable", async () => {
    vi.stubGlobal("fetch", net({ api: 0, web: true }));
    const t0 = Date.now();
    const got = await sync.api({ repo: REPO }, `/repos/${REPO}/releases/tags/v1.2.5.8`);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(got).toMatchObject({ ok: true, viaWeb: true });
    expect(got.body.tag_name).toBe("v1.2.5.8");
  });

  it("says so clearly, with a retry, when the API and github.com both fail", async () => {
    vi.stubGlobal("fetch", net({ api: 403, web: false }));
    const got = await sync.api({ repo: REPO }, LIST);
    expect(got).toMatchObject({ ok: false, rateLimited: true, webTried: true, retryable: true });
    expect(got.error).toMatch(/github\.com pages did not answer/);
    expect(got.error).toMatch(/Retry/);
  });

  it("never serves a private repository from the web: a stored token that GitHub limits stays an error", async () => {
    const seen: Seen = [];
    const auth: string[] = [];
    const reply404 = (status: number, headers: Record<string, string> = {}) => ({
      ok: false,
      status,
      url: "",
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      text: async () => "{}",
      json: async () => ({}),
      body: null,
    });
    vi.stubGlobal("fetch", async (u: string, i: any) => {
      seen.push(u);
      if (i?.headers?.authorization) auth.push(u);
      if (u.startsWith("https://api.github.com/"))
        return reply404(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999999999" });
      return reply404(404); // github.com shows a private repository to nobody
    });
    const got = await sync.api({ repo: REPO, token: "t" }, LIST);
    expect(got.ok).toBe(false);
    expect(got.tokenIgnored).toBeUndefined();
    // The token only ever went to the API host, never to github.com.
    expect(auth.every((u) => u.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("reads a PUBLIC repository without a stale stored token and says so (token kept, flagged)", async () => {
    const seen: Seen = [];
    const impl = net({ api: 200, web: true }, seen);
    vi.stubGlobal("fetch", async (u: string, i: any) => {
      if (i?.headers?.authorization && u.startsWith("https://api.github.com/")) {
        return {
          ok: false,
          status: 401,
          url: "",
          headers: { get: () => null },
          text: async () => JSON.stringify({ message: "Bad credentials" }),
          json: async () => ({ message: "Bad credentials" }),
          body: null,
        };
      }
      return impl(u, i);
    });
    const got = await sync.api({ repo: REPO, token: "expired" }, LIST);
    expect(got).toMatchObject({ ok: true, tokenIgnored: true });
    expect(got.tokenWarning).toMatch(/rejected/);
  });
});

describe("the download of that release", () => {
  const harness = async (sums?: string) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-web-dl-"));
    vi.stubGlobal("fetch", net({ api: 403, web: true, sums }));
    await sync.writeConfig(root, { repo: REPO });
    const downloadToFile = async (o: any) => {
      fs.mkdirSync(path.dirname(o.dest), { recursive: true });
      fs.writeFileSync(o.dest, GOOD);
      const problem = await o.validate(o.dest);
      return problem
        ? { ok: false, error: problem }
        : { ok: true, file: o.dest, bytes: GOOD.length };
    };
    return { root, downloadToFile };
  };

  it("is built from the github.com asset address, verified against SHA256SUMS and saved", async () => {
    const { root, downloadToFile } = await harness();
    try {
      const got = await assets.downloadAsset({
        root,
        tag: "v1.2.5.8",
        name: SETUP,
        githubSync: sync,
        downloadToFile,
      });
      expect(got).toMatchObject({ ok: true, sha256: goodSha, sha256Verified: true });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("is refused when the digest does not match", async () => {
    const { root, downloadToFile } = await harness(`${"0".repeat(64)}  ${SETUP}\n`);
    try {
      const got = await assets.downloadAsset({
        root,
        tag: "v1.2.5.8",
        name: SETUP,
        githubSync: sync,
        downloadToFile,
      });
      expect(got.ok).toBe(false);
      expect(got.error).toMatch(/Checksum mismatch/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
