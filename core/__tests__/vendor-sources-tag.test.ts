/**
 * Git for Windows names a build by its tag (`v2.56.1.windows.2`) and its files by that revision (`Git-2.56.1.2-64-bit.exe`,
 * `MinGit-2.56.1.2-64-bit.zip`), but the version a source answers is only `2.56.1`. A data-file download therefore fills
 * `{tag}` (the tag the source answered, or the row's `tagDefault`) and `{fileVersion}` (the revision spelling of the
 * file). Nothing leaves the test: a fake network answers every address.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const devtools = JSON.parse(
  readFileSync(path.join(root, "config/tool-sources/devtools.json"), "utf8"),
) as { rows: Record<string, { download: Record<string, string> }> };

const H = (c: string) => c.repeat(64);
const net =
  (routes: Record<string, string>, seen: string[] = []) =>
  async (url: string) => {
    seen.push(url);
    const body = routes[url];
    return {
      ok: body !== undefined,
      status: body !== undefined ? 200 : 404,
      url,
      headers: { get: () => null },
      text: async () => body ?? "",
    };
  };
const release = (name: string, digest: string) =>
  JSON.stringify({ tag_name: "t", assets: [{ name, digest: `sha256:${digest}` }] });

describe("{tag} and {fileVersion} in a download template", () => {
  it("fills the tag as given and spells the file revision the way Git for Windows does", () => {
    const fill = vendor.expandTemplate;
    const t = "{tag}|{fileVersion}|{version}";
    expect(fill(t, "2.56.1", { tag: "v2.56.1.windows.2" })).toBe(
      "v2.56.1.windows.2|2.56.1.2|2.56.1",
    );
    expect(fill(t, "2.50.0", { tag: "v2.50.0.windows.1" })).toBe("v2.50.0.windows.1|2.50.0|2.50.0");
    expect(fill(t, "1.2.3", { tag: "v1.2.3" })).toBe("v1.2.3|1.2.3|1.2.3");
  });

  it("leaves {tag} open when no tag is known, so the address is refused", () => {
    expect(vendor.expandTemplate("{tag}", "1.0.0")).toBe("{tag}");
  });
});

describe("Git and MinGit follow the tag that the source answered", () => {
  it.each([
    ["Git", "Git-2.56.1.2-64-bit.exe"],
    ["MinGit", "MinGit-2.56.1.2-64-bit.zip"],
  ])("%s asks for the windows.2 file and its digest, fail-closed", async (id, file) => {
    const d = devtools.rows[id]!.download;
    expect(d["urlTemplate"]).toContain("{tag}");
    expect(d["urlTemplate"]).not.toMatch(/\.windows\.\d/);
    const seen: string[] = [];
    const tagUrl =
      "https://api.github.com/repos/git-for-windows/git/releases/tags/v2.56.1.windows.2";
    const got = await vendor.resolveDownloadDigest(d, "2.56.1", {
      tag: "v2.56.1.windows.2",
      fetchImpl: net({ [tagUrl]: release(file, H("c")) }, seen),
    });
    expect(got).toMatchObject({ ok: true, sha256: H("c") });
    expect(got.url).toBe(
      `https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/${file}`,
    );
    expect(seen).toEqual([tagUrl]);
  });

  it("falls back to the row's tagDefault (windows.1) when the source gave no tag", async () => {
    const d = devtools.rows["Git"]!.download;
    expect(d["tagDefault"]).toBe("v{version}.windows.1");
    const got = await vendor.resolveDownloadDigest(d, "2.50.0", {
      fetchImpl: net({
        "https://api.github.com/repos/git-for-windows/git/releases/tags/v2.50.0.windows.1": release(
          "Git-2.50.0-64-bit.exe",
          H("d"),
        ),
      }),
    });
    expect(got).toMatchObject({ ok: true, sha256: H("d") });
  });

  it("refuses a digest that is not published for that tag (no guess at another revision)", async () => {
    const d = devtools.rows["MinGit"]!.download;
    const got = await vendor.resolveDownloadDigest(d, "2.56.1", {
      tag: "v2.56.1.windows.2",
      fetchImpl: net({
        "https://api.github.com/repos/git-for-windows/git/releases/tags/v2.56.1.windows.1": release(
          "MinGit-2.56.1-64-bit.zip",
          H("e"),
        ),
      }),
    });
    expect(got.ok).toBe(false);
  });

  it("refuses a tag that is not a plain tag", async () => {
    const d = devtools.rows["Git"]!.download;
    const got = await vendor.resolveDownloadDigest(d, "2.56.1", {
      tag: "v2/../../x",
      fetchImpl: net({}),
    });
    expect(got.ok).toBe(false);
  });

  it("accepts a tagDefault template and refuses a tagDefault that is not a plain tag template", () => {
    const doc = (tagDefault: unknown) => ({
      version: 1,
      rows: {
        Git: {
          ...devtools.rows["Git"],
          download: { ...devtools.rows["Git"]!.download, tagDefault },
        },
      },
    });
    expect(vendor.validateToolSourceFile(doc("v{version}.windows.1"), "t.json").errors).toEqual([]);
    expect(vendor.validateToolSourceFile(doc("../{version}"), "t.json").errors.join()).toContain(
      "tagDefault",
    );
    expect(vendor.validateToolSourceFile(doc(7), "t.json").errors.join()).toContain("tagDefault");
  });
});
