/**
 * Official release feeds: the newest version and a digest-checked installer for
 * the tools winget would otherwise be the only way to get. A fake network stands
 * in for each vendor, using the shape of its real feed.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const vendor = require_(path.resolve(import.meta.dirname, "../../electron/vendor-sources.cjs"));

const H = (c: string) => c.repeat(64);
const json = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  url: "",
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

type Routes = Record<string, unknown | ((url: string) => unknown)>;
function network(routes: Routes) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) return json({}, 503);
    const value = routes[key];
    const out = typeof value === "function" ? (value as (u: string) => unknown)(url) : value;
    return out && typeof out === "object" && "ok" in (out as object) ? out : json(out);
  };
  return { fetchImpl, calls };
}

beforeEach(() => {
  vendor.clearFeedCache();
  vendor.resetGithubGates();
});

describe("vendor feeds", () => {
  it("Node.js LTS: newest LTS and the digest from SHASUMS256.txt, with mirrors", async () => {
    const net = network({
      "https://nodejs.org/dist/index.json": [
        { version: "v25.0.0", lts: false },
        { version: "v24.9.0", lts: "Krypton" },
        { version: "v22.23.3", lts: "Jod" },
      ],
      "https://nodejs.org/dist/v24.9.0/SHASUMS256.txt": `${H("a")}  node-v24.9.0-x64.msi\n${H("b")}  node-v24.9.0-win-x64.zip\n`,
    });
    const msi = await vendor.resolveFeed("Node.js LTS", { fetchImpl: net.fetchImpl });
    expect(msi.version).toBe("24.9.0");
    expect(msi.install).toEqual({
      url: "https://nodejs.org/dist/v24.9.0/node-v24.9.0-x64.msi",
      sha256: H("a"),
    });
    // The Node line is the nodeLine of config/toolchain-versions.json, never a typed major: inject it.
    const zip = await vendor.resolveFeed("FRIDAY Node", {
      fetchImpl: net.fetchImpl,
      versions: { nodeLine: "22" },
    });
    expect(zip.version).toBe("22.23.3");
    expect(zip.install).toBeNull(); // no SHASUMS for that line in this fake: no install is offered
    vendor.clearFeedCache();
    const moved = await vendor.resolveFeed("FRIDAY Node", {
      fetchImpl: net.fetchImpl,
      versions: { nodeLine: "24" },
    });
    expect(moved.version).toBe("24.9.0");
    expect(moved.install).toEqual({
      url: "https://nodejs.org/dist/v24.9.0/node-v24.9.0-win-x64.zip",
      sha256: H("b"),
    });
  });

  it("Go, Rust, VS Code and Temurin read their vendor documents", async () => {
    const net = network({
      "https://go.dev/dl/?mode=json": [
        {
          version: "go1.25.1",
          stable: true,
          files: [
            {
              filename: "go1.25.1.windows-amd64.msi",
              os: "windows",
              arch: "amd64",
              kind: "installer",
              sha256: H("c"),
              size: 99,
            },
          ],
        },
      ],
      "https://static.rust-lang.org/dist/channel-rust-stable.toml":
        '[pkg.cargo]\nversion = "0.1.0"\n[pkg.rust]\nversion = "1.90.0 (abc 2026-09-01)"\n',
      "https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe.sha256": `${H("d")} *rustup-init.exe\n`,
      "https://update.code.visualstudio.com/api/update/win32-x64-user/stable/latest": {
        url: "https://vscode.download/VSCodeUserSetup-x64-1.104.0.exe",
        productVersion: "1.104.0",
        sha256hash: H("e"),
      },
      "https://api.adoptium.net/v3/assets/latest/21/hotspot": [
        {
          release_name: "jdk-21.0.8+9",
          version: { semver: "21.0.8+9" },
          binary: {
            installer: { link: "https://adoptium/x.msi", checksum: H("f"), size: 5 },
            package: { link: "https://adoptium/x.zip", checksum: H("1"), size: 6 },
          },
        },
      ],
    });
    const go = await vendor.resolveFeed("Go", { fetchImpl: net.fetchImpl });
    expect([go.version, go.install.sha256]).toEqual(["1.25.1", H("c")]);
    const rust = await vendor.resolveFeed("Rust", { fetchImpl: net.fetchImpl });
    expect(rust.version).toBe("1.90.0");
    expect(rust.install.sha256).toBe(H("d"));
    const code = await vendor.resolveFeed("Visual Studio Code", { fetchImpl: net.fetchImpl });
    expect(code.version).toBe("1.104.0");
    expect(code.install.sha256).toBe(H("e"));
    const jdk = await vendor.resolveFeed("OpenJDK (Temurin)", { fetchImpl: net.fetchImpl });
    expect([jdk.version, jdk.install.url]).toEqual(["21.0.8", "https://adoptium/x.msi"]);
    const zip = await vendor.resolveFeed("Temurin JDK zip", { fetchImpl: net.fetchImpl });
    expect(zip.bin).toBe("jdk-21.0.8+9/bin/java.exe");
    expect(zip.install.sha256).toBe(H("1"));
  });

  it("GitHub: uses the asset digest, and offers no install without one", async () => {
    const release = (digest: string | null) => ({
      tag_name: "v2.51.0.windows.1",
      assets: [
        {
          name: "Git-2.51.0-64-bit.exe",
          browser_download_url: "https://github.com/git.exe",
          size: 7,
          digest,
        },
        {
          name: "MinGit-2.51.0-64-bit.zip",
          browser_download_url: "https://github.com/mingit.zip",
          size: 3,
          digest,
        },
      ],
    });
    let digest: string | null = `sha256:${H("2")}`;
    const net = network({
      "https://api.github.com/repos/git-for-windows/git/releases/latest": () => release(digest),
    });
    const git = await vendor.resolveFeed("Git", { fetchImpl: net.fetchImpl, force: true });
    expect(git.version).toBe("2.51.0.windows.1");
    expect(git.install).toEqual({ url: "https://github.com/git.exe", sha256: H("2") });
    expect(git.installerArgs).toContain("/VERYSILENT");
    expect(
      (await vendor.resolveFeed("MinGit", { fetchImpl: net.fetchImpl, force: true })).bin,
    ).toBe("cmd/git.exe");
    digest = null;
    const bare = await vendor.resolveFeed("Git", { fetchImpl: net.fetchImpl, force: true });
    expect(bare.version).toBe("2.51.0.windows.1");
    expect(bare.install).toBeNull();
  });

  it("KoboldCpp: the executable and the digest GitHub published for it", async () => {
    const net = network({
      "https://api.github.com/repos/LostRuins/koboldcpp/releases/latest": {
        tag_name: "v1.124",
        assets: [
          {
            name: "koboldcpp.exe",
            browser_download_url: "https://github.com/k/koboldcpp.exe",
            size: 9,
            digest: `sha256:${H("7")}`,
          },
          {
            name: "koboldcpp_nocuda.exe",
            browser_download_url: "https://github.com/k/nocuda.exe",
            size: 8,
            digest: `sha256:${H("8")}`,
          },
        ],
      },
    });
    const kobold = await vendor.resolveFeed("KoboldCpp", { fetchImpl: net.fetchImpl });
    expect([kobold.version, kobold.bin, kobold.install.sha256]).toEqual([
      "1.124",
      "koboldcpp.exe",
      H("7"),
    ]);
  });

  it("GitHub: the public redirect keeps the version when the API is rate-limited", async () => {
    const fetchImpl = async (url: string) =>
      url.startsWith("https://api.github.com")
        ? json({ message: "rate limit" }, 403)
        : {
            ok: true,
            status: 200,
            url: "https://github.com/jgm/pandoc/releases/tag/3.8",
            json: async () => ({}),
            text: async () => "",
          };
    const pandoc = await vendor.resolveFeed("Pandoc", { fetchImpl, force: true });
    expect(pandoc.version).toBe("3.8");
    expect(pandoc.install).toBeNull();
  });

  it("fd, bat and GitHub CLI: the real release asset names give the newest version, the zip path and the digest", async () => {
    const asset = (name: string, tag: string, repo: string) => ({
      name,
      browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
      size: 3_000_000,
      digest: `sha256:${H("a")}`,
    });
    const release = (repo: string, tag: string, names: string[]) =>
      network({
        [`https://api.github.com/repos/${repo}/releases/latest`]: {
          tag_name: tag,
          assets: names.map((n) => asset(n, tag, repo)),
        },
      });
    // Names checked on the official release pages (bat v0.27.0, fd v10.5.2, gh v2.106.1, 2026-12-06).
    const bat = await vendor.resolveFeed("bat", {
      fetchImpl: release("sharkdp/bat", "v0.27.0", [
        "bat-v0.27.0-aarch64-pc-windows-msvc.zip",
        "bat-v0.27.0-i686-pc-windows-msvc.zip",
        "bat-v0.27.0-x86_64-pc-windows-msvc.zip",
      ]).fetchImpl,
      force: true,
    });
    expect(bat.version).toBe("0.27.0");
    expect(bat.kind).toBe("zip");
    expect(bat.bin).toBe("bat-v0.27.0-x86_64-pc-windows-msvc/bat.exe");
    expect(bat.install?.url).toContain("bat-v0.27.0-x86_64-pc-windows-msvc.zip");
    expect(bat.install?.sha256).toBe(H("a"));
    const fd = await vendor.resolveFeed("fd", {
      fetchImpl: release("sharkdp/fd", "v10.5.2", [
        "fd-v10.5.2-x86_64-pc-windows-gnu.zip",
        "fd-v10.5.2-x86_64-pc-windows-msvc.zip",
      ]).fetchImpl,
      force: true,
    });
    expect(fd.version).toBe("10.5.2");
    expect(fd.bin).toBe("fd-v10.5.2-x86_64-pc-windows-msvc/fd.exe");
    expect(fd.install?.url).toContain("msvc.zip");
    const gh = await vendor.resolveFeed("GitHub CLI", {
      fetchImpl: release("cli/cli", "v2.106.1", [
        "gh_2.106.1_windows_386.msi",
        "gh_2.106.1_windows_amd64.msi",
        "gh_2.106.1_windows_amd64.zip",
      ]).fetchImpl,
      force: true,
    });
    expect(gh.version).toBe("2.106.1");
    expect(gh.kind).toBe("msi");
    expect(gh.install?.url).toContain("windows_amd64.msi");
  });

  it("every feed names a tool the Install Manager has, and adb has none (the vendor publishes no SHA-256)", () => {
    expect(vendor.hasFeed("Android Platform Tools (adb)")).toBe(false);
    for (const id of ["fd", "bat", "GitHub CLI", "ripgrep", "Ninja", "7-Zip", "Pandoc", "Graphviz"])
      expect(vendor.hasFeed(id), id).toBe(true);
  });

  it("Tesseract OCR: newest version from the tesseract-ocr release, installer only with a published digest", async () => {
    // The tag is shorter than the version the setup ships (tag 5.5.3, file 5.5.3.20260724): the version is read from the
    // file's name, as the resolver row does.
    const release = (digest: string | null) => ({
      tag_name: "5.5.3",
      assets: [
        {
          name: "tesseract-ocr-w64-setup-5.5.3.20260724.exe",
          browser_download_url:
            "https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/t.exe",
          size: 50_000_000,
          ...(digest ? { digest: `sha256:${digest}` } : {}),
        },
      ],
    });
    const withDigest = network({
      "https://api.github.com/repos/tesseract-ocr/tesseract": release(H("a")),
    });
    const found = await vendor.resolveFeed("Tesseract OCR", {
      fetchImpl: withDigest.fetchImpl,
      force: true,
    });
    expect(found.version).toBe("5.5.3.20260724");
    expect(found.source).toBe("github.com/tesseract-ocr/tesseract");
    expect(found.install?.sha256).toBe(H("a"));
    const without = network({
      "https://api.github.com/repos/tesseract-ocr/tesseract": release(null),
    });
    const bare = await vendor.resolveFeed("Tesseract OCR", {
      fetchImpl: without.fetchImpl,
      force: true,
    });
    expect(bare.version).toBe("5.5.3.20260724");
    expect(bare.install).toBeNull();
  });

  it("Tesseract OCR: the feed row and the resolver row read the same repository", () => {
    const rows = JSON.parse(
      require_("node:fs").readFileSync(
        path.join(import.meta.dirname, "../../config/tool-sources/microsoft-gpu-ai.json"),
        "utf8",
      ),
    );
    const row = rows.rows["Tesseract OCR"];
    const repos = (row.sources as Array<{ kind: string; repo?: string }>)
      .filter((src) => src.kind === "github-releases")
      .map((src) => src.repo);
    expect(repos).toEqual(["tesseract-ocr/tesseract"]);
    const source = require_("node:fs").readFileSync(
      path.join(import.meta.dirname, "../../electron/vendor-sources.cjs"),
      "utf8",
    );
    expect(source).not.toContain("UB-Mannheim/tesseract");
  });

  it("Graphviz: newest version from the GitLab release list, never an install", async () => {
    const net = network({
      "https://gitlab.com/api/v4/projects/4207231/releases": [
        { tag_name: "16.1.0", upcoming_release: false },
      ],
    });
    const found = await vendor.resolveFeed("Graphviz", { fetchImpl: net.fetchImpl, force: true });
    expect(found.version).toBe("16.1.0");
    expect(found.install).toBeNull();
    const upcoming = network({
      "https://gitlab.com/api/v4/projects/4207231/releases": [
        { tag_name: "17.0.0", upcoming_release: true },
      ],
    });
    expect(
      await vendor.resolveFeed("Graphviz", { fetchImpl: upcoming.fetchImpl, force: true }),
    ).toBeNull();
  });

  it("Docker Desktop: the newest version in the Sparkle appcast", async () => {
    const xml = `<rss><channel>
      <item><sparkle:shortVersionString>4.9.0</sparkle:shortVersionString></item>
      <item><sparkle:shortVersionString>4.41.2</sparkle:shortVersionString></item>
      <item><enclosure sparkle:shortVersionString="4.40.0" /></item></channel></rss>`;
    expect(vendor.newestAppcastVersion(xml)).toBe("4.41.2");
    const net = network({ "https://desktop.docker.com/win/main/amd64/appcast.xml": xml });
    const found = await vendor.resolveFeed("Docker Desktop", {
      fetchImpl: net.fetchImpl,
      force: true,
    });
    expect(found.version).toBe("4.41.2");
    expect(found.install).toBeNull();
  });

  it("CUDA Toolkit: the highest redistrib version on NVIDIA's page, answered as the release major.minor nvcc prints", async () => {
    const page =
      '<a href="redistrib_12.9.1.json">x</a><a href="redistrib_12.10.0.json">y</a><a href="redistrib_9.2.88.json">z</a>';
    const net = network({ "https://developer.download.nvidia.com/compute/cuda/redist/": page });
    const found = await vendor.resolveFeed("CUDA Toolkit", {
      fetchImpl: net.fetchImpl,
      force: true,
    });
    expect(found.version).toBe("12.10");
    expect(found.install).toBeNull();
    expect(vendor.compareDotted("12.10.0", "12.9.1")).toBeGreaterThan(0);
  });

  it("a feed that does not answer is no answer, and answers are cached", async () => {
    const down = network({});
    expect(await vendor.resolveFeed("Go", { fetchImpl: down.fetchImpl })).toBeNull();
    expect(await vendor.resolveFeed("Not a tool")).toBeNull();
    const net = network({
      "https://go.dev/dl/?mode=json": [{ version: "go1.25.1", stable: true, files: [] }],
    });
    await vendor.resolveFeed("Go", { fetchImpl: net.fetchImpl, now: () => 0 });
    await vendor.resolveFeed("Go", { fetchImpl: net.fetchImpl, now: () => 1000 });
    expect(net.calls.length).toBe(1);
    await vendor.resolveFeed("Go", { fetchImpl: net.fetchImpl, now: () => 31 * 60 * 1000 });
    expect(net.calls.length).toBe(2);
  });
});

describe("winget upgrade table", () => {
  it("reads Id -> Available from the fixed-width columns", () => {
    const row = (name: string, id: string, version: string, available: string, source = "winget") =>
      `${name.padEnd(20)}${id.padEnd(28)}${version.padEnd(9)}${available.padEnd(10)}${source}`;
    const text = [
      row("Name", "Id", "Version", "Available", "Source"),
      "-".repeat(75),
      row("Git", "Git.Git", "2.50.0", "2.51.0"),
      row("Node.js", "OpenJS.NodeJS.LTS", "22.19.0", "24.9.0"),
      row("Visual Studio Code", "Microsoft.VisualStudioCode", "1.103.2", "1.104.0"),
      "3 upgrades available.",
    ].join("\n");
    const table = vendor.parseWingetUpgrade(text);
    expect(table["Git.Git"]).toBe("2.51.0");
    expect(table["OpenJS.NodeJS.LTS"]).toBe("24.9.0");
    expect(table["Microsoft.VisualStudioCode"]).toBe("1.104.0");
    expect(Object.keys(table)).toHaveLength(3);
  });

  it("an empty or unrelated output is an empty table", () => {
    expect(vendor.parseWingetUpgrade("")).toEqual({});
    expect(
      vendor.parseWingetUpgrade("No installed package found matching input criteria."),
    ).toEqual({});
  });
});

describe("the newest version is adopted at once (no weekly or seven-day hold)", () => {
  it("a newer version one day later is the answer on the next read, even when a row still says cadenceDays", async () => {
    const store = vendor.createFeedStore({ file: null });
    let version = "1.0.0";
    const net = network({ "https://v.example/a": () => json({ v: version }) });
    const spec = { kind: "json-path", url: "https://v.example/a", path: "$.v", cadenceDays: 7 };
    let clock = 1_000_000;
    const opts = { fetchImpl: net.fetchImpl, store, now: () => clock, force: true };
    const first = await vendor.resolveLatest("R", [spec], opts);
    version = "1.1.0";
    clock += 60 * 1000;
    const second = await vendor.resolveLatest("R", [spec], opts);
    expect([first.version, second.version]).toEqual(["1.0.0", "1.1.0"]);
    expect(second.held).toBeUndefined();
  });

  it("the source keeps no age rule of its own", () => {
    const text = require_("node:fs").readFileSync(
      path.resolve(import.meta.dirname, "../../electron/vendor-sources.cjs"),
      "utf8",
    );
    expect(text).not.toMatch(/cadence|seven days|7 days|MIN_PIN_AGE/i);
  });
});

describe("the resolver-grade readers are part of the one source table", () => {
  it("registers the new kinds and the data validator accepts a row that uses them", () => {
    for (const kind of [
      "github-releases",
      "github-commit",
      "hf-file",
      "pypi-wheel",
      "npm-stable",
      "python-windows",
      "node-dist",
      "ollama-update",
      "ollama-model",
      "vendor-sha",
    ])
      expect(typeof vendor.SOURCE_READERS[kind], kind).toBe("function");
    const got = vendor.validateToolSourceFile(
      {
        version: 1,
        rows: {
          X: {
            home: "friday-root",
            compare: "integer",
            cap: "19.0.0",
            capReason: "faster-whisper needs av below 19",
            allowPrerelease: true,
            hosts: ["dl.example.org"],
            verify: { authenticode: { publisher: "Example Corp" } },
            sources: [
              {
                kind: "github-releases",
                repo: "o/r",
                tagPattern: "^b[0-9]+$",
                allowPrerelease: true,
                asset: "^llama-{tag}-bin-win-cpu-x64\\.zip$",
              },
              { kind: "node-dist", line: "22", lts: true },
            ],
          },
        },
      },
      "x.json",
    );
    expect(got.errors).toEqual([]);
    expect(got.warnings).toEqual([]);
    const bad = vendor.validateToolSourceFile(
      {
        version: 1,
        rows: { Y: { home: "machine", cap: "2.0.0", sources: [{ kind: "node-dist" }] } },
      },
      "y.json",
    );
    expect(bad.errors.join(" ")).toMatch(/capReason/);
  });

  it("orders versions by kind and tells a final release from a pre-release", () => {
    expect(vendor.compareByKind("integer", "b12981", "b9999")).toBeGreaterThan(0);
    expect(vendor.compareByKind("semver", "26.18.1", "26.18.0")).toBeGreaterThan(0);
    expect(vendor.compareByKind("commit", "a", "a")).toBe(0);
    expect(vendor.isStableVersion("3.14.10")).toBe(true);
    expect(vendor.isStableVersion("3.15.0b4")).toBe(false);
    expect(vendor.isStableVersion("v2.98.0-rc0.windows.1")).toBe(false);
  });
});

describe("the hf-file reader follows a rename only to a listed name, at a path boundary", () => {
  const body = {
    sha: "e".repeat(40),
    siblings: [{ rfilename: "a.bin", size: 3, lfs: { sha256: H("d"), size: 3 } }],
  };
  const landing = (landed: string) => async (url: string) => ({
    ok: true,
    status: 200,
    url: url.replace("/api/models/o/pinned", `/api/models/${landed}`),
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });
  const read = (landed: string, extra: Record<string, unknown>) =>
    vendor.SOURCE_READERS["hf-file"](
      { kind: "hf-file", repo: "o/pinned", file: "a.bin", branch: "main", ...extra },
      { fetchImpl: landing(landed) },
    );

  it("accepts every name in `aliases` and the single `alias`, and refuses a third owner", async () => {
    const extra = { alias: "p/one", aliases: ["p/one", "q/two"] };
    expect((await read("p/one", extra)).value).toBeTruthy();
    expect((await read("q/two", extra)).value).toBeTruthy();
    expect((await read("p/one", { alias: "p/one" })).value).toBeTruthy();
    await expect(read("r/three", extra)).rejects.toThrow(/another project/);
    await expect(read("q/two", { alias: "p/one" })).rejects.toThrow(/another project/);
  });

  it("matches at a path-segment boundary: -evil is refused, a deeper path is accepted", async () => {
    await expect(read("o/pinned-evil", {})).rejects.toThrow(/another project/);
    await expect(read("p/one-evil", { aliases: ["p/one"] })).rejects.toThrow(/another project/);
    expect((await read("o/pinned/revision/main", {})).value).toBeTruthy();
  });

  it("ignores an alias that is not owner/name", async () => {
    await expect(read("../x", { aliases: ["../x", 7, null] })).rejects.toThrow(/another project/);
  });
});
