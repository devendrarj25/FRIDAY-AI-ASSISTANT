/**
 * The pin resolver (electron/pin-resolver.cjs): no version is written down anywhere, every tool, runner, model and
 * package is asked from its official source. Fixtures stand in for the sources (an injected fetch); nothing here
 * touches the network, the clock or the real data folder.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = Record<string, unknown>;
type Resolved = {
  id: string;
  ok: boolean;
  version: string | null;
  tag: string | null;
  url: string | null;
  sha256: string | null;
  digestSource: string;
  size: number;
  source: string | null;
  installed: { version: string } | null;
  action: string;
  offline: boolean;
  cached: boolean;
  newerMajor: string | null;
  notice: string | null;
  reason: string | null;
  integrity?: string | null;
};
const pr = require_("../../electron/pin-resolver.cjs") as {
  resolve: (spec: unknown, opts?: Json) => Promise<Resolved>;
  readResolved: (id: string, o?: Json) => Resolved | null;
  recordInstall: (id: string, rec: Json, o?: Json) => boolean;
  stampOf: (id: string, o?: Json) => Json | null;
  withRollback: (
    id: string,
    o: Json,
  ) => Promise<{ state: string; reason: string | null; notice: string | null }>;
  compareVersions: (kind: string | undefined, a: string, b: string) => number;
  isStableVersion: (v: string) => boolean;
  hostAllowed: (url: string, o?: Json) => boolean;
  runCli: (argv: string[], deps?: Json) => Promise<number>;
};

const H = (c: string) => c.repeat(64);
const roots: string[] = [];
const freshRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), "pin-resolver-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

type Req = { url: string; headers: Record<string, string> };
type Route = string | Json | unknown[] | ((req: Req) => Json | string | unknown[]);
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fetch that answers from a table of address -> body (JSON object, text, or a reply with status and headers). */
function net(routes: Record<string, Route>, seen: Req[] = []) {
  return async (url: string, init: { headers?: Record<string, string> } = {}) => {
    const req = { url, headers: { ...(init.headers || {}) } };
    seen.push(req);
    let route: Route | undefined = routes[url];
    if (typeof route === "function") route = route(req);
    if (route === undefined)
      return {
        ok: false,
        status: 404,
        url,
        headers: { get: () => null },
        text: async () => "",
      };
    const reply: Reply =
      route && typeof route === "object" && !Array.isArray(route) && "__reply" in route
        ? (route as { __reply: Reply }).__reply
        : { body: route };
    const status = reply.status ?? 200;
    const headers = Object.fromEntries(
      Object.entries(reply.headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const text =
      typeof reply.body === "string"
        ? reply.body
        : reply.body === undefined
          ? ""
          : JSON.stringify(reply.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      text: async () => text,
    };
  };
}
const reply = (r: Reply) => ({ __reply: r });

const ghAsset = (
  name: string,
  tag: string,
  sha: string | null,
  state = "uploaded",
  size = 1234,
  repo = "o/r",
) => ({
  name,
  state,
  size,
  digest: sha ? `sha256:${sha}` : null,
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
});
const ghRelease = (tag: string, assets: unknown[], extra: Json = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: "2026-11-30T00:00:00Z",
  assets,
  ...extra,
});

const LLAMA_LIST = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30";
const llamaSpec = {
  id: "llama.cpp Vulkan",
  compare: "integer",
  allowPrerelease: true,
  sources: [
    {
      kind: "github-releases",
      repo: "ggml-org/llama.cpp",
      tagPattern: "^b[0-9]+$",
      allowPrerelease: true,
      asset: "^llama-{tag}-bin-win-vulkan-x64\\.zip$",
    },
  ],
};

const LLAMA_REPO = "ggml-org/llama.cpp";

describe("github-releases: the llama.cpp prerelease trap", () => {
  const list = [
    ghRelease(
      "b12981",
      [
        ghAsset(
          "llama-b12981-bin-win-cuda-12.4-x64.zip",
          "b12981",
          H("1"),
          "uploaded",
          1234,
          LLAMA_REPO,
        ),
      ],
      {
        prerelease: true,
      },
    ),
    ghRelease(
      "b12980",
      [
        ghAsset(
          "llama-b12980-bin-win-vulkan-x64.zip",
          "b12980",
          H("2"),
          "uploaded",
          1234,
          LLAMA_REPO,
        ),
      ],
      {
        prerelease: true,
      },
    ),
    ghRelease(
      "b12979",
      [
        ghAsset(
          "llama-b12979-bin-win-vulkan-x64.zip",
          "b12979",
          H("3"),
          "uploaded",
          1234,
          LLAMA_REPO,
        ),
      ],
      {
        prerelease: true,
      },
    ),
  ];

  it("takes the highest b-tag that has the wanted Windows asset, skipping a newer tag with no asset yet", async () => {
    const got = await pr.resolve(llamaSpec, {
      root: freshRoot(),
      fetchImpl: net({ [LLAMA_LIST]: list }),
    });
    expect(got.ok).toBe(true);
    expect(got.tag).toBe("b12980");
    expect(got.version).toBe("b12980");
    expect(got.url).toBe(
      "https://github.com/ggml-org/llama.cpp/releases/download/b12980/llama-b12980-bin-win-vulkan-x64.zip",
    );
    expect(got.sha256).toBe(H("2"));
    expect(got.digestSource).toBe("official");
    expect(got.action).toBe("install");
  });

  it("never asks releases/latest for an allowPrerelease spec (llama.cpp flags every release a prerelease)", async () => {
    const seen: Req[] = [];
    await pr.resolve(llamaSpec, {
      root: freshRoot(),
      fetchImpl: net({ [LLAMA_LIST]: list }, seen),
    });
    expect(seen.map((r) => r.url)).toEqual([LLAMA_LIST]);
    expect(seen.some((r) => /releases\/latest/.test(r.url))).toBe(false);
  });

  it("an asset that is not uploaded yet does not count", async () => {
    const half = [
      ghRelease(
        "b12981",
        [ghAsset("llama-b12981-bin-win-vulkan-x64.zip", "b12981", null, "open", 1234, LLAMA_REPO)],
        {
          prerelease: true,
        },
      ),
      list[2],
    ];
    const got = await pr.resolve(llamaSpec, {
      root: freshRoot(),
      fetchImpl: net({ [LLAMA_LIST]: half }),
    });
    expect(got.tag).toBe("b12979");
  });

  it("compares b-tags as integers (b9999 is older than b12000)", async () => {
    const got = await pr.resolve(llamaSpec, {
      root: freshRoot(),
      fetchImpl: net({
        [LLAMA_LIST]: [
          ghRelease(
            "b9999",
            [
              ghAsset(
                "llama-b9999-bin-win-vulkan-x64.zip",
                "b9999",
                H("4"),
                "uploaded",
                1234,
                LLAMA_REPO,
              ),
            ],
            {
              prerelease: true,
            },
          ),
          ghRelease(
            "b12000",
            [
              ghAsset(
                "llama-b12000-bin-win-vulkan-x64.zip",
                "b12000",
                H("5"),
                "uploaded",
                1234,
                LLAMA_REPO,
              ),
            ],
            {
              prerelease: true,
            },
          ),
        ],
      }),
    });
    expect(got.tag).toBe("b12000");
  });
});

describe("PyPI, npm, Python, Node, Hugging Face and git sources", () => {
  const wheel = (v: string, tag: string, sha: string, yanked = false) => ({
    filename: `foo-${v}-${tag}.whl`,
    url: `https://files.pythonhosted.org/packages/aa/bb/foo-${v}-${tag}.whl`,
    size: 4321,
    yanked,
    packagetype: "bdist_wheel",
    digests: { sha256: sha },
  });

  it("PyPI: info.version skips a yanked or release-candidate newest and takes the newest good wheel", async () => {
    const doc = {
      info: { version: "2.0.0" },
      releases: {
        "2.0.0": [wheel("2.0.0", "cp314-cp314-win_amd64", H("a"), true)],
        "2.0.0rc1": [wheel("2.0.0rc1", "cp314-cp314-win_amd64", H("b"))],
        "1.9.0": [wheel("1.9.0", "cp314-cp314-win_amd64", H("c"))],
        "1.8.0": [wheel("1.8.0", "cp314-cp314-win_amd64", H("d"))],
      },
    };
    const got = await pr.resolve(
      {
        id: "foo",
        sources: [{ kind: "pypi-wheel", name: "foo", python: "cp314", platform: "win_amd64" }],
      },
      { root: freshRoot(), fetchImpl: net({ "https://pypi.org/pypi/foo/json": doc }) },
    );
    expect(got.version).toBe("1.9.0");
    expect(got.sha256).toBe(H("c"));
    expect(got.url).toContain("files.pythonhosted.org");
    expect(got.digestSource).toBe("official");
  });

  it("PyPI: a wheel for another platform or a newer interpreter is not taken", async () => {
    const doc = {
      info: { version: "3.0.0" },
      releases: {
        "3.0.0": [wheel("3.0.0", "cp315-cp315-win_amd64", H("a"))],
        "2.0.0": [wheel("2.0.0", "cp314-cp314-manylinux_2_28_x86_64", H("b"))],
        "1.0.0": [wheel("1.0.0", "cp312-abi3-win_amd64", H("c"))],
      },
    };
    const got = await pr.resolve(
      {
        id: "foo",
        sources: [{ kind: "pypi-wheel", name: "foo", python: "cp314", platform: "win_amd64" }],
      },
      { root: freshRoot(), fetchImpl: net({ "https://pypi.org/pypi/foo/json": doc }) },
    );
    expect(got.version).toBe("1.0.0");
  });

  it("npm: the highest stable version beats a stale latest dist-tag (the electron-builder trap)", async () => {
    const doc = {
      "dist-tags": { latest: "26.18.0", v26: "26.18.1", next: "27.0.0-alpha.16" },
      versions: {
        "26.18.0": { dist: { shasum: "s0", integrity: "sha512-AAAA" } },
        "26.18.1": { dist: { shasum: "s1", integrity: "sha512-BBBB" } },
        "26.17.0": { dist: { shasum: "s2", integrity: "sha512-CCCC" } },
        "27.0.0-alpha.16": { dist: { shasum: "s3", integrity: "sha512-DDDD" } },
      },
    };
    const got = await pr.resolve(
      { id: "electron-builder", sources: [{ kind: "npm", pkg: "electron-builder" }] },
      { root: freshRoot(), fetchImpl: net({ "https://registry.npmjs.org/electron-builder": doc }) },
    );
    expect(got.version).toBe("26.18.1");
    expect(got.integrity).toBe("sha512-BBBB");
    expect(got.notice ?? "").not.toMatch(/alpha/);
  });

  it("npm: a deprecated version and a prerelease are never chosen", async () => {
    const doc = {
      "dist-tags": { latest: "3.0.0" },
      versions: {
        "3.0.0": { deprecated: "broken", dist: {} },
        "3.1.0-beta.2": { dist: {} },
        "2.9.0": { dist: { integrity: "sha512-ZZZZ" } },
      },
    };
    const got = await pr.resolve(
      { id: "pkg", sources: [{ kind: "npm", pkg: "pkg" }] },
      { root: freshRoot(), fetchImpl: net({ "https://registry.npmjs.org/pkg": doc }) },
    );
    expect(got.version).toBe("2.9.0");
  });

  const pyIndex = (extra: unknown[] = []) => ({
    versions: [
      {
        id: "pythoncore-3.15-64",
        "sort-version": "3.15.2",
        company: "PythonCore",
        url: "https://www.python.org/ftp/python/3.15.2/python-3.15.2-amd64.zip",
        hash: { sha256: H("f") },
      },
      {
        id: "pythoncore-3.15-64",
        "sort-version": "3.15.0rc3",
        company: "PythonCore",
        url: "https://www.python.org/ftp/python/3.15.0/python-3.15.0rc3-amd64.zip",
        hash: { sha256: H("e") },
      },
      {
        id: "pythoncore-3.14-64",
        "sort-version": "3.14.9",
        company: "PythonCore",
        url: "https://www.python.org/ftp/python/3.14.9/python-3.14.9-amd64.zip",
        hash: { sha256: H("9") },
      },
      {
        id: "pythoncore-3.14-64",
        "sort-version": "3.14.10",
        company: "PythonCore",
        url: "https://www.python.org/ftp/python/3.14.10/python-3.14.10-amd64.zip",
        hash: { sha256: H("a") },
      },
      {
        id: "pythonembed-3.14-64",
        "sort-version": "3.14.11",
        company: "PythonEmbed",
        url: "https://www.python.org/ftp/python/3.14.11/python-3.14.11-embeddable-amd64.zip",
        hash: { sha256: H("8") },
      },
      {
        id: "pythoncore-3.13-64",
        "sort-version": "3.13.12",
        company: "PythonCore",
        url: "https://www.python.org/ftp/python/3.13.12/python-3.13.12-amd64.zip",
        hash: { sha256: H("b") },
      },
      ...extra,
    ],
  });
  const pySpec = {
    id: "FRIDAY Python",
    sources: [
      {
        kind: "python-windows",
        company: "PythonCore",
        prefer: ["3.14", "3.13", "3.12"],
        never: ["3.15"],
      },
    ],
  };
  const PY_URL = "https://www.python.org/ftp/python/index-windows.json";

  it("python-windows: 3.14 first, never 3.15 and never a prerelease, newest patch, its own sha256", async () => {
    const got = await pr.resolve(pySpec, {
      root: freshRoot(),
      fetchImpl: net({ [PY_URL]: pyIndex() }),
    });
    expect(got.version).toBe("3.14.10");
    expect(got.sha256).toBe(H("a"));
    expect(got.url).toBe("https://www.python.org/ftp/python/3.14.10/python-3.14.10-amd64.zip");
  });

  it("python-windows: falls to 3.13 when 3.14 has nothing, and to nothing rather than 3.15", async () => {
    const only13 = {
      versions: (pyIndex().versions as Json[]).filter((v) => !String(v["id"]).includes("3.14")),
    };
    const got = await pr.resolve(pySpec, {
      root: freshRoot(),
      fetchImpl: net({ [PY_URL]: only13 }),
    });
    expect(got.version).toBe("3.13.12");
    const only15 = {
      versions: (pyIndex().versions as Json[]).filter((v) => String(v["id"]).includes("3.15")),
    };
    const none = await pr.resolve(pySpec, {
      root: freshRoot(),
      fetchImpl: net({ [PY_URL]: only15 }),
    });
    expect(none.ok).toBe(false);
  });

  const nodeIndex = [
    { version: "v27.0.0-alpha.0.2.0", lts: false, files: ["win-x64-zip"] },
    { version: "v26.14.0", lts: "Lithium", files: ["win-x64-zip"] },
    { version: "v22.24.0-rc.1", lts: false, files: ["win-x64-zip"] },
    { version: "v22.23.5", lts: "Jod", files: ["win-x64-zip", "win-x64-7z"] },
    { version: "v22.23.4", lts: "Jod", files: ["win-x64-zip"] },
  ];

  it("node-dist: the newest 22.x LTS and the matching line of its SHASUMS256.txt", async () => {
    const got = await pr.resolve(
      {
        id: "FRIDAY Node",
        sources: [{ kind: "node-dist", line: "22", lts: true, file: "win-x64-zip" }],
      },
      {
        root: freshRoot(),
        fetchImpl: net({
          "https://nodejs.org/dist/index.json": nodeIndex,
          "https://nodejs.org/dist/v22.23.5/SHASUMS256.txt": [
            `${H("7")}  node-v22.23.5-win-x64.7z`,
            `${H("6")}  node-v22.23.5-win-x64.zip`,
          ].join("\n"),
        }),
      },
    );
    expect(got.version).toBe("22.23.5");
    expect(got.url).toBe("https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip");
    expect(got.sha256).toBe(H("6"));
    expect(got.digestSource).toBe("vendor-sums");
  });

  it("hf-file: main resolves to a commit and the file is addressed at that commit with its lfs digest", async () => {
    const commit = "5359861c739e955e79d9a303bcbc70fb988958b1";
    const got = await pr.resolve(
      {
        id: "ggml-base",
        compare: "commit",
        sources: [{ kind: "hf-file", repo: "org/repo", file: "ggml-base.bin" }],
      },
      {
        root: freshRoot(),
        fetchImpl: net({
          "https://huggingface.co/api/models/org/repo?blobs=true": {
            sha: commit,
            siblings: [
              { rfilename: "README.md", size: 10, blobId: "b" },
              {
                rfilename: "ggml-base.bin",
                size: 147951465,
                lfs: { sha256: H("c"), size: 147951465 },
              },
            ],
          },
        }),
      },
    );
    expect(got.version).toBe(commit);
    expect(got.url).toBe(`https://huggingface.co/org/repo/resolve/${commit}/ggml-base.bin`);
    expect(got.sha256).toBe(H("c"));
    expect(got.size).toBe(147951465);
    expect(got.url).not.toContain("/resolve/main/");
  });

  it("github-commit: the head commit, the file addressed by that commit, the git blob recorded", async () => {
    const sha = "e12c65a915945e4c28e237a9b52bc4a8f39a0cec";
    const blob = "1".repeat(40);
    const got = await pr.resolve(
      {
        id: "tessdata hin",
        compare: "commit",
        sources: [
          { kind: "github-commit", repo: "tesseract-ocr/tessdata_best", path: "hin.traineddata" },
        ],
      },
      {
        root: freshRoot(),
        fetchImpl: net({
          "https://api.github.com/repos/tesseract-ocr/tessdata_best/commits/main": { sha },
          [`https://api.github.com/repos/tesseract-ocr/tessdata_best/contents/hin.traineddata?ref=${sha}`]:
            { sha: blob, size: 11900000 },
        }),
      },
    );
    expect(got.version).toBe(sha);
    expect(got.url).toBe(
      `https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/${sha}/hin.traineddata`,
    );
    expect(got.sha256).toBeNull();
    expect(got.digestSource).toBe("none");
    expect((got as unknown as { gitBlob: string }).gitBlob).toBe(blob);
  });

  it("github-commit: the contents call is asked once more after a pause when it failed, so the blob id is still read", async () => {
    const sha = "e12c65a915945e4c28e237a9b52bc4a8f39a0cec";
    const blob = "2".repeat(40);
    const contents = `https://api.github.com/repos/tesseract-ocr/tessdata_best/contents/hin.traineddata?ref=${sha}`;
    const seen: Req[] = [];
    const spec = {
      id: "tessdata hin",
      compare: "commit",
      sources: [
        { kind: "github-commit", repo: "tesseract-ocr/tessdata_best", path: "hin.traineddata" },
      ],
    };
    let asked = 0;
    const flaky = await pr.resolve(spec, {
      root: freshRoot(),
      retryPauseMs: 0,
      fetchImpl: net(
        {
          "https://api.github.com/repos/tesseract-ocr/tessdata_best/commits/main": { sha },
          [contents]: () => {
            asked += 1;
            return asked === 1 ? reply({ status: 503 }) : { sha: blob, size: 11900000 };
          },
        },
        seen,
      ),
    });
    expect(asked).toBe(2);
    expect((flaky as unknown as { gitBlob: string }).gitBlob).toBe(blob);
    // Asked once more only: a call that fails twice leaves the answer without a blob id (no hash is invented).
    asked = 0;
    const dead = await pr.resolve(spec, {
      root: freshRoot(),
      retryPauseMs: 0,
      fetchImpl: net({
        "https://api.github.com/repos/tesseract-ocr/tessdata_best/commits/main": { sha },
        [contents]: () => {
          asked += 1;
          return reply({ status: 503 });
        },
      }),
    });
    expect(asked).toBe(2);
    expect((dead as unknown as { gitBlob?: string }).gitBlob).toBeFalsy();
    expect(dead.sha256).toBeNull();
  });

  it("ollama-update: 204 means the installed copy is current, 200 names the new release", async () => {
    const spec = { id: "Ollama", sources: [{ kind: "ollama-update" }] };
    const url = (v: string) => `https://ollama.com/api/update?os=windows&arch=amd64&version=${v}`;
    const same = await pr.resolve(spec, {
      root: freshRoot(),
      installed: { version: "0.40.21" },
      fetchImpl: net({ [url("0.40.21")]: reply({ status: 204 }) }),
    });
    expect(same.action).toBe("reuse");
    expect(same.version).toBe("0.40.21");
    const newer = await pr.resolve(spec, {
      root: freshRoot(),
      installed: { version: "0.40.1" },
      fetchImpl: net({
        [url("0.40.1")]: {
          url: "https://github.com/ollama/ollama/releases/download/v0.40.21/OllamaSetup.exe",
        },
      }),
    });
    expect(newer.action).toBe("update");
    expect(newer.version).toBe("0.40.21");
    expect(newer.tag).toBe("v0.40.21");
  });

  it("ollama-model: the digest is the sha256 of the registry manifest bytes", async () => {
    const manifest = JSON.stringify({ layers: [{ size: 100 }, { size: 20 }], config: { size: 3 } });
    const { createHash } = await import("node:crypto");
    const want = createHash("sha256").update(manifest).digest("hex");
    const got = await pr.resolve(
      {
        id: "llama3.2",
        compare: "commit",
        sources: [{ kind: "ollama-model", name: "llama3.2", tag: "latest" }],
      },
      {
        root: freshRoot(),
        fetchImpl: net({
          "https://registry.ollama.ai/v2/library/llama3.2/manifests/latest": manifest,
        }),
      },
    );
    expect(got.version).toBe(want);
    expect(got.size).toBe(123);
    expect(got.url).toBeNull();
  });

  it("vendor-sha: a sidecar with a 64-hex hash is taken, an HTML page that answers 200 is refused", async () => {
    const spec = {
      id: "VulkanLike",
      sources: [
        {
          kind: "json-path",
          url: "https://vulkan.lunarg.com/sdk/latest/windows.json",
          path: "$.windows",
        },
        {
          kind: "vendor-sha",
          url: "https://sdk.lunarg.com/sdk/download/{version}/windows/vk-{version}.exe",
          shaUrl: "https://vulkan.lunarg.com/sdk/sha/{version}/windows/vk-{version}.exe.txt",
        },
      ],
    };
    const base = { "https://vulkan.lunarg.com/sdk/latest/windows.json": { windows: "1.4.363.1" } };
    const good = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl: net({
        ...base,
        "https://vulkan.lunarg.com/sdk/sha/1.4.363.1/windows/vk-1.4.363.1.exe.txt": `${H("c")}\n`,
      }),
    });
    expect(good.version).toBe("1.4.363.1");
    expect(good.sha256).toBe(H("c"));
    expect(good.digestSource).toBe("vendor-sums");
    const html = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl: net({
        ...base,
        "https://vulkan.lunarg.com/sdk/sha/1.4.363.1/windows/vk-1.4.363.1.exe.txt":
          "<html><body>Not found</body></html>",
      }),
    });
    expect(html.sha256).toBeNull();
    expect(html.digestSource).toBe("none");
  });

  it("a missing digest on the first source is filled from a later source of the same version", async () => {
    const spec = {
      id: "Ollama2",
      sources: [
        { kind: "ollama-update" },
        { kind: "github-releases", repo: "o/r", asset: "^OllamaSetup\\.exe$" },
      ],
    };
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      installed: { version: "0.1.0" },
      fetchImpl: net({
        "https://ollama.com/api/update?os=windows&arch=amd64&version=0.1.0": {
          url: "https://github.com/ollama/ollama/releases/download/v0.40.21/OllamaSetup.exe",
        },
        "https://api.github.com/repos/o/r/releases?per_page=30": [
          ghRelease("v0.40.21", [ghAsset("OllamaSetup.exe", "v0.40.21", H("d"))]),
        ],
      }),
    });
    expect(got.version).toBe("0.40.21");
    expect(got.sha256).toBe(H("d"));
    expect(got.digestSource).toBe("official");
  });
});

describe("the cache, the offline road and the reuse decision", () => {
  const url = "https://api.github.com/repos/o/r/releases?per_page=30";
  const spec = {
    id: "Tool",
    sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{version}\\.zip$" }],
  };
  const list = (v: string, sha = H("1")) => [
    ghRelease(`v${v}`, [ghAsset(`tool-${v}.zip`, `v${v}`, sha)]),
  ];

  it("the same run id asks nobody twice (one resolve per tool per run)", async () => {
    const root = freshRoot();
    const seen: Req[] = [];
    const fetchImpl = net({ [url]: list("1.2.3") }, seen);
    const first = await pr.resolve(spec, { root, fetchImpl, runId: "build-a1b2" });
    const again = await pr.resolve(spec, { root, fetchImpl, runId: "build-a1b2" });
    expect(seen).toHaveLength(1);
    expect(first.cached).toBe(false);
    expect(again.cached).toBe(true);
    expect(again.version).toBe("1.2.3");
    expect(JSON.parse(readFileSync(join(root, "cache", "resolved.json"), "utf8")).schema).toBe(1);
  });

  it("another run asks again with the ETag, and a 304 reuses the stored answer", async () => {
    const root = freshRoot();
    const seen: Req[] = [];
    let n = 0;
    const fetchImpl = net(
      {
        [url]: (req) =>
          req.headers["if-none-match"] === '"abc"'
            ? reply({ status: 304 })
            : reply({ body: list("1.2.3"), headers: { etag: '"abc"' } }),
      },
      seen,
    );
    const counting = async (u: string, init: never) => {
      n += 1;
      return fetchImpl(u, init);
    };
    await pr.resolve(spec, { root, fetchImpl: counting, runId: "run-aaaa" });
    const second = await pr.resolve(spec, { root, fetchImpl: counting, runId: "run-bbbb" });
    expect(n).toBe(2);
    expect(seen[1]!.headers["if-none-match"]).toBe('"abc"');
    expect(second.ok).toBe(true);
    expect(second.version).toBe("1.2.3");
    expect(second.url).toContain("tool-1.2.3.zip");
  });

  it("a stored answer older than the ttl is asked again without validators", async () => {
    const root = freshRoot();
    const seen: Req[] = [];
    const fetchImpl = net(
      { [url]: () => ({ __reply: { body: list("1.2.3"), headers: { etag: '"abc"' } } }) },
      seen,
    );
    let clock = 1_000_000;
    const now = () => clock;
    await pr.resolve(spec, { root, fetchImpl, runId: "run-aaaa", now, ttlMs: 60_000 });
    clock += 61_000;
    await pr.resolve(spec, { root, fetchImpl, runId: "run-bbbb", now, ttlMs: 60_000 });
    expect(seen[1]!.headers["if-none-match"]).toBeUndefined();
  });

  it("refresh and FRIDAY_RESOLVE_REFRESH go to the network even inside the same run", async () => {
    const root = freshRoot();
    const seen: Req[] = [];
    const fetchImpl = net({ [url]: list("1.2.3") }, seen);
    await pr.resolve(spec, { root, fetchImpl, runId: "run-aaaa" });
    await pr.resolve(spec, { root, fetchImpl, runId: "run-aaaa", refresh: true });
    await pr.resolve(spec, {
      root,
      fetchImpl,
      runId: "run-aaaa",
      env: { FRIDAY_RESOLVE_REFRESH: "1" },
    });
    expect(seen).toHaveLength(3);
  });

  it("offline reuses the installed copy and says the version was not re-checked", async () => {
    const seen: Req[] = [];
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      offline: true,
      installed: { version: "1.0.0", path: "C:/x/tool.exe" },
      fetchImpl: net({ [url]: list("2.0.0") }, seen),
    });
    expect(seen).toHaveLength(0);
    expect(got.ok).toBe(true);
    expect(got.offline).toBe(true);
    expect(got.action).toBe("reuse");
    expect(got.version).toBe("1.0.0");
    expect(got.notice).toBe("version not re-checked (offline)");
  });

  it("FRIDAY_OFFLINE=1 is offline, and offline with nothing installed or stored is a plain failure", async () => {
    const seen: Req[] = [];
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      env: { FRIDAY_OFFLINE: "1" },
      fetchImpl: net({ [url]: list("2.0.0") }, seen),
    });
    expect(seen).toHaveLength(0);
    expect(got.ok).toBe(false);
    expect(got.action).toBe("none");
    expect(got.offline).toBe(true);
  });

  it("a source that fails falls back to the stored answer of any age plus the installed copy", async () => {
    const root = freshRoot();
    await pr.resolve(spec, { root, fetchImpl: net({ [url]: list("1.2.3") }), runId: "run-aaaa" });
    const got = await pr.resolve(spec, {
      root,
      runId: "run-bbbb",
      installed: { version: "1.2.0" },
      now: () => Date.now() + 90 * 86_400_000,
      retryPauseMs: 0,
      fetchImpl: async () => {
        throw new Error("connect ETIMEDOUT");
      },
    });
    expect(got.ok).toBe(true);
    expect(got.offline).toBe(true);
    expect(got.cached).toBe(true);
    expect(got.action).toBe("reuse");
    // A source that did not answer in time is not "offline": the notice says what happened.
    expect(got.notice).toBe("version not re-checked (the host did not answer in time)");
  });

  it("a closed GitHub gate and a timed-out host together say 'did not answer in time', not offline", async () => {
    const vendor = require_("../../electron/vendor-sources.cjs") as {
      githubGateFor: (file: string, o: Json) => { noteNoAnswer: (cause: string) => number };
    };
    const root = freshRoot();
    const gate = vendor.githubGateFor(join(root, "cache", "github-limit.json"), { scope: {} });
    gate.noteNoAnswer("reset");
    gate.noteNoAnswer("reset");
    const got = await pr.resolve(
      {
        id: "Slow",
        sources: [
          { kind: "npm", pkg: "slow" },
          { kind: "github-releases", repo: "o/r", asset: "^t\\.zip$" },
        ],
      },
      {
        root,
        githubGate: gate,
        installed: { version: "1.0.0" },
        retryPauseMs: 0,
        passPausesMs: [0, 0],
        fetchImpl: async () => {
          throw new Error("connect ETIMEDOUT");
        },
      },
    );
    expect(got.notice).toBe("version not re-checked (the host did not answer in time)");
  });

  it("asks a slow source once more before giving up, and says offline only when the route is gone", async () => {
    let calls = 0;
    const flaky = await pr.resolve(spec, {
      root: freshRoot(),
      retryPauseMs: 0,
      fetchImpl: async (...args: unknown[]) => {
        calls += 1;
        if (calls === 1) throw new Error("connect ETIMEDOUT");
        return net({ [url]: list("2.0.0") })(...(args as [string]));
      },
    });
    expect(calls).toBeGreaterThan(1);
    expect(flaky.ok).toBe(true);
    const gone = await pr.resolve(spec, {
      root: freshRoot(),
      installed: { version: "1.0.0" },
      retryPauseMs: 0,
      fetchImpl: async () => {
        throw new Error("connect ENETUNREACH");
      },
    });
    expect(gone.notice).toBe("version not re-checked (offline)");
    const cert = await pr.resolve(spec, {
      root: freshRoot(),
      installed: { version: "1.0.0" },
      retryPauseMs: 0,
      fetchImpl: async () => {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: {
            code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
            message: "unable to get local issuer certificate",
          },
        });
      },
    });
    expect(cert.offline).toBe(false);
    expect(cert.notice).toMatch(/certificate not trusted by Node.*NODE_USE_SYSTEM_CA=1/);
  });

  it("a 403 or 429 from the source reads as offline, not as a crash", async () => {
    for (const status of [403, 429]) {
      const got = await pr.resolve(spec, {
        root: freshRoot(),
        installed: { version: "1.0.0" },
        fetchImpl: net({ [url]: reply({ status }) }),
      });
      expect(got.ok).toBe(true);
      expect(got.offline).toBe(true);
      expect(got.action).toBe("reuse");
    }
  });

  it("installed equal or newer: reuse with no download; older: update; nothing: install", async () => {
    const fetchImpl = net({ [url]: list("1.2.3") });
    const run = (installed?: Json) => pr.resolve(spec, { root: freshRoot(), fetchImpl, installed });
    expect((await run({ version: "1.2.3" })).action).toBe("reuse");
    expect((await run({ version: "1.3.0" })).action).toBe("reuse");
    expect((await run({ version: "1.2.2" })).action).toBe("update");
    expect((await run()).action).toBe("install");
    expect((await run({ version: "1.2.3" })).installed?.version).toBe("1.2.3");
  });

  it("the installed reader may be a function (sync or async)", async () => {
    const fetchImpl = net({ [url]: list("1.2.3") });
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: async () => ({ version: "1.0.0" }),
    });
    expect(got.action).toBe("update");
  });

  it("an installed copy whose hash differs from what was recorded is reinstalled, not reused", async () => {
    const root = freshRoot();
    pr.recordInstall("Tool", { version: "1.2.3", sha256: H("1"), path: "p" }, { root });
    const fetchImpl = net({ [url]: list("1.2.3") });
    const tampered = await pr.resolve(spec, {
      root,
      fetchImpl,
      installed: { version: "1.2.3", sha256: H("9") },
    });
    expect(tampered.action).toBe("install");
    expect(tampered.notice).toMatch(/differs from what was recorded/);
    const honest = await pr.resolve(spec, {
      root,
      fetchImpl,
      installed: { version: "1.2.3", sha256: H("1") },
    });
    expect(honest.action).toBe("reuse");
  });

  it("a record of an unpacked archive (the zip's digest) is compared with the program's own digest, never with the zip's", async () => {
    const root = freshRoot();
    const exe = join(root, "runtime", "Tool", "tool.exe");
    mkdirSync(join(root, "runtime", "Tool"), { recursive: true });
    writeFileSync(exe, "program bytes");
    const exeSha = createHash("sha256").update("program bytes").digest("hex");
    const zip = join(root, "installer", "tool-1.2.3.zip");
    const fetchImpl = net({ [url]: list("1.2.3") });
    // The record names the download (digest of the zip, path of the zip) and the program unpacked from it.
    pr.recordInstall(
      "Tool",
      { version: "1.2.3", sha256: H("a"), path: zip, binSha256: exeSha, binPath: exe },
      { root },
    );
    expect(pr.stampOf("Tool", { root })).toMatchObject({ binSha256: exeSha, binPath: exe });
    const same = await pr.resolve(spec, {
      root,
      fetchImpl,
      installed: { version: "1.2.3", path: exe },
    });
    expect(same.action).toBe("reuse");
    expect(same.notice).toBeNull();
    writeFileSync(exe, "someone swapped this program");
    const swapped = await pr.resolve(spec, {
      root,
      fetchImpl,
      installed: { version: "1.2.3", path: exe },
    });
    expect(swapped.action).toBe("install");
    expect(swapped.notice).toMatch(/differs from what was recorded/);
  });

  it("an older record (only the zip's digest and the zip's path) does not make the unpacked program 'differ'", async () => {
    const root = freshRoot();
    const exe = join(root, "runtime", "Tool", "tool.exe");
    mkdirSync(join(root, "runtime", "Tool"), { recursive: true });
    writeFileSync(exe, "program bytes");
    pr.recordInstall(
      "Tool",
      { version: "1.2.3", sha256: H("a"), path: join(root, "installer", "tool-1.2.3.zip") },
      { root },
    );
    const got = await pr.resolve(spec, {
      root,
      fetchImpl: net({ [url]: list("1.2.3") }),
      installed: { version: "1.2.3", path: exe },
    });
    expect(got.action).toBe("reuse");
    expect(got.notice).toBeNull();
    // A single file recorded under its own path is still held to its digest.
    pr.recordInstall("Tool", { version: "1.2.3", sha256: H("b"), path: exe }, { root });
    const single = await pr.resolve(spec, {
      root,
      fetchImpl: net({ [url]: list("1.2.3") }),
      installed: { version: "1.2.3", path: exe },
    });
    expect(single.action).toBe("install");
  });

  it("with no official digest the recorded first-seen hash of the same version is the one to hold", async () => {
    const root = freshRoot();
    const noDigest = [ghRelease("v1.2.3", [ghAsset("tool-1.2.3.zip", "v1.2.3", null)])];
    const fetchImpl = net({ [url]: noDigest });
    const before = await pr.resolve(spec, { root, fetchImpl });
    expect(before.digestSource).toBe("none");
    pr.recordInstall("Tool", { version: "1.2.3", sha256: H("5"), path: "p" }, { root });
    const after = await pr.resolve(spec, { root, fetchImpl, runId: "run-zzzz" });
    expect(after.digestSource).toBe("first-seen");
    expect(after.sha256).toBe(H("5"));
  });

  it("readResolved is a synchronous look at the stored answer (null when nothing was resolved)", async () => {
    const root = freshRoot();
    expect(pr.readResolved("Tool", { root })).toBeNull();
    await pr.resolve(spec, { root, fetchImpl: net({ [url]: list("1.2.3") }) });
    const seen = pr.readResolved("Tool", { root });
    expect(seen?.version).toBe("1.2.3");
    expect(seen?.sha256).toBe(H("1"));
    expect(pr.readResolved("Other", { root })).toBeNull();
  });

  it("a spec given by id comes from the tool-sources rows; an unknown id is a plain failure", async () => {
    const toolSources = { rows: { "Row Tool": { home: "friday-root", sources: spec.sources } } };
    const got = await pr.resolve("Row Tool", {
      root: freshRoot(),
      toolSources,
      fetchImpl: net({ [url]: list("1.2.3") }),
    });
    expect(got.id).toBe("Row Tool");
    expect(got.version).toBe("1.2.3");
    const unknown = await pr.resolve("No Such Tool", { root: freshRoot(), toolSources });
    expect(unknown.ok).toBe(false);
    expect(unknown.reason).toMatch(/unknown/i);
  });
});

describe("cap, floor and newest-at-once", () => {
  const url = "https://api.github.com/repos/o/r/releases?per_page=30";
  const releases = [
    ghRelease("v19.0.2", [ghAsset("lib-19.0.2.zip", "v19.0.2", H("1"))]),
    ghRelease("v18.1.1", [ghAsset("lib-18.1.1.zip", "v18.1.1", H("2"))]),
    ghRelease("v17.0.0", [ghAsset("lib-17.0.0.zip", "v17.0.0", H("3"))]),
  ];
  const base = {
    id: "Lib",
    sources: [{ kind: "github-releases", repo: "o/r", asset: "^lib-{version}\\.zip$" }],
  };

  it("a cap keeps the answer below it and names the newer major in a notice", async () => {
    const got = await pr.resolve(
      { ...base, cap: "19.0.0", capReason: "faster-whisper needs av below 19" },
      { root: freshRoot(), fetchImpl: net({ [url]: releases }) },
    );
    expect(got.version).toBe("18.1.1");
    expect(got.newerMajor).toBe("19.0.2");
    expect(got.notice).toMatch(/19\.0\.2/);
    expect(got.notice).toMatch(/faster-whisper needs av below 19/);
  });

  it("without a cap the newest version is adopted at once (no weekly hold)", async () => {
    const got = await pr.resolve(base, {
      root: freshRoot(),
      fetchImpl: net({ [url]: releases }),
      installed: { version: "18.1.1" },
    });
    expect(got.version).toBe("19.0.2");
    expect(got.action).toBe("update");
    expect(got.newerMajor).toBeNull();
  });

  it("a newest version below the floor is not an answer", async () => {
    const got = await pr.resolve(
      { ...base, floor: "20.0.0" },
      { root: freshRoot(), fetchImpl: net({ [url]: releases }) },
    );
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/floor/);
  });
});

describe("comparators and the stable-version filter", () => {
  it("compares each kind the sources use", () => {
    const c = pr.compareVersions;
    expect(c("integer", "b12981", "b9999")).toBeGreaterThan(0);
    expect(c("integer", "b100", "b100")).toBe(0);
    expect(c("semver", "26.18.1", "26.18.0")).toBeGreaterThan(0);
    expect(c("semver", "1.0.0", "1.0.0-rc1")).toBeGreaterThan(0);
    expect(c("semver", "jq-1.8.2", "1.8.1")).toBeGreaterThan(0);
    expect(c("dotted", "2.56.1.2", "2.56.1")).toBeGreaterThan(0);
    expect(c("dotted", "v2.56.1.windows.2", "v2.56.1.windows.1")).toBeGreaterThan(0);
    expect(c("date", "2026.11.23", "2026.10.30")).toBeGreaterThan(0);
    expect(c("commit", "abc", "abc")).toBe(0);
    expect(c("commit", "abc", "def")).not.toBe(0);
    expect(c(undefined, "b12981", "b9999")).toBeGreaterThan(0);
  });

  it("knows a release from an rc, alpha, beta, dev, nightly and a PEP 440 prerelease", () => {
    for (const v of [
      "1.8.2",
      "3.14.10",
      "b12981",
      "v2.56.1.windows.2",
      "2026.11.23",
      "release-1.37.0",
    ])
      expect(pr.isStableVersion(v), v).toBe(true);
    for (const v of [
      "1.8.2rc1",
      "v2.98.0-rc0.windows.1",
      "27.0.0-alpha.16",
      "3.15.0b4",
      "3.15.0rc3",
      "2.9.0b2",
      "1.0.dev4",
      "3.0.260603-beta",
      "nightly-2026-12-03",
      "1.0.0a1",
    ])
      expect(pr.isStableVersion(v), v).toBe(false);
  });
});

describe("recordInstall, stampOf and withRollback", () => {
  it("writes a stamp per tool and keeps the previous version for the rollback", () => {
    const root = freshRoot();
    expect(pr.stampOf("Tool", { root })).toBeNull();
    expect(
      pr.recordInstall(
        "Tool",
        {
          version: "1.0.0",
          sha256: H("a"),
          path: "C:/t/1",
          url: "https://github.com/o/r/a.zip",
          digestSource: "official",
        },
        { root },
      ),
    ).toBe(true);
    pr.recordInstall("Tool", { version: "1.1.0", sha256: H("b"), path: "C:/t/2" }, { root });
    const stamp = pr.stampOf("Tool", { root }) as Json;
    expect(stamp["version"]).toBe("1.1.0");
    expect(stamp["previous"]).toEqual({ version: "1.0.0", sha256: H("a"), path: "C:/t/1" });
    const file = JSON.parse(readFileSync(join(root, "cache", "pin-stamps.json"), "utf8"));
    expect(file.schema).toBe(1);
    expect(Object.keys(file.stamps)).toEqual(["Tool"]);
  });

  it("an update whose health check passes is UPDATED", async () => {
    const calls: string[] = [];
    const out = await pr.withRollback("Tool", {
      root: freshRoot(),
      apply: async () => void calls.push("apply"),
      health: async () => ({ ok: true }),
      restore: async () => void calls.push("restore"),
    });
    expect(out.state).toBe("UPDATED");
    expect(calls).toEqual(["apply"]);
  });

  it("a failed health check restores the old version: KEPT with a notice naming both", async () => {
    const calls: string[] = [];
    const out = await pr.withRollback("Tool", {
      root: freshRoot(),
      version: "2.0.0",
      previous: "1.0.0",
      apply: async () => void calls.push("apply"),
      health: async () => ({ ok: false, reason: "tool --version exited 3" }),
      restore: async () => void calls.push("restore"),
    });
    expect(calls).toEqual(["apply", "restore"]);
    expect(out.state).toBe("KEPT");
    expect(out.notice).toBe(
      "Tool 2.0.0 failed its health check (tool --version exited 3); 1.0.0 restored",
    );
  });

  it("when the restore fails too, it is FAILED; an apply that throws is restored the same way", async () => {
    const failed = await pr.withRollback("Tool", {
      root: freshRoot(),
      apply: async () => undefined,
      health: async () => false,
      restore: async () => {
        throw new Error("file locked");
      },
    });
    expect(failed.state).toBe("FAILED");
    expect(failed.reason).toMatch(/file locked/);
    const thrown = await pr.withRollback("Tool", {
      root: freshRoot(),
      apply: async () => {
        throw new Error("disk full");
      },
      health: async () => true,
      restore: async () => undefined,
    });
    expect(thrown.state).toBe("KEPT");
    expect(thrown.notice).toMatch(/disk full/);
  });
});

describe("the command line the PowerShell setup uses", () => {
  const url = "https://api.github.com/repos/o/r/releases?per_page=30";
  const toolSources = {
    rows: {
      "CLI Tool": {
        home: "friday-root",
        sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{version}\\.zip$" }],
      },
    },
  };
  const run = async (argv: string[], routes: Record<string, Route>) => {
    const out: string[] = [];
    const code = await pr.runCli(argv, {
      toolSources,
      fetchImpl: net(routes),
      write: (s: string) => void out.push(s),
      env: {},
    });
    return { code, out: out.join("") };
  };
  const list = [ghRelease("v1.2.3", [ghAsset("tool-1.2.3.zip", "v1.2.3", H("1"))])];

  it("resolve prints exactly one JSON line and exits 0", async () => {
    const root = freshRoot();
    const { code, out } = await run(["resolve", "CLI Tool", "--json", "--root", root], {
      [url]: list,
    });
    expect(code).toBe(0);
    expect(out.trim().split("\n")).toHaveLength(1);
    const got = JSON.parse(out);
    expect(got.version).toBe("1.2.3");
    expect(got.action).toBe("install");
  });

  it("--installed-version at the newest version reuses (exit 0); an unknown id exits 2", async () => {
    const root = freshRoot();
    const same = await run(
      ["resolve", "CLI Tool", "--json", "--root", root, "--installed-version", "1.2.3"],
      { [url]: list },
    );
    expect(same.code).toBe(0);
    expect(JSON.parse(same.out).action).toBe("reuse");
    const unknown = await run(["resolve", "Nope", "--json", "--root", root], { [url]: list });
    expect(unknown.code).toBe(2);
    expect(JSON.parse(unknown.out).action).toBe("none");
  });

  it("--offline reaches no network and record writes the stamp", async () => {
    const root = freshRoot();
    const off = await run(["resolve", "CLI Tool", "--json", "--offline", "--root", root], {});
    expect(off.code).toBe(2);
    const installedFile = join(root, "installed.bin");
    writeFileSync(installedFile, "the installed file");
    const real = createHash("sha256").update("the installed file").digest("hex");
    const forged = await run(
      [
        "record",
        "CLI Tool",
        "--version",
        "1.2.3",
        "--sha256",
        H("1"),
        "--path",
        installedFile,
        "--root",
        root,
      ],
      {},
    );
    expect(forged.code).toBe(2);
    expect(existsSync(join(root, "cache", "pin-stamps.json"))).toBe(false);
    const rec = await run(
      [
        "record",
        "CLI Tool",
        "--version",
        "1.2.3",
        "--sha256",
        real,
        "--path",
        installedFile,
        "--root",
        root,
      ],
      {},
    );
    expect(rec.code).toBe(0);
    expect(existsSync(join(root, "cache", "pin-stamps.json"))).toBe(true);
    expect((pr.stampOf("CLI Tool", { root }) as Json)["version"]).toBe("1.2.3");
  });
});

describe("a commit or a digest is compared by equality, with no compare field", () => {
  // A real 40-hex commit can contain a digit, a letter a, b or c, and a digit (3a5): it is not a pre-release.
  const commit = "3a5b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b";
  const other = "9f8e7d6c5b4a39281706f5e4d3c2b1a099887766";

  it("hf-file: a hex commit that looks like 3a5 is accepted, same = reuse, different = update", async () => {
    const spec = { id: "weights", sources: [{ kind: "hf-file", repo: "org/repo", file: "m.bin" }] };
    const fetchImpl = net({
      "https://huggingface.co/api/models/org/repo?blobs=true": {
        sha: commit,
        siblings: [{ rfilename: "m.bin", size: 9, lfs: { sha256: H("c"), size: 9 } }],
      },
    });
    const root = freshRoot();
    const fresh = await pr.resolve(spec, { root, fetchImpl });
    expect(fresh.ok).toBe(true);
    expect(fresh.version).toBe(commit);
    const same = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: commit },
    });
    expect(same.action).toBe("reuse");
    const diff = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: other },
    });
    expect(diff.action).toBe("update");
    const diff2 = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: "1" },
    });
    expect(diff2.action).toBe("update");
  });

  it("github-commit: the same, with the commit the head names", async () => {
    const spec = {
      id: "tessdata",
      sources: [{ kind: "github-commit", repo: "o/r", path: "hin.traineddata" }],
    };
    const fetchImpl = net({
      "https://api.github.com/repos/o/r/commits/main": { sha: commit },
    });
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: other },
    });
    expect(got.ok).toBe(true);
    expect(got.action).toBe("update");
    const same = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: commit },
    });
    expect(same.action).toBe("reuse");
  });

  it("ollama-model: a manifest digest that looks like a pre-release is still the version", async () => {
    let manifest = "";
    let digest = "";
    const { createHash } = await import("node:crypto");
    for (let i = 0; i < 5000; i += 1) {
      manifest = JSON.stringify({ layers: [{ size: i }], config: { size: 1 } });
      digest = createHash("sha256").update(manifest).digest("hex");
      if (/\d(?:a|b|c|dev)\d+/.test(digest)) break;
    }
    expect(/\d(?:a|b|c|dev)\d+/.test(digest)).toBe(true);
    const spec = { id: "m", sources: [{ kind: "ollama-model", name: "llama3.2", tag: "latest" }] };
    const fetchImpl = net({
      "https://registry.ollama.ai/v2/library/llama3.2/manifests/latest": manifest,
    });
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: "0".repeat(64) },
    });
    expect(got.ok).toBe(true);
    expect(got.version).toBe(digest);
    expect(got.action).toBe("update");
    const same = await pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl,
      installed: { version: digest },
    });
    expect(same.action).toBe("reuse");
  });
});

describe("withRollback needs a health check", () => {
  it("without one nothing is applied and the result is a NOTICE, never UPDATED", async () => {
    const calls: string[] = [];
    const out = await pr.withRollback("Tool", {
      root: freshRoot(),
      apply: async () => void calls.push("apply"),
      restore: async () => void calls.push("restore"),
    });
    expect(out.state).toBe("NOTICE");
    expect(out.notice).toMatch(/health check/);
    expect(calls).toEqual([]);
  });
});

describe("stored answers are checked again, and the rules come from the live row", () => {
  const url = "https://api.github.com/repos/o/r/releases?per_page=30";
  const spec = {
    id: "Tool",
    sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{version}\\.zip$" }],
  };
  const list = [ghRelease("v1.2.3", [ghAsset("tool-1.2.3.zip", "v1.2.3", H("1"))])];

  it("a stored answer whose address is off the allow-list is not used offline, in the same run or after a failure", async () => {
    const root = freshRoot();
    await pr.resolve(spec, { root, fetchImpl: net({ [url]: list }), runId: "run-aaaa" });
    const file = join(root, "cache", "resolved.json");
    const doc = JSON.parse(readFileSync(file, "utf8"));
    doc.entries.Tool.result.url = "https://evil.example.net/tool-1.2.3.zip";
    writeFileSync(file, JSON.stringify(doc));
    const down = async () => {
      throw new Error("connect ETIMEDOUT");
    };
    for (const opts of [
      { offline: true },
      { runId: "run-aaaa", fetchImpl: down },
      { runId: "run-bbbb", fetchImpl: down },
    ]) {
      const got = await pr.resolve(spec, { root, ...opts });
      expect(got.url, JSON.stringify(Object.keys(opts))).toBeNull();
      expect(got.ok).toBe(false);
    }
  });

  it("hosts and the publisher come from the live row, not from the stored answer", async () => {
    const root = freshRoot();
    const fetchImpl = net({ [url]: list });
    const first = await pr.resolve(spec, { root, fetchImpl, runId: "run-aaaa" });
    expect((first as unknown as { publisher: string | null }).publisher).toBeNull();
    const signedSpec = { ...spec, verify: { authenticode: { publisher: "Test Corp" } } };
    const again = await pr.resolve(signedSpec, { root, fetchImpl, runId: "run-aaaa" });
    expect(again.cached).toBe(true);
    expect((again as unknown as { publisher: string }).publisher).toBe("Test Corp");
    const legacy = await pr.resolve(
      { ...spec, signer: "Legacy Corp" },
      { root, fetchImpl, runId: "run-aaaa" },
    );
    expect((legacy as unknown as { publisher: string }).publisher).toBe("Legacy Corp");
  });

  it("a cache that cannot be saved is said in the notice", async () => {
    const file = join(freshRoot(), "a-file");
    writeFileSync(file, "x");
    const got = await pr.resolve(spec, { root: file, fetchImpl: net({ [url]: list }) });
    expect(got.ok).toBe(true);
    expect(got.notice).toMatch(/could not be saved/);
  });

  it("a copyleft row is never bundled unless it says onDemand", async () => {
    const gpl = {
      ...spec,
      id: "GplTool",
      homeReason: "GPL-2.0, optional and run as a separate process only.",
    };
    const fetchImpl = net({ [url]: list });
    const refused = await pr.resolve(gpl, { root: freshRoot(), fetchImpl, bundle: true });
    expect(refused.ok).toBe(false);
    expect(refused.reason).toMatch(/copyleft/);
    expect(
      (await pr.resolve({ ...gpl, onDemand: true }, { root: freshRoot(), fetchImpl, bundle: true }))
        .ok,
    ).toBe(true);
    expect((await pr.resolve(gpl, { root: freshRoot(), fetchImpl })).ok).toBe(true);
  });

  it("a release file served from another repository's path is not the file", async () => {
    const foreign = [
      ghRelease("v1.2.3", [
        {
          ...ghAsset("tool-1.2.3.zip", "v1.2.3", H("1")),
          browser_download_url: "https://github.com/x/y/releases/download/v1.2.3/tool-1.2.3.zip",
        },
      ]),
    ];
    const got = await pr.resolve(spec, { root: freshRoot(), fetchImpl: net({ [url]: foreign }) });
    expect(got.ok).toBe(false);
  });
});

describe("version ordering corner cases", () => {
  it("2.0.0-0, 2.0.0-1 and 1.0rc are pre-releases, build metadata does not rank", () => {
    for (const v of ["2.0.0-0", "2.0.0-1", "1.0rc"]) expect(pr.isStableVersion(v), v).toBe(false);
    expect(pr.compareVersions("semver", "2.0.0", "2.0.0-1")).toBeGreaterThan(0);
    expect(pr.compareVersions("semver", "1.2.3+5", "1.2.3")).toBe(0);
    expect(pr.compareVersions("semver", "1.2.4", "1.2.3+9")).toBeGreaterThan(0);
  });

  it("a latest tag that names a prototype key is not a version", async () => {
    const doc = { "dist-tags": { latest: "__proto__" }, versions: { "1.0.0": { dist: {} } } };
    const got = await pr.resolve(
      { id: "p", sources: [{ kind: "npm", pkg: "p" }] },
      { root: freshRoot(), fetchImpl: net({ "https://registry.npmjs.org/p": doc }) },
    );
    expect(got.version).toBe("1.0.0");
  });
});

describe("knownGood: a repo-pinned file of one version, never a first-seen hash", () => {
  const KG = {
    version: "1.0.0",
    tag: "v1.0.0",
    url: "https://github.com/o/r/releases/download/v1.0.0/tool.zip",
    sha256: H("a"),
    size: 1234,
  };
  const LIST = "https://api.github.com/repos/o/r/releases?per_page=30";
  const spec = {
    id: "kg tool",
    compare: "semver",
    sources: [
      {
        kind: "github-releases",
        repo: "o/r",
        tagPattern: "^v\\d",
        strip: "^v",
        asset: "^tool\\.zip$",
      },
    ],
    knownGood: KG,
  };
  const ask = (routes: Record<string, Route>) =>
    pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl: net(routes),
      retryPauseMs: 0,
      passPausesMs: [],
    });

  it("(1) the newest release with its own published digest wins", async () => {
    const got = await ask({
      [LIST]: [ghRelease("v1.1.0", [ghAsset("tool.zip", "v1.1.0", H("b"))])],
    });
    expect(got).toMatchObject({
      ok: true,
      version: "1.1.0",
      sha256: H("b"),
      digestSource: "official",
    });
  });

  it("(2) the pinned version with no digest gets the pinned SHA-256 and size", async () => {
    const got = await ask({ [LIST]: [ghRelease("v1.0.0", [ghAsset("tool.zip", "v1.0.0", null)])] });
    expect(got).toMatchObject({
      ok: true,
      version: "1.0.0",
      sha256: H("a"),
      size: 1234,
      digestSource: "pinned",
    });
  });

  it("a published digest that disagrees with the pin for the same version fails, never picks one", async () => {
    const got = await ask({
      [LIST]: [ghRelease("v1.0.0", [ghAsset("tool.zip", "v1.0.0", H("c"))])],
    });
    expect(got.ok).toBe(false);
    expect(got.sha256).toBeNull();
    expect(String(got.reason)).toMatch(/differs from the known-good pin/);
  });

  it("(3) a newer release with no digest is replaced by the pin, with a notice", async () => {
    const got = await ask({ [LIST]: [ghRelease("v1.2.0", [ghAsset("tool.zip", "v1.2.0", null)])] });
    expect(got).toMatchObject({
      ok: true,
      version: "1.0.0",
      sha256: H("a"),
      url: KG.url,
      digestSource: "pinned",
    });
    expect(String(got.notice)).toMatch(
      /newest v1\.2\.0 has no published SHA-256; known-good 1\.0\.0 used/,
    );
  });

  it("(3) no answer at all: the pin stands in", async () => {
    const got = await ask({ [LIST]: reply({ status: 503, body: "" }) });
    expect(got).toMatchObject({
      ok: true,
      version: "1.0.0",
      sha256: H("a"),
      digestSource: "pinned",
    });
    expect(String(got.notice)).toMatch(/known-good 1\.0\.0 used/);
  });

  it("a knownGood on a moving alias or off the allow-list is ignored (no pin, nothing trusted)", async () => {
    for (const url of [
      "https://github.com/o/r/releases/latest/download/tool.zip",
      "https://evil.example/v1.0.0/tool.zip",
    ]) {
      const got = await pr.resolve(
        { ...spec, knownGood: { ...KG, url } },
        {
          root: freshRoot(),
          fetchImpl: net({ [LIST]: reply({ status: 503, body: "" }) }),
          retryPauseMs: 0,
          passPausesMs: [],
        },
      );
      expect(got.sha256).toBeNull();
      expect(got.digestSource).not.toBe("pinned");
    }
  });
});

describe("knownGood holds the row's floor and cap like every live answer", () => {
  const LIST = "https://api.github.com/repos/o/r/releases?per_page=30";
  const KG = {
    version: "1.9.2",
    tag: "v1.9.2",
    url: "https://github.com/o/r/releases/download/v1.9.2/tool.zip",
    sha256: H("a"),
    size: 1234,
  };
  const base = {
    id: "kg floor tool",
    compare: "semver",
    sources: [
      {
        kind: "github-releases",
        repo: "o/r",
        tagPattern: "^v\\d",
        strip: "^v",
        asset: "^tool\\.zip$",
      },
    ],
    knownGood: KG,
  };
  const ask = (spec: Record<string, unknown>, routes: Record<string, Route>) =>
    pr.resolve(spec, {
      root: freshRoot(),
      fetchImpl: net(routes),
      retryPauseMs: 0,
      passPausesMs: [],
    });

  it("floor 2.0.0, pin 1.9.2, every source failing: the pin does not stand in", async () => {
    const got = await ask(
      { ...base, floor: "2.0.0" },
      { [LIST]: reply({ status: 503, body: "" }) },
    );
    expect(got.ok).toBe(false);
    expect(got.sha256).toBeNull();
    expect(got.digestSource).not.toBe("pinned");
  });

  it("floor 2.0.0, pin 1.9.2, a newer release with no digest: the pin does not replace it", async () => {
    const got = await ask(
      { ...base, floor: "2.0.0" },
      { [LIST]: [ghRelease("v2.1.0", [ghAsset("tool.zip", "v2.1.0", null)])] },
    );
    expect(got.digestSource).not.toBe("pinned");
    expect(got.version).not.toBe("1.9.2");
    expect(got.sha256).not.toBe(H("a"));
  });

  it("cap 1.9.0, pin 1.9.2 (at or above the cap), every source failing: not ok", async () => {
    const got = await ask({ ...base, cap: "1.9.0" }, { [LIST]: reply({ status: 503, body: "" }) });
    expect(got.ok).toBe(false);
    expect(got.digestSource).not.toBe("pinned");
  });

  it("a pin that fits floor and cap still stands in", async () => {
    const got = await ask(
      { ...base, floor: "1.0.0", cap: "2.0.0" },
      { [LIST]: reply({ status: 503, body: "" }) },
    );
    expect(got).toMatchObject({
      ok: true,
      version: "1.9.2",
      sha256: H("a"),
      digestSource: "pinned",
    });
  });
});

describe("the real rows: Tesseract data and whisper.cpp hold to their knownGood pins", () => {
  it("Tesseract data best hin: the contents API answers 403, the commit still yields a checked file", async () => {
    const commit = "e12c65a915945e4c28e237a9b52bc4a8f39a0cec";
    const got = await pr.resolve("Tesseract data best hin", {
      root: freshRoot(),
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({
        "https://api.github.com/repos/tesseract-ocr/tessdata_best/commits/main": { sha: commit },
        [`https://api.github.com/repos/tesseract-ocr/tessdata_best/contents/hin.traineddata?ref=${commit}`]:
          reply({ status: 403, body: "" }),
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: commit,
      sha256: "bd2e65a2184af08a167b0be2439e91fa5edbc4394399ca2f692b843ae26e78d6",
      size: 11895564,
      digestSource: "pinned",
    });
  });

  it("whisper.cpp: a version-only source (atom) naming an asset-less 1.9.6 is refused; the 1.9.2 pin is used", async () => {
    const atom = `<feed><entry><link href="https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6"/></entry></feed>`;
    const got = await pr.resolve("whisper.cpp", {
      root: freshRoot(),
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({ "https://github.com/ggml-org/whisper.cpp/releases.atom": atom }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "1.9.2",
      url: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip",
      sha256: "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a",
      digestSource: "pinned",
    });
  });
});

describe("get-pip: a commit with no checked digest is held to the pinned get-pip.py", () => {
  const packs = require_("../../electron/toolchain-pack.cjs") as {
    specFor: (pack: unknown, o?: Json) => Json;
  };
  const manifest = require_("../../config/toolchain-manifest.json") as { packs: Json[] };
  const getPip = manifest.packs.find((p) => p["id"] === "get-pip");
  const PIN = "3897b07008457fda1295d51757966f9190d612b1";

  it("the spec carries the knownGood pin read from the immutable commit address", () => {
    const spec = packs.specFor(getPip, {
      policy: { nodeLine: 24, pythonPrefer: ["3.13"], pythonAllowed: ["3.13"] },
    });
    expect(spec["knownGood"]).toMatchObject({
      version: PIN,
      url: `https://raw.githubusercontent.com/pypa/get-pip/${PIN}/public/get-pip.py`,
      sha256: "5e94c07a6edd97b0253953e677990add4f01a9ae5a56ee3ff00fbfa17156985f",
      size: 2397416,
      gitBlob: "e13c543ae3b1d0730edaa9e35a2ff3c7aba92fe0",
    });
  });

  it("a newer commit whose blob id the API would not give is replaced by the pin, never first-seen", async () => {
    const spec = packs.specFor(getPip, {
      policy: { nodeLine: 24, pythonPrefer: ["3.13"], pythonAllowed: ["3.13"] },
    });
    const newer = "c".repeat(40);
    const got = await pr.resolve(spec, {
      root: freshRoot(),
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({
        "https://api.github.com/repos/pypa/get-pip/commits/main": { sha: newer },
        [`https://api.github.com/repos/pypa/get-pip/contents/public/get-pip.py?ref=${newer}`]:
          reply({ status: 403, body: "" }),
      }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: PIN,
      sha256: "5e94c07a6edd97b0253953e677990add4f01a9ae5a56ee3ff00fbfa17156985f",
      digestSource: "pinned",
    });
  });
});

describe("verify.expiredCertOk reaches the resolved answer only from the row flag", () => {
  const LIST = "https://api.github.com/repos/o/r/releases?per_page=30";
  const base = {
    id: "signed tool",
    compare: "semver",
    sources: [
      {
        kind: "github-releases",
        repo: "o/r",
        tagPattern: "^v\\d",
        strip: "^v",
        asset: "^setup\\.exe$",
      },
    ],
  };
  const routes = { [LIST]: [ghRelease("v2.0.0", [ghAsset("setup.exe", "v2.0.0", H("d"))])] };
  it("carries expiredCertOk:true when the row says so", async () => {
    const got = (await pr.resolve(
      { ...base, verify: { authenticode: { publisher: "Example Org" }, expiredCertOk: true } },
      { root: freshRoot(), fetchImpl: net(routes) },
    )) as unknown as Json;
    expect(got["expiredCertOk"]).toBe(true);
    expect(got["sha256"]).toBe(H("d"));
  });
  it("is false without the flag, and a non-true value does not count", async () => {
    for (const verify of [
      { authenticode: { publisher: "Example Org" } },
      { authenticode: { publisher: "X" }, expiredCertOk: "yes" },
    ]) {
      const got = (await pr.resolve(
        { ...base, verify },
        { root: freshRoot(), fetchImpl: net(routes) },
      )) as unknown as Json;
      expect(got["expiredCertOk"]).toBe(false);
    }
  });
});

describe("Tesseract OCR: the newest tesseract-ocr/tesseract release that carries the Windows setup", () => {
  const LIST = "https://api.github.com/repos/tesseract-ocr/tesseract/releases?per_page=30";
  const SETUP = "tesseract-ocr-w64-setup-5.5.3.20260724.exe";
  const REAL = "bee9e3434bd94fd65387d9be28cd467a41f61b1275383b55b0f59a1331270ae4";
  const asset = (name: string, tag: string, sha: string | null) =>
    ghAsset(name, tag, sha, "uploaded", 26573224, "tesseract-ocr/tesseract");

  it("skips the source-only 5.5.5, takes 5.5.3 with the version of its asset name, and carries the row flag", async () => {
    const got = (await pr.resolve("Tesseract OCR", {
      root: freshRoot(),
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({
        [LIST]: [
          ghRelease("5.5.5", []),
          ghRelease("5.5.3", [asset(SETUP, "5.5.3", REAL)]),
          ghRelease("5.4.0", []),
        ],
      }),
    })) as unknown as Json;
    expect(got).toMatchObject({
      ok: true,
      version: "5.5.3.20260724",
      tag: "5.5.3",
      url: `https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/${SETUP}`,
      sha256: REAL,
      digestSource: "official",
      expiredCertOk: true,
    });
  });

  it("an asset name whose version is not the tag's is refused", async () => {
    const got = await pr.resolve("Tesseract OCR", {
      root: freshRoot(),
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({
        [LIST]: [
          ghRelease("5.5.3", [asset("tesseract-ocr-w64-setup-9.9.9.1.exe", "5.5.3", H("e"))]),
        ],
      }),
    });
    expect(got.version).not.toBe("9.9.9.1");
  });

  it("with no answer the knownGood installer stands in, digest and size pinned", async () => {
    const got = await pr.resolve("Tesseract OCR", {
      root: freshRoot(),
      retryPauseMs: 0,
      passPausesMs: [],
      fetchImpl: net({ [LIST]: reply({ status: 503, body: "" }) }),
    });
    expect(got).toMatchObject({
      ok: true,
      version: "5.5.3.20260724",
      url: `https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/${SETUP}`,
      sha256: "bee9e3434bd94fd65387d9be28cd467a41f61b1275383b55b0f59a1331270ae4",
      size: 26573224,
      digestSource: "pinned",
    });
  });
});
