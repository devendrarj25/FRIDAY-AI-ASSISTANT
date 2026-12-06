/**
 * The multi-source fallback of the one downloader (electron/model-download.cjs `fetchWithFallback`): the order of
 * the sources, the stall switch with its note, the 429 reset wait and the connection ladder, a hash or size mismatch
 * moving on, the mirror and proxy rules, the Hugging Face token only to Hugging Face hosts, the resume rules, the
 * rename retry, the IPv4-first retry and the aria2c accelerator hook. Every transfer, clock, timer and sleep is
 * injected: no network and no real waiting.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const md = require_("../../electron/model-download.cjs");

type Source = { url: string; kind: string; host: string };
type Ctx = {
  url: string;
  part: string;
  source: Source;
  signal: AbortSignal;
  connections: number;
  headers: Record<string, string>;
  onBytes: (done: number, total: number) => void;
};

const BODY = Buffer.from("the model bytes, all of them");
const SHA = createHash("sha256").update(BODY).digest("hex");
const OFFICIAL = "https://huggingface.co/org/repo/resolve/abc123/model.gguf";
const SCOPE = "https://modelscope.cn/models/org/repo/resolve/master/model.gguf";
const MIRROR = "https://hf-mirror.com/org/repo/resolve/abc123/model.gguf";
const RELEASE =
  "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/releases/download/models-v1/model.gguf";
const CHAIN = [
  { url: OFFICIAL, kind: "official" },
  { url: SCOPE, kind: "mirror" },
  { url: MIRROR, kind: "mirror" },
  { url: RELEASE, kind: "release" },
];

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-fallback-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Injected clock, timers and sleep; `tick()` runs the stall watchdog once. */
function rig() {
  const state = { t: 1_000_000, tick: (() => {}) as () => void, sleeps: [] as number[] };
  return {
    state,
    deps: {
      now: () => state.t,
      sleep: async (ms: number) => void state.sleeps.push(ms),
      timers: {
        set: (fn: () => void) => {
          state.tick = fn;
          return 1;
        },
        clear: () => {},
      },
      head: () => ({ ok: true, size: BODY.length, etag: '"e1"', lastModified: "" }),
      assertRoom: () => ({ ok: true }),
      fsync: () => {},
    },
  };
}

const write = (ctx: Ctx, body: Buffer = BODY) => {
  writeFileSync(ctx.part, body);
  ctx.onBytes(body.length, body.length);
};
const fail = (message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), extra);

describe("fetchWithFallback: the chain", () => {
  it("tries the sources in order and keeps the first one that delivers checked bytes", async () => {
    const dir = temp();
    const { deps } = rig();
    const asked: string[] = [];
    const result = await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, bytes: BODY.length, destDir: dir },
      {
        ...deps,
        transfer: async (ctx: Ctx) => {
          asked.push(ctx.source.host);
          if (ctx.source.host === "huggingface.co") throw fail("HTTP 503");
          write(ctx);
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(asked).toEqual(["huggingface.co", "modelscope.cn"]);
    expect(result.source.host).toBe("modelscope.cn");
    expect(result.sha256Ok).toBe(true);
    expect(result.bytes).toBe(BODY.length);
    expect(result.triedSources.map((row: { outcome: string }) => row.outcome)).toEqual([
      "server",
      "ok",
    ]);
    expect(result.notices).toEqual([
      "server error (HTTP 503) from huggingface.co, trying modelscope.cn (fallback 2/4)",
    ]);
    expect(readFileSync(path.join(dir, "model.gguf"))).toEqual(BODY);
    expect(existsSync(path.join(dir, "model.gguf.part"))).toBe(false);
    expect(existsSync(path.join(dir, "model.gguf.part.src.json"))).toBe(false);
  });

  it("switches after the stall window with the grey note naming the next host", async () => {
    const dir = temp();
    const { deps, state } = rig();
    const lines: string[] = [];
    const result = await md.fetchWithFallback(
      {
        id: "m",
        sources: CHAIN,
        sha256: SHA,
        destDir: dir,
        onNotice: (line: string) => lines.push(line),
      },
      {
        ...deps,
        transfer: (ctx: Ctx) => {
          if (ctx.source.host !== "huggingface.co") return Promise.resolve(write(ctx));
          return new Promise((_resolve, reject) => {
            ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason));
            state.t += 19_000;
            state.tick();
            expect(ctx.signal.aborted).toBe(false);
            state.t += 1_000;
            state.tick();
          });
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(result.triedSources[0].outcome).toBe("stall");
    expect(lines).toEqual(["no data for 20 s, trying modelscope.cn (fallback 2/4)"]);
  });

  it("uses the stall window of the call and of the download class", async () => {
    expect(md.FALLBACK_STALL_MS).toMatchObject({
      model: 20_000,
      installer: 30_000,
      wheel: 30_000,
      "hf-client": 60_000,
    });
    const { deps, state } = rig();
    const lines: string[] = [];
    await md.fetchWithFallback(
      {
        id: "w",
        sources: CHAIN,
        sha256: SHA,
        destDir: temp(),
        class: "installer",
        onNotice: (l: string) => lines.push(l),
      },
      {
        ...deps,
        transfer: (ctx: Ctx) =>
          ctx.source.host === "huggingface.co"
            ? new Promise((_r, reject) => {
                ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason));
                state.t += 30_000;
                state.tick();
              })
            : Promise.resolve(write(ctx)),
      },
    );
    expect(lines[0]).toBe("no data for 30 s, trying modelscope.cn (fallback 2/4)");
  });

  it("waits once for a 429 reset, then drops to 4 and 1 connections, then moves on", async () => {
    const { deps, state } = rig();
    const seen: Array<[string, number]> = [];
    const result = await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, destDir: temp() },
      {
        ...deps,
        transfer: async (ctx: Ctx) => {
          seen.push([ctx.source.host, ctx.connections]);
          if (ctx.source.host === "huggingface.co") throw fail("HTTP 429", { retryAfter: "7" });
          write(ctx);
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(state.sleeps).toEqual([7_000]);
    expect(seen).toEqual([
      ["huggingface.co", 16],
      ["huggingface.co", 4],
      ["huggingface.co", 1],
      ["modelscope.cn", 16],
    ]);
    expect(result.notices[0]).toBe(
      "rate limited (429) from huggingface.co, trying modelscope.cn (fallback 2/4)",
    );
  });

  it("drops a 403 host to 4 and then 1 connection without a wait", async () => {
    const { deps, state } = rig();
    const seen: number[] = [];
    await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, destDir: temp() },
      {
        ...deps,
        transfer: async (ctx: Ctx) => {
          if (ctx.source.host !== "huggingface.co") return write(ctx);
          seen.push(ctx.connections);
          throw fail("HTTP 403");
        },
      },
    );
    expect(seen).toEqual([16, 4, 1]);
    expect(state.sleeps).toEqual([]);
  });

  it("removes the part of a hash or size mismatch and takes the next source", async () => {
    const dir = temp();
    const { deps } = rig();
    const result = await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, bytes: BODY.length, destDir: dir },
      {
        ...deps,
        transfer: async (ctx: Ctx) => {
          if (ctx.source.host === "huggingface.co")
            return write(ctx, Buffer.from("x".repeat(BODY.length)));
          if (ctx.source.host === "modelscope.cn") {
            expect(existsSync(ctx.part)).toBe(false);
            return write(ctx, Buffer.from("short"));
          }
          expect(existsSync(ctx.part)).toBe(false);
          return write(ctx);
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(result.source.host).toBe("hf-mirror.com");
    expect(result.triedSources.map((row: { outcome: string }) => row.outcome)).toEqual([
      "hash",
      "size",
      "ok",
    ]);
    expect(result.notices[0]).toBe(
      "SHA-256 mismatch from huggingface.co, trying modelscope.cn (fallback 2/4)",
    );
  });

  it("switches on DNS, TLS and connect errors and reports failure when every source failed", async () => {
    const { deps } = rig();
    const errors = [
      fail("getaddrinfo ENOTFOUND huggingface.co", { code: "ENOTFOUND" }),
      fail("fetch failed", {
        cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE", message: "certificate" },
      }),
      fail("connect ECONNREFUSED"),
      fail("HTTP 502"),
    ];
    const result = await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, destDir: temp() },
      {
        ...deps,
        transfer: async () => {
          throw errors.shift();
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(result.triedSources.map((row: { outcome: string }) => row.outcome)).toEqual([
      "dns",
      "cert",
      "refused",
      "server",
    ]);
    expect(result.notices).toHaveLength(3);
    expect(result.notices[0]).toContain("DNS lookup failed");
    expect(result.notices[1]).toContain("certificate not trusted");
    expect(result.notices[2]).toContain("(fallback 4/4)");
    expect(result.error).toBe("HTTP 502");
  });

  it("retries an IPv6 route failure once IPv4-first on the same host", async () => {
    const { deps } = rig();
    let switched = 0;
    const asked: string[] = [];
    const result = await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, destDir: temp() },
      {
        ...deps,
        preferIPv4: () => void (switched += 1),
        transfer: async (ctx: Ctx) => {
          asked.push(ctx.source.host);
          if (asked.length === 1)
            throw fail("connect ENETUNREACH 2606:4700::1:443", { code: "ENETUNREACH" });
          write(ctx);
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(switched).toBe(1);
    expect(asked).toEqual(["huggingface.co", "huggingface.co"]);
  });

  it("stops at once when the disk cannot hold the file", async () => {
    const { deps } = rig();
    let called = false;
    const result = await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, bytes: 10 ** 12, destDir: temp() },
      {
        ...deps,
        assertRoom: () => {
          throw fail("disk full: 1 bytes free", { code: "ENOSPC" });
        },
        transfer: async () => void (called = true),
      },
    );
    expect(result).toMatchObject({ ok: false, code: "ENOSPC" });
    expect(called).toBe(false);
  });

  it("reports progress in the shared payload shape", async () => {
    const { deps, state } = rig();
    const events: Array<Record<string, unknown>> = [];
    await md.fetchWithFallback(
      {
        id: "qwen",
        sources: CHAIN.slice(0, 1),
        sha256: SHA,
        bytes: 4000,
        destDir: temp(),
        onProgress: (e: Record<string, unknown>) => events.push(e),
      },
      {
        ...deps,
        head: () => ({ ok: true, size: 4000, etag: "", lastModified: "" }),
        transfer: async (ctx: Ctx) => {
          ctx.onBytes(0, 4000);
          state.t += 1000;
          ctx.onBytes(1000, 4000);
          throw fail("HTTP 500");
        },
      },
    );
    expect(events[0]).toMatchObject({ id: "qwen", source: "huggingface.co", phase: "probing" });
    expect(events.at(-1)).toEqual({
      id: "qwen",
      source: "huggingface.co",
      done: 1000,
      total: 4000,
      speedBps: 1000,
      etaS: 3,
      phase: "downloading",
    });
  });
});

describe("fetchWithFallback: which sources may be used", () => {
  it("uses a mirror, a release copy or a proxy only for a file with a pinned SHA-256", () => {
    const plan = md.planSources(CHAIN, { sha256: "", fileName: "model.gguf", env: {} });
    expect(plan.use.map((s: Source) => s.host)).toEqual(["huggingface.co"]);
    expect(plan.skipped).toHaveLength(3);
    expect(plan.skipped[0].why).toContain("no pinned SHA-256");
    const pinned = md.planSources(CHAIN, { sha256: SHA, fileName: "model.gguf", env: {} });
    expect(pinned.use.map((s: Source) => s.host)).toEqual([
      "huggingface.co",
      "modelscope.cn",
      "hf-mirror.com",
      "github.com",
    ]);
  });

  it("never sends an executable without a pin, or any executable, through a mirror or proxy", () => {
    const exe = [
      { url: "https://github.com/o/r/releases/download/v1/setup.exe", kind: "official" },
      { url: "https://cdn.npmmirror.com/binaries/r/v1/setup.exe", kind: "mirror" },
      { url: "https://ghproxy.example/https://github.com/o/r/setup.exe", kind: "proxy" },
    ];
    const noPin = md.planSources(exe, { fileName: "setup.exe", env: { FRIDAY_GH_PROXY: "1" } });
    expect(noPin.use.map((s: Source) => s.kind)).toEqual(["official"]);
    const pinned = md.planSources(exe, {
      sha256: SHA,
      fileName: "setup.exe",
      env: { FRIDAY_GH_PROXY: "1" },
    });
    expect(pinned.use.map((s: Source) => s.kind)).toEqual(["official", "mirror"]);
    expect(pinned.skipped[0].why).toContain("executable never comes through a third-party proxy");
    const zip = md.planSources(
      exe.map((s) => ({ ...s, url: s.url.replace("setup.exe", "tools.zip") })),
      {
        sha256: SHA,
        fileName: "tools.zip",
        env: {},
      },
    );
    expect(zip.skipped.at(-1).why).toContain("FRIDAY_GH_PROXY=1");
  });

  it("refuses hosts that are not on the allowlist, even for a pinned file", () => {
    const plan = md.planSources(
      [
        { url: OFFICIAL, kind: "official" },
        { url: "https://mirror.example.net/model.gguf", kind: "mirror" },
        { url: "http://modelscope.cn/models/x/model.gguf", kind: "mirror" },
      ],
      { sha256: SHA, fileName: "model.gguf", env: {} },
    );
    expect(plan.use).toHaveLength(1);
    expect(plan.skipped.map((s: { why: string }) => s.why)).toEqual([
      "host is not allowlisted: mirror.example.net",
      "not an https url",
    ]);
  });

  it("sends the Hugging Face token to huggingface.co and hf.co hosts only", async () => {
    expect(md.authHeadersFor(OFFICIAL, "hf_x")).toEqual({ authorization: "Bearer hf_x" });
    expect(md.authHeadersFor("https://cdn-lfs.hf.co/f", "hf_x")).toHaveProperty("authorization");
    expect(md.authHeadersFor(MIRROR, "hf_x")).toEqual({});
    expect(md.authHeadersFor("https://evil-huggingface.co/f", "hf_x")).toEqual({});
    expect(md.authHeadersFor(SCOPE, "hf_x")).toEqual({});
    expect(md.authHeadersFor(OFFICIAL, "")).toEqual({});
    const { deps } = rig();
    const sent: Record<string, Record<string, string>> = {};
    await md.fetchWithFallback(
      { id: "m", sources: CHAIN, sha256: SHA, destDir: temp(), hfToken: "hf_secret" },
      {
        ...deps,
        transfer: async (ctx: Ctx) => {
          sent[ctx.source.host] = ctx.headers;
          if (ctx.source.host !== "github.com") throw fail("HTTP 500");
          write(ctx);
        },
      },
    );
    expect(sent["huggingface.co"]).toEqual({ authorization: "Bearer hf_secret" });
    for (const host of ["modelscope.cn", "hf-mirror.com", "github.com"])
      expect(sent[host]).toEqual({});
  });
});

describe("fetchWithFallback: resume and the final move", () => {
  const seed = (dir: string, meta: Record<string, unknown>) => {
    writeFileSync(path.join(dir, "model.gguf.part"), "half");
    writeFileSync(path.join(dir, "model.gguf.part.src.json"), JSON.stringify(meta));
  };
  const run = async (dir: string, head: Record<string, unknown>) => {
    const { deps } = rig();
    let found = "";
    await md.fetchWithFallback(
      { id: "m", sources: CHAIN.slice(0, 2), sha256: SHA, destDir: dir },
      {
        ...deps,
        head: () => head,
        transfer: async (ctx: Ctx) => {
          found = existsSync(ctx.part) ? readFileSync(ctx.part, "utf8") : "";
          write(ctx);
        },
      },
    );
    return found;
  };
  const same = { ok: true, size: 99, etag: '"e1"', lastModified: "" };

  it("resumes a part only on the same host while ETag and size still agree", async () => {
    let dir = temp();
    seed(dir, { host: "huggingface.co", etag: '"e1"', lastModified: "", size: 99 });
    expect(await run(dir, same)).toBe("half");
    dir = temp();
    seed(dir, { host: "modelscope.cn", etag: '"e1"', lastModified: "", size: 99 });
    expect(await run(dir, same)).toBe("");
    dir = temp();
    seed(dir, { host: "huggingface.co", etag: '"e0"', lastModified: "", size: 99 });
    expect(await run(dir, same)).toBe("");
    dir = temp();
    seed(dir, { host: "huggingface.co", etag: '"e1"', lastModified: "", size: 98 });
    expect(await run(dir, same)).toBe("");
    dir = temp();
    seed(dir, { host: "huggingface.co", etag: "", lastModified: "Tue, 01 Dec 2026", size: 99 });
    expect(await run(dir, { ok: true, size: 99, etag: "", lastModified: "Tue, 01 Dec 2026" })).toBe(
      "half",
    );
    dir = temp();
    writeFileSync(path.join(dir, "model.gguf.part"), "half");
    expect(await run(dir, same)).toBe("");
  });

  it("retries a rename Windows still holds, with growing waits, six tries at most", async () => {
    const waits: number[] = [];
    let calls = 0;
    const busy = (code: string, failures: number) => () => {
      calls += 1;
      if (calls <= failures) throw fail(code, { code });
    };
    const ok = await md.renameWithRetry("a", "b", {
      rename: busy("EBUSY", 2),
      sleep: async (ms: number) => void waits.push(ms),
    });
    expect(ok).toEqual({ ok: true, attempts: 3 });
    expect(waits).toEqual([250, 500]);
    calls = 0;
    waits.length = 0;
    await expect(
      md.renameWithRetry("a", "b", {
        rename: busy("EPERM", 99),
        sleep: async (ms: number) => void waits.push(ms),
      }),
    ).rejects.toThrow("EPERM");
    expect(calls).toBe(6);
    expect(waits).toEqual([250, 500, 1000, 2000, 2000]);
    calls = 0;
    await expect(
      md.renameWithRetry("a", "b", { rename: busy("ENOENT", 99), sleep: async () => {} }),
    ).rejects.toThrow("ENOENT");
    expect(calls).toBe(1);
  });

  it("puts the long-path prefix on a Windows path past 248 characters only", () => {
    const long = `C:\\FRIDAY\\${"m".repeat(260)}.gguf`;
    expect(md.longPath(long, "win32")).toBe(`\\\\?\\${long}`);
    expect(md.longPath("C:\\FRIDAY\\a.gguf", "win32")).toBe("C:\\FRIDAY\\a.gguf");
    expect(md.longPath(`\\\\server\\share\\${"m".repeat(260)}`, "win32")).toMatch(
      /^\\\\\?\\UNC\\server\\share\\/,
    );
  });

  it("reads the 429 wait from Retry-After seconds or date, capped, with a default", () => {
    expect(md.rateWaitMs({ retryAfter: "3" }, 0)).toBe(3000);
    expect(md.rateWaitMs({ retryAfter: "600" }, 0)).toBe(60_000);
    expect(md.rateWaitMs({ retryAfter: new Date(10_000).toUTCString() }, 0)).toBe(10_000);
    expect(md.rateWaitMs({}, 0)).toBe(5000);
  });
});

describe("the optional aria2c accelerator", () => {
  const which = () => "/usr/bin/aria2c";
  it("runs only with a pin, aria2c on PATH, FRIDAY_ARIA2 not 0 and no token on the request", () => {
    expect(md.aria2Plan({ sha256: SHA, env: {}, which })).toEqual({ bin: "/usr/bin/aria2c" });
    expect(md.aria2Plan({ sha256: SHA, env: { FRIDAY_ARIA2: "0" }, which })).toBeNull();
    expect(md.aria2Plan({ sha256: "", env: {}, which })).toBeNull();
    expect(md.aria2Plan({ sha256: SHA, env: {}, which: () => null })).toBeNull();
    expect(
      md.aria2Plan({ sha256: SHA, env: {}, which, headers: { authorization: "Bearer x" } }),
    ).toBeNull();
  });

  it("asks for 16 connections in 5M pieces and the pinned SHA-256", () => {
    const args: string[] = md.aria2Args({ url: SCOPE, part: "/d/model.gguf.part", sha256: SHA });
    expect(args.slice(0, 7)).toEqual([
      "-x",
      "16",
      "-s",
      "16",
      "-k",
      "5M",
      `--checksum=sha-256=${SHA}`,
    ]);
    expect(args.slice(-5)).toEqual(["-d", "/d", "-o", "model.gguf.part", SCOPE]);
    expect(md.parseAria2Progress("[#2089b0 4.0MiB/32MiB(12%) CN:16 DL:9.1MiB]")).toEqual({
      done: 4 * 1024 ** 2,
      total: 32 * 1024 ** 2,
    });
    expect(md.parseAria2Progress("noise")).toBeNull();
  });

  it("never follows a torrent or metalink answer, joins DHT or LPD, reads the owner's aria2.conf or retries on its own", () => {
    const args: string[] = md.aria2Args({ url: SCOPE, part: "/d/model.gguf.part", sha256: SHA });
    for (const flag of [
      "--follow-torrent=false",
      "--follow-metalink=false",
      "--enable-dht=false",
      "--enable-dht6=false",
      "--bt-enable-lpd=false",
      "--no-conf=true",
      "--max-tries=1",
    ]) {
      expect(args).toContain(flag);
    }
    // options come before the output target, and the URL stays the last argument
    expect(args.indexOf("--no-conf=true")).toBeLessThan(args.indexOf("-d"));
    expect(args[args.length - 1]).toBe(SCOPE);
  });
});
