/**
 * The llama.cpp "latest" source. The upstream `releases/latest` is a semver source-only release; the Windows zips live
 * in the bNNNN releases, which upstream flags as pre-releases. The `github-releases` reader takes the newest bNNNN tag
 * that has the Windows CPU zip and adopts it at once (no waiting period). A version seen only by the atom feed carries
 * no digest, so it is used only when the stored resolve of an earlier run holds a digest for that tag. Nothing is
 * pinned in the config: the last resolve is the end of the chain. A fake network; no clock.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const engines = require_(path.join(root, "electron/engine-install.cjs"));

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1_800_000_000_000;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const SERVER = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const spec = () => engines.ENGINES["llama.cpp"];

type Asset = { name: string; digest?: string };
const zip = (tag: string, kind = "cpu-x64", withDigest = true): Asset => {
  const name = `llama-${tag}-bin-win-${kind}.zip`;
  return withDigest ? { name, digest: `sha256:${sha(name)}` } : { name };
};
const release = (tag: string, assets: Asset[], extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  draft: false,
  // upstream marks every bNNNN build a pre-release
  prerelease: true,
  assets: assets.map((a) => ({
    name: a.name,
    browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${a.name}`,
    size: 1000,
    state: "uploaded",
    ...(a.digest ? { digest: a.digest } : {}),
  })),
  ...extra,
});
/** What upstream shows now: a semver source-only release on top, the bNNNN builds below. */
const sourceOnly = release("v1.1.0", [{ name: "llama.cpp-v1.1.0-source.tar.gz" }]);

function net(routes: { list?: unknown; atom?: string; down?: boolean }) {
  const calls: string[] = [];
  const answer = (body: string, ok = true, status = 200) => ({
    ok,
    status,
    url: "",
    headers: { get: () => null },
    text: async () => body,
  });
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (routes.down) throw new Error("offline");
    if (url.includes("/releases?per_page=30") && routes.list !== undefined)
      return answer(JSON.stringify(routes.list));
    if (url.endsWith("/releases.atom") && routes.atom !== undefined) return answer(routes.atom);
    return answer("", false, 503);
  };
  return { fetchImpl, calls };
}
const atom = (...tags: string[]) =>
  `<feed>${tags
    .map(
      (t) =>
        `<entry><link href="https://github.com/ggml-org/llama.cpp/releases/tag/${t}"/></entry>`,
    )
    .join("")}</feed>`;

const sources = () => engines.engineSources(spec());
const resolve = (n: ReturnType<typeof net>, store: unknown = null, at = T0) =>
  vendor.resolveLatest("llama.cpp", sources(), {
    fetchImpl: n.fetchImpl,
    store,
    now: () => at,
    force: true,
  });
const memoryStore = () => vendor.createFeedStore({ file: "" });

/**
 * The answer an earlier run stored (`<root>/cache/resolved.json`), which the engine's last source reads. Nothing is
 * written in the config: this fixture stands for a previous successful resolve.
 */
const STORED_TAG = "b13040";
function withStoredResolve<T>(fn: (stored: { tag: string; name: string; sha256: string }) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-stored-"));
  const name = `llama-${STORED_TAG}-bin-win-cpu-x64.zip`;
  const stored = { tag: STORED_TAG, name, sha256: sha(name) };
  mkdirSync(path.join(dir, "cache"), { recursive: true });
  writeFileSync(
    path.join(dir, "cache", "resolved.json"),
    JSON.stringify({
      schema: 1,
      entries: {
        llamacpp: {
          resolvedAt: 1,
          runId: null,
          etag: null,
          lastModified: null,
          srcIndex: 0,
          result: {
            id: "llamacpp",
            ok: true,
            version: "13040",
            tag: STORED_TAG,
            url: `https://github.com/ggml-org/llama.cpp/releases/download/${STORED_TAG}/${name}`,
            sha256: stored.sha256,
            digestSource: "official",
            size: 25_000_000,
            source: "github-releases",
            assetName: name,
          },
        },
      },
    }),
  );
  const before = process.env["FRIDAY_ROOT"];
  process.env["FRIDAY_ROOT"] = dir;
  const restore = () => {
    if (before === undefined) delete process.env["FRIDAY_ROOT"];
    else process.env["FRIDAY_ROOT"] = before;
    rmSync(dir, { recursive: true, force: true });
  };
  let out: T;
  try {
    out = fn(stored);
  } catch (error) {
    restore();
    throw error;
  }
  if (out instanceof Promise) return out.finally(restore) as T;
  restore();
  return out;
}

const downloader = (downloads: string[]) => ({
  download: async (url: string, dest: string) => {
    const name = decodeURIComponent(url.split("/").pop()!);
    downloads.push(name);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, name);
  },
  extract: async (_z: string, dest: string) => {
    mkdirSync(dest, { recursive: true });
    writeFileSync(path.join(dest, SERVER), "server");
    return { ok: true };
  },
  health: async () => ({ ok: true }),
  diskFree: () => 50 * 1024 ** 3,
  now: () => T0,
});
const PC = {
  ramGb: 16,
  gpus: [],
  gpuVendor: null,
  vramFreeGb: null,
  cudaReady: false,
  vulkan: false,
  cpu: { avx2: true, avx512: false },
  cuda: { driverCuda: null },
};

describe("github-releases: the newest bNNNN release that has the Windows CPU zip", () => {
  it("v1.1.0 (source only) on top and b13074 with the zip below resolves b13074", async () => {
    const n = net({ list: [sourceOnly, release("b13074", [zip("b13074")])] });
    const out = await resolve(n);
    expect(out).toMatchObject({
      ok: true,
      version: "13074",
      tag: "b13074",
      source: "github-releases",
    });
    expect(out.pinned).toBe(false);
    const hit = out.assets.find((a: { name: string }) => /win-cpu-x64\.zip$/.test(a.name));
    expect(hit.sha256).toBe(sha("llama-b13074-bin-win-cpu-x64.zip"));
    expect(n.calls[0]).toBe("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30");
  });

  it("the resolved release plans a CPU install with that digest (no stored answer used)", async () => {
    const n = net({ list: [sourceOnly, release("b13074", [zip("b13074")])] });
    const answer = await resolve(n);
    const rel = engines.releaseForInstall(spec(), answer);
    expect(rel).toMatchObject({ ok: true, usedPin: false, tag: "b13074", version: "13074" });
    const planned = spec().plan({ backend: "cpu", variant: "avx2" }, rel.assets);
    expect(planned).toMatchObject({ ok: true });
    expect(planned.zips[0].sha256).toBe(sha("llama-b13074-bin-win-cpu-x64.zip"));
  });

  it("the newest release is the one resolved; a zip with no published digest is refused at the plan, never installed", async () => {
    const n = net({
      list: [
        sourceOnly,
        release("b13100", [zip("b13100", "cpu-x64", false)]),
        release("b13074", [zip("b13074")]),
      ],
    });
    const out = await resolve(n);
    expect(out).toMatchObject({ ok: true, tag: "b13100", source: "github-releases" });
    const rel = engines.releaseForInstall(spec(), out);
    const planned = spec().plan({ backend: "cpu", variant: "avx2" }, rel.assets);
    expect(planned.ok).toBe(false);
    expect(planned.reason).toMatch(/SHA-256/);
  });

  it("drafts and tags that are not bNNNN are never taken; upstream's pre-release flag does not hide a bNNNN build", async () => {
    const n = net({
      list: [
        release("b13200", [zip("b13200")], { draft: true }),
        release("b13190", [zip("b13190")], { prerelease: true }),
        release("b13180-rc1", [zip("b13180-rc1")]),
        release("b13074", [zip("b13074")]),
      ],
    });
    expect(await resolve(n)).toMatchObject({ ok: true, tag: "b13190" });
  });

  it("nothing answers and no earlier resolve is stored: no release, and every source is named", async () => {
    const n = net({
      list: [sourceOnly],
      atom: atom("v1.1.0", "b13074", "b13000"),
    });
    const out = await resolve(n);
    expect(out.ok).toBe(false);
    expect(out.attempts.map((a: { source: string; ok: boolean }) => [a.source, a.ok])).toEqual([
      ["github-releases", false],
      ["github-web", false],
      ["github-atom", false],
    ]);
  });

  it("the stored resolve of an earlier run ends the chain when every source fails", () =>
    withStoredResolve(async (stored) => {
      const out = await resolve(net({ down: true }));
      expect(out).toMatchObject({ ok: true, pinned: true, source: "pinned", tag: STORED_TAG });
      expect(out.assets[0]).toMatchObject({ name: stored.name, sha256: stored.sha256 });
    }));
});

describe("the atom feed carries no digest: used only where the stored resolve holds one for that tag", () => {
  it("an atom-only newer tag (no digest) fails closed to the stored resolve", () =>
    withStoredResolve(async () => {
      const out = await resolve(net({ atom: atom("v1.1.0", "b13074") }));
      expect(out).toMatchObject({ ok: true, pinned: true, tag: STORED_TAG });
      const attempt = out.attempts.find((a: { source: string }) => a.source === "github-atom");
      expect(attempt.ok).toBe(false);
      expect(attempt.error).toMatch(/SHA-256/);
    }));

  it("an atom answer for the stored tag takes the stored digest, the semver tag above it is skipped", () =>
    withStoredResolve(async (stored) => {
      const out = await resolve(net({ atom: atom("v1.1.0", STORED_TAG) }));
      expect(out).toMatchObject({ ok: true, source: "github-atom", tag: STORED_TAG });
      expect(out.assets).toEqual(spec().pinned.assets);
      expect(out.assets[0].sha256).toBe(stored.sha256);
    }));

  it("the chain is github-releases, github-web, github-atom (bNNNN only), then the stored resolve", () => {
    expect(sources().map((s: { kind: string }) => s.kind)).toEqual([
      "github-releases",
      "github-web",
      "github-atom",
    ]);
    withStoredResolve(() =>
      expect(sources().map((s: { kind: string }) => s.kind)).toEqual([
        "github-releases",
        "github-web",
        "github-atom",
        "pinned",
      ]),
    );
    const [list, web, feed] = sources();
    expect(web).toMatchObject({
      repo: "ggml-org/llama.cpp",
      tagPattern: list.tagPattern,
      allowPrerelease: true,
      compare: "integer",
      fallbackReleases: engines.WALK_BACK_LIMIT,
      requireDigest: true,
      asset: list.asset,
    });
    expect(list).toMatchObject({
      repo: "ggml-org/llama.cpp",
      tagPattern: "^b[0-9]+$",
      allowPrerelease: true,
      compare: "integer",
    });
    expect(list.cadenceDays).toBeUndefined();
    expect(list.asset.replace("{tag}", "b1")).toBe("^llama-b1-bin-win-cpu-x64\\.zip$");
    expect(feed).toMatchObject({ tagPattern: "^b\\d+$", requireDigest: true });
  });
});

describe("no waiting period: the newest release is adopted at once, one download per distinct tag", () => {
  it("a newer tag seen two days later is the one resolved, with nothing held back", async () => {
    const store = memoryStore();
    const first = await resolve(net({ list: [release("b13074", [zip("b13074")])] }), store, T0);
    expect(first.tag).toBe("b13074");
    const newer = net({
      list: [release("b13100", [zip("b13100")]), release("b13074", [zip("b13074")])],
    });
    const early = await resolve(newer, store, T0 + 2 * DAY);
    expect(early).toMatchObject({ ok: true, tag: "b13100" });
    expect(early.held).toBeUndefined();
  });

  it("each new tag downloads once and the same tag again is reused", async () => {
    const store = memoryStore();
    const downloads: string[] = [];
    const deps = downloader(downloads);
    const lists = [
      [release("b13074", [zip("b13074")])],
      [release("b13100", [zip("b13100")]), release("b13074", [zip("b13074")])],
      [release("b13130", [zip("b13130")]), release("b13100", [zip("b13100")])],
      [release("b13130", [zip("b13130")]), release("b13100", [zip("b13100")])],
    ];
    const dir = mkdtempSync(path.join(tmpdir(), "friday-latest-"));
    try {
      const outs = [];
      for (const [i, list] of lists.entries()) {
        const answer = await resolve(net({ list }), store, T0 + i * 2 * DAY);
        outs.push(
          await engines.installEngine(
            dir,
            spec(),
            { release: engines.releaseForInstall(spec(), answer), facts: PC },
            deps,
          ),
        );
      }
      expect(outs.map((o) => o.ok)).toEqual([true, true, true, true]);
      expect(outs.map((o) => o.tag)).toEqual(["b13074", "b13100", "b13130", "b13130"]);
      expect(outs.map((o) => Boolean(o.reused))).toEqual([false, false, false, true]);
      expect(downloads).toEqual([
        "llama-b13074-bin-win-cpu-x64.zip",
        "llama-b13100-bin-win-cpu-x64.zip",
        "llama-b13130-bin-win-cpu-x64.zip",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reuse: an install that is current and healthy is never downloaded again", () => {
  const facts = {
    ramGb: 16,
    gpus: [],
    gpuVendor: null,
    vramFreeGb: null,
    cudaReady: false,
    vulkan: false,
    cpu: { avx2: true, avx512: false },
    cuda: { driverCuda: null },
  };
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "friday-reuse-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const deps = (log: string[], healthy = true) => ({
    download: async (url: string, dest: string) => {
      const name = decodeURIComponent(url.split("/").pop()!);
      log.push(name);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, name);
    },
    extract: async (_z: string, to: string) => {
      mkdirSync(to, { recursive: true });
      writeFileSync(path.join(to, SERVER), "server");
      return { ok: true };
    },
    health: async () => (healthy ? { ok: true } : { ok: false, reason: "it did not start" }),
    diskFree: () => 50 * 1024 ** 3,
    now: () => T0,
  });
  const rel = (tag: string) => ({
    ok: true,
    version: tag.replace(/^b/, ""),
    tag,
    source: "github-list",
    assets: [zip(tag)].map((a) => ({
      name: a.name,
      url: `https://x/${a.name}`,
      bytes: 10,
      sha256: sha(a.name),
    })),
  });

  it("the same or an older release is reused; a newer one installs", async () => {
    const log: string[] = [];
    await engines.installEngine(dir, spec(), { release: rel("b13074"), facts }, deps(log));
    const same = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b13074"), facts },
      deps(log),
    );
    const older = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b12000"), facts },
      deps(log),
    );
    expect(same).toMatchObject({ ok: true, reused: true, tag: "b13074" });
    expect(older).toMatchObject({ ok: true, reused: true, tag: "b13074" });
    expect(log).toHaveLength(1);
    const newer = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b13100"), facts },
      deps(log),
    );
    expect(newer).toMatchObject({ ok: true, tag: "b13100" });
    expect(newer.reused).toBeFalsy();
    expect(log).toHaveLength(2);
  });

  it("an install that no longer starts is not reused: the zip is fetched again", async () => {
    const log: string[] = [];
    await engines.installEngine(dir, spec(), { release: rel("b13074"), facts }, deps(log));
    const sick = deps(log);
    let calls = 0;
    sick.health = async () => (++calls === 1 ? { ok: false, reason: "dll missing" } : { ok: true });
    const out = await engines.installEngine(dir, spec(), { release: rel("b13074"), facts }, sick);
    expect(out.ok).toBe(true);
    expect(out.reused).toBeFalsy();
    expect(log).toHaveLength(2);
  });

  it("a marker flagged unhealthy is never reused", async () => {
    const log: string[] = [];
    const first = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b13074"), facts },
      deps(log),
    );
    const markerFile = path.join(path.dirname(first.bin), engines.MARKER);
    const marker = JSON.parse(readFileSync(markerFile, "utf8"));
    writeFileSync(markerFile, JSON.stringify({ ...marker, healthy: false }));
    const again = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b13074"), facts },
      deps(log),
    );
    expect(again.reused).toBeFalsy();
    expect(log).toHaveLength(2);
  });
});

describe("offline and privacy keep the cache", () => {
  it("every source down after one good answer: the stored release is served, marked stale, with its digest", async () => {
    const store = memoryStore();
    await resolve(net({ list: [sourceOnly, release("b13074", [zip("b13074")])] }), store, T0);
    const out = await resolve(net({ down: true }), store, T0 + 3 * DAY);
    expect(out).toMatchObject({ ok: true, tag: "b13074", stale: true, via: "cache" });
    expect(out.assets.find((a: { name: string }) => /cpu-x64\.zip$/.test(a.name)).sha256).toBe(
      sha("llama-b13074-bin-win-cpu-x64.zip"),
    );
  });

  it("the refresh plan still holds the cache in privacy mode and offline", () => {
    expect(vendor.planFeedRefresh({ privacy: true }).refresh).toBe(false);
    expect(vendor.planFeedRefresh({ online: false }).refresh).toBe(false);
  });
});

describe("the releases just below the newest are handed back, each with its own files", () => {
  const full = (tag: string) => [
    zip(tag),
    zip(tag, "cuda-13.5-x64"),
    { name: "cudart-llama-bin-win-cuda-13.5-x64.zip", digest: `sha256:${sha("cudart-13.5")}` },
  ];
  const withoutFallback = () =>
    sources().map((s: Record<string, unknown>) => {
      const { fallbackReleases: _kept, ...rest } = s;
      return rest;
    });

  it("the newest keeps only the CPU zip, the two below it carry their CPU and CUDA zips with 64-hex digests", async () => {
    const n = net({
      list: [
        sourceOnly,
        release("b13345", [zip("b13345")]),
        release("b13344", full("b13344")),
        release("b13343", full("b13343")),
      ],
    });
    const out = await resolve(n);
    expect(out).toMatchObject({ ok: true, tag: "b13345" });
    expect(out.assets.some((a: { name: string }) => /cuda/.test(a.name))).toBe(false);
    expect(out.older.map((o: { tag: string }) => o.tag)).toEqual(["b13344", "b13343"]);
    for (const o of out.older) {
      expect(o.assets.some((a: { name: string }) => /cuda-13\.5-x64\.zip$/.test(a.name))).toBe(
        true,
      );
      for (const a of o.assets) expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("the list is cut at the limit of ten", async () => {
    const tags = Array.from({ length: 12 }, (_, i) => `b${13400 - i}`);
    const n = net({ list: tags.map((t) => release(t, [zip(t)])) });
    const out = await resolve(n);
    expect(out.tag).toBe("b13400");
    expect(out.older).toHaveLength(engines.WALK_BACK_LIMIT);
    expect(out.older[0].tag).toBe("b13399");
  });

  it("a source that does not ask for them gets no older list", async () => {
    const n = net({
      list: [release("b13345", [zip("b13345")]), release("b13344", full("b13344"))],
    });
    const out = await vendor.resolveLatest("llama.cpp", withoutFallback(), {
      fetchImpl: n.fetchImpl,
      store: null,
      now: () => T0,
      force: true,
    });
    expect(out).toMatchObject({ ok: true, tag: "b13345" });
    expect(out.older).toBeUndefined();
  });

  it("the engine's list source asks for them", () => {
    expect(sources()[0].fallbackReleases).toBe(engines.WALK_BACK_LIMIT);
  });

  describe("a stored answer is checked again, older releases included", () => {
    const entry = (over: Record<string, unknown>) => ({
      version: "5",
      tag: "b5",
      assets: [],
      older: [
        {
          version: "4",
          tag: "b4",
          assets: [{ name: "a.zip", url: "https://github.com/x/a.zip", sha256: sha("a") }],
        },
        {
          version: "3",
          tag: "b3",
          assets: [{ name: "b.zip", url: "http://github.com/x/b.zip", sha256: sha("b") }],
        },
        {
          version: "2",
          tag: "b2",
          assets: [{ name: "c.zip", url: "https://github.com/x/c.zip", sha256: "not-a-digest" }],
        },
      ],
      ...over,
    });

    it("an entry with a plain http url or a digest that is not hex is dropped, a good one stays", () => {
      const out = vendor.trustStored(entry({}), []);
      expect(out.older.map((o: { tag: string }) => o.tag)).toEqual(["b4"]);
      expect(out.older[0].assets[0].sha256).toBe(sha("a"));
    });

    it("a value without older stays without it", () => {
      const { older: _gone, ...plain } = entry({});
      const out = vendor.trustStored(plain, []);
      expect(out.version).toBe("5");
      expect("older" in out).toBe(false);
    });

    it("a digest that clashes with the pin drops the files and the older list with them", () => {
      const pin = {
        kind: "pinned",
        version: "5",
        tag: "b5",
        assets: [{ name: "n.zip", sha256: sha("pinned") }],
      };
      const out = vendor.trustStored(
        entry({
          assets: [{ name: "n.zip", url: "https://github.com/x/n.zip", sha256: sha("other") }],
        }),
        [pin],
      );
      expect(out.assets).toEqual([]);
      expect(out.distrusted).toMatch(/differs from the pinned/);
      expect("older" in out).toBe(false);
    });
  });
});

describe("a limited API: the release pages answer with every Windows zip and the releases below", () => {
  const LLAMA = "https://github.com/ggml-org/llama.cpp";
  const page = (tag: string, names: string[]) =>
    `<ul>${names
      .map(
        (name) =>
          `<li class="Box-row"><a href="/ggml-org/llama.cpp/releases/download/${tag}/${name}">${name}</a>` +
          `<span>sha256:${sha(name)}</span></li>`,
      )
      .join("")}</ul>`;
  const files = (tag: string, gpu: boolean) => [
    `llama-${tag}-bin-win-cpu-x64.zip`,
    ...(gpu
      ? [
          `llama-${tag}-bin-win-cuda-13.5-x64.zip`,
          "cudart-llama-bin-win-cuda-13.5-x64.zip",
          `llama-${tag}-bin-win-vulkan-x64.zip`,
        ]
      : []),
  ];
  const pagesNet = (tags: string[], gpuFrom: number) => {
    const calls: string[] = [];
    const answer = (body: string, status = 200) => ({
      ok: status === 200,
      status,
      url: "",
      headers: { get: () => null },
      text: async () => body,
    });
    const fetchImpl = async (url: string) => {
      calls.push(url);
      // The API is limited: every api.github.com read answers 403.
      if (url.startsWith("https://api.github.com/")) return answer("", 403);
      if (url === `${LLAMA}/releases.atom`) return answer(atom(...tags));
      const m = /\/releases\/expanded_assets\/(b\d+)$/.exec(url);
      if (m) return answer(page(m[1]!, files(m[1]!, tags.indexOf(m[1]!) >= gpuFrom)));
      return answer("", 404);
    };
    return { fetchImpl, calls };
  };

  it("github-releases fails, github-web names the newest release and the GPU zips of the releases below", async () => {
    const tags = ["b13506", "b13505", "b13504"];
    const n = pagesNet(tags, 1);
    const out = await resolve(n);
    expect(out).toMatchObject({ ok: true, tag: "b13506", source: "github-web" });
    expect(out.attempts[0]).toMatchObject({ source: "github-releases", ok: false });
    expect(out.older.map((o: { tag: string }) => o.tag)).toEqual(["b13505", "b13504"]);
    for (const o of out.older) {
      expect(o.assets.some((a: { name: string }) => /vulkan-x64\.zip$/.test(a.name))).toBe(true);
      for (const a of o.assets) expect(a.sha256).toBe(sha(a.name));
    }
  });

  it("the look-back stays bounded on the pages", async () => {
    const tags = Array.from({ length: 12 }, (_, i) => `b${13600 - i}`);
    const out = await resolve(pagesNet(tags, 1));
    expect(out).toMatchObject({ ok: true, tag: "b13600", source: "github-web" });
    expect(out.older).toHaveLength(vendor.WEB_FALLBACK_RELEASES);
    expect(vendor.WEB_FALLBACK_RELEASES).toBeLessThanOrEqual(engines.WALK_BACK_LIMIT);
  });
});
