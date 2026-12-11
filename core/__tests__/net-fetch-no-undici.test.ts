/**
 * Setup step 1 reads the npm registry BEFORE `npm ci`, when node_modules (and so undici) does not exist yet. The same
 * module must answer then: electron/net-fetch.cjs falls back to node:http(s) with the same redirect, proxy, gzip and
 * abort rules, and never throws "Cannot find module 'undici'". undici is made unresolvable here, nothing else.
 */
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const Module = require_("node:module") as { _load: (...args: unknown[]) => unknown };
const modulePath = require_.resolve("../../electron/net-fetch.cjs");

function loadWithoutUndici() {
  const original = Module._load;
  Module._load = (request: unknown, ...rest: unknown[]) => {
    if (request === "undici") {
      const error = new Error("Cannot find module 'undici'") as Error & { code: string };
      error.code = "MODULE_NOT_FOUND";
      throw error;
    }
    return original(request, ...rest);
  };
  delete require_.cache[modulePath];
  try {
    return require_(modulePath);
  } finally {
    Module._load = original;
  }
}

let server: http.Server;
let base = "";
let proxy: http.Server;
let proxyBase = "";
const proxied: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/json") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    } else if (req.url === "/gzip") {
      res.setHeader("content-encoding", "gzip");
      res.end(zlib.gzipSync(JSON.stringify({ zipped: true })));
    } else if (req.url === "/old") {
      res.statusCode = 302;
      res.setHeader("location", "/json");
      res.end();
    } else if (req.url === "/echo") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => res.end(`${req.method}:${Buffer.concat(chunks).toString()}`));
    } else if (req.url === "/slow") {
      // never answers
    } else {
      res.statusCode = 404;
      res.end("nope");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  proxy = http.createServer((req, res) => {
    proxied.push(String(req.url));
    res.end("via-proxy");
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  proxyBase = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  proxy.closeAllConnections();
  await Promise.all([new Promise((r) => server.close(r)), new Promise((r) => proxy.close(r))]);
});

describe("net-fetch without undici (before npm ci)", () => {
  it("loads without undici and says so", () => {
    const fresh = loadWithoutUndici();
    expect(fresh.loadUndici()).toBeNull();
    expect(fresh.nodeDispatcher()).toBeNull();
    expect(fresh.dispatcherFor({ via: "direct" })).toBeNull();
  });

  it("fetchCompat answers a JSON read, a gzip body and a followed redirect", async () => {
    const fresh = loadWithoutUndici();
    const json = await fresh.fetchCompat(`${base}/json`, { signal: AbortSignal.timeout(5000) });
    expect(json.ok).toBe(true);
    expect(await json.json()).toEqual({ ok: true });
    const zipped = await fresh.fetchCompat(`${base}/gzip`);
    expect(await zipped.json()).toEqual({ zipped: true });
    const followed = await fresh.fetchCompat(`${base}/old`);
    expect(followed.status).toBe(200);
    expect(followed.url).toBe(`${base}/json`);
    expect(await followed.json()).toEqual({ ok: true });
  });

  it("hands a redirect back when the caller reads it by hand, and refuses one when told to", async () => {
    const fresh = loadWithoutUndici();
    const manual = await fresh.fetchCompat(`${base}/old`, { redirect: "manual" });
    expect(manual.status).toBe(302);
    expect(manual.headers.get("location")).toBe("/json");
    await expect(fresh.fetchCompat(`${base}/old`, { redirect: "error" })).rejects.toThrow(
      /redirect/,
    );
  });

  it("sends a method and a body, and reads a 404 as a response", async () => {
    const fresh = loadWithoutUndici();
    const echoed = await fresh.fetchCompat(`${base}/echo`, { method: "POST", body: "hello" });
    expect(await echoed.text()).toBe("POST:hello");
    expect((await fresh.fetchCompat(`${base}/missing`)).status).toBe(404);
  });

  it("stops at the caller's timeout", async () => {
    const fresh = loadWithoutUndici();
    await expect(
      fresh.fetchCompat(`${base}/slow`, { signal: AbortSignal.timeout(300) }),
    ).rejects.toThrow();
  });

  it("goes through a proxy variable, but not for NO_PROXY hosts or the loopback", async () => {
    const fresh = loadWithoutUndici();
    const target = new URL("http://registry.example.test/pkg");
    expect(fresh.fallbackProxyFor(target, { HTTP_PROXY: proxyBase })).toBe(proxyBase);
    expect(fresh.fallbackProxyFor(target, { HTTP_PROXY: "10.0.0.1:3128" })).toBe(
      "http://10.0.0.1:3128",
    );
    expect(
      fresh.fallbackProxyFor(target, { HTTP_PROXY: proxyBase, NO_PROXY: ".example.test" }),
    ).toBe("");
    expect(fresh.fallbackProxyFor(new URL(`${base}/json`), { HTTP_PROXY: proxyBase })).toBe("");
    expect(fresh.fallbackProxyFor(target, {})).toBe("");
    const saved = process.env["HTTP_PROXY"];
    process.env["HTTP_PROXY"] = proxyBase;
    try {
      const answer = await fresh.fallbackFetch("http://registry.example.test/pkg");
      expect(await answer.text()).toBe("via-proxy");
      expect(proxied).toContain("http://registry.example.test/pkg");
    } finally {
      if (saved === undefined) delete process.env["HTTP_PROXY"];
      else process.env["HTTP_PROXY"] = saved;
    }
  });
});
