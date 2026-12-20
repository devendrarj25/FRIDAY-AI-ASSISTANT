/**
 * One newest-version truth for the Install Manager: the catalogue (the gate and "Downloads for this PC") takes the
 * scan's newest answer (tools:latest) when it is newer than its feed cache, and an update the page asks for is never
 * refused because an older cache says "current": the installer itself compares and downloads nothing when current.
 * Fake rows, fake answers and a throwaway folder; no network, no clock.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const cat = require_(path.join(root, "electron/installer-catalog.cjs"));

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "friday-onetruth-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const AT = 1_800_000_000_000;
const tool = { id: "ripgrep", kind: "tool", chain: { key: "ripgrep", sources: [] } };
const cached = (version: string, extra: Record<string, unknown> = {}) => ({
  ok: true,
  version,
  source: "github-api",
  pinned: false,
  stale: false,
  checkedAt: AT - 1000,
  upstream: version,
  ...extra,
});
const scan = (versions: Record<string, unknown>, at: number | null = AT) => ({ at, versions });

describe("mergeScanAnswer", () => {
  it("a newer scan answer wins over the cache and reads as fresh", () => {
    expect(cat.mergeScanAnswer(tool, cached("14.1.0"), scan({ ripgrep: "14.2.0" }))).toMatchObject({
      ok: true,
      version: "14.2.0",
      pinned: false,
      stale: false,
      checkedAt: AT,
      via: "primary",
    });
  });
  it("no cache, a failed cache or only a pin takes the scan's answer", () => {
    for (const latest of [
      null,
      { ok: false, error: "network down" },
      cached("14.0.0", { pinned: true, source: "pinned" }),
    ]) {
      expect(
        cat.mergeScanAnswer(tool, latest, scan({ ripgrep: "14.0.0" }))?.version,
        JSON.stringify(latest),
      ).toBe("14.0.0");
    }
  });
  it("an older scan answer never lowers the cache's newest", () => {
    const latest = cached("14.2.0");
    expect(cat.mergeScanAnswer(tool, latest, scan({ ripgrep: "14.1.0" }))).toBe(latest);
  });
  it("an equal answer only refreshes a stale cache's age", () => {
    const out = cat.mergeScanAnswer(
      tool,
      cached("14.2.0", { stale: true }),
      scan({ ripgrep: "14.2.0" }),
    );
    expect(out).toMatchObject({
      version: "14.2.0",
      stale: false,
      checkedAt: AT,
      source: "github-api",
    });
  });
  it("leaves engines, packs, voice and pinned-revision rows and empty answers alone", () => {
    const latest = cached("1.0.0");
    for (const row of [
      { ...tool, kind: "engine" },
      { ...tool, kind: "runtime-pack" },
      { ...tool, chain: { key: "x", sources: [], revisionPolicy: "pinned" } },
    ]) {
      expect(cat.mergeScanAnswer(row, latest, scan({ ripgrep: "9.9.9" }))).toBe(latest);
    }
    for (const answers of [null, scan({}), scan({ ripgrep: "" }), scan({ ripgrep: 9 })]) {
      expect(cat.mergeScanAnswer(tool, latest, answers)).toBe(latest);
    }
  });
  it("a scan answer from a pinned latest spec stays a pin (it can prove 'update', never 'current')", () => {
    const out = cat.mergeScanAnswer(
      { ...tool, latestPinned: true },
      null,
      scan({ ripgrep: "1.0" }),
    );
    expect(out).toMatchObject({ version: "1.0", pinned: true });
    expect(cat.updateStatusOf({ installed: true, installedVersion: "1.0", latest: out })).toBe(
      "unknown",
    );
  });
  it("a pinned scan answer is shown as a pin, never as reached from the official source", () => {
    const out = cat.mergeScanAnswer(
      { ...tool, latestPinned: true },
      null,
      scan({ ripgrep: "1.0" }),
    );
    expect(out).toMatchObject({ source: "pinned", via: "pinned", pinned: true });
  });
  it("an answer with no version number is no answer (it would read as 'current')", () => {
    for (const word of ["Unknown", "latest", "  "]) {
      expect(cat.mergeScanAnswer(tool, null, scan({ ripgrep: word })), word).toBeNull();
      const latest = cached("14.1.0");
      expect(cat.mergeScanAnswer(tool, latest, scan({ ripgrep: word })), word).toBe(latest);
    }
  });
});

describe("planUpdate with installerDecides", () => {
  const row = { id: "git", updateStatus: "current", fit: { state: "supported" } };
  it("a cache that says current or unknown does not refuse; consent and the dial still decide", () => {
    for (const updateStatus of ["current", "unknown", "error"]) {
      const r = { ...row, updateStatus };
      expect(cat.planUpdate({ row: r, autonomy: "full", installerDecides: true })).toMatchObject({
        allowed: true,
        via: "full-autonomy",
      });
      expect(
        cat.planUpdate({ row: r, autonomy: "balanced", installerDecides: true }),
      ).toMatchObject({ allowed: false, needsConsent: true });
      expect(
        cat.planUpdate({
          row: r,
          autonomy: "ask",
          consent: { granted: true },
          installerDecides: true,
        }),
      ).toMatchObject({ allowed: true, via: "consent" });
    }
  });
  it("notify-only, unsupported and unknown rows stay refused", () => {
    expect(
      cat.planUpdate({
        row: { ...row, notifyOnly: true },
        autonomy: "full",
        consent: { granted: true },
        installerDecides: true,
      }),
    ).toMatchObject({ allowed: false, notifyOnly: true });
    expect(
      cat.planUpdate({
        row: { ...row, fit: { state: "unsupported" } },
        autonomy: "full",
        installerDecides: true,
      }).allowed,
    ).toBe(false);
    expect(cat.planUpdate({ autonomy: "full", installerDecides: true }).allowed).toBe(false);
  });
  it("without the flag the old refusal stays", () => {
    expect(cat.planUpdate({ row, autonomy: "full" })).toMatchObject({
      allowed: false,
      reason: "there is no update for this row",
    });
  });
});

describe("the snapshot names the scan's newest", () => {
  const TOOLS = [
    { id: "ripgrep", category: "Dev", latest: { kind: "github", ref: "BurntSushi/ripgrep" } },
    { id: "jq", category: "Dev" },
  ];
  let answers: { at: number | null; versions: Record<string, string> } | null = null;
  const build = () =>
    cat.createInstallerCatalog({
      root: () => dir,
      facts: () => null,
      tools: () => TOOLS,
      detected: () => ({
        tools: [
          { id: "ripgrep", installed: true, version: "14.1.0" },
          { id: "jq", installed: true, version: "1.7.1" },
        ],
      }),
      packs: () => [],
      voice: () => [],
      runners: () => [],
      fetchImpl: async () => {
        throw new Error("network down");
      },
      now: () => AT,
      privacy: () => false,
      online: () => true,
      toolLatest: () => answers,
    });
  type SnapRow = { id: string; latestVersion: string | null; updateStatus: string };
  const rowOf = (snap: { rows: SnapRow[] }, id: string) => snap.rows.find((r) => r.id === id);

  it("with no scan answer a row without a cache stays unknown", () => {
    answers = null;
    const snap = build().snapshot();
    expect(rowOf(snap, "ripgrep")).toMatchObject({ latestVersion: null, updateStatus: "unknown" });
  });
  it("after a scan the same row reads the scan's newest, and the update count follows", () => {
    answers = { at: AT, versions: { ripgrep: "14.2.0", jq: "1.7.1" } };
    const snap = build().snapshot();
    expect(rowOf(snap, "ripgrep")).toMatchObject({
      latestVersion: "14.2.0",
      updateStatus: "update",
      source: "official source",
      via: "primary",
      stale: false,
    });
    expect(rowOf(snap, "jq")).toMatchObject({ latestVersion: "1.7.1", updateStatus: "current" });
    expect(snap.counts.updates).toBe(1);
  });
  it("a throwing answer reader never breaks the snapshot", () => {
    const catalog = cat.createInstallerCatalog({
      root: () => dir,
      tools: () => TOOLS,
      packs: () => [],
      voice: () => [],
      runners: () => [],
      now: () => AT,
      toolLatest: () => {
        throw new Error("boom");
      },
    });
    expect(catalog.snapshot().rows.length).toBe(2);
  });
});
