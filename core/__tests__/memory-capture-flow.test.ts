/**
 * The write path end to end: the owner's sentence becomes one episode, a candidate fact goes through the gate, and a
 * stored fact is traceable to the episode, deduped when said again, and superseded with a reason when the owner says
 * the opposite. A guess is asked about, never silently kept.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// A call-through spy: the file's own tests still run the real second pass; the core-brain test counts the calls.
vi.mock("../../src/lib/friday/brain/memory-capture", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/friday/brain/memory-capture")>();
  return { ...actual, captureWithLocalModel: vi.fn(actual.captureWithLocalModel) };
});

import {
  captureTurnMemory,
  captureWithLocalModel,
  memoryWriteProposalId,
  resetCaptureClock,
} from "../../src/lib/friday/brain/memory-capture";
import { coreBrain } from "../../src/lib/friday/brain/core-brain";
import { asLocalCompleter } from "../../src/lib/friday/brain/memory-extract";
import { admitMemory, resetMemoryFabric } from "../../src/lib/friday/brain/memory-fabric";
import {
  clearPendingChange,
  pendingChange,
  readSettingsIntent,
} from "../../src/lib/friday/brain/settings-intents";
import { userProfile } from "../../src/lib/friday/brain/user-profile";
import { governance } from "../../src/lib/friday/self/governance";
import { memory, trueDuring } from "../../src/lib/friday/self/memory-engine";
import { primeMemoryVault, useMemoryVaultForTests } from "../../src/lib/friday/self/memory-vault";

const rows = () => memory.getSnapshot().items;
const factsOf = (predicate: string) => rows().filter((row) => row.predicate === predicate);

async function rememberThat(sentence: string) {
  const intent = readSettingsIntent(sentence, "typed");
  expect(intent && "kind" in intent ? intent.kind : null).toBe("staged");
  await pendingChange()!.apply();
  clearPendingChange();
}

beforeEach(() => {
  memory.resetForTests();
  resetMemoryFabric();
  governance.resetForTests();
  userProfile.resetForTests();
  clearPendingChange();
  resetCaptureClock();
  useMemoryVaultForTests(undefined);
});

describe("yaad rakhna ki mera bhai Rahul hai", () => {
  it("makes one admitted triple with its source episode, and a repeat is deduped", async () => {
    await rememberThat("yaad rakhna ki mera bhai Rahul hai");
    const brother = factsOf("brother");
    expect(brother).toHaveLength(1);
    expect(brother[0]).toMatchObject({
      subject: "user",
      predicate: "brother",
      object: "Rahul",
      tier: "semantic",
      verified: true,
    });
    const episode = rows().find((row) => row.id === brother[0]!.relatedIds?.[0]);
    expect(episode).toMatchObject({ tier: "episodic", kind: "episodic" });
    expect(episode?.text).toBe("mera bhai Rahul hai");

    await rememberThat("yaad rakhna ki mera bhai Rahul hai");
    expect(factsOf("brother")).toHaveLength(1);
    expect(userProfile.getSnapshot().notes.split("\n")).toHaveLength(1);
  });

  it("is finished when the call returns: the row exists before anything is awaited again", () => {
    const report = captureTurnMemory({ prompt: "mera naam Dev hai", taskId: "t1" });
    expect(report.stored).toBe(1);
    expect(factsOf("name")).toHaveLength(1);
  });
});

describe("a later opposite statement supersedes with a reason", () => {
  it("chai pasand hai, then chai pasand nahi", async () => {
    await rememberThat("yaad rakhna ki mujhe chai pasand hai");
    await rememberThat("yaad rakhna ki mujhe chai pasand nahi");
    const all = rows().filter((row) => row.object === "chai");
    expect(all).toHaveLength(2);
    const old = all.find((row) => row.predicate === "likes")!;
    const fresh = all.find((row) => row.predicate === "dislikes")!;
    expect(old.supersededAt).toBeTypeOf("number");
    expect(old.tier).toBe("archived");
    expect(old.invalidReason).toMatch(/replaced by what the owner said later/);
    expect(old.invalidReason).toMatch(/chai/);
    expect(fresh.supersededAt).toBeUndefined();

    // Default recall no longer offers the old like; a question about the past still finds it.
    expect(memory.retrieve("chai pasand", 6).some((hit) => hit.item.id === old.id)).toBe(false);
    expect(trueDuring(old, { from: old.createdAt - 1, to: old.createdAt + 1 })).toBe(true);
    const past = memory.retrieveAsOf(
      "chai pasand",
      { from: old.createdAt - 1, to: old.createdAt + 1 },
      6,
    );
    expect(past.some((hit) => hit.item.id === old.id)).toBe(true);
  });

  it("a new name replaces the old one; a guess never does", () => {
    captureTurnMemory({ prompt: "mera naam Dev hai", taskId: "t1" });
    captureTurnMemory({ prompt: "mera naam Devendra hai", taskId: "t2" });
    const names = factsOf("name");
    expect(names.filter((row) => !row.supersededAt).map((row) => row.object)).toEqual(["Devendra"]);
    expect(names.find((row) => row.object === "Dev")?.invalidReason).toMatch(/owner said later/);

    // A habit read from a casual line is a guess: it is asked about, so it cannot replace anything.
    const guess = captureTurnMemory({ prompt: "hamesha dark mode mein kaam karna", taskId: "t2" });
    expect(guess).toMatchObject({ stored: 0, asked: 1 });
  });
});

describe("the dial decides store, ask or refuse", () => {
  const said = "mujhe chai pasand hai";

  it("Balanced stores a plain statement and asks about a guess", () => {
    expect(captureTurnMemory({ prompt: said, taskId: "t" }, { dial: "balanced" })).toMatchObject({
      stored: 1,
      asked: 0,
    });
    const guess = captureTurnMemory(
      { prompt: "hamesha dark mode mein kaam karna", taskId: "t" },
      { dial: "balanced" },
    );
    expect(guess).toMatchObject({ stored: 0, asked: 1 });
    const proposal = governance.get(memoryWriteProposalId("hamesha dark mode mein kaam karna"));
    expect(proposal).toMatchObject({ risk: "risky", kind: "research" });
    expect(proposal?.rationale).toContain("Main yeh yaad rakhun?");
    expect(factsOf("habit")).toHaveLength(0);
  });

  it("Ask every time asks about everything, even a plain statement", () => {
    expect(captureTurnMemory({ prompt: said, taskId: "t" }, { dial: "strict" })).toMatchObject({
      stored: 0,
      asked: 1,
    });
    expect(factsOf("likes")).toHaveLength(0);
  });

  it("Full stores a plain statement silently and a guess too", () => {
    const report = captureTurnMemory(
      { prompt: "hamesha dark mode mein kaam karna", taskId: "t" },
      { dial: "full" },
    );
    expect(report).toMatchObject({ stored: 1, asked: 0 });
    expect(
      governance.get(memoryWriteProposalId("hamesha dark mode mein kaam karna")),
    ).toBeUndefined();
  });

  it("a private fact is asked about on Balanced and sealed once stored", async () => {
    const vault = new Map<string, { title: string; text: string }>();
    useMemoryVaultForTests({
      status: async () => ({ available: true }),
      get: async () => ({}),
      set: async (id, entry) => {
        vault.set(id, entry);
        return { ok: true };
      },
      remove: async () => ({ removed: 0 }),
    });
    await primeMemoryVault();
    const prompt = "mujhe BJP pasand hai";
    expect(captureTurnMemory({ prompt, taskId: "t" }, { dial: "balanced" })).toMatchObject({
      stored: 0,
      asked: 1,
    });
    const done = captureTurnMemory({ prompt, taskId: "t" }, { dial: "full" });
    expect(done.stored).toBe(1);
    const sealed = rows().filter((row) => row.sensitivity === "sensitive");
    // The fact and its episode are both stubs; the words are only in the vault.
    expect(sealed).toHaveLength(2);
    expect(JSON.stringify(rows())).not.toMatch(/BJP/i);
    await Promise.resolve();
    expect([...vault.values()].some((entry) => /BJP/.test(entry.text))).toBe(true);
  });

  it("incognito and paused memory write nothing, and no episode is left behind", () => {
    expect(captureTurnMemory({ prompt: said, taskId: "t" }, { incognito: true })).toMatchObject({
      stored: 0,
      refused: 1,
    });
    expect(captureTurnMemory({ prompt: said, taskId: "t" }, { rememberChats: false }).stored).toBe(
      0,
    );
    expect(rows().filter((row) => row.tags.includes("episode"))).toHaveLength(0);
  });

  it("a turn that read a page keeps the owner's plain words but never a guess from it", () => {
    const plain = captureTurnMemory({ prompt: said, taskId: "t", tainted: true }, { dial: "full" });
    expect(plain.stored).toBe(1);
    const guess = captureTurnMemory(
      { prompt: "hamesha dark mode mein kaam karna", taskId: "t", tainted: true },
      { dial: "full" },
    );
    expect(guess).toMatchObject({ stored: 0, refused: 1 });
    expect(guess.reasons[0]).toMatch(/outside/);
  });
});

describe("the local model pass", () => {
  it("runs once per half minute, on a plain line only, and what it finds is asked about", async () => {
    const run = vi.fn(async () =>
      JSON.stringify({
        facts: [
          {
            text: "Likes the office quiet in the morning",
            subject: "user",
            predicate: "likes",
            object: "quiet mornings",
            kind: "preference",
            durable: true,
            confidence: 0.9,
            importance: 0.5,
          },
        ],
      }),
    );
    const local = asLocalCompleter(run);
    const input = {
      prompt: "I get so much more done when the office is quiet, honestly",
      taskId: "t",
    };
    const first = await captureWithLocalModel(
      input,
      { complete: local, now: 1_000_000 },
      { dial: "balanced" },
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ stored: 0, asked: 1 });
    await captureWithLocalModel(input, { complete: local, now: 1_010_000 }, { dial: "balanced" });
    expect(run).toHaveBeenCalledTimes(1);

    const decoy = ["my pass", "word is hunter", "2 for the office"].join("");
    await captureWithLocalModel(
      { prompt: decoy, taskId: "t" },
      { complete: local, now: 9_000_000 },
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does nothing when this PC has no local model", async () => {
    const report = await captureWithLocalModel(
      { prompt: "I get so much more done when the office is quiet", taskId: "t" },
      { complete: null, now: 5_000_000 },
    );
    expect(report).toMatchObject({ stored: 0, asked: 0, refused: 0 });
  });
});

describe("forgetting everything about the owner takes the captured facts and their episodes too", () => {
  it("removes rows tagged user-profile, whoever wrote them", () => {
    captureTurnMemory({ prompt: "mera naam Dev hai", taskId: "t" });
    captureTurnMemory({ prompt: "mujhe chai pasand hai", taskId: "t" });
    expect(rows().filter((row) => row.tags.includes("user-profile")).length).toBeGreaterThanOrEqual(
      4,
    );
    readSettingsIntent("forget everything about me", "typed");
    readSettingsIntent("yes", "typed");
    expect(rows().filter((row) => row.tags.includes("user-profile"))).toHaveLength(0);
    expect(rows().some((row) => /chai pasand|naam Dev hai/.test(row.text))).toBe(false);
  });
});

describe("one row per sentence, whoever writes it", () => {
  const SAID = "I keep the quarterly receipts in the blue cabinet";

  it("the same words under another title, tier or writer merge into one row", () => {
    const first = memory.remember({
      tier: "semantic",
      title: "Receipts",
      text: SAID,
      source: "user",
    });
    const second = memory.remember({
      tier: "episodic",
      title: "Where things are",
      text: SAID.toUpperCase() + ".",
      source: "reflection",
    });
    expect(second.id).toBe(first.id);
    expect(rows().filter((row) => /blue cabinet/i.test(row.text))).toHaveLength(1);
  });

  it("a reworded preference merges by meaning through admission", () => {
    const a = admitMemory({
      title: "Editor theme",
      text: "I prefer dark mode in the editor",
      source: "user",
      verified: true,
      kind: "preference",
    });
    const b = admitMemory({
      title: "Editor theme",
      text: "I prefer dark mode in editor",
      source: "user",
      verified: true,
      kind: "preference",
    });
    expect(b.item?.id).toBe(a.item?.id);
    expect(
      rows().filter((row) => /dark mode/i.test(row.text) && row.tier !== "archived"),
    ).toHaveLength(1);
  });

  it("the sentence a fact was read from stays its own episode row", () => {
    captureTurnMemory({ prompt: "mujhe chai pasand hai", taskId: "t" });
    const same = rows().filter((row) => row.text === "mujhe chai pasand hai");
    expect(same.map((row) => row.tags.includes("episode")).sort()).toEqual([false, true]);
  });
});

describe("the local second pass on a finished turn", () => {
  const passes = vi.mocked(captureWithLocalModel);

  it("never runs on a private turn, and still runs on an ordinary one", async () => {
    const reflect = async (prompt: string) => {
      const cognition = await coreBrain.cognize(prompt, { mode: "manual", allowTools: false });
      coreBrain.reflect({ cognition, answer: "Noted.", ok: true, learn: true });
    };
    passes.mockClear();
    await reflect("my blood pressure reading was high and the doctor changed my medicine");
    expect(passes).not.toHaveBeenCalled();
    await reflect("remember that the blue cabinet holds the spare cables");
    expect(passes).toHaveBeenCalledTimes(1);
  });
});
