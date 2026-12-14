/**
 * A name that does not resolve is not an offline PC. Setup, Doctor and the build wait for DNS with a bounded back-off,
 * remember no negative answer past the moment, and the stored "GitHub is not answering" gate of a DNS failure lasts
 * seconds, not minutes. The resolver, the clock, the sleeps and the child processes are injected: no network, no date.
 */
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const env = require_("../../scripts/net-env.cjs");
const probes = require_("../../scripts/doctor-probes.cjs");
const vendor = require_("../../electron/vendor-sources.cjs");
const netProbe = require_("../../electron/net-probe.cjs");
const npmNewest = require_("../../scripts/npm-newest.cjs");
const pipeline = require_("../../scripts/build-pipeline.cjs");
const netStatus = require_("../../electron/net-status.cjs");
const prefetch = require_("../../scripts/prefetch-models.cjs");
const doctorFix = require_("../../scripts/doctor-fix.cjs");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-netres-"));
  made.push(dir);
  return dir;
};

/** A clock that only moves when a sleep moves it. */
function fakeClock() {
  let t = 1_000_000;
  const slept: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
    },
    slept,
  };
}

const ENOTFOUND = Object.assign(new Error("getaddrinfo ENOTFOUND registry.npmjs.org"), {
  code: "ENOTFOUND",
});

describe("waitForDns: the name npm will ask for is waited for", () => {
  it("answers at once when the name resolves, with no pause and one round", async () => {
    const clock = fakeClock();
    const got = await env.waitForDns(["registry.npmjs.org"], {
      lookup: async () => [{ address: "104.16.0.34", family: 4 }],
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(got).toMatchObject({ ok: true, ipv4Only: false, rounds: 1, flushed: false });
    expect(clock.slept).toEqual([]);
  });

  it("waits with a growing back-off while the resolver is down, then succeeds", async () => {
    const clock = fakeClock();
    let calls = 0;
    const got = await env.waitForDns(["registry.npmjs.org"], {
      // the first two rounds (each asks both families) fail, the third answers
      lookup: async () => {
        calls += 1;
        if (calls <= 4) throw ENOTFOUND;
        return [{ address: "104.16.0.34", family: 4 }];
      },
      sleep: clock.sleep,
      now: clock.now,
      random: () => 0.5, // no jitter: 0.75 + 0.5 * 0.5 = 1
      platform: "linux",
    });
    expect(got.ok).toBe(true);
    expect(got.rounds).toBe(3);
    expect(clock.slept).toEqual([1000, 2000]);
    expect(got.waitedMs).toBe(3000);
  });

  it("flushes the DNS client cache once, after the second failed round, and only on Windows", async () => {
    const win = fakeClock();
    const flushes: number[] = [];
    let calls = 0;
    const got = await env.waitForDns(["registry.npmjs.org"], {
      lookup: async () => {
        calls += 1;
        if (calls <= 4) throw ENOTFOUND;
        return [{ address: "1.2.3.4", family: 4 }];
      },
      sleep: win.sleep,
      now: win.now,
      random: () => 0.5,
      platform: "win32",
      flush: async () => {
        flushes.push(1);
        return { status: 0 };
      },
    });
    expect(got).toMatchObject({ ok: true, flushed: true, flushNote: "flushed" });
    expect(flushes).toHaveLength(1);
    // the round after the flush is made at once: only the first pause was slept
    expect(win.slept).toEqual([1000]);

    const linux = fakeClock();
    const none = await env.waitForDns(["x.test"], {
      lookup: async () => {
        throw ENOTFOUND;
      },
      sleep: linux.sleep,
      now: linux.now,
      budgetMs: 4000,
      platform: "linux",
      flush: async () => {
        throw new Error("must not flush off Windows");
      },
    });
    expect(none.flushed).toBe(false);
  });

  it("notes a refused flush (a console without rights) and keeps going", async () => {
    const clock = fakeClock();
    const got = await env.waitForDns(["x.test"], {
      lookup: async () => {
        throw ENOTFOUND;
      },
      sleep: clock.sleep,
      now: clock.now,
      budgetMs: 5000,
      platform: "win32",
      flush: async () => ({ status: 5 }),
    });
    expect(got.ok).toBe(false);
    expect(got.flushNote).toMatch(/refused/);
  });

  it("tells an IPv4-only answer from no answer", async () => {
    const clock = fakeClock();
    const got = await env.waitForDns(["registry.npmjs.org"], {
      lookup: async (_host: string, opts: { family: number }) => {
        if (opts.family === 4) return [{ address: "104.16.0.34", family: 4 }];
        throw ENOTFOUND;
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(got).toMatchObject({ ok: true, ipv4Only: true });
  });

  it("gives up inside its budget with the real codes, never throws and never hangs on a stuck lookup", async () => {
    const clock = fakeClock();
    const got = await env.waitForDns(["a.test", "b.test"], {
      lookup: async () => {
        throw ENOTFOUND;
      },
      sleep: clock.sleep,
      now: clock.now,
      budgetMs: 10_000,
      random: () => 0.5,
      platform: "linux",
    });
    expect(got.ok).toBe(false);
    expect(got.waitedMs).toBeLessThanOrEqual(10_000);
    expect((Object.values(got.hosts) as Array<{ code?: string }>).map((h) => h.code)).toEqual([
      "ENOTFOUND",
      "ENOTFOUND",
    ]);
    // a lookup that never settles is cut at its own limit
    const stuck = await env.waitForDns(["c.test"], {
      lookup: () => new Promise(() => {}),
      lookupMs: 5,
      sleep: async () => {},
      now: fakeClock().now,
      budgetMs: 0,
    });
    expect(stuck.ok).toBe(false);
    expect(stuck.hosts["c.test"].code).toBe("ETIMEDOUT");
  });

  it("'all' needs every name, 'any' needs one", async () => {
    const lookup = async (host: string) => {
      if (host === "up.test") return [{ address: "1.1.1.1", family: 4 }];
      throw ENOTFOUND;
    };
    const base = { lookup, sleep: async () => {}, now: fakeClock().now, budgetMs: 0 };
    expect((await env.waitForDns(["up.test", "down.test"], base)).ok).toBe(true);
    expect((await env.waitForDns(["up.test", "down.test"], { ...base, need: "all" })).ok).toBe(
      false,
    );
  });

  it("remembers nothing: every call asks the resolver again", async () => {
    let asked = 0;
    const lookup = async () => {
      asked += 1;
      return [{ address: "1.1.1.1", family: 4 }];
    };
    await env.waitForDns(["x.test"], { lookup });
    await env.waitForDns(["x.test"], { lookup });
    expect(asked).toBe(2);
  });
});

describe("the DNS gate of the synchronous scripts", () => {
  it("is off under the test runner, offline, and by FRIDAY_NET_GATE=0", () => {
    expect(env.dnsGateEnabled({})).toBe(true);
    expect(env.dnsGateEnabled({ VITEST: "true" })).toBe(false);
    expect(env.dnsGateEnabled({ FRIDAY_OFFLINE: "1" })).toBe(false);
    expect(env.dnsGateEnabled({ FRIDAY_NET_GATE: "0" })).toBe(false);
    const never = () => {
      throw new Error("must not run a child");
    };
    expect(env.waitForDnsSync(["x.test"], { env: { VITEST: "1" }, run: never })).toMatchObject({
      ran: false,
      ok: true,
    });
  });

  it("reads the exit code of its child: 0 resolves, 3 resolves over IPv4 only, 1 does not", () => {
    const answer = (status: number | null) => () => ({ status });
    const on = {} as Record<string, string>;
    expect(env.waitForDnsSync(["x.test"], { env: on, run: answer(0) })).toEqual({
      ok: true,
      ipv4Only: false,
      ran: true,
    });
    expect(env.waitForDnsSync(["x.test"], { env: on, run: answer(3) })).toMatchObject({
      ok: true,
      ipv4Only: true,
    });
    expect(env.waitForDnsSync(["x.test"], { env: on, run: answer(1) }).ok).toBe(false);
    const thrown = () => {
      throw new Error("spawn failed");
    };
    expect(env.waitForDnsSync(["x.test"], { env: on, run: thrown }).ok).toBe(false);
  });

  it("asks the child for exactly the hosts and the budget", () => {
    const seen: string[][] = [];
    env.waitForDnsSync(["a.test", "b.test", "a.test"], {
      env: {},
      budgetMs: 1234,
      run: (_exe: string, args: string[]) => {
        seen.push(args.slice(1));
        return { status: 0 };
      },
    });
    expect(seen[0]).toEqual(["--wait", "a.test,b.test", "--budget", "1234"]);
  });

  it("adds IPv4-first to NODE_OPTIONS once and keeps an owner's own order flag", () => {
    expect(env.ipv4FirstOptions({})).toBe("--dns-result-order=ipv4first");
    expect(env.ipv4FirstOptions({ NODE_OPTIONS: "--max-old-space-size=4096" })).toBe(
      "--max-old-space-size=4096 --dns-result-order=ipv4first",
    );
    expect(env.ipv4FirstOptions({ NODE_OPTIONS: "--dns-result-order=verbatim" })).toBe(
      "--dns-result-order=verbatim",
    );
  });
});

describe("npm ci waits for the registry's name first (npm never retries ENOTFOUND)", () => {
  type Call = { env: Record<string, string> };
  const scriptedRun =
    (calls: Call[]) => (_label: string, _w: string[], _c: string, _a: string[], opts: Call) => {
      calls.push(opts);
      return { status: 0 };
    };

  it("names the host of the registry each source uses", () => {
    expect(pipeline.npmRegistryHost("", {})).toBe("registry.npmjs.org");
    expect(pipeline.npmRegistryHost("https://registry.npmmirror.com/", {})).toBe(
      "registry.npmmirror.com",
    );
    expect(pipeline.npmRegistryHost("", { npm_config_registry: "https://r.corp.test/" })).toBe(
      "r.corp.test",
    );
    expect(pipeline.npmRegistryHost("not a url", {})).toBe("registry.npmjs.org");
  });

  it("runs the gate with that host before the attempt, and IPv4 first only when the gate said so", () => {
    const calls: Call[] = [];
    const asked: string[][] = [];
    pipeline.npmCiAttempt("/work", "https://registry.npmmirror.com/", {
      run: scriptedRun(calls),
      gate: (hosts: string[]) => {
        asked.push(hosts);
        return { ok: true, ipv4Only: false };
      },
    });
    expect(asked).toEqual([["registry.npmmirror.com"]]);
    expect(calls[0]?.env["NODE_OPTIONS"] ?? "").not.toMatch(/ipv4first/);
    pipeline.npmCiAttempt("/work", "", {
      run: scriptedRun(calls),
      gate: () => ({ ok: true, ipv4Only: true }),
    });
    expect(calls[1]?.env["NODE_OPTIONS"]).toMatch(/--dns-result-order=ipv4first/);
  });

  it("lets npm use its cache (the lockfile holds every integrity) and keeps an owner's value", () => {
    expect(pipeline.npmFetchEnv({})["npm_config_prefer_offline"]).toBe("true");
    expect(
      pipeline.npmFetchEnv({ npm_config_prefer_offline: "false" })["npm_config_prefer_offline"],
    ).toBe("false");
  });
});

describe("Doctor's probe does not turn a resolver hiccup into a verdict", () => {
  it("marks an unresolved name, pauses before the second try and reports it as a DNS failure", async () => {
    const pauses: number[] = [];
    let tries = 0;
    const fetchImpl = async () => {
      tries += 1;
      throw Object.assign(new TypeError("fetch failed"), { cause: ENOTFOUND });
    };
    const got = await probes.probeHost("registry.npmjs.org", {
      fetchImpl,
      sleep: async (ms: number) => {
        pauses.push(ms);
      },
    });
    expect(tries).toBe(2);
    expect(pauses).toEqual([2000]);
    expect(got).toMatchObject({ state: "down", dns: true });
  });

  it("answers 'up' when the second try, after the pause, resolves", async () => {
    let tries = 0;
    const got = await probes.probeHost("registry.npmjs.org", {
      fetchImpl: async () => {
        tries += 1;
        if (tries === 1) throw Object.assign(new TypeError("fetch failed"), { cause: ENOTFOUND });
        return { status: 200, body: { cancel: async () => {} } };
      },
      sleep: async () => {},
    });
    expect(got.state).toBe("up");
  });

  const child = (answer: Record<string, unknown>) => () => ({
    status: 0,
    stdout: `${JSON.stringify(answer)}\n`,
  });

  it("does not remember an unresolved name for five minutes", () => {
    const memo = new Map();
    const run = child({ "a.test": { state: "down", ms: 5, dns: true } });
    const first = probes.reachSync(["a.test"], { env: {}, run, memo, now: () => 1000 });
    expect(first["a.test"]).toMatchObject({ state: "down", dns: true });
    expect(memo.size).toBe(0);
    // a failure with no HTTP answer at all (a reset, an unreachable route) is not remembered either
    const reset = probes.reachSync(["b.test"], {
      env: {},
      run: child({ "b.test": { state: "down", ms: 5, error: "fetch failed" } }),
      memo,
      now: () => 1000,
    });
    expect(reset["b.test"]?.state).toBe("down");
    expect(memo.has("b.test")).toBe(false);
    // a real HTTP answer that says "down" (a 503) is remembered, as before
    const served = probes.reachSync(["c.test"], {
      env: {},
      run: child({ "c.test": { state: "down", ms: 5, status: 503 } }),
      memo,
      now: () => 1000,
    });
    expect(served["c.test"]?.state).toBe("down");
    expect(memo.has("c.test")).toBe(true);
  });

  it("asks again after a pause before every host is called down, and stops when one answers", () => {
    const rounds: string[][] = [];
    const sleeps: number[] = [];
    const answers = [
      { "a.test": { state: "down", dns: true }, "b.test": { state: "down", dns: true } },
      { "a.test": { state: "down", dns: true }, "b.test": { state: "up", ms: 9 } },
    ];
    const run = (_exe: string, args: string[]) => {
      rounds.push(args.slice(2));
      return { status: 0, stdout: `${JSON.stringify(answers[rounds.length - 1] ?? {})}\n` };
    };
    const got = probes.reachSync(["a.test", "b.test"], {
      env: {},
      run,
      memo: new Map(),
      settle: [4000, 10_000],
      sleepSync: (ms: number) => sleeps.push(ms),
    });
    expect(rounds).toEqual([
      ["a.test", "b.test"],
      ["a.test", "b.test"],
    ]);
    expect(sleeps).toEqual([4000]);
    expect(got["b.test"]?.state).toBe("up");
  });

  it("is a single probe with no pause unless the caller asks to settle", () => {
    let runs = 0;
    probes.reachSync(["a.test"], {
      env: {},
      memo: new Map(),
      run: () => {
        runs += 1;
        return {
          status: 0,
          stdout: `${JSON.stringify({ "a.test": { state: "down", dns: true } })}\n`,
        };
      },
      sleepSync: () => {
        throw new Error("must not sleep");
      },
    });
    expect(runs).toBe(1);
  });
});

describe("a stored 'not answering' record of a DNS failure is short, and a working DNS clears it", () => {
  const clock = 1_700_000_000_000;
  type Gate = {
    noAnswerUntil: () => number;
    noteNoAnswer: (cause?: string) => number;
    clearNoAnswer: () => boolean;
  };
  const gateOf = (file: string, now: () => number) =>
    vendor.githubGateFor(file, { now, announce: () => true }) as unknown as Gate;

  it("closes the gate for 30 s on a name, a timeout or a reset, and for 10 minutes only on a kind a retry cannot change", () => {
    vendor.resetGithubGates();
    const dns = gateOf(path.join(tmp(), "dns.json"), () => clock);
    dns.noteNoAnswer("dns");
    expect(dns.noteNoAnswer("dns")).toBe(clock + 30_000);
    vendor.resetGithubGates();
    for (const kind of ["timeout", "reset", "network"]) {
      vendor.resetGithubGates();
      const flaky = gateOf(path.join(tmp(), `${kind}.json`), () => clock);
      flaky.noteNoAnswer(kind);
      expect(flaky.noteNoAnswer(kind)).toBe(clock + 30_000);
    }
    vendor.resetGithubGates();
    const cert = gateOf(path.join(tmp(), "cert.json"), () => clock);
    cert.noteNoAnswer("cert");
    expect(cert.noteNoAnswer("cert")).toBe(clock + 10 * 60_000);
  });

  it("opens a closed gate when the network is known to answer, in this process and in the next", () => {
    vendor.resetGithubGates();
    const root = tmp();
    const file = path.join(root, "cache", "github-limit.json");
    // `clearGithubNoAnswer` reads the real clock: the record is written relative to it
    const real = Date.now();
    const first = gateOf(file, () => real);
    first.noteNoAnswer("timeout");
    first.noteNoAnswer("timeout");
    expect(first.noAnswerUntil()).toBeGreaterThan(real);
    expect(JSON.parse(readFileSync(file, "utf8")).noAnswer.until).toBeGreaterThan(real);
    // another process: a fresh in-memory state reads the same file, then DNS is found working
    vendor.resetGithubGates();
    expect(vendor.clearGithubNoAnswer(root)).toBe(true);
    vendor.resetGithubGates();
    expect(gateOf(file, () => real).noAnswerUntil()).toBe(0);
    // nothing closed: nothing to clear, and a missing root is not an error
    expect(vendor.clearGithubNoAnswer(root)).toBe(false);
    expect(vendor.clearGithubNoAnswer("")).toBe(false);
    mkdirSync(path.join(root, "x"), { recursive: true });
  });
});

describe("no other stored verdict outlives a DNS failure", () => {
  it("net-probe asks a host whose name did not resolve again within seconds, a refusal after minutes", async () => {
    const root = tmp();
    let t = 1_000_000;
    let mode: "dns" | "refused" | "ok" = "dns";
    const fetch = async () => {
      if (mode === "dns") throw Object.assign(new Error("getaddrinfo ENOTFOUND hf.test"), {});
      if (mode === "refused") return new Response("x", { status: 503 });
      return new Response(new Uint8Array(1000), { status: 200 });
    };
    const ask = () => netProbe.probeHosts(["hf.test"], { root, fetch, now: () => t });
    expect((await ask()).hosts["hf.test"].ok).toBe(false);
    mode = "ok";
    t += 10_000;
    expect((await ask()).hosts["hf.test"].ok).toBe(false); // still cached for 30 s
    t += 25_000;
    expect((await ask()).hosts["hf.test"].ok).toBe(true); // asked again after 35 s
    // a plain failure keeps its ten minutes
    const other = tmp();
    mode = "refused";
    const askOther = () => netProbe.probeHosts(["r.test"], { root: other, fetch, now: () => t });
    expect((await askOther()).hosts["r.test"].ok).toBe(false);
    mode = "ok";
    t += 60_000;
    expect((await askOther()).hosts["r.test"].ok).toBe(false);
    t += 10 * 60_000;
    expect((await askOther()).hosts["r.test"].ok).toBe(true);
  });

  it("npm-newest asks the registry again after a failure that was only a name not resolving", async () => {
    const root = tmp();
    const { writeFileSync } = require_("node:fs");
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ devDependencies: { electron: "^45.6.1" } }),
    );
    writeFileSync(
      path.join(root, "package-lock.json"),
      JSON.stringify({ packages: { "node_modules/electron": { version: "45.6.1" } } }),
    );
    const items: Record<string, Record<string, unknown>> = {};
    const ledger = {
      readLedger: () => ({ items }),
      setItem: (id: string, patch: Record<string, unknown>) => {
        items[id] = { ...items[id], ...patch };
        return true;
      },
    };
    const now = Date.parse("2026-12-14T10:00:00Z");
    await npmNewest.refreshLock(root, {
      env: { FRIDAY_RUN_ID: "run-1" },
      now,
      sleep: async () => {},
      fetchJson: async () => {
        throw new Error("getaddrinfo ENOTFOUND registry.npmjs.org");
      },
      ledger,
      log: () => {},
    });
    items[npmNewest.LEDGER_ID]!["at"] = new Date(now).toISOString();
    const requests: string[] = [];
    const again = await npmNewest.refreshLock(root, {
      env: { FRIDAY_RUN_ID: "run-1" }, // the same run: still asked
      now: now + 60_000,
      fetchJson: async (url: string) => {
        requests.push(url);
        return { versions: { "45.6.1": {} } };
      },
      ledger,
      log: () => {},
    });
    expect(again.cached).not.toBe(true);
    expect(requests.length).toBeGreaterThan(0);
  });
});

describe("a Windows proxy that no longer answers is not exported", () => {
  const found = { url: "http://proxy.office.test:8080", noProxy: "" };
  const readProxy = async () => found;

  it("goes direct and says so once when the proxy refuses or stays silent", async () => {
    for (const answer of ["refused", "silent"]) {
      const target: Record<string, string> = {};
      const said: string[] = [];
      const got = await env.exportSystemProxy({
        env: target,
        platform: "win32",
        readProxy,
        alive: (url: string) => env.proxyAlive(url, { connect: async () => answer }),
        say: (text: string) => said.push(text),
      });
      expect(got).toBe("");
      expect(target).toEqual({});
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/does not answer, so downloads go direct/);
    }
  });

  it("exports a proxy that answers, and keeps an owner's own variable", async () => {
    const target: Record<string, string> = {};
    const got = await env.exportSystemProxy({
      env: target,
      platform: "win32",
      readProxy,
      alive: async () => true,
    });
    expect(got).toBe(found.url);
    expect(target["HTTPS_PROXY"]).toBe(found.url);
    const own: Record<string, string> = { HTTPS_PROXY: "http://mine.test:1" };
    expect(
      await env.exportSystemProxy({
        env: own,
        platform: "win32",
        readProxy,
        alive: async () => {
          throw new Error("must not check an owner's proxy");
        },
      }),
    ).toBe("");
    expect(own["HTTPS_PROXY"]).toBe("http://mine.test:1");
  });

  it("reads the answer of the connection: open is alive, refused and silent are not, an unreadable URL is kept", async () => {
    const via = (answer: string) => ({ connect: async () => answer });
    expect(await env.proxyAlive("http://p.test:3128", via("open"))).toBe(true);
    expect(await env.proxyAlive("http://p.test:3128", via("refused"))).toBe(false);
    expect(await env.proxyAlive("http://p.test:3128", via("silent"))).toBe(false);
    expect(await env.proxyAlive("not a url", via("refused"))).toBe(true);
    const seen: Array<[string, number]> = [];
    await env.proxyAlive("https://p.test", {
      connect: async (host: string, port: number) => {
        seen.push([host, port]);
        return "open";
      },
    });
    expect(seen).toEqual([["p.test", 443]]);
    expect(
      await env.proxyAlive("http://p.test:1", {
        ...via("refused"),
        env: { FRIDAY_PROXY_CHECK: "0" },
      }),
    ).toBe(true);
  });
});

describe("the PowerShell setup keeps its shape", () => {
  const ps1 = readFileSync(path.join(__dirname, "../../scripts/setup-windows.ps1"), "utf8");

  it("asks the names again before it calls the PC offline, and says why", () => {
    expect(ps1).toMatch(/foreach \(\$pause in 0, 3, 8\)/);
    expect(ps1).toMatch(/foreach \(\$limit in 10, 20\)/);
    expect(ps1).toContain("NodeNameError");
    expect(ps1).toMatch(/Their names did not resolve \(DNS\)/);
  });

  it("waits for the registry's name before each npm ci source and keeps npm's cache", () => {
    expect(ps1).toMatch(/& node\.exe scripts\\net-env\.cjs --wait \$registryHost/);
    expect(ps1.indexOf("net-env.cjs --wait $registryHost")).toBeLessThan(
      ps1.indexOf("--label 'npm ci' --limit npm-ci --watch node_modules"),
    );
    expect(ps1).toContain("$env:npm_config_prefer_offline = 'true'");
    expect(ps1).toMatch(/\$ipv4First = \(\$LASTEXITCODE -eq 3\)/);
  });

  it("does not export a Windows proxy that refuses a connection", () => {
    expect(ps1).toContain("function Test-ProxyAnswers");
    expect(ps1.indexOf("if (-not (Test-ProxyAnswers $found.Https))")).toBeLessThan(
      ps1.indexOf("$env:HTTPS_PROXY = $found.Https"),
    );
  });

  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(
      ps1.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });
});

describe("the line is asked again, never read from yesterday's dropped connection", () => {
  const hosts = ["https://a.test/", "https://b.test/"];
  const refuse = async () => {
    throw new Error("fetch failed");
  };

  it("a host whose HTTPS request failed but whose port 443 opens is online", async () => {
    const got = await netStatus.probeSetupHosts({
      hosts,
      doFetch: refuse,
      connect: async (target: { host: string }) => target.host === "b.test",
    });
    expect(got).toEqual({ online: true, answered: ["b.test"], failed: ["a.test"] });
  });

  it("waits the pauses it is given and asks again while no host answers, then stops at the first answer", async () => {
    const slept: number[] = [];
    let rounds = 0;
    const got = await netStatus.probeSetupHosts({
      hosts,
      doFetch: async () => {
        rounds += 1;
        if (rounds <= 2) throw new Error("fetch failed"); // round 1: two hosts
        return new Response("x", { status: 200 });
      },
      connect: async () => false,
      settle: [2000, 6000],
      sleep: async (ms: number) => void slept.push(ms),
    });
    expect(got.online).toBe(true);
    expect(slept).toEqual([2000]);
  });

  it("without pauses it asks once (the app's own check never waits)", async () => {
    const slept: number[] = [];
    const got = await netStatus.probeSetupHosts({
      hosts,
      doFetch: refuse,
      connect: async () => false,
      sleep: async (ms: number) => void slept.push(ms),
    });
    expect(got).toMatchObject({ online: false, failed: ["a.test", "b.test"] });
    expect(slept).toEqual([]);
  });

  it("a record written while the line was down does not call the PC offline today", async () => {
    const root = tmp();
    const base = {
      ramGb: 16,
      gpus: [],
      cudaDriverVersion: "13.2",
      network: { online: false, type: "wifi" },
    };
    const live = {
      statfs: () => ({ bavail: 100, bsize: 1024 ** 3 }),
      totalmem: () => 16 * 1024 ** 3,
    };
    const first = await prefetch.measureThisPc(root, {
      env: {},
      measure: async () => ({ ...base }),
      ...live,
    });
    expect(first.network.online).toBe(false); // an injected measurement is left as it is
    const asked: unknown[] = [];
    const again = await prefetch.measureThisPc(root, {
      env: {},
      ...live,
      probeSetupHosts: async (options: unknown) => {
        asked.push(options);
        return { online: true, answered: ["github.com"], failed: [] };
      },
    });
    expect(again.network).toMatchObject({ online: true, type: "wifi" });
    expect(again.network.unreachable).toBeUndefined();
    expect(asked).toEqual([{ settle: [2000] }]);
    const down = await prefetch.measureThisPc(root, {
      env: {},
      ...live,
      probeSetupHosts: async () => ({ online: false, answered: [], failed: ["github.com"] }),
    });
    expect(down.network).toMatchObject({ online: false, unreachable: ["github.com"] });
  });
});

describe("Doctor's reach probe: a line that opens the connection is up, and an offline verdict names its cause", () => {
  it("HTTPS refused but TCP 443 open is up (via tcp); both refused is down with the error", async () => {
    const fetchImpl = async () => {
      throw new Error("fetch failed");
    };
    const up = await probes.probeHost("github.com", {
      fetchImpl,
      sleep: async () => {},
      connect: async () => true,
    });
    expect(up).toMatchObject({ state: "up", via: "tcp" });
    const down = await probes.probeHost("github.com", {
      fetchImpl,
      sleep: async () => {},
      connect: async () => false,
    });
    expect(down).toMatchObject({ state: "down", error: "fetch failed" });
  });

  it("an HTTP answer is never second-guessed by the TCP check", async () => {
    let tcp = 0;
    const got = await probes.probeHost("github.com", {
      fetchImpl: async () => new Response("", { status: 403 }),
      connect: async () => {
        tcp += 1;
        return true;
      },
    });
    expect(got.state).toBe("up");
    expect(tcp).toBe(0);
  });

  it("the offline line carries the first reason a host gave", async () => {
    const lines: string[] = [];
    const reach = (hosts: string[]) =>
      Object.fromEntries(hosts.map((h) => [h, { state: "down", error: "getaddrinfo ENOTFOUND" }]));
    const out = await doctorFix
      .runFixes(
        [],
        { offline: false, root: tmp(), env: {}, runId: "r-1" },
        {
          reach,
          log: (line: string) => lines.push(line),
          probe: async () => [],
          readLedger: () => null,
          writeLedger: () => {},
        },
      )
      .catch(() => null);
    void out;
    expect(lines.join("\n")).toContain(
      "no connection: downloads wait, local repairs still run (getaddrinfo ENOTFOUND)",
    );
  });
});

describe("an offline PC is not made slow by the questions", () => {
  it("FRIDAY_OFFLINE=1 answers offline without asking the network", async () => {
    const root = tmp();
    const base = { ramGb: 16, gpus: [], cudaDriverVersion: "13.2", network: { online: null } };
    const live = {
      statfs: () => ({ bavail: 100, bsize: 1024 ** 3 }),
      totalmem: () => 16 * 1024 ** 3,
    };
    await prefetch.measureThisPc(root, { env: {}, measure: async () => ({ ...base }), ...live });
    let asked = 0;
    const got = await prefetch.measureThisPc(root, {
      env: { FRIDAY_OFFLINE: "1" },
      ...live,
      probeSetupHosts: async () => ((asked += 1), { online: true, answered: [], failed: [] }),
    });
    expect(got.network.online).toBe(false);
    expect(asked).toBe(0);
  });

  it("the TCP connect runs beside the HTTPS request, so a black-holed line costs one limit, not two", async () => {
    const order: string[] = [];
    // an HTTPS request that only ends when its limit aborts it, like a line that drops the packets
    const blackHole = (_url: string, init: { signal: AbortSignal }) =>
      new Promise<Response>((_, reject) => {
        order.push("https-start");
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const got = await netStatus.probeSetupHosts({
      hosts: ["https://a.test/"],
      timeoutMs: 60,
      doFetch: blackHole,
      connect: async () => (order.push("tcp-start"), true),
    });
    expect(got).toMatchObject({ online: true, answered: ["a.test"] });
    // both were started before either finished (no tcp-after-https wait)
    expect(order).toEqual(["https-start", "tcp-start"]);
  });
});
