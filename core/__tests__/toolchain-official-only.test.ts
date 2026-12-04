/**
 * A job marked `officialOnly` (a tool with no pinned hash, or fetchPolicy official-only) is fetched from the vendor's
 * own address only: never from a mirror or FRIDAY's release copy, even when the official source fails. Pinned
 * downloads that carry a sha256 never name a branch that can move (`resolve/main`, `resolve/master`, `latest`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const undici = require_("undici");
const manifest = JSON.parse(
  readFileSync(path.join(root, "config/toolchain-manifest.json"), "utf8"),
);
const mingit = manifest.packs.find((p: { id: string }) => p.id === "mingit");

const realUndici = undici.fetch;
const realFetch = globalThis.fetch;
let tmp = "";
let requested: string[] = [];

beforeAll(() => {
  undici.fetch = async (url: string, init?: unknown) => {
    if (String(url).startsWith("https://api.github.com/")) throw new Error("network down");
    return globalThis.fetch(url, init as RequestInit);
  };
  globalThis.fetch = (async (url: string) => {
    requested.push(String(url));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  tmp = mkdtempSync(path.join(tmpdir(), "friday-official-only-"));
});
afterAll(() => {
  undici.fetch = realUndici;
  globalThis.fetch = realFetch;
  rmSync(tmp, { recursive: true, force: true });
});

async function run(officialOnly: boolean) {
  requested = [];
  vendor.clearFeedCache();
  const events: { line?: string; error?: string }[] = [];
  const result = await toolchain.runJob(
    { id: "MinGit", action: "install", root: tmp, ...(officialOnly ? { officialOnly } : {}) },
    (e: { line?: string; error?: string }) => events.push(e),
  );
  return {
    result,
    requested: [...requested],
    text: events.map((e) => e.line || e.error || "").join("\n"),
  };
}

describe("officialOnly jobs", () => {
  it("never touch a mirror or the release copy, even when the official source fails", async () => {
    const out = await run(true);
    expect(out.result.ok).toBe(false);
    expect(out.requested.some((u) => u === mingit.url)).toBe(true);
    for (const mirror of mingit.mirrors) expect(out.requested).not.toContain(mirror);
    expect(out.requested.every((u) => !/npmmirror|devendrarj25/.test(u))).toBe(true);
    expect(out.text).toMatch(/only the official source was tried/);
  }, 120_000);

  it("keep the mirrors for a job that is not marked (the contrast case)", async () => {
    const out = await run(false);
    expect(out.requested.some((u) => mingit.mirrors.includes(u))).toBe(true);
  }, 120_000);
});

describe("pinned downloads", () => {
  const MUTABLE = /\/resolve\/(main|master)\/|\/releases\/latest\/|\/latest\//;
  it("never use a mutable branch or latest for a pack or tool that carries a sha256", () => {
    for (const pack of manifest.packs) {
      for (const url of [pack.url, ...(pack.mirrors || [])]) {
        expect(url, `${pack.id}: ${url}`).not.toMatch(MUTABLE);
      }
    }
    for (const tool of toolchain.TOOLS) {
      if (!tool.sha256 || !tool.installerUrl) continue;
      for (const url of [tool.installerUrl, ...(tool.installerMirrors || [])]) {
        expect(url, `${tool.id}: ${url}`).not.toMatch(MUTABLE);
      }
    }
  });

  it("pins the whisper.cpp ggml weights to one revision on every road", () => {
    const rev = /\/resolve\/[0-9a-f]{40}\/ggml-(base|tiny)\.bin$/;
    for (const id of ["ggml-base", "ggml-tiny"]) {
      const pack = manifest.packs.find((p: { id: string }) => p.id === id);
      for (const url of [pack.url, ...(pack.mirrors || [])]) expect(url).toMatch(rev);
      expect(toolchain.toolById(id).installerUrl).toMatch(rev);
      expect(toolchain.toolById(id).installerUrl).toBe(pack.url);
    }
    const devtools = readFileSync(path.join(root, "config/tool-sources/devtools.json"), "utf8");
    const catalog = readFileSync(path.join(root, "src/lib/friday/catalog.ts"), "utf8");
    for (const text of [devtools, catalog]) {
      expect(text).not.toMatch(/whisper\.cpp\/resolve\/main\//);
      expect(text).toMatch(/whisper\.cpp\/resolve\/[0-9a-f]{40}\/ggml-base\.bin/);
    }
  });
});
