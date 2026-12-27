/**
 * Network edges of the download engine: an IPv6 failure that Node reports inside an AggregateError (happy eyeballs)
 * still earns the one IPv4 retry, an accelerator is never started for a download that was already stopped, and the
 * Hugging Face file listing cannot hang on a host that sends headers and then nothing. Fakes only: no network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const md = require_("../../electron/model-download.cjs");
const voiceInstall = require_("../../electron/voice-install.cjs");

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
      // Far below the 60 s listing limit it guards, yet wide enough for a loaded Windows runner's late timers.
      new Promise((resolve) => setTimeout(() => resolve("pending"), 15_000)),
    ]);
    expect(outcome).toMatchObject({ ok: false });
  }, 30_000);
});

describe("a bare 'fetch failed' keeps the cause it carries (F2c)", () => {
  const causes: Array<[string, string, string]> = [
    ["ENOTFOUND", "dns", "dns"],
    ["ECONNRESET", "network", "reset"],
    ["UND_ERR_CONNECT_TIMEOUT", "timeout", "timed out"],
    ["ENETUNREACH", "offline", "IPv6"],
  ];
  const failWith = (code: string) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed", { cause: { code } });
    }) as typeof fetch;
    restores.push(() => (globalThis.fetch = original));
  };

  for (const [code, cause, word] of causes) {
    it(`the repository listing says ${code}, and the classifier reads it as ${cause}`, async () => {
      failWith(code);
      const got = await md.hfFiles("org/repo", null, "", 500);
      expect(got.ok).toBe(false);
      expect(got.error).toContain(code);
      const said = voiceInstall.classifyDownloadError(got.error);
      expect(said.cause).toBe(cause);
      expect(said.line.toLowerCase()).toContain(word.toLowerCase());
    });

    it(`a size probe says ${code}, and the classifier reads it as ${cause}`, async () => {
      failWith(code);
      const got = await md.headInfo("https://huggingface.co/org/repo/resolve/main/m.bin");
      expect(got.ok).toBe(false);
      expect(got.error).toContain(code);
      expect(voiceInstall.classifyDownloadError(got.error).cause).toBe(cause);
    });
  }

  it("a plain error keeps its own message", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("boom");
    }) as typeof fetch;
    restores.push(() => (globalThis.fetch = original));
    const got = await md.headInfo("https://huggingface.co/org/repo/resolve/main/m.bin");
    expect(got.error).toBe("boom");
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

describe("every GGUF registered from the app carries the family's official Ollama config", () => {
  const pinned = {
    renderer: "qwen3.5",
    parser: "qwen3.5",
    parameters: { presence_penalty: 1.5, temperature: 1, top_k: 20, top_p: 0.95 },
  };
  const down = async () => new Response(null, { status: 503 });

  it("officialFamilyConfig falls back to the copy pinned in config/chat-tiers.json", async () => {
    expect(await md.officialFamilyConfig("qwen3.5:9b", { fetchImpl: down })).toMatchObject({
      renderer: "qwen3.5",
      parser: "qwen3.5",
    });
    expect((await md.officialFamilyConfig("qwen3.5:9b", { fetchImpl: down })).parameters).toEqual(
      expect.objectContaining({ temperature: expect.any(Number) }),
    );
  });

  it("is null for a family FRIDAY has not read, and asks the registry nothing for it", async () => {
    const fetchImpl = vi.fn(down);
    expect(await md.officialFamilyConfig("unknown-family:1b", { fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("gives the same answer as the setup prefetch for the same table and the same registry", async () => {
    const prefetch = require_("../../scripts/prefetch-models.cjs");
    const table = { families: { fam: pinned } };
    const registry = async (url: string) => {
      if (url.includes("/manifests/"))
        return new Response(
          JSON.stringify({
            config: { digest: `sha256:${"a".repeat(64)}` },
            layers: [
              {
                mediaType: "application/vnd.ollama.image.params",
                digest: `sha256:${"b".repeat(64)}`,
              },
            ],
          }),
        );
      if (url.includes("a".repeat(64)))
        return new Response(JSON.stringify({ renderer: "live", parser: "live" }));
      if (url.includes("b".repeat(64))) return new Response(JSON.stringify({ temperature: 0.5 }));
      return new Response(null, { status: 404 });
    };
    for (const fetchImpl of [registry, down]) {
      const ours = await md.officialFamilyConfig("fam:1b", { fetchImpl, table });
      const theirs = await prefetch.officialFamilyConfig("fam:1b", { fetchImpl, table });
      expect(ours).toEqual(theirs);
      expect(ours).not.toBeNull();
    }
  });

  it("registerGgufWithFamily sends renderer, parser and parameters with the create call", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-fam-"));
    restores.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "m.gguf");
    writeFileSync(file, "GGUF-test-bytes");
    const bodies: Array<Record<string, unknown>> = [];
    const fake = vi.fn(async (url: string, init: { method?: string; body?: unknown } = {}) => {
      const method = init.method || "GET";
      if (url.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [] }));
      if (url.includes("/api/blobs/"))
        return new Response(null, { status: method === "HEAD" ? 200 : 201 });
      if (url.endsWith("/api/create")) {
        bodies.push(JSON.parse(String(init.body)));
        return new Response('{"status":"success"}');
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fake);
    restores.push(() => vi.unstubAllGlobals());
    const result = await md.registerGgufWithFamily("qwen3.5:9b", file, undefined, undefined, {});
    expect(result.ok).toBe(true);
    expect(bodies[0]).toMatchObject({
      model: "qwen3.5:9b",
      renderer: "qwen3.5",
      parser: "qwen3.5",
    });
    expect(bodies[0]?.["parameters"]).toBeTruthy();
    // A family that is not listed is named with a plain copy, as before.
    bodies.length = 0;
    await md.registerGgufWithFamily("plain-one:1b", file, undefined, undefined, {});
    expect(Object.keys(bodies[0] ?? {}).sort()).toEqual(["files", "model", "stream"]);
  });

  it("no production caller registers a GGUF without the family config", () => {
    const strip = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const main = strip(readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8"));
    const down = strip(
      readFileSync(path.join(__dirname, "../../electron/model-download.cjs"), "utf8"),
    );
    expect(main).not.toMatch(/modelDownload\.registerGguf\(/);
    expect(main.match(/modelDownload\.registerGgufWithFamily\(/g)?.length).toBe(2);
    // Inside the download engine only the wrapper and the definition itself name registerGguf.
    const bare = down.match(/(?<![\w.])registerGguf\(/g) ?? [];
    expect(bare.length).toBe(2); // the definition and the wrapper's one call
    // One road to it for both ways a GGUF arrives (kept or fetched), after the main runner was asked (`deps.adopt`).
    expect(down.match(/registerGgufWithFamily\(/g)?.length).toBe(2);
    expect(down.match(/await register\(/g)?.length).toBe(2);
  });
});
