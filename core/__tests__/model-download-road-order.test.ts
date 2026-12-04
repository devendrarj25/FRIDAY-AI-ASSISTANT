/**
 * The road order of a pinned model: the official source, ModelScope, hf-mirror (hash-pinned only), and the FRIDAY
 * release copy last. A fake fetch stands in for every host (no network, no clock): the official source is down, the
 * mirror serves the pinned bytes, and a wrong byte from the mirror is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs");

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const REPO = "test/pinned-mirror";
const FILES: Record<string, string> = { "config.json": "{}", "model.bin": "0123456789" };
const PIN = {
  revision: "d".repeat(40),
  files: Object.fromEntries(
    Object.entries(FILES).map(([name, text]) => [name, { sha256: sha(text), bytes: text.length }]),
  ),
};
const pinForRepo = (name: string) => (name === REPO ? PIN : null);
const hf = { kind: "hf-repo", repo: REPO, label: "Hugging Face" };

describe("orderRoads and withHfMirrorRoad", () => {
  it("puts a local build first, official and other sources next, ModelScope, hf-mirror, the release last", () => {
    const list = [
      { kind: "friday-release", repo: REPO },
      { kind: "hf-repo", repo: REPO },
      { kind: "url-set", repo: REPO },
      { kind: "hf-repo", repo: REPO, mirror: "https://hf-mirror.com" },
      { kind: "local-bundle", repo: REPO },
      { kind: "url", url: "https://example.com/x" },
    ];
    expect(
      download
        .orderRoads(list)
        .map((s: { kind: string; mirror?: string }) => (s.mirror ? "mirror" : s.kind)),
    ).toEqual(["local-bundle", "hf-repo", "url", "url-set", "mirror", "friday-release"]);
  });

  it("keeps the order of equal ranks, and does not touch the input list", () => {
    const list = [{ kind: "ollama" }, { kind: "hf-gguf" }, { kind: "url" }];
    const before = JSON.stringify(list);
    expect(download.orderRoads(list)).toEqual(list);
    expect(JSON.stringify(list)).toBe(before);
  });

  it("adds one mirror road per pinned repository, never for an unpinned one, off with FRIDAY_HF_MIRROR=0", () => {
    const withMirror = download.withHfMirrorRoad(
      [hf, hf, { kind: "hf-repo", repo: "x/unpinned" }],
      {
        pinForRepo,
      },
    );
    const mirrors = withMirror.filter((s: { mirror?: string }) => s.mirror);
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0]).toMatchObject({
      kind: "hf-repo",
      repo: REPO,
      mirror: "https://hf-mirror.com",
    });
    expect(download.withHfMirrorRoad(withMirror, { pinForRepo })).toHaveLength(withMirror.length);
    expect(download.withHfMirrorRoad([hf], { pinForRepo, env: { FRIDAY_HF_MIRROR: "0" } })).toEqual(
      [hf],
    );
  });
});

describe("the mirror road installs a pinned model when the official source is down", () => {
  let dir = "";
  let urls: string[] = [];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-road-order-"));
    urls = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const fakeNetwork = (mirrorBytes: Record<string, string>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: { method?: string } = {}) => {
        const url = String(input);
        urls.push(url);
        if (!url.startsWith("https://hf-mirror.com/")) return new Response(null, { status: 503 });
        const name = decodeURIComponent(
          url.split("/resolve/")[1]!.split("/").slice(1).join("/").split("?")[0]!,
        );
        const text = mirrorBytes[name];
        return text === undefined
          ? new Response(null, { status: 404 })
          : new Response(init.method === "HEAD" ? null : text, {
              status: 200,
              headers: { "content-length": String(Buffer.byteLength(text)) },
            });
      }),
    );
  const run = () =>
    download.downloadModel(
      { modelId: "friday-test", dir, persist: false, sources: [hf] },
      undefined,
      undefined,
      {
        localBundles: [],
        pinForRepo,
        env: {},
        hub: { engineMode: () => "own", isBroken: () => false },
        fridayModels: null,
      },
    );

  it("serves the pinned files from hf-mirror, held to the pinned SHA-256, with no listing from the mirror", async () => {
    fakeNetwork(FILES);
    const result = await run();
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.via).toBe("hf-repo");
    expect(result.attempts[0].source).toBe("Hugging Face");
    for (const [name, text] of Object.entries(FILES))
      expect(fs.readFileSync(path.join(dir, "friday-test", name), "utf8")).toBe(text);
    expect(
      urls.some((u) => u.startsWith("https://hf-mirror.com/test/pinned-mirror/resolve/")),
    ).toBe(true);
    expect(urls.some((u) => u.startsWith("https://hf-mirror.com/api/"))).toBe(false);
    // the official source was asked first
    expect(urls[0]).toMatch(/^https:\/\/huggingface\.co\//);
  });

  it("refuses a mirror byte that differs from the pin (same length, other content), and keeps nothing", async () => {
    fakeNetwork({ ...FILES, "model.bin": "XXXXXXXXXX" });
    const result = await run();
    expect(result.ok).toBe(false);
    expect(fs.existsSync(path.join(dir, "friday-test", "model.bin"))).toBe(false);
  });
});
