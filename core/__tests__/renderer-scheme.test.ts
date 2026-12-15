/**
 * The `friday://app/...` file server (electron/renderer.cjs): the bundle is listed once, files are streamed through the
 * file loader with a read fallback, every answer carries Last-Modified and an ETag, hashed assets are immutable and the
 * shell document stays `no-cache` with its CSP header, and nothing leaves the bundle. An in-memory tree stands in for
 * the disk, and its synchronous calls throw, so a request that touches the disk synchronously fails the test.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const loader = require_("../../electron/renderer.cjs") as {
  createHandler: (o: Record<string, unknown>) => (request: { url: string }) => Promise<Response>;
};

const DIR = path.join(path.sep, "app", "dist-desktop");
const MTIME = Date.UTC(2026, 11, 15, 8, 0, 0);

function tree(files: Record<string, string>) {
  const calls = { readdir: 0, stat: 0, readFile: 0, fetched: [] as string[] };
  const entry = (name: string, dir: boolean) => ({ name, isDirectory: () => dir });
  const abs = (rel: string) => path.join(DIR, rel);
  const content = (target: string) =>
    files[path.relative(DIR, target).split(path.sep).join("/")] ?? "";
  const exists = (target: string) => Object.keys(files).some((rel) => abs(rel) === target);
  const dirs = (target: string) =>
    Object.keys(files).some((rel) => abs(rel).startsWith(target + path.sep));
  const forbidden = () => {
    throw new Error("synchronous disk access in a request");
  };
  const fsApi = {
    existsSync: forbidden,
    statSync: forbidden,
    readFileSync: forbidden,
    promises: {
      async readdir(target: string) {
        calls.readdir += 1;
        const names = new Map<string, boolean>();
        for (const rel of Object.keys(files)) {
          const full = abs(rel);
          if (!full.startsWith(target + path.sep)) continue;
          const [head = "", ...rest] = full.slice(target.length + 1).split(path.sep);
          names.set(head, rest.length > 0);
        }
        return [...names].map(([name, dir]) => entry(name, dir));
      },
      async stat(target: string) {
        calls.stat += 1;
        if (exists(target))
          return {
            size: content(target).length,
            mtimeMs: MTIME,
            isFile: () => true,
          };
        if (dirs(target)) return { size: 0, mtimeMs: MTIME, isFile: () => false };
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
      async readFile(target: string) {
        calls.readFile += 1;
        return Buffer.from(content(target));
      },
    },
  };
  return { fsApi, calls };
}

const BUNDLE = {
  "index.html": "<html></html>",
  "assets/index-DxY12abc.js": "export {}",
  "assets/index-DxY12abc.js.map": "{}",
  "assets/Page-yWyaD-4x.css": "a{}",
  "assets/plain.js": "export {}",
  "character/friday/pose.png": "png",
};

function handlerFor(files: Record<string, string>, fetchFile?: (url: string) => Promise<unknown>) {
  const { fsApi, calls } = tree(files);
  const handler = loader.createHandler({
    dir: DIR,
    fsApi,
    log: () => undefined,
    ...(fetchFile ? { fetchFile } : {}),
  });
  const get = (url: string) => handler({ url });
  return { get, calls };
}

const streamed = (calls: string[]) => async (url: string) => {
  calls.push(url);
  return new Response("streamed body");
};

describe("friday://app file server", () => {
  it("marks content-hashed assets immutable and keeps the shell document and plain files revalidating", async () => {
    const { get } = handlerFor(BUNDLE, streamed([]));
    for (const asset of [
      "assets/index-DxY12abc.js",
      "assets/index-DxY12abc.js.map",
      "assets/Page-yWyaD-4x.css",
    ]) {
      const res = await get(`friday://app/${asset}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    }
    for (const plain of ["/", "/index.html", "/assets/plain.js", "/character/friday/pose.png"]) {
      const res = await get(`friday://app${plain}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-cache");
    }
  });

  it("gives every answer a Last-Modified and an ETag, and the right type", async () => {
    const { get } = handlerFor(BUNDLE, streamed([]));
    const js = await get("friday://app/assets/index-DxY12abc.js");
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(js.headers.get("last-modified")).toBe(new Date(MTIME).toUTCString());
    expect(js.headers.get("etag")).toBe(
      `"${"export {}".length.toString(16)}-${MTIME.toString(16)}"`,
    );
    const css = await get("friday://app/assets/Page-yWyaD-4x.css");
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(css.headers.get("etag")).not.toBe(js.headers.get("etag"));
  });

  it("keeps the report-only CSP header on the shell document and puts none on scripts", async () => {
    const csp = require_("../../electron/csp.cjs") as {
      headerName: () => string;
      reportOnlyHeader: () => string;
    };
    const { get } = handlerFor(BUNDLE, streamed([]));
    const shell = await get("friday://app/index.html");
    expect(shell.headers.get(csp.headerName())).toBe(csp.reportOnlyHeader());
    // A client-routed URL (no file on disk) is the shell document as well.
    const routed = await get("friday://app/library/books");
    expect(routed.status).toBe(200);
    expect(routed.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(routed.headers.get(csp.headerName())).toBe(csp.reportOnlyHeader());
    expect(routed.headers.get("cache-control")).toBe("no-cache");
    const script = await get("friday://app/assets/plain.js");
    expect(script.headers.get(csp.headerName())).toBeNull();
  });

  it("answers 404 for a missing asset instead of the shell document, and never leaves the bundle", async () => {
    const urls: string[] = [];
    const { get } = handlerFor(BUNDLE, streamed(urls));
    expect((await get("friday://app/assets/gone-AAAAAAAA.js")).status).toBe(404);
    for (const attempt of [
      "friday://app/..%2f..%2fetc%2fpasswd",
      "friday://app/%2e%2e%2f%2e%2e%2fsecret.txt",
      "friday://app/..%5c..%5csecret.txt",
      "friday://app/assets%00/x.js",
      "friday://app/%2f%2e%2e%2f",
    ]) {
      const res = await get(attempt);
      // Either the shell document (a client route) or a refusal; never a file from outside the bundle.
      expect([200, 404]).toContain(res.status);
      if (res.status === 200) expect(res.headers.get("content-type")).toContain("text/html");
    }
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      // A file URL carries the drive on Windows ("D:\app\dist-desktop"), so compare with the resolved bundle folder.
      expect(fileURLToPath(url).startsWith(path.resolve(DIR) + path.sep)).toBe(true);
    }
    const nul = await get("friday://app/assets%00/x.js");
    expect(nul.status).toBe(404);
  });

  it("streams through the file loader first, and reads the file itself when the loader cannot", async () => {
    const urls: string[] = [];
    const ok = handlerFor(BUNDLE, streamed(urls));
    const res = await ok.get("friday://app/assets/index-DxY12abc.js");
    expect(await res.text()).toBe("streamed body");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^file:\/\/.*dist-desktop\/assets\/index-DxY12abc\.js$/);
    expect(ok.calls.readFile).toBe(0);

    for (const failing of [
      async () => {
        throw new Error("net::ERR_FILE_NOT_FOUND");
      },
      async () => new Response("nope", { status: 404 }),
    ]) {
      const fallback = handlerFor(BUNDLE, failing);
      const out = await fallback.get("friday://app/assets/index-DxY12abc.js");
      expect(out.status).toBe(200);
      expect(await out.text()).toBe("export {}");
      expect(fallback.calls.readFile).toBe(1);
    }
  });

  it("lists the bundle once and never touches the disk synchronously, however many requests come", async () => {
    const { get, calls } = handlerFor(BUNDLE, streamed([]));
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => get(`friday://app/assets/index-DxY12abc.js?n=${i}`)),
    );
    await get("friday://app/index.html");
    // Directories: dist-desktop, assets, character, character/friday. One stat per file, all at the listing.
    expect(calls.readdir).toBe(4);
    expect(calls.stat).toBe(Object.keys(BUNDLE).length);
  });

  it("finds a file that appeared after the listing with one asynchronous check", async () => {
    const files: Record<string, string> = { ...BUNDLE };
    const { get, calls } = handlerFor(files, streamed([]));
    expect((await get("friday://app/assets/late.js")).status).toBe(404);
    files["assets/late.js"] = "export {}";
    const before = calls.stat;
    expect((await get("friday://app/assets/late.js")).status).toBe(200);
    expect(calls.stat - before).toBe(1);
  });

  it("the request handler source has no synchronous file call and the scheme handler is the only registration", () => {
    const source = fs.readFileSync(path.join(root, "electron/renderer.cjs"), "utf8");
    const start = source.indexOf("function createHandler");
    const end = source.indexOf("let handlerInstalled");
    const handler = source.slice(start, end);
    expect(handler).not.toMatch(/Sync\(/);
    expect(handler).toContain("net.fetch(url)");
    expect(handler).toContain("withinBundle");
    expect(source.match(/protocol\.handle\(/g)).toHaveLength(1);
    expect(source.match(/registerSchemesAsPrivileged\(/g)).toHaveLength(1);
  });
});
