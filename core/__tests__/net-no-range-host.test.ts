/**
 * A host that ignores Range (ModelScope answers 200 to a Range GET and sends no length or accept-ranges on HEAD) is
 * found once and then read on one connection without a Range request: the probe of a file URL records `ranges`, a
 * refused range learned during a download is remembered for the run, and the fallback engine hands the transport
 * `noRange` with one connection. Loopback server and injected fetches only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const probe = require_("../../electron/net-probe.cjs");
const md = require_("../../electron/model-download.cjs");

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    server.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the probe records whether a host honours Range", () => {
  const ask = async (status: number, item: unknown) => {
    const fetch = async () => new Response(new Uint8Array(probe.PROBE_BYTES), { status });
    const out = await probe.probeHosts([item], { fetch, now: () => 1000 });
    return Object.values(out.hosts)[0] as { ok: boolean; ranges?: boolean };
  };
  const file = {
    host: "modelscope.cn",
    url: "https://modelscope.cn/models/x/resolve/master/f.bin",
  };

  it("ranges:false when a Range GET answers 200, ranges:true on 206", async () => {
    expect(await ask(200, file)).toMatchObject({ ok: true, ranges: false });
    expect(await ask(206, file)).toMatchObject({ ok: true, ranges: true });
  });

  it("says nothing about a bare host page", async () => {
    expect((await ask(200, "modelscope.cn")).ranges).toBeUndefined();
  });

  it("rangeless() reads the probe and what a download learned", () => {
    const facts: { hosts: Record<string, { ok: boolean; ranges?: boolean }> } = {
      hosts: { "a.example": { ok: true, ranges: false }, "b.example": { ok: true } },
    };
    expect(probe.rangeless(facts, "a.example")).toBe(true);
    expect(probe.rangeless(facts, "b.example")).toBe(false);
    probe.learnRangeless("c.example", facts);
    expect(probe.rangeless(undefined, "c.example")).toBe(true);
    expect(facts.hosts["c.example"]?.ranges).toBe(false);
  });
});

describe("the fallback engine and a host without Range", () => {
  const body = Buffer.alloc(26 * 1024 * 1024, 9); // above the parallel-range threshold
  async function rangeIgnoringServer() {
    const seen = { ranged: 0, plain: 0 };
    const server = createServer((req, res) => {
      if (req.method === "HEAD") {
        res.writeHead(200, { "content-length": String(body.length), "accept-ranges": "bytes" });
        return void res.end();
      }
      if (req.headers.range) seen.ranged += 1;
      else seen.plain += 1;
      res.writeHead(200, { "content-length": String(body.length) });
      res.end(body);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/f.bin`, seen };
  }
  const ctxFor = (url: string, dest: string, extra: Record<string, unknown> = {}) => ({
    url,
    dest,
    signal: new AbortController().signal,
    connections: md.MAX_SEGMENTS,
    stallMs: 5000,
    sha256: "",
    onBytes: () => {},
    ...extra,
  });

  it("learns the refused range once, then asks for no range at all", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-norange-"));
    dirs.push(dir);
    const { url, seen } = await rangeIgnoringServer();
    const learned: string[] = [];
    const first = path.join(dir, "one.bin");
    await md.engineTransfer(ctxFor(url, first, { onNoRange: () => learned.push("x") }));
    expect(learned).toEqual(["x"]);
    expect(readFileSync(`${first}.part`).equals(body)).toBe(true);
    const before = { ...seen };
    const second = path.join(dir, "two.bin");
    await md.engineTransfer(ctxFor(url, second, { noRange: true, connections: 1 }));
    expect(readFileSync(`${second}.part`).equals(body)).toBe(true);
    expect(seen.ranged).toBe(before.ranged);
    expect(seen.plain).toBe(before.plain + 1);
  });

  it("fetchWithFallback gives the transport one connection and noRange for a probed host", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-norange-"));
    dirs.push(dir);
    const run = async (hosts: Record<string, unknown>) => {
      const seen: Array<{ connections: number; noRange: boolean }> = [];
      const result = await md.fetchWithFallback(
        {
          id: "t",
          sources: [{ url: "https://huggingface.co/o/r/resolve/main/f.bin", kind: "official" }],
          destDir: dir,
          fileName: "f.bin",
          probe: { hosts },
        },
        {
          head: async () => ({ ok: true, size: 3 }),
          transfer: async (ctx: { connections: number; noRange?: boolean; part: string }) => {
            seen.push({ connections: ctx.connections, noRange: Boolean(ctx.noRange) });
            require_("node:fs").writeFileSync(ctx.part, "abc");
          },
          hashFile: async () => "",
        },
      );
      return { seen, result };
    };
    const ranged = await run({ "huggingface.co": { ok: true, ranges: true } });
    expect(ranged.seen[0]).toEqual({ connections: md.MAX_SEGMENTS, noRange: false });
    rmSync(path.join(dir, "f.bin"), { force: true });
    const rangeless = await run({ "huggingface.co": { ok: true, ranges: false } });
    expect(rangeless.seen[0]).toEqual({ connections: 1, noRange: true });
  });
});
