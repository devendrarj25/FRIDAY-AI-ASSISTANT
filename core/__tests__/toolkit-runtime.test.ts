/**
 * The shared toolkit runtime (electron/toolkit-runtime.cjs): every shipped toolkit detects a program, runs a helper,
 * reads a folder and fetches a page through it, so its guards are the toolkits' guards. This pins the SSRF matrix
 * (and DNS rebinding), the folder rules, the output path refusal, the Install Manager hint, how arguments reach Python
 * and PowerShell (never through a command line), the timeout kill and the output cap.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);

type Result = Record<string, unknown> & { ok?: boolean; error?: string };
type Ctx = { folders?: Record<string, unknown>; root?: string; toolkitId?: string };
type Runtime = {
  which: (bin: string) => Promise<{ present: boolean; path: string | null }>;
  catalogRow: (id: string) => { id: string; name: string; pkg: string } | null;
  need: (bin: string, catalogId?: string) => Promise<Result | null>;
  runBin: (bin: string, args?: string[], opts?: Record<string, unknown>) => Promise<Result>;
  runPython: (file: string, payload?: unknown, opts?: Record<string, unknown>) => Promise<Result>;
  runPowerShell: (
    file: string,
    params?: unknown,
    opts?: Record<string, unknown>,
  ) => Promise<Result>;
  resolveRead: (ctx: Ctx, p: string) => Result & { path?: string };
  resolveWrite: (ctx: Ctx, p: string) => Result & { path?: string };
  outputPath: (
    ctx: Ctx,
    input: string,
    opts?: Record<string, unknown>,
  ) => Result & { path?: string };
  checkUrl: (url: string, opts?: { allowLocal?: boolean }) => Promise<string | null>;
  fetchText: (url: string, opts?: Record<string, unknown>) => Promise<Result>;
  fetchJson: (url: string, opts?: Record<string, unknown>) => Promise<Result>;
  platformGuard: (list?: string[]) => Result | null;
  healthOf: (items: unknown[], opts?: { force?: boolean }) => Promise<Record<string, Result>>;
  cachedHealth: (id: string, action?: string) => Result | null;
  clearCaches: () => void;
};
const mod = require_("../../electron/toolkit-runtime.cjs") as Runtime & {
  createRuntime: (deps?: Record<string, unknown>) => Runtime;
  addressClass: (ip: string) => string;
  isSensitivePath: (p: string) => boolean;
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-tk-runtime-")));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
});

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

describe("SSRF guard", () => {
  it("classes every local, private and special range, IPv4 and IPv6", () => {
    for (const ip of ["127.0.0.1", "127.8.8.8", "::1", "::ffff:127.0.0.1"])
      expect(mod.addressClass(ip), ip).toBe("loopback");
    for (const ip of [
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.255",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::",
      "::ffff:10.0.0.1",
      "::ffff:192.168.0.10",
      "64:ff9b::10.0.0.1",
      "2002:c0a8:0101::1",
      "ff02::1",
    ])
      expect(mod.addressClass(ip), ip).toBe("private");
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111"])
      expect(mod.addressClass(ip), ip).toBe("");
    expect(mod.addressClass("not an ip")).toBe("private");
  });

  it("refuses local addresses, names that resolve to them, odd schemes and credentials in the URL", async () => {
    const rt = mod.createRuntime({
      lookup: async (host: string) =>
        host === "rebind.example"
          ? [
              { address: "93.184.216.34", family: 4 },
              { address: "192.168.0.5", family: 4 },
            ]
          : publicLookup(),
    });
    expect(await rt.checkUrl("https://example.com/a")).toBeNull();
    for (const url of [
      "http://127.0.0.1/",
      "http://localhost:3000/",
      "http://api.localhost/",
      "http://[::1]/",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1/",
      "http://[fd00::1]/",
      "https://rebind.example/",
    ])
      expect(await rt.checkUrl(url), url).toMatch(/local network/);
    expect(await rt.checkUrl("file:///etc/passwd")).toMatch(/http and https/);
    expect(await rt.checkUrl("ftp://example.com/")).toMatch(/http and https/);
    expect(await rt.checkUrl("https://user:pw@example.com/")).toMatch(/user name or password/);
    expect(await rt.checkUrl("not a url")).toMatch(/not a web address/);
  });

  it("lets an explicitly local caller reach the LAN, but never FRIDAY's own ports", async () => {
    const rt = mod.createRuntime({ lookup: publicLookup });
    expect(await rt.checkUrl("http://192.168.1.20:8123/", { allowLocal: true })).toBeNull();
    expect(await rt.checkUrl("http://127.0.0.1:9000/", { allowLocal: true })).toBeNull();
    for (const port of [8765, 8766, 8080])
      expect(await rt.checkUrl(`http://127.0.0.1:${port}/`, { allowLocal: true })).toMatch(
        /FRIDAY's own services/,
      );
  });
});

/** A fetch double: answers from a table of url -> { status, body, headers }. */
function fakeFetch(
  table: Record<string, { status?: number; body?: string; headers?: Record<string, string> }>,
) {
  const seen: { url: string; init: Record<string, unknown> }[] = [];
  const impl = async (url: string, init: Record<string, unknown>) => {
    seen.push({ url, init });
    const hit = table[url];
    if (!hit) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    return new Response(hit.body ?? "", { status: hit.status ?? 200, headers: hit.headers ?? {} });
  };
  return { impl, seen };
}

describe("fetchText and fetchJson", () => {
  it("checks every redirect hop, so a public page cannot bounce into the LAN", async () => {
    const { impl, seen } = fakeFetch({
      "https://example.com/go": { status: 302, headers: { location: "http://192.168.0.1/admin" } },
    });
    const rt = mod.createRuntime({ fetch: impl, lookup: publicLookup });
    const out = await rt.fetchText("https://example.com/go");
    expect(out).toMatchObject({ ok: false, blocked: true });
    expect(seen.map((entry) => entry.url)).toEqual(["https://example.com/go"]);
    expect(seen[0]!.init["redirect"]).toBe("manual");
    expect((seen[0]!.init["headers"] as Record<string, string>)["user-agent"]).toBe(
      "FRIDAY-desktop",
    );
  });

  it("follows a public redirect, keeps the useful headers and parses JSON", async () => {
    const { impl } = fakeFetch({
      "https://example.com/a": { status: 301, headers: { location: "/b" } },
      "https://example.com/b": {
        body: '{"x":1}',
        headers: { "content-type": "application/json", deprecation: "true", "set-cookie": "a=b" },
      },
    });
    const rt = mod.createRuntime({ fetch: impl, lookup: publicLookup });
    const out = await rt.fetchJson("https://example.com/a");
    expect(out).toMatchObject({
      ok: true,
      status: 200,
      json: { x: 1 },
      url: "https://example.com/b",
    });
    expect(out["headers"]).toEqual({ "content-type": "application/json", deprecation: "true" });
  });

  it("drops credential headers when a redirect leaves the first origin, keeps them on the same site", async () => {
    const { impl, seen } = fakeFetch({
      "https://api.example.com/a": { status: 302, headers: { location: "/b" } },
      "https://api.example.com/b": {
        status: 302,
        headers: { location: "https://other.example.net/c" },
      },
      "https://other.example.net/c": { body: "done" },
    });
    const rt = mod.createRuntime({ fetch: impl, lookup: publicLookup });
    const out = await rt.fetchText("https://api.example.com/a", {
      headers: { Authorization: "Bearer s3cret", "X-Api-Key": "k3y", accept: "text/plain" },
      sensitiveHeaders: ["x-api-key"],
    });
    expect(out).toMatchObject({ ok: true, text: "done" });
    const headersAt = (i: number) => seen[i]!.init["headers"] as Record<string, string>;
    expect(headersAt(0)["Authorization"]).toBe("Bearer s3cret");
    expect(headersAt(1)["X-Api-Key"]).toBe("k3y");
    expect(headersAt(2)["Authorization"]).toBeUndefined();
    expect(headersAt(2)["X-Api-Key"]).toBeUndefined();
    expect(headersAt(2)["accept"]).toBe("text/plain");
  });

  it("cuts a body past maxBytes and says so", async () => {
    const { impl } = fakeFetch({ "https://example.com/big": { body: "x".repeat(5000) } });
    const rt = mod.createRuntime({ fetch: impl, lookup: publicLookup });
    const out = await rt.fetchText("https://example.com/big", { maxBytes: 2048 });
    expect(out["truncated"]).toBe(true);
    expect(String(out["text"]).length).toBeLessThanOrEqual(2048);
  });

  it("never keeps a login page as a service's answer", async () => {
    const workspace = temp();
    let clock = 1_000_000;
    let body = "<html>Sign in to this Wi-Fi</html>";
    let asked = 0;
    const impl = async () => {
      asked += 1;
      return new Response(body, { status: 200 });
    };
    const rt = mod.createRuntime({ fetch: impl, lookup: publicLookup, now: () => clock });
    const opts = {
      cacheKey: "pin",
      ttlMs: 60_000,
      keep: (text: string) => text.startsWith("{"),
      ctx: { folders: { workspace }, toolkitId: "tools/math/math-units" },
    };
    await rt.fetchText("https://example.com/pin", opts);
    body = '{"pin":1}';
    expect(await rt.fetchText("https://example.com/pin", opts)).toMatchObject({ text: body });
    expect(asked).toBe(2);
    clock += 120_000;
    body = "<html>Sign in to this Wi-Fi</html>";
    expect(await rt.fetchText("https://example.com/pin", opts)).toMatchObject({
      text: '{"pin":1}',
      stale: true,
    });
  });

  it("answers from a fresh cache, then from a stale one marked cached when the network fails", async () => {
    const workspace = temp();
    let clock = 1_000_000;
    let up = true;
    const impl = async () => {
      if (!up) throw new Error("offline");
      return new Response('{"rate":83.1}', { status: 200 });
    };
    const rt = mod.createRuntime({ fetch: impl, lookup: publicLookup, now: () => clock });
    const opts = {
      cacheKey: "usd-inr",
      ttlMs: 60_000,
      ctx: { folders: { workspace }, toolkitId: "tools/math/math-units" },
    };
    const first = await rt.fetchJson("https://example.com/rate", opts);
    expect(first).toMatchObject({ ok: true, json: { rate: 83.1 } });
    expect(first["cached"]).toBeUndefined();
    const dir = path.join(workspace, "cache", "toolkits", "math-math-units");
    expect(fs.readdirSync(dir)).toHaveLength(1);
    up = false;
    expect(await rt.fetchJson("https://example.com/rate", opts)).toMatchObject({
      ok: true,
      cached: true,
    });
    clock += 120_000;
    const stale = await rt.fetchJson("https://example.com/rate", opts);
    expect(stale).toMatchObject({ ok: true, cached: true, stale: true, json: { rate: 83.1 } });
    // No cache: the failure is honest.
    const none = await rt.fetchText("https://example.com/other");
    expect(none).toMatchObject({ ok: false, offline: true });
  });

  it("reports privacy mode instead of pretending to be offline", async () => {
    const rt = mod.createRuntime({
      lookup: publicLookup,
      fetch: async () => {
        throw Object.assign(new Error("privacy mode keeps this request on the device"), {
          code: "LOCAL_ONLY",
        });
      },
    });
    expect(await rt.fetchText("https://example.com/")).toMatchObject({ ok: false, privacy: true });
  });
});

describe("folder rules", () => {
  const setup = () => {
    const workspace = temp();
    const granted = temp();
    const writable = temp();
    const locked = path.join(writable, "locked");
    fs.mkdirSync(locked);
    fs.mkdirSync(path.join(workspace, "security", "credentials"), { recursive: true });
    const outside = temp();
    const ctx = { folders: { workspace, read: [granted], write: [writable], readOnly: [locked] } };
    return { workspace, granted, writable, locked, outside, ctx };
  };

  it("reads inside the workspace and granted folders only", () => {
    const { workspace, granted, outside, ctx } = setup();
    expect(mod.resolveRead(ctx, "notes/a.txt")).toMatchObject({
      ok: true,
      path: path.join(workspace, "notes", "a.txt"),
    });
    expect(mod.resolveRead(ctx, path.join(granted, "b.md")).ok).toBe(true);
    expect(mod.resolveRead(ctx, path.join(outside, "c.txt")).error).toMatch(/outside the folders/);
    expect(mod.resolveRead(ctx, "../escape.txt").ok).toBe(false);
    expect(mod.resolveRead(ctx, "").ok).toBe(false);
  });

  it("refuses a drive root, the home folder, credential files and FRIDAY's security folder", () => {
    const { ctx } = setup();
    expect(mod.resolveRead(ctx, path.parse(process.cwd()).root).error).toMatch(/whole drive/);
    expect(mod.resolveRead(ctx, os.homedir()).error).toMatch(/whole drive|home folder/);
    for (const name of [
      ".env",
      "id_rsa",
      "server.pem",
      "secrets.json",
      ".ssh/config",
      "deploy.key",
    ])
      expect(mod.resolveRead(ctx, name).error, name).toMatch(/credentials/);
    expect(mod.resolveRead(ctx, "security/credentials/x.json").error).toMatch(/credentials/);
    expect(mod.isSensitivePath("C:\\Users\\me\\.aws\\config")).toBe(true);
    expect(mod.isSensitivePath("notes/readme.md")).toBe(false);
  });

  it("writes only in the workspace and writable folders, never under a read-only one", () => {
    const { granted, writable, locked, ctx } = setup();
    expect(mod.resolveWrite(ctx, "out/r.txt").ok).toBe(true);
    expect(mod.resolveWrite(ctx, path.join(writable, "r.txt")).ok).toBe(true);
    expect(mod.resolveWrite(ctx, path.join(granted, "r.txt")).error).toMatch(
      /allowed FRIDAY to write/,
    );
    expect(mod.resolveWrite(ctx, path.join(locked, "r.txt")).error).toMatch(/read-only/);
  });

  it("does not let a link inside the workspace lead outside it", () => {
    const { workspace, outside, ctx } = setup();
    fs.writeFileSync(path.join(outside, "target.txt"), "x");
    try {
      fs.symlinkSync(outside, path.join(workspace, "link"), "dir");
    } catch {
      return; // this OS does not allow the link; the rule is covered where it does
    }
    expect(mod.resolveRead(ctx, "link/target.txt").ok).toBe(false);
  });

  it("puts an output beside its input and refuses an existing file unless overwrite", () => {
    const { workspace, ctx } = setup();
    const input = path.join(workspace, "docs", "report.pdf");
    fs.mkdirSync(path.dirname(input), { recursive: true });
    fs.writeFileSync(input, "pdf");
    const beside = mod.outputPath(ctx, input, { suffix: "small", ext: "pdf" });
    expect(beside).toMatchObject({
      ok: true,
      path: path.join(workspace, "docs", "report-small.pdf"),
    });
    fs.writeFileSync(String(beside.path), "done");
    const again = mod.outputPath(ctx, input, { suffix: "small", ext: "pdf" });
    expect(again).toMatchObject({ ok: false, exists: true });
    expect(again.error).toMatch(/already exists/);
    expect(mod.outputPath(ctx, input, { suffix: "small", ext: "pdf", overwrite: true }).ok).toBe(
      true,
    );
    expect(mod.outputPath(ctx, input, { out: "elsewhere/x.pdf" })).toMatchObject({
      ok: true,
      path: path.join(workspace, "elsewhere", "x.pdf"),
    });
    expect(mod.outputPath(ctx, input, { out: path.join(temp(), "x.pdf") }).ok).toBe(false);
  });
});

describe("programs and the Install Manager", () => {
  it("answers a missing program with its Install Manager row and never downloads", async () => {
    const asked: string[] = [];
    const rt = mod.createRuntime({
      which: async (bin: string) => {
        asked.push(bin);
        return bin === "ffmpeg" ? "/usr/bin/ffmpeg" : null;
      },
    });
    expect(await rt.need("ffmpeg", "FFmpeg")).toBeNull();
    const missing = await rt.need("qpdf", "qpdf");
    expect(missing).toEqual({
      ok: false,
      needsInstall: { catalogId: "qpdf", name: "qpdf", bin: "qpdf" },
      error: "Install qpdf from the Install Manager, then try again.",
    });
    // The row name comes from config/agent-toolkit.json (`catalog` when it differs from the id).
    expect(rt.catalogRow("delta")).toMatchObject({ id: "delta", name: "git-delta (diff viewer)" });
    expect(rt.catalogRow("no-such-row")).toBeNull();
    expect(await rt.runBin("qpdf", ["--version"], { catalogId: "qpdf" })).toMatchObject({
      ok: false,
      needsInstall: { catalogId: "qpdf" },
    });
    // Answers are kept 30 s: the second question costs no lookup.
    await rt.need("ffmpeg", "FFmpeg");
    expect(asked.filter((bin) => bin === "ffmpeg")).toHaveLength(1);
    rt.clearCaches();
    await rt.need("ffmpeg", "FFmpeg");
    expect(asked.filter((bin) => bin === "ffmpeg")).toHaveLength(2);
    // A name that is not a program name is never looked up.
    expect(await rt.which("rm -rf /")).toEqual({ present: false, path: null });
  });

  it("says Windows only on another OS", () => {
    expect(mod.createRuntime({ platform: "linux" }).platformGuard(["win32"])).toEqual({
      ok: false,
      unsupported: true,
      error: "Windows only.",
    });
    expect(mod.createRuntime({ platform: "win32" }).platformGuard(["win32"])).toBeNull();
  });

  it("ends a program that runs too long, the whole tree, and says so", async () => {
    const rt = mod.createRuntime({ which: async () => process.execPath });
    const started = Date.now();
    const out = await rt.runBin("node", ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 400 });
    expect(out).toMatchObject({ ok: false, timedOut: true });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("still answers when a stopped program never closes its pipes", async () => {
    const calls: string[] = [];
    // A child that never emits "close" (a process that survives the kill, or a grandchild holding stdout open).
    const spawnImpl = () => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      child["stdout"] = new EventEmitter();
      child["stderr"] = new EventEmitter();
      child["stdin"] = { end: () => {} };
      child["pid"] = undefined;
      child["exitCode"] = null;
      child["kill"] = () => calls.push("kill");
      setTimeout(() => (child["stdout"] as EventEmitter).emit("data", Buffer.from("partial")), 5);
      return child;
    };
    const rt = mod.createRuntime({
      which: async () => "/usr/bin/stuck",
      spawn: spawnImpl,
      killGraceMs: 50,
    });
    const started = Date.now();
    const out = await rt.runBin("stuck", [], { timeoutMs: 200 });
    expect(out).toMatchObject({
      ok: false,
      timedOut: true,
      stdout: "partial",
      error: "Stopped after 0 s.",
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("cuts output past maxBytes and ends the run", async () => {
    const rt = mod.createRuntime({ which: async () => process.execPath });
    const out = await rt.runBin(
      "node",
      ["-e", "for (let i = 0; i < 2e5; i++) process.stdout.write('xxxxxxxxxx')"],
      { maxBytes: 4096, timeoutMs: 20_000 },
    );
    expect(out).toMatchObject({ ok: false, truncated: true });
    expect(String(out["stdout"]).length).toBeLessThanOrEqual(4096);
  });

  it("passes arguments as a list, never through a shell", async () => {
    const rt = mod.createRuntime({ which: async () => process.execPath });
    const tricky = 'a"; echo pwned & $(whoami) `id` | dir';
    const out = await rt.runBin("node", ["-e", "process.stdout.write(process.argv[1])", tricky]);
    expect(out).toMatchObject({ ok: true, stdout: tricky });
  });
});

/** A spawn double that records what it was given and answers like a child process. */
function fakeSpawn(stdout: string) {
  const calls: { exe: string; args: string[]; opts: Record<string, unknown> }[] = [];
  const impl = (exe: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ exe, args, opts });
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const out = new EventEmitter();
    child["stdout"] = out;
    child["stderr"] = new EventEmitter();
    child["stdin"] = { end: () => {} };
    child["pid"] = 4242;
    child["exitCode"] = null;
    setTimeout(() => {
      out.emit("data", Buffer.from(stdout));
      child["exitCode"] = 0;
      child.emit("close", 0);
    }, 5);
    return child;
  };
  return { impl, calls };
}

describe("helper scripts", () => {
  it("runs a toolkit's PowerShell helper with -File and the parameters as one base64 JSON value", async () => {
    const roots = temp();
    const script = path.join(roots, "kit", "ps", "volume.ps1");
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, "param([string]$Json)\r\n");
    const { impl, calls } = fakeSpawn('{"ok":true,"level":40}\n');
    const rt = mod.createRuntime({
      platform: "win32",
      spawn: impl,
      powershellExe: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      scriptRoots: [roots],
    });
    const params = { name: "x'; Remove-Item C:\\ -Recurse; '", level: 40 };
    expect(await rt.runPowerShell(script, params)).toEqual({ ok: true, level: 40 });
    const { args, opts } = calls[0]!;
    expect(args.slice(0, 6)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
    ]);
    expect(args[6]).toBe("-Json");
    expect(JSON.parse(Buffer.from(args[7]!, "base64").toString("utf8"))).toEqual(params);
    expect(args.join(" ")).not.toContain("Remove-Item");
    expect(opts["shell"]).toBe(false);
    expect(opts["windowsHide"]).toBe(true);
    // Only a helper shipped inside a toolkit folder runs.
    const stray = path.join(temp(), "evil.ps1");
    fs.writeFileSync(stray, "");
    expect((await rt.runPowerShell(stray, {})).error).toMatch(/shipped inside a toolkit/);
    expect(
      await mod.createRuntime({ platform: "linux", scriptRoots: [roots] }).runPowerShell(script),
    ).toMatchObject({
      unsupported: true,
    });
  });

  it.skipIf(!hasCommand("python3"))(
    "runs a toolkit's Python helper isolated, with the payload as JSON on stdin",
    async () => {
      const roots = temp();
      const script = path.join(roots, "kit", "py", "echo.py");
      fs.mkdirSync(path.dirname(script), { recursive: true });
      fs.writeFileSync(
        script,
        [
          "import json, sys",
          "payload = json.load(sys.stdin)",
          "print(json.dumps({'ok': True, 'got': payload, 'isolated': sys.flags.isolated}))",
        ].join("\n"),
      );
      const rt = mod.createRuntime({ pythonExe: "python3", scriptRoots: [roots] });
      const payload = { text: "a\"b'; rm -rf / $(x)", n: 3, list: ["ü", "न"] };
      const out = await rt.runPython(script, payload);
      expect(out).toEqual({ ok: true, got: payload, isolated: 1 });
      const missing = mod.createRuntime({ pythonExe: () => null, scriptRoots: [roots] });
      expect(await missing.runPython(script, {})).toMatchObject({ ok: false, needsPython: true });
      const stray = path.join(temp(), "x.py");
      fs.writeFileSync(stray, "print('{}')");
      expect((await rt.runPython(stray, {})).error).toMatch(/shipped inside a toolkit/);
    },
  );

  it("starts a Python helper isolated and in UTF-8 mode on the command line, which -I does not ignore", async () => {
    const roots = temp();
    const script = path.join(roots, "kit", "py", "echo.py");
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, "");
    const { impl, calls } = fakeSpawn('{"ok":true}\n');
    const rt = mod.createRuntime({
      platform: "win32",
      spawn: impl,
      pythonExe: "C:\\FRIDAY\\runtime\\.venv\\Scripts\\python.exe",
      scriptRoots: [roots],
    });
    expect(await rt.runPython(script, { text: "नमस्ते" })).toEqual({ ok: true });
    const { args, opts } = calls[0]!;
    // `-I` drops PYTHONUTF8 and PYTHONIOENCODING, so a Windows code page would garble the payload without `-X utf8`.
    expect(args).toEqual(["-I", "-X", "utf8", script]);
    expect(opts["shell"]).toBe(false);
  });
});

describe("health", () => {
  it("reports missing programs with their row, Python modules and platform, per toolkit and per action", async () => {
    const rt = mod.createRuntime({
      platform: "linux",
      which: async (bin: string) => (bin === "ffmpeg" ? "/usr/bin/ffmpeg" : null),
      pythonExe: () => null,
    });
    const items = [
      {
        id: "tools/media/av",
        tree: "tools",
        actions: [
          { name: "probe", requires: { bins: [{ bin: "ffmpeg", catalogId: "FFmpeg" }] } },
          {
            name: "grab",
            requires: { bins: [{ bin: "yt-dlp", catalogId: "yt-dlp" }], network: true },
          },
        ],
      },
      {
        id: "tools/system/win",
        tree: "tools",
        actions: [{ name: "volume", requires: { platform: ["win32"] } }],
      },
      { id: "tools/text/plain", tree: "tools", actions: [{ name: "count", requires: null }] },
      {
        id: "tools/media/img",
        tree: "tools",
        actions: [{ name: "resize", requires: { python: ["PIL"] } }],
      },
    ];
    const health = await rt.healthOf(items);
    expect(health["tools/media/av"]).toMatchObject({
      ok: false,
      partly: true,
      missing: [{ bin: "yt-dlp", catalogId: "yt-dlp", name: "yt-dlp" }],
      network: true,
    });
    expect((health["tools/media/av"]!["actions"] as Record<string, Result>)["probe"]!.ok).toBe(
      true,
    );
    expect(health["tools/system/win"]).toMatchObject({ ok: false, platformOk: false });
    expect(health["tools/text/plain"]).toMatchObject({ ok: true, missing: [], python: [] });
    // No Python to ask: the module counts as missing, honestly.
    expect(health["tools/media/img"]).toMatchObject({ ok: false, python: ["PIL"] });
    expect(rt.cachedHealth("tools/media/av", "grab")).toMatchObject({ ok: false });
    rt.clearCaches();
    expect(rt.cachedHealth("tools/media/av")).toBeNull();
  });
});

describe("health with either-one programs (requires.anyBins)", () => {
  const either = {
    anyBins: [
      { bin: "pandoc", catalogId: "Pandoc" },
      { bin: "soffice", catalogId: "LibreOffice" },
    ],
  };
  const items = [
    {
      id: "tools/documents/convert",
      tree: "tools",
      actions: [{ name: "document", requires: either }],
    },
  ];

  it("is ready when one of them is here", async () => {
    const rt = mod.createRuntime({
      platform: "linux",
      which: async (bin: string) => (bin === "soffice" ? "/usr/bin/soffice" : null),
      pythonExe: () => null,
    });
    expect((await rt.healthOf(items))["tools/documents/convert"]).toMatchObject({
      ok: true,
      missing: [],
    });
  });

  it("names each of them when none is here, so any one can be installed", async () => {
    const rt = mod.createRuntime({
      platform: "linux",
      which: async () => null,
      pythonExe: () => null,
    });
    const health = (await rt.healthOf(items))["tools/documents/convert"];
    expect(health).toMatchObject({ ok: false });
    expect(
      (health?.["missing"] as { bin: string; either?: boolean }[]).map((m) => [m.bin, m.either]),
    ).toEqual([
      ["pandoc", true],
      ["soffice", true],
    ]);
  });

  it("is kept by the manifest normaliser beside bins", () => {
    const caps = require_("../../electron/capabilities.cjs") as {
      normalizeRequires: (raw: unknown) => Record<string, unknown> | null;
    };
    expect(caps.normalizeRequires(either)).toEqual({
      anyBins: [
        { bin: "pandoc", catalogId: "Pandoc" },
        { bin: "soffice", catalogId: "LibreOffice" },
      ],
    });
  });
});

describe("main's secret fetch", () => {
  it("sends a stored secret only over https and never past a cross-site redirect", () => {
    const main = fs.readFileSync(path.join(process.cwd(), "electron/main.cjs"), "utf8");
    const start = main.indexOf("async function toolkitSecretFetch(");
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf("\n}\n", start));
    expect(body).toContain('new URL(String(url)).protocol === "https:"');
    expect(body).toContain("sensitiveHeaders: [header]");
    expect(body).toContain("allowLocal: _l");
  });
});
