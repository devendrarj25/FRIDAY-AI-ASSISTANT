/**
 * electron/net-probe.cjs: one 256 KB ranged GET per host in parallel, cached in <root>/runtime/net-probe.json for six
 * hours, and the source order it gives (official first unless a mirror is three times faster within 3 s; a failed
 * host last, never dropped). The fetch and the clock are injected: no network, no real time.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const probe = require_("../../electron/net-probe.cjs");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake fetch: each host answers after `ms[host]` on the injected clock with 256 KB, or fails. */
function fakeNet(ms: Record<string, number | "fail">) {
  const clock = { t: 0 };
  const asked: Array<{ host: string; range: string }> = [];
  const fetch = async (url: string, init: { headers: Record<string, string> }) => {
    const host = new URL(url).hostname;
    asked.push({ host, range: init.headers["Range"] ?? "" });
    const wait = ms[host];
    if (wait === "fail" || wait === undefined)
      throw new Error("connect ECONNREFUSED 203.0.113.9:443");
    clock.t += wait;
    return new Response(new Uint8Array(probe.PROBE_BYTES), { status: 206 });
  };
  return { clock, asked, fetch, now: () => clock.t };
}

describe("probeHosts", () => {
  it("range-reads 256 KB from each host and caches the answer for six hours", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "friday-probe-"));
    dirs.push(root);
    const net = fakeNet({ "huggingface.co": 500, "modelscope.cn": 250, "hf-mirror.com": "fail" });
    const hosts = [
      "huggingface.co",
      "modelscope.cn",
      { host: "hf-mirror.com", url: "https://hf-mirror.com/x.bin" },
    ];
    const first = await probe.probeHosts(hosts, { root, fetch: net.fetch, now: net.now });
    expect(net.asked.map((a) => a.range)).toEqual(Array(3).fill("bytes=0-262143"));
    expect(first.hosts["huggingface.co"]).toMatchObject({ ok: true, bytes: probe.PROBE_BYTES });
    expect(first.hosts["hf-mirror.com"]).toMatchObject({ ok: false, bps: 0 });
    const file = path.join(root, "runtime", "net-probe.json");
    expect(JSON.parse(readFileSync(file, "utf8")).hosts["modelscope.cn"].ok).toBe(true);

    // A host that answered stays cached for six hours; the one that failed outright is asked again after ten minutes.
    net.asked.length = 0;
    net.clock.t += probe.FAIL_CACHE_MS - 1;
    await probe.probeHosts(hosts, { root, fetch: net.fetch, now: net.now });
    expect(net.asked).toEqual([]);
    net.clock.t += 2;
    await probe.probeHosts(hosts, { root, fetch: net.fetch, now: net.now });
    expect(net.asked.map((a) => a.host)).toEqual(["hf-mirror.com"]);

    net.asked.length = 0;
    net.clock.t = probe.CACHE_MS;
    await probe.probeHosts(hosts, { root, fetch: net.fetch, now: net.now });
    expect(net.asked.map((a) => a.host)).toEqual(["hf-mirror.com"]);

    net.clock.t += 2000;
    await probe.probeHosts(hosts, { root, fetch: net.fetch, now: net.now });
    expect(net.asked.map((a) => a.host).sort()).toEqual([
      "hf-mirror.com",
      "huggingface.co",
      "modelscope.cn",
    ]);
  });

  it("records a host that answered and then ran out of time as slow, not failed", async () => {
    const clock = { t: 0 };
    const slow = async (_url: string, init: { signal: AbortSignal }) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(1000));
          init.signal.addEventListener("abort", () =>
            controller.error(new Error("probe timed out")),
          );
        },
      });
      return new Response(body, { status: 206 });
    };
    const got = await probe.probeHosts(
      [{ host: "huggingface.co", url: "https://huggingface.co/x.bin" }],
      {
        fetch: slow,
        now: () => clock.t,
        timeoutMs: 20,
      },
    );
    expect(got.hosts["huggingface.co"]).toMatchObject({ ok: true, slow: true, ranges: true });
  });

  it("uses a 15 s timeout, a 6 hour cache for answers and 10 minutes for failures", () => {
    expect(probe.PROBE_TIMEOUT_MS).toBe(15000);
    expect(probe.FAIL_CACHE_MS).toBe(10 * 60 * 1000);
    expect(probe.CACHE_MS).toBe(6 * 60 * 60 * 1000);
    expect(probe.PROBE_BYTES).toBe(256 * 1024);
  });
});

describe("orderSources", () => {
  const official = { url: "https://huggingface.co/a", kind: "official", host: "huggingface.co" };
  const scope = { url: "https://modelscope.cn/a", kind: "mirror", host: "modelscope.cn" };
  const mirror = { url: "https://hf-mirror.com/a", kind: "mirror", host: "hf-mirror.com" };
  const facts = (scopeBps: number, scopeMs: number, mirrorOk = true) => ({
    hosts: {
      "huggingface.co": { ok: true, ms: 800, bps: 1_000_000 },
      "modelscope.cn": { ok: true, ms: scopeMs, bps: scopeBps },
      "hf-mirror.com": { ok: mirrorOk, ms: 600, bps: mirrorOk ? 900_000 : 0 },
    },
  });
  const hosts = (list: Array<{ host: string }>) => list.map((s) => s.host);

  it("keeps the official host first unless a mirror is three times faster within 3 s", () => {
    expect(hosts(probe.orderSources([official, scope, mirror], facts(2_900_000, 400)))).toEqual([
      "huggingface.co",
      "modelscope.cn",
      "hf-mirror.com",
    ]);
    expect(hosts(probe.orderSources([official, scope, mirror], facts(3_000_000, 400)))).toEqual([
      "modelscope.cn",
      "huggingface.co",
      "hf-mirror.com",
    ]);
    expect(hosts(probe.orderSources([official, scope, mirror], facts(9_000_000, 3_500)))).toEqual([
      "huggingface.co",
      "modelscope.cn",
      "hf-mirror.com",
    ]);
  });

  it("moves a failed host to the end and never drops it", () => {
    const failedOfficial = {
      hosts: { ...facts(100, 400).hosts, "huggingface.co": { ok: false, ms: 6000, bps: 0 } },
    };
    // With the official host down, the fastest mirror that answered within 3 s leads.
    expect(hosts(probe.orderSources([official, scope, mirror], failedOfficial))).toEqual([
      "hf-mirror.com",
      "modelscope.cn",
      "huggingface.co",
    ]);
    expect(hosts(probe.orderSources([official, mirror, scope], facts(100, 400, false)))).toEqual([
      "huggingface.co",
      "modelscope.cn",
      "hf-mirror.com",
    ]);
    expect(hosts(probe.orderSources([official, scope], null))).toEqual([
      "huggingface.co",
      "modelscope.cn",
    ]);
  });

  it("orders the sources of fetchWithFallback when a probe is passed", async () => {
    const md = require_("../../electron/model-download.cjs");
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-probe-order-"));
    dirs.push(dir);
    const body = Buffer.from("x");
    const sha = (await import("node:crypto")).createHash("sha256").update(body).digest("hex");
    const asked: string[] = [];
    const { writeFileSync } = await import("node:fs");
    await md.fetchWithFallback(
      {
        id: "m",
        sources: [
          { url: "https://huggingface.co/o/r/resolve/c/m.gguf", kind: "official" },
          { url: "https://modelscope.cn/models/o/r/resolve/master/m.gguf", kind: "mirror" },
        ],
        sha256: sha,
        destDir: dir,
        probe: facts(5_000_000, 300),
      },
      {
        head: () => ({ ok: false }),
        assertRoom: () => ({ ok: true }),
        timers: { set: () => 1, clear: () => {} },
        transfer: async (ctx: { source: { host: string }; part: string }) => {
          asked.push(ctx.source.host);
          writeFileSync(ctx.part, body);
        },
      },
    );
    expect(asked).toEqual(["modelscope.cn"]);
  });
});
