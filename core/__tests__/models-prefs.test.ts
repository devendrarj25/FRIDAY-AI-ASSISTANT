/**
 * Models page preferences: favourites, hidden and recent models.
 *
 * They only order and hide rows in a list. They are versioned, tolerate a damaged
 * or newer file, keep fields they do not know, lose no row when a list is grouped,
 * and never touch a firewall, a cost policy or a route mode.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  EMPTY_MODELS_PREFS,
  MODELS_PREFS_KEY,
  PREFS_LIST_LIMIT,
  RECENT_ANY,
  RECENT_LIMIT,
  groupByPrefs,
  modelsPrefs,
  parseModelsPrefs,
  serialiseModelsPrefs,
} from "../../src/lib/friday/models-prefs";

const rows = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
const ids = (list: Array<{ id: string }>) => list.map((r) => r.id);

beforeEach(() => {
  modelsPrefs.reset();
  modelsPrefs.showAllHidden();
  modelsPrefs.clearRecent();
});

describe("parse and serialise", () => {
  it("reads nothing, junk or a damaged file as empty preferences, never throwing", () => {
    for (const raw of [undefined, null, 7, "text", [], [1, 2], true]) {
      const prefs = parseModelsPrefs(raw);
      expect(prefs).toMatchObject({ v: 1, favourites: [], hidden: [], recent: {} });
    }
    const damaged = parseModelsPrefs({ favourites: "x", hidden: {}, recent: 5 });
    expect(damaged.favourites).toEqual([]);
    expect(damaged.hidden).toEqual([]);
    expect(damaged.recent).toEqual({});
  });

  it("keeps the first copy of a duplicate, drops blanks, and caps the lists", () => {
    const prefs = parseModelsPrefs({
      favourites: ["a", " a ", "", "b", 3, null],
      hidden: Array.from({ length: PREFS_LIST_LIMIT + 50 }, (_, i) => `m${i}`),
      recent: { brain: Array.from({ length: 20 }, (_, i) => `r${i}`) },
    });
    expect(prefs.favourites).toEqual(["a", "b"]);
    expect(prefs.hidden).toHaveLength(PREFS_LIST_LIMIT);
    expect(prefs.recent["brain"]).toHaveLength(RECENT_LIMIT);
  });

  it("migrates an older shape: no hidden or recent field, and a flat recent list", () => {
    expect(parseModelsPrefs({ favourites: ["a"] })).toMatchObject({
      favourites: ["a"],
      hidden: [],
      recent: {},
    });
    expect(parseModelsPrefs({ recent: ["x", "y"] }).recent).toEqual({ [RECENT_ANY]: ["x", "y"] });
  });

  it("keeps fields a newer build wrote and writes them back", () => {
    const prefs = parseModelsPrefs({ favourites: ["a"], layout: { cols: 3 }, v: 2 });
    expect(prefs.extra).toMatchObject({ layout: { cols: 3 } });
    const stored = serialiseModelsPrefs(prefs);
    expect(stored["layout"]).toEqual({ cols: 3 });
    expect(stored["v"]).toBe(1);
    expect(parseModelsPrefs(stored)).toEqual(prefs);
  });

  it("round-trips what the store holds", () => {
    modelsPrefs.setFavourite("a", true);
    modelsPrefs.noteUsed("brain", "b");
    const snapshot = modelsPrefs.getSnapshot();
    expect(parseModelsPrefs(serialiseModelsPrefs(snapshot))).toEqual(snapshot);
  });

  it("uses a versioned key", () => {
    expect(MODELS_PREFS_KEY).toBe("friday.models.prefs.v1");
    expect(EMPTY_MODELS_PREFS.v).toBe(1);
  });
});

describe("groupByPrefs", () => {
  it("puts every row in exactly one group and loses none", () => {
    const prefs = parseModelsPrefs({
      favourites: ["c", "a", "gone"],
      hidden: ["e", "a"],
      recent: { brain: ["b", "c", "d", "gone"] },
    });
    const g = groupByPrefs(rows, prefs, "brain");
    const all = [...g.favourites, ...g.recent, ...g.rest, ...g.hidden];
    expect(ids(all).sort()).toEqual(ids(rows).sort());
    expect(new Set(ids(all)).size).toBe(rows.length);
    expect(ids(g.hidden)).toEqual(
      ["a", "e"].sort((x, y) => ids(rows).indexOf(x) - ids(rows).indexOf(y)),
    );
    expect(ids(g.favourites)).toEqual(["c"]);
    expect(ids(g.recent)).toEqual(["b", "d"]);
    expect(ids(g.rest)).toEqual([]);
  });

  it("keeps the caller's order for the rest, and the star order for favourites", () => {
    const prefs = parseModelsPrefs({ favourites: ["d", "b"] });
    const g = groupByPrefs(rows, prefs);
    expect(ids(g.favourites)).toEqual(["d", "b"]);
    expect(ids(g.rest)).toEqual(["a", "c", "e"]);
  });

  it("a star never adds a row the caller did not pass", () => {
    const g = groupByPrefs(rows.slice(0, 2), parseModelsPrefs({ favourites: ["e"] }));
    expect(ids(g.favourites)).toEqual([]);
    expect(ids(g.rest)).toEqual(["a", "b"]);
  });
});

describe("the store", () => {
  it("stars and unstars, and notifies a subscriber", () => {
    let calls = 0;
    const off = modelsPrefs.subscribe(() => {
      calls += 1;
    });
    modelsPrefs.toggleFavourite("a");
    expect(modelsPrefs.isFavourite("a")).toBe(true);
    modelsPrefs.toggleFavourite("a");
    expect(modelsPrefs.isFavourite("a")).toBe(false);
    modelsPrefs.setFavourite("a", false);
    expect(calls).toBe(2);
    off();
    modelsPrefs.toggleFavourite("a");
    expect(calls).toBe(2);
  });

  it("hiding a model also drops its star, and showing all brings it back", () => {
    modelsPrefs.setFavourite("a", true);
    modelsPrefs.setHidden("a", true);
    expect(modelsPrefs.isHidden("a")).toBe(true);
    expect(modelsPrefs.isFavourite("a")).toBe(false);
    modelsPrefs.setHidden("b", true);
    modelsPrefs.showAllHidden();
    expect(modelsPrefs.getSnapshot().hidden).toEqual([]);
  });

  it("keeps recent newest first, once per model, capped, per job and for any", () => {
    for (const id of ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m2"]) {
      modelsPrefs.noteUsed("brain", id);
    }
    const recent = modelsPrefs.recentFor("brain");
    expect(recent[0]).toBe("m2");
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(new Set(recent).size).toBe(recent.length);
    expect(modelsPrefs.recentFor("coding")).toEqual([]);
    expect(modelsPrefs.recentFor()[0]).toBe("m2");
    modelsPrefs.clearRecent("brain");
    expect(modelsPrefs.recentFor("brain")).toEqual([]);
    expect(modelsPrefs.recentFor().length).toBeGreaterThan(0);
  });

  it("ignores a blank id", () => {
    modelsPrefs.setFavourite("  ", true);
    modelsPrefs.setHidden("", true);
    modelsPrefs.noteUsed("brain", " ");
    expect(modelsPrefs.getSnapshot()).toMatchObject({ favourites: [], hidden: [], recent: {} });
  });

  it("reset forgets favourites, hidden and recent", () => {
    modelsPrefs.setFavourite("a", true);
    expect(modelsPrefs.getSnapshot().favourites).toEqual(["a"]);
    modelsPrefs.reset();
    expect(modelsPrefs.getSnapshot().favourites).toEqual([]);
  });
});

describe("preferences never reach a firewall", () => {
  it("the module reads no router, policy, privacy or billing code", () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, "../../src/lib/friday/models-prefs.ts"),
      "utf8",
    );
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["./persist"]);
    expect(source).not.toMatch(/setRouteMode|setPolicy|paidAccess|allow-paid|modelAccess/);
  });
});
