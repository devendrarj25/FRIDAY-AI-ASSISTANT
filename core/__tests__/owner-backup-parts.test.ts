/** "Export everything" also carries the work setups and the switches of n8n, and brings them back to a PC without them. */
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const kit = require_("../../tools/applications/work-setups/index.cjs") as {
  run: (input: object, ctx: object) => Promise<Record<string, unknown>>;
};

let root = "";
vi.mock("../../src/lib/friday/brain/tool-forge", async (load) => ({
  ...(await load<object>()),
  invokeToolPack: async (id: string, input: object) => ({
    ok: true,
    value: await kit.run({ ...input, action: id.split("#")[1], root }, { root }),
  }),
}));

const roots: string[] = [];
const newPc = () => roots.push((root = makeTemp("friday-owner-backup-")));
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
  newPc();
});
afterEach(() => {
  vi.unstubAllGlobals();
  roots.splice(0).forEach(removeTemp);
});

it("work setups and n8n switches travel in the one backup file", async () => {
  const { saveDeskParts, restoreDeskParts, saveOwnerParts, restoreOwnerParts, DESK_BACKUP_PARTS } =
    await import("../../src/lib/friday/owner-backup");
  const { listSetups, setupAction } = await import("../../src/lib/friday/work-setups");
  const { n8nSettings, setN8nSetting } = await import("../../src/lib/friday/n8n-settings");
  const parts = DESK_BACKUP_PARTS.filter((part) => part.key === "setups");
  // Nothing saved yet: the file names no setups.
  expect(await saveDeskParts(parts)).toEqual({});

  await setupAction("save_setup", { name: "Tax", open: ["https://example.com/gst"], quiet: true });
  await setupAction("save_setup", { name: "Study", open: ["https://example.com/a"] });
  setN8nSetting("exposeTools", false);
  const file = JSON.parse(JSON.stringify({ ...saveOwnerParts(), ...(await saveDeskParts(parts)) }));

  newPc();
  setN8nSetting("exposeTools", true);
  await setupAction("save_setup", { name: "study", open: ["https://example.com/mine"] });
  expect(await restoreDeskParts(file, parts)).toEqual([
    { key: "setups", one: "work setup", count: 1 },
  ]);
  const now = await listSetups();
  expect(now.map((setup) => setup.name).sort()).toEqual(["Tax", "study"]);
  expect(now.find((setup) => setup.name === "Tax")).toMatchObject({
    items: 1,
    with: { quiet: true },
  });
  expect(await restoreDeskParts(file, parts)).toEqual([]);
  expect(restoreOwnerParts({ n8n: file.n8n })).toEqual([
    { key: "n8n", one: "n8n setting", count: 1 },
  ]);
  expect(n8nSettings().exposeTools).toBe(false);
  expect(await restoreDeskParts({ setups: "nonsense" }, parts)).toEqual([]);
});

it("a part that breaks does not cost the others", async () => {
  const { saveDeskParts, restoreDeskParts } = await import("../../src/lib/friday/owner-backup");
  const broken = {
    key: "broken",
    one: "thing",
    save: () => Promise.reject(new Error("gone")),
    restore: () => Promise.reject(new Error("gone")),
  };
  const good = {
    key: "good",
    one: "thing",
    save: async () => ({ ok: true, data: [1] }),
    restore: async () => ({ ok: true, count: 1 }),
  };
  const file = await saveDeskParts([broken, good]);
  expect(file).toEqual({ good: [1] });
  expect(await restoreDeskParts({ broken: 1, good: [1] }, [broken, good])).toHaveLength(1);
});
