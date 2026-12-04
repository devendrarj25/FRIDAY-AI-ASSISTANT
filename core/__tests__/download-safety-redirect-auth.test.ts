/**
 * fetchAllowlisted follows redirects by hand, so the headers of the first request would ride along on every hop.
 * A credential header (the Hugging Face token above all) must reach huggingface.co / hf.co hosts only: it is dropped
 * on the first hop that leaves them, and a later hop never gets it back.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const safety = require_("../../electron/download-safety.cjs");

const TOKEN = ["hf", "_", "unit-test-token"].join("");
type Seen = { url: string; headers: Record<string, string> };

/** A fake network: each url answers 302 to the next one in `chain`, the last answers 200. Records the headers sent. */
function fakeChain(chain: string[]): { seen: Seen[]; restore: () => void } {
  const original = globalThis.fetch;
  const seen: Seen[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    const sent: Record<string, string> = {};
    new Headers(init?.headers as HeadersInit | undefined).forEach((v, k) => {
      sent[k] = v;
    });
    seen.push({ url: href, headers: sent });
    const at = chain.findIndex((u) => u === href);
    const next = at >= 0 ? chain[at + 1] : undefined;
    return next
      ? new Response(null, { status: 302, headers: { location: next } })
      : new Response("ok", { status: 200 });
  }) as typeof fetch;
  return {
    seen,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

let active: { restore: () => void } | null = null;
afterEach(() => {
  active?.restore();
  active = null;
});

describe("fetchAllowlisted credential headers on redirects", () => {
  it("keeps the token on hops that stay on Hugging Face hosts", async () => {
    const chain = [
      "https://huggingface.co/org/repo/resolve/main/model.bin",
      "https://cas-bridge.xethub.hf.co/blob",
      "https://us.aws.cdn.hf.co/blob2",
    ];
    const net = (active = fakeChain(chain));
    await safety.fetchAllowlisted(chain[0], { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(net.seen).toHaveLength(3);
    for (const hop of net.seen) expect(hop.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
  });

  it("drops the token on the hop that leaves Hugging Face, whatever the header spelling", async () => {
    const chain = [
      "https://huggingface.co/org/repo/resolve/main/model.bin",
      "https://objects.githubusercontent.com/blob",
      "https://github.com/after",
    ];
    for (const headers of [
      { Authorization: `Bearer ${TOKEN}`, Accept: "*/*" },
      { authorization: `Bearer ${TOKEN}`, "x-hf-token": TOKEN, cookie: "a=b" },
      new Headers({ AUTHORIZATION: `Bearer ${TOKEN}`, "Proxy-Authorization": "Basic abc" }),
    ]) {
      const net = (active = fakeChain(chain));
      await safety.fetchAllowlisted(chain[0], { headers }, [safety.VERIFIED_REDIRECTS]);
      expect(net.seen.map((s) => s.url)).toEqual(chain);
      expect(net.seen[0]?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
      for (const hop of net.seen.slice(1)) {
        expect(Object.keys(hop.headers).filter((k) => /auth|cookie|token/i.test(k))).toEqual([]);
        expect(JSON.stringify(hop.headers)).not.toContain(TOKEN);
      }
      active.restore();
      active = null;
    }
  });

  it("keeps harmless headers such as range and accept on every hop", async () => {
    const chain = ["https://huggingface.co/a/b/resolve/main/f", "https://github.com/x"];
    const net = (active = fakeChain(chain));
    await safety.fetchAllowlisted(
      chain[0],
      { headers: { authorization: `Bearer ${TOKEN}`, range: "bytes=10-", accept: "*/*" } },
      [safety.VERIFIED_REDIRECTS],
    );
    expect(net.seen[1]?.headers["range"]).toBe("bytes=10-");
    expect(net.seen[1]?.headers["accept"]).toBe("*/*");
  });

  it("never gives the token back when a later hop returns to Hugging Face", async () => {
    const chain = [
      "https://huggingface.co/a/b/resolve/main/f",
      "https://github.com/hop",
      "https://us.aws.cdn.hf.co/back",
    ];
    const net = (active = fakeChain(chain));
    await safety.fetchAllowlisted(chain[0], { headers: { authorization: `Bearer ${TOKEN}` } }, [
      safety.VERIFIED_REDIRECTS,
    ]);
    expect(net.seen).toHaveLength(3);
    expect(net.seen[2]?.headers["authorization"]).toBeUndefined();
  });

  it("drops a credential on a cross-host hop of any other allowlisted download", async () => {
    const chain = [
      "https://github.com/o/r/releases/download/v1/a.zip",
      "https://objects.githubusercontent.com/a",
    ];
    const net = (active = fakeChain(chain));
    await safety.fetchAllowlisted(chain[0], { headers: { authorization: "Bearer other-secret" } }, [
      safety.VERIFIED_REDIRECTS,
    ]);
    expect(net.seen[0]?.headers["authorization"]).toBe("Bearer other-secret");
    expect(net.seen[1]?.headers["authorization"]).toBeUndefined();
  });

  it("keeps a credential on a redirect that stays on the same host, and does not touch the caller's object", async () => {
    const chain = ["https://github.com/o/r/releases/download/v1/a.zip", "https://github.com/o/r/b"];
    const net = (active = fakeChain(chain));
    const options = { headers: { authorization: "Bearer same-host" } };
    await safety.fetchAllowlisted(chain[0], options);
    expect(net.seen[1]?.headers["authorization"]).toBe("Bearer same-host");
    expect(options.headers).toEqual({ authorization: "Bearer same-host" });
  });
});
