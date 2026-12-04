/**
 * electron/net-probe.cjs on hosts that answer with a page, not a file: the official Ollama registry answers its front
 * page with 404, which means "reachable", and a front page's size is never compared with a mirror's speed. A cached
 * answer from the future (the clock was set back) is stale. The fetch and the clock are injected: no network.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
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

describe("probeHosts on bare hosts", () => {
  it("counts a 404 front page as reachable and never as a speed", async () => {
    const fetch = async (url: string) =>
      new URL(url).hostname === "registry.ollama.ai"
        ? new Response("not found", { status: 404 })
        : new Response(new Uint8Array(18_000), { status: 200 });
    const result = await probe.probeHosts(["registry.ollama.ai", "hf-mirror.com"], {
      fetch,
      now: () => 0,
    });
    expect(result.hosts["registry.ollama.ai"]).toMatchObject({ ok: true, page: true, bps: 0 });
    expect(result.hosts["hf-mirror.com"]).toMatchObject({ ok: true, page: true });
  });

  it("still marks a 5xx answer and a file probe that is not 200/206 as failed", async () => {
    const fetch = async (url: string) =>
      new Response("x", { status: new URL(url).hostname === "a.example" ? 503 : 404 });
    const result = await probe.probeHosts(
      ["a.example", { host: "b.example", url: "https://b.example/file.bin" }],
      { fetch, now: () => 0 },
    );
    expect(result.hosts["a.example"]).toMatchObject({ ok: false });
    expect(result.hosts["b.example"]).toMatchObject({ ok: false });
  });

  it("keeps the official host first when only front pages were measured", () => {
    const official = {
      url: "https://registry.ollama.ai/v2/x",
      kind: "official",
      host: "registry.ollama.ai",
    };
    const mirror = { url: "https://hf-mirror.com/x", kind: "mirror", host: "hf-mirror.com" };
    const facts = {
      hosts: {
        "registry.ollama.ai": { ok: true, page: true, ms: 900, bps: 100 },
        "hf-mirror.com": { ok: true, page: true, ms: 100, bps: 9_000_000 },
      },
    };
    expect(
      probe.orderSources([official, mirror], facts).map((s: { host: string }) => s.host),
    ).toEqual(["registry.ollama.ai", "hf-mirror.com"]);
  });
});

describe("the probe cache", () => {
  it("treats an answer stamped in the future as stale and writes the file whole", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "friday-probe-future-"));
    dirs.push(root);
    const clock = { t: 10_000_000 };
    let asked = 0;
    const fetch = async () => {
      asked += 1;
      return new Response(new Uint8Array(1024), { status: 206 });
    };
    const target = [{ host: "huggingface.co", url: "https://huggingface.co/x.bin" }];
    await probe.probeHosts(target, { root, fetch, now: () => clock.t });
    expect(asked).toBe(1);
    clock.t -= 24 * 60 * 60 * 1000; // the clock was set back a day
    await probe.probeHosts(target, { root, fetch, now: () => clock.t });
    expect(asked).toBe(2);
    expect(readdirSync(path.join(root, "runtime"))).toEqual(["net-probe.json"]);
  });
});
