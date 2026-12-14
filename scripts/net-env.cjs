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
 * Does the proxy accept a TCP connection (2.5 s)? A proxy setting left over from another network stays switched on in
 * Windows after the PC moves to a phone hotspot, and exporting it makes every download fail on a line that works. A
 * refusal, silence or a name that does not resolve says no; a URL that cannot be read keeps the old behaviour (yes).
 * Off while a test runs (the proxies of the tests are made up) and with FRIDAY_PROXY_CHECK=0.
 */
function proxyAlive(url, { connect = null, timeoutMs = 2500, env = process.env } = {}) {
  if (String(env.FRIDAY_PROXY_CHECK ?? "").trim() === "0" || (!connect && process.env.VITEST))
    return Promise.resolve(true);
  let target;
  try {
    target = new URL(String(url));
  } catch {
    return Promise.resolve(true);
  }
  const port = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
  const open =
    connect ||
    ((host, p, ms) =>
      new Promise((resolve) => {
        const socket = require("node:net").connect({ host, port: p });
        const done = (answer) => {
          socket.destroy();
          resolve(answer);
        };
        socket.setTimeout(ms, () => done("silent"));
        socket.once("connect", () => done("open"));
        socket.once("error", () => done("refused"));
      }));
  return Promise.resolve(open(target.hostname, port, timeoutMs)).then(
    (answer) => answer !== "refused" && answer !== "silent",
    () => true,
  );
}

/**
 * Put the Windows proxy into the environment of this process (and so its children). Resolves the proxy it exported,
 * or "" (none, an owner's own variable, FRIDAY_NO_SYSTEM_PROXY=1, not Windows, or a proxy that does not answer: a
 * setting left over from another network). Never throws.
 */
async function exportSystemProxy({
  env = process.env,
  readProxy = null,
  platform = process.platform,
  alive = proxyAlive,
  say = (text) => console.error(`[FRIDAY] ${text}`),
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
    if (!(await alive(found.url, { env }))) {
      say(
        `the web proxy in the Windows settings (${String(found.url).replace(/\/\/[^/@]*@/, "//")}) does not answer, so downloads go direct (a proxy left over from another network); set HTTPS_PROXY yourself to use it anyway`,
      );
      return "";
    }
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

/**
 * DNS readiness: a name that cannot be resolved right now is not a name that does not exist. A phone hotspot whose
 * forwarder is asleep, a Wi-Fi switch, a VPN change or a cached "not found" answer of the Windows DNS client makes
 * `getaddrinfo` (the call Node, npm, uv and pip use) fail for seconds or minutes while `nslookup` already works again.
 * npm does not retry ENOTFOUND at all (make-fetch-happen lists only reset, refused and timeout codes), so a download step
 * asks this first: resolve the hosts the way the tools do, wait with a bounded back-off while they do not, flush the
 * DNS client cache once (no elevation; a refusal is only recorded), and tell an IPv4-only answer from no answer.
 * Nothing here is remembered: every call asks the resolver again, and a verdict never outlives the call.
 */
const DNS_STEPS_MS = Object.freeze([1000, 2000, 4000, 8000, 15000, 30000]);
const DNS_BUDGET_MS = 60_000;
const DNS_LOOKUP_MS = 10_000;
const DNS_FLUSH_AFTER_ROUND = 2;

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function lookupWithin(lookup, host, family, limitMs) {
  let timer = null;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error(`lookup of ${host} timed out`), { code: "ETIMEDOUT" })),
      limitMs,
    );
    if (timer.unref) timer.unref();
  });
  return Promise.race([Promise.resolve(lookup(host, { all: true, family })), limit]).finally(() =>
    clearTimeout(timer),
  );
}

/**
 * Resolve `hosts` through the operating system's resolver, retrying with a back-off while they do not resolve.
 * `need` is "any" (one host answering is enough) or "all". Resolves
 * `{ ok, ipv4Only, rounds, waitedMs, flushed, flushNote, hosts: { host: { ok, code } } }`; never throws.
 * `lookup`, `sleep`, `flush`, `now` and `random` are injectable (tests use no real network and no clock).
 */
async function waitForDns(
  hosts,
  {
    budgetMs = DNS_BUDGET_MS,
    steps = DNS_STEPS_MS,
    need = "any",
    lookup = null,
    sleep = sleepMs,
    flush = null,
    now = Date.now,
    random = Math.random,
    platform = process.platform,
    lookupMs = DNS_LOOKUP_MS,
  } = {},
) {
  const list = [...new Set((hosts || []).map((h) => String(h || "").trim()).filter(Boolean))];
  const look = lookup || ((host, opts) => require("node:dns").promises.lookup(host, opts));
  const started = now();
  const result = {
    ok: false,
    ipv4Only: false,
    rounds: 0,
    waitedMs: 0,
    flushed: false,
    flushNote: "",
    hosts: {},
  };
  if (!list.length) return { ...result, ok: true };
  const ask = async (family) =>
    Object.fromEntries(
      await Promise.all(
        list.map(async (host) => {
          try {
            const found = await lookupWithin(look, host, family, lookupMs);
            const n = Array.isArray(found) ? found.length : found ? 1 : 0;
            return [host, n > 0 ? { ok: true } : { ok: false, code: "ENODATA" }];
          } catch (error) {
            return [
              host,
              { ok: false, code: String(error?.code || error?.message || "ENOTFOUND") },
            ];
          }
        }),
      ),
    );
  const satisfied = (answers) => {
    const ups = list.filter((host) => answers[host]?.ok).length;
    return need === "all" ? ups === list.length : ups > 0;
  };
  const finish = (extra) => {
    result.waitedMs = Math.max(0, now() - started);
    return Object.assign(result, extra);
  };
  for (;;) {
    result.rounds += 1;
    const both = await ask(0);
    result.hosts = both;
    if (satisfied(both)) return finish({ ok: true });
    // The default (both families) failed: does an IPv4-only question work? Then the AAAA path is the fault.
    const four = await ask(4);
    if (satisfied(four)) {
      result.hosts = four;
      return finish({ ok: true, ipv4Only: true });
    }
    if (result.rounds === DNS_FLUSH_AFTER_ROUND && !result.flushed && platform === "win32") {
      result.flushed = true;
      try {
        const run =
          flush ||
          (() =>
            require("node:child_process").spawnSync("ipconfig", ["/flushdns"], {
              encoding: "utf8",
              timeout: 8000,
              windowsHide: true,
            }));
        const done = await run();
        result.flushNote =
          done && done.status === 0 ? "flushed" : "refused (needs an elevated console)";
      } catch {
        result.flushNote = "not available";
      }
      continue; // ask again at once: the cleared cache is the point
    }
    const pause = steps[result.rounds - 1];
    if (pause === undefined || now() - started + pause > budgetMs) return finish({});
    await sleep(Math.round(pause * (0.75 + random() * 0.5)));
  }
}

/** `NODE_OPTIONS` with `--dns-result-order=ipv4first` added once (an owner's own value of that flag is kept). */
function ipv4FirstOptions(env = process.env) {
  const current = String(env.NODE_OPTIONS || "").trim();
  if (/--dns-result-order\b/.test(current)) return current;
  return `${current} --dns-result-order=ipv4first`.trim();
}

/** The gate is off while a test runs, offline by switch, or by FRIDAY_NET_GATE=0 (the owner's own value wins). */
function dnsGateEnabled(env = process.env) {
  if (String(env.FRIDAY_NET_GATE ?? "").trim() === "0") return false;
  if (String(env.FRIDAY_OFFLINE ?? "").trim() === "1") return false;
  return !env.VITEST;
}

/**
 * The same wait for a script that cannot await (the synchronous npm ci ladder): one child runs this file's `--wait`.
 * Resolves `{ ok, ipv4Only, ran }`; `ran: false` when the gate is off. Never throws and never blocks past the budget.
 */
function waitForDnsSync(hosts, { env = process.env, run = null, budgetMs = DNS_BUDGET_MS } = {}) {
  if (!dnsGateEnabled(env)) return { ok: true, ipv4Only: false, ran: false };
  try {
    const spawn =
      run ||
      ((command, args, options) => require("node:child_process").spawnSync(command, args, options));
    const out = spawn(
      process.execPath,
      [__filename, "--wait", [...new Set(hosts)].join(","), "--budget", String(budgetMs)],
      {
        encoding: "utf8",
        stdio: ["ignore", "inherit", "inherit"],
        timeout: budgetMs + 30_000,
        windowsHide: true,
        env,
      },
    );
    const status = out && typeof out.status === "number" ? out.status : 1;
    return { ok: status === 0 || status === 3, ipv4Only: status === 3, ran: true };
  } catch {
    return { ok: false, ipv4Only: false, ran: true };
  }
}

/**
 * `node scripts/net-env.cjs --wait host[,host] [--budget ms] [--all]`: the entry of setup-windows.ps1 and the other
 * scripts. Exit 0 = resolves, 3 = resolves over IPv4 only (use `--dns-result-order=ipv4first`), 1 = does not resolve.
 */
async function main(argv = process.argv.slice(2)) {
  const at = argv.indexOf("--wait");
  if (at < 0) return 2;
  const hosts = String(argv[at + 1] || "")
    .split(",")
    .filter(Boolean);
  const budgetAt = argv.indexOf("--budget");
  const budgetMs = budgetAt >= 0 ? Number(argv[budgetAt + 1]) || DNS_BUDGET_MS : DNS_BUDGET_MS;
  const say = (text) => console.error(`[FRIDAY] ${text}`);
  const got = await waitForDns(hosts, { budgetMs, need: argv.includes("--all") ? "all" : "any" });
  const seconds = Math.round(got.waitedMs / 1000);
  if (got.ok) {
    if (got.rounds > 1)
      say(
        `DNS answers again after ${seconds} s (${hosts.join(", ")})${got.flushed ? `; DNS cache ${got.flushNote}` : ""}${got.ipv4Only ? "; only IPv4 answers, IPv4 first" : ""}`,
      );
    clearStaleGithubGate();
    return got.ipv4Only ? 3 : 0;
  }
  const codes = [
    ...new Set(
      Object.values(got.hosts)
        .map((h) => h.code)
        .filter(Boolean),
    ),
  ].join(", ");
  say(
    `DNS does not answer for ${hosts.join(", ")} after ${seconds} s (${codes || "no answer"}). The line may be down or its DNS server asleep (a phone hotspot idles): check the connection, or set the adapter's DNS to 1.1.1.1 and 8.8.8.8, then run the step again.${got.flushed ? ` DNS cache flush: ${got.flushNote}.` : ""}`,
  );
  return 1;
}

/** DNS answers: a "GitHub is not answering" record written during the outage is stale now. Best effort. */
function clearStaleGithubGate(env = process.env) {
  try {
    if (!env.FRIDAY_ROOT) return false;
    return Boolean(
      require("./electron-module.cjs")
        .load("vendor-sources.cjs")
        .clearGithubNoAnswer(env.FRIDAY_ROOT),
    );
  } catch {
    return false;
  }
}

module.exports = {
  useSystemCa,
  proxyAlive,
  exportSystemProxy,
  exportSystemProxySync,
  prepareNetworkEnv,
  uvNetworkEnv,
  pipNetworkEnv,
  waitForDns,
  waitForDnsSync,
  dnsGateEnabled,
  ipv4FirstOptions,
  clearStaleGithubGate,
  DNS_STEPS_MS,
  DNS_BUDGET_MS,
};

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    () => process.exit(1),
  );
}
