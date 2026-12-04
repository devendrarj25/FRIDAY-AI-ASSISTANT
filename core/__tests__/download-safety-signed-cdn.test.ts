/**
 * fetchAllowlisted and a signed CDN address: a Hugging Face download is sent on to a CDN host with its own signature in
 * the address (cas-bridge.xethub.hf.co, cdn-lfs*.hf.co). That address already carries its authority, so the token is
 * not sent with it (a second credential makes such a CDN refuse the request). A 3xx answer that is not a redirect
 * (304, 300 without a Location) is handed back as an answer, not reported as a host off the allowlist.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const safety = require_("../../electron/download-safety.cjs");

const TOKEN = ["hf", "_", "unit-test-token"].join("");
type Seen = { url: string; headers: Record<string, string> };

function fakeChain(chain: string[], last = 200): { seen: Seen[]; restore: () => void } {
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
      : new Response(last === 304 ? null : "ok", { status: last });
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

describe("the token and a signed CDN address", () => {
  it("is not sent to a signed cas-bridge address, but stays on the hub hop", async () => {
    const chain = [
      "https://huggingface.co/org/repo/resolve/main/model.bin",
      "https://cas-bridge.xethub.hf.co/xet-bridge-us/abc?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef",
    ];
    const net = (active = fakeChain(chain));
    await safety.fetchAllowlisted(chain[0], { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(net.seen).toHaveLength(2);
    expect(net.seen[0]?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(net.seen[1]?.headers["authorization"]).toBeUndefined();
  });

  it("is not sent to a CloudFront-signed cdn-lfs address either", async () => {
    const chain = [
      "https://huggingface.co/org/repo/resolve/main/model.bin",
      "https://cdn-lfs-us-1.hf.co/repos/aa/bb/cc?response-content-disposition=x&Expires=1&Signature=s&Key-Pair-Id=k",
    ];
    const net = (active = fakeChain(chain));
    await safety.fetchAllowlisted(chain[0], { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(net.seen[1]?.headers["authorization"]).toBeUndefined();
  });
});

describe("a 3xx answer without a Location", () => {
  it("hands back a 304 as an answer, not an off-allowlist refusal", async () => {
    const url = "https://huggingface.co/org/repo/resolve/main/model.bin";
    active = fakeChain([url], 304);
    const { res } = await safety.fetchAllowlisted(url, {});
    expect(res.status).toBe(304);
  });

  it("reports a 302 without a Location as a bad redirect, not as a host off the allowlist", async () => {
    const url = "https://huggingface.co/org/repo/resolve/main/model.bin";
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 302 })) as typeof fetch;
    active = { restore: () => (globalThis.fetch = original) };
    await expect(safety.fetchAllowlisted(url, {})).rejects.toMatchObject({
      code: "BAD_REDIRECT",
    });
  });
});
