/**
 * The chat-model rows of the environment check (scripts/doctor-probes.cjs chatModelRows): the fast model of the voice lane
 * is listed whenever the plan names one, also when the plan pulls nothing now, so a row can say "pulled" after an Ollama
 * pull and never leaves a model out of the table. Pure functions of the plan record; no Ollama, no network.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));

const FAST = "qwen3.5:2b";
const BEST = "qwen3.5:9b";
const plan = (extra = {}) => ({ fastModel: { tag: FAST }, ...extra });
const chat = (extra = {}) => ({ id: BEST, kind: "chat-model", action: "pull", ...extra });

describe("which chat models are listed", () => {
  it("action pull keeps today's rows: the fast model first, then the tier model, both asked of the pull", () => {
    const out = probes.chatModelRows(plan(), chat(), () => false);
    expect(out.pulls).toEqual([
      { id: FAST, fast: true },
      { id: BEST, fast: false },
    ]);
    expect(out.listed).toEqual([]);
  });

  it("another action lists the fast model as a pass when Ollama holds it", () => {
    const out = probes.chatModelRows(
      plan(),
      chat({ action: "keep" }),
      (tag: string) => tag === FAST,
    );
    expect(out.pulls).toEqual([{ id: BEST, fast: false }]);
    expect(out.listed).toHaveLength(1);
    expect(out.listed[0]).toMatchObject({
      name: `Chat model: ${FAST}`,
      ok: true,
      required: false,
      group: "local-models",
      found: "pulled (the fast model for quick replies)",
    });
    expect(out.listed[0].intentional).toBeUndefined();
  });

  it("another action lists the fast model as an intentional pass when it is not there", () => {
    const out = probes.chatModelRows(
      plan(),
      chat({ action: "keep", use: "llama3.2:3b" }),
      () => false,
    );
    expect(out.listed[0]).toMatchObject({
      name: `Chat model: ${FAST}`,
      ok: true,
      intentional: true,
      required: false,
      found: "not pulled: the plan keeps llama3.2:3b in use and pulls nothing now",
    });
  });

  it("names the chat id when the plan has no `use`", () => {
    const out = probes.chatModelRows(plan(), chat({ action: "defer" }), () => false);
    expect(out.listed[0].found).toBe(
      `not pulled: the plan keeps ${BEST} in use and pulls nothing now`,
    );
  });

  it("lists nothing when the plan has no fast model or it is the chat model itself", () => {
    expect(probes.chatModelRows({}, chat({ action: "keep" }), () => false).listed).toEqual([]);
    expect(
      probes.chatModelRows({ fastModel: { tag: BEST } }, chat({ action: "keep" }), () => false)
        .listed,
    ).toEqual([]);
    expect(probes.chatModelRows(null, chat(), () => false)).toEqual({ pulls: [], listed: [] });
  });

  it("the row id is the one setup and the fix engine use, and it is never open", () => {
    const out = probes.chatModelRows(plan(), chat({ action: "keep" }), () => false);
    const row = probes.envRow(out.listed[0]);
    expect(row.id).toBe("model:ollama:qwen3.5:2b");
    expect(row).toMatchObject({ ok: true, intentional: true, fix: null });
  });
});

describe("check-environment lists them (source pin; the file cannot be required)", () => {
  const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
  it("builds the rows from probes.chatModelRows and adds the listed ones", () => {
    expect(src).toMatch(/probes\.chatModelRows\(\s*planData,\s*chat,\s*holds,\s*placeOf,?\s*\)/);
    expect(src).toMatch(/for \(const row of fastRows\)/);
  });
});
