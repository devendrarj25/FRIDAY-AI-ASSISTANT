/**
 * Memory-embedder tuning from the page: the recall-pair builder, the `finetune:startEmbed` channel, the
 * `finetune:due` listener and the settings that finetune.cjs honours.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  EMBEDDER_SETTING_KEY,
  RECALL_DATA_CLASS,
  answerFinetuneDue,
  buildRecallPairs,
  type RecallFeedback,
} from "../../src/lib/friday/learn-from-me";
import { DEFAULT_PREFERENCES, acceptedLearnClasses } from "../../src/lib/friday/preferences";

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
const clean = async () => ({ level: "public" });

const good = (n: number, over: Partial<RecallFeedback> = {}): RecallFeedback => ({
  id: `r${n}`,
  query: `where is note ${n}`,
  positive: `note ${n} lives in the green folder`,
  queryAuthor: "owner",
  positiveAuthor: "owner",
  contextKinds: [],
  ...over,
});

describe("buildRecallPairs", () => {
  const accepted = [RECALL_DATA_CLASS];

  it("keeps owner-authored pairs with a clean context and tags them for the main-side re-check", async () => {
    const out = await buildRecallPairs(
      [good(1, { negative: "an old note", negativeAuthor: "owner" })],
      {
        classesAccepted: accepted,
        classify: clean,
      },
    );
    expect(out.pairs).toEqual([
      {
        id: "recall-r1",
        query: "where is note 1",
        positive: "note 1 lives in the green folder",
        negative: "an old note",
        dataClass: RECALL_DATA_CLASS,
        provenance: { promptAuthor: "owner", contextKinds: [], responseModel: "local" },
      },
    ]);
  });

  it("drops everything that is not provably the owner's own, or untrusted, or SENSITIVE", async () => {
    const classify = vi.fn(async (text: string) => ({
      level: text.includes("password") ? "sensitive" : "public",
    }));
    const out = await buildRecallPairs(
      [
        good(1, { queryAuthor: "web" }),
        good(2, { positiveAuthor: "tool" }),
        good(3, { contextKinds: ["web"] }),
        { ...good(4), contextKinds: undefined } as unknown as RecallFeedback,
        good(5, { positive: "the password is hunter2" }),
        good(6, { negative: "my password", negativeAuthor: "owner" }),
        good(7, { negative: "a web page", negativeAuthor: "web" }),
        good(8),
      ],
      { classesAccepted: accepted, classify },
    );
    expect(out.pairs.map((p) => p.id)).toEqual(["recall-r6", "recall-r7", "recall-r8"]);
    // A SENSITIVE or foreign negative is removed; the pair itself stays.
    expect(out.pairs.every((p) => p.negative === undefined)).toBe(true);
    const reasons = Object.fromEntries(out.dropped.map((d) => [d.reason, d.count]));
    expect(reasons).toMatchObject({
      "not-owner-memory": 1,
      "not-owner-authored": 1,
      "untrusted-context": 2,
      sensitive: 1,
    });
  });

  it("fails closed: no class accepted, no classifier, or a classifier that throws trains nothing", async () => {
    const rows = [good(1), good(2)];
    expect((await buildRecallPairs(rows, { classesAccepted: [], classify: clean })).pairs).toEqual(
      [],
    );
    expect((await buildRecallPairs(rows, { classesAccepted: accepted })).pairs).toEqual([]);
    const boom = async () => {
      throw new Error("offline");
    };
    expect(
      (await buildRecallPairs(rows, { classesAccepted: accepted, classify: boom })).pairs,
    ).toEqual([]);
  });

  it("is a listed data class the owner has to tick, and off by default", () => {
    expect(acceptedLearnClasses(RECALL_DATA_CLASS)).toEqual([RECALL_DATA_CLASS]);
    expect(acceptedLearnClasses(DEFAULT_PREFERENCES.fields["brainLearnClasses"])).toEqual([]);
  });
});

describe("finetune:startEmbed channel", () => {
  it("is handled in main, bridged in preload, typed in the renderer and has a budget class", () => {
    expect(read("electron/main.cjs")).toContain(
      'ipcMain.handle("finetune:startEmbed", (_e, payload) => readyFinetune().startEmbed(payload || {}));',
    );
    expect(read("electron/preload.cjs")).toContain(
      'finetuneStartEmbed: (job) => ipcRenderer.invoke("finetune:startEmbed", job)',
    );
    expect(read("electron/ipc-budget-table.cjs")).toContain('"finetune:startEmbed": "long-job"');
    expect(read("src/lib/friday/self/finetune.ts")).toContain("export const startEmbedFinetune");
    expect(read("electron/finetune.cjs")).toMatch(/module\.exports[\s\S]*startEmbed,/);
  });
});

describe("finetune:due listener", () => {
  const base = {
    governor: async () => null,
    experiences: () => [],
    classify: clean,
  };
  const prefs = (toggles: Record<string, boolean>, fields: Record<string, string>) => ({
    toggles,
    fields,
  });

  it("is mounted once in the shell and calls the owner's rails", () => {
    expect(read("src/components/friday/AppShell.tsx")).toContain("useFinetuneDue();");
    const hook = read("src/lib/friday/use-finetune-due.ts");
    expect(hook).toMatch(/onFinetuneDue\?\.\(\(\) =>/);
    expect(hook).toContain("answerFinetuneDue(");
  });

  it("proposes nothing while learning is off", async () => {
    const propose = vi.fn();
    const out = await answerFinetuneDue({
      ...base,
      prefs: prefs({ brainLearnAdapters: false }, { brainLearnBase: "org/base" }),
      propose,
    });
    expect(out.started).toBe(false);
    expect(propose).not.toHaveBeenCalled();
  });

  it("passes the stored base, trainer and classes to governance", async () => {
    const propose = vi.fn(async () => ({ started: true }));
    const out = await answerFinetuneDue({
      ...base,
      prefs: prefs(
        { brainLearnAdapters: true },
        {
          brainLearnBase: " org/base ",
          brainLearnTrainer: "unsloth",
          brainLearnClasses: "verified-runs,bogus",
        },
      ),
      propose,
    });
    expect(out.started).toBe(true);
    expect(propose).toHaveBeenCalledWith(
      expect.objectContaining({
        base: "org/base",
        trainer: "unsloth",
        adaptersEnabled: true,
        classesAccepted: ["verified-runs"],
      }),
    );
  });

  it("never throws into the shell, and proposes nothing without a base", async () => {
    const none = await answerFinetuneDue({
      ...base,
      prefs: prefs({ brainLearnAdapters: true }, {}),
    });
    expect(none.started).toBe(false);
    const failed = await answerFinetuneDue({
      ...base,
      prefs: prefs({ brainLearnAdapters: true }, { brainLearnBase: "b" }),
      governor: async () => {
        throw new Error("down");
      },
      propose: async () => {
        throw new Error("boom");
      },
    });
    expect(failed).toEqual({ started: false, reason: "boom" });
  });
});

describe("the learning settings", () => {
  const learn = read("src/components/friday/settings/LearnSettings.tsx");
  const cjs = read("electron/main.cjs");

  it("use exactly the keys the main process and the kernel read", () => {
    for (const key of [
      "brainLearnTrainer",
      "brainLearnTermsAllowed",
      "brainLearnBase",
      "brainLearnEmbedder",
    ]) {
      expect(learn).toContain(`"${key}"`);
    }
    expect(cjs).toContain('ownerPrefField("brainLearnTrainer"');
    expect(cjs).toContain('ownerPrefField("brainLearnTermsAllowed"');
    expect(EMBEDDER_SETTING_KEY).toBe("brain.learn.embedder");
    expect(read("kernel/embedder.py")).toContain(`TUNED_SETTING = "${EMBEDDER_SETTING_KEY}"`);
  });

  it("default to the safe values", () => {
    expect(DEFAULT_PREFERENCES.toggles["brainLearnEmbedder"]).toBe(false);
    for (const key of ["brainLearnBase", "brainLearnTrainer", "brainLearnTermsAllowed"]) {
      expect(DEFAULT_PREFERENCES.fields[key]).toBe("");
    }
  });

  it("keep the offline, error with Retry and loading states", () => {
    expect(learn).toContain("Offline: training choices apply in the installed FRIDAY app.");
    expect(learn).toContain("The kernel could not be reached");
    expect(learn).toContain("Checking the kernel");
    expect(learn).toContain("onRetry={refresh}");
  });
});
