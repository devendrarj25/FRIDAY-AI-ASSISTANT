/**
 * A bare "fetch failed" names its cause (electron/net-cause.cjs causeWord) in the resolver's short error, so the owner's
 * log says ENOTFOUND or ECONNRESET instead of nothing, while every reader of the "fetch failed" prefix still matches.
 */
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const netCause = require_("../../electron/net-cause.cjs") as {
  causeWord: (err: unknown) => string;
};
const vendor = require_("../../electron/vendor-sources.cjs") as {
  shortError: (err: unknown) => string;
  isNetworkFailure: (err: unknown) => boolean;
};
const pr = require_("../../electron/pin-resolver.cjs") as {
  resolve: (
    spec: unknown,
    o?: Record<string, unknown>,
  ) => Promise<{ ok: boolean; reason: string | null }>;
};

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function failed(code: string, message: string, dual = false) {
  const cause = dual
    ? Object.assign(new AggregateError([Object.assign(new Error(message), { code })], ""), {})
    : Object.assign(new Error(message), { code });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

const CASES: [string, string, boolean][] = [
  ["ENOTFOUND", "getaddrinfo ENOTFOUND github.com", false],
  ["ECONNRESET", "read ECONNRESET", false],
  ["UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error", false],
  ["ENETUNREACH", "connect ENETUNREACH 2606:50c0::1:443", true],
];

describe("causeWord and shortError name the cause of a bare 'fetch failed'", () => {
  for (const [code, message, dual] of CASES) {
    it(`${code}${dual ? " (dual-stack errors[])" : ""}`, () => {
      const err = failed(code, message, dual);
      expect(netCause.causeWord(err)).toBe(code);
      const line = vendor.shortError(err);
      expect(line).toMatch(/^fetch failed \(/);
      expect(line).toContain(code);
      expect(/fetch failed/.test(line)).toBe(true);
      expect(vendor.isNetworkFailure(err)).toBe(true);
    });
  }

  it("leaves other messages and a cause-less fetch failed as they were", () => {
    expect(vendor.shortError(new Error("github.com answered 404"))).toBe("github.com answered 404");
    expect(vendor.shortError(new TypeError("fetch failed"))).toBe("fetch failed");
    expect(netCause.causeWord(new Error("x"))).toBe("");
  });

  it("the resolver's failure reason carries the cause of every source", async () => {
    const root = mkdtempSync(join(tmpdir(), "net-cause-"));
    roots.push(root);
    const got = await pr.resolve(
      {
        id: "cause tool",
        sources: [{ kind: "json-path", url: "https://nodejs.org/x.json", path: "$.v" }],
      },
      {
        root,
        retryPauseMs: 0,
        passPausesMs: [],
        fetchImpl: async () => {
          throw failed("ENOTFOUND", "getaddrinfo ENOTFOUND nodejs.org");
        },
      },
    );
    expect(got.ok).toBe(false);
    expect(String(got.reason)).toMatch(
      /fetch failed \(ENOTFOUND: getaddrinfo ENOTFOUND nodejs\.org\)/,
    );
  });
});
