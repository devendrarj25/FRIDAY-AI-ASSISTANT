/**
 * The release list and per-file downloads behind github:list-releases / github:download-asset /
 * github:apply-source-zip. GitHub and the downloader are injected: no network, no clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const assets = require_(path.join(base, "electron/github-assets.cjs"));
const sync = require_(path.join(base, "electron/github-sync.cjs"));
const { compareBuilds } = require_(
  path.join(base, "electron/release-engine-loader.cjs"),
).releaseEngine();

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ga-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");

const rel = (tag: string, names: [string, number][], extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  name: `FRIDAY ${tag}`,
  draft: false,
  prerelease: false,
  published_at: "2026-01-01T00:00:00Z",
  assets: names.map(([name, size], i) => ({
    id: i + 1,
    name,
    size,
    url: `https://api.github.com/repos/o/r/releases/assets/${i + 1}`,
    browser_download_url: `https://github.com/o/r/releases/download/${tag}/${name}`,
  })),
  ...extra,
});

function fakeSync(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const store: Record<string, unknown> = {};
  const fake = {
    ...sync,
    readConfig: () => ({ repo: "o/r", ...store }),
    updateCfg: (c: any) => ({ ...c, token: "", readOnly: true }),
    writeStoredConfig: (_r: string, patch: any) => Object.assign(store, patch),
    api: async (_cfg: unknown, endpoint: string) => {
      calls.push(endpoint);
      return { ok: true, status: 200, body: [] };
    },
    ...overrides,
  };
  return { fake, calls, store };
}

describe("contractKind", () => {
  it("names every kind the screen filters on", () => {
    const k = assets.contractKind;
    expect(k("FRIDAY-Setup-1.2.5.8.exe")).toBe("setup");
    expect(k("FRIDAY-Portable-1.2.5.8.exe")).toBe("portable");
    expect(k("FRIDAY-Test-Setup-1.2.5.8-test.1.exe")).toBe("test-setup");
    expect(k("FRIDAY-Test-Portable-1.2.5.8-test.1.exe")).toBe("test-portable");
    expect(k("friday-update.json")).toBe("update-manifest");
    expect(k("SHA256SUMS.txt")).toBe("checksums");
    expect(k("CHANGELOG.md")).toBe("changelog");
    expect(k("friday-bundle.json")).toBe("bundle");
    expect(k("FRIDAY-v1-source.zip")).toBe("source-zip");
    expect(k("latest.yml")).toBe("other");
    expect(k("FRIDAY-Setup-1.2.5.8.exe.blockmap")).toBe("other");
  });
});

describe("listReleases", () => {
  it("pages until the list ends, ranks by build, skips drafts and adds each tag's source archive", async () => {
    const page1 = Array.from({ length: 100 }, (_v, i) =>
      rel(`v1.0.${i}`, [["SHA256SUMS.txt", 10]]),
    );
    const page2 = [
      rel("v2.0.0", [["FRIDAY-Setup-2.0.0.0.exe", 200_000_000]]),
      rel("v2.0.1", [], { draft: true }),
      rel("v2.1.0-test.1", [["FRIDAY-Test-Setup-2.1.0.0.exe", 1]], { prerelease: true }),
    ];
    const { fake, calls } = fakeSync({
      api: async (_c: unknown, endpoint: string) => {
        calls.push(endpoint);
        return {
          ok: true,
          status: 200,
          body: endpoint.endsWith("page=1") ? page1 : page2,
          rate: { limit: 60, remaining: 50, resetAt: 1 },
        };
      },
    });
    // Mark one file as already on this PC.
    const installers = path.join(root, "updates", "installers");
    fs.mkdirSync(installers, { recursive: true });
    fs.writeFileSync(path.join(installers, "FRIDAY-Setup-2.0.0.0.exe"), Buffer.alloc(10));
    const out = await assets.listReleases({ root, githubSync: fake, compareBuilds });
    expect(out.ok).toBe(true);
    expect(calls).toEqual([
      "/repos/o/r/releases?per_page=100&page=1",
      "/repos/o/r/releases?per_page=100&page=2",
    ]);
    expect(out.releases).toHaveLength(102);
    expect(out.releases[0].tag).toBe("v2.1.0-test.1");
    expect(out.releases[0]).toMatchObject({ channel: "test", prerelease: true });
    const v2 = out.releases.find((r: any) => r.tag === "v2.0.0");
    expect(v2.channel).toBe("stable");
    const setup = v2.assets.find((a: any) => a.kind === "setup");
    expect(setup).toMatchObject({
      name: "FRIDAY-Setup-2.0.0.0.exe",
      size: 200_000_000,
      downloaded: false,
    });
    const zip = v2.assets.find((a: any) => a.kind === "source-zip");
    expect(zip.name).toBe("FRIDAY-v2.0.0-source.zip");
    expect(out.releases.some((r: any) => r.tag === "v2.0.1")).toBe(false);
    expect(out.rate.remaining).toBe(50);
  });

  it("marks a file downloaded only when its size matches", async () => {
    const { fake } = fakeSync({
      api: async () => ({
        ok: true,
        status: 200,
        body: [rel("v1.0.0", [["FRIDAY-Setup-1.0.0.0.exe", 12]])],
      }),
    });
    const dir = path.join(root, "updates", "installers");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "FRIDAY-Setup-1.0.0.0.exe"), Buffer.alloc(12));
    const out = await assets.listReleases({ root, githubSync: fake, compareBuilds });
    expect(out.releases[0].assets[0].downloaded).toBe(true);
    fs.writeFileSync(path.join(dir, "FRIDAY-Setup-1.0.0.0.exe"), Buffer.alloc(5));
    const again = await assets.listReleases({ root, githubSync: fake, compareBuilds });
    expect(again.releases[0].assets[0].downloaded).toBe(false);
  });

  it("reports offline and a request limit instead of an empty list", async () => {
    const offline = fakeSync({
      api: async () => ({ ok: false, offline: true, error: "GitHub is unreachable: DNS." }),
    });
    expect(
      await assets.listReleases({ root, githubSync: offline.fake, compareBuilds }),
    ).toMatchObject({ ok: false, offline: true });
    const limited = fakeSync({
      api: async () => ({ ok: false, rateLimited: true, resetAt: 5, error: "limit" }),
    });
    expect(
      await assets.listReleases({ root, githubSync: limited.fake, compareBuilds }),
    ).toMatchObject({ ok: false, rateLimited: true, resetAt: 5 });
  });

  it("keeps what it read when a later page fails", async () => {
    let n = 0;
    const { fake } = fakeSync({
      api: async () => {
        n += 1;
        return n === 1
          ? {
              ok: true,
              status: 200,
              body: Array.from({ length: 100 }, (_v, i) => rel(`v1.0.${i}`, [])),
            }
          : { ok: false, error: "boom" };
      },
    });
    const out = await assets.listReleases({ root, githubSync: fake, compareBuilds });
    expect(out.ok).toBe(true);
    expect(out.releases.length).toBe(100);
  });
});

describe("downloadAsset", () => {
  const payload = Buffer.from("FRIDAY file ".repeat(5000));
  const release = rel("v3.0.0", [
    ["FRIDAY-Portable-3.0.0.0.exe", payload.length],
    ["SHA256SUMS.txt", 100],
  ]);

  function harness(opts: { digest?: string } = {}) {
    const digest = opts.digest ?? sha(payload);
    const { fake, store } = fakeSync({
      api: async (_c: unknown, endpoint: string) =>
        endpoint.includes("/releases/tags/")
          ? { ok: true, status: 200, body: release }
          : { ok: true, status: 200, body: { size: 1000 } },
      readReleaseManifest: async () => ({
        manifest: { assets: [{ name: "FRIDAY-Portable-3.0.0.0.exe", sha256: digest }] },
        status: "ok",
      }),
    });
    const seen: any[] = [];
    const downloadToFile = async (o: any) => {
      seen.push(o);
      o.onProgress({
        phase: "Downloading",
        received: 10,
        total: payload.length,
        percent: 0,
        speedBps: 5,
        etaSeconds: 2,
        state: "DOWNLOADING",
      });
      fs.mkdirSync(path.dirname(o.dest), { recursive: true });
      fs.writeFileSync(o.dest, payload);
      const problem = await o.validate(o.dest, payload.length);
      if (problem) {
        fs.rmSync(o.dest, { force: true });
        return { ok: false, error: problem };
      }
      return { ok: true, file: o.dest, bytes: payload.length, attempts: 1 };
    };
    return { fake, store, seen, downloadToFile };
  }

  it("verifies against the manifest, saves in the installers folder and reports the shared progress shape", async () => {
    const { fake, seen, downloadToFile } = harness();
    const events: any[] = [];
    const out = await assets.downloadAsset({
      root,
      tag: "v3.0.0",
      name: "FRIDAY-Portable-3.0.0.0.exe",
      githubSync: fake,
      downloadToFile,
      onProgress: (e: any) => events.push(e),
      id: "d1",
    });
    expect(out).toMatchObject({ ok: true, sha256Verified: true });
    expect(out.path).toBe(path.join(root, "updates", "installers", "FRIDAY-Portable-3.0.0.0.exe"));
    expect(sha(fs.readFileSync(out.path))).toBe(sha(payload));
    expect(seen[0].expectedBytes).toBe(payload.length);
    expect(seen[0].url).toMatch(/^https:\/\/github\.com\//); // no token: github.com, not the API budget
    const live = events.find((e) => e.doneBytes === 10);
    expect(live).toMatchObject({
      id: "d1",
      name: "FRIDAY-Portable-3.0.0.0.exe",
      version: "3.0.0",
      totalBytes: payload.length,
      speedBps: 5,
      etaSec: 2,
      state: "DOWNLOADING",
    });
    expect(events.at(-1).state).toBe("STAGED");
  });

  it("refuses and deletes a file whose digest is not the published one", async () => {
    const { fake, downloadToFile } = harness({ digest: "f".repeat(64) });
    const out = await assets.downloadAsset({
      root,
      tag: "v3.0.0",
      name: "FRIDAY-Portable-3.0.0.0.exe",
      githubSync: fake,
      downloadToFile,
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/checksum mismatch/i);
    expect(
      fs.existsSync(path.join(root, "updates", "installers", "FRIDAY-Portable-3.0.0.0.exe")),
    ).toBe(false);
  });

  it("only names files the release lists", async () => {
    const { fake, downloadToFile } = harness();
    const out = await assets.downloadAsset({
      root,
      tag: "v3.0.0",
      name: "evil.exe",
      githubSync: fake,
      downloadToFile,
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/does not list/);
  });

  it("downloads the source archive with an estimated total and its own part file, and remembers the real size", async () => {
    const zip = Buffer.from("PK-zip");
    const { fake, store } = harness();
    let usedPart = "";
    let usedEstimate = 0;
    const downloadToFile = async (o: any) => {
      usedPart = o.part;
      usedEstimate = o.estimatedBytes;
      fs.mkdirSync(path.dirname(o.dest), { recursive: true });
      fs.writeFileSync(o.dest, zip);
      return { ok: true, file: o.dest, bytes: zip.length };
    };
    const out = await assets.downloadAsset({
      root,
      tag: "v3.0.0",
      name: "FRIDAY-v3.0.0-source.zip",
      githubSync: {
        ...fake,
        api: async (_c: unknown, e: string) =>
          e.includes("/releases/tags/")
            ? { ok: true, body: release }
            : { ok: true, body: { size: 1000 } },
      },
      downloadToFile,
      id: "zz",
    });
    expect(out.ok).toBe(true);
    expect(out.path).toBe(path.join(root, "updates", "sources", "FRIDAY-v3.0.0-source.zip"));
    expect(path.basename(usedPart)).toBe(".download-zz.part");
    expect(usedEstimate).toBe(Math.round(1000 * 1024 * 0.6));
    expect(store["sourceZipBytes"]).toBe(zip.length);
    expect(fs.existsSync(`${out.path}.sha256`)).toBe(true);
    // The next estimate is the real size of this one.
    expect(
      await assets.estimateSourceZipBytes({ root, cfg: { repo: "o/r" }, githubSync: fake }),
    ).toBe(zip.length);
  });

  it("joins a second request for the same file instead of downloading twice", async () => {
    const { fake } = harness();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const downloadToFile = async (o: any) => {
      calls += 1;
      await gate;
      fs.mkdirSync(path.dirname(o.dest), { recursive: true });
      fs.writeFileSync(o.dest, payload);
      return { ok: true, file: o.dest, bytes: payload.length };
    };
    const args = {
      root,
      tag: "v3.0.0",
      name: "FRIDAY-Portable-3.0.0.0.exe",
      githubSync: fake,
      downloadToFile,
    };
    const a = assets.downloadAsset(args);
    const b = assets.downloadAsset(args);
    await new Promise((r) => setTimeout(r, 20));
    release();
    const [x, y] = await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect(x.ok && y.ok).toBe(true);
  });

  it("hands the Setup/Portable this app would install to the staged-installer path", async () => {
    const { fake, downloadToFile } = harness();
    const out = await assets.downloadAsset({
      root,
      tag: "v3.0.0",
      name: "FRIDAY-Portable-3.0.0.0.exe",
      githubSync: fake,
      downloadToFile,
      installer: async ({ kind, asset }: any) => ({
        ok: true,
        path: `staged:${kind}:${asset.name}`,
        staged: true,
      }),
    });
    expect(out).toEqual({
      ok: true,
      path: "staged:portable:FRIDAY-Portable-3.0.0.0.exe",
      staged: true,
    });
  });
});

describe("progress and source url", () => {
  it("keeps every older field and adds the shared ones", () => {
    const out = assets.normalizeProgress(
      {
        phase: "Verifying download",
        state: "VERIFYING",
        received: 5,
        total: 10,
        etaSeconds: 3,
        totalEstimated: true,
        percent: 50,
      },
      { id: "a", name: "n", version: "1" },
    );
    expect(out).toMatchObject({
      id: "a",
      name: "n",
      version: "1",
      doneBytes: 5,
      totalBytes: 10,
      etaSec: 3,
      totalEstimated: true,
      stage: "verify",
      percent: 50,
      received: 5,
    });
  });

  it("uses github.com for a public repo and the API zipball with a token", () => {
    expect(assets.sourceZipUrl({ repo: "o/r", token: "" }, "v1.0.0")).toBe(
      "https://github.com/o/r/archive/refs/tags/v1.0.0.zip",
    );
    expect(assets.sourceZipUrl({ repo: "o/r", token: "t" }, "v1.0.0")).toBe(
      "https://api.github.com/repos/o/r/zipball/v1.0.0",
    );
  });
});
