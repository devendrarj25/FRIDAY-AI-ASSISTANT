/**
 * Network edges of the download engine: an IPv6 failure that Node reports inside an AggregateError (happy eyeballs)
 * still earns the one IPv4 retry, an accelerator is never started for a download that was already stopped, and the
 * Hugging Face file listing cannot hang on a host that sends headers and then nothing. Fakes only: no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const md = require_("../../electron/model-download.cjs");

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

const coded = (message: string, code: string) => Object.assign(new Error(message), { code });

describe("classifyFailure", () => {
  it("sees an IPv6 refusal inside the AggregateError of a dual-stack connect (H-4)", () => {
    const aggregate = Object.assign(
      new AggregateError([
        coded("connect ENETUNREACH 2606:4700::1:443", "ENETUNREACH"),
        coded("connect ETIMEDOUT 104.16.0.1:443", "ETIMEDOUT"),
      ]),
      { code: "ETIMEDOUT" },
    );
    const err = new TypeError("fetch failed", { cause: aggregate });
    expect(md.classifyFailure(err).kind).toBe("ipv6");
  });

  it("names a plain timeout a timeout, a certificate failure a certificate failure, DNS DNS", () => {
    const timeout = new TypeError("fetch failed", {
      cause: coded("connect ETIMEDOUT", "ETIMEDOUT"),
    });
    expect(md.classifyFailure(timeout).kind).toBe("timeout");
    const cert = new TypeError("fetch failed", {
      cause: coded("unable to get local issuer certificate", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"),
    });
    expect(md.classifyFailure(cert).kind).toBe("cert");
    const dns = new TypeError("fetch failed", {
      cause: coded("getaddrinfo ENOTFOUND x", "ENOTFOUND"),
    });
    expect(md.classifyFailure(dns).kind).toBe("dns");
    expect(md.classifyFailure(new Error("HTTP 429")).kind).toBe("rate");
    expect(md.classifyFailure(new Error("HTTP 404")).kind).toBe("notfound");
    // Digits that are not a status ("1403 bytes") never read as a refusal.
    expect(md.classifyFailure(new Error("got 1403 of 2000 bytes")).kind).toBe("other");
  });
});

describe("aria2Transfer", () => {
  it("does not start the accelerator for a download that was already stopped (H-5)", async () => {
    let spawned = 0;
    const spawn = () => {
      spawned += 1;
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: () => setTimeout(() => child.emit("close", 1), 0),
      });
      return child;
    };
    const control = new AbortController();
    control.abort(Object.assign(new Error("cancelled"), { code: "CANCEL" }));
    const ctx = {
      url: "https://huggingface.co/o/r/resolve/main/a.bin",
      part: "/tmp/never/a.bin.part",
      signal: control.signal,
      onBytes: () => {},
      connections: 8,
      headers: {},
      sha256: "a".repeat(64),
    };
    await expect(md.aria2Transfer(ctx, "aria2c", spawn)).rejects.toMatchObject({ code: "CANCEL" });
    expect(spawned).toBe(0);
  });
});

describe("hfFiles", () => {
  it("gives up on a listing whose body never arrives instead of waiting for the socket timeout (A4-13)", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"siblings":['));
          init?.signal?.addEventListener("abort", () => c.error(init.signal?.reason));
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    restores.push(() => (globalThis.fetch = original));
    const outcome = await Promise.race([
      md.hfFiles("org/repo", null, "", 200),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 3000)),
    ]);
    expect(outcome).toMatchObject({ ok: false });
  });
});

describe("fetchWithFallback when every source fails", () => {
  it("leaves nothing behind when no byte was kept: no .part.src.json either (A4-12)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-fallback-clean-"));
    restores.push(() => rmSync(dir, { recursive: true, force: true }));
    const res = await md.fetchWithFallback(
      {
        id: "x",
        sources: [{ url: "https://example.com/a.bin", kind: "official" }],
        destDir: dir,
        fileName: "a.bin",
        officialOffList: true,
      },
      {
        head: () => ({ ok: false }),
        assertRoom: () => ({ ok: true }),
        timers: { set: () => 1, clear: () => {} },
        sleep: async () => {},
        transfer: async () => {
          throw new TypeError("fetch failed", {
            cause: coded("getaddrinfo ENOTFOUND", "ENOTFOUND"),
          });
        },
      },
    );
    expect(res.ok).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("a file the host does not have", () => {
  it("is asked for once: a 404 is not retried with back-off on the same host", async () => {
    let gets = 0;
    const server = createServer((req, res) => {
      if (req.method !== "HEAD") gets += 1;
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    restores.push(() => server.close());
    const dir = mkdtempSync(path.join(tmpdir(), "friday-gone-"));
    restores.push(() => rmSync(dir, { recursive: true, force: true }));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/m.bin`;
    await expect(md.downloadUrl(url, path.join(dir, "m.bin"))).rejects.toThrow("HTTP 404");
    expect(gets).toBe(1);
  });
});
