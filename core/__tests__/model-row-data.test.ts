/**
 * The facts a model row and its details drawer show are derived, not stored: the capability source badges, the two
 * firewalls' verdict in words, and the adapters from a registry model and a catalogue model to one row. The verdict
 * only repeats the firewalls; an unknown price is never called free.
 */
import { describe, expect, it } from "vitest";
import {
  capabilityFactsOf,
  capabilitySourceLabel,
  capabilitySourceOf,
  rulesCheck,
  rowFromCatalogModel,
} from "../../src/lib/friday/model-row-data";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { models } from "../../src/lib/friday/models-engine";

describe("capability sources", () => {
  it("maps the router's source words to one badge vocabulary", () => {
    expect(capabilitySourceOf("declared")).toBe("declared");
    expect(capabilitySourceOf("registry")).toBe("curated");
    expect(capabilitySourceOf("registry-default")).toBe("curated");
    expect(capabilitySourceOf("inferred")).toBe("inferred");
    expect(capabilitySourceOf("measured")).toBe("measured");
    expect(capabilitySourceOf(undefined)).toBe("unknown");
    expect(capabilitySourceOf("anything else")).toBe("unknown");
  });

  it("says engine for a local model and provider for a hosted one", () => {
    expect(capabilitySourceLabel("declared", "local")).toBe("declared by the engine");
    expect(capabilitySourceLabel("declared", "cloud")).toBe("declared by the provider");
    expect(capabilitySourceLabel("unknown", "cloud")).toBe("source not known");
  });

  it("lists only capabilities marked true, each with its own source", () => {
    const facts = capabilityFactsOf({
      chat: true,
      vision: true,
      tools: false,
      mystery: true,
      sources: { chat: "declared", vision: "inferred" },
    });
    expect(facts.map((f) => [f.key, f.source])).toEqual([
      ["chat", "declared"],
      ["vision", "inferred"],
    ]);
    expect(capabilityFactsOf(null)).toEqual([]);
  });
});

describe("rules check", () => {
  it("a local model passes both firewalls", () => {
    const [privacy, billing] = rulesCheck({ place: "local", access: "local", paidOpen: false });
    expect(privacy!.allowed).toBe(true);
    expect(billing!.allowed).toBe(true);
  });

  it("the Private target blocks a cloud model", () => {
    const [privacy] = rulesCheck({
      place: "cloud",
      access: "free",
      paidOpen: false,
      privateTarget: true,
    });
    expect(privacy).toMatchObject({ rule: "Privacy firewall", allowed: false });
  });

  it("a paid or unproven model stays blocked until paid access is on, and the kill switch wins", () => {
    const closed = rulesCheck({ place: "cloud", access: "paid", paidOpen: false })[1]!;
    const unknown = rulesCheck({ place: "cloud", access: "unknown", paidOpen: false })[1]!;
    const open = rulesCheck({ place: "cloud", access: "paid", paidOpen: true })[1]!;
    const killed = rulesCheck({
      place: "cloud",
      access: "paid",
      paidOpen: true,
      killSwitch: true,
    })[1]!;
    expect(closed.allowed).toBe(false);
    expect(unknown.allowed).toBe(false);
    expect(unknown.reason).toContain("No official proof");
    expect(open.allowed).toBe(true);
    expect(killed.allowed).toBe(false);
  });

  it("a proven-free cloud model is allowed with paid access off", () => {
    expect(rulesCheck({ place: "cloud", access: "free", paidOpen: false })[1]!.allowed).toBe(true);
  });
});

describe("catalogue row adapter", () => {
  const spec = modelCatalog.find((m) => m.kind === "local")!;

  it("builds the row and the drawer data from one model", () => {
    const row = rowFromCatalogModel(spec, {
      system: models.state.system,
      status: "Not installed",
    });
    expect(row.id).toBe(spec.id);
    expect(row.detail.id).toBe(spec.id);
    expect(row.detail.place).toBe("local");
    expect(row.detail.staysOnPc).toBe(true);
    expect(row.chips.state.label).toBe("Not installed");
    expect(row.chips.usable).toBe(false);
    expect(row.chips.reasonLine).not.toBe("");
    expect(row.detail.rules.map((r) => r.rule)).toEqual(["Privacy firewall", "Billing firewall"]);
  });

  it("an installed model is usable and carries no reason line", () => {
    const row = rowFromCatalogModel(spec, { system: models.state.system, status: "Installed" });
    expect(row.chips.usable).toBe(true);
    expect(row.chips.reasonLine).toBe("");
  });
});
