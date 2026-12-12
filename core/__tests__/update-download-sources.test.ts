/**
 * Downloading the update: the next official source takes over AT ONCE when one fails (a limit, a refusal, a server error,
 * a bad checksum), the owner's token only ever travels to api.github.com over https and never over a downgrade, a
 * re-uploaded file is not stitched together on resume, a drive that cannot hold an archive of unknown length is found
 * before the download, and an archive must be the commit that was checked. Real loopback servers, no internet.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const dl = require_("../../electron/resilient-download.cjs");
const sync = require_("../../electron/github-sync.cjs");

const BODY = Buffer.alloc(300_000, 7);
const SHA = crypto.createHash("sha256").update(BODY).digest("hex");
const servers: http.Server[] = [];
const dirs: string[] = [];

type Hit = {
  url?: string | undefined;
  auth?: string | undefined;
  range?: string | undefined;
  ifRange?: string | undefined;
};

function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  return new Promise<{
    url: string;
    hits: Hit[];
  }>((resolve) => {
    const hits: Hit[] = [];
    const server = http.createServer((req, res) => {
      hits.push({
        url: req.url,
        auth: req.headers.authorization,
        range: req.headers.range as string | undefined,
        ifRange: req.headers["if-range"] as string | undefined,
      });
      handler(req, res);
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () =>
      resolve({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, hits }),
    );
  });
}
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "friday-dls-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const send = (res: http.ServerResponse, body = BODY, headers: Record<string, string> = {}) => {
  res.writeHead(200, { "content-length": String(body.length), ...headers });
  res.end(body);
};
const fast = { attempts: 3, backoffMs: [1], sleep: async () => {}, stallMs: 5000 };

describe("the next official source takes over at once", () => {
  for (const [name, handler] of [
    [
      "429 with a long Retry-After",
      (_q: http.IncomingMessage, r: http.ServerResponse) => {
        r.writeHead(429, { "retry-after": "30" });
        r.end();
      },
    ],
    [
      "403 refused",
      (_q: http.IncomingMessage, r: http.ServerResponse) => {
        r.writeHead(403);
        r.end();
      },
    ],
    [
      "503",
      (_q: http.IncomingMessage, r: http.ServerResponse) => {
        r.writeHead(503);
        r.end();
      },
    ],
  ] as const) {
    it(`${name} on the first source: the second serves the file, the digest is still checked, no wait`, async () => {
      const a = await serve(handler);
      const b = await serve((_q, r) => send(r));
      const dest = path.join(tmp(), "f.bin");
      const events: Array<{ source?: string }> = [];
      const t0 = Date.now();
      const got = await dl.downloadToFile({
        url: `${a.url}/x`,
        alternates: [{ url: `${b.url}/y`, token: "" }],
        dest,
        ...fast,
        sleep: async () => {
          throw new Error("must not wait");
        },
        onProgress: (e: { source?: string }) => events.push(e),
        validate: async (file: string) =>
          crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") === SHA
            ? ""
            : "Checksum mismatch",
      });
      expect(got.ok).toBe(true);
      expect(Date.now() - t0).toBeLessThan(2500);
      expect(fs.readFileSync(dest).equals(BODY)).toBe(true);
      expect(got.source).toBe(new URL(b.url).host);
      expect(got.sourcesTried).toEqual([new URL(a.url).host, new URL(b.url).host]);
      expect(events.some((e) => e.source === new URL(b.url).host)).toBe(true);
    });
  }

  it("a checksum mismatch from the first source is retried from the second", async () => {
    const a = await serve((_q, r) => send(r, Buffer.alloc(300_000, 9)));
    const b = await serve((_q, r) => send(r));
    const dest = path.join(tmp(), "f.bin");
    const got = await dl.downloadToFile({
      url: a.url,
      alternates: [{ url: b.url }],
      dest,
      ...fast,
      validate: async (file: string) =>
        crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") === SHA
          ? ""
          : "Checksum mismatch",
    });
    expect(got.ok).toBe(true);
    expect(fs.readFileSync(dest).equals(BODY)).toBe(true);
  });

  it("when every source fails the FIRST cause is reported and every host is named", async () => {
    const a = await serve((_q, r) => {
      r.writeHead(401);
      r.end();
    });
    const b = await serve((_q, r) => {
      r.writeHead(404);
      r.end();
    });
    const got = await dl.downloadToFile({
      url: a.url,
      alternates: [{ url: b.url }],
      dest: path.join(tmp(), "f"),
      ...fast,
    });
    expect(got.ok).toBe(false);
    expect(got.error).toMatch(/refused the download/);
    expect(got.sourcesTried).toHaveLength(2);
  });

  it("a cancel never switches source", async () => {
    const a = await serve((_q, r) => {
      r.writeHead(503);
      r.end();
    });
    const b = await serve((_q, r) => send(r));
    const ctl = new AbortController();
    ctl.abort();
    const got = await dl.downloadToFile({
      url: a.url,
      alternates: [{ url: b.url }],
      dest: path.join(tmp(), "f"),
      signal: ctl.signal,
      ...fast,
    });
    expect(got.cancelled).toBe(true);
    expect(b.hits).toHaveLength(0);
  });
});

describe("the token only goes where it belongs", () => {
  it("authAllowed: same host, same scheme; a downgrade or another host never", () => {
    expect(dl.authAllowed("https://api.github.com/a", "https://api.github.com/b")).toBe(true);
    expect(dl.authAllowed("https://api.github.com/a", "http://api.github.com/b")).toBe(false);
    expect(
      dl.authAllowed("https://api.github.com/a", "https://objects.githubusercontent.com/b"),
    ).toBe(false);
    expect(dl.authAllowed("https://api.github.com/a", "https://evil.example/b")).toBe(false);
  });

  it("a redirect to another host drops it for good, even if a later hop returns to the first host", async () => {
    const seen: Array<{ url: string; auth: boolean }> = [];
    const chain: Record<string, { status: number; location?: string }> = {
      "https://api.github.com/f": { status: 302, location: "https://cdn.example/f" },
      "https://cdn.example/f": { status: 302, location: "https://api.github.com/back" },
      "https://api.github.com/back": { status: 200 },
    };
    const res = await dl.followRedirects("https://api.github.com/f", {
      auth: { authorization: "Bearer SECRET" },
      fetchImpl: async (url: string, init: { headers: Record<string, string> }) => {
        seen.push({ url, auth: Boolean(init.headers["authorization"]) });
        const hop = chain[url]!;
        return {
          status: hop.status,
          headers: { get: (n: string) => (n === "location" ? hop.location : null) },
          body: null,
        };
      },
    });
    expect(res.status).toBe(200);
    expect(seen).toEqual([
      { url: "https://api.github.com/f", auth: true },
      { url: "https://cdn.example/f", auth: false },
      { url: "https://api.github.com/back", auth: false },
    ]);
  });

  it("only https://api.github.com ever gets a download token (tokenForUrl), and the sources order follows private/public", () => {
    expect(sync.tokenForUrl("https://api.github.com/repos/o/r/releases/assets/1", "t")).toBe("t");
    expect(sync.tokenForUrl("http://api.github.com/x", "t")).toBe("");
    expect(sync.tokenForUrl("https://github.com/o/r/releases/download/v1/a.exe", "t")).toBe("");
    expect(sync.tokenForUrl("https://evil.example/a", "t")).toBe("");
    const asset = {
      url: "https://github.com/o/r/releases/download/v1/a.exe",
      apiUrl: "https://api.github.com/repos/o/r/releases/assets/9",
      id: 9,
    };
    const priv = sync.assetSources(asset, "o/r", "tok");
    expect(priv.map((s: { url: string }) => new URL(s.url).host)).toEqual([
      "api.github.com",
      "github.com",
    ]);
    expect(priv[0].token).toBe("tok");
    expect(priv[1].token).toBe("");
    const pub = sync.assetSources(asset, "o/r", "");
    expect(pub.map((s: { url: string }) => new URL(s.url).host)).toEqual([
      "github.com",
      "api.github.com",
    ]);
    expect(pub.every((s: { token: string }) => s.token === "")).toBe(true);
  });

  it("an error text never contains the token that was sent", async () => {
    const a = await serve((_q, r) => {
      r.writeHead(403);
      r.end("nope");
    });
    const got = await dl.downloadToFile({
      url: a.url,
      token: "ghp_neverprint",
      dest: path.join(tmp(), "f"),
      ...fast,
    });
    expect(got.ok).toBe(false);
    expect(JSON.stringify(got)).not.toContain("ghp_neverprint");
    // loopback is http on the same host: the engine's own rule sends it to the first host only
    expect(a.hits[0]?.auth).toBe("Bearer ghp_neverprint");
  });
});

describe("resuming and room on the drive", () => {
  it("a resumed download sends If-Range with the saved ETag, and a re-uploaded file comes whole, not stitched", async () => {
    const dir = tmp();
    const dest = path.join(dir, "f.bin");
    const first = Buffer.alloc(300_000, 1);
    const second = Buffer.alloc(300_000, 2);
    let version = 0;
    const s = await serve((req, res) => {
      const body = version === 0 ? first : second;
      const etag = `"v${version}"`;
      if (version === 0 && !req.headers.range) {
        // the connection dies halfway: 100 KB arrive
        res.writeHead(200, { "content-length": String(body.length), etag });
        res.write(body.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 60));
        return;
      }
      if (req.headers.range && req.headers["if-range"] === etag) {
        const from = Number(/bytes=(\d+)-/.exec(String(req.headers.range))![1]);
        res.writeHead(206, {
          "content-range": `bytes ${from}-${body.length - 1}/${body.length}`,
          "content-length": String(body.length - from),
          etag,
        });
        res.end(body.subarray(from));
        return;
      }
      // If-Range does not match (the asset was re-uploaded): the whole new file
      send(res, body, { etag });
    });
    const part = `${dest}.part`;
    const cut = await dl.downloadToFile({ url: s.url, dest, ...fast, attempts: 1 });
    expect(cut.ok).toBe(false);
    expect(fs.statSync(part).size).toBeGreaterThan(0);
    expect(fs.readFileSync(`${part}.etag`, "utf8")).toBe('"v0"');
    version = 1; // re-uploaded under the same name
    const done = await dl.downloadToFile({ url: s.url, dest, expectedBytes: 300_000, ...fast });
    expect(done.ok).toBe(true);
    expect(fs.readFileSync(dest).equals(second)).toBe(true);
    expect(s.hits.some((h) => h.ifRange === '"v0"')).toBe(true);
    expect(fs.existsSync(`${part}.etag`)).toBe(false);
  });

  it("an archive of unknown length is checked against the drive BEFORE it is written (the estimate counts)", async () => {
    const s = await serve((_q, r) => {
      r.writeHead(200);
      r.end(BODY);
    });
    const got = await dl.downloadToFile({
      url: s.url,
      dest: path.join(tmp(), "z.zip"),
      estimatedBytes: 500 * 1048576,
      freeSpace: async () => 100 * 1048576,
      ...fast,
    });
    expect(got.ok).toBe(false);
    expect(got.code).toBe("ENOSPC");
    expect(got.error).toMatch(/Not enough free disk space/);
  });

  it("a full disk never switches source", async () => {
    const a = await serve((_q, r) => {
      r.writeHead(200, { "content-length": String(BODY.length) });
      r.end(BODY);
    });
    const b = await serve((_q, r) => send(r));
    const got = await dl.downloadToFile({
      url: a.url,
      alternates: [{ url: b.url }],
      dest: path.join(tmp(), "z.bin"),
      freeSpace: async () => 1,
      ...fast,
    });
    expect(got.code).toBe("ENOSPC");
    expect(b.hits).toHaveLength(0);
  });
});

describe("an archive is the commit that was checked", () => {
  const zipWithComment = (comment: string) => {
    const eocd = Buffer.alloc(22 + comment.length);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(comment.length, 20);
    eocd.write(comment, 22, "latin1");
    const file = path.join(tmp(), "a.zip");
    fs.writeFileSync(file, eocd);
    return file;
  };
  const commit = "1234567890abcdef1234567890abcdef12345678";

  it("reads the full commit id GitHub writes into the zip comment", () => {
    expect(dl.archiveCommit(zipWithComment(commit))).toBe(commit);
  });
  it("accepts the right commit, refuses another, and accepts what it cannot judge", () => {
    expect(dl.archiveCommitProblem(zipWithComment(commit), commit)).toBe("");
    expect(dl.archiveCommitProblem(zipWithComment(commit), "f".repeat(40))).toMatch(
      /not the commit that was checked/,
    );
    expect(dl.archiveCommitProblem(zipWithComment(""), commit)).toBe("");
    expect(dl.archiveCommitProblem(zipWithComment(commit), "v1.2.5.8")).toBe("");
  });
  it("source archive addresses: a saved token starts at the API and ends at the token-free ones", () => {
    const withToken = sync.sourceArchiveSources({ repo: "o/r", token: "t" }, "v1.0");
    expect(withToken.map((s: { url: string }) => new URL(s.url).host)).toEqual([
      "api.github.com",
      "github.com",
      "codeload.github.com",
    ]);
    const without = sync.sourceArchiveSources({ repo: "o/r", token: "" }, commit);
    expect(without.map((s: { url: string }) => new URL(s.url).host)).toEqual([
      "github.com",
      "codeload.github.com",
      "api.github.com",
    ]);
    expect(without[0].url).toBe(`https://github.com/o/r/archive/${commit}.zip`);
  });
});

describe("an installer on disk is reused only when it is proven", () => {
  it("no published digest and no record of a verified download: it is downloaded again", async () => {
    const root = tmp();
    const dir = path.join(root, "updates", "installers");
    fs.mkdirSync(dir, { recursive: true });
    const name = "FRIDAY-Setup-9.9.9.9.exe";
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(4096, 5));
    let calls = 0;
    const out = await sync.downloadInstaller({
      root,
      url: "https://github.com/o/r/releases/download/v9/FRIDAY-Setup-9.9.9.9.exe",
      name,
      repo: "o/r",
      sha256: "",
      downloader: async (o: { dest: string }) => {
        calls += 1;
        fs.writeFileSync(o.dest, Buffer.alloc(4096, 6));
        return {
          ok: true,
          file: o.dest,
          bytes: 4096,
          attempts: 1,
          source: "github.com",
          sourcesTried: ["github.com"],
        };
      },
    });
    expect(calls).toBe(1);
    expect(out).toMatchObject({ ok: true, source: "github.com" });
    // the verified download left its digest, so the next time the file is proven and reused
    const again = await sync.downloadInstaller({
      root,
      url: "https://github.com/o/r/releases/download/v9/FRIDAY-Setup-9.9.9.9.exe",
      name,
      repo: "o/r",
      sha256: "",
      downloader: async () => {
        throw new Error("must not download");
      },
    });
    expect(again).toMatchObject({ ok: true, reused: true });
  });
});
