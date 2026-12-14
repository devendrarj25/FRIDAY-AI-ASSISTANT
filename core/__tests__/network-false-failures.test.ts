/**
 * A working connection never produces a network error, and a real failure says its true cause: the shared classifier,
 * the Windows-proxy and certificate-store export of the Node entry scripts, the uv and pip timeouts, the CUDA index probe,
 * the live line of the uv steps, the retry rules of the model run and the three PowerShell lookups. Every PC touch is
 * injected: no network, no Windows, no uv.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
const cause = require_(path.join(repo, "electron/net-cause.cjs")) as {
  classifyNetworkError: (e: unknown) => {
    kind: string;
    label: string;
    status: number;
    network: boolean;
  };
  describeNetworkError: (e: unknown) => string;
};
const env = require_(path.join(repo, "scripts/net-env.cjs")) as {
  useSystemCa: (e: Record<string, string>, argv?: string[]) => boolean;
  exportSystemProxy: (o: Record<string, unknown>) => Promise<string>;
  exportSystemProxySync: (o: Record<string, unknown>) => string;
  uvNetworkEnv: (e?: Record<string, string>) => Record<string, string>;
  pipNetworkEnv: (e?: Record<string, string>) => Record<string, string>;
};
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  probeTorchTag: (o: Record<string, unknown>) => { ok: boolean; network?: boolean; cause?: string };
  resolveTorchTag: (
    ctx: Record<string, unknown>,
    minor: string,
    packages: string[],
  ) => { tag?: string; reason?: string; network?: boolean };
  uvRunEnv: (root: string, e?: Record<string, string>) => Record<string, string>;
  uvStep: (
    dir: string,
    e: Record<string, string>,
  ) => { watch: string[]; combine: string; limit: string };
  newestOnPypi: (name: string, f: unknown, o?: Record<string, unknown>) => Promise<string>;
};
const prefetch = require_(path.join(repo, "scripts/prefetch-models.cjs")) as {
  looksTransient: (t: string) => boolean;
  failureReport: (rows: unknown[]) => string[];
};
const coded = (message: string, code: string) => Object.assign(new Error(message), { code });

describe("the true cause of a failed call", () => {
  it("reads codes before text: a certificate, DNS, a timeout and a reset are each themselves", () => {
    const cases: [unknown, string][] = [
      [
        new TypeError("fetch failed", { cause: coded("x", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY") }),
        "cert",
      ],
      [
        new TypeError("fetch failed", { cause: coded("getaddrinfo ENOTFOUND h", "ENOTFOUND") }),
        "dns",
      ],
      [new TypeError("fetch failed", { cause: coded("x", "UND_ERR_CONNECT_TIMEOUT") }), "timeout"],
      [new TypeError("fetch failed", { cause: coded("read ECONNRESET", "ECONNRESET") }), "reset"],
      [
        new TypeError("fetch failed", { cause: coded("connect ENETUNREACH", "ENETUNREACH") }),
        "ipv6",
      ],
      ["error: invalid peer certificate: UnknownIssuer", "cert"],
      ["fetch failed", "network"],
    ];
    for (const [err, kind] of cases)
      expect(cause.classifyNetworkError(err).kind, String(err)).toBe(kind);
  });

  it("reads an HTTP status only where it is one, never digits inside a number", () => {
    expect(cause.classifyNetworkError("HTTP 429").kind).toBe("rate");
    expect(cause.classifyNetworkError("HTTP 404").kind).toBe("notfound");
    expect(cause.classifyNetworkError("HTTP 403").kind).toBe("forbidden");
    expect(cause.classifyNetworkError("HTTP 503").kind).toBe("server");
    expect(cause.classifyNetworkError("got 1403 of 2000 bytes").kind).toBe("other");
    expect(cause.classifyNetworkError("HTTP 404").network).toBe(false);
  });

  it("says what failed, and never the word offline", () => {
    const line = cause.describeNetworkError(
      new TypeError("fetch failed", { cause: coded("x", "SELF_SIGNED_CERT_IN_CHAIN") }),
    );
    expect(line).toMatch(/certificate not trusted by Node.*NODE_USE_SYSTEM_CA=1/);
    expect(line).not.toMatch(/offline/i);
  });
});

describe("the environment of every Node entry script", () => {
  it("trusts the Windows store unless the owner chose another CA source", () => {
    const own: Record<string, string> = {};
    expect(env.useSystemCa(own, [])).toBe(true);
    expect(own["NODE_USE_SYSTEM_CA"]).toBe("1");
    expect(env.useSystemCa({ NODE_OPTIONS: "--use-openssl-ca" }, [])).toBe(false);
    expect(env.useSystemCa({ NODE_EXTRA_CA_CERTS: "c:\\ca.pem" }, [])).toBe(false);
    const set: Record<string, string> = { NODE_USE_SYSTEM_CA: "0" };
    env.useSystemCa(set, []);
    expect(set["NODE_USE_SYSTEM_CA"]).toBe("0");
  });

  it("exports the Windows proxy for this process and its children, and never over the owner's own", async () => {
    const e: Record<string, string> = {};
    const url = await env.exportSystemProxy({
      env: e,
      platform: "win32",
      readProxy: async () => ({ url: "http://proxy.corp:8080", noProxy: "*.corp,10.0.0.0/8" }),
    });
    expect(url).toBe("http://proxy.corp:8080");
    expect(e["HTTPS_PROXY"]).toBe("http://proxy.corp:8080");
    expect(e["NO_PROXY"]).toContain("*.corp");
    const owner: Record<string, string> = { https_proxy: "http://mine:1" };
    expect(
      await env.exportSystemProxy({
        env: owner,
        platform: "win32",
        readProxy: async () => ({ url: "http://x:1" }),
      }),
    ).toBe("");
    expect(owner["HTTPS_PROXY"]).toBeUndefined();
    expect(
      await env.exportSystemProxy({
        env: {},
        platform: "linux",
        readProxy: async () => ({ url: "http://x:1" }),
      }),
    ).toBe("");
  });

  it("the synchronous reader takes the same proxy from one registry query", () => {
    const e: Record<string, string> = {};
    const out = env.exportSystemProxySync({
      env: e,
      platform: "win32",
      run: () =>
        "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    proxy.corp:3128\r\n    ProxyOverride    REG_SZ    *.corp;<local>\r\n",
    });
    expect(out).toBe("http://proxy.corp:3128");
    expect(e["NO_PROXY"]).toMatch(/\*\.corp/);
    expect(
      env.exportSystemProxySync({
        env: {},
        platform: "win32",
        run: () => "    ProxyEnable    REG_DWORD    0x0\r\n",
      }),
    ).toBe("");
  });

  it("uv and pip get long timeouts, many retries and the system certificates; an own value wins", () => {
    expect(env.uvNetworkEnv({})).toMatchObject({
      UV_HTTP_TIMEOUT: "300",
      UV_HTTP_RETRIES: "8",
      UV_NATIVE_TLS: "1",
      UV_SYSTEM_CERTS: "1",
    });
    // uv's own number of parallel downloads is kept (never a lower one written here); an own value is passed on.
    expect(env.uvNetworkEnv({})).not.toHaveProperty("UV_CONCURRENT_DOWNLOADS");
    expect(env.uvNetworkEnv({ UV_CONCURRENT_DOWNLOADS: "4" })["UV_CONCURRENT_DOWNLOADS"]).toBe("4");
    expect(env.uvNetworkEnv({ UV_HTTP_TIMEOUT: "60" })["UV_HTTP_TIMEOUT"]).toBe("60");
    expect(env.pipNetworkEnv({})).toEqual({ PIP_DEFAULT_TIMEOUT: "120", PIP_RETRIES: "10" });
    expect(env.pipNetworkEnv({ PIP_RETRIES: "2" })["PIP_RETRIES"]).toBe("2");
    const run = kit.uvRunEnv("C:\\F", {});
    expect(run["UV_HTTP_TIMEOUT"]).toBe("300");
    expect(run["UV_NATIVE_TLS"]).toBe("1");
    expect(kit.uvRunEnv("C:\\F", { UV_HTTP_TIMEOUT: "45" })["UV_HTTP_TIMEOUT"]).toBe("45");
  });
});

describe("the CUDA index probe does not call a bad line a missing wheel", () => {
  const base = {
    uv: "uv",
    minor: "3.12",
    platform: "win32",
    tag: "cu128",
    packages: ["torch"],
    policy: undefined,
  };
  it("a timeout or a TLS error is a network failure with its cause, asked once more first", () => {
    let calls = 0;
    const got = kit.probeTorchTag({
      ...base,
      run: () => {
        calls += 1;
        return {
          status: 2,
          stdout: "",
          stderr:
            "error: Failed to fetch https://download.pytorch.org/whl/cu128/torch/\n  Caused by: invalid peer certificate: UnknownIssuer",
        };
      },
    });
    expect(calls).toBe(2);
    expect(got).toMatchObject({ ok: false, network: true });
    expect(got.cause).toMatch(/certificate not trusted/);
  });

  it("a clean resolve with no match is a missing wheel, not a network failure", () => {
    const got = kit.probeTorchTag({
      ...base,
      run: () => ({
        status: 1,
        stdout: "",
        stderr: "error: No solution found: torch==2.9 has no wheels with a matching Python tag",
      }),
    });
    expect(got).toEqual({ ok: false });
  });

  it("an unreachable index stops the probes and says so; the CPU torch stays", () => {
    let calls = 0;
    const pick = kit.resolveTorchTag(
      {
        card: { driver: "560.0", computeCap: 8.9 },
        policy: undefined,
        uv: "uv",
        platform: "win32",
        driverCuda: "12.8",
        available: ["cu128", "cu126"],
        run: () => {
          calls += 1;
          return {
            status: null,
            stdout: "",
            stderr: "",
            error: new Error("spawnSync uv ETIMEDOUT"),
          };
        },
      },
      "3.12",
      ["torch"],
    );
    expect(pick.network).toBe(true);
    expect(pick.reason).toMatch(
      /could not reach download\.pytorch\.org.*CPU torch stays, run setup:training again/,
    );
    expect(pick.reason).not.toMatch(/no CUDA torch wheel/);
    expect(calls).toBe(2); // one tag, asked twice; cu126 is not tried on a line that failed
  });
});

describe("the live line of a uv step", () => {
  it("watches the uv cache (the network) and the environment (the install), shows the larger, and has a limit", () => {
    const step = kit.uvStep("C:\\F\\training\\envs\\a", { UV_CACHE_DIR: "C:\\F\\cache\\uv" });
    expect(step.watch).toEqual(["C:\\F\\cache\\uv", "C:\\F\\training\\envs\\a"]);
    expect(step.combine).toBe("max");
    expect(step.limit).toBe("pip");
  });
});

describe("the PyPI newest-version check", () => {
  it("is asked twice and a failure says its cause instead of staying silent", async () => {
    const lines: string[] = [];
    let calls = 0;
    const got = await kit.newestOnPypi(
      "llamafactory",
      async () => {
        calls += 1;
        throw new TypeError("fetch failed", {
          cause: coded("x", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"),
        });
      },
      { log: (l: string) => lines.push(l), sleep: async () => {} },
    );
    expect(got).toBe("");
    expect(calls).toBe(2);
    expect(lines.join("\n")).toMatch(
      /could not read PyPI for llamafactory: certificate not trusted/,
    );
  });
});

describe("a failure the next try cannot mend is not retried, and the hint names the cause", () => {
  it("certificate, 404 and 403 are verdicts; a timeout and a 503 are blips", () => {
    expect(prefetch.looksTransient("unable to verify the first certificate")).toBe(false);
    expect(prefetch.looksTransient("HTTP 404")).toBe(false);
    expect(prefetch.looksTransient("HTTP 403")).toBe(false);
    expect(prefetch.looksTransient("connect ETIMEDOUT")).toBe(true);
    expect(prefetch.looksTransient("HTTP 503")).toBe(true);
  });

  it("the closing hint follows the failure kind, not one text for every row", () => {
    const text = (error: string) =>
      prefetch.failureReport([{ id: "m", ok: false, error }]).join("\n");
    expect(text("SHA-256 mismatch for m.bin")).toMatch(/did not match its SHA-256/);
    expect(text("SHA-256 mismatch for m.bin")).not.toMatch(/Check the network/i);
    expect(text("getaddrinfo ENOTFOUND huggingface.co")).toMatch(/DNS did not resolve/);
    expect(text("unable to verify the first certificate")).toMatch(/NODE_USE_SYSTEM_CA=1/);
    expect(text("not enough disk space: 5 GB needed")).toMatch(/free disk space/i);
  });
});

describe("the three PowerShell lookups", () => {
  const ps1 = readFileSync(path.join(repo, "scripts/setup-windows.ps1"), "utf8");
  it("nodejs.org counts any HTTP answer as reachable, retries once with 20 s and keeps the real error", () => {
    expect(ps1).toMatch(/foreach \(\$limit in 10, 20\)/);
    expect(ps1).toMatch(/if \(\$_\.Exception\.Response\) \{ \$reachable = \$true; break \}/);
    expect(ps1).toContain("NodeReachError");
  });

  it("a GitHub 403 or 429 is remembered for the run and read at once from the github.com pages, with no token and no wait", () => {
    expect(ps1).toContain("$script:GitHubApiLimited = $true");
    expect(ps1).toContain("if (-not $script:GitHubApiLimited)");
    expect(ps1).toContain("function Get-GitHubLatestReleaseFromPages");
    expect(ps1).toContain("the API limit was reached (HTTP $status$resetAt)");
    expect(ps1).toContain("X-RateLimit-Reset");
    const lookup = ps1.slice(
      ps1.indexOf("function Get-GitHubLatestRelease("),
      ps1.indexOf("# A checksum a vendor publishes at a URL"),
    );
    expect(lookup).not.toMatch(/Start-Sleep|GITHUB_TOKEN|Authorization|foreach \(\$attempt/);
  });

  it("a part the pool left (with its range table) is removed before any curl transport", () => {
    const at = ps1.indexOf("function Receive-FromSource");
    const body = ps1.slice(at, at + 1600);
    expect(body.indexOf('"$Target.part.json"')).toBeGreaterThan(-1);
    expect(body.indexOf('"$Target.part.json"')).toBeLessThan(
      body.indexOf("Invoke-CurlRangeDownload"),
    );
  });

  it("stays 7-bit ASCII with CRLF", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(
      ps1.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });
});

describe("the download and resolver messages", () => {
  const install = require_(path.join(repo, "electron/voice-install.cjs")) as {
    classifyDownloadError: (t: string) => { cause: string; line: string };
  };
  const vendor = require_(path.join(repo, "electron/vendor-sources.cjs")) as {
    isNetworkFailure: (e: unknown) => boolean;
    SOURCE_TIMEOUT_MS: number;
  };

  it("a certificate, DNS, a timeout, a 404 and a 429 each read as themselves, never as offline", () => {
    const line = (text: string) => install.classifyDownloadError(text);
    expect(line("fetch failed: UNABLE_TO_GET_ISSUER_CERT_LOCALLY")).toMatchObject({ cause: "tls" });
    expect(line("fetch failed: UNABLE_TO_GET_ISSUER_CERT_LOCALLY").line).toMatch(
      /NODE_USE_SYSTEM_CA=1/,
    );
    expect(line("fetch failed: getaddrinfo ENOTFOUND huggingface.co").cause).toBe("dns");
    expect(line("fetch failed: UND_ERR_CONNECT_TIMEOUT").cause).toBe("timeout");
    expect(line("HTTP 404").cause).toBe("notfound");
    expect(line("HTTP 429").cause).toBe("rate");
    // Digits that are not a status never read as an authorisation failure.
    expect(line("got 1403 of 2000 bytes").cause).not.toBe("hf-auth");
  });

  it("the resolver gives a source 25 s and does not count a certificate as an unreachable PC", () => {
    expect(vendor.SOURCE_TIMEOUT_MS).toBeGreaterThanOrEqual(20_000);
    expect(
      vendor.isNetworkFailure(
        new TypeError("fetch failed", { cause: coded("x", "SELF_SIGNED_CERT_IN_CHAIN") }),
      ),
    ).toBe(false);
    expect(vendor.isNetworkFailure(new Error("connect ETIMEDOUT"))).toBe(true);
  });
});

describe("the downloader keeps the cause of a bare fetch failure in its text (F2c)", () => {
  it("a text classifier reads DNS, a reset, a timeout and an IPv6 route from the message it gets", () => {
    const downloads = require_(path.join(repo, "electron/model-download.cjs")) as {
      errorText: (err: unknown) => string;
    };
    const kinds: Array<[string, string]> = [
      ["ENOTFOUND", "dns"],
      ["ECONNRESET", "reset"],
      ["UND_ERR_CONNECT_TIMEOUT", "timeout"],
      ["ENETUNREACH", "ipv6"],
    ];
    for (const [code, kind] of kinds) {
      const err = new TypeError("fetch failed", { cause: { code } });
      expect(cause.classifyNetworkError(downloads.errorText(err)).kind, code).toBe(kind);
    }
    // Without the cause word the same text is only "a network error".
    expect(cause.classifyNetworkError("fetch failed").kind).toBe("network");
  });
});
