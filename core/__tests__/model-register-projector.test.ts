/**
 * Registering a GGUF that comes with a vision projector: both files go up as blobs and are named in one `files` map
 * (Ollama files the projector layer from the GGUF header), the loose copies are removed only after Ollama lists the
 * tag (and the projector only when `/api/show` confirms it), and a registration Ollama never finishes ends with a
 * reason. Stand-in server through the injected fetch, no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs") as {
  registerGguf: (
    name: string,
    file: string,
    onEvent?: (e: { status: string }) => void,
    signal?: AbortSignal,
    io?: Record<string, unknown>,
  ) => Promise<{
    ok: boolean;
    error?: string;
    code?: string;
    already?: boolean;
    projector?: boolean;
    removed?: string[];
  }>;
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
function files() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-reg-proj-"));
  dirs.push(dir);
  const model = path.join(dir, "vision-q4.gguf");
  const proj = path.join(dir, "mmproj-vision-f16.gguf");
  writeFileSync(model, "MODEL-BYTES");
  writeFileSync(proj, "PROJECTOR-BYTES");
  return { dir, model, proj };
}

type Call = { url: string; method: string; body?: unknown };
/** A stand-in Ollama: `shown` is what /api/show answers; a created tag is listed afterwards. */
function ollama(
  opts: { shown?: Record<string, unknown>; hang?: boolean; listAfter?: boolean } = {},
) {
  const calls: Call[] = [];
  let created = false;
  const fetch = async (
    url: string,
    init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
  ) => {
    const method = init.method || "GET";
    calls.push({ url, method, body: init.body });
    if (url.endsWith("/api/tags"))
      return new Response(
        JSON.stringify({
          models: created && opts.listAfter !== false ? [{ name: "vis:latest" }] : [],
        }),
      );
    if (url.includes("/api/blobs/") && method === "HEAD")
      return new Response(null, { status: 404 });
    if (url.includes("/api/blobs/") && method === "POST") {
      if (opts.hang)
        return new Promise<Response>((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }),
        );
      return new Response(null, { status: 201 });
    }
    if (url.endsWith("/api/create")) {
      created = true;
      return new Response('{"status":"success"}');
    }
    if (url.endsWith("/api/show")) return new Response(JSON.stringify(opts.shown || {}));
    return new Response(null, { status: 404 });
  };
  return { calls, fetch };
}
const reachable = async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}")) as typeof fetch;
  return () => {
    globalThis.fetch = real;
  };
};

describe("registerGguf with a vision projector", () => {
  it("uploads both files and names both in one create call", async () => {
    const restore = await reachable();
    try {
      const { model, proj } = files();
      const net = ollama({ shown: { projector_info: { arch: "clip" } } });
      const result = await download.registerGguf("vis", model, undefined, undefined, {
        fetch: net.fetch,
        mmproj: proj,
      });
      expect(result).toMatchObject({ ok: true, projector: true });
      const uploads = net.calls.filter((c) => c.method === "POST" && c.url.includes("/api/blobs/"));
      expect(uploads.map((c) => c.url.split("/").pop())).toEqual([
        sha("MODEL-BYTES"),
        sha("PROJECTOR-BYTES"),
      ]);
      const create = net.calls.find((c) => c.url.endsWith("/api/create"))!;
      expect(JSON.parse(String(create.body)).files).toEqual({
        "vision-q4.gguf": sha("MODEL-BYTES"),
        "mmproj-vision-f16.gguf": sha("PROJECTOR-BYTES"),
      });
    } finally {
      restore();
    }
  });

  it("removes both loose copies once the tag is listed and the projector is confirmed", async () => {
    const restore = await reachable();
    try {
      const { model, proj } = files();
      const net = ollama({ shown: { capabilities: ["completion", "vision"] } });
      const result = await download.registerGguf("vis", model, undefined, undefined, {
        fetch: net.fetch,
        mmproj: proj,
        removeSource: true,
      });
      expect(result.removed?.length).toBe(2);
      expect(existsSync(model) || existsSync(proj)).toBe(false);
    } finally {
      restore();
    }
  });

  it("keeps the projector copy when Ollama does not confirm it", async () => {
    const restore = await reachable();
    try {
      const { model, proj } = files();
      const net = ollama({ shown: { capabilities: ["completion"] } });
      const result = await download.registerGguf("vis", model, undefined, undefined, {
        fetch: net.fetch,
        mmproj: proj,
        removeSource: true,
      });
      expect(result).toMatchObject({ ok: true, projector: false });
      expect(existsSync(model)).toBe(false);
      expect(existsSync(proj)).toBe(true);
    } finally {
      restore();
    }
  });

  it("keeps every file when the tag is not listed after create, and without removeSource", async () => {
    const restore = await reachable();
    try {
      const a = files();
      await download.registerGguf("vis", a.model, undefined, undefined, {
        fetch: ollama({ listAfter: false, shown: { projector_info: {} } }).fetch,
        mmproj: a.proj,
        removeSource: true,
      });
      expect(existsSync(a.model) && existsSync(a.proj)).toBe(true);
      const b = files();
      await download.registerGguf("vis", b.model, undefined, undefined, {
        fetch: ollama({ shown: { projector_info: {} } }).fetch,
        mmproj: b.proj,
      });
      expect(existsSync(b.model) && existsSync(b.proj)).toBe(true);
    } finally {
      restore();
    }
  });

  it("ends a registration Ollama never finishes, with the reason", async () => {
    const restore = await reachable();
    try {
      const { model } = files();
      const result = await download.registerGguf("vis", model, undefined, undefined, {
        fetch: ollama({ hang: true }).fetch,
        timeoutMs: 60,
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("REGISTER_TIMEOUT");
      expect(result.error).toMatch(/did not finish importing vis/);
      expect(existsSync(model)).toBe(true);
    } finally {
      restore();
    }
  });
});
