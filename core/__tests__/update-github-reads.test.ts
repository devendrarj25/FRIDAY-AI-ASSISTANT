/**
 * Detecting an update from GitHub: every read type has a github.com twin that answers AT ONCE when the API is limited,
 * a stale token never stops a public repository, the 404/401/403 answers name the real cause, the secondary limit's
 * Retry-After sets the gate, and the digest GitHub prints for a file is a verification source. Every host is a fixture
 * behind an injected fetch; nothing touches the network and no token is ever read from the environment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const sync = require_("../../electron/github-sync.cjs");
const vendor = require_("../../electron/vendor-sources.cjs");

const REPO = "o/r";
const SHA = "a".repeat(40);
const HEX = "b".repeat(64);

type Hdr = Record<string, string>;
const reply = (status: number, body = "", headers: Hdr = {}, finalUrl = "") => ({
  ok: status >= 200 && status < 300,
  status,
  url: finalUrl,
  headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  text: async () => body,
  json: async () => JSON.parse(body || "null"),
  body: null,
});
const LIMITED: Hdr = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999999999" };

const entry = (tag: string, title = tag) =>
  `<entry><id>${tag}</id><updated>2026-12-01T10:00:00Z</updated><link rel="alternate" type="text/html" href="https://github.com/${REPO}/releases/tag/${tag}"/><title>${title}</title><content type="html"></content></entry>`;
const feed = (tags: string[]) => `<feed>${tags.map((t) => entry(t)).join("")}</feed>`;
const commitFeed = `<feed><link rel="alternate" type="text/html" href="https://github.com/${REPO}/commits/main"/>
<entry><id>c</id><link rel="alternate" type="text/html" href="https://github.com/${REPO}/commit/${SHA}"/><title>fix: faster</title><updated>2026-12-02T10:00:00Z</updated><author><name>owner</name></author></entry></feed>`;
const fragment = (tag: string, withDigest = true) =>
  `<ul><li><a href="/${REPO}/releases/download/${tag}/FRIDAY-Setup-${tag.slice(1)}.exe">x</a>${withDigest ? `<span>sha256:${HEX}</span>` : ""}</li></ul>`;

interface Web {
  releases?: string[];
  latest?: string | null; // tag, "" for 404, null: the redirect fails (error)
  repo404?: boolean;
  commits?: boolean;
}
/** api.github.com always limited (403), github.com answers per `web`. */
function internet(web: Web = {}, seen: string[] = []) {
  return vi.fn(async (url: string, init: { headers?: Hdr } = {}) => {
    seen.push(url);
    if (url.startsWith("https://api.github.com/")) return reply(403, "{}", LIMITED);
    if (web.repo404 && url === `https://github.com/${REPO}`) return reply(404);
    if (url === `https://github.com/${REPO}`) return reply(200, "<html></html>", {}, url);
    if (url.endsWith("/commits.atom") || url.includes("/commits/main.atom"))
      return web.commits === false ? reply(404) : reply(200, commitFeed);
    if (url.endsWith("/tags.atom")) return reply(200, feed(["v1.2.5.8", "v1.2.5.7"]));
    if (url.endsWith("/releases/latest")) {
      if (web.latest === null) throw new Error("network down");
      if (web.latest === "") return reply(404);
      return reply(
        200,
        "",
        {},
        `https://github.com/${REPO}/releases/tag/${web.latest ?? "v1.2.5.8"}`,
      );
    }
    if (url.endsWith("/releases.atom"))
      return reply(200, feed(web.releases ?? ["v1.2.5.8", "v1.2.5.7"]));
    if (url.includes("/expanded_assets/"))
      return reply(200, fragment(decodeURIComponent(url.split("/").pop()!.split("?")[0] ?? "")));
    if (url.endsWith(".exe")) return reply(206, "", { "content-range": "bytes 0-0/52428800" });
    void init;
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

describe("every GitHub read has a github.com twin (no API quota)", () => {
  it("the repository, the branch's newest commit, the latest release and the tags answer from the pages", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", internet({}, seen));
    const repo = await sync.api({ repo: REPO }, `/repos/${REPO}`);
    expect(repo).toMatchObject({ ok: true, viaWeb: true });
    expect(repo.body).toMatchObject({ full_name: REPO, private: false, default_branch: "main" });
    const commit = await sync.api({ repo: REPO }, `/repos/${REPO}/commits/main`);
    expect(commit.body).toMatchObject({ sha: SHA });
    expect(commit.body.commit.message).toBe("fix: faster");
    expect(commit.body.commit.committer.date).toBe("2026-12-02T10:00:00Z");
    const latest = await sync.api({ repo: REPO }, `/repos/${REPO}/releases/latest`);
    expect(latest.body.tag_name).toBe("v1.2.5.8");
    expect(latest.body.assets[0].name).toBe("FRIDAY-Setup-1.2.5.8.exe");
    const tags = await sync.api({ repo: REPO }, `/repos/${REPO}/tags`);
    expect(tags.body.map((t: { name: string }) => t.name)).toEqual(["v1.2.5.8", "v1.2.5.7"]);
    const compare = await sync.api(
      { repo: REPO },
      `/repos/${REPO}/compare/${SHA}...${"c".repeat(40)}`,
    );
    expect(compare).toMatchObject({ ok: true, viaWeb: true, partial: true });
    // The API was asked once (it answered 403), then the shared gate kept every later read off it.
    expect(seen.filter((u) => u.startsWith("https://api.github.com/")).length).toBe(1);
  });

  it("a private or misspelled repository is a 404 with the real cause, never 'limited'", async () => {
    vi.stubGlobal("fetch", internet({ repo404: true }));
    const got = await sync.api({ repo: REPO }, `/repos/${REPO}`);
    expect(got).toMatchObject({ ok: false, status: 404 });
    expect(got.error).toMatch(/not found/i);
  });

  it("Test connection and Connect work for a public repo while the API limit is used up", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-reads-"));
    try {
      vi.stubGlobal("fetch", internet());
      const out = await sync.testUpdateSource(root, { repo: REPO });
      expect(out).toMatchObject({ ok: true, repo: REPO, viaWeb: true, private: false });
      expect(out.warning).toMatch(/github\.com pages/);
      const state = await sync.connect(root, { repo: REPO });
      expect(state.state).toBe("connected");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("the branch channel reads the newest commit from the branch feed and says it came from github.com", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-reads-"));
    try {
      vi.stubGlobal("fetch", internet());
      await sync.writeConfig(root, { repo: REPO, channel: "branch", branch: "main" });
      const out = await sync.checkUpdate(root, {});
      expect(out).toMatchObject({
        ok: true,
        ref: SHA,
        source: "github-web",
        viaWeb: true,
        updateAvailable: true,
      });
      expect(out.title).toBe("fix: faster");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the stable release is never guessed", () => {
  const checked = async (web: Web, current = "1.2.5.7") => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-reads-"));
    try {
      vi.stubGlobal("fetch", internet(web));
      await sync.writeConfig(root, { repo: REPO, channel: "release" });
      return await sync.checkUpdate(root, { currentVersion: current });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  it("ten test builds in the feed plus a limited API still offer the stable tag GitHub calls latest", async () => {
    const tests = Array.from({ length: 10 }, (_, i) => `v1.2.5.9-test.${10 - i}`);
    const out = await checked({ releases: tests, latest: "v1.2.5.8" });
    expect(out).toMatchObject({
      ok: true,
      ref: "v1.2.5.8",
      updateAvailable: true,
      source: "github-web",
    });
  });

  it("when GitHub's own latest cannot be read it is an error with Retry, not 'no release published'", async () => {
    const out = await checked({ releases: ["v1.2.5.8", "v1.2.5.7"], latest: null });
    expect(out.ok).toBe(false);
    expect(out.retryable).toBe(true);
    expect(out.error).toMatch(/Could not confirm the newest official release/);
    expect(out.error).toMatch(/Retry/);
  });

  it("a release newer than GitHub's latest is a pre-release and is not offered as official", async () => {
    const out = await checked({ releases: ["v1.2.6.0", "v1.2.5.8"], latest: "v1.2.5.8" });
    expect(out).toMatchObject({ ok: true, ref: "v1.2.5.8" });
  });

  it("a running version that is not a FRIDAY version is reported unreadable, not 'older than everything'", async () => {
    const out = await checked({ latest: "v1.2.5.8" }, "not-a-version");
    expect(out.currentVersionUnreadable).toBe(true);
    expect(out.currentVersion).toBeNull();
  });
});

describe("a stored token that GitHub refuses", () => {
  it("never stops a public repository: read again without it, flagged, token kept", async () => {
    const seen: Array<{ url: string; auth: boolean }> = [];
    const inner = internet();
    vi.stubGlobal("fetch", async (url: string, init: { headers?: Hdr } = {}) => {
      seen.push({ url, auth: Boolean(init.headers?.["authorization"]) });
      if (init.headers?.["authorization"])
        return reply(401, JSON.stringify({ message: "Bad credentials" }));
      return url.startsWith("https://api.github.com/")
        ? reply(200, JSON.stringify({ full_name: REPO, private: false, default_branch: "main" }))
        : inner(url, init);
    });
    const got = await sync.api({ repo: REPO, token: "expired-token" }, `/repos/${REPO}`);
    expect(got).toMatchObject({ ok: true, tokenIgnored: true });
    expect(got.tokenWarning).toMatch(/rejected/);
    // the token only went to the API host
    expect(
      seen.filter((s) => s.auth).every((s) => s.url.startsWith("https://api.github.com/")),
    ).toBe(true);
  });

  it("a private repository keeps the token's own answer (401 stays 401)", async () => {
    vi.stubGlobal("fetch", async (url: string, init: { headers?: Hdr } = {}) => {
      if (url.startsWith("https://api.github.com/") && init.headers?.["authorization"])
        return reply(401, JSON.stringify({ message: "Bad credentials" }));
      return reply(404);
    });
    const got = await sync.api({ repo: REPO, token: "t" }, `/repos/${REPO}`);
    expect(got).toMatchObject({ ok: false, status: 401 });
    expect(got.tokenIgnored).toBeUndefined();
  });
});

describe("failure answers name the real cause", () => {
  const answer = async (
    status: number,
    body: object,
    headers: Hdr = {},
    token = "ghp_secretvalue",
  ) => {
    vi.stubGlobal("fetch", async () => reply(status, JSON.stringify(body), headers));
    return sync.api({ repo: REPO, token, readOnly: true }, "/repos/o/r/git/refs");
  };

  it("SSO: authorize the token for the organization", async () => {
    const got = await answer(
      403,
      { message: "Resource protected by organization SAML enforcement." },
      { "x-github-sso": "required; url=https://github.com/orgs/o/sso" },
    );
    expect(got.error).toMatch(/Configure SSO/);
    expect(got.sso).toBe(true);
  });

  it("a fine-grained token without the repository or permission", async () => {
    const got = await answer(403, { message: "Resource not accessible by personal access token" });
    expect(got.error).toMatch(/select this repository and set Contents to Read-only/);
  });

  it("404 with a token is about the token's view, 404 without one asks for a token", async () => {
    expect((await answer(404, { message: "Not Found" })).error).toMatch(/to this token/);
    expect((await answer(404, { message: "Not Found" }, {}, "")).error).toMatch(
      /add a token if it is private/,
    );
  });

  it("no answer ever contains the token", async () => {
    for (const got of [
      await answer(401, { message: "Bad credentials ghp_secretvalue" }),
      await answer(403, { message: "nope" }),
      await answer(404, { message: "Not Found" }),
    ]) {
      expect(JSON.stringify(got).replace(/Bad credentials ghp_secretvalue/, "")).not.toContain(
        "ghp_secretvalue",
      );
    }
  });
});

describe("the limit gate and the token probe", () => {
  it("a secondary limit's Retry-After (60 s) sets the gate to about a minute, not the primary reset an hour away", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.startsWith("https://api.github.com/")
        ? reply(403, JSON.stringify({ message: "You have exceeded a secondary rate limit." }), {
            "retry-after": "60",
            "x-ratelimit-remaining": "4000",
            "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3500),
          })
        : internet()(url),
    );
    await sync.api({ repo: REPO }, `/repos/${REPO}`);
    const until = vendor.defaultGithubGate().limitedUntil();
    expect(until - Date.now()).toBeGreaterThan(30_000);
    expect(until - Date.now()).toBeLessThanOrEqual(61_000);
  });

  it("GET /rate_limit judges the saved token: scopes, expiry date and requests left, and a 401 is 'rejected'", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-reads-"));
    try {
      vi.stubGlobal("fetch", async (_url: string, init: { headers?: Hdr } = {}) => {
        expect(init.headers?.["authorization"]).toBe("Bearer ghp_probe");
        return reply(
          200,
          JSON.stringify({
            resources: { core: { limit: 5000, remaining: 4990, reset: 2000000000 } },
          }),
          {
            "x-oauth-scopes": "repo",
            "github-authentication-token-expiration": "2027-01-01 00:00:00 UTC",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "4990",
            "x-ratelimit-reset": "2000000000",
          },
        );
      });
      const ok = await sync.checkToken(root, { repo: REPO, updateToken: "ghp_probe" });
      expect(ok).toMatchObject({ ok: true, valid: true, kind: "classic", scopes: ["repo"] });
      expect(ok.rate).toMatchObject({ limit: 5000, remaining: 4990 });
      expect(ok.tokenExpiresAt).toBe(Date.parse("2027-01-01 00:00:00 UTC"));
      expect(JSON.stringify(ok)).not.toContain("ghp_probe");
      vi.stubGlobal("fetch", async () =>
        reply(401, JSON.stringify({ message: "Bad credentials" })),
      );
      const bad = await sync.checkToken(root, { repo: REPO, updateToken: "ghp_probe" });
      expect(bad).toMatchObject({ ok: true, valid: false, kind: "rejected" });
      vi.stubGlobal("fetch", async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      });
      const offline = await sync.checkToken(root, { repo: REPO, updateToken: "ghp_probe" });
      expect(offline).toMatchObject({ ok: false, offline: true, valid: null });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the digest GitHub prints is a verification source", () => {
  const manifest = (sha: string) => ({
    assets: [{ name: "FRIDAY-Setup-1.2.5.8.exe", sha256: sha }],
  });
  const asset = (digest: string) =>
    sync.mapReleaseAsset({ name: "FRIDAY-Setup-1.2.5.8.exe", digest, size: 5 });

  it("an asset with only a digest verifies, and says where the proof came from", () => {
    const info = sync.checksumInfo(null, "FRIDAY-Setup-1.2.5.8.exe", asset(`sha256:${HEX}`));
    expect(info).toMatchObject({ sha256: HEX, source: "release", conflict: false });
    expect(sync.expectedChecksum(null, "FRIDAY-Setup-1.2.5.8.exe", asset(`sha256:${HEX}`))).toBe(
      HEX,
    );
  });

  it("the manifest and the release digest agree: verified; they disagree: no digest is trusted (conflict)", () => {
    const same = sync.checksumInfo(
      manifest(HEX),
      "FRIDAY-Setup-1.2.5.8.exe",
      asset(`sha256:${HEX}`),
    );
    expect(same).toMatchObject({ sha256: HEX, source: "manifest", conflict: false });
    const clash = sync.checksumInfo(
      manifest("c".repeat(64)),
      "FRIDAY-Setup-1.2.5.8.exe",
      asset(`sha256:${HEX}`),
    );
    expect(clash).toMatchObject({ sha256: null, conflict: true });
    expect(
      sync.expectedChecksum(
        manifest("c".repeat(64)),
        "FRIDAY-Setup-1.2.5.8.exe",
        asset(`sha256:${HEX}`),
      ),
    ).toBeNull();
  });

  it("the github.com page's printed hash is carried through the web road", async () => {
    vi.stubGlobal("fetch", internet());
    const got = await sync.api({ repo: REPO }, `/repos/${REPO}/releases/tags/v1.2.5.8`);
    const mapped = sync.mapReleaseAsset(got.body.assets[0]);
    expect(mapped.releaseDigest).toBe(HEX);
  });
});

describe("tags with a slash stay one tag in the archive path", () => {
  it("encodes each segment, keeps the separator", () => {
    expect(sync.tagPath("release/v1.2 5")).toBe("release/v1.2%205");
  });
});
