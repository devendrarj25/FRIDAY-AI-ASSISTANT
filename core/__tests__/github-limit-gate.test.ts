/**
 * The GitHub API limit gate (electron/vendor-sources.cjs `githubGateFor`, `githubApiGet`; electron/pin-resolver.cjs):
 * FRIDAY reads no token and no login, so the first real limit answer (a 429, or a 403 with GitHub's own limit signal:
 * x-ratelimit-remaining 0, retry-after or a rate-limit message), or an empty quota, is recorded as "limited until <reset>"
 * in the data root, and until then every GitHub source goes straight to the github.com pages with no call to the API,
 * no pause and no second ask. A stored ETag makes an unchanged release a 304 that costs no body, and one run asks the
 * API once per repository. Fixtures stand in for every host; nothing touches the network.
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = {
  [key: string]: any;
  ok?: boolean;
  reason?: string;
  url?: string;
  version?: string;
  sha256?: string;
};
const pr = require_("../../electron/pin-resolver.cjs") as {
  resolve: (spec: unknown, o?: Json) => Promise<Json>;
};
const vendor = require_("../../electron/vendor-sources.cjs") as {
  githubGateFor: (
    file: string,
    o?: Json,
  ) => { limitedUntil: () => number; note: (i: Json) => number };
  resetGithubGates: () => void;
  githubRateLimited: (error: Json) => boolean;
  githubLimitLine: (until: number, o?: { shortTerm?: boolean; now?: number }) => string;
  setGithubLimitAnnouncer: (fn: ((line: string) => unknown) | null) => void;
};

const roots: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "github-gate-"));
  roots.push(dir);
  return dir;
};
beforeEach(() => vendor.resetGithubGates());
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

type Seen = Array<{ url: string; headers: Record<string, string> }>;
type Hop = { status?: number; body?: string; headers?: Record<string, string> };
/** A fetch over a table of address -> reply (a function sees how often it was asked); `seen` keeps every request. */
function net(
  table: Record<string, Hop | ((n: number, h: Record<string, string>) => Hop)>,
  seen: Seen,
) {
  const counts: Record<string, number> = {};
  return async (url: string, init: { headers?: Record<string, string> } = {}) => {
    const sent = { ...(init.headers || {}) };
    seen.push({ url, headers: sent });
    counts[url] = (counts[url] ?? 0) + 1;
    const entry = table[url];
    const hop = typeof entry === "function" ? entry(counts[url]!, sent) : entry;
    if (!hop)
      return { ok: false, status: 404, url, headers: { get: () => null }, text: async () => "" };
    const status = hop.status ?? 200;
    const body = Buffer.from(hop.body ?? "", "utf8");
    const headers: Record<string, string> = { ...(hop.headers || {}) };
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      text: async () => body.toString("utf8"),
    };
  };
}

const H = (c: string) => c.repeat(64);
/** GitHub's own sign of a used-up hourly limit; a 403 without a limit signal is a refusal, not a limit. */
const SPENT = { "x-ratelimit-remaining": "0" };
/** The one limit line: which limit, and until when on this PC's clock with its zone named (like update:root's limitText). */
const LIMIT_LINE =
  /^GitHub API limit reached until (\d{4}-\d\d-\d\d )?\d\d:\d\d \S+ \((the hourly limit for anonymous API reads, 60 an hour per network address|GitHub's short-term limit: it asked to wait)\); using github\.com pages$/;
const apiUrl = (repo: string) => `https://api.github.com/repos/${repo}/releases?per_page=30`;
const atomUrl = (repo: string) => `https://github.com/${repo}/releases.atom`;
const fragment = (repo: string, tag: string) =>
  `https://github.com/${repo}/releases/expanded_assets/${tag}`;
const atom = (repo: string, tag: string) =>
  `<feed><entry><id>tag:github.com,2008:Repository/1/${tag}</id><link rel="alternate" href="https://github.com/${repo}/releases/tag/${tag}"/></entry></feed>`;
const page = (repo: string, tag: string, name: string) =>
  `<ul><li class="Box-row"><a href="/${repo}/releases/download/${tag}/${name}" rel="nofollow"><span>${name}</span></a><span class="Truncate">sha256:${H("c")}</span><span>1 MB</span></li></ul>`;
const apiList = (repo: string, version: string) =>
  JSON.stringify([
    {
      tag_name: `v${version}`,
      assets: [
        {
          name: `tool-${version}.zip`,
          state: "uploaded",
          size: 5,
          digest: `sha256:${H("b")}`,
          browser_download_url: `https://github.com/${repo}/releases/download/v${version}/tool-${version}.zip`,
        },
      ],
    },
  ]);
const row = (n: number) => ({
  id: `Tool${n}`,
  sources: [{ kind: "github-releases", repo: `o/r${n}`, asset: "^tool-{version}\\.zip$" }],
});
/** A table that answers every row's github.com pages (the road a limited API leaves). */
function pagesFor(count: number): Record<string, Hop> {
  const table: Record<string, Hop> = {};
  for (let n = 1; n <= count; n += 1) {
    table[atomUrl(`o/r${n}`)] = { body: atom(`o/r${n}`, "v1.2.3") };
    table[fragment(`o/r${n}`, "v1.2.3")] = { body: page(`o/r${n}`, "v1.2.3", "tool-1.2.3.zip") };
  }
  return table;
}

describe("a 403 from the API is recorded once and every later GitHub source uses the pages", () => {
  it("after the first 403 the next 30 rows make zero API calls and wait for nothing", async () => {
    const root = fresh();
    const seen: Seen = [];
    const table: Record<string, Hop> = { ...pagesFor(31) };
    for (let n = 1; n <= 31; n += 1) table[apiUrl(`o/r${n}`)] = { status: 403, headers: SPENT };
    const fetchImpl = net(table, seen);
    const started = Date.now();
    const got: Json[] = [];
    for (let n = 1; n <= 31; n += 1)
      got.push(
        await pr.resolve(row(n), {
          root,
          fetchImpl,
          runId: "run-limit",
          env: { FRIDAY_RETRY_PAUSE_MS: "60000" },
          passPausesMs: [0, 0],
        }),
      );
    expect(got.every((g) => g.ok && g["version"] === "1.2.3" && g["sha256"] === H("c"))).toBe(true);
    expect(seen.filter((r) => r.url.startsWith("https://api.github.com/"))).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(5000);
    const file = join(root, "cache", "github-limit.json");
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).until).toBeGreaterThan(Date.now());
  });

  it("says so once: one line with the time, however many rows follow, and no 403 line per tool", () => {
    const lines: string[] = [];
    const file = join(fresh(), "cache", "github-limit.json");
    const clock = 1_700_000_000_000;
    const gate = vendor.githubGateFor(file, {
      now: () => clock,
      announce: (l: string) => lines.push(l),
    });
    gate.note({ resetMs: clock + 600_000 });
    for (let i = 0; i < 40; i += 1) expect(gate.limitedUntil()).toBe(clock + 600_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(LIMIT_LINE);
    expect(lines[0]).toContain("anonymous API reads, 60 an hour per network address");
  });

  it("another process of the same run reads the record, skips the API and does not repeat the line", () => {
    const lines: string[] = [];
    const file = join(fresh(), "cache", "github-limit.json");
    const clock = 1_700_000_000_000;
    const first = vendor.githubGateFor(file, {
      now: () => clock,
      announce: (l: string) => lines.push(l),
    });
    process.env["FRIDAY_RUN_ID"] = "run-shared";
    try {
      first.note({ resetMs: clock + 900_000 });
      vendor.resetGithubGates(); // a new process has no memory of its own
      const second = vendor.githubGateFor(file, {
        now: () => clock,
        announce: (l: string) => lines.push(l),
      });
      expect(second.limitedUntil()).toBe(clock + 900_000);
      expect(lines).toHaveLength(1);
    } finally {
      delete process.env["FRIDAY_RUN_ID"];
    }
  });

  it("uses Retry-After when there is no reset header, and a quarter of an hour when there is neither", () => {
    const clock = 1_700_000_000_000;
    const a = vendor.githubGateFor(join(fresh(), "a.json"), {
      now: () => clock,
      announce: () => {},
    });
    a.note({ retryAfterMs: 120_000 });
    expect(a.limitedUntil()).toBe(clock + 120_000);
    vendor.resetGithubGates();
    const b = vendor.githubGateFor(join(fresh(), "b.json"), {
      now: () => clock,
      announce: () => {},
    });
    b.note({});
    expect(b.limitedUntil()).toBe(clock + 15 * 60_000);
  });

  it("an empty quota on a good answer (x-ratelimit-remaining 0) limits the API too, and the answer is kept", async () => {
    const root = fresh();
    const seen: Seen = [];
    const reset = Math.floor(Date.now() / 1000) + 1800;
    const table: Record<string, Hop> = {
      ...pagesFor(2),
      [apiUrl("o/r1")]: {
        body: apiList("o/r1", "1.2.3"),
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
      },
      [apiUrl("o/r2")]: { body: apiList("o/r2", "1.2.3") },
    };
    const fetchImpl = net(table, seen);
    const one = await pr.resolve(row(1), { root, fetchImpl, runId: "run-a" });
    const two = await pr.resolve(row(2), { root, fetchImpl, runId: "run-a" });
    expect(one).toMatchObject({ ok: true, version: "1.2.3", sha256: H("b") });
    expect(two).toMatchObject({ ok: true, version: "1.2.3" });
    expect(seen.filter((r) => r.url === apiUrl("o/r2"))).toHaveLength(0);
    expect(JSON.parse(readFileSync(join(root, "cache", "github-limit.json"), "utf8")).until).toBe(
      reset * 1000,
    );
  });

  it("when the reset time has passed the API is asked again", async () => {
    const root = fresh();
    const seen: Seen = [];
    let clock = 1_700_000_000_000;
    const reset = clock / 1000 + 600;
    const table: Record<string, Hop | ((n: number) => Hop)> = {
      ...pagesFor(2),
      [apiUrl("o/r1")]: { status: 403, headers: { ...SPENT, "x-ratelimit-reset": String(reset) } },
      [apiUrl("o/r2")]: { body: apiList("o/r2", "1.2.3") },
    };
    const fetchImpl = net(table, seen);
    const o = { root, fetchImpl, now: () => clock, runId: "run-b", passPausesMs: [0, 0] };
    await pr.resolve(row(1), o);
    await pr.resolve(row(2), { ...o, refresh: false });
    expect(seen.filter((r) => r.url === apiUrl("o/r2"))).toHaveLength(0);
    clock += 601_000;
    const later = await pr.resolve(row(2), { ...o, runId: "run-c" });
    expect(later).toMatchObject({ ok: true, version: "1.2.3", sha256: H("b") });
    expect(seen.filter((r) => r.url === apiUrl("o/r2"))).toHaveLength(1);
  });

  it("when every source of an item fails, the chain is still asked once more after the listed pause", async () => {
    const root = fresh();
    const seen: Seen = [];
    const fetchImpl = net({ [apiUrl("o/r1")]: { status: 403, headers: SPENT } }, seen);
    const got = await pr.resolve(row(1), { root, fetchImpl, passPausesMs: [0], runId: "run-d" });
    expect(got.ok).toBe(false);
    expect(String(got.reason)).toMatch(/403/);
    expect(seen.filter((r) => r.url === apiUrl("o/r1"))).toHaveLength(1);
    expect(seen.filter((r) => r.url === atomUrl("o/r1")).length).toBeGreaterThanOrEqual(2);
  });

  it("a 403 with no limit signal is a refusal: the gate stays open and the next row asks the API", async () => {
    const root = fresh();
    const seen: Seen = [];
    const table: Record<string, Hop> = {
      ...pagesFor(2),
      [apiUrl("o/r1")]: { status: 403, body: '{"message":"Resource not accessible"}' },
      [apiUrl("o/r2")]: { body: apiList("o/r2", "1.2.3") },
    };
    const fetchImpl = net(table, seen);
    const o = { root, fetchImpl, runId: "run-refused", passPausesMs: [0, 0] };
    await pr.resolve(row(1), o);
    const two = await pr.resolve(row(2), o);
    expect(two).toMatchObject({ ok: true, version: "1.2.3", sha256: H("b") });
    expect(seen.filter((r) => r.url === apiUrl("o/r2"))).toHaveLength(1);
    expect(existsSync(join(root, "cache", "github-limit.json"))).toBe(false);
  });

  it("GitHub's own limit signals close the gate: 429, remaining 0, retry-after, a rate-limit message", () => {
    const limited = (error: Json) => vendor.githubRateLimited(error);
    expect(limited({ status: 429 })).toBe(true);
    expect(limited({ status: 403, rateRemaining: 0 })).toBe(true);
    expect(limited({ status: 403, retryAfterRawMs: 60_000 })).toBe(true);
    expect(limited({ status: 403, rateLimitMessage: true })).toBe(true);
    expect(limited({ status: 403 })).toBe(false);
    expect(limited({ status: 403, rateRemaining: 12, retryAfterRawMs: 0 })).toBe(false);
    expect(limited({ status: 404, rateRemaining: 0 })).toBe(false);
    expect(limited(null as unknown as Json)).toBe(false);
  });

  it("a secondary-limit 403 named only in its body closes the gate", async () => {
    const root = fresh();
    const seen: Seen = [];
    const table: Record<string, Hop> = {
      ...pagesFor(2),
      [apiUrl("o/r1")]: {
        status: 403,
        body: '{"message":"You have exceeded a secondary rate limit."}',
      },
      [apiUrl("o/r2")]: { body: apiList("o/r2", "1.2.3") },
    };
    const fetchImpl = net(table, seen);
    const o = { root, fetchImpl, runId: "run-secondary", passPausesMs: [0, 0] };
    await pr.resolve(row(1), o);
    await pr.resolve(row(2), o);
    expect(seen.filter((r) => r.url === apiUrl("o/r2"))).toHaveLength(0);
    expect(existsSync(join(root, "cache", "github-limit.json"))).toBe(true);
  });

  it("the line names the limit and the reset time with its zone; a wait with no reset is the short-term limit", () => {
    const clock = 1_700_000_000_000;
    const hourly = vendor.githubLimitLine(clock + 600_000, { now: clock });
    expect(hourly).toMatch(LIMIT_LINE);
    expect(hourly).toContain(
      "the hourly limit for anonymous API reads, 60 an hour per network address",
    );
    expect(hourly).not.toMatch(/^GitHub API limit reached until \d{4}-/);
    expect(vendor.githubLimitLine(clock + 2 * 86_400_000, { now: clock })).toMatch(
      /until \d{4}-\d\d-\d\d \d\d:\d\d \S+ /,
    );
    const lines: string[] = [];
    const gate = vendor.githubGateFor(join(fresh(), "cache", "github-limit.json"), {
      now: () => clock,
      announce: (l: string) => lines.push(l),
    });
    gate.note({ retryAfterMs: 90_000, status: 403 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(LIMIT_LINE);
    expect(lines[0]).toContain("GitHub's short-term limit: it asked to wait");
  });
});

describe("conditional requests and one ask per repository", () => {
  it("an unchanged release is asked with the stored ETag, answers 304 and is reused from the store", async () => {
    const root = fresh();
    const seen: Seen = [];
    const fetchImpl = net(
      {
        [apiUrl("o/r1")]: (_n, h) =>
          h["if-none-match"] === '"v1"'
            ? { status: 304 }
            : { body: apiList("o/r1", "1.2.3"), headers: { etag: '"v1"' } },
      },
      seen,
    );
    const first = await pr.resolve(row(1), { root, fetchImpl, runId: "run-1" });
    const second = await pr.resolve(row(1), { root, fetchImpl, runId: "run-2" });
    const asked = seen.filter((r) => r.url === apiUrl("o/r1"));
    expect(asked).toHaveLength(2);
    expect(asked[0]!.headers["if-none-match"]).toBeUndefined();
    expect(asked[1]!.headers["if-none-match"]).toBe('"v1"');
    expect(second).toMatchObject({ ok: true, version: "1.2.3", cached: true });
    expect(second.url).toBe(first.url);
    const stored = JSON.parse(readFileSync(join(root, "cache", "resolved.json"), "utf8"));
    expect(stored.entries.Tool1.etag).toBe('"v1"');
  });

  it("two rows of one repository read the API once in a run", async () => {
    const root = fresh();
    const seen: Seen = [];
    const fetchImpl = net({ [apiUrl("o/r1")]: { body: apiList("o/r1", "1.2.3") } }, seen);
    const a = { id: "A", sources: row(1).sources };
    const b = { id: "B", sources: row(1).sources };
    const one = await pr.resolve(a, { root, fetchImpl, runId: "run-m" });
    const two = await pr.resolve(b, { root, fetchImpl, runId: "run-m" });
    expect(one.ok && two.ok).toBe(true);
    expect(seen.filter((r) => r.url === apiUrl("o/r1"))).toHaveLength(1);
  });
});

describe("no token and no login", () => {
  it("every request is anonymous, whatever GITHUB_TOKEN and GH_TOKEN hold", async () => {
    const seen: Seen = [];
    const fetchImpl = net({ [apiUrl("o/r1")]: { body: apiList("o/r1", "1.2.3") } }, seen);
    await pr.resolve(row(1), {
      root: fresh(),
      fetchImpl,
      env: { GITHUB_TOKEN: "ghp_secret_value_1234567890", GH_TOKEN: "gho_secret_value_1234567890" },
    });
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen)
      expect(Object.keys(r.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  });
});

describe("GitHub is not answering: the breaker closes the gate after two network failures in a row", () => {
  type Gate = {
    noAnswerUntil: () => number;
    noteNoAnswer: (cause?: string) => number;
    noteAnswered: () => void;
  };
  const gateOf = (file: string, o: Json = {}) => vendor.githubGateFor(file, o) as unknown as Gate;
  const clock = 1_700_000_000_000;
  const npmDoc = JSON.stringify({
    "dist-tags": { latest: "1.0.0" },
    versions: { "1.0.0": { dist: { integrity: "sha512-AAAA" } } },
  });
  const githubHosts = [
    "github.com",
    "api.github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
  ];
  /** A fetch that never answers GitHub (it honours the abort signal, like a dead connection with a timeout). */
  function dead(counts: Record<string, number>, answerGithub?: () => boolean) {
    return (url: string, init: { signal?: AbortSignal } = {}) => {
      const host = new URL(url).hostname;
      counts[host] = (counts[host] ?? 0) + 1;
      if (githubHosts.includes(host) && !(answerGithub && answerGithub()))
        return new Promise<never>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })),
          );
        });
      const body = host === "registry.npmjs.org" ? npmDoc : atom("o/r1", "v1.2.3");
      return Promise.resolve({
        ok: true,
        status: 200,
        url,
        headers: { get: () => null },
        text: async () => body,
      });
    };
  }
  const githubCount = (counts: Record<string, number>) =>
    githubHosts.reduce((sum, h) => sum + (counts[h] ?? 0), 0);

  it("after 2 failures the rest of the run makes 0 more GitHub requests, other sources still answer, one line", async () => {
    const root = fresh();
    const counts: Record<string, number> = {};
    const lines: string[] = [];
    vendor.setGithubLimitAnnouncer((l: string) => lines.push(l));
    process.env["FRIDAY_RUN_ID"] = "run-dead";
    const o = {
      root,
      fetchImpl: dead(counts),
      runId: "run-dead",
      timeout: 40,
      retryPauseMs: 0,
      passPausesMs: [],
    };
    try {
      const first = await pr.resolve(row(1), o);
      expect(first.ok).toBe(false);
      const afterFirst = githubCount(counts);
      expect(afterFirst).toBeLessThanOrEqual(2);
      for (let n = 2; n <= 6; n += 1) await pr.resolve(row(n), o);
      expect(githubCount(counts)).toBe(afterFirst);
      // A source on another host is still asked.
      const npm = await pr.resolve({ id: "p", sources: [{ kind: "npm", pkg: "p" }] }, o);
      expect(npm.ok).toBe(true);
      expect(counts["registry.npmjs.org"]).toBeGreaterThan(0);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^GitHub is not answering right now: GitHub sources are skipped until \d\d:\d\d; other sources still answer$/,
      );
      const file = join(root, "cache", "github-limit.json");
      const doc = JSON.parse(readFileSync(file, "utf8"));
      expect(doc.noAnswer.reason).toBe("no-answer");
      expect(doc.noAnswer.runId).toBe("run-dead");
      expect(doc.noAnswer.until).toBeGreaterThan(Date.now());
      // The API-limit field stays unused: this is not a rate limit.
      expect(doc.until || 0).toBe(0);
    } finally {
      vendor.setGithubLimitAnnouncer(null);
      delete process.env["FRIDAY_RUN_ID"];
    }
  });

  it("a gate error is a network failure, so the caller reads 'unreachable' and not 'no match'", async () => {
    const root = fresh();
    const counts: Record<string, number> = {};
    const o = { root, fetchImpl: dead(counts), timeout: 40, retryPauseMs: 0, passPausesMs: [] };
    await pr.resolve(row(1), o);
    const second = await pr.resolve(row(2), o);
    expect(second.ok).toBe(false);
    expect(
      second["offline"] === true || /not answering|unreachable/i.test(String(second.reason)),
    ).toBe(true);
  });

  it("one successful GitHub answer reopens the gate; the failure count starts again", () => {
    const file = join(fresh(), "cache", "github-limit.json");
    const gate = gateOf(file, { now: () => clock, announce: () => undefined });
    expect(gate.noAnswerUntil()).toBe(0);
    gate.noteNoAnswer();
    expect(gate.noAnswerUntil()).toBe(0); // one failure alone does not close it
    gate.noteAnswered();
    gate.noteNoAnswer();
    expect(gate.noAnswerUntil()).toBe(0); // the answer reset the count
    gate.noteNoAnswer();
    expect(gate.noAnswerUntil()).toBe(clock + 10 * 60 * 1000);
    gate.noteAnswered();
    expect(gate.noAnswerUntil()).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8")).noAnswer?.until ?? 0).toBe(0);
  });

  it("a gate that closes again within ten minutes does not print the line a second time", () => {
    const lines: string[] = [];
    let t = clock;
    const gate = gateOf(join(fresh(), "cache", "github-limit.json"), {
      now: () => t,
      announce: (l: string) => lines.push(l),
    });
    gate.noteNoAnswer("timeout");
    gate.noteNoAnswer("timeout");
    expect(gate.noAnswerUntil()).toBeGreaterThan(t);
    expect(lines).toHaveLength(1);
    // The half-minute gate of a flapping line opens again and closes again: one line for the whole stretch.
    t = clock + 31_000;
    expect(gate.noAnswerUntil()).toBe(0);
    gate.noteNoAnswer("timeout");
    gate.noteNoAnswer("timeout");
    expect(gate.noAnswerUntil()).toBeGreaterThan(t);
    expect(lines).toHaveLength(1);
    t = clock + 11 * 60_000;
    expect(gate.noAnswerUntil()).toBe(0);
    gate.noteNoAnswer("timeout");
    gate.noteNoAnswer("timeout");
    gate.noAnswerUntil();
    expect(lines).toHaveLength(2);
  });

  it("the gate reopens by itself after 10 minutes", () => {
    let t = clock;
    const gate = gateOf(join(fresh(), "cache", "github-limit.json"), {
      now: () => t,
      announce: () => undefined,
    });
    gate.noteNoAnswer();
    gate.noteNoAnswer();
    expect(gate.noAnswerUntil()).toBe(clock + 600_000);
    t = clock + 600_001;
    expect(gate.noAnswerUntil()).toBe(0);
  });

  it("setup, Doctor and the build share it: a second process reads the record and does not repeat the line", () => {
    const lines: string[] = [];
    const file = join(fresh(), "cache", "github-limit.json");
    process.env["FRIDAY_RUN_ID"] = "run-share-dead";
    try {
      const first = gateOf(file, { now: () => clock, announce: (l: string) => lines.push(l) });
      first.noteNoAnswer();
      first.noteNoAnswer();
      expect(first.noAnswerUntil()).toBe(clock + 600_000);
      vendor.resetGithubGates();
      const second = gateOf(file, { now: () => clock, announce: (l: string) => lines.push(l) });
      expect(second.noAnswerUntil()).toBe(clock + 600_000);
      expect(lines).toHaveLength(1);
    } finally {
      delete process.env["FRIDAY_RUN_ID"];
    }
  });

  it("a rate limit and a not-answering record live side by side and the limit text is unchanged", () => {
    const lines: string[] = [];
    const file = join(fresh(), "cache", "github-limit.json");
    const gate = vendor.githubGateFor(file, {
      now: () => clock,
      announce: (l: string) => lines.push(l),
    }) as unknown as Gate & { limitedUntil: () => number; note: (i: Json) => number };
    gate.noteNoAnswer();
    gate.noteNoAnswer();
    gate.note({ resetMs: clock + 300_000 });
    expect(gate.limitedUntil()).toBe(clock + 300_000);
    expect(gate.noAnswerUntil()).toBe(clock + 600_000);
    expect(lines.some((l) => LIMIT_LINE.test(l))).toBe(true);
  });
});
