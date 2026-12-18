/**
 * Speed of every download path: wheels fetched through the parallel pool (fine-tune kits and the pip fallback), the
 * write-behind read loop of the download engine, quick first retries, the Ollama answer wait, npm's first retry, a lone
 * download never paced for its own lag, and the parallel curl ranges of a PC without Node.js. Injected clocks, streams
 * and fake children: no network, no date, no Windows.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), "utf8");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-speed-"));
  dirs.push(dir);
  return dir;
};

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

describe("large wheels of a lock go through the parallel pool", () => {
  const ff = require_("../../scripts/fetch-file.cjs") as {
    lockEntries: (t: string) => Array<{ name: string; version: string; hashes: string[] }>;
    wheelLinks: (
      html: string,
      page: string,
      hashes: string[],
    ) => Array<{ url: string; sha256: string }>;
  };

  it("reads the pinned entries of a hash lock with every hash", () => {
    const text = `torch==2.9.0+cu128 \\\n    --hash=sha256:${HASH_A} \\\n    --hash=sha256:${HASH_B}\nnumpy==2.3.0 \\\n    --hash=sha256:${"c".repeat(64)}\n`;
    const entries = ff.lockEntries(text);
    expect(entries.map((e) => e.name)).toEqual(["torch", "numpy"]);
    expect(entries[0]?.version).toBe("2.9.0+cu128");
    expect(entries[0]?.hashes).toEqual([HASH_A, HASH_B]);
  });

  it("finds the wheel of an index page by its SHA-256, https only, and ignores the others", () => {
    const html = `<a href="../../torch-2.9.0-cp312-win_amd64.whl#sha256=${HASH_A}">a</a>
      <a href="https://x.test/other.whl#sha256=${"d".repeat(64)}">b</a>
      <a href="http://insecure.test/t.whl#sha256=${HASH_B}">c</a>`;
    const found = ff.wheelLinks(html, "https://download.pytorch.org/whl/cu128/torch/", [
      HASH_A,
      HASH_B,
    ]);
    expect(found).toEqual([
      { url: "https://download.pytorch.org/whl/torch-2.9.0-cp312-win_amd64.whl", sha256: HASH_A },
    ]);
  });

  it("fetches ahead, installs from the folder with the lock's hashes, and never fails the run", () => {
    const training = require_("../../scripts/setup-training.cjs") as {
      preloadLargeWheels: (ctx: Record<string, unknown>) => number;
    };
    const calls: string[][] = [];
    const logs: string[] = [];
    const files = new Map<string, string>();
    const base = {
      uv: "uv",
      platform: "win32",
      probeTags: () => ({ stdout: "cp314 win_amd64 0\n" }),
      env: {
        name: "kit",
        python: "3.14",
        indexUrl: ["https://download.pytorch.org/whl/cu128"],
        extraIndexUrls: [],
      },
      dir: "/env",
      lockFile: "/lock.txt",
      python: "/env/python",
      root: "/friday",
      uvEnv: {},
      log: (m: string) => logs.push(m),
      exists: (f: string) => files.has(f),
      readFile: (f: string) => files.get(f) || "",
    };
    const ok = training.preloadLargeWheels({
      ...base,
      exec: (_label: string, args: string[]) => {
        calls.push(args);
        if (args.includes("--lock-wheels"))
          files.set(
            path.join("/friday", "cache", "wheels", "kit", "prefetched.txt"),
            `torch==1 --hash=sha256:${HASH_A}\n`,
          );
        return { status: 0 };
      },
    });
    expect(ok).toBe(1);
    expect(calls[0]).toContain("--lock-wheels");
    expect(calls[0]).toContain("https://download.pytorch.org/whl/cu128");
    // The tag comes from the env's own interpreter: the lock's hash set alone would pick the first (cp310) wheel.
    const firstCall = calls[0] ?? [];
    expect(
      firstCall.slice(firstCall.indexOf("--python-tag"), firstCall.indexOf("--python-tag") + 4),
    ).toEqual(["--python-tag", "cp314", "--platform-tag", "win_amd64"]);
    expect(calls[0]).not.toContain("--free-threaded");
    for (const flag of ["--no-index", "--find-links", "--require-hashes", "--no-deps"])
      expect(calls[1]).toContain(flag);
    // A fetch that fails is a note and uv downloads the wheels itself.
    const failed = training.preloadLargeWheels({ ...base, exec: () => ({ status: 1 }) });
    expect(failed).toBe(0);
    expect(logs.join("\n")).toContain("uv downloads them one by one");
  });

  it("a free-threaded interpreter passes --free-threaded; an unknown tag fetches nothing ahead", () => {
    const training = require_("../../scripts/setup-training.cjs") as {
      preloadLargeWheels: (ctx: Record<string, unknown>) => number;
      interpreterTags: (
        python: string,
        o: Record<string, unknown>,
      ) => { python: string; platform: string; freeThreaded: boolean } | null;
    };
    expect(
      training.interpreterTags("/x", { probe: () => ({ stdout: "cp314 win_amd64 1" }) }),
    ).toEqual({ python: "cp314", platform: "win_amd64", freeThreaded: true });
    // The interpreter cannot run: the manifest's minor and the PC's platform answer.
    expect(
      training.interpreterTags("/x", {
        env: { python: "3.13" },
        platform: "win32",
        probe: () => {
          throw new Error("no interpreter");
        },
      })?.python,
    ).toBe("cp313");
    expect(
      training.interpreterTags("/x", { env: {}, platform: "win32", probe: () => ({ stdout: "" }) }),
    ).toBeNull();
    const calls: string[][] = [];
    const logs: string[] = [];
    const none = training.preloadLargeWheels({
      uv: "uv",
      env: { name: "kit", indexUrl: ["https://download.pytorch.org/whl/cu128"] },
      dir: "/env",
      lockFile: "/lock.txt",
      python: "/env/python",
      root: "/friday",
      uvEnv: {},
      platform: "win32",
      probeTags: () => ({ stdout: "" }),
      log: (m: string) => logs.push(m),
      exists: () => false,
      readFile: () => "",
      exec: (_l: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      },
    });
    expect(none).toBe(0);
    expect(calls).toEqual([]);
    expect(logs.join("\n")).toContain("wheel tag is not known");
  });

  it("gives uv a long request time and leaves uv's own parallel downloads alone unless the owner set a number", () => {
    const { uvRunEnv } = require_("../../scripts/setup-training.cjs") as {
      uvRunEnv: (root: string, env: Record<string, string>) => Record<string, string>;
    };
    expect(Number(uvRunEnv("/r", {})["UV_HTTP_TIMEOUT"])).toBeGreaterThanOrEqual(120);
    expect(uvRunEnv("/r", { UV_HTTP_TIMEOUT: "600" })["UV_HTTP_TIMEOUT"]).toBe("600");
    expect(uvRunEnv("/r", {})["UV_CONCURRENT_DOWNLOADS"]).toBeUndefined();
    expect(uvRunEnv("/r", { UV_CONCURRENT_DOWNLOADS: "64" })["UV_CONCURRENT_DOWNLOADS"]).toBe("64");
  });
});

describe("the pip fallback fetches the pinned wheels in parallel first", () => {
  it("turns a resolved pip report into download rows (https wheels with a SHA-256 only)", () => {
    const tables = require_("../../electron/engine-install.cjs") as {
      wheelRowsFromReport: (
        r: unknown,
        d: string,
      ) => Array<{ url: string; out: string; sha256: string; label: string }>;
    };
    const report = {
      install: [
        {
          download_info: {
            url: "https://files.pythonhosted.org/p/numpy-2.3.0-cp312-win_amd64.whl",
            archive_info: { hashes: { sha256: HASH_A } },
          },
        },
        {
          download_info: {
            url: "http://insecure.test/x.whl",
            archive_info: { hashes: { sha256: HASH_A } },
          },
        },
        {
          download_info: {
            url: "https://x.test/src.tar.gz",
            archive_info: { hashes: { sha256: HASH_A } },
          },
        },
        { download_info: { url: "https://x.test/nohash.whl", archive_info: {} } },
      ],
    };
    const rows = tables.wheelRowsFromReport(report, "/house");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.label).toBe("numpy-2.3.0-cp312-win_amd64.whl");
    expect(rows[0]?.out).toBe(path.join("/house", rows[0]?.label ?? ""));
  });

  it("puts the parallel fetch before pip's methods and the fresh-cache method after the official ones", () => {
    const source = read("scripts", "setup-python.cjs");
    expect(source.indexOf("prefetchWheelhouse(report, tables, dir)")).toBeGreaterThan(-1);
    expect(source.indexOf("prefetchWheelhouse(report, tables, dir)")).toBeLessThan(
      source.lastIndexOf("for (const method of methods)"),
    );
    expect(source).toContain('"--no-index",\n        "--find-links"');
    const fresh = source.indexOf('label: "PyPI with a fresh download cache"');
    expect(fresh).toBeGreaterThan(
      source.indexOf('label: "PyPI with extra retries and a longer timeout"'),
    );
  });
});

describe("the download engine's read loop", () => {
  const md = require_("../../electron/model-download.cjs") as {
    pipeReader: (...a: unknown[]) => Promise<number>;
  };
  const chunkOf = (n: number, fill: number) => new Uint8Array(n).fill(fill);

  it("gathers 16 KB pieces into ~1 MB writes, writes at the right offsets, and counts every byte", async () => {
    const pieces = Array.from({ length: 200 }, (_, i) => chunkOf(16384, i % 251));
    let at = 0;
    const reader = {
      read: async () =>
        at < pieces.length ? { done: false, value: pieces[at++] } : { done: true },
      cancel: async () => {},
    };
    const writes: Array<{ at: number; length: number }> = [];
    const handle = {
      write: async (b: Buffer, _o: number, len: number, pos: number) =>
        void writes.push({ at: pos, length: len }),
    };
    let counted = 0;
    const taken = await md.pipeReader(
      reader,
      handle,
      100,
      { add: (n: number) => (counted += n) },
      undefined,
      undefined,
      Infinity,
      null,
      60_000,
    );
    expect(taken).toBe(200 * 16384);
    expect(counted).toBe(taken);
    expect(writes.length).toBeLessThanOrEqual(5);
    let expectAt = 100;
    for (const w of writes) {
      expect(w.at).toBe(expectAt);
      expectAt += w.length;
    }
    expect(expectAt - 100).toBe(taken);
  });

  it("keeps what it had received when the connection stalls, and reports the stall", async () => {
    let n = 0;
    const reader = {
      read: () =>
        n++ < 3 ? Promise.resolve({ done: false, value: chunkOf(1000, 1) }) : new Promise(() => {}),
      cancel: async () => {},
    };
    let written = 0;
    const handle = { write: async (_b: Buffer, _o: number, len: number) => void (written += len) };
    await expect(
      md.pipeReader(reader, handle, 0, { add: () => {} }, undefined, undefined, Infinity, null, 30),
    ).rejects.toMatchObject({ code: "STALL" });
    expect(written).toBe(3000);
  });

  it("flushes the file to the disk beside the hash, not before it", () => {
    const source = read("electron", "model-download.cjs");
    expect(source).toContain("Promise.all([hashOf(part), flushing])");
    expect(source).not.toMatch(/\(deps\.fsync \|\| fsyncFile\)\(part, io\)/);
  });
});

describe("waits that were flat are short at first", () => {
  it("answers at once when Ollama is up a moment after the start, and gives up at the total", async () => {
    const prefetch = require_("../../scripts/prefetch-models.cjs") as {
      waitUntilUp: (probe: () => Promise<unknown>, o: Record<string, unknown>) => Promise<unknown>;
    };
    const slept: number[] = [];
    let asks = 0;
    const got = await prefetch.waitUntilUp(async () => (++asks === 3 ? "up" : null), {
      totalMs: 60_000,
      capMs: 2000,
      sleep: async (ms: number) => void slept.push(ms),
    });
    expect(got).toBe("up");
    expect(slept).toEqual([200, 300]);
    slept.length = 0;
    const none = await prefetch.waitUntilUp(async () => null, {
      totalMs: 10_000,
      capMs: 2000,
      sleep: async (ms: number) => void slept.push(ms),
    });
    expect(none).toBeNull();
    expect(slept.reduce((a, b) => a + b, 0)).toBe(10_000);
    expect(Math.max(...slept)).toBeLessThanOrEqual(2000);
  });

  it("makes npm's first retry after 1 s instead of 10 s, and keeps an owner's value", () => {
    const { npmFetchEnv } = require_("../../scripts/build-pipeline.cjs") as {
      npmFetchEnv: (e: Record<string, string>) => Record<string, string>;
    };
    expect(npmFetchEnv({})["npm_config_fetch_retry_mintimeout"]).toBe("1000");
    expect(
      npmFetchEnv({ NPM_CONFIG_FETCH_RETRY_MINTIMEOUT: "5000" })[
        "npm_config_fetch_retry_mintimeout"
      ],
    ).toBeUndefined();
  });

  it("does not look up the Electron checksum over the network when the package pins it", () => {
    const source = read("scripts", "ensure-electron.cjs");
    expect(source).toContain("deps.sha256 || pinnedSha256(version) || null");
  });

  it("the GitHub release lookup never sleeps: the API is asked once and a refusal goes straight to the github.com pages", () => {
    const ps1 = read("scripts", "setup-windows.ps1");
    const lookup = ps1.slice(
      ps1.indexOf("function Get-GitHubLatestRelease("),
      ps1.indexOf("# A checksum a vendor publishes at a URL"),
    );
    expect(lookup).toContain("Get-GitHubLatestReleaseFromPages $Repository");
    expect(lookup).not.toContain("Start-Sleep");
  });
});

describe("setup-windows.ps1 on a PC without Node.js", () => {
  const ps1 = read("scripts", "setup-windows.ps1");
  it("tries parallel curl ranges before the single curl stream, stays ASCII with CRLF", () => {
    const receive = ps1.slice(ps1.indexOf("function Receive-FromSource"));
    expect(receive.indexOf("Invoke-CurlRangeDownload")).toBeGreaterThan(
      receive.indexOf("Invoke-NodeDownload"),
    );
    expect(receive.indexOf("Invoke-CurlRangeDownload")).toBeLessThan(
      receive.indexOf("Start-Process -FilePath 'curl.exe' -ArgumentList $curlArgs"),
    );
    const body = ps1.slice(
      ps1.indexOf("function Invoke-CurlRangeDownload"),
      ps1.indexOf("function Receive-FromSource"),
    );
    expect(body).toContain("'--range'");
    expect(body).toContain("CursorVisible = $true");
    expect(body).toContain("-lt 33554432");
    // the file is complete only when the sizes add up; the pieces are removed once it is joined
    expect(body).toContain("Remove-Item -LiteralPath $part.Piece");
    expect(body).toContain("$total -ne $length");
    // a stalled or dropped line keeps its pieces (with the url and size they belong to) and the next call asks only for the
    // missing end of each piece, up to three rounds in one call
    expect(body).toContain('$meta = "$Target.pieces.json"');
    expect(body).toContain("$round -le 3");
    expect(body).toContain("$part.From + $have");
    expect(body).toContain("[IO.FileMode]::Append");
    const finallyBlock = body.slice(body.lastIndexOf("} finally {"));
    expect(finallyBlock).not.toContain("Remove-Item -LiteralPath $part.Piece");
    // a piece nobody continued for two weeks is cleaned next to the .part files
    const official = ps1.slice(ps1.indexOf("function Invoke-OfficialDownload"));
    expect(official.slice(0, 1500)).toContain("'*.piece*'");
    expect(/^[\x00-\x7f]*$/.test(ps1)).toBe(true);
    expect(ps1.includes("\r\n")).toBe(true);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});

describe("a lone download is never paced", () => {
  it("setup scripts never set a bulk pacer", () => {
    for (const file of [
      "scripts/fetch-file.cjs",
      "scripts/setup-python.cjs",
      "scripts/ensure-electron.cjs",
      "scripts/prefetch-models.cjs",
    ])
      expect(read(...file.split("/")), file).not.toContain("setBulkPacer");
    expect(read("electron", "resource-governor.cjs")).toContain(
      "const busy = interactiveCount() > 0 || framesHeld();",
    );
  });
  void temp;
});
