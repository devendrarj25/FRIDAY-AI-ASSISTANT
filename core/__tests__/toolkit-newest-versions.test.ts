/**
 * One owner rule for every toolkit item: resolve the newest stable from its official source, detect what the PC has
 * (a real version), reuse when current, update when older, record the measured result once per run. These tests answer
 * every network, PC and resolver question with an injected stub, and never depend on today's date.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const ledgerApi = require_(path.join(root, "scripts/setup-ledger.cjs"));
const inventory = require_(path.join(root, "electron/install-inventory.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

describe("one shared version comparator", () => {
  const cases: [string, string, boolean][] = [
    ["v15.1.0", "14.1.0", true],
    ["1.10", "1.9", true],
    ["1.7.1", "1.7.1", false],
    ["", "1.0", false],
    ["3.4.13-1", "3.4.13", false],
    ["3.4.14", "3.4.13-1", true],
    ["2.56.0.windows.4", "2.56.0.windows.3", true],
    ["3.0.0-rc2", "3.0.0", false],
    ["3.0.0", "3.0.0-rc1", true],
    ["3.0.0-rc2", "3.0.0-rc1", true],
    ["9.0.2-full_build-www.gyan.dev", "9.0.1", true],
  ];
  it("knows a pre-release is older than its release", () => {
    for (const [latest, have, want] of cases)
      expect(vendor.isNewerVersion(latest, have), `${latest} vs ${have}`).toBe(want);
  });
  it("is the comparator of the toolkit plan, the setup ledger and the install inventory", () => {
    for (const [latest, have, want] of cases) {
      expect(toolkit.newer(latest, have), `plan ${latest} vs ${have}`).toBe(want);
      expect(inventory.newer(latest, have), `inventory ${latest} vs ${have}`).toBe(want);
    }
    expect(ledgerApi.actionFor({ installed: true, version: "3.0.0-rc1", newest: "3.0.0" })).toBe(
      "update",
    );
    expect(ledgerApi.actionFor({ installed: true, version: "3.0.0", newest: "3.0.0-rc2" })).toBe(
      "reuse",
    );
  });
});

describe("Playwright browsers are measured against the package", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" };
  const dirs = (names: string[]) => (dir: string) => {
    if (/ms-playwright$/.test(dir)) return names;
    throw new Error("no cache");
  };
  const base = { env, platform: "win32", home: "C:\\Users\\o" };
  it("reports the package version, so it compares with PyPI's newest", async () => {
    const out = await toolchain.detectPlaywrightBrowsers({
      ...base,
      readdir: dirs(["chromium-1200", "ffmpeg-1011"]),
      pipVersions: async () => new Map([["playwright", "1.58.0"]]),
      wantedRevision: async () => "1200",
    });
    expect(out).toMatchObject({ installed: true, version: "1.58.0" });
    expect(toolkit.newer("1.59.0", out.version)).toBe(true);
    expect(toolkit.newer("1.58.0", out.version)).toBe(false);
  });
  it("sorts revisions as numbers: chromium-999 is older than chromium-1200", async () => {
    const out = await toolchain.detectPlaywrightBrowsers({
      ...base,
      readdir: dirs(["chromium-999", "chromium-1200"]),
      pipVersions: async () => new Map([["playwright", "1.58.0"]]),
      wantedRevision: async () => "",
    });
    expect(out.path).toMatch(/chromium-1200$/);
  });
  it("is Missing when the package expects a revision the cache does not hold, or has no package", async () => {
    const stale = await toolchain.detectPlaywrightBrowsers({
      ...base,
      readdir: dirs(["chromium-1100"]),
      pipVersions: async () => new Map([["playwright", "1.58.0"]]),
      wantedRevision: async () => "1200",
    });
    expect(stale).toMatchObject({ installed: false, status: "Missing" });
    const none = await toolchain.detectPlaywrightBrowsers({
      ...base,
      readdir: dirs(["chromium-1200"]),
      pipVersions: async () => new Map(),
    });
    expect(none.installed).toBe(false);
  });
});

describe("WSL 2 has an official newest source and an update command", () => {
  it("reads github.com/microsoft/WSL and updates with `wsl --update`", async () => {
    const tool = toolchain.toolById("WSL 2");
    expect(tool.latest).toEqual({ kind: "github", ref: "microsoft/WSL" });
    const row = manifest.prefetch.find((entry: { id: string }) => entry.id === "WSL 2");
    expect(row.probe.args).toEqual(["--version"]);
    if (process.platform !== "win32") return;
    expect(await tool.customCommand("update")).toEqual(["wsl", ["--update"]]);
    expect(await tool.customCommand("install")).toEqual([
      "wsl",
      ["--install", "--no-distribution"],
    ]);
  });
});

describe("an entry with only a tool-sources row is resolved from that row", () => {
  it("falls back to the catalog id, and an inline source still wins", () => {
    for (const id of ["FFmpeg", "SQLite", "Ruby", "PHP", ".NET SDK"])
      expect(toolkit.specOfEntry({ id }), id).toBe(id);
    expect(toolkit.specOfEntry({ id: "Whatever", catalog: "FFmpeg" })).toBe("FFmpeg");
    expect(toolkit.specOfEntry({ id: "x-tool-without-a-row" })).toBeNull();
    expect(toolkit.specOfEntry({ id: "fd", install: { source: { sources: [] } } })).toMatchObject({
      id: "fd",
    });
  });
});

describe("the Install Manager reads the toolkit record's official source", () => {
  it("answers a row without `latest` from the pin resolver, and keeps one declaration per tool", async () => {
    const resolver = require_(path.join(root, "electron/pin-resolver.cjs"));
    const real = resolver.resolve;
    const asked: unknown[] = [];
    resolver.resolve = async (spec: { id: string }) => {
      asked.push(spec.id);
      return { ok: true, id: spec.id, version: "13.30" };
    };
    try {
      const dirForRows = mkdtempSync(path.join(tmpdir(), "toolkit-ext-"));
      toolchain.syncExtensions(dirForRows);
      rmSync(dirForRows, { recursive: true, force: true });
      const tool = toolchain.toolById("ExifTool");
      expect(tool).toBeTruthy();
      expect(tool.latest).toBeUndefined();
      expect(await toolchain.latestFor(tool, {})).toBe("13.30");
      expect(asked).toEqual(["ExifTool"]);
    } finally {
      resolver.resolve = real;
    }
    const extensions = require_(path.join(root, "config/install-extensions.json"));
    const inline = new Set(
      [...manifest.prefetch, ...manifest.onDemand]
        .filter((row: { install?: { source?: unknown } }) => row.install?.source)
        .map((row: { id: string; catalog?: string }) => row.catalog || row.id),
    );
    for (const entry of extensions.tools)
      if (inline.has(entry.id)) expect(entry.latest, entry.id).toBeUndefined();
  });
});

describe("the toolkit run records what it measured and checks once per run id", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "toolkit-newest-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const ids = () => manifest.prefetch.map((row: { id: string }) => row.id) as string[];
  const env = { CI: "", GITHUB_ACTIONS: "", FRIDAY_RUN_ID: "setup-run00007" };

  function stub(options: { missing?: string; newest?: string } = {}) {
    const calls = { latest: [] as string[], winget: 0, detect: 0 };
    let installed = false;
    return {
      calls,
      detectTools: async (opts: { only?: string[] }) => {
        calls.detect += 1;
        return {
          tools: ids()
            .filter((id) => !opts.only || opts.only.includes(id))
            .map((id) =>
              id === options.missing && !installed
                ? { id, installed: false }
                : {
                    id,
                    installed: true,
                    version:
                      id === options.missing ? "15.1.1" : id === ".NET SDK" ? "10.0.100" : "1.0.0",
                    path: id === options.missing ? "C:\\tools\\rg\\rg.exe" : "",
                  },
            ),
        };
      },
      wingetUpgrades: async () => {
        calls.winget += 1;
        return {};
      },
      toolById: (id: string) => ({ id, winget: `Vendor.${id.replace(/\W+/g, "")}` }),
      latestFor: async (tool: { id: string }) => {
        calls.latest.push(tool.id);
        return options.newest ?? null;
      },
      runJob: async (_job: unknown, emit: (e: unknown) => void) => {
        installed = true;
        emit({ progress: 100 });
        return { ok: true };
      },
    };
  }
  const run = (toolchainStub: ReturnType<typeof stub>, extra: Record<string, unknown> = {}) =>
    toolkit.prefetchToolkit(dir, {
      platform: "win32",
      env,
      toolchain: toolchainStub,
      ledger: toolkit.memoryLedger(),
      log: () => {},
      progressLine: () => "",
      ...extra,
    });

  it("records the version and path measured after an install, not the scan before it", async () => {
    await run(stub({ missing: "ripgrep" }));
    const item = ledgerApi.readLedger({ root: dir }).items["tool:ripgrep"];
    expect(item).toMatchObject({ state: "verified", version: "15.1.1", action: "install" });
    const entry = ledgerApi.readInventory({ root: dir }).entries["tool:ripgrep"];
    expect(entry).toMatchObject({ version: "15.1.1" });
    expect(entry.path).toContain("rg.exe");
  });

  it("writes no newest and no checkedAt for a check that never ran", async () => {
    await run(stub({ missing: "ripgrep" }), {
      env: { ...env, FRIDAY_PREFETCH_TOOLKIT_UPDATE: "0" },
    });
    const item = ledgerApi.readLedger({ root: dir }).items["tool:jq (JSON)"];
    expect(item).toMatchObject({ state: "verified", newest: "", checkedAt: "" });
    expect(ledgerApi.checkedThisRun("tool:jq (JSON)", "setup-run00007", { root: dir })).toBeNull();
  });

  it("asks each source and winget once per run id, across processes", async () => {
    const first = stub({ newest: "1.0.0" });
    await run(first);
    expect(first.calls.winget).toBe(1);
    expect(first.calls.latest.length).toBeGreaterThan(5);
    const second = stub({ newest: "1.0.0" });
    await run(second);
    expect(second.calls.latest).toEqual([]);
    expect(second.calls.winget).toBe(0);
    const other = stub({ newest: "1.0.0" });
    await run(other, { env: { ...env, FRIDAY_RUN_ID: "setup-run00008" } });
    expect(other.calls.latest.length).toBeGreaterThan(5);
  });
});

describe("the resolver's own download continues an interrupted file", () => {
  const pin = require_(path.join(root, "electron/pin-resolver.cjs"));
  const crypto = require_("node:crypto");
  const fs = require_("node:fs");
  const URL_OK = "https://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip";
  const BYTES = Buffer.from("0123456789".repeat(40));
  const sha = crypto.createHash("sha256").update(BYTES).digest("hex");
  const resolved = {
    id: "Tool",
    ok: true,
    version: "1.0.0",
    url: URL_OK,
    sha256: sha,
    digestSource: "official",
    size: BYTES.length,
  };
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "pin-resume-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const response = (status: number, body: Buffer, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (n: string) =>
        ({ "content-length": String(body.length), ...headers })[n.toLowerCase()] ?? null,
    },
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () =>
            sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(body) }),
        };
      },
    },
  });

  it("keeps the partial after a failure and asks only for the rest with a Range header", async () => {
    const dest = path.join(dir, "tool.zip");
    const half = BYTES.length / 2;
    const seen: Record<string, string>[] = [];
    // First try: half the bytes arrive, then the connection drops.
    const broken = async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return {
        ok: true,
        status: 200,
        headers: {
          get: (n: string) => (n.toLowerCase() === "content-length" ? String(BYTES.length) : null),
        },
        body: {
          getReader: () => {
            let step = 0;
            return {
              read: async () => {
                step += 1;
                if (step === 1)
                  return { done: false, value: new Uint8Array(BYTES.subarray(0, half)) };
                throw new Error("connection reset");
              },
            };
          },
        },
      };
    };
    const first = await pin.download(resolved, { dest, root: dir, fetchImpl: broken });
    expect(first.ok).toBe(false);
    expect(fs.existsSync(dest)).toBe(false);
    const parts = fs.readdirSync(dir).filter((name: string) => name.endsWith(".part"));
    expect(parts).toHaveLength(1);
    expect(fs.statSync(path.join(dir, parts[0])).size).toBe(half);
    // Second try: the server honours the range.
    const rest = async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return response(206, BYTES.subarray(half), {
        "content-range": `bytes ${half}-${BYTES.length - 1}/${BYTES.length}`,
      });
    };
    const second = await pin.download(resolved, { dest, root: dir, fetchImpl: rest });
    expect(second.ok).toBe(true);
    expect(seen[0]?.["range"]).toBeUndefined();
    expect(seen[1]?.["range"]).toBe(`bytes=${half}-`);
    expect(fs.readFileSync(dest).equals(BYTES)).toBe(true);
    expect(second.sha256).toBe(sha);
    expect(fs.readdirSync(dir).filter((name: string) => name.endsWith(".part"))).toEqual([]);
  });

  it("starts over when the server ignores the range, and still verifies the digest", async () => {
    const dest = path.join(dir, "tool.zip");
    const partName = `.pin-${crypto.createHash("sha1").update(URL_OK).digest("hex").slice(0, 16)}.part`;
    fs.writeFileSync(path.join(dir, partName), BYTES.subarray(0, 100));
    const whole = async () => response(200, BYTES);
    const got = await pin.download(resolved, { dest, root: dir, fetchImpl: whole });
    expect(got.ok).toBe(true);
    expect(fs.readFileSync(dest).equals(BYTES)).toBe(true);
  });

  it("a continued file with the wrong digest is refused and leaves no partial", async () => {
    const dest = path.join(dir, "tool.zip");
    const partName = `.pin-${crypto.createHash("sha1").update(URL_OK).digest("hex").slice(0, 16)}.part`;
    fs.writeFileSync(path.join(dir, partName), Buffer.from("X".repeat(100)));
    const rest = async () =>
      response(206, BYTES.subarray(100), {
        "content-range": `bytes 100-${BYTES.length - 1}/${BYTES.length}`,
      });
    const got = await pin.download(resolved, { dest, root: dir, fetchImpl: rest });
    expect(got.ok).toBe(false);
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.readdirSync(dir).filter((name: string) => name.endsWith(".part"))).toEqual([]);
  });
});
