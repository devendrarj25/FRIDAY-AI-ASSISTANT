/**
 * A private memory row (health, religion, politics, sexuality, money, identity) keeps its words in the desktop vault,
 * sealed with the OS keystore. Everywhere else the row is a stub: the state file, the backup, the SQLite rows, the vector
 * copy, the mirror, the export and the packet a model reads never hold the words. Credential-like text is still refused.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  admitMemory,
  exportFabricBundle,
  resetMemoryFabric,
} from "../../src/lib/friday/brain/memory-fabric";
import { extractExplicit } from "../../src/lib/friday/brain/memory-extract";
import { packTurnContext } from "../../src/lib/friday/brain/memory-policy";
import { vectorIndex } from "../../src/lib/friday/brain/vector-index";
import { memory } from "../../src/lib/friday/self/memory-engine";
import {
  primeMemoryVault,
  revealSensitive,
  useMemoryVaultForTests,
} from "../../src/lib/friday/self/memory-vault";

const require_ = createRequire(import.meta.url);
const secretBox = require_("../../electron/secret-box.cjs") as {
  useForTests: (fake: unknown) => void;
  settled: (file: string) => Promise<unknown>;
};
const vault = require_("../../electron/memory-vault.cjs") as {
  status: () => Promise<{ available: boolean }>;
  set: (file: string, id: string, entry: unknown) => Promise<{ ok: boolean }>;
  get: (file: string, ids: string[]) => Promise<Record<string, { title: string; text: string }>>;
  remove: (file: string, ids: string[]) => Promise<{ removed: number }>;
};

const PRIVATE = "mujhe diabetes hai aur main roz dawai leta hoon";

/** An OS keystore stand-in: ciphertext is the text reversed and prefixed, so a plain read shows nothing readable. */
const fakeKeystore = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (text: string) =>
    Buffer.from(`sealed:${[...text].reverse().join("")}`, "utf8"),
  decryptStringAsync: async (buffer: Buffer) => ({
    result: [...buffer.toString("utf8").slice("sealed:".length)].reverse().join(""),
    shouldReEncrypt: false,
  }),
};

describe("the desktop vault module", () => {
  let dir = "";
  let file = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-vault-"));
    file = path.join(dir, "sensitive.vault.json");
    secretBox.useForTests(fakeKeystore);
  });
  afterEach(() => {
    secretBox.useForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("seals the words, reads them back, and deletes them", async () => {
    expect(await vault.status()).toEqual({ available: true });
    expect(await vault.set(file, "mem-1", { title: "Health", text: PRIVATE })).toEqual({
      ok: true,
    });
    await secretBox.settled(file);
    const onDisk = fs.readFileSync(file, "utf8");
    expect(onDisk).not.toContain("diabetes");
    expect(onDisk).not.toContain("dawai");
    expect(await vault.get(file, ["mem-1", "nope"])).toEqual({
      "mem-1": { title: "Health", text: PRIVATE },
    });
    expect(await vault.remove(file, ["mem-1"])).toEqual({ removed: 1 });
    expect(await vault.get(file, ["mem-1"])).toEqual({});
  });

  it("forgetting a row leaves its sealed words in no backup copy", async () => {
    await vault.set(file, "row-a", { title: "A", text: "alpha private words" });
    await vault.set(file, "row-b", { title: "B", text: "beta private words" });
    await secretBox.settled(file);
    expect(await vault.remove(file, ["row-a"])).toEqual({ removed: 1 });
    await secretBox.settled(file);
    const sealedA = `sealed:${[...JSON.stringify({ title: "A", text: "alpha private words" })].reverse().join("")}`;
    const encA = Buffer.from(sealedA, "utf8").toString("base64");
    for (const copy of [file, `${file}.bak`]) {
      if (!fs.existsSync(copy)) continue;
      expect(fs.readFileSync(copy, "utf8")).not.toContain(encA);
    }
    // a torn main file falls back to the backup, which must not bring the removed row back
    fs.writeFileSync(file, "{ torn");
    expect(await vault.get(file, ["row-a", "row-b"])).toEqual({
      "row-b": { title: "B", text: "beta private words" },
    });
  });

  it("refuses bad ids and empty text, and stores nothing in plain text when the keystore is gone", async () => {
    expect((await vault.set(file, "../escape", { title: "x", text: PRIVATE })).ok).toBe(false);
    expect((await vault.set(file, "mem-2", { title: "x", text: "   " })).ok).toBe(false);
    secretBox.useForTests({ ...fakeKeystore, isAsyncEncryptionAvailable: async () => false });
    expect((await vault.set(file, "mem-3", { title: "x", text: PRIVATE })).ok).toBe(false);
    expect(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "").not.toContain("diabetes");
  });
});

describe("a private row in the engine", () => {
  const store = new Map<string, string>();
  const sealed = new Map<string, { title: string; text: string }>();
  const removed: string[] = [];

  beforeEach(async () => {
    store.clear();
    sealed.clear();
    removed.length = 0;
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
    useMemoryVaultForTests({
      status: async () => ({ available: true }),
      get: async (ids) =>
        Object.fromEntries(ids.filter((id) => sealed.has(id)).map((id) => [id, sealed.get(id)!])),
      set: async (id, entry) => {
        sealed.set(id, entry);
        return { ok: true };
      },
      remove: async (ids) => {
        removed.push(...ids);
        for (const id of ids) sealed.delete(id);
        return { removed: ids.length };
      },
    });
    await primeMemoryVault();
    memory.resetForTests();
    resetMemoryFabric();
  });
  afterEach(() => {
    useMemoryVaultForTests(undefined);
    vi.unstubAllGlobals();
  });

  const admitPrivate = () => {
    const candidate = extractExplicit(PRIVATE)!;
    expect(candidate.sensitivity).toBe("sensitive");
    return admitMemory({
      title: candidate.title,
      text: candidate.text,
      source: "teach",
      verified: true,
      explicit: true,
      reteach: true,
      tier: "semantic",
      kind: "semantic",
      sensitivity: candidate.sensitivity,
    });
  };

  it("keeps the words only in the vault; the row is a stub", async () => {
    const done = admitPrivate();
    expect(done.stored).toBe(true);
    const row = done.item!;
    expect(row).toMatchObject({ sensitivity: "sensitive", title: "(sensitive)", text: "" });
    await Promise.resolve();
    expect(sealed.get(row.id)?.text).toContain("diabetes");
    expect(await revealSensitive([row.id])).toMatchObject({
      [row.id]: { title: expect.any(String) },
    });
  });

  it("the words are in no saved copy, export, vector payload or model packet", async () => {
    const row = admitPrivate().item!;
    memory.backup();
    memory.flush();
    const everywhere = [
      JSON.stringify(memory.getSnapshot().items),
      memory.export(),
      exportFabricBundle(),
      ...store.values(),
    ].join("\n");
    const hit = /.{80}(?:diabetes|dawai).{40}/is.exec(everywhere);
    expect(hit?.[0] ?? "").toBe("");

    // The vector copy (what the kernel receives) skips a sealed row.
    const calls: Array<{ method: string; params: unknown }> = [];
    (vectorIndex as unknown as { bridge: unknown }).bridge = {
      call: async (method: string, params: unknown) => {
        calls.push({ method, params });
        return { ok: true };
      },
    };
    await vectorIndex.syncLocalMemory();
    expect(JSON.stringify(calls)).not.toMatch(/diabetes|dawai/i);
    expect(JSON.stringify(calls)).not.toContain(row.id);
    (vectorIndex as unknown as { bridge: unknown }).bridge = null;

    // The packet that may reach a model: a stub fact carries no words, and credential-like text is withheld anyway.
    const packet = packTurnContext({
      transcript: [{ role: "user", text: "how am I doing" }],
      facts: [{ id: row.id, text: row.text || row.title, source: "memory", at: 1 }],
      ask: "how am I doing health dawai",
      now: 10,
    });
    expect(JSON.stringify(packet.forModel)).not.toMatch(/diabetes|dawai/i);
  });

  it("the same private sentence again is one row, found by its hash", () => {
    const first = admitPrivate();
    const second = admitPrivate();
    expect(second.duplicate).toBe(true);
    expect(second.item!.id).toBe(first.item!.id);
    expect(memory.getSnapshot().items.filter((i) => i.sensitivity === "sensitive")).toHaveLength(1);
  });

  it("forgetting the row deletes its sealed words", () => {
    const row = admitPrivate().item!;
    memory.forget(row.id);
    expect(removed).toContain(row.id);
    expect(memory.getSnapshot().items.some((i) => i.id === row.id)).toBe(false);
  });

  it("a row whose words could not be sealed does not stay half stored", async () => {
    useMemoryVaultForTests({
      status: async () => ({ available: true }),
      get: async () => ({}),
      set: async () => ({ ok: false }),
      remove: async () => ({ removed: 0 }),
    });
    await primeMemoryVault();
    const row = admitPrivate().item!;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(memory.getSnapshot().items.some((i) => i.id === row.id)).toBe(false);
  });

  it("without a vault a private fact is not stored at all", () => {
    useMemoryVaultForTests(null);
    const done = admitPrivate();
    expect(done).toMatchObject({ stored: false, item: null });
    expect(done.reason).toMatch(/secure storage/);
    expect(memory.getSnapshot().items.some((i) => /diabetes/i.test(i.text))).toBe(false);
  });

  it("credential-like text is still refused, never sealed", () => {
    const decoy = ["my pass", "word is hunter", "2 and I take dawai"].join("");
    const done = admitMemory({
      title: "Note",
      text: decoy,
      source: "teach",
      verified: true,
      explicit: true,
    });
    expect(done.stored).toBe(false);
    expect(done.reason).toMatch(/credential/);
    expect(sealed.size).toBe(0);
  });
});
