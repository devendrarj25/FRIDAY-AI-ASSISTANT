/**
 * A caller's abort must reach the body of a download, not only the wait for its headers: a server that sends the
 * headers and then goes silent (a captive portal, a throttled line, a stalled mirror) must not keep a pause, a cancel,
 * a failed sibling connection or the probe's own time limit waiting for the stall timer. Loopback servers only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const safety = require_("../../electron/download-safety.cjs");
const probe = require_("../../electron/net-probe.cjs");
const download = require_("../../electron/model-download.cjs");
const { boundedInit } = require_("../../electron/net-fetch.cjs");

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    server.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Headers and one chunk, then silence on an open socket. `closed` counts sockets the client closed. */
async function silentAfterHeaders(total = 100_000_000) {
  const seen = { closed: 0, gets: 0 };
  const server = createServer((req, res) => {
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-length": String(total), "accept-ranges": "bytes" });
      res.end();
      return;
    }
    seen.gets += 1;
    const range = /bytes=(\d+)-(\d+)?/.exec(String(req.headers.range || ""));
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Number(range[2]) : total - 1;
    res.writeHead(range ? 206 : 200, {
      "content-length": String(end - start + 1),
      ...(range ? { "content-range": `bytes ${start}-${end}/${total}` } : {}),
    });
    res.write(Buffer.alloc(1000));
    req.socket.on("close", () => (seen.closed += 1));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/m.bin`, seen };
}

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise.then(
      (value) => ({ settled: "resolved" as const, value }),
      (error: unknown) => ({ settled: "rejected" as const, error }),
    ),
    new Promise<{ settled: "pending" }>((resolve) =>
      setTimeout(() => resolve({ settled: "pending" }), ms),
    ),
  ]);

const until = async (check: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return check();
};

describe("an abort reaches the body", () => {
  it("boundedInit keeps the caller's signal on the request after clear(); only the timer stops", () => {
    const outer = new AbortController();
    const bounded = boundedInit({ signal: outer.signal }, 50);
    bounded.clear();
    expect(bounded.init.signal.aborted).toBe(false);
    outer.abort(new Error("caller abort"));
    expect(bounded.init.signal.aborted).toBe(true);
    expect(String(bounded.init.signal.reason?.message)).toBe("caller abort");
  });

  it("fetchAllowlisted: an abort after the headers ends the pending body read", async () => {
    const { url } = await silentAfterHeaders();
    const ac = new AbortController();
    const { res } = await safety.fetchAllowlisted(url, { signal: ac.signal });
    const reader = res.body.getReader();
    await reader.read();
    ac.abort(new Error("caller abort"));
    const outcome = await within(reader.read(), 3000);
    expect(outcome.settled).toBe("rejected");
  });

  it("probeHosts honours its time limit while the body drips", async () => {
    const { url } = await silentAfterHeaders(262_144);
    const started = Date.now();
    const outcome = await within(
      probe.probeHosts([{ host: "slow.example", url: "https://slow.example/x.bin" }], {
        timeoutMs: 300,
        fetch: (_u: string, init: object) =>
          safety.fetchAllowlisted(url, init).then((x: { res: Response }) => x.res),
      }),
      5000,
    );
    expect(outcome.settled).toBe("resolved");
    expect(Date.now() - started).toBeLessThan(4000);
    if (outcome.settled === "resolved") {
      // The host answered 200/206 and then dripped: it works slowly, so it is recorded slow, not failed for hours.
      const value = outcome.value as { hosts: Record<string, { ok: boolean; slow?: boolean }> };
      expect(value.hosts["slow.example"]).toMatchObject({ ok: true, slow: true });
    }
  });

  it("probeHosts cancels a body whose transport ignores the signal", async () => {
    let cancelled = false;
    const never = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(10));
      },
      cancel() {
        cancelled = true;
      },
    });
    const outcome = await within(
      probe.probeHosts([{ host: "deaf.example", url: "https://deaf.example/x.bin" }], {
        timeoutMs: 200,
        fetch: async () => new Response(never, { status: 206 }),
      }),
      3000,
    );
    expect(outcome.settled).toBe("resolved");
    expect(cancelled).toBe(true);
  });

  it("downloadUrl: a cancel on a stalled body closes the socket at once, not after the stall timer", async () => {
    const { url, seen } = await silentAfterHeaders(4_000_000);
    const dir = mkdtempSync(path.join(tmpdir(), "friday-abort-body-"));
    dirs.push(dir);
    const ac = new AbortController();
    const running = download.downloadUrl(url, path.join(dir, "m.bin"), {
      signal: ac.signal,
      stallMs: 30_000,
      startConnections: 2,
    });
    expect(await until(() => seen.gets >= 1, 3000)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    ac.abort("cancel");
    const outcome = await within(running, 3000);
    expect(outcome.settled).toBe("rejected");
    if (outcome.settled === "rejected")
      expect((outcome.error as { code?: string }).code).toBe("CANCEL");
    expect(await until(() => seen.closed >= seen.gets, 2000)).toBe(true);
  });
});
