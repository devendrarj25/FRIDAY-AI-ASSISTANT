/**
 * "use X for coding" from chat: parsed in English and Hinglish, stored in the one Task routing store, confirmed in a
 * line that says what a preference can and cannot do, and read by the pipeline only downstream of the firewalls.
 */
import { afterEach, describe, expect, it } from "vitest";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { handleModelsCommand, parseRolePreference } from "../../src/lib/friday/models-command";
import { models } from "../../src/lib/friday/models-engine";
import { ROLE_TASK, applyRolePreference } from "../../src/lib/friday/brain/orchestrator";
import {
  modelRegistry,
  type ModelCapabilityRecord,
} from "../../src/lib/friday/brain/model-registry";

const local = modelCatalog.find((m) => m.kind === "local" && m.name.length >= 6)!;
const cloud = modelCatalog.find((m) => m.kind === "cloud");

afterEach(() => {
  models.assign("coding", null);
  models.assign("research", null);
});

describe("parsing a preference", () => {
  it("reads English and Hinglish forms", () => {
    expect(parseRolePreference(`use ${local.name} for coding`)).toMatchObject({ task: "coding" });
    expect(parseRolePreference(`coding ke liye ${local.name} use karo`)).toMatchObject({
      task: "coding",
    });
    expect(parseRolePreference("clear the coding model")).toEqual({ clear: "coding" });
  });

  it("ignores anything that is not exactly a preference or names no known model", () => {
    expect(parseRolePreference("use python for coding")).toBeNull();
    expect(parseRolePreference(`use ${local.name} for dinner`)).toBeNull();
    expect(parseRolePreference("write code for me")).toBeNull();
  });
});

describe("storing it from chat", () => {
  it("assigns the job in the one store and confirms what it does", () => {
    const line = handleModelsCommand(`use ${local.name} for coding`);
    expect(line).toMatch(/will prefer/);
    expect(line).toMatch(/runs on this PC/);
    expect(models.getSnapshot().routing.coding).toBe(local.id);
    expect(handleModelsCommand("clear the coding model")).toMatch(/no preferred model/);
    expect(models.getSnapshot().routing.coding).toBeNull();
  });

  it("says a cloud pick is used only while free and allowed", () => {
    if (!cloud) return;
    const line = handleModelsCommand(`use ${cloud.name} for research`);
    expect(line).toMatch(/only while it is free/);
  });
});

const rec = (id: string, kind: "local" | "cloud", provider: string, available = true) =>
  ({ id, name: id, kind, provider, available }) as unknown as ModelCapabilityRecord;

describe("who may answer", () => {
  it("no ear, voice, embedding or picture model carries a role that writes the answer", () => {
    const writes = ["fast", "planner", "coder", "reasoner", "reviewer", "tester"];
    const silent = /^(?:Speech to Text|Text to Speech|Embedding|Reranking|Image)$/;
    const kinds = new Map(modelCatalog.map((m) => [m.id, m.category]));
    const wrong = modelRegistry
      .list()
      .filter((row) => silent.test(kinds.get(row.id) ?? ""))
      .filter((row) => row.roles.some((role) => writes.includes(role)));
    expect(wrong.map((row) => row.id)).toEqual([]);
    expect(modelRegistry.list().some((row) => row.roles.includes("fast"))).toBe(true);
  });
});

describe("the pipeline reads it downstream of the firewalls", () => {
  it("maps every role to a Models page job", () => {
    expect(ROLE_TASK.coder).toBe("coding");
    expect(ROLE_TASK.reviewer).toBe("reasoning");
  });

  it("promotes a local or free-provider model that is already in the pool", () => {
    const pool = [rec("a", "cloud", "free-co"), rec("b", "local", "ollama")];
    expect(applyRolePreference(pool, "b", new Set(["free-co"])).map((r) => r.id)).toEqual([
      "b",
      "a",
    ]);
    expect(applyRolePreference(pool, "a", new Set(["free-co"])).map((r) => r.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("never promotes a paid provider, a missing model, or an unavailable one", () => {
    const pool = [
      rec("a", "local", "ollama"),
      rec("p", "cloud", "paid-co"),
      rec("d", "local", "ollama", false),
    ];
    const free = new Set<string>();
    expect(applyRolePreference(pool, "p", free)).toBe(pool);
    expect(applyRolePreference(pool, "ghost", free)).toBe(pool);
    expect(applyRolePreference(pool, "d", free)).toBe(pool);
    expect(applyRolePreference(pool, null, free)).toBe(pool);
  });
});
