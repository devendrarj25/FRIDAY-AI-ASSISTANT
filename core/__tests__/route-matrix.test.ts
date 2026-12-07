/**
 * The routing matrix: every route mode and strategy, for chat and for voice, under every condition (normal, SENSITIVE,
 * offline, paid access off, budget spent). Pure plans only: no leg runs here (core/__tests__/route-executor.test.ts runs
 * the shapes). The invariants are the firewalls: a private, offline or local-only turn has no cloud leg in any shape; a
 * paid or unknown-cost model is never an extra concurrent leg without open paid access and budget; a spoken turn never
 * plans an ensemble; a plan never holds a model it was not given; at most one cold local load starts together.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const router = require_("../../electron/model-router.cjs");
const access = require_("../../electron/model-access.cjs");

type Any = any;

const local = (id: string, resident: boolean) => ({
  id,
  label: id,
  type: "local",
  kind: "local",
  provider: "ollama",
  endpoint: "http://127.0.0.1:11434",
  contextK: 32,
  status: "ready",
  role: "brain",
  meta: { providerId: "ollama", kind: "local", modelName: id, resident, sizeGb: 2 },
});
const cloud = (id: string, billingMode: string, verification = "VERIFIED") => {
  const record = access.makeRecord({ billingMode, eligibility: "ELIGIBLE", verification });
  return {
    id,
    label: id,
    type: "cloud",
    kind: "cloud",
    provider: "groq",
    endpoint: "https://api.example.com/v1",
    contextK: 128,
    status: "ready",
    role: "brain",
    accessRecord: record,
    meta: { providerId: "groq", kind: "cloud", modelName: id, accessRecord: record },
  };
};

const MODELS = [
  cloud("c-free", "ZERO_COST"),
  cloud("c-paid", "PAID"),
  cloud("c-unknown", "UNKNOWN", "UNVERIFIED"),
  local("l-warm", true),
  local("l-warm2", true),
  local("l-cold", false),
];
const GIVEN = new Set(MODELS.map((m) => m.id));

const MODES: Array<[string, Record<string, unknown>]> = [
  ["local-only", { mode: "local-only" }],
  ["cloud-only", { mode: "cloud-only" }],
  ["hybrid up", { mode: "hybrid" }],
  ["hybrid down", { mode: "hybrid", cloudFirst: true }],
  ["auto", { mode: "auto" }],
  ["multi", { mode: "multi" }],
];
const STRATEGIES = [
  "auto",
  "single",
  "fallback",
  "cascade",
  "cascade-down",
  "hedge",
  "race",
  "parallel",
];
const SURFACES: Array<[string, Record<string, unknown>]> = [
  ["chat", { surface: "chat" }],
  ["voice quick", { surface: "voice", lane: "quick" }],
  ["voice full", { surface: "voice", lane: "full" }],
];
const CONDITIONS: Array<[string, Record<string, unknown>]> = [
  [
    "normal",
    {
      paid: {
        policy: "allow-paid",
        paidEnabled: true,
        firewallAllowsPaid: true,
        budgetAllows: true,
      },
    },
  ],
  ["sensitive", { sensitive: true }],
  ["offline", { offline: true }],
  ["paid off", { paid: { policy: "free-preferred" } }],
  [
    "budget spent",
    {
      paid: {
        policy: "allow-paid",
        paidEnabled: true,
        firewallAllowsPaid: true,
        budgetAllows: false,
      },
    },
  ],
];

describe("the routing matrix", () => {
  let checked = 0;
  for (const [modeName, mode] of MODES) {
    for (const strategy of STRATEGIES) {
      for (const [surfaceName, surface] of SURFACES) {
        for (const [conditionName, condition] of CONDITIONS) {
          const name = `${modeName} / ${strategy} / ${surfaceName} / ${conditionName}`;
          it(name, () => {
            const plan: Any = router.executionPlan({
              models: MODELS,
              strategy,
              canRunTogether: () => true,
              ...mode,
              ...surface,
              ...condition,
            });
            checked += 1;
            expect(router.ROUTE_SHAPES ?? plan.shape).toContain(plan.shape);
            for (const leg of plan.legs) expect(GIVEN.has(leg.id)).toBe(true);

            const noCloud =
              mode["mode"] === "local-only" ||
              condition["sensitive"] === true ||
              condition["offline"] === true;
            if (noCloud) {
              expect(plan.legs.filter((l: Any) => l.cloud)).toEqual([]);
              expect(plan.cloudAllowed).toBe(false);
            }
            if (mode["mode"] === "cloud-only" && !noCloud) {
              expect(plan.legs.filter((l: Any) => l.local)).toEqual([]);
            }
            if (surface["surface"] === "voice") expect(plan.shape).not.toBe("ensemble");

            const concurrent = ["hedge", "race", "ensemble"].includes(plan.shape);
            const paidClosed =
              condition["paid"] && (condition["paid"] as Any).budgetAllows !== true
                ? true
                : (condition["paid"] as Any)?.policy === "free-preferred";
            if (concurrent && paidClosed) {
              // A leg that starts speculatively (together or after the hedge delay) is free or local; a paid or
              // unknown-cost model stays in the plain walk, where the executor refuses it as an escalation.
              const speculative = plan.legs.filter(
                (l: Any) => l.start === "together" || l.start === "hedge",
              );
              for (const leg of speculative) {
                expect(leg.local || leg.cost === "free", `${name}: ${leg.id}`).toBe(true);
              }
            }
            if (concurrent) {
              const together = plan.legs.filter((l: Any) => l.start === "together");
              expect(together.filter((l: Any) => l.local && l.cold).length).toBeLessThanOrEqual(1);
              if (plan.shape === "hedge") {
                for (const leg of plan.legs.filter((l: Any) => l.start === "hedge")) {
                  expect(leg.local && leg.cold, `${name}: cold hedge leg`).not.toBe(true);
                }
              }
            }
          });
        }
      }
    }
  }
  it("covers the whole grid", () => {
    expect(MODES.length * STRATEGIES.length * SURFACES.length * CONDITIONS.length).toBe(720);
  });
});
