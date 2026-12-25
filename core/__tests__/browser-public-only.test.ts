/**
 * A toolkit's web address may not end on this PC or the home network, not even for one request: redirects of a page and of
 * a download are followed by hand with a check before each address, and a hidden page's own requests are checked too. The
 * owner's Browser page passes no check and still opens a local address.
 */
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = any;
const browser = require_("../../electron/browser.cjs") as Json;
const { createRuntime } = require_("../../electron/toolkit-runtime.cjs") as Json;

let base = "";
let home = "";
let asked: string[] = [];
let server: http.Server;
let root = "";
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-public-"));
  asked = [];
  server = http.createServer((req, res) => {
    const url = String(req.url);
    asked.push(url);
    const to = (location: string) => res.writeHead(302, { location }).end();
    if (url === "/to-home") return to(`${home}/router`);
    if (url === "/two") return to("/one");
    if (url === "/one") return to("/page");
    if (url === "/loop") return to("/loop");
    if (url === "/router") return res.end("<title>router</title>the router's page");
    res.setHeader("content-type", "text/html");
    return res.end(
      '<title>Public</title><p>public text of the page</p><a href="/next">next page</a>',
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  // The same server under two names: 127.0.0.1 plays the public site, localhost the home network.
  base = `http://127.0.0.1:${port}`;
  home = `http://localhost:${port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  fs.rmSync(root, { recursive: true, force: true });
});
const HOME = "localhost is on this PC or the local network, which toolkits do not reach.";
const checkUrl = vi.fn(async (url: string) =>
  new URL(url).hostname === "localhost" ? HOME : null,
);

describe("a page or a download for a toolkit", () => {
  it("never sends the request a redirect points home with", async () => {
    const page = await browser.open(`${base}/to-home`, { checkUrl });
    expect(page).toMatchObject({ ok: false, blocked: true, url: `${home}/router`, error: HOME });
    const file = await browser.download(`${base}/to-home`, { root, name: "a.txt", checkUrl });
    expect(file).toMatchObject({ ok: false, blocked: true, error: HOME });
    expect(asked).toEqual(["/to-home", "/to-home"]);
    expect(fs.existsSync(path.join(root, "downloads", "a.txt"))).toBe(false);
  });

  it("follows public redirects, checks every hop and says where it ended", async () => {
    checkUrl.mockClear();
    const page = await browser.open(`${base}/two`, { checkUrl });
    expect(page).toMatchObject({
      ok: true,
      url: `${base}/page`,
      title: "Public",
      redirected: true,
    });
    expect(page.links).toEqual([{ label: "next page", url: `${base}/next` }]);
    expect(checkUrl.mock.calls.map(([url]) => url)).toEqual(
      ["/two", "/one", "/page"].map((p) => base + p),
    );
    const file = await browser.download(`${base}/two`, { root, name: "b.html", checkUrl });
    expect(file.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "downloads", "b.html"), "utf8")).toContain(
      "public text",
    );
  });

  it("gives up on a circle of redirects, and lets the request answer for a name nobody can look up", async () => {
    expect((await browser.open(`${base}/loop`, { checkUrl })).error).toMatch(/Too many redirects/);
    expect(asked.length).toBeLessThan(15);
    const unknown = async () => "Could not find 127.0.0.1.";
    expect((await browser.open(`${base}/page`, { checkUrl: unknown })).ok).toBe(true);
  });

  it("uses the toolkits' own check as it is", async () => {
    const got = await browser.open(`${base}/page`, { checkUrl: createRuntime().checkUrl });
    expect(got).toMatchObject({ ok: false, blocked: true });
    expect(asked).toEqual([]);
  });

  it("leaves the owner's Browser page as it was, on a local address too", async () => {
    expect(await browser.open(`${base}/to-home`)).toMatchObject({ ok: true, title: "router" });
    expect((await browser.download(`${home}/router`, { root, name: "c.txt" })).ok).toBe(true);
  });
});

describe("a hidden window for a toolkit", () => {
  const page = (id: number) => {
    const session = { webRequest: { onBeforeRequest: vi.fn() } };
    const once = new Map<string, () => void>();
    const contents: Json = {
      id,
      session,
      once: (name: string, fn: () => void) => once.set(name, fn),
      setWindowOpenHandler: vi.fn(),
    };
    return { win: { webContents: contents }, session, once, contents };
  };
  const ask = (session: Json, details: Json) =>
    new Promise<Json>((done) => session.webRequest.onBeforeRequest.mock.calls[0][0](details, done));

  it("stops every request to a home address, and touches no other page", async () => {
    const { win, session, once, contents } = page(71);
    const guard = browser.guardWindow(win, checkUrl);
    const send = (url: string, resourceType = "image", webContentsId = 71) =>
      ask(session, { url, resourceType, webContentsId });
    expect(await send("https://example.com/a.png")).toEqual({ cancel: false });
    expect(await send("http://localhost/pixel.png")).toEqual({ cancel: true });
    expect(await send("ws://localhost/socket", "webSocket")).toEqual({ cancel: true });
    expect(await send("file:///C:/x.txt")).toEqual({ cancel: true });
    expect(await send("data:image/png;base64,AA")).toEqual({ cancel: false });
    expect(guard.refused).toBeNull();
    expect(await send("http://localhost/", "mainFrame")).toEqual({ cancel: true });
    expect(guard.refused).toMatchObject({ code: "REFUSED", message: HOME });
    // The owner's own tab of the same session goes where he sends it.
    expect(await send("http://localhost/", "mainFrame", 5)).toEqual({});
    expect(contents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: "deny" });
    once.get("destroyed")?.();
    expect(session.webRequest.onBeforeRequest).toHaveBeenLastCalledWith(null);
  });

  it("is let go again for the owner, and a check that breaks refuses", async () => {
    const { win, session, contents } = page(72);
    browser.guardWindow(win, async () => {
      throw new Error("no answer");
    });
    expect(
      await ask(session, { url: "https://a.example/", resourceType: "image", webContentsId: 72 }),
    ).toEqual({ cancel: true });
    browser.guardWindow(win);
    expect(session.webRequest.onBeforeRequest).toHaveBeenLastCalledWith(null);
    expect(contents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: "allow" });
  });
});
