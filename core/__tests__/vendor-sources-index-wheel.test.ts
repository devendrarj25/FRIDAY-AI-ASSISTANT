/**
 * The `pypi-index-json` reader: the newest FINAL Windows wheel of a project read from any allow-listed PEP 691 JSON simple
 * index (the CUDA 12 ONNX Runtime feed), with the index's own SHA-256 and size. A fake network answers every address, so
 * nothing leaves the test.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const safety = require_(path.join(root, "electron/download-safety.cjs"));

const H = (c: string) => c.repeat(64);
const HOST = "https://aiinfra.pkgs.visualstudio.com";
const INDEX = `${HOST}/PublicPackages/_packaging/onnxruntime-cuda-12/pypi/simple/onnxruntime-gpu/`;
const file = (name: string, sha: string, size: number, over: Record<string, unknown> = {}) => ({
  filename: name,
  url: `${HOST}/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/f-guid/pypi/download/onnxruntime-gpu/1/${name}`,
  hashes: { sha256: sha, md5: "0".repeat(32) },
  size,
  yanked: false,
  ...over,
});
const doc = (files: unknown[], name = "onnxruntime-gpu") =>
  JSON.stringify({ meta: { "api-version": "1.1" }, name, versions: [], files });
const net =
  (routes: Record<string, string>, seen: string[] = [], headers: string[] = []) =>
  async (url: string, init?: { headers?: Record<string, string> }) => {
    seen.push(url);
    headers.push(String(init?.headers?.["accept"] ?? init?.headers?.["Accept"] ?? ""));
    const body = routes[url];
    return {
      ok: body !== undefined,
      status: body !== undefined ? 200 : 404,
      url,
      headers: { get: () => null },
      text: async () => body ?? "",
    };
  };
const source = (over: Record<string, unknown> = {}) => ({
  kind: "pypi-index-json",
  url: INDEX,
  name: "onnxruntime-gpu",
  platform: "win_amd64",
  ...over,
});

describe("pypi-index-json", () => {
  const files = [
    file("onnxruntime_gpu-1.29.0-cp312-cp312-win_amd64.whl", H("a"), 349_000_001),
    file("onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl", H("b"), 349_000_002),
    file("onnxruntime_gpu-1.29.0-cp313-cp313-manylinux_2_28_x86_64.whl", H("c"), 1),
    file("onnxruntime_gpu-1.30.0.dev20260812001-cp313-cp313-win_amd64.whl", H("d"), 9),
    file("onnxruntime_gpu-1.31.0rc1-cp313-cp313-win_amd64.whl", H("e"), 9),
    file("onnxruntime_gpu-1.32.0-cp313-cp313-win_amd64.whl", H("f"), 9, { yanked: true }),
    file("onnxruntime_gpu-1.28.0-cp313-cp313-win_amd64.whl", H("9"), 8),
  ];

  it("reads the newest final wheel for the platform with the index's sha256 and size, as a PEP 691 request", async () => {
    const seen: string[] = [];
    const accepts: string[] = [];
    const got = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({ [INDEX]: doc(files) }, seen, accepts),
    });
    expect(got).toMatchObject({ ok: true, version: "1.29.0", source: "pypi-index-json" });
    expect(seen).toEqual([INDEX]);
    expect(accepts[0]).toContain("application/vnd.pypi.simple.v1+json");
    expect(got.assets.map((a: { name: string }) => a.name).sort()).toEqual([
      "onnxruntime_gpu-1.29.0-cp312-cp312-win_amd64.whl",
      "onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl",
    ]);
    const cp313 = got.assets.find((a: { name: string }) => a.name.includes("cp313"));
    expect(cp313).toMatchObject({ sha256: H("b"), bytes: 349_000_002 });
    expect(cp313.url).toMatch(/^https:\/\/aiinfra\.pkgs\.visualstudio\.com\//);
  });

  it("never takes a pre-release, a dev build or a yanked file, and honours the python tag", async () => {
    const got = await vendor.resolveLatest("t", [source({ python: "cp313" })], {
      fetchImpl: net({ [INDEX]: doc(files) }),
    });
    expect(got.version).toBe("1.29.0");
    expect(got.assets[0].name).toContain("cp313");
    // Only a cp313 build of 1.28.0 and a yanked 1.32.0 exist for cp311: the newest final non-yanked fit wins, else it fails.
    const none = await vendor.resolveLatest("t", [source({ python: "cp39" })], {
      fetchImpl: net({ [INDEX]: doc(files) }),
    });
    expect(none.ok).toBe(false);
  });

  it("refuses a file with no sha256, an index of another project, a bad document and a non-https address", async () => {
    const nosha = [file("onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl", "", 5)];
    const a = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({ [INDEX]: doc(nosha) }),
    });
    expect(a.ok).toBe(false);
    const b = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({ [INDEX]: doc(files, "some-other-project") }),
    });
    expect(b.ok).toBe(false);
    const c = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({ [INDEX]: "<html>not json</html>" }),
    });
    expect(c.ok).toBe(false);
    const d = await vendor.resolveLatest("t", [source({ url: INDEX.replace("https", "http") })], {
      fetchImpl: net({}),
    });
    expect(d.ok).toBe(false);
  });

  it("reads only an allow-listed host and never sends a credential", async () => {
    const seen: string[] = [];
    const evil = "https://evil.example/simple/onnxruntime-gpu/";
    const got = await vendor.resolveLatest("t", [source({ url: evil })], {
      fetchImpl: net({ [evil]: doc(files) }, seen),
    });
    expect(got.ok).toBe(false);
    expect(seen).toEqual([]);
    const cred = `https://user:pw@aiinfra.pkgs.visualstudio.com/PublicPackages/x/`;
    const got2 = await vendor.resolveLatest("t", [source({ url: cred })], {
      fetchImpl: net({ [cred]: doc(files) }, seen),
    });
    expect(got2.ok).toBe(false);
    expect(seen).toEqual([]);
  });

  describe("a file address is trusted only inside the feed's own hosts and paths", () => {
    const NAME = "onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl";
    const read = async (over: Record<string, unknown>) =>
      vendor.resolveLatest("t", [source()], {
        fetchImpl: net({ [INDEX]: doc([file(NAME, H("b"), 5, over)]) }),
      });

    it("drops a file on another host, on http, outside the allowed path or with a dot segment, and fails when none is left", async () => {
      const bad = [
        `https://evil.example/x/${NAME}`,
        `http://aiinfra.pkgs.visualstudio.com/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/f/${NAME}`,
        `https://aiinfra.pkgs.visualstudio.com/elsewhere/${NAME}`,
        `${HOST}/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/../../evil/${NAME}`,
        `../../${NAME}`,
        `${HOST}/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/f/other-name.whl`,
        `https://user:pw@aiinfra.pkgs.visualstudio.com/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/f/${NAME}`,
        "",
      ];
      for (const url of bad) {
        const got = await read({ url });
        expect(got.ok, url).toBe(false);
      }
    });

    it("keeps the good file when a bad one sits beside it, and resolves a relative address against the index", async () => {
      const good = file("onnxruntime_gpu-1.29.0-cp312-cp312-win_amd64.whl", H("a"), 5);
      const evil = file(NAME, H("b"), 5, { url: `https://evil.example/${NAME}` });
      const mixed = await vendor.resolveLatest("t", [source()], {
        fetchImpl: net({ [INDEX]: doc([evil, good]) }),
      });
      expect(mixed.assets.map((a: { name: string }) => a.name)).toEqual([good.filename]);
      const rel = await read({ url: NAME });
      expect(rel).toMatchObject({ ok: true, version: "1.29.0" });
      expect(rel.assets[0].url).toBe(`${INDEX}${NAME}`);
    });
  });

  it("requires the index to name its project and every file to belong to that project", async () => {
    const named = (extra: Record<string, unknown>) =>
      JSON.stringify({ meta: { "api-version": "1.1" }, files: [], ...extra });
    const withFiles = (list: unknown[], extra: Record<string, unknown> = {}) =>
      JSON.stringify({ name: "onnxruntime-gpu", files: list, ...extra });
    const noName = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({
        [INDEX]: named({
          files: [file("onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl", H("a"), 5)],
        }),
      }),
    });
    expect(noName.ok).toBe(false);
    const other = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({
        [INDEX]: withFiles([file("evilpkg-9.9.9-cp313-cp313-win_amd64.whl", H("a"), 5)]),
      }),
    });
    expect(other.ok).toBe(false);
    const norm = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({
        [INDEX]: withFiles([file("onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl", H("a"), 5)], {
          name: "ONNXRuntime_GPU",
        }),
      }),
    });
    expect(norm.ok).toBe(true);
  });

  it("an index over the body cap is refused, not read", async () => {
    const big = doc(files) + " ".repeat(9 * 1024 * 1024);
    const got = await vendor.resolveLatest("t", [source()], {
      fetchImpl: net({ [INDEX]: big }),
    });
    expect(got.ok).toBe(false);
  });

  it("is a known data-file kind that needs its url, and the feed host is a listed family with a path prefix", () => {
    expect(
      vendor
        .validateToolSourceFile(
          {
            version: 1,
            rows: {
              X: {
                home: "friday-root",
                sources: [
                  { kind: "pypi-index-json", name: "p" },
                  { kind: "pypi-simple", pkg: "p" },
                ],
              },
            },
          },
          "t.json",
        )
        .errors.join(" "),
    ).toMatch(/pypi-index-json.*url/);
    const policy = JSON.parse(readFileSync(path.join(root, "config/download-hosts.json"), "utf8"));
    for (const host of ["aiinfra.pkgs.visualstudio.com", "pkgs.dev.azure.com"]) {
      const family = policy.families.find((f: { hosts?: string[] }) => f.hosts?.includes(host));
      expect(family, host).toBeTruthy();
      expect(policy.hosts).toContain(host);
      expect(policy.pathPrefixes[host].length).toBeGreaterThan(0);
    }
    expect(() => safety.assertAllowedUrl(INDEX)).not.toThrow();
    expect(() =>
      safety.assertAllowedUrl("https://aiinfra.pkgs.visualstudio.com/elsewhere/x.whl"),
    ).toThrow();
  });
});
