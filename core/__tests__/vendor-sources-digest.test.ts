/**
 * The GitHub release digest source (`download.digestUrl` = api.github.com releases/tags/<tag>, `digestPath` = the
 * `digest` of the asset named like the download): the json path reader, the `sha256:` prefix, the fail-closed
 * answers, and the shipped rows that install a GitHub release asset. api.github.com is never reached: a fake
 * network answers every address, and nothing here touches the clock or the real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const SOURCES_DIR = path.join(root, "config/tool-sources");

const H = (c: string) => c.repeat(64);

type Download = {
  urlTemplate?: string;
  mirrors?: string[];
  digestUrl?: string;
  digestPath?: string;
  archive?: string;
};
type Row = {
  sources: { kind: string; [k: string]: unknown }[];
  download?: Download;
  notifyOnly?: boolean;
  singleSourceReason?: string;
  silentInstall?: string;
};
const realRows = () => {
  const rows: Record<string, Row> = {};
  for (const f of readdirSync(SOURCES_DIR).filter((n) => n.endsWith(".json")))
    Object.assign(
      rows,
      (JSON.parse(readFileSync(path.join(SOURCES_DIR, f), "utf8")) as { rows: Record<string, Row> })
        .rows,
    );
  return rows;
};

const net = (routes: Record<string, string>) => async (url: string) => {
  const body = routes[url];
  return {
    ok: body !== undefined,
    status: body !== undefined ? 200 : 503,
    url,
    headers: { get: () => null },
    text: async () => body ?? "",
  };
};
const release = (assets: { name: string; digest: string | null }[]) =>
  JSON.stringify({ tag_name: "t", assets });

const GH_DOWNLOAD: Download = {
  urlTemplate: "https://github.com/o/r/releases/download/v{version}/tool-{version}.zip",
  digestUrl: "https://api.github.com/repos/o/r/releases/tags/v{version}",
  digestPath: "$.assets[?(@.name=='{file}')].digest",
  archive: "zip",
};

describe("the json path reader and the GitHub release digest", () => {
  const doc = {
    assets: [
      { name: "tool-1.0.0.zip", digest: `sha256:${H("A")}` },
      { name: "tool-1.0.0.sig", digest: null },
    ],
  };

  it("reads the digest of the asset named in a filter, with a plain or a quoted key", () => {
    const plain = "$.assets[?(@.name=='tool-1.0.0.zip')].digest";
    const quoted = "$.assets[?(@['name']=='tool-1.0.0.zip')]['digest']";
    expect(vendor.queryJsonPath(doc, plain)).toBe(`sha256:${H("A")}`);
    expect(vendor.queryJsonPath(doc, quoted)).toBe(`sha256:${H("A")}`);
    expect(vendor.queryJsonPath(doc, `$['assets'][0]['name']`)).toBe("tool-1.0.0.zip");
  });

  it("a missing or null digest finds nothing, so the row cannot install", () => {
    expect(() => vendor.queryJsonPath(doc, "$.assets[?(@.name=='tool-1.0.0.sig')].digest")).toThrow(
      /found nothing/,
    );
    expect(() => vendor.queryJsonPath(doc, "$.assets[?(@.name=='other.zip')].digest")).toThrow(
      /found nothing/,
    );
  });

  it("strips the sha256: prefix and lower-cases the hex", async () => {
    const got = await vendor.resolveDownloadDigest(GH_DOWNLOAD, "1.0.0", {
      fetchImpl: net({
        "https://api.github.com/repos/o/r/releases/tags/v1.0.0": release([
          { name: "tool-1.0.0.zip", digest: `sha256:${H("A")}` },
        ]),
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      url: "https://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip",
      algo: "sha256",
      sha256: H("a"),
    });
  });

  it("an asset the release has no digest for fails closed", async () => {
    const got = await vendor.resolveDownloadDigest(GH_DOWNLOAD, "1.0.0", {
      fetchImpl: net({
        "https://api.github.com/repos/o/r/releases/tags/v1.0.0": release([
          { name: "tool-1.0.0.zip", digest: null },
        ]),
      }),
    });
    expect(got.ok).toBe(false);
    expect(got.sha256).toBeUndefined();
  });

  it("a digest that is not 64 hex fails closed", async () => {
    const got = await vendor.resolveDownloadDigest(GH_DOWNLOAD, "1.0.0", {
      fetchImpl: net({
        "https://api.github.com/repos/o/r/releases/tags/v1.0.0": release([
          { name: "tool-1.0.0.zip", digest: "sha256:abc123" },
        ]),
      }),
    });
    expect(got.ok).toBe(false);
  });

  it("the API being down fails closed", async () => {
    const got = await vendor.resolveDownloadDigest(GH_DOWNLOAD, "1.0.0", { fetchImpl: net({}) });
    expect(got.ok).toBe(false);
  });
});

describe("the shipped GitHub release rows carry the digest source", () => {
  const githubRows = () =>
    Object.entries(realRows()).filter(
      ([, r]) =>
        r.notifyOnly !== true &&
        /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//.test(
          r.download?.urlTemplate ?? "",
        ),
    );

  it("there are GitHub-hosted installable rows to check", () => {
    expect(githubRows().length).toBeGreaterThanOrEqual(4);
  });

  it("every one has a digest source", () => {
    const without = githubRows()
      .filter(([, r]) => !r.download?.digestUrl)
      .map(([id]) => id);
    expect(without).toEqual([]);
  });

  it("an API digest source reads the tag of the download, in the same repository", () => {
    for (const [id, r] of githubRows()) {
      const d = r.download as Download;
      if (!d.digestUrl?.startsWith("https://api.github.com/")) continue;
      const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\//.exec(
        d.urlTemplate ?? "",
      );
      expect(d.digestUrl, id).toBe(
        `https://api.github.com/repos/${url?.[1]}/releases/tags/${url?.[2]}`,
      );
      expect(d.digestPath, id).toBe("$.assets[?(@.name=='{file}')].digest");
    }
  });

  it.each([
    ["Git", "2.50.0", "Git-2.50.0-64-bit.exe", "git-for-windows/git", "v2.50.0.windows.1"],
    [
      "Windows Terminal",
      "1.24.10",
      "Microsoft.WindowsTerminal_1.24.10_8wekyb3d8bbwe.msixbundle",
      "microsoft/terminal",
      "v1.24.10",
    ],
    [
      "Ruby",
      "3.4.5-1",
      "rubyinstaller-3.4.5-1-x64.7z",
      "oneclick/rubyinstaller2",
      "RubyInstaller-3.4.5-1",
    ],
  ])("%s resolves its digest from the release of its tag", async (id, version, file, repo, tag) => {
    const row = realRows()[id] as Row;
    const got = await vendor.resolveDownloadDigest(row.download, version, {
      fetchImpl: net({
        [`https://api.github.com/repos/${repo}/releases/tags/${tag}`]: release([
          { name: "other.zip", digest: `sha256:${H("1")}` },
          { name: file, digest: `sha256:${H("e")}` },
        ]),
      }),
    });
    expect(got).toMatchObject({ ok: true, sha256: H("e") });
    expect(got.url.endsWith(`/${file}`)).toBe(true);
  });

  it("the three rows are installable and a single GitHub source is said so", () => {
    vendor.clearToolSources();
    const rows = vendor.loadToolSources({ dir: SOURCES_DIR }).rows as Record<string, Row>;
    for (const id of ["Git", "Windows Terminal", "Ruby"]) {
      expect(vendor.downloadReadiness(rows[id]).installable, id).toBe(true);
      const roads = 1 + (rows[id]?.download?.mirrors?.length ?? 0);
      expect(roads >= 2 || Boolean(rows[id]?.singleSourceReason), id).toBe(true);
    }
  });
});

describe("the llama.cpp tag in the source reader's notes", () => {
  it("names the 2026-11 build, not the old pin", () => {
    const text = readFileSync(path.join(root, "electron/vendor-sources.cjs"), "utf8");
    expect(text).not.toContain("b12230");
    expect(text).toContain("b12619");
  });

  it("a build tag such as b12619 is still a version the reader hands on", () => {
    expect(vendor.sanitizeVersion("b12619")).toBe("b12619");
  });
});

describe("sqlite.org: the SHA3-256 is read only from the PRODUCT line that names the exact file", () => {
  const { createHash } = require_("node:crypto") as typeof import("node:crypto");
  const PAGE = "https://www.sqlite.org/download.html";
  const ZIP = "sqlite-tools-win-x64-3550000.zip";
  const download = {
    urlTemplate: "https://www.sqlite.org/{year}/sqlite-tools-win-x64-{sqliteNumeric}.zip",
    archive: "zip",
    digestUrl: PAGE,
    digestAlgo: "sha3-256",
    digestRule: "product-line",
  };
  const line = (file: string, hex: string, size = 4676892, ver = "3.55.0") =>
    `PRODUCT,${ver},2026/${file},${size},${hex}`;
  const html = (...lines: string[]) =>
    `<!-- Download product data for scripts to read\n${lines.join("\n")}\n-->`;

  it("takes the hash, size and year folder of the line naming the file, not the first hex on the page", async () => {
    const got = await vendor.resolveDownloadDigest(download, "3.55.0", {
      fetchImpl: net({
        [PAGE]: html(line("sqlite-amalgamation-3550000.zip", H("1"), 2900000), line(ZIP, H("2"))),
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      url: "https://www.sqlite.org/2026/sqlite-tools-win-x64-3550000.zip",
      algo: "sha3-256",
      digest: H("2"),
      bytes: 4676892,
    });
    expect(got.sha256).toBeUndefined();
  });

  it("refuses a page whose only hex belongs to another file, or a line of another version", async () => {
    const other = await vendor.resolveDownloadDigest(download, "3.55.0", {
      fetchImpl: net({ [PAGE]: html(line("sqlite-amalgamation-3550000.zip", H("1"))) }),
    });
    expect(other.ok).toBe(false);
    const wrongVersion = await vendor.resolveDownloadDigest(download, "3.55.0", {
      fetchImpl: net({ [PAGE]: html(line(ZIP, H("2"), 4676892, "3.54.0")) }),
    });
    expect(wrongVersion.ok).toBe(false);
  });

  it("the SQLite row resolves to a SHA3-checked address, and bytes that miss the SHA3 are refused", async () => {
    const pr = require_(path.join(root, "electron/pin-resolver.cjs"));
    const { mkdtempSync } = require_("node:fs") as typeof import("node:fs");
    const { tmpdir } = require_("node:os") as typeof import("node:os");
    const good = Buffer.from("sqlite tools zip bytes");
    const sha3 = createHash("sha3-256").update(good).digest("hex");
    const URL_ = "https://www.sqlite.org/2026/sqlite-tools-win-x64-3560000.zip";
    const page = html(line("sqlite-tools-win-x64-3560000.zip", sha3, good.length, "3.56.0"));
    const rootDir = mkdtempSync(path.join(tmpdir(), "sqlite-sha3-"));
    const got = await pr.resolve("SQLite", {
      root: rootDir,
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({ [PAGE]: page }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "3.56.0",
      url: URL_,
      digestSource: "vendor-sums",
    });
    expect(String(got.integrity)).toMatch(/^sha3-256-/);
    const bin = (body: Buffer) => async (u: string) => ({
      ok: u === URL_,
      status: u === URL_ ? 200 : 404,
      url: u,
      headers: { get: (n: string) => (n === "content-length" ? String(body.length) : null) },
      arrayBuffer: async () =>
        body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    });
    const bad = await pr.download(got, {
      dest: path.join(mkdtempSync(path.join(tmpdir(), "sqlite-dl-")), "s.zip"),
      root: rootDir,
      fetchImpl: bin(Buffer.from("tampered tools bytes!!")),
    });
    expect(bad.ok).toBe(false);
    const ok = await pr.download(got, {
      dest: path.join(mkdtempSync(path.join(tmpdir(), "sqlite-dl-")), "s.zip"),
      root: rootDir,
      fetchImpl: bin(good),
    });
    expect(ok.ok).toBe(true);
  });
});

describe("Graphviz and the .NET SDK: digests from the vendor's own files", () => {
  const rows = realRows();
  it("Graphviz: the .sha256 beside the zip, whose line names the file under a folder", async () => {
    const d = rows["Graphviz"]!.download!;
    const zip =
      "https://gitlab.com/api/v4/projects/4207231/packages/generic/graphviz-releases/16.1.3/windows_10_cmake_Release_Graphviz-16.1.3-win64.zip";
    expect(d.digestUrl).toBe(`${d.urlTemplate}.sha256`);
    const got = await vendor.resolveDownloadDigest(d, "16.1.3", {
      fetchImpl: net({
        [`${zip}.sha256`]: `${H("8")}  Packages/windows-cmake-x64-release-build/windows_10_cmake_Release_Graphviz-16.1.3-win64.zip\n`,
      }),
    });
    expect(got).toMatchObject({ ok: true, url: zip, sha256: H("8") });
    const other = await vendor.resolveDownloadDigest(d, "16.1.3", {
      fetchImpl: net({
        [`${zip}.sha256`]: `${H("9")}  Packages/x/windows_10_cmake_Release_Graphviz-16.1.2-win64.zip\n`,
      }),
    });
    expect(other.ok).toBe(false);
  });

  it(".NET SDK: the SHA-512 of dotnet-sdk-win-x64.exe for exactly this SDK version in releases.json", async () => {
    const d = rows[".NET SDK"]!.download!;
    const S = (c: string) => c.repeat(128);
    const doc = {
      releases: [
        {
          "release-version": "10.0.5",
          sdk: { version: "10.0.406", files: [{ name: "dotnet-sdk-win-x64.exe", hash: S("a") }] },
        },
        {
          "release-version": "10.0.4",
          sdk: {
            version: "10.0.405",
            files: [
              { name: "dotnet-sdk-win-arm64.exe", hash: S("c") },
              { name: "dotnet-sdk-win-x64.exe", hash: S("b") },
            ],
          },
        },
      ],
    };
    const got = await vendor.resolveDownloadDigest(d, "10.0.405", {
      fetchImpl: net({
        "https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json":
          JSON.stringify(doc),
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      url: "https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-win-x64.exe",
      algo: "sha512",
      digest: S("b"),
    });
    const missing = await vendor.resolveDownloadDigest(d, "10.0.407", {
      fetchImpl: net({
        "https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json":
          JSON.stringify(doc),
      }),
    });
    expect(missing.ok).toBe(false);
  });
});
