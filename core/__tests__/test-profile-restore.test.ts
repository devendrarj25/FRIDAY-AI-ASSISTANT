import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  utimesSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const paths = require_(resolve(__dirname, "../../electron/friday-paths.cjs"));

/** The Test update sets profiles/test aside as profiles/.test-keep-<tick>; boot puts it back if nothing else holds the place. */
describe("restoreTestProfile", () => {
  let root: string;
  let profiles: string;
  const lines: string[] = [];
  const opts = (extra: Record<string, unknown> = {}) => ({
    profile: "test",
    env: {},
    log: (m: string) => lines.push(m),
    ...extra,
  });
  const keep = (tick: string, file = "data.txt") => {
    const dir = join(profiles, `.test-keep-${tick}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), tick);
    const t = new Date(1_700_000_000_000 + Number(tick) * 1000);
    utimesSync(dir, t, t);
    return dir;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "friday-keep-"));
    profiles = join(root, "profiles");
    mkdirSync(profiles, { recursive: true });
    lines.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("restores into a missing profiles/test", () => {
    keep("1");
    const r = paths.restoreTestProfile(root, opts());
    expect(r.restored).toBe(true);
    expect(existsSync(join(profiles, "test", "data.txt"))).toBe(true);
    expect(existsSync(join(profiles, ".test-keep-1"))).toBe(false);
    expect(lines).toHaveLength(1);
  });

  it("restores into an empty or placeholder-only profiles/test", () => {
    keep("1");
    mkdirSync(join(profiles, "test"));
    writeFileSync(join(profiles, "test", ".gitkeep"), "");
    expect(paths.restoreTestProfile(root, opts()).restored).toBe(true);
    expect(existsSync(join(profiles, "test", "data.txt"))).toBe(true);
  });

  it("restores over the empty folders ensureStructure creates before the restore can run", () => {
    keep("1");
    const before = { profile: paths.profile() };
    try {
      paths.setProfile("test");
      paths.setRoot(root);
      paths.ensureStructure(root);
      expect(readdirSync(join(profiles, "test")).length).toBeGreaterThan(0);
      const r = paths.restoreTestProfile(root, opts());
      expect(r.restored).toBe(true);
      expect(existsSync(join(profiles, "test", "data.txt"))).toBe(true);
      expect(existsSync(join(profiles, ".test-keep-1"))).toBe(false);
    } finally {
      paths.setProfile(before.profile);
      paths.setRoot(null);
    }
  });

  it("still keeps a profile where any real file sits among the empty folders", () => {
    keep("1");
    mkdirSync(join(profiles, "test", "memory", "deep"), { recursive: true });
    mkdirSync(join(profiles, "test", "config"), { recursive: true });
    writeFileSync(join(profiles, "test", "memory", "deep", "note.txt"), "x");
    const r = paths.restoreTestProfile(root, opts());
    expect(r).toMatchObject({ restored: false, kept: true });
    expect(existsSync(join(profiles, "test", "memory", "deep", "note.txt"))).toBe(true);
  });

  it("keeps everything when profiles/test holds data", () => {
    keep("1");
    mkdirSync(join(profiles, "test"));
    writeFileSync(join(profiles, "test", "real.txt"), "x");
    const r = paths.restoreTestProfile(root, opts());
    expect(r).toMatchObject({ restored: false, kept: true });
    expect(existsSync(join(profiles, ".test-keep-1", "data.txt"))).toBe(true);
    expect(existsSync(join(profiles, "test", "data.txt"))).toBe(false);
  });

  it("restores the newest of several and leaves the older ones", () => {
    keep("1");
    keep("3");
    keep("2");
    const r = paths.restoreTestProfile(root, opts());
    expect(r.restored).toBe(true);
    expect(r.left).toBe(2);
    expect(readdirSync(profiles).sort()).toEqual([".test-keep-1", ".test-keep-2", "test"]);
  });

  it("does nothing for the production profile", () => {
    keep("1");
    const r = paths.restoreTestProfile(root, opts({ profile: "production" }));
    expect(r).toMatchObject({ restored: false, kept: false });
    expect(existsSync(join(profiles, "test"))).toBe(false);
  });

  it("does nothing under readiness or self-test", () => {
    keep("1");
    expect(paths.restoreTestProfile(root, opts({ env: { FRIDAY_READINESS: "1" } })).restored).toBe(
      false,
    );
    expect(
      paths.restoreTestProfile(root, opts({ env: { FRIDAY_BOOT_SELFTEST: "1" } })).restored,
    ).toBe(false);
    expect(existsSync(join(profiles, "test"))).toBe(false);
  });

  it("is idempotent and never throws", () => {
    keep("1");
    expect(paths.restoreTestProfile(root, opts()).restored).toBe(true);
    expect(paths.restoreTestProfile(root, opts()).restored).toBe(false);
    expect(() => paths.restoreTestProfile(join(root, "missing"), opts())).not.toThrow();
    expect(() => paths.restoreTestProfile(null, opts())).not.toThrow();
  });
});
