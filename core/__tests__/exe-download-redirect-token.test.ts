/**
 * The EXE download against a real loopback HTTP server that behaves like GitHub: the API address answers 302 to a
 * different host (the signed storage), and the token must reach the API address only.
 * 127.0.0.1 stands in for api.github.com through the test-only `testApiBase` that downloadInstaller takes; no
 * environment variable, setting or IPC field can set it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const sync = require_(path.join(root, "electron/github-sync.cjs"));

const SECRET = "ghp_loopbacksecrettoken0123456789";
const body = crypto.randomBytes(200 * 1024);
const digest = crypto.createHash("sha256").update(body).digest("hex");

type Seen = { host: string; url: string; auth: string };
let server: http.Server;
let port = 0;
let seen: Seen[] = [];
let work = "";

beforeEach(async () => {
  seen = [];
  work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-exe-dl-"));
  server = http.createServer((req, res) => {
    seen.push({
      host: String(req.headers.host),
      url: String(req.url),
      auth: String(req.headers.authorization || ""),
    });
    if (req.url?.startsWith("/repos/")) {
      // "localhost" is another host than "127.0.0.1": a cross-host redirect, as to objects.githubusercontent.com.
      res.writeHead(302, { location: `http://localhost:${port}/cdn/FRIDAY-Setup.exe` });
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": body.length,
    });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(work, { recursive: true, force: true });
});

const base = () => `http://127.0.0.1:${port}`;
const run = (over: Record<string, unknown>) =>
  sync.downloadInstaller({
    root: work,
    name: "FRIDAY-Setup.exe",
    sha256: digest,
    bytes: body.length,
    repo: "o/r",
    assetId: 7,
    testApiBase: base(),
    ...over,
  });

describe("EXE download: real redirect, token dropped", () => {
  it("private repo: the token goes to the API address, the redirected host gets none, the file is verified", async () => {
    const got = await run({
      apiUrl: `${base()}/repos/o/r/releases/assets/7`,
      url: "",
      token: SECRET,
    });
    expect(got.ok).toBe(true);
    expect(got.verified).toBe(true);
    expect(fs.readFileSync(got.file).equals(body)).toBe(true);
    const api = seen.filter((s) => s.url.startsWith("/repos/"));
    const cdn = seen.filter((s) => s.url.startsWith("/cdn/"));
    expect(api.length).toBeGreaterThan(0);
    expect(cdn.length).toBeGreaterThan(0);
    expect(api.every((s) => s.auth === `Bearer ${SECRET}`)).toBe(true);
    expect(cdn.every((s) => s.auth === "")).toBe(true);
    expect(JSON.stringify(got)).not.toContain(SECRET);
  });

  it("public repo: no request carries any Authorization header", async () => {
    const got = await run({ apiUrl: `${base()}/repos/o/r/releases/assets/7`, url: "" });
    expect(got.ok).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.auth === "")).toBe(true);
  });

  it("an address that is not the API host never gets the token, even when it is the first source", async () => {
    const got = await run({
      testApiBase: "http://127.0.0.1:9",
      apiUrl: `${base()}/repos/o/r/releases/assets/7`,
      url: "",
      token: SECRET,
    });
    expect(got.ok).toBe(true);
    expect(seen.every((s) => s.auth === "")).toBe(true);
  });

  it("a wrong checksum after the redirect is refused and leaves no installer behind", async () => {
    const got = await run({
      apiUrl: `${base()}/repos/o/r/releases/assets/7`,
      url: "",
      token: SECRET,
      sha256: "0".repeat(64),
    });
    expect(got.ok).toBe(false);
    expect(String(got.error)).not.toContain(SECRET);
    expect(fs.existsSync(path.join(work, "updates", "installers", "FRIDAY-Setup.exe"))).toBe(false);
  });

  it("the test base is reachable by no app caller", () => {
    for (const file of [
      "electron/main.cjs",
      "electron/github-assets.cjs",
      "scripts/update-app.cjs",
    ]) {
      const text = fs.readFileSync(path.join(root, file), "utf8");
      expect(text).not.toMatch(/testApiBase/);
    }
    expect(sync.tokenForUrl("http://127.0.0.1:1/x", "t")).toBe("");
    expect(sync.isGithubApiUrl("http://127.0.0.1:1/x")).toBe(false);
  });
});
