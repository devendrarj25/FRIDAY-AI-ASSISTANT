/**
 * A download that dropped is continued, not restarted: the partial is asked for again with If-Range (so a file that
 * changed meanwhile comes back whole), the same address is retried before another road, and a verified file already at
 * the destination is never fetched again. Fixtures only: no network.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = Record<string, unknown>;
const pr = require_("../../electron/pin-resolver.cjs") as {
  fetchToFile: (u: string, d: string, o: Json) => Promise<{ bytes: number; sha256: string }>;
  download: (resolved: Json, o?: Json) => Promise<Json & { ok: boolean; reused?: boolean }>;
};

const roots: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "pin-resume-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});
const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const URL_ = "https://github.com/o/r/releases/download/v1/tool.bin";
const BODY = Buffer.alloc(300_000);
for (let i = 0; i < BODY.length; i += 1) BODY[i] = (i * 7 + (i >> 8)) & 255;

type Ask = { range: string; ifRange: string };
/** A server that cuts the first answer after `cutAt` bytes, then serves ranges. `etag` is its validator. */
function server(
  asked: Ask[],
  opts: { cutAt?: number; etag?: string; ignoreIfRange?: boolean } = {},
) {
  let calls = 0;
  return async (_url: string, init: { headers: Record<string, string> }) => {
    calls += 1;
    const range = /^bytes=(\d+)-$/.exec(init.headers["range"] || "");
    asked.push({ range: init.headers["range"] || "", ifRange: init.headers["if-range"] || "" });
    const headers: Record<string, string> = opts.etag ? { etag: opts.etag } : {};
    if (range) {
      const from = Number(range[1]);
      const matches = !init.headers["if-range"] || init.headers["if-range"] === opts.etag;
      if (matches || opts.ignoreIfRange === false) {
        return new Response(new Uint8Array(BODY.subarray(from)), {
          status: 206,
          headers: {
            ...headers,
            "content-range": `bytes ${from}-${BODY.length - 1}/${BODY.length}`,
          },
        });
      }
      return new Response(new Uint8Array(BODY), { status: 200, headers });
    }
    if (calls === 1 && opts.cutAt) {
      const cut = BODY.subarray(0, opts.cutAt);
      let sent = false;
      const stream = new ReadableStream({
        pull(controller) {
          // The bytes are delivered first, the drop comes on the next read (an error would discard queued bytes).
          if (!sent) {
            sent = true;
            controller.enqueue(new Uint8Array(cut));
          } else controller.error(new Error("terminated"));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { ...headers, "content-length": String(BODY.length) },
      });
    }
    return new Response(new Uint8Array(BODY), { status: 200, headers });
  };
}

describe("fetchToFile resumes the same address", () => {
  it("retries the cut address, resumes with Range and If-Range, and hashes the whole file", async () => {
    const asked: Ask[] = [];
    const dest = join(fresh(), "tool.bin");
    const got = await pr.fetchToFile(URL_, dest, {
      fetchImpl: server(asked, { cutAt: 100_000, etag: '"v1"' }),
      extraHosts: ["github.com"],
      sameUrlRetries: 2,
      retryPauseMs: () => 0,
      sleep: async () => {},
    });
    expect(asked[0]).toEqual({ range: "", ifRange: "" });
    expect(asked[1]!.range).toMatch(/^bytes=\d+-$/);
    expect(asked[1]!.ifRange).toBe('"v1"');
    expect(got.sha256).toBe(sha(BODY));
    expect(readFileSync(dest).equals(BODY)).toBe(true);
    // The partial and its validator file are gone once the file is whole.
    expect(readdirSync(join(dest, "..")).filter((n) => n.startsWith(".pin-"))).toEqual([]);
  });

  it("a file that changed meanwhile (the server answers 200) is taken whole, never spliced", async () => {
    const asked: Ask[] = [];
    const dest = join(fresh(), "tool.bin");
    // First answer carries etag A and is cut; the resume is answered by a server that now has etag B.
    let first = true;
    const fetchImpl = async (u: string, init: { headers: Record<string, string> }) => {
      if (first) {
        first = false;
        return server(asked, { cutAt: 90_000, etag: '"A"' })(u, init);
      }
      return server(asked, { etag: '"B"' })(u, init);
    };
    const got = await pr.fetchToFile(URL_, dest, {
      fetchImpl,
      extraHosts: ["github.com"],
      sameUrlRetries: 2,
      retryPauseMs: () => 0,
      sleep: async () => {},
    });
    expect(asked[1]!.ifRange).toBe('"A"');
    expect(got.sha256).toBe(sha(BODY));
    expect(readFileSync(dest).equals(BODY)).toBe(true);
  });

  it("a body that closes cleanly before its size is a drop: the same address is asked again with Range", async () => {
    const asked: Ask[] = [];
    const dest = join(fresh(), "tool.bin");
    let calls = 0;
    // No content-length and no error: the first answer simply ends at 90 000 bytes.
    const fetchImpl = async (u: string, init: { headers: Record<string, string> }) => {
      calls += 1;
      if (calls === 1) {
        asked.push({ range: "", ifRange: "" });
        return new Response(new Uint8Array(BODY.subarray(0, 90_000)), { status: 200 });
      }
      return server(asked, { etag: '"v1"' })(u, init);
    };
    const got = await pr.fetchToFile(URL_, dest, {
      fetchImpl,
      extraHosts: ["github.com"],
      expectedSize: BODY.length,
      sameUrlRetries: 2,
      retryPauseMs: () => 0,
      sleep: async () => {},
    });
    expect(calls).toBe(2);
    expect(asked[1]!.range).toMatch(/^bytes=90000-$/);
    expect(got.sha256).toBe(sha(BODY));
    expect(readFileSync(dest).equals(BODY)).toBe(true);
  });

  it("does not retry a refusal, only a drop", async () => {
    let calls = 0;
    await expect(
      pr.fetchToFile(URL_, join(fresh(), "x.bin"), {
        fetchImpl: async () => {
          calls += 1;
          return new Response("", { status: 404 });
        },
        extraHosts: ["github.com"],
        sameUrlRetries: 2,
        retryPauseMs: () => 0,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/404/);
    expect(calls).toBe(1);
  });
});

describe("the bytes of a resumed fetch reach the run counter once", () => {
  const runBytes = require_("../../electron/run-bytes.cjs") as {
    read: (o: { root: string; runId: string }) => {
      total: number;
      engines: Record<string, number>;
    };
  };
  const saved = { id: process.env["FRIDAY_RUN_ID"], root: process.env["FRIDAY_ROOT"] };
  afterEach(() => {
    if (saved.id === undefined) delete process.env["FRIDAY_RUN_ID"];
    else process.env["FRIDAY_RUN_ID"] = saved.id;
    if (saved.root === undefined) delete process.env["FRIDAY_ROOT"];
    else process.env["FRIDAY_ROOT"] = saved.root;
  });
  const fetchCut = async (root: string) => {
    await pr.fetchToFile(URL_, join(root, "tool.bin"), {
      fetchImpl: server([], { cutAt: 100_000, etag: '"v1"' }),
      extraHosts: ["github.com"],
      sameUrlRetries: 2,
      retryPauseMs: () => 0,
      sleep: async () => {},
    });
  };

  it("counts the cut bytes and the continuation, never a byte twice", async () => {
    const root = fresh();
    process.env["FRIDAY_RUN_ID"] = "run-pin";
    process.env["FRIDAY_ROOT"] = root;
    await fetchCut(root);
    const record = runBytes.read({ root, runId: "run-pin" });
    expect(record.total).toBe(BODY.length);
    expect(record.engines["pin-resolver"]).toBe(BODY.length);
  });

  it("keeps no record outside a setup run (no run id)", async () => {
    const root = fresh();
    delete process.env["FRIDAY_RUN_ID"];
    process.env["FRIDAY_ROOT"] = root;
    await fetchCut(root);
    expect(existsSync(join(root, "runtime", "run-bytes.json"))).toBe(false);
  });
});

describe("a server that answers busy is asked once more, then the next road is tried", () => {
  it("a 503 is asked twice in all, with a short pause", async () => {
    let calls = 0;
    const pauses: number[] = [];
    await expect(
      pr.fetchToFile(URL_, join(fresh(), "busy.bin"), {
        fetchImpl: async () => {
          calls += 1;
          return new Response("", { status: 503 });
        },
        extraHosts: ["github.com"],
        sameUrlRetries: 4,
        retryPauseMs: (n: number) => 1000 * 2 ** n,
        sleep: async (ms: number) => void pauses.push(ms),
      }),
    ).rejects.toThrow(/503/);
    expect(calls).toBe(2);
    expect(pauses).toEqual([400]);
  });
});

describe("download reuses a verified file before any network call", () => {
  const resolved: Json = {
    id: "Tool",
    ok: true,
    version: "1.0.0",
    url: URL_,
    sha256: sha(BODY),
    digestSource: "official",
    size: BODY.length,
  };

  it("a file whose hash and size match is kept: no fetch, reused true", async () => {
    const dir = fresh();
    const dest = join(dir, "tool.bin");
    writeFileSync(dest, BODY);
    let calls = 0;
    const got = await pr.download(resolved, {
      dest,
      root: fresh(),
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status: 500 });
      },
    });
    expect(got.ok).toBe(true);
    expect(got.reused).toBe(true);
    expect(calls).toBe(0);
    expect(readFileSync(dest).equals(BODY)).toBe(true);
  });

  it("a file of the wrong content is fetched again and replaced", async () => {
    const dir = fresh();
    const dest = join(dir, "tool.bin");
    writeFileSync(dest, Buffer.from("half of a file"));
    const asked: Ask[] = [];
    const got = await pr.download(resolved, { dest, root: fresh(), fetchImpl: server(asked) });
    expect(got.ok).toBe(true);
    expect(got.reused).toBeUndefined();
    expect(asked.length).toBeGreaterThan(0);
    expect(readFileSync(dest).equals(BODY)).toBe(true);
  });

  it("a reused file still goes through the signature check", async () => {
    const dest = join(fresh(), "tool.bin");
    writeFileSync(dest, BODY);
    const got = await pr.download(
      { ...resolved, publisher: "Somebody" },
      {
        dest,
        root: fresh(),
        fetchImpl: async () => new Response("", { status: 500 }),
        verifySignature: async () => ({ ok: false, reason: "not signed", signer: "" }),
      },
    );
    expect(got.ok).toBe(false);
    expect(String(got["reason"])).toMatch(/signature was refused/);
    // The checked file is the user's verified file and is not deleted by a refusal.
    expect(existsSync(dest)).toBe(true);
  });
});
