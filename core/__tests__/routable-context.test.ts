/**
 * What a running engine says about a model (window and abilities) is folded into routing as declared evidence, read
 * through a cached, rate-limited, read-only call. The name guess stays the last resort and is marked inferred.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const models = require_(path.join(root, "electron/models.cjs"));
const capabilities = require_(path.join(root, "electron/model-capabilities.cjs"));
const router = require_(path.join(root, "electron/model-router.cjs"));

const shown = (contextLength: number | null, caps: string[] | null) => ({
  ok: true,
  contextLength,
  capabilities: caps,
});

describe("ollamaFacts", () => {
  it("reads each model once, caches it, and honours the budget", async () => {
    const calls: string[] = [];
    const show = async (id: string) => {
      calls.push(id);
      return shown(32768, ["completion", "tools"]);
    };
    const ids = ["ctx-a", "ctx-b", "ctx-c", "ctx-d"];
    const first = await models.ollamaFacts(ids, { show, now: 1000, budget: 2 });
    expect([...first.keys()].sort()).toEqual(["ctx-a", "ctx-b"]);
    expect(calls).toEqual(["ctx-a", "ctx-b"]);
    // Inside the cache window the two known models are not asked again; the budget moves on to the rest.
    const second = await models.ollamaFacts(ids, { show, now: 2000, budget: 2 });
    expect(calls).toEqual(["ctx-a", "ctx-b", "ctx-c", "ctx-d"]);
    expect([...second.keys()].sort()).toEqual(["ctx-a", "ctx-b", "ctx-c", "ctx-d"]);
  });

  it("remembers a failure briefly and never throws", async () => {
    let n = 0;
    const show = async () => {
      n += 1;
      throw new Error("engine is down");
    };
    const got = await models.ollamaFacts(["ctx-down"], { show, now: 5000 });
    expect(got.size).toBe(0);
    await models.ollamaFacts(["ctx-down"], { show, now: 5000 + 60_000 });
    expect(n).toBe(1);
    await models.ollamaFacts(["ctx-down"], { show, now: 5000 + 3 * 60_000 });
    expect(n).toBe(2);
  });
});

describe("folded into the capabilities", () => {
  const resolve = (facts: unknown, id = "plain-model") => {
    const catalogue = models.withEngineFacts({ name: id }, facts);
    return capabilities.resolveCapabilities({
      id,
      contextK: 8,
      catalogue,
      meta: { modelName: id, catalogue },
    });
  };

  it("uses the engine's window as measured, not the name guess", () => {
    const caps = resolve({
      contextLength: 131072,
      capabilities: ["completion", "tools", "vision"],
    });
    expect(caps.contextK).toBe(128);
    expect(caps.sources.longContext).toBe("measured");
    expect(caps.tools).toBe(true);
    expect(caps.vision).toBe(true);
    expect(caps.sources.tools).toBe("declared");
  });

  it("without engine facts the window stays the unverified guess", () => {
    const caps = resolve(null);
    expect(caps.contextK).toBe(8);
    expect(caps.sources.longContext).not.toBe("measured");
  });

  it("an engine that lists only completion does not declare vision or tools", () => {
    const caps = resolve({ contextLength: 8192, capabilities: ["completion"] });
    expect(caps.vision).not.toBe(true);
    expect(caps.tools).not.toBe(true);
  });
});

describe("the window is a preference, never a reason to answer nothing", () => {
  const model = (id: string, contextK: number) => ({
    id,
    type: "local",
    access: "free",
    role: "brain",
    contextK,
    capabilities: { chat: true, tools: false, vision: false },
    supportsStreaming: true,
    label: id,
    provider: "ollama",
    options: {},
    meta: { providerId: "ollama", modelName: id },
  });

  it("drops a model with too small a window when another has room", () => {
    const plan = router.selectEligible([model("small", 8), model("big", 128)], {
      requirements: { contextK: 64 },
    });
    expect(plan.map((m: { id: string }) => m.id)).toEqual(["big"]);
  });

  it("brings the small ones back when nothing has room", () => {
    const plan = router.selectEligible([model("small", 8), model("tiny", 4)], {
      requirements: { contextK: 64 },
    });
    expect(plan.length).toBe(2);
  });
});

describe("Hindi and Hinglish in the router's fallback, and the brain's own reading first", () => {
  it("classifies Devanagari and Hinglish prompts", () => {
    expect(router.classifyTask("एक कोड लिखो").task).toBe("coding");
    expect(router.classifyTask("in dono ki tulna karo").task).toBe("reasoning");
    expect(router.classifyTask("is tasveer me kya hai").task).toBe("vision");
    expect(router.classifyTask("namaste").task).toBe("chat");
  });

  it("takes the understood intent as the primary reading, and ignores an unknown hint", () => {
    const judged = router.classifyTask("hello", "coding");
    expect(judged).toMatchObject({ task: "coding", source: "intent" });
    expect(router.classifyTask("hello", "banana").task).toBe("chat");
    expect(router.classifyTask("fix this typescript bug").task).toBe("coding");
  });
});
