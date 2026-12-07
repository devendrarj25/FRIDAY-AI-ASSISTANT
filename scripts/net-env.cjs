"use strict";
/**
 * The network environment every Node entry script of setup, Doctor and the build starts from, and the one place the
 * download tools (uv, pip) get their timeouts, retries and trust from. A direct `npm run setup:training`, `npm run
 * doctor` or `npm run build:win` has none of what setup-windows.ps1 exports (the Windows proxy, the certificate store),
 * and then a working connection fails with a certificate or a connect error that is not a real network problem.
 *
 *  - useSystemCa: Node trusts the Windows certificate store as well as its bundled roots (a company proxy or an antivirus
 *    that inspects TLS has its root only there).
 *  - exportSystemProxy: the Windows Internet Options / WinHTTP proxy becomes HTTPS_PROXY and NO_PROXY for this process
 *    and every child (curl.exe, uv, pip, git, npm), unless the owner already set one.
 *  - uvNetworkEnv / pipNetworkEnv: long read timeouts, many retries, parallel downloads and the system certificates for
 *    the Python package tools; a value the owner set always wins.
 * Dependency-free apart from electron/net-fetch.cjs (loaded only to read the Windows proxy).
 */

/** Node trusts the Windows store too; an owner's own CA choice (a flag, NODE_OPTIONS, an extra CA file) is kept. */
function useSystemCa(env = process.env, argv = process.execArgv) {
  // Node refuses to start when two CA sources are asked for: an owner's --use-openssl-ca (or another) wins.
  const flags = `${String(env.NODE_OPTIONS || "")} ${(argv || []).join(" ")}`;
  if (/--use-(openssl|system|bundled)-ca\b/.test(flags)) return false;
  if (env.NODE_EXTRA_CA_CERTS) return false;
  if (env.NODE_USE_SYSTEM_CA === undefined) env.NODE_USE_SYSTEM_CA = "1";
  return true;
}

/**
 * Put the Windows proxy into the environment of this process (and so its children). Resolves the proxy it exported,
 * or "" (none, an owner's own variable, FRIDAY_NO_SYSTEM_PROXY=1, not Windows). Never throws.
 */
async function exportSystemProxy({
  env = process.env,
  readProxy = null,
  platform = process.platform,
} = {}) {
  try {
    if (platform !== "win32") return "";
    if (
      ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"].some(
        (n) => String(env[n] || "").trim(),
      )
    ) {
      return "";
    }
    const read =
      readProxy ||
      ((deps) => require("./electron-module.cjs").load("net-fetch.cjs").readSystemProxy(deps));
    const found = await read({ env, platform });
    if (!found || !found.url) return "";
    env.HTTPS_PROXY = found.url;
    env.HTTP_PROXY = env.HTTP_PROXY || found.url;
    const skip = [String(found.noProxy || ""), "localhost", "127.0.0.1"].filter(Boolean).join(",");
    if (!env.NO_PROXY && !env.no_proxy) env.NO_PROXY = skip;
    return found.url;
  } catch {
    return "";
  }
}

/**
 * The same for a script that cannot wait (a synchronous entry such as setup-python.cjs): reads the per-user Internet
 * Options proxy with one `reg query` (3 s limit). Returns the proxy exported, or "".
 */
function exportSystemProxySync({
  env = process.env,
  platform = process.platform,
  run = null,
} = {}) {
  try {
    if (platform !== "win32") return "";
    if (String(env.FRIDAY_NO_SYSTEM_PROXY || "") === "1") return "";
    if (
      ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"].some(
        (n) => String(env[n] || "").trim(),
      )
    ) {
      return "";
    }
    const query =
      run ||
      ((command, args) =>
        require("node:child_process").spawnSync(command, args, {
          encoding: "utf8",
          timeout: 3000,
          windowsHide: true,
        }).stdout);
    const text = String(
      query("reg", [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ]) || "",
    );
    const values = {};
    for (const line of text.split(/\r?\n/)) {
      const hit = /^\s*(\w+)\s+REG_\w+\s+(.*?)\s*$/.exec(line);
      if (hit) values[hit[1]] = hit[2];
    }
    if (!/^(?:0x0*1|1)$/i.test(values.ProxyEnable || "")) return "";
    const fetchModule = require("./electron-module.cjs").load("net-fetch.cjs");
    const url = fetchModule.windowsProxyUrl(values.ProxyServer);
    if (!url) return "";
    env.HTTPS_PROXY = url;
    env.HTTP_PROXY = env.HTTP_PROXY || url;
    if (!env.NO_PROXY && !env.no_proxy) {
      env.NO_PROXY = [fetchModule.bypassList(values.ProxyOverride), "localhost", "127.0.0.1"]
        .filter(Boolean)
        .join(",");
    }
    return url;
  } catch {
    return "";
  }
}

/** Everything an entry script does first: the certificate store, then the Windows proxy. Resolves what was done. */
async function prepareNetworkEnv(options = {}) {
  const env = options.env || process.env;
  const systemCa = useSystemCa(env, options.argv);
  const proxy = await exportSystemProxy({ ...options, env });
  return { systemCa, proxy };
}

const owned = (env, name, fallback) => String(env[name] ?? "").trim() || fallback;

/**
 * The variables of every `uv` run that downloads: a 300 s read timeout (a 2 GB CUDA wheel from a slow CDN), 8 retries,
 * uv's own parallel downloads, no progress bars (FRIDAY draws its own) and the operating system's certificates (a TLS-inspecting
 * network). `UV_NATIVE_TLS` is the older name of `UV_SYSTEM_CERTS`; both are set so any uv reads one.
 */
function uvNetworkEnv(env = process.env) {
  return {
    UV_NO_PROGRESS: "1",
    UV_HTTP_TIMEOUT: owned(env, "UV_HTTP_TIMEOUT", "300"),
    UV_HTTP_RETRIES: owned(env, "UV_HTTP_RETRIES", "8"),
    // uv's own default (50 downloads at once) stays: a lower number written here would be a throttle. An own value wins.
    ...(String(env.UV_CONCURRENT_DOWNLOADS ?? "").trim()
      ? { UV_CONCURRENT_DOWNLOADS: String(env.UV_CONCURRENT_DOWNLOADS).trim() }
      : {}),
    UV_NATIVE_TLS: owned(env, "UV_NATIVE_TLS", "1"),
    UV_SYSTEM_CERTS: owned(env, "UV_SYSTEM_CERTS", "1"),
  };
}

/** The variables of every `pip` run: pip's own 15 s socket timeout and 5 retries read a slow first byte as a failure. */
function pipNetworkEnv(env = process.env) {
  return {
    PIP_DEFAULT_TIMEOUT: owned(env, "PIP_DEFAULT_TIMEOUT", "120"),
    PIP_RETRIES: owned(env, "PIP_RETRIES", "10"),
  };
}

module.exports = {
  useSystemCa,
  exportSystemProxy,
  exportSystemProxySync,
  prepareNetworkEnv,
  uvNetworkEnv,
  pipNetworkEnv,
};
