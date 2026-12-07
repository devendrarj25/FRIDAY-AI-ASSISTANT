/**
 * A source that was limited (403/429), failing (5xx) or out of reach says nothing about the release (scripts/prefetch-toolkit.cjs):
 * it is not stored as the outcome of that release, and the next run asks again.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = Record<string, unknown>;
const prefetch = require_("../../scripts/prefetch-toolkit.cjs") as {
  alreadyTried: (ledger: Json, id: string, to: string, now?: number) => Json | null;
  updateOutcome: (result: Json, to: string, seen: string, transient?: boolean) => string;
  transientCause: (id: string, result: Json, feedFailure?: (id: string) => string) => boolean;
  retryPause: (deps?: Json, env?: Json) => number;
};

describe("a transient source failure is not the outcome of a release", () => {
  it("names a limit, a server error or no answer as transient, and an installer failure as not", () => {
    for (const error of [
      "api.github.com answered 403",
      "github.com answered 429",
      "objects.githubusercontent.com answered 503",
      "connect ETIMEDOUT",
      "fetch failed",
    ])
      expect(prefetch.transientCause("bat", { ok: false, error })).toBe(true);
    expect(prefetch.transientCause("bat", { ok: false, error: "installer exit code 1603" })).toBe(
      false,
    );
    expect(prefetch.transientCause("bat", { ok: true })).toBe(false);
  });

  it("reads the reason a vendor feed gave no installer when winget says it has nothing newer", () => {
    const feed = () => "api.github.com answered 403";
    expect(prefetch.transientCause("CMake", { ok: true, upToDate: true }, feed)).toBe(true);
    expect(prefetch.transientCause("CMake", { ok: true }, feed)).toBe(false);
  });

  it("is recorded as unreached, and asked again at once on the next run", () => {
    expect(prefetch.updateOutcome({ ok: true, upToDate: true }, "4.5.1", "", true)).toBe(
      "unreached",
    );
    expect(prefetch.updateOutcome({ ok: true, upToDate: true }, "4.5.1", "", false)).toBe(
      "current",
    );
    const now = 1_000_000;
    const ledger = { CMake: { to: "4.5.1", outcome: "unreached", at: now - 1000 } };
    expect(prefetch.alreadyTried(ledger, "CMake", "4.5.1", now)).toBeNull();
    const failed = { CMake: { to: "4.5.1", outcome: "failed", at: now - 1000 } };
    expect(prefetch.alreadyTried(failed, "CMake", "4.5.1", now)).not.toBeNull();
  });

  it("pauses 5 s by default, or the configured time", () => {
    expect(prefetch.retryPause({}, {})).toBe(
      process.env["FRIDAY_RETRY_PAUSE_MS"] === "0" ? 0 : 5000,
    );
    expect(prefetch.retryPause({ retryPauseMs: 7 }, {})).toBe(7);
    expect(prefetch.retryPause({}, { FRIDAY_RETRY_PAUSE_MS: "12" })).toBe(12);
  });
});
