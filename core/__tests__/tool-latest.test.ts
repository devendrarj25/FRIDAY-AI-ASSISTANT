/**
 * Install Manager "latest version": every kind of tool gets an answer from the
 * first source that has one, and a source that is down falls through to the next.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const undici = require_("undici");

const real = undici.fetch;
let routes: Record<string, unknown> = {};
let hits: string[] = [];

const reply = (body: unknown, status = 200, url = "") => ({
  ok: status < 400,
  status,
  url,
  headers: new Headers(),
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

beforeAll(() => {
  undici.fetch = async (url: string) => {
    hits.push(String(url));
    const key = Object.keys(routes).find((k) => String(url).startsWith(k));
    if (!key) throw new Error("network down");
    const value = routes[key];
    return typeof value === "function" ? (value as () => unknown)() : reply(value);
  };
});
afterAll(() => {
  undici.fetch = real;
});
beforeEach(() => {
  routes = {};
  hits = [];
  vendor.clearFeedCache();
});

const tool = (id: string) => toolchain.TOOLS.find((t: { id: string }) => t.id === id);
// latestFor caches per tool id for 30 minutes; a unique id per test keeps them independent.
const fresh = (base: string, suffix: string) => ({ ...tool(base), id: `${base}#${suffix}` });

describe("latest version sources", () => {
  it("npm reads its one official registry and never a third-party mirror", async () => {
    routes = {
      "https://registry.npmjs.org/": { version: "11.6.0" },
      "https://registry.npmmirror.com/": { version: "99.0.0" },
    };
    expect(await toolchain.latestFor(fresh("npm", "a"))).toBe("11.6.0");
    expect(hits.some((url) => url.includes("registry.npmjs.org"))).toBe(true);
    expect(hits.some((url) => url.includes("npmmirror"))).toBe(false);
  });

  it("npm has no answer (not a mirror's older one) while the official registry is down", async () => {
    routes = { "https://registry.npmmirror.com/": { version: "11.6.0" } };
    expect(await toolchain.latestFor(fresh("npm", "a2"))).toBeNull();
    expect(hits.every((url) => !url.includes("npmmirror"))).toBe(true);
  });

  it("GitHub keeps the version through the redirect when the API is rate-limited", async () => {
    routes = {
      "https://api.github.com/": () => reply({ message: "rate limit" }, 403),
      "https://github.com/mudler/LocalAI/releases/latest": () =>
        reply({}, 200, "https://github.com/mudler/LocalAI/releases/tag/v3.4.0"),
    };
    expect(await toolchain.latestFor(fresh("LocalAI", "b"))).toBe("3.4.0");
  });

  it("a tool with only a vendor feed (Go) gets its version from the vendor", async () => {
    routes = { "https://go.dev/dl/": [{ version: "go1.25.2", stable: true, files: [] }] };
    expect(await toolchain.latestFor(tool("Go"))).toBe("1.25.2");
  });

  it("a winget-only tool reads the winget upgrade table, and has none when winget says it is current", async () => {
    const ffmpeg = fresh("FFmpeg", "d");
    expect(ffmpeg.winget).toBeTruthy();
    expect(await toolchain.latestFor(ffmpeg, { wingetTable: { [ffmpeg.winget]: "8.0.1" } })).toBe(
      "8.0.1",
    );
    expect(await toolchain.latestFor(fresh("FFmpeg", "e"), { wingetTable: {} })).toBeNull();
  });

  it("every winget tool has some way to learn its newest version", () => {
    const withoutAny = toolchain.TOOLS.filter(
      (t: { id: string; latest?: unknown; winget?: string }) =>
        !t.latest && !t.winget && !vendor.hasFeed(t.id),
    )
      // An archived row (AutoGPTQ) is never updated again, so it has no newest version to learn.
      .filter(
        (t: { installerUrl?: string; pip?: string; npm?: string; deprecated?: unknown }) =>
          (t.pip || t.npm) && !t.deprecated,
      )
      .map((t: { id: string }) => t.id);
    expect(withoutAny).toEqual([]);
  });

  it("the module reads the network through the app's stack, not bare fetch", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const body = source.slice(
      source.indexOf("async function jsonFrom"),
      source.indexOf("async function latestVersions"),
    );
    expect(body).toContain("fetchCompat");
    expect(body).not.toMatch(/\bawait fetch\(/);
  });
});

describe("the catalogue installs through the pin resolver", () => {
  toolchain.syncExtensions("");
  const readSource = (rel: string) => readFileSync(path.join(root, rel), "utf8");

  it("electron/toolchain.cjs types no versioned release address and no 64-hex digest", () => {
    const text = readSource("electron/toolchain.cjs");
    expect(text.match(/releases\/download\/v?[0-9]/g) ?? []).toEqual([]);
    expect(text.match(/[0-9a-f]{64}/g) ?? []).toEqual([]);
    // The only address typed in a row is Microsoft's Evergreen bootstrapper, which is the newest by design.
    const typed = (text.match(/installerUrl:\s*"https:[^"]*"/g) ?? []).filter(
      (line) => !line.includes("go.microsoft.com/fwlink"),
    );
    expect(typed).toEqual([]);
  });

  it("electron/main.cjs reads no pinned field: the stored resolve is asked through the module accessor", () => {
    const text = readSource("electron/main.cjs");
    expect(text).not.toMatch(/pin\.revision/);
    expect(text).toContain("voicePins.resolvedPin(source.repo)");
  });

  it("every row that names a source names one the resolver can read", () => {
    const rows = vendor.loadToolSources().rows;
    for (const tool of toolchain.TOOLS) {
      if (tool.pinRow) expect(rows[tool.pinRow], tool.id).toBeTruthy();
      if (tool.pinSource) expect(Array.isArray(tool.pinSource.sources), tool.id).toBe(true);
    }
  });

  const asset = (name: string, sha: string) => ({
    name,
    state: "uploaded",
    browser_download_url: `https://github.com/sharkdp/fd/releases/download/v9.1.0/${name}`,
    size: 4242,
    digest: `sha256:${sha}`,
  });
  const fdRelease = {
    tag_name: "v9.1.0",
    draft: false,
    prerelease: false,
    assets: [asset("fd-v9.1.0-x86_64-pc-windows-msvc.zip", "ab".repeat(32))],
  };

  it("a toolkit row (fd) gets the versioned address, the official digest and the program path from the resolver", async () => {
    routes = { "https://api.github.com/repos/sharkdp/fd/releases": [fdRelease] };
    const at = mkdtempSync(path.join(tmpdir(), "friday-latest-"));
    try {
      const road = await toolchain.withResolvedPin(toolchain.toolById("fd"), {
        root: at,
        fetchImpl: undici.fetch,
      });
      expect(road.resolved.version).toBe("9.1.0");
      expect(road.tool.installerUrl).toBe(
        "https://github.com/sharkdp/fd/releases/download/v9.1.0/fd-v9.1.0-x86_64-pc-windows-msvc.zip",
      );
      expect(road.tool.sha256).toBe("ab".repeat(32));
      expect(road.tool.archiveBin).toBe("fd-v9.1.0-x86_64-pc-windows-msvc/fd.exe");
      expect(road.tool.needBytes).toBe(4242);
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  });

  it("a source that gives nothing leaves the row without an invented road", async () => {
    routes = {};
    const at = mkdtempSync(path.join(tmpdir(), "friday-latest-"));
    try {
      const before = toolchain.toolById("fd");
      const road = await toolchain.withResolvedPin(before, { root: at, fetchImpl: undici.fetch });
      expect(road.tool.installerUrl).toBeUndefined();
      expect(road.tool.sha256).toBeUndefined();
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  });

  it("a program path with a * finds the folder the archive made", () => {
    const at = mkdtempSync(path.join(tmpdir(), "friday-bin-"));
    try {
      mkdirSync(path.join(at, "node-v22.30.1-win-x64"), { recursive: true });
      expect(toolchain.concreteBin(at, "node-v*-win-x64/node.exe")).toBe(
        "node-v22.30.1-win-x64/node.exe",
      );
      expect(toolchain.concreteBin(at, "cmd/git.exe")).toBe("cmd/git.exe");
      expect(toolchain.concreteBin(at, "missing-*/x.exe")).toBe("missing-*/x.exe");
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  });
});
