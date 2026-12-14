/**
 * A pinned helper whose official source lists no SHA-256 (the openWakeWord embedding model) is held to the SHA-256 and
 * size the repository keeps for its one release file (`knownGood`), so its Install Manager row offers Download with no
 * "not available" note, and a setup reason about a refused download raises no notice. Fake folders in a temp dir and a
 * fake resolver; no network, no real PC.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rowActions, rowView } from "../../src/lib/friday/installer-fit";
import { fakeRow } from "./helpers/installer-catalog-fixtures";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const catalog = require_(path.join(root, "electron/installer-catalog.cjs"));
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const SHA = "70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f";
const wakeRow = (base: string, deps: Record<string, unknown> = {}) =>
  catalog
    .voiceRows(base, deps)
    .find((row: { id: string }) => row.id === "voice:wake-embed") as Record<string, unknown>;

const emptyRoot = () => {
  const base = mkdtempSync(path.join(tmpdir(), "no-digest-"));
  temps.push(base);
  return base;
};

describe("a helper with no vendor digest is held to the repository's pin, and offered", () => {
  it("offers Download with no 'not available' note even before the resolver has answered", () => {
    const row = wakeRow(emptyRoot(), { pinResolver: { readResolved: () => null } });
    expect(row["installed"]).toBe(false);
    expect(row["needsRelease"]).toBeUndefined();
    expect(row["note"]).toBeUndefined();
    expect(
      rowActions(fakeRow(row as never), {
        target: { via: "models", id: "wake-embed" },
        busy: false,
      }).install,
    ).not.toBeNull();
    // The reason it may be offered: the spec carries the knownGood SHA-256 and size read from the release address.
    const weights = require_(path.join(root, "electron/voice-weights.cjs"));
    expect(weights.HELPER_SPECS["wake-embed"].knownGood).toMatchObject({
      sha256: SHA,
      size: 1326578,
    });
    expect(weights.HELPER_SPECS["wake-embed"].firstSeenOk).toBeUndefined();
  });

  it("stays offered whatever the last answer lists, and an installed copy carries no note", () => {
    for (const answer of [
      null,
      { ok: true, size: 1326578, sha256: null },
      { ok: true, size: 1326578, sha256: SHA },
    ]) {
      const row = wakeRow(emptyRoot(), { pinResolver: { readResolved: () => answer } });
      expect(row["needsRelease"]).toBeUndefined();
      expect(row["note"]).toBeUndefined();
    }
    const base = emptyRoot();
    mkdirSync(path.join(base, "models", "wake"), { recursive: true });
    writeFileSync(path.join(base, "models", "wake", "wake-embed.onnx"), "x");
    const row = wakeRow(base, { pinResolver: { readResolved: () => null } });
    expect(row["installed"]).toBe(true);
    expect(row["needsRelease"]).toBeUndefined();
  });

  it("no voice row says 'no vendor SHA-256'", () => {
    const rows = catalog.voiceRows(emptyRoot(), { pinResolver: { readResolved: () => null } });
    expect(rows.filter((r: { note?: string }) => /no vendor SHA-256/.test(r.note ?? ""))).toEqual(
      [],
    );
    const source = require_("node:fs").readFileSync(
      path.join(root, "electron/installer-catalog.cjs"),
      "utf8",
    );
    expect(source).not.toMatch(/lists no vendor SHA-256/);
  });

  it("raises no setup notice for the resolver's refusal", () => {
    const reason =
      "wake-embed did not download (the publisher lists no SHA-256 for this file, so it is not installed unchecked (no digest is published: a file without a digest is accepted only for an installable row that names its signer)); optional, the bundled wake scorer stays in use";
    expect(notices.isRealFailure({ id: "voice:wake-embed", label: "wake-embed", reason })).toBe(
      false,
    );
  });
});

describe("the wake embedding pin is data, not a typed digest in the pin table", () => {
  const weights = () => require_(path.join(root, "electron/voice-weights.cjs"));
  const vendor = () => require_(path.join(root, "electron/vendor-sources.cjs"));

  it("lives in config/tool-sources as the row 'voice:wake-embed' and passes the pin rules", () => {
    const row = vendor().loadToolSources().rows["voice:wake-embed"];
    expect(row?.knownGood).toMatchObject({
      version: "0.5.1",
      tag: "v0.5.1",
      sha256: SHA,
      size: 1326578,
      url: "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/embedding_model.onnx",
    });
    expect(vendor().knownGoodProblem(row.knownGood, { hosts: row.hosts })).toBe("");
  });

  it("voice-weights reads the same pin through the data row, and voice-pins.cjs no longer holds it", () => {
    const row = vendor().loadToolSources().rows["voice:wake-embed"];
    expect(weights().HELPER_SPECS["wake-embed"].knownGood).toEqual(row.knownGood);
    expect(
      require_(path.join(root, "electron/voice-pins.cjs")).WAKE_EMBED_KNOWN_GOOD,
    ).toBeUndefined();
    const text = readFileSync(path.join(root, "electron/voice-pins.cjs"), "utf8");
    expect(text).not.toContain(SHA);
    expect(text).not.toMatch(/WAKE_EMBED_KNOWN_GOOD/);
  });

  it("with no source answering, the data pin stands in with its digest and size; a bad pin does not", async () => {
    const pinResolver = require_(path.join(root, "electron/pin-resolver.cjs"));
    const down = async () => new Response(null, { status: 503 });
    const ask = (spec: unknown) =>
      pinResolver.resolve(spec, {
        root: emptyRoot(),
        fetchImpl: down,
        retryPauseMs: 0,
        passPausesMs: [],
      });
    const spec = weights().HELPER_SPECS["wake-embed"];
    const got = await ask({ ...spec });
    expect(got).toMatchObject({ ok: true, sha256: SHA, size: 1326578, digestSource: "pinned" });
    for (const bad of [
      {
        ...spec.knownGood,
        url: "http://github.com/dscripka/openWakeWord/releases/download/v0.5.1/e.onnx",
      },
      { ...spec.knownGood, url: "https://evil.example/v0.5.1/embedding_model.onnx" },
      { ...spec.knownGood, sha256: "ABC" },
    ]) {
      const refused = await ask({ ...spec, knownGood: bad });
      expect(refused.ok).toBe(false);
      expect(refused.sha256).toBeNull();
    }
  });
});
