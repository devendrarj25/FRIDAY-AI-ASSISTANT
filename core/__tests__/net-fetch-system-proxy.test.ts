/**
 * The Windows proxy settings reach the downloads of the main process when no proxy variable is set: the per-user
 * Internet Options (`reg query`) first, the machine WinHTTP proxy (`netsh winhttp show proxy`) after it, read once,
 * never blocking, off with FRIDAY_NO_SYSTEM_PROXY=1, and never over an HTTPS_PROXY the owner set. A PAC script is not
 * evaluated. Injected platform and command runner: nothing here touches the registry.
 */
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const netFetch = require_("../../electron/net-fetch.cjs") as {
  readSystemProxy: (
    deps?: Record<string, unknown>,
  ) => Promise<{ url: string; noProxy: string } | null>;
  primeSystemProxy: (deps?: Record<string, unknown>) => Promise<unknown>;
  resetSystemProxy: () => void;
  nodeDispatcher: () => object;
};
const undici = require_("undici") as {
  Agent: new () => object;
  EnvHttpProxyAgent: new () => object;
};

const REG = (lines: string[]) =>
  [
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
    ...lines.map((l) => `    ${l}`),
    "",
  ].join("\r\n");
const run = (answers: Record<string, string | Error>) => async (cmd: string) => {
  const hit = answers[cmd];
  if (hit instanceof Error) throw hit;
  if (hit === undefined) throw new Error("not found");
  return hit;
};
const win = { platform: "win32", env: {} as Record<string, string> };

afterEach(() => netFetch.resetSystemProxy());

describe("readSystemProxy", () => {
  it("reads the enabled Internet Options proxy and its override list", async () => {
    const got = await netFetch.readSystemProxy({
      ...win,
      exec: run({
        reg: REG([
          "ProxyEnable    REG_DWORD    0x1",
          "ProxyServer    REG_SZ    http=web.corp:8080;https=secure.corp:8443;ftp=f.corp:21",
          "ProxyOverride    REG_SZ    *.corp;10.*;<local>",
        ]),
      }),
    });
    expect(got).toEqual({ url: "http://secure.corp:8443", noProxy: "*.corp,10.*" });
  });

  it("takes a bare host:port for both schemes and ignores a SOCKS proxy", async () => {
    const plain = await netFetch.readSystemProxy({
      ...win,
      exec: run({
        reg: REG(["ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    px.corp:3128"]),
      }),
    });
    expect(plain?.url).toBe("http://px.corp:3128");
    const socks = await netFetch.readSystemProxy({
      ...win,
      exec: run({
        reg: REG([
          "ProxyEnable    REG_DWORD    0x1",
          "ProxyServer    REG_SZ    socks=px.corp:1080",
        ]),
      }),
    });
    expect(socks).toBeNull();
  });

  it("falls back to the WinHTTP proxy when Internet Options hold none", async () => {
    const got = await netFetch.readSystemProxy({
      ...win,
      exec: run({
        reg: REG(["ProxyEnable    REG_DWORD    0x0"]),
        netsh:
          "\r\nCurrent WinHTTP proxy settings:\r\n\r\n    Proxy Server(s) :  winhttp.corp:8080\r\n    Bypass List     :  localhost;*.lan\r\n",
      }),
    });
    expect(got).toEqual({ url: "http://winhttp.corp:8080", noProxy: "localhost,*.lan" });
  });

  it("finds nothing for a direct connection, a failing command or a localized netsh line it cannot read", async () => {
    expect(
      await netFetch.readSystemProxy({
        ...win,
        exec: run({
          netsh: "Current WinHTTP proxy settings:\r\n\r\n    Direct access (no proxy server).\r\n",
        }),
      }),
    ).toBeNull();
    expect(await netFetch.readSystemProxy({ ...win, exec: run({}) })).toBeNull();
  });

  it("asks nothing off Windows, with a proxy variable set, or with FRIDAY_NO_SYSTEM_PROXY=1", async () => {
    let asked = 0;
    const exec = async () => {
      asked += 1;
      return REG(["ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    px.corp:3128"]);
    };
    expect(await netFetch.readSystemProxy({ platform: "linux", env: {}, exec })).toBeNull();
    expect(
      await netFetch.readSystemProxy({
        platform: "win32",
        env: { HTTPS_PROXY: "http://a:1" },
        exec,
      }),
    ).toBeNull();
    expect(
      await netFetch.readSystemProxy({
        platform: "win32",
        env: { http_proxy: "http://a:1" },
        exec,
      }),
    ).toBeNull();
    expect(
      await netFetch.readSystemProxy({
        platform: "win32",
        env: { FRIDAY_NO_SYSTEM_PROXY: "1" },
        exec,
      }),
    ).toBeNull();
    expect(asked).toBe(0);
  });

  it("gives up on a command that does not answer in time", async () => {
    const hang = () => new Promise<string>(() => {});
    const started = Date.now();
    expect(await netFetch.readSystemProxy({ ...win, exec: hang, timeoutMs: 40 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("the dispatcher with a system proxy", () => {
  it("is the proxy agent once the settings are read, and the plain Agent again after a reset", async () => {
    const saved = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].map((k) => [
      k,
      process.env[k],
    ]);
    for (const [k] of saved) delete process.env[k as string];
    try {
      expect(netFetch.nodeDispatcher()).toBeInstanceOf(undici.Agent);
      await netFetch.primeSystemProxy({
        ...win,
        exec: run({
          reg: REG(["ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    px.corp:3128"]),
        }),
      });
      expect(netFetch.nodeDispatcher()).toBeInstanceOf(undici.EnvHttpProxyAgent);
      netFetch.resetSystemProxy();
      expect(netFetch.nodeDispatcher()).toBeInstanceOf(undici.Agent);
    } finally {
      for (const [k, v] of saved) if (v !== undefined) process.env[k as string] = v;
    }
  });
});

describe("a request with a system proxy", () => {
  it("is sent to the proxy as CONNECT", async () => {
    const { createServer } = require_("node:http") as typeof import("node:http");
    const saved = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].map((k) => [
      k,
      process.env[k],
    ]);
    for (const [k] of saved) delete process.env[k as string];
    const connects: string[] = [];
    const proxy = createServer();
    proxy.on("connect", (req, socket) => {
      connects.push(String(req.url));
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    try {
      const port = (proxy.address() as { port: number }).port;
      const compat = (netFetch as unknown as { fetchCompat: (u: string) => Promise<Response> })
        .fetchCompat;
      await netFetch.primeSystemProxy({
        ...win,
        exec: run({
          reg: REG([
            "ProxyEnable    REG_DWORD    0x1",
            `ProxyServer    REG_SZ    127.0.0.1:${port}`,
          ]),
        }),
      });
      await expect(compat("https://downloads.example.invalid/file.bin")).rejects.toBeTruthy();
      expect(connects).toEqual(["downloads.example.invalid:443"]);
    } finally {
      proxy.close();
      for (const [k, v] of saved) if (v !== undefined) process.env[k as string] = v;
    }
  });
});
