/**
 * A pinned helper whose official source lists no SHA-256 (the openWakeWord embedding model) is an offered row, not a
 * broken one: the Install Manager row says "not available" in plain words and shows no Download, and the setup reason
 * that comes with it raises no notice. The row lifts when the pin resolver's last answer carries a digest. Fake
 * folders in a temp dir and a fake resolver; no network, no real PC.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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

describe("a helper with no vendor digest", () => {
  it("is offered with a plain note and no Download while the resolver knows no digest", () => {
    const row = wakeRow(emptyRoot(), { pinResolver: { readResolved: () => null } });
    expect(row["installed"]).toBe(false);
    expect(row["needsRelease"]).toBe(true);
    expect(String(row["note"])).toMatch(
      /^Not available: the openWakeWord release lists no vendor SHA-256/,
    );
    expect(String(row["note"])).toMatch(/nothing is wrong on this PC/);
    const view = rowView(fakeRow(row as never), new Map(), 0);
    expect(view.noteLine).toBe(row["note"]);
    expect(
      rowActions(fakeRow(row as never), {
        target: { via: "models", id: "wake-embed" },
        busy: false,
      }).install,
    ).toBeNull();
  });

  it("stays offered when the last answer lists a size and no digest", () => {
    const row = wakeRow(emptyRoot(), {
      pinResolver: { readResolved: () => ({ ok: true, size: 1326578, sha256: null }) },
    });
    expect(row["needsRelease"]).toBe(true);
  });

  it("offers Download again once the resolver's answer carries a SHA-256", () => {
    const row = wakeRow(emptyRoot(), {
      pinResolver: { readResolved: () => ({ ok: true, size: 1326578, sha256: SHA }) },
    });
    expect(row["needsRelease"]).toBeUndefined();
    expect(row["note"]).toBeUndefined();
    expect(row["installed"]).toBe(false);
  });

  it("carries no note once the file is installed, and no other voice row gets one", () => {
    const base = emptyRoot();
    mkdirSync(path.join(base, "models", "wake"), { recursive: true });
    writeFileSync(path.join(base, "models", "wake", "wake-embed.onnx"), "x");
    const row = wakeRow(base, { pinResolver: { readResolved: () => null } });
    expect(row["installed"]).toBe(true);
    expect(row["needsRelease"]).toBeUndefined();
    const others = catalog
      .voiceRows(emptyRoot(), { pinResolver: { readResolved: () => null } })
      .filter((r: { id: string }) => r.id !== "voice:wake-embed" && r.id !== "voice:lekhani-hi");
    expect(others.filter((r: { note?: string }) => /no vendor SHA-256/.test(r.note ?? ""))).toEqual(
      [],
    );
  });

  it("raises no setup notice for the resolver's refusal", () => {
    const reason =
      "wake-embed did not download (the publisher lists no SHA-256 for this file, so it is not installed unchecked (no digest is published: a file without a digest is accepted only for an installable row that names its signer)); optional, the bundled wake scorer stays in use";
    expect(notices.isRealFailure({ id: "voice:wake-embed", label: "wake-embed", reason })).toBe(
      false,
    );
  });
});
