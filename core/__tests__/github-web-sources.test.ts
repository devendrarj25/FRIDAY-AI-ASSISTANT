/**
 * The public GitHub pages as a second road (electron/vendor-sources.cjs `github-web`, `github-commit-web`;
 * electron/pin-resolver.cjs): a limited API (403/429) no longer ends an item while github.com answers, a version-only
 * Atom answer is not a source of a download, a second full pass follows a pause, and a mirror serves the same digest.
 * Fixtures stand in for every host; nothing touches the network.
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = {
  [key: string]: any;
  ok?: boolean;
  reason?: string;
  notice?: string;
  name?: string;
  sha256?: string;
  assets?: Json[];
};
const pr = require_("../../electron/pin-resolver.cjs") as {
  resolve: (spec: unknown, o?: Json) => Promise<Json>;
  download: (resolved: Json, o?: Json) => Promise<Json>;
};
const vendor = require_("../../electron/vendor-sources.cjs") as {
  parseExpandedAssets: (html: string, repo: string, tag: string) => Json[];
  atomTags: (xml: string) => string[];
  parseAtomTag: (
    xml: string,
    strip?: string,
    tagPattern?: string,
    allowPrerelease?: boolean,
  ) => { tag: string; version: string };
  isPrereleaseTag: (tag: string) => boolean;
  githubRelease: (repo: string, o?: Json) => Promise<Json | null>;
  githubWebRelease: (s: Json, ctx?: Json) => Promise<Json>;
  WEB_FALLBACK_RELEASES: number;
  retryAfterMs: (value: string) => number;
  validateToolSourceFile: (doc: unknown, name?: string) => unknown;
  knownGoodProblem: (kg: unknown, o?: Json) => string;
};

const roots: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "github-web-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});
const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");
const H = (c: string) => c.repeat(64);

type Hop = { status?: number; body?: string | Buffer; headers?: Record<string, string> };
type Table = Record<string, Hop | ((n: number) => Hop)>;
/** A fetch over a table of address -> reply; `seen` lists every address asked, in order. */
function net(table: Table, seen: string[] = []) {
  const counts: Record<string, number> = {};
  return async (url: string) => {
    seen.push(url);
    counts[url] = (counts[url] ?? 0) + 1;
    const entry = table[url];
    const hop = typeof entry === "function" ? entry(counts[url]) : entry;
    if (!hop)
      return { ok: false, status: 404, url, headers: { get: () => null }, text: async () => "" };
    const status = hop.status ?? 200;
    const body = Buffer.isBuffer(hop.body) ? hop.body : Buffer.from(hop.body ?? "", "utf8");
    const headers: Record<string, string> = { ...(hop.headers || {}) };
    if (status === 200) headers["content-length"] = String(body.length);
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      text: async () => body.toString("utf8"),
      arrayBuffer: async () =>
        body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  };
}

const API = "https://api.github.com/repos/o/r/releases?per_page=30";
const ATOM = "https://github.com/o/r/releases.atom";
const atom = (...tags: string[]) =>
  `<feed>${tags
    .map(
      (t) =>
        `<entry><id>tag:github.com,2008:Repository/1/${t}</id><link rel="alternate" href="https://github.com/o/r/releases/tag/${t}"/></entry>`,
    )
    .join("")}</feed>`;
const page = (tag: string, files: Array<{ name: string; sha?: string }>) =>
  `<ul>${files
    .map(
      (f) =>
        `<li class="Box-row"><a href="/o/r/releases/download/${tag}/${f.name}" rel="nofollow"><span>${f.name}</span></a>` +
        `${f.sha ? `<span class="Truncate">sha256:${f.sha}</span>` : ""}<span>1.2 MB</span></li>`,
    )
    .join("")}<li><a href="/o/r/archive/refs/tags/${tag}.zip">Source code (zip)</a></li></ul>`;
const assets = (tag: string) => `https://github.com/o/r/releases/expanded_assets/${tag}`;
const spec = {
  id: "Tool",
  sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{version}\\.zip$" }],
};

describe("the web page parsers", () => {
  it("reads the release tags of an atom feed, newest first", () => {
    expect(vendor.atomTags(atom("v1.2.3", "v1.2.2"))).toEqual(["v1.2.3", "v1.2.2"]);
  });

  it("reads files, addresses and printed digests of an asset fragment, and drops other repositories and source archives", () => {
    const html =
      page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }, { name: "tool-1.2.3.msi" }]) +
      `<li><a href="/other/x/releases/download/v1.2.3/evil.zip">evil</a></li>` +
      `<li><a href="/o/r/releases/download/v0.9/old.zip">old</a></li>`;
    const got = vendor.parseExpandedAssets(html, "o/r", "v1.2.3");
    expect(got.map((a) => a.name)).toEqual(["tool-1.2.3.zip", "tool-1.2.3.msi"]);
    expect(got[0]).toMatchObject({
      url: "https://github.com/o/r/releases/download/v1.2.3/tool-1.2.3.zip",
      sha256: H("a"),
      bytes: 0,
    });
    expect(got[1]?.sha256).toBe("");
  });

  it("reads a Retry-After header in seconds or as a date, capped at a minute", () => {
    expect(vendor.retryAfterMs("7")).toBe(7000);
    expect(vendor.retryAfterMs("100000")).toBe(60000);
    expect(vendor.retryAfterMs("")).toBe(0);
    expect(vendor.retryAfterMs("soon")).toBe(0);
  });
});

describe("a limited API falls back to the public pages", () => {
  it("resolves the newest release, its file and the digest GitHub prints, with the API answering 403", async () => {
    const seen: string[] = [];
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net(
        {
          [API]: { status: 403 },
          [ATOM]: { body: atom("v1.2.3", "v1.2.2") },
          [assets("v1.2.3")]: { body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]) },
        },
        seen,
      ),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "1.2.3",
      url: "https://github.com/o/r/releases/download/v1.2.3/tool-1.2.3.zip",
      sha256: H("a"),
      source: "github-web",
      digestSource: "official",
    });
    expect(seen.filter((u) => u.startsWith("https://api.github.com"))).toHaveLength(1);
  });

  it("reads the fragment of a release with hundreds of files (a page above 2 MiB)", async () => {
    const many = Array.from({ length: 700 }, (_, i) => ({
      name: `bulk-${i}.tar.zst`,
      sha: H("b"),
    }));
    const html = page("v1.2.3", [...many, { name: "tool-1.2.3.zip", sha: H("a") }]).replace(
      "</ul>",
      `<!-- ${"x".repeat(3 * 1024 * 1024)} --></ul>`,
    );
    expect(html.length).toBeGreaterThan(2 * 1024 * 1024);
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net({
        [API]: { status: 504 },
        [ATOM]: { body: atom("v1.2.3") },
        [assets("v1.2.3")]: { body: html },
      }),
    });
    expect(got).toMatchObject({ ok: true, sha256: H("a"), source: "github-web" });
  });

  it("an asset fragment with no files while a file is wanted is a cut-off answer: asked again, not 'no release has the file'", async () => {
    let calls = 0;
    const flaky = await pr.resolve(spec, {
      root: fresh(),
      passPausesMs: [0],
      retryPauseMs: 0,
      fetchImpl: net({
        [API]: { status: 403 },
        [ATOM]: { body: atom("v1.2.3") },
        [assets("v1.2.3")]: () => {
          calls += 1;
          return calls <= 1
            ? { body: "<ul></ul>" }
            : { body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]) };
        },
      }),
    });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(flaky).toMatchObject({ ok: true, version: "1.2.3", sha256: H("a") });
    const empty = await pr.resolve(spec, {
      root: fresh(),
      passPausesMs: [],
      retryPauseMs: 0,
      fetchImpl: net({
        [API]: { status: 403 },
        [ATOM]: { body: atom("v1.2.3") },
        [assets("v1.2.3")]: { body: "<ul></ul>" },
      }),
    });
    expect(empty.ok).toBe(false);
    expect(String(empty.reason)).toMatch(/empty or cut off/);
    expect(String(empty.reason)).not.toMatch(/is final and has the wanted file/);
  });

  it("follows the ?page=N link of an asset fragment until the wanted file shows", async () => {
    const seen: string[] = [];
    const more = (n: number) => `<a href="/o/r/releases/expanded_assets/v1.2.3?page=${n}">Next</a>`;
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net(
        {
          [API]: { status: 504 },
          [ATOM]: { body: atom("v1.2.3") },
          [assets("v1.2.3")]: {
            body: page("v1.2.3", [{ name: "other.zip", sha: H("c") }]) + more(2),
          },
          [`${assets("v1.2.3")}?page=2`]: {
            body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]),
          },
        },
        seen,
      ),
    });
    expect(got).toMatchObject({ ok: true, sha256: H("a"), source: "github-web" });
    expect(seen).toContain(`${assets("v1.2.3")}?page=2`);
  });

  it("does not ask the pages while the API answers with a digest", async () => {
    const seen: string[] = [];
    await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net(
        {
          [API]: {
            body: JSON.stringify([
              {
                tag_name: "v1.2.3",
                assets: [
                  {
                    name: "tool-1.2.3.zip",
                    state: "uploaded",
                    size: 5,
                    digest: `sha256:${H("b")}`,
                    browser_download_url:
                      "https://github.com/o/r/releases/download/v1.2.3/tool-1.2.3.zip",
                  },
                ],
              },
            ]),
          },
        },
        seen,
      ),
    });
    expect(seen).toEqual([API]);
  });

  it("takes a digest from a sidecar of the same release when the page prints none", async () => {
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net({
        [API]: { status: 429 },
        [ATOM]: { body: atom("v1.2.3") },
        [assets("v1.2.3")]: {
          body: page("v1.2.3", [{ name: "tool-1.2.3.zip" }, { name: "SHA256SUMS" }]),
        },
        "https://github.com/o/r/releases/download/v1.2.3/SHA256SUMS": {
          body: `${H("c")}  tool-1.2.3.zip\n${H("d")}  other.zip\n`,
        },
      }),
    });
    expect(got).toMatchObject({ ok: true, sha256: H("c"), digestSource: "vendor-sums" });
  });

  it("uses the /releases/latest redirect when the atom feed is not readable", async () => {
    const fetchImpl = async (url: string) => {
      if (url === API) return net({ [API]: { status: 403 } })(url);
      if (url === "https://github.com/o/r/releases/latest")
        return {
          ok: true,
          status: 200,
          url: "https://github.com/o/r/releases/tag/v1.2.3",
          headers: { get: () => null },
          body: { cancel: async () => undefined },
          text: async () => "",
        };
      return net({
        [assets("v1.2.3")]: { body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]) },
      })(url);
    };
    const got = await pr.resolve(spec, { root: fresh(), fetchImpl });
    expect(got).toMatchObject({ ok: true, version: "1.2.3", sha256: H("a") });
  });

  it("keeps the own-repository rule: a file linked from another repository is no download", async () => {
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net({
        [API]: { status: 403 },
        [ATOM]: { body: atom("v1.2.3") },
        [assets("v1.2.3")]: {
          body: `<ul><li><a href="/evil/x/releases/download/v1.2.3/tool-1.2.3.zip">x</a>sha256:${H("a")}</li></ul>`,
        },
      }),
    });
    expect(got.ok).toBe(false);
  });

  it("githubRelease (the vendor feeds) gets assets and digests from the pages when the API is limited", async () => {
    const got = await vendor.githubRelease("o/r", {
      fetchImpl: net({
        "https://api.github.com/repos/o/r/releases/latest": { status: 403 },
        [ATOM]: { body: atom("v1.2.3") },
        [assets("v1.2.3")]: { body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]) },
      }),
    });
    expect(got).toMatchObject({ tag: "v1.2.3", viaApi: false });
    expect(got?.assets?.[0]).toMatchObject({ name: "tool-1.2.3.zip", sha256: H("a") });
  });

  it("an explicit github-web source in the row is not doubled by the automatic twin", async () => {
    const seen: string[] = [];
    await pr.resolve(
      {
        id: "Tool",
        sources: [
          { kind: "github-releases", repo: "o/r", asset: "^tool-{version}\\.zip$" },
          { kind: "github-web", repo: "o/r", asset: "^tool-{version}\\.zip$" },
        ],
      },
      {
        root: fresh(),
        fetchImpl: net(
          {
            [API]: { status: 403 },
            [ATOM]: { body: atom("v1.2.3") },
            [assets("v1.2.3")]: {
              body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]),
            },
          },
          seen,
        ),
      },
    );
    expect(seen.filter((u) => u === ATOM)).toHaveLength(1);
  });
});

describe("an atom answer is a version, never a download (requireDigest)", () => {
  const llama = {
    id: "llama",
    allowPrerelease: true,
    compare: "integer",
    sources: [
      {
        kind: "github-releases",
        repo: "o/r",
        tagPattern: "^b[0-9]+$",
        allowPrerelease: true,
        asset: "^llama-{tag}\\.zip$",
      },
      { kind: "github-atom", repo: "o/r", tagPattern: "^b[0-9]+$", requireDigest: true },
    ],
  };

  it("with the API limited and the release page unreadable the item fails with the real cause, not ok with no address", async () => {
    const got = await pr.resolve(llama, {
      root: fresh(),
      fetchImpl: net({
        [API]: { status: 403 },
        [ATOM]: { body: atom("b9000") },
      }),
    });
    expect(got.ok).toBe(false);
    expect(String(got.reason)).toMatch(/403/);
    expect(String(got.reason)).toMatch(/github-atom: no SHA-256 is published/);
  });

  it("the pages supply the digest and the address, so the install proceeds", async () => {
    const got = await pr.resolve(llama, {
      root: fresh(),
      fetchImpl: net({
        [API]: { status: 403 },
        [ATOM]: { body: atom("b9000") },
        [assets("b9000")]: { body: page("b9000", [{ name: "llama-b9000.zip", sha: H("e") }]) },
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "b9000",
      sha256: H("e"),
      url: "https://github.com/o/r/releases/download/b9000/llama-b9000.zip",
    });
  });

  it("a row that names a file keeps a version-only answer as a notice, saying why no file came with it", async () => {
    const got = await pr.resolve(
      {
        id: "Tool",
        sources: [{ kind: "github-atom", repo: "o/r" }],
        download: { assetPattern: "^tool-{version}\\.zip$" },
      },
      { root: fresh(), fetchImpl: net({ [ATOM]: { body: atom("v1.2.3") } }) },
    );
    expect(got).toMatchObject({ ok: true, version: "1.2.3", url: null });
    expect(String(got.notice)).toMatch(/no download address could be read/);
  });
});

describe("a second full pass after a pause", () => {
  it("asks the whole chain again when every source was out of reach (5xx), and takes the answer of the second pass", async () => {
    const seen: string[] = [];
    const got = await pr.resolve(spec, {
      root: fresh(),
      passPausesMs: [0],
      fetchImpl: net(
        {
          [API]: (n) =>
            n === 1
              ? { status: 503 }
              : {
                  body: JSON.stringify([
                    {
                      tag_name: "v1.2.3",
                      assets: [
                        {
                          name: "tool-1.2.3.zip",
                          state: "uploaded",
                          size: 5,
                          digest: `sha256:${H("b")}`,
                          browser_download_url:
                            "https://github.com/o/r/releases/download/v1.2.3/tool-1.2.3.zip",
                        },
                      ],
                    },
                  ]),
                },
        },
        seen,
      ),
    });
    expect(got).toMatchObject({ ok: true, version: "1.2.3", sha256: H("b") });
    expect(seen.filter((u) => u === API)).toHaveLength(2);
  });

  it("also repeats after a 5xx, and stops after the listed passes", async () => {
    const seen: string[] = [];
    const got = await pr.resolve(spec, {
      root: fresh(),
      passPausesMs: [0, 0],
      fetchImpl: net({ [API]: { status: 503 } }, seen),
    });
    expect(got.ok).toBe(false);
    expect(seen.filter((u) => u === API)).toHaveLength(3);
  });

  it("does not repeat a refusal that is a policy answer (a version above the cap)", async () => {
    const seen: string[] = [];
    await pr.resolve(
      { ...spec, cap: "1.0.0" },
      {
        root: fresh(),
        passPausesMs: [0, 0],
        fetchImpl: net(
          {
            [API]: {
              body: JSON.stringify([{ tag_name: "v1.2.3", assets: [] }]),
            },
          },
          seen,
        ),
      },
    );
    expect(seen.filter((u) => u === API)).toHaveLength(1);
  });

  it("waits the Retry-After of the answer, else the listed pause", async () => {
    const started = Date.now();
    await pr.resolve(spec, {
      root: fresh(),
      passPausesMs: [1],
      fetchImpl: net({ [API]: { status: 429, headers: { "retry-after": "0" } } }),
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("mirrors serve the same bytes against the same digest", () => {
  const BYTES = Buffer.from("the bytes of tool 1.0.0");
  const PRIMARY = "https://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip";
  const MIRROR = "https://getcomposer.org/download/1.0.0/tool-1.0.0.zip";
  const resolved = (over: Json = {}): Json => ({
    id: "Tool",
    ok: true,
    version: "1.0.0",
    tag: "v1.0.0",
    url: PRIMARY,
    sha256: sha(BYTES),
    digestSource: "official",
    size: BYTES.length,
    mirrors: [MIRROR],
    ...over,
  });

  it("falls through to the mirror when the first address fails", async () => {
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(resolved(), {
      dest,
      root: fresh(),
      fetchImpl: net({ [PRIMARY]: { status: 500 }, [MIRROR]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
    expect(readFileSync(dest)).toEqual(BYTES);
  });

  it("never keeps a mirror whose bytes differ from the digest", async () => {
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(resolved(), {
      dest,
      root: fresh(),
      fetchImpl: net({
        [PRIMARY]: { status: 500 },
        [MIRROR]: { body: Buffer.from("something else") },
      }),
    });
    expect(got.ok).toBe(false);
    expect(existsSync(dest)).toBe(false);
  });

  it("ignores a mirror that is not on the allow-list", async () => {
    const dest = join(fresh(), "tool.zip");
    const seen: string[] = [];
    const got = await pr.download(resolved({ mirrors: ["https://evil.example.net/tool.zip"] }), {
      dest,
      root: fresh(),
      fetchImpl: net({ [PRIMARY]: { status: 500 } }, seen),
    });
    expect(got.ok).toBe(false);
    expect(seen).not.toContain("https://evil.example.net/tool.zip");
  });

  it("the resolver carries the row's download.mirrors, filled with the version", async () => {
    const got = await pr.resolve(
      {
        id: "Composer",
        sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{version}\\.zip$" }],
        download: { mirrors: ["https://getcomposer.org/download/{version}/tool-{version}.zip"] },
      },
      {
        root: fresh(),
        fetchImpl: net({
          [API]: { status: 403 },
          [ATOM]: { body: atom("v1.2.3") },
          [assets("v1.2.3")]: { body: page("v1.2.3", [{ name: "tool-1.2.3.zip", sha: H("a") }]) },
        }),
      },
    );
    expect(got["mirrors"]).toEqual(["https://getcomposer.org/download/1.2.3/tool-1.2.3.zip"]);
  });
});

describe("one file of a branch, read without the API (get-pip)", () => {
  const COMMIT = "a".repeat(40);
  const FEED = "https://github.com/pypa/get-pip/commits/main.atom";
  const RAW = `https://raw.githubusercontent.com/pypa/get-pip/${COMMIT}/public/get-pip.py`;
  const SITE = "https://bootstrap.pypa.io/get-pip.py";
  const BODY = "print('get-pip')\n" + "x".repeat(2000);
  const feed = `<feed><entry><id>tag:github.com,2008:Grit::Commit/${COMMIT}</id><link href="https://github.com/pypa/get-pip/commit/${COMMIT}"/></entry></feed>`;
  const row = {
    id: "get-pip",
    sources: [
      { kind: "github-commit", repo: "pypa/get-pip", branch: "main", path: "public/get-pip.py" },
      {
        kind: "github-commit-web",
        repo: "pypa/get-pip",
        branch: "main",
        path: "public/get-pip.py",
        crossCheck: [SITE],
      },
    ],
  };

  it("with the API limited, the file counts as checked only when the project site serves the same bytes", async () => {
    const got = await pr.resolve(row, {
      root: fresh(),
      fetchImpl: net({
        "https://api.github.com/repos/pypa/get-pip/commits/main": { status: 403 },
        [FEED]: { body: feed },
        [RAW]: { body: BODY },
        [SITE]: { body: BODY },
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: COMMIT,
      url: RAW,
      sha256: sha(BODY),
      digestSource: "vendor-sums",
      mirrors: [SITE],
    });
  });

  it("is refused when the two copies differ, and no digest is invented", async () => {
    const got = await pr.resolve(row, {
      root: fresh(),
      fetchImpl: net({
        "https://api.github.com/repos/pypa/get-pip/commits/main": { status: 403 },
        [FEED]: { body: feed },
        [RAW]: { body: BODY },
        [SITE]: { body: `${BODY}tampered` },
      }),
    });
    expect(got.ok).toBe(false);
    expect(String(got.reason)).toMatch(/could not be matched/);
  });
});

describe("the new reader kinds are valid tool-source kinds", () => {
  it("accepts github-web and github-commit-web with their fields and refuses them without", () => {
    const doc = (source: Json) => ({
      version: 1,
      rows: {
        X: {
          home: "friday-root",
          homeReason: "a test row",
          sources: [source, { kind: "github-api", repo: "o/r" }],
          checked: "2026-12-07",
        },
      },
    });
    const run = (source: Json) => JSON.stringify(vendor.validateToolSourceFile(doc(source), "t"));
    expect(run({ kind: "github-web", repo: "o/r" })).not.toMatch(/unknown reader kind/);
    expect(run({ kind: "github-commit-web", repo: "o/r" })).toMatch(/needs \\"path\\"/);
  });
});

describe("an optional file with no published digest anywhere (knownGood, never first-seen)", () => {
  const URL_ = "https://github.com/o/r/releases/download/v0.5.1/embedding_model.onnx";
  const BYTES = Buffer.from("embedding bytes");
  const record = (over: Json = {}): Json => ({
    id: "wake-embed",
    ok: true,
    version: "0.5.1",
    tag: "v0.5.1",
    url: URL_,
    sha256: "",
    digestSource: "none",
    size: 0,
    ...over,
  });

  it("is refused with no digest, as before", async () => {
    const got = await pr.download(record(), {
      dest: join(fresh(), "m.onnx"),
      root: fresh(),
      fetchImpl: net({ [URL_]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/no SHA-256 is published/);
  });

  it("the old firstSeenOk flag no longer opens the door on a fresh machine", async () => {
    const root = fresh();
    const got = await pr.download(record({ firstSeenOk: true }), {
      dest: join(fresh(), "m.onnx"),
      root,
      fetchImpl: net({ [URL_]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/no SHA-256 is published/);
    const checked = vendor.validateToolSourceFile(
      {
        version: 1,
        rows: {
          x: {
            home: "friday-root",
            sources: [{ kind: "github-web", repo: "o/r" }],
            firstSeenOk: true,
          },
        },
      },
      "t",
    ) as { warnings: string[] };
    expect(checked.warnings.join(" ")).toMatch(/firstSeenOk/);
  });

  it("a release with no digest is held to the knownGood pin: right bytes taken, swapped bytes refused", async () => {
    const pinned = { sha256: sha(BYTES), size: BYTES.length, digestSource: "pinned" };
    const ok = await pr.download(record(pinned), {
      dest: join(fresh(), "m.onnx"),
      root: fresh(),
      fetchImpl: net({ [URL_]: { body: BYTES } }),
    });
    expect(ok).toMatchObject({ ok: true, firstSeen: false, digestSource: "pinned" });
    const swapped = await pr.download(record(pinned), {
      dest: join(fresh(), "m2.onnx"),
      root: fresh(),
      fetchImpl: net({ [URL_]: { body: Buffer.from("swapped bytes!!") } }),
    });
    expect(swapped.ok).toBe(false);
  });

  it("the wake embedding row carries a valid knownGood pin and no firstSeenOk", () => {
    const weights = require_("../../electron/voice-weights.cjs") as {
      HELPER_SPECS?: Record<string, Json>;
    };
    const spec = weights.HELPER_SPECS?.["wake-embed"];
    expect(spec?.["firstSeenOk"]).toBeUndefined();
    expect(spec?.["knownGood"]).toMatchObject({
      version: "0.5.1",
      url: "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/embedding_model.onnx",
      sha256: "70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f",
      size: 1326578,
    });
    expect(vendor.knownGoodProblem(spec?.["knownGood"])).toBe("");
  });
});

describe("the CMake feed has a road that needs no GitHub file list", () => {
  const feeds = require_("../../electron/vendor-sources.cjs") as {
    FEEDS: Record<string, (o: Json) => Promise<Json | null>>;
  };
  const SUMS = "https://cmake.org/files/v4.5/cmake-4.5.1-SHA-256.txt";
  const name = "cmake-4.5.1-windows-x86_64.zip";

  it("takes the zip and its digest from cmake.org when only the tag could be read from GitHub", async () => {
    const latest = {
      ok: true,
      status: 200,
      url: "https://github.com/Kitware/CMake/releases/tag/v4.5.1",
      headers: { get: () => null },
      body: { cancel: async () => undefined },
      text: async () => "",
    };
    const fetchImpl = async (url: string) => {
      if (url === "https://github.com/Kitware/CMake/releases/latest") return latest;
      return net({ [SUMS]: { body: `${H("a")}  ${name}\n${H("b")}  other.zip\n` } })(url);
    };
    const got = await feeds.FEEDS["CMake"]!({ fetchImpl });
    expect(got).toMatchObject({
      version: "4.5.1",
      source: "cmake.org",
      url: `https://cmake.org/files/v4.5/${name}`,
      sha256: H("a"),
      bin: "cmake-4.5.1-windows-x86_64/bin/cmake.exe",
    });
  });

  it("gives no installer when cmake.org lists no digest for the file", async () => {
    const fetchImpl = async (url: string) => {
      if (url === "https://github.com/Kitware/CMake/releases/latest")
        return {
          ok: true,
          status: 200,
          url: "https://github.com/Kitware/CMake/releases/tag/v4.5.1",
          headers: { get: () => null },
          body: { cancel: async () => undefined },
          text: async () => "",
        };
      return net({ [SUMS]: { body: `${H("b")}  other.zip\n` } })(url);
    };
    const got = await feeds.FEEDS["CMake"]!({ fetchImpl });
    expect(got?.["url"]).toBeUndefined();
    expect(got?.["version"]).toBe("4.5.1");
  });
});

describe("the releases feed never names a pre-release unless the source allows it", () => {
  const feedOf = (...tags: string[]) =>
    `<feed>${tags
      .map(
        (t) =>
          `<entry><id>x</id><link rel="alternate" href="https://github.com/o/r/releases/tag/${t}"/></entry>`,
      )
      .join("")}</feed>`;

  it("skips rc, alpha, beta, preview, pre, nightly, canary, dev and snapshot tags", () => {
    for (const bad of [
      "v2.98.0-rc1.windows.1",
      "7.2.0-preview.3",
      "v5.5.3-rc.1",
      "v1.0.0-alpha",
      "v1.0.0-beta.2",
      "v1.0.0-pre1",
      "nightly",
      "v3.0-canary.4",
      "v3.0.0-dev",
      "v3.0.0-SNAPSHOT",
      "1.2.0rc1",
    ]) {
      expect(vendor.isPrereleaseTag(bad), bad).toBe(true);
      expect(() => vendor.parseAtomTag(feedOf(bad)), bad).toThrow(/no release/);
    }
    expect(vendor.parseAtomTag(feedOf("v2.98.0-rc1.windows.1", "v2.56.1.windows.2")).tag).toBe(
      "v2.56.1.windows.2",
    );
  });

  it("keeps real stable tags that only look odd: 7.1.1-39, b13171, release-1.2.3, jq-1.8.2", () => {
    for (const good of ["7.1.1-39", "b13171", "release-1.2.3", "jq-1.8.2", "v2.56.1.windows.2"]) {
      expect(vendor.isPrereleaseTag(good), good).toBe(false);
      expect(vendor.parseAtomTag(feedOf(good)).tag).toBe(good);
    }
  });

  it("allowPrerelease:true keeps the rc", () => {
    expect(
      vendor.parseAtomTag(feedOf("v5.5.3-rc.1", "v5.5.2"), undefined, undefined, true).tag,
    ).toBe("v5.5.3-rc.1");
  });

  it("the github-atom reader passes the row's allowPrerelease and an all-pre-release feed answers 'no release'", async () => {
    const readers = (
      require_("../../electron/vendor-sources.cjs") as {
        SOURCE_READERS: Record<string, (s: Json, c: Json) => Promise<Json>>;
      }
    ).SOURCE_READERS;
    const fetchImpl = async (url: string) => ({
      ok: true,
      status: 200,
      url,
      headers: { get: () => null },
      text: async () => feedOf("v1.0.0-rc.2"),
    });
    await expect(readers["github-atom"]!({ repo: "o/r" }, { fetchImpl })).rejects.toThrow(
      /no release/,
    );
    const kept = await readers["github-atom"]!(
      { repo: "o/r", allowPrerelease: true },
      { fetchImpl },
    );
    expect(kept["value"].tag).toBe("v1.0.0-rc.2");
  });
});

describe("llama.cpp on the public pages: source-only tags skipped, the /releases list read", () => {
  const llama = {
    id: "llama web",
    compare: "integer",
    allowPrerelease: true,
    sources: [
      {
        kind: "github-releases",
        repo: "o/r",
        tagPattern: "^b[0-9]+$",
        allowPrerelease: true,
        asset: "^llama-{tag}-bin-win-cpu-x64\\.zip$",
      },
    ],
  };
  const sourceOnly = (tag: string) =>
    `<ul><li><a href="/o/r/archive/refs/tags/${tag}.zip">Source code (zip)</a></li>` +
    `<li><a href="/o/r/archive/refs/tags/${tag}.tar.gz">Source code (tar.gz)</a></li></ul>`;
  const LIST = "https://github.com/o/r/releases";
  const listPage = (...tags: string[]) =>
    tags.map((t) => `<a href="/o/r/releases/tag/${t}" class="Link--primary">${t}</a>`).join("\n");
  const NEWEST = Array.from({ length: 12 }, (_, i) => `b${13250 - i}`);

  it("finds b13171 with its printed digest when the atom names only source-only tags", async () => {
    const table: Table = {
      [API]: { status: 403 },
      [ATOM]: { body: atom(...NEWEST.slice(0, 10)) },
      [LIST]: { body: listPage(...NEWEST.slice(0, 10)) },
      [`${LIST}?page=2`]: { body: listPage(...NEWEST.slice(10), "b13171", "b13170") },
      [assets("b13171")]: {
        body: page("b13171", [{ name: "llama-b13171-bin-win-cpu-x64.zip", sha: H("7") }]),
      },
    };
    for (const t of NEWEST) table[assets(t)] = { body: sourceOnly(t) };
    const got = await pr.resolve(llama, {
      root: fresh(),
      passPausesMs: [],
      retryPauseMs: 0,
      fetchImpl: net(table),
    });
    expect(got).toMatchObject({
      ok: true,
      tag: "b13171",
      url: "https://github.com/o/r/releases/download/b13171/llama-b13171-bin-win-cpu-x64.zip",
      sha256: H("7"),
    });
  });

  it("a release list of only source-only tags is a plain miss, not a cut-off page", async () => {
    const table: Table = {
      [API]: { status: 403 },
      [ATOM]: { body: atom("b13250", "b13249") },
      [LIST]: { body: listPage("b13250", "b13249") },
    };
    for (const t of ["b13250", "b13249"]) table[assets(t)] = { body: sourceOnly(t) };
    const got = await pr.resolve(llama, {
      root: fresh(),
      passPausesMs: [],
      retryPauseMs: 0,
      fetchImpl: net(table),
    });
    expect(got.ok).toBe(false);
    expect(got.sha256 ?? null).toBeNull();
    expect(String(got.reason)).not.toMatch(/empty or cut off/);
  });
});

describe("github-web hands back the releases below the newest (fallbackReleases), with page digests only", () => {
  const web = (fallbackReleases?: number) => ({
    kind: "github-web",
    repo: "o/r",
    strip: "^b",
    tagPattern: "^b[0-9]+$",
    allowPrerelease: true,
    compare: "integer",
    asset: "^llama-{tag}-bin-win-cpu-x64\\.zip$",
    ...(fallbackReleases === undefined ? {} : { fallbackReleases }),
  });
  const cpu = (tag: string) => ({ name: `llama-${tag}-bin-win-cpu-x64.zip`, sha: sha(tag) });
  const gpu = (tag: string, digest = true) => ({
    name: `llama-${tag}-bin-win-vulkan-x64.zip`,
    ...(digest ? { sha: sha(`vk-${tag}`) } : {}),
  });

  it("the newest keeps its own files; the releases below carry only the files with a printed SHA-256", async () => {
    const table: Table = {
      [ATOM]: { body: atom("b13506", "b13505", "b13504") },
      [assets("b13506")]: { body: page("b13506", [cpu("b13506")]) },
      [assets("b13505")]: { body: page("b13505", [cpu("b13505"), gpu("b13505", false)]) },
      [assets("b13504")]: { body: page("b13504", [cpu("b13504"), gpu("b13504")]) },
    };
    const got = await vendor.githubWebRelease(web(10), { fetchImpl: net(table) });
    expect(got).toMatchObject({ tag: "b13506", version: "13506" });
    expect(got["older"].map((o: Json) => o["tag"])).toEqual(["b13505", "b13504"]);
    const [b13505, b13504] = got["older"] as Json[];
    expect(b13505!.assets!.map((a) => a.name)).toEqual(["llama-b13505-bin-win-cpu-x64.zip"]);
    expect(b13504!.assets!.map((a) => a.name)).toEqual([
      "llama-b13504-bin-win-cpu-x64.zip",
      "llama-b13504-bin-win-vulkan-x64.zip",
    ]);
    for (const o of got["older"] as Json[])
      for (const a of o.assets!) expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("the look-back is bounded, and a source without fallbackReleases reads no page below the newest", async () => {
    const tags = Array.from({ length: 12 }, (_, i) => `b${13600 - i}`);
    const table: Table = { [ATOM]: { body: atom(...tags) } };
    for (const t of tags) table[assets(t)] = { body: page(t, [cpu(t), gpu(t)]) };
    const seen: string[] = [];
    const got = await vendor.githubWebRelease(web(10), { fetchImpl: net(table, seen) });
    expect(got["tag"]).toBe("b13600");
    expect(got["older"]).toHaveLength(vendor.WEB_FALLBACK_RELEASES);
    expect(got["older"][0]["tag"]).toBe("b13599");
    expect(seen.filter((u) => u.includes("/expanded_assets/"))).toHaveLength(
      1 + vendor.WEB_FALLBACK_RELEASES,
    );
    const plainSeen: string[] = [];
    const plain = await vendor.githubWebRelease(web(), { fetchImpl: net(table, plainSeen) });
    expect(plain["tag"]).toBe("b13600");
    expect("older" in plain).toBe(false);
    expect(plainSeen.filter((u) => u.includes("/expanded_assets/"))).toHaveLength(1);
  });

  it("a page below the newest that does not answer ends the look-back; one that answers 404 is only skipped", async () => {
    const tags = ["b13506", "b13505", "b13504", "b13503", "b13502"];
    const table: Table = { [ATOM]: { body: atom(...tags) } };
    for (const t of tags) table[assets(t)] = { body: page(t, [cpu(t), gpu(t)]) };
    delete table[assets("b13505")];
    const seen: string[] = [];
    const base = net(table, seen);
    const fetchImpl = async (url: string) => {
      if (url === assets("b13503")) {
        seen.push(url);
        throw new Error("socket hang up");
      }
      return base(url);
    };
    const got = await vendor.githubWebRelease(web(10), { fetchImpl });
    expect(got["tag"]).toBe("b13506");
    expect(got["older"].map((o: Json) => o["tag"])).toEqual(["b13504"]);
    expect(seen).not.toContain(assets("b13502"));
  });

  it("source-only tags below the newest are skipped, and no older list is added when none has a file", async () => {
    const table: Table = {
      [ATOM]: { body: atom("b13506", "b13505") },
      [assets("b13506")]: { body: page("b13506", [cpu("b13506")]) },
      [assets("b13505")]: {
        body: `<ul><li><a href="/o/r/archive/refs/tags/b13505.zip">Source code (zip)</a></li></ul>`,
      },
    };
    const got = await vendor.githubWebRelease(web(10), { fetchImpl: net(table) });
    expect(got["tag"]).toBe("b13506");
    expect("older" in got).toBe(false);
  });
});
