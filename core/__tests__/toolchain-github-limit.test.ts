/**
 * The toolchain's version check (scripts/toolchain-newest.cjs) under the GitHub API limit: no token or login is read
 * or sent, a real limit answer (429, or a 403 with GitHub's limit signal) is asked once, recorded in the one limit gate and never retried with a pause, and the item's other
 * official source (the github.com feed or page) answers at once. The command's own output stays one JSON line.
 * Every reader is an injected fixture or a stubbed fetch; nothing touches the network or the clock.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const newest = require_("../../scripts/toolchain-newest.cjs");
const vendor = require_("../../electron/vendor-sources.cjs");
const root = path.resolve(__dirname, "..", "..");

const API = "https://api.github.com/repos/git-for-windows/git/releases/latest";
const ATOM = "https://github.com/git-for-windows/git/releases.atom";
const atom = (tag: string) =>
  `<feed><entry><id>tag:github.com,2008:Repository/1/${tag}</id><link rel="alternate" type="text/html" href="https://github.com/git-for-windows/git/releases/tag/${tag}"/><title>${tag}</title></entry></feed>`;
const refused = (status: number, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { status, ...extra });

beforeEach(() => {
  vendor.resetGithubGates();
  vi.stubEnv("FRIDAY_ROOT", "");
  vi.stubEnv("FRIDAY_RUN_ID", "");
  vi.stubEnv("GITHUB_TOKEN", "ghp_secrettokenvalue123");
  vendor.setGithubLimitAnnouncer(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vendor.resetGithubGates();
});

describe("a 403 on the releases API", () => {
  it("is answered by the github.com feed at once, and the next item never asks the API again", async () => {
    const asked: string[] = [];
    const json = async (url: string) => {
      asked.push(url);
      throw refused(403, { rateRemaining: 0, rateResetMs: Date.now() + 600_000 });
    };
    const text = async (url: string) => {
      asked.push(url);
      if (url === ATOM) return atom("v2.56.1.windows.2");
      throw new Error(`unexpected ${url}`);
    };
    const started = Date.now();
    const first = await newest.resolveNewest("git", {}, { json, text });
    expect(first.version).toBe("2.56.1.windows.2");
    expect(Date.now() - started).toBeLessThan(1500);
    const apiCalls = asked.filter((u) => u.startsWith("https://api.github.com/")).length;
    expect(apiCalls).toBe(1);
    // Another GitHub item of the same run: the gate holds, so the API is not asked and the feed answers.
    const second = await newest.resolveNewest(
      "powershell",
      {},
      {
        json,
        text: async (url: string) => {
          asked.push(url);
          return atom("v7.6.10").replace(/git-for-windows\/git/g, "PowerShell/PowerShell");
        },
      },
    );
    expect(second.version).toBe("7.6.10");
    expect(asked.filter((u) => u.startsWith("https://api.github.com/")).length).toBe(1);
  });

  it("the Visual C++ list comes from the github.com folder page when the API is limited, with no second API call", async () => {
    const asked: string[] = [];
    const page =
      '<a href="/microsoft/winget-pkgs/tree/master/manifests/m/Microsoft/VCRedist/2015+/x64/14.44.35211">14.44.35211</a>' +
      '<a href="/microsoft/winget-pkgs/tree/master/manifests/m/Microsoft/VCRedist/2015%2B/x64/14.50.35719">x</a>' +
      '<a href="/microsoft/winget-pkgs/tree/master/manifests/m/Microsoft/VCRedist/2015+/x64/14.44.35211">dup</a>';
    const deps = {
      json: async (url: string) => {
        asked.push(url);
        throw refused(429, { retryAfterRawMs: 120_000 });
      },
      text: async (url: string) => {
        asked.push(url);
        return page;
      },
    };
    const first = await newest.resolveNewest("vcredist", {}, deps);
    expect(first.version).toBe("14.50.35719");
    const again = await newest.resolveNewest("vcredist", {}, deps);
    expect(again.version).toBe("14.50.35719");
    expect(asked.filter((u) => u.startsWith("https://api.github.com/"))).toHaveLength(1);
  });

  it("a 403 with no limit signal is a refusal: the gate stays open and the next item asks the API", async () => {
    const asked: string[] = [];
    const json = async (url: string) => {
      asked.push(url);
      throw refused(403, { rateRemaining: 41, rateResetMs: Date.now() + 600_000 });
    };
    const text = async (url: string) => {
      asked.push(url);
      return atom("v2.56.1.windows.2");
    };
    const first = await newest.resolveNewest("git", {}, { json, text });
    expect(first.version).toBe("2.56.1.windows.2");
    await newest.resolveNewest("git", {}, { json, text });
    expect(asked.filter((u) => u.startsWith("https://api.github.com/"))).toHaveLength(2);
    expect(vendor.defaultGithubGate().limitedUntil()).toBe(0);
  });

  it("a 403 whose body names the secondary rate limit closes the gate like an empty quota", async () => {
    const asked: string[] = [];
    const json = async (url: string) => {
      asked.push(url);
      throw refused(403, { rateLimitMessage: true });
    };
    const text = async (url: string) => {
      asked.push(url);
      return atom("v2.56.1.windows.2");
    };
    await newest.resolveNewest("git", {}, { json, text });
    await newest.resolveNewest("git", {}, { json, text });
    expect(asked.filter((u) => u.startsWith("https://api.github.com/"))).toHaveLength(1);
    expect(vendor.defaultGithubGate().limitedUntil()).toBeGreaterThan(Date.now());
  });

  it("an item whose API and page both fail says so once, with the first cause", async () => {
    const json = async () => {
      throw refused(403);
    };
    const text = async () => {
      throw refused(404);
    };
    await expect(newest.resolveNewest("git", {}, { json, text })).rejects.toThrow(/403|404/);
  });
});

describe("the real reader is anonymous and does not wait on a refusal", () => {
  const reply = (status: number, body = "", headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: async () => body,
    json: async () => JSON.parse(body || "null"),
  });

  it("sends no Authorization header whatever GITHUB_TOKEN holds, asks api.github.com once on a 403 and reads the feed", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((async (
      url: string,
      init: { headers?: Record<string, string> } = {},
    ) => {
      seen.push({ url, headers: { ...(init.headers || {}) } });
      if (url === API)
        return reply(403, "", {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 900),
        });
      if (url === ATOM) return reply(200, atom("v2.56.1.windows.2"));
      return reply(404);
    }) as never);
    const started = Date.now();
    const found = await newest.resolveNewest("git", {}, {});
    expect(found.version).toBe("2.56.1.windows.2");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(seen.filter((r) => r.url === API)).toHaveLength(1);
    for (const r of seen) {
      expect(JSON.stringify(r.headers), r.url).not.toContain("ghp_secrettokenvalue123");
      expect(Object.keys(r.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    }
    // The limit is recorded: the next item of the run never asks the API.
    const before = seen.length;
    await newest.resolveNewest("powershell", {}, {}).catch(() => undefined);
    expect(seen.slice(before).some((r) => r.url.startsWith("https://api.github.com/"))).toBe(false);
  });

  it("a refused (4xx) answer of another host is final and a github.com address is asked once", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((async () => {
      calls += 1;
      return reply(404);
    }) as never);
    const started = Date.now();
    await expect(newest.resolveNewest("ffmpeg", {}, {})).rejects.toThrow(/404/);
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("the command output stays one JSON line", () => {
  it("never reads a token or a login, and keeps the limit line off the output a parent parses", () => {
    const source = readFileSync(path.join(root, "scripts", "toolchain-newest.cjs"), "utf8");
    expect(source).not.toMatch(/GITHUB_TOKEN|GH_TOKEN|authorization/i);
    expect(source).toContain("setGithubLimitAnnouncer(() => false)");
  });

  it("a usage run prints no limit line", () => {
    const run = spawnSync(process.execPath, [path.join(root, "scripts", "toolchain-newest.cjs")], {
      encoding: "utf8",
      env: { ...process.env, FRIDAY_RUN_ID: "run-1" },
    });
    expect(run.stdout.trim().split("\n")).toHaveLength(1);
    expect(run.stdout).toContain("usage:");
  });

  it("a limit noted while a console flow has no announcer prints on stderr, never on a captured stdout", () => {
    const code = `
      const v = require(${JSON.stringify(path.join(root, "electron", "vendor-sources.cjs"))});
      v.githubGateFor("", {}).note({ status: 403 });
    `;
    const run = spawnSync(process.execPath, ["-e", code], {
      encoding: "utf8",
      env: { ...process.env, FRIDAY_RUN_ID: "run-9", FRIDAY_ROOT: "" },
    });
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("GitHub API limit reached until");
  });
});

describe("GitHub that does not answer at all", () => {
  const lost = () =>
    Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });

  it("two lost requests in a row stop every later GitHub read of the run, the next item answers 'could not be read' at once", async () => {
    const asked: string[] = [];
    const json = async (url: string) => {
      asked.push(url);
      throw lost();
    };
    const text = async (url: string) => {
      asked.push(url);
      throw lost();
    };
    await expect(newest.resolveNewest("git", {}, { json, text })).rejects.toThrow();
    const afterFirst = asked.length;
    expect(afterFirst).toBeLessThanOrEqual(2);
    await expect(newest.resolveNewest("powershell", {}, { json, text })).rejects.toThrow();
    await expect(newest.resolveNewest("tesseract", {}, { json, text })).rejects.toThrow();
    expect(asked).toHaveLength(afterFirst);
    // The check names it and keeps the installed copy; nothing is updated on a guess.
    const answer = await newest.check(
      "powershell",
      { installed: "7.6.10", root: undefined, runId: "r-lost" },
      {
        json,
        text,
        ledger: {
          readLedger: () => ({ items: {} }),
          setItem: () => true,
          recordInventory: () => true,
        },
      },
    );
    expect(answer.action).toBe("reuse");
    expect(answer.note).toMatch(/could not be read/);
  });

  it("a status answer (403, 500) is an answer: it never closes the gate", async () => {
    const asked: string[] = [];
    const json = async (url: string) => {
      asked.push(url);
      throw refused(500);
    };
    const text = async (url: string) => {
      asked.push(url);
      throw refused(500);
    };
    for (let i = 0; i < 4; i += 1)
      await expect(newest.resolveNewest("git", {}, { json, text })).rejects.toThrow();
    expect(asked.length).toBeGreaterThanOrEqual(4);
  });
});
