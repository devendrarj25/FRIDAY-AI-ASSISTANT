/**
 * Vendor installer roads for the rows winget lags behind (Bun, Deno, jq, yq, Zig, Julia, Terraform, kubectl, Helm) and the
 * persisted ETag cache of the release readers. Asset names and digests come from recorded answers of each project's own
 * release API or host (the shapes were read from the live hosts on 2026-12-06); no network is used here.
 */
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const vendor = require_("../../electron/vendor-sources.cjs");
const toolchain = require_("../../electron/toolchain.cjs");

const H = (c: string) => c.repeat(64);
type Body = unknown;
function net(
  routes: Record<
    string,
    Body | ((init: RequestInit) => { status?: number; body?: Body; etag?: string })
  >,
) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      headers: Object.fromEntries(
        Object.entries((init.headers || {}) as Record<string, string>).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      ),
    });
    const key = Object.keys(routes).find((k) => url === k);
    if (!key)
      return {
        ok: false,
        status: 404,
        url,
        headers: new Headers(),
        json: async () => ({}),
        text: async () => "",
      };
    const spec = routes[key];
    const reply =
      typeof spec === "function"
        ? (spec as (i: RequestInit) => { status?: number; body?: Body; etag?: string })(init)
        : { body: spec };
    const status = reply.status ?? 200;
    const text = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: new Headers(reply.etag ? { etag: reply.etag } : {}),
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { fetchImpl, calls };
}

const gh = (repo: string, tag: string, assets: Array<[string, string]>) => ({
  [`https://api.github.com/repos/${repo}/releases/latest`]: {
    tag_name: tag,
    assets: assets.map(([name, sha]) => ({
      name,
      browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
      size: 10,
      digest: `sha256:${sha}`,
    })),
  },
});

describe("GitHub rows: the asset names of the winget-pkgs manifests, the digest GitHub publishes", () => {
  it.each([
    [
      "Bun",
      "oven-sh/bun",
      "bun-v1.4.5",
      "bun-windows-x64.zip",
      "1.4.5",
      "zip",
      "bun-windows-x64/bun.exe",
      false,
    ],
    [
      "Deno",
      "denoland/deno",
      "v2.9.8",
      "deno-x86_64-pc-windows-msvc.zip",
      "2.9.8",
      "zip",
      "deno.exe",
      false,
    ],
    ["jq (JSON)", "jqlang/jq", "jq-1.8.2", "jq-windows-amd64.exe", "1.8.2", "exe", "jq.exe", true],
    [
      "yq (YAML)",
      "mikefarah/yq",
      "v4.54.3",
      "yq_windows_amd64.exe",
      "4.54.3",
      "exe",
      "yq.exe",
      true,
    ],
  ])("%s", async (id, repo, tag, asset, version, kind, bin, portable) => {
    const { fetchImpl } = net(
      gh(repo, tag, [
        ["other.zip", H("0")],
        [asset, H("a")],
      ]),
    );
    const got = await vendor.resolveFeed(id, { fetchImpl, force: true });
    expect(got.version).toBe(version);
    expect(got.kind).toBe(kind);
    expect(got.bin).toBe(bin);
    expect(Boolean(got.portable)).toBe(portable);
    expect(got.install).toEqual({
      url: `https://github.com/${repo}/releases/download/${tag}/${asset}`,
      sha256: H("a"),
    });
  });

  it("a release with no digest for the asset gives the version and no install", async () => {
    const { fetchImpl } = net({
      "https://api.github.com/repos/jqlang/jq/releases/latest": {
        tag_name: "jq-1.8.2",
        assets: [{ name: "jq-windows-amd64.exe", browser_download_url: "https://x/y", size: 1 }],
      },
    });
    const got = await vendor.resolveFeed("jq (JSON)", { fetchImpl, force: true });
    expect(got.version).toBe("1.8.2");
    expect(got.install).toBeNull();
  });
});

describe("vendor hosts: version and digest from the vendor's own files", () => {
  it("Terraform: newest stable key of index.json, digest from SHA256SUMS; pre-releases never win", async () => {
    const { fetchImpl } = net({
      "https://releases.hashicorp.com/terraform/index.json": {
        versions: {
          "1.17.1": { builds: [] },
          "1.17.2": {
            builds: [
              {
                os: "windows",
                arch: "amd64",
                filename: "terraform_1.17.2_windows_amd64.zip",
                url: "https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_windows_amd64.zip",
              },
              {
                os: "windows",
                arch: "386",
                filename: "terraform_1.17.2_windows_386.zip",
                url: "https://x/386",
              },
            ],
          },
          "1.18.0-rc1": { builds: [] },
        },
      },
      "https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_SHA256SUMS": `${H("1")}  terraform_1.17.2_windows_386.zip\n${H("b")}  terraform_1.17.2_windows_amd64.zip\n`,
    });
    const got = await vendor.resolveFeed("Terraform", { fetchImpl, force: true });
    expect(got).toMatchObject({ version: "1.17.2", kind: "zip", bin: "terraform.exe" });
    expect(got.install).toEqual({
      url: "https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_windows_amd64.zip",
      sha256: H("b"),
    });
  });

  it("kubectl: stable.txt, the bare digest file of the one program, placed as a portable file", async () => {
    const { fetchImpl } = net({
      "https://dl.k8s.io/release/stable.txt": "v1.37.3\n",
      "https://dl.k8s.io/release/v1.37.3/bin/windows/amd64/kubectl.exe.sha256": `${H("c")}\n`,
    });
    const got = await vendor.resolveFeed("kubectl", { fetchImpl, force: true });
    expect(got).toMatchObject({
      version: "1.37.3",
      kind: "exe",
      portable: true,
      bin: "kubectl.exe",
    });
    expect(got.install).toEqual({
      url: "https://dl.k8s.io/release/v1.37.3/bin/windows/amd64/kubectl.exe",
      sha256: H("c"),
    });
  });

  it("Helm: helm-latest-version and the .sha256sum beside the zip", async () => {
    const { fetchImpl } = net({
      "https://get.helm.sh/helm-latest-version": "v4.3.2\n",
      "https://get.helm.sh/helm-v4.3.2-windows-amd64.zip.sha256sum": `${H("d")}  helm-v4.3.2-windows-amd64.zip\n`,
    });
    const got = await vendor.resolveFeed("Helm", { fetchImpl, force: true });
    expect(got).toMatchObject({ version: "4.3.2", kind: "zip", bin: "windows-amd64/helm.exe" });
    expect(got.install.sha256).toBe(H("d"));
  });

  it("Zig: the newest numbered release (not master) with its x86_64-windows shasum", async () => {
    const { fetchImpl } = net({
      "https://ziglang.org/download/index.json": {
        master: { version: "0.18.0-dev.1" },
        "0.17.0": {
          "x86_64-windows": {
            tarball: "https://ziglang.org/download/0.17.0/zig-x86_64-windows-0.17.0.zip",
            shasum: H("1"),
          },
        },
        "0.17.1": {
          "x86_64-windows": {
            tarball: "https://ziglang.org/download/0.17.1/zig-x86_64-windows-0.17.1.zip",
            shasum: H("E"),
            size: "5",
          },
        },
      },
    });
    const got = await vendor.resolveFeed("Zig", { fetchImpl, force: true });
    expect(got).toMatchObject({
      version: "0.17.1",
      kind: "zip",
      bin: "zig-x86_64-windows-0.17.1/zig.exe",
    });
    expect(got.install).toEqual({
      url: "https://ziglang.org/download/0.17.1/zig-x86_64-windows-0.17.1.zip",
      sha256: H("e"),
    });
  });

  it("Julia: the newest stable release's Windows installer with its sha256 and the switches winget passes", async () => {
    const file = (v: string, extension: string, kind: string, sha: string) => ({
      triplet: "x86_64-w64-mingw32",
      kind,
      extension,
      sha256: sha,
      url: `https://julialang-s3.julialang.org/bin/winnt/x64/1.13/julia-${v}-win64.${extension}`,
      size: 7,
    });
    const { fetchImpl } = net({
      "https://julialang-s3.julialang.org/bin/versions.json": {
        "1.13.3": { stable: true, files: [file("1.13.3", "exe", "installer", H("1"))] },
        "1.13.4": {
          stable: true,
          files: [
            file("1.13.4", "zip", "archive", H("2")),
            file("1.13.4", "exe", "installer", H("3")),
          ],
        },
        "1.14.0-rc1": { stable: false, files: [] },
      },
    });
    const got = await vendor.resolveFeed("Julia", { fetchImpl, force: true });
    expect(got.version).toBe("1.13.4");
    expect(got.install).toEqual({
      url: "https://julialang-s3.julialang.org/bin/winnt/x64/1.13/julia-1.13.4-win64.exe",
      sha256: H("3"),
    });
    expect(got.installerArgs).toContain("/VERYSILENT");
  });

  it("a host that publishes no digest gives the version and no install, a host that is down gives nothing", async () => {
    const { fetchImpl } = net({
      "https://dl.k8s.io/release/stable.txt": "v1.37.3",
      "https://dl.k8s.io/release/v1.37.3/bin/windows/amd64/kubectl.exe.sha256": "not a digest",
    });
    const got = await vendor.resolveFeed("kubectl", { fetchImpl, force: true });
    expect(got.version).toBe("1.37.3");
    expect(got.install).toBeNull();
    vendor.clearFeedCache();
    expect(
      await vendor.resolveFeed("Helm", { fetchImpl: net({}).fetchImpl, force: true }),
    ).toBeNull();
  });
});

describe("a bare program is placed under the FRIDAY folder, never run", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, TEMP_RM_OPTIONS)));

  it("installerCommand copies the .exe of a portable row and runs only the no-op", () => {
    const root = mkdtempSync(path.join(tmpdir(), "friday-portable-"));
    dirs.push(root);
    const file = path.join(root, "jq-windows-amd64.exe");
    writeFileSync(file, "MZ-not-run");
    const [cmd, args] = toolchain.installerCommand(
      file,
      { id: "jq (JSON)", portableExe: true, archiveBin: "jq.exe" },
      root,
    );
    expect(cmd).toBe(process.execPath);
    expect(args).toEqual(["-e", "process.exit(0)"]);
    expect(readFileSync(path.join(root, "runtime", "jq_JSON_", "jq.exe"), "utf8")).toBe(
      "MZ-not-run",
    );
  });

  it("the source marks the feed's portable flag, skips the installer signature gate and writes the install record", () => {
    const source = readFileSync(path.join(ROOT, "electron", "toolchain.cjs"), "utf8");
    expect(source).toContain("...(feed.portable ? { portableExe: true } : {})");
    expect(source).toContain(
      'verifySignature: !feed.portable && (feed.kind === "exe" || feed.kind === "msi")',
    );
    expect(source).toContain("(/\\.(zip|gz|phar)$/i.test(file) || portableFile)");
  });
});

describe("the persisted ETag cache of the release readers", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vendor.useEtagRoot(null);
    dirs.splice(0).forEach((d) => rmSync(d, TEMP_RM_OPTIONS));
  });
  const tmp = () => {
    const d = mkdtempSync(path.join(tmpdir(), "friday-etag-"));
    dirs.push(d);
    return d;
  };

  it("githubRelease asks again with If-None-Match and serves the stored body on a 304, across processes (the file)", async () => {
    const root = tmp();
    const url = "https://api.github.com/repos/jqlang/jq/releases/latest";
    const body = {
      tag_name: "jq-1.8.2",
      assets: [
        {
          name: "a.exe",
          browser_download_url: "https://x/a.exe",
          size: 1,
          digest: `sha256:${H("a")}`,
        },
      ],
    };
    const first = net({ [url]: () => ({ body, etag: 'W/"abc"' }) });
    const cache = vendor.useEtagRoot(root);
    expect((await vendor.githubRelease("jqlang/jq", { fetchImpl: first.fetchImpl })).tag).toBe(
      "jq-1.8.2",
    );
    expect(first.calls[0]!.headers["if-none-match"]).toBeUndefined();
    // The write is deferred and asynchronous (no blocking rename on the message loop): it lands shortly after the answer
    // and a second flush has nothing left to write.
    expect(existsSync(path.join(root, "cache", "vendor-etags.json"))).toBe(false);
    await vi.waitFor(
      () => expect(existsSync(path.join(root, "cache", "vendor-etags.json"))).toBe(true),
      { timeout: 10_000, interval: 25 },
    );
    expect(cache.flush()).toBe(false); // already flushed after the first answer
    expect(existsSync(path.join(root, "cache", "vendor-etags.json"))).toBe(true);

    // a new process: a fresh cache object over the same file
    vendor.useEtagRoot(null);
    vendor.etagCacheFor(root, { fresh: true });
    vendor.useEtagRoot(root);
    const second = net({
      [url]: (init: RequestInit) =>
        (init.headers as Record<string, string>)["if-none-match"] === 'W/"abc"'
          ? { status: 304, body: "" }
          : { body: {} },
    });
    const again = await vendor.githubRelease("jqlang/jq", { fetchImpl: second.fetchImpl });
    expect(second.calls[0]!.headers["if-none-match"]).toBe('W/"abc"');
    expect(again.tag).toBe("jq-1.8.2");
    expect(again.assets[0].sha256).toBe(H("a"));
  });

  it("an answer without an ETag is not stored, an oversized body is not stored, the oldest entries drop", () => {
    const root = tmp();
    const cache = vendor.createEtagCache({ file: path.join(root, "e.json") });
    cache.put("https://a/", "", "{}");
    cache.put("https://b/", "e", "x".repeat(300 * 1024));
    expect(cache.get("https://a/")).toBeNull();
    expect(cache.get("https://b/")).toBeNull();
    let t = 0;
    const small = vendor.createEtagCache({ file: path.join(root, "f.json"), now: () => ++t });
    for (let i = 0; i < 100; i += 1) small.put(`https://h/${i}`, `e${i}`, "{}");
    expect(small.get("https://h/0")).toBeNull();
    expect(small.get("https://h/99")).not.toBeNull();
  });

  it("a damaged file starts empty and latestFor points the readers at the data root", () => {
    const root = tmp();
    mkdirSync(path.join(root, "cache"), { recursive: true });
    writeFileSync(path.join(root, "cache", "vendor-etags.json"), "{not json");
    expect(
      vendor
        .createEtagCache({ file: path.join(root, "cache", "vendor-etags.json") })
        .get("https://a/"),
    ).toBeNull();
    expect(readFileSync(path.join(ROOT, "electron", "toolchain.cjs"), "utf8")).toContain(
      "vendor.useEtagRoot(etagRoot)",
    );
  });
});
