/**
 * Fixes from the review of the Models redesign: the published snapshot carries fresh copies of what the engine
 * mutates in place, a typed provider key is never stored (not even in the preview), a bad deep link is dropped, the
 * strategy select can always put Auto back, the chat modes are in the spec's order and the small copy helpers read well.
 */
import { describe, expect, it } from "vitest";
import { models } from "../../src/lib/friday/models-engine";
import { STRATEGY_CAPABILITIES, SELECTION_MODES } from "../../src/lib/friday/model-modes";
import { parseModelsSearch } from "../../src/lib/friday/model-sections";
import { strategyChoices } from "../../src/lib/friday/models-chat";
import { withArticle } from "../../src/lib/friday/models-cloud";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import { earRows, voiceRows, type VoiceFacts } from "../../src/lib/friday/models-voice";

const facts = (over: Partial<VoiceFacts> = {}): VoiceFacts => ({
  desktop: false,
  privacyMode: false,
  paidAccess: false,
  online: true,
  installed: null,
  downloading: {},
  status: null,
  statusPhase: "offline",
  voice: structuredClone(DEFAULT_PREFERENCES.voice),
  keys: {},
  speaking: {
    desktop: false,
    online: true,
    privacyMode: false,
    mode: "auto",
    billingAllowsPaid: false,
    localReady: true,
    kokoroReady: true,
    hindiLightReady: true,
    systemVoices: 2,
    browserSpeech: true,
    keys: {},
    cloud: { cloudEnabled: false, allowedProviders: [] },
  },
  ...over,
});

describe("the models snapshot", () => {
  it("publishes new objects for installed, providerState, runtimes, jobs and benchmarks after an in-place change", () => {
    models.log("info", "review fix: first snapshot");
    const before = models.getSnapshot();
    const state = models.state as unknown as { installed: Record<string, string | null> };
    state.installed["review-fix-model"] = "1";
    models.log("info", "review fix: installed changed in place");
    const after = models.getSnapshot();
    expect(after).not.toBe(before);
    expect(after.installed).not.toBe(before.installed);
    expect(after.providerState).not.toBe(before.providerState);
    expect(after.runtimes).not.toBe(before.runtimes);
    expect(after.jobs).not.toBe(before.jobs);
    expect(after.benchmarks).not.toBe(before.benchmarks);
    expect(after.installed["review-fix-model"]).toBe("1");
    expect(before.installed["review-fix-model"]).toBeUndefined();
    delete state.installed["review-fix-model"];
  });

  it("gives a provider a new object when its state changes in place", () => {
    const before = models.getSnapshot().providerState["groq"];
    models.state.providerState["groq"]!.detected = !before!.detected;
    models.log("info", "review fix: provider changed in place");
    const after = models.getSnapshot().providerState["groq"];
    expect(after).not.toBe(before);
    expect(after!.detected).toBe(!before!.detected);
    models.state.providerState["groq"]!.detected = before!.detected;
  });
});

describe("a typed provider key in the preview", () => {
  it("never reaches the stored state or the saved copy", async () => {
    const TYPED = "sk-TESTSECRET-1234567890";
    models.state.bridge = "simulated";
    const done = models.connectProvider("groq", TYPED);
    // Right away, before anything settles, only the marker is held.
    expect(models.state.providerState["groq"]?.apiKey).toBe("stored");
    expect(JSON.stringify(models.getSnapshot())).not.toContain(TYPED);
    await done;
    expect(JSON.stringify(models.state)).not.toContain(TYPED);
    // The saved copy is written from state.providerState, so what the state holds is what reaches the disk.
    expect(JSON.stringify(models.state.providerState)).not.toContain(TYPED);
    models.disconnectProvider("groq");
  });
});

describe("the /models deep link", () => {
  it("keeps only a real section and a real block", () => {
    expect(parseModelsSearch({ section: "bogus" })).toEqual({});
    expect(parseModelsSearch({ section: "Chat" })).toEqual({});
    expect(parseModelsSearch({ section: "zzz", tab: "foo" })).toEqual({});
    expect(parseModelsSearch({ open: "nonsense" })).toEqual({});
    expect(parseModelsSearch({ section: "local", open: "get" })).toEqual({
      section: "local",
      open: "get",
    });
  });

  it("is answered with both keys on the route, so the router cannot merge the raw ones back in", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/routes/models.tsx", "utf8");
    for (const key of ["section", "view", "open", "kind"])
      expect(route).toContain(`${key}: link.${key},`);
    expect(route).toContain("tab: undefined,");
  });
});

describe("the strategy select", () => {
  it("always lets Auto be chosen again, whatever is picked", () => {
    for (const picks of [0, 1, 3]) {
      const auto = strategyChoices(picks).find((c) => c.id === "auto");
      expect(auto?.selectable).toBe(true);
      expect(auto?.reason).toBe("");
    }
    expect(strategyChoices(null).find((c) => c.id === "auto")?.selectable).toBe(true);
  });

  it("says 'needs 1 model' in the singular and keeps the plural for more", () => {
    const reasons = strategyChoices(0)
      .map((c) => c.reason)
      .filter(Boolean);
    expect(reasons.join(" ")).not.toMatch(/needs 1 models/);
    const two = Object.values(STRATEGY_CAPABILITIES).find((c) => c.wired && c.minModels === 2);
    if (two) {
      expect(strategyChoices(1).find((c) => c.id === two.id)?.reason).toBe("needs 2 models");
    }
  });
});

describe("the chat mode order", () => {
  it("is Auto, Local only, Cloud only, Hybrid, Manual, Multi", () => {
    expect(SELECTION_MODES.map((m) => m.id)).toEqual([
      "auto",
      "local-only",
      "cloud-only",
      "hybrid",
      "manual",
      "multi",
    ]);
  });
});

describe("small copy helpers", () => {
  it("picks a or an by the first letter", () => {
    expect(withArticle("OpenAI")).toBe("an OpenAI");
    expect(withArticle("Anthropic")).toBe("an Anthropic");
    expect(withArticle("Groq")).toBe("a Groq");
    expect(withArticle("API key")).toBe("an API key");
  });

  it("says a candidate ear plainly, with no lowercase start and no dangling colon", () => {
    const reasons = earRows(facts(), "any")
      .map((row) => row.reason)
      .filter(Boolean);
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) {
      expect(reason).not.toMatch(/CANDIDATE/);
      expect(reason).not.toMatch(/:$/);
      expect(reason.charAt(0)).toBe(reason.charAt(0).toUpperCase());
      expect(reason).not.toMatch(/model store has not been read/i);
    }
    expect(reasons).toContain("A candidate, not a default.");
  });

  it("does not call a voice ready before the desktop app has answered", () => {
    const rows = voiceRows(facts(), "any");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.state.label).not.toBe("Ready");
    const ready = voiceRows(facts({ statusPhase: "ready" }), "any");
    expect(ready.length).toBe(rows.length);
  });
});
