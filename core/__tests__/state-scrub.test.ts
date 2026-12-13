/**
 * Forgetting a record rewrites every saved copy of the state file: the live file, its `.bak` (plain or `{ at, body }`) and
 * the set-aside `.corrupt-*` copies. Rows that do not match stay, the rest of the file is untouched.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import { scrubState as bridgeScrub, writeState } from "../../src/lib/friday/persist";

const require_ = createRequire(import.meta.url);
const store = require_("../../electron/state-store.cjs") as {
  scrubState: (
    file: string,
    shouldDrop: (row: Record<string, unknown>) => boolean,
    opts?: { rawNeedles?: string[] },
  ) => { dropped: number; files: number };
};

const dirs: string[] = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-scrub-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const GONE = { id: "mem-gone-1", title: "Gone", text: "the garage key hangs by the door" };
const KEEP = { id: "mem-keep-1", title: "Keep", text: "the tea is in the second drawer" };
const read = (file: string) => fs.readFileSync(file, "utf8");
const drop = (row: Record<string, unknown>) => row["id"] === GONE.id;

describe("scrubbing the saved copies of a state file", () => {
  it("removes the row from the file, the .bak, the {at, body} copy and every .corrupt-* copy", () => {
    const dir = scratch();
    const file = path.join(dir, "friday.memory.v1.json");
    fs.writeFileSync(file, JSON.stringify([GONE, KEEP]));
    fs.writeFileSync(`${file}.bak`, JSON.stringify({ at: 5, body: [KEEP, GONE] }));
    fs.writeFileSync(`${file}.corrupt-1`, JSON.stringify([GONE]) + "{{ cut off");
    fs.writeFileSync(`${file}.corrupt-2`, JSON.stringify({ items: [GONE, KEEP] }));
    fs.writeFileSync(`${file}.corrupt-3`, "{ not json at all, but mentions mem-keep-1 only }");
    const other = path.join(dir, "friday.other.json");
    fs.writeFileSync(other, JSON.stringify([GONE]));

    const result = store.scrubState(file, drop, { rawNeedles: [GONE.id] });

    expect(result.dropped).toBe(3);
    expect(JSON.parse(read(file))).toEqual([KEEP]);
    expect(JSON.parse(read(`${file}.bak`))).toEqual({ at: 5, body: [KEEP] });
    expect(JSON.parse(read(`${file}.corrupt-2`))).toEqual({ items: [KEEP] });
    // A damaged copy that mentions the id cannot be filtered row by row, so it is removed; one that does not stays.
    expect(fs.existsSync(`${file}.corrupt-1`)).toBe(false);
    expect(fs.existsSync(`${file}.corrupt-3`)).toBe(true);
    // Another file is not this file's copy.
    expect(JSON.parse(read(other))).toEqual([GONE]);
    for (const name of fs.readdirSync(dir)) {
      if (name === "friday.other.json" || name.includes("corrupt-3")) continue;
      expect(read(path.join(dir, name))).not.toContain(GONE.id);
      expect(read(path.join(dir, name))).not.toContain(GONE.text);
    }
  });

  it("does not touch a file that holds no matching row, and a missing file is fine", () => {
    const dir = scratch();
    const file = path.join(dir, "friday.memory.v1.json");
    const body = JSON.stringify([KEEP]);
    fs.writeFileSync(file, body);
    const before = fs.statSync(file).mtimeMs;
    expect(store.scrubState(file, drop)).toEqual({ dropped: 0, files: 0 });
    expect(read(file)).toBe(body);
    expect(fs.statSync(file).mtimeMs).toBe(before);
    expect(store.scrubState(path.join(dir, "nothing.json"), drop)).toEqual({
      dropped: 0,
      files: 0,
    });
  });

  it("the renderer bridge lands a waiting write first, then scrubs; without a bridge it is a no-op", async () => {
    expect(await bridgeScrub("friday.memory.v1", { ids: ["x"], texts: [] })).toEqual({
      dropped: 0,
      files: 0,
    });
    const calls: string[] = [];
    const store_ = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store_.get(key) ?? null,
        setItem: (key: string, value: string) => void store_.set(key, value),
        removeItem: (key: string) => void store_.delete(key),
      },
      friday: {
        setState: async (namespace: string) => {
          calls.push(`set:${namespace}`);
          return true;
        },
        scrubState: async (namespace: string) => {
          calls.push(`scrub:${namespace}`);
          return { dropped: 2, files: 1 };
        },
      },
    });
    writeState("friday.memory.v1", [GONE]);
    const answer = await bridgeScrub("friday.memory.v1", { ids: [GONE.id], texts: [GONE.text] });
    expect(answer).toEqual({ dropped: 2, files: 1 });
    expect(calls).toEqual(["set:friday.memory.v1", "scrub:friday.memory.v1"]);
    expect(await bridgeScrub("friday.memory.v1", { ids: [], texts: [] })).toEqual({
      dropped: 0,
      files: 0,
    });
  });
});
