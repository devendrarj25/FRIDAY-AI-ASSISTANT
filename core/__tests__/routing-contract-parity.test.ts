/**
 * The routing contract exists twice on purpose: `src/lib/friday/model-routing-contract.ts` (the renderer's
 * authoritative copy) and `electron/model-router.cjs` (the main process's mirror, which does the routing).
 * A mode added to one and not the other would be silently replaced by a default on the other side, so a request
 * the owner chose would run as something else. The 2026-11-18 audit found the lists equal but pinned by nothing.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  COST_POLICIES,
  QUALITY_TARGETS,
  ROUTE_MODES,
  ROUTE_SHAPES,
  ROUTE_STRATEGIES,
  ROUTING_TASKS,
  createRoutingContract,
  ensembleAllowed,
  hedgeAllowed,
  shapeForStrategy,
  validateRoutingContract,
} from "../../src/lib/friday/model-routing-contract";

const require = createRequire(import.meta.url);
const router = require("../../electron/model-router.cjs") as Record<string, unknown> & {
  createRoutingContract: (partial?: Record<string, unknown>) => Record<string, unknown>;
};

describe("the renderer contract and the main-process mirror list the same values, in the same order", () => {
  const pairs: [string, readonly string[], string][] = [
    ["route modes", ROUTE_MODES, "ROUTE_MODES"],
    ["cost policies", COST_POLICIES, "COST_MODES"],
    ["quality targets", QUALITY_TARGETS, "QUALITY_TARGETS"],
    ["strategies", ROUTE_STRATEGIES, "ROUTE_STRATEGIES"],
    ["tasks", ROUTING_TASKS, "ROUTING_TASKS"],
  ];
  for (const [label, renderer, exported] of pairs) {
    it(label, () => {
      expect(router[exported], `${exported} is exported by model-router.cjs`).toBeDefined();
      expect([...(router[exported] as string[])]).toEqual([...renderer]);
    });
  }
});

describe("every value the renderer can send survives the main process unchanged", () => {
  it("a mode, quality target, strategy and cost policy round-trip through the mirror's own contract", () => {
    for (const routeMode of ROUTE_MODES) {
      const made = router.createRoutingContract({ routeMode });
      expect(made["routeMode"], routeMode).toBe(routeMode);
    }
    for (const qualityTarget of QUALITY_TARGETS) {
      expect(router.createRoutingContract({ qualityTarget })["qualityTarget"], qualityTarget).toBe(
        qualityTarget,
      );
    }
    for (const strategy of ROUTE_STRATEGIES) {
      expect(router.createRoutingContract({ strategy })["strategy"], strategy).toBe(strategy);
    }
    for (const costPolicy of COST_POLICIES) {
      expect(router.createRoutingContract({ costPolicy })["costPolicy"], costPolicy).toBe(
        costPolicy,
      );
    }
  });

  it("a contract the renderer builds from each mode is valid, and an unknown value falls back to the default", () => {
    for (const routeMode of ROUTE_MODES) {
      expect(validateRoutingContract(createRoutingContract({ routeMode })).ok, routeMode).toBe(
        true,
      );
    }
    expect(router.createRoutingContract({ routeMode: "something-new" })["routeMode"]).toBe("auto");
  });
});

describe("the execution shapes and the hedge policy are pinned equal on both sides", () => {
  const mirror = router as unknown as {
    ROUTE_SHAPES: string[];
    shapeForStrategy: (s: unknown, o?: { cloudFirst?: boolean }) => string | null;
    hedgeAllowed: (surface: string, ctx?: Record<string, unknown>) => boolean;
    ensembleAllowed: (surface: string, ctx?: Record<string, unknown>) => boolean;
  };

  it("the shape lists are the same, in the same order", () => {
    expect([...mirror.ROUTE_SHAPES]).toEqual([...ROUTE_SHAPES]);
  });

  it("every strategy maps to the same shape on both sides, cloud first or not", () => {
    for (const strategy of [...ROUTE_STRATEGIES, "something-new"]) {
      for (const cloudFirst of [false, true]) {
        expect(mirror.shapeForStrategy(strategy, { cloudFirst }), `${strategy}/${cloudFirst}`).toBe(
          shapeForStrategy(strategy, { cloudFirst }),
        );
      }
    }
    expect(shapeForStrategy("auto")).toBeNull();
  });

  it("the hedge and ensemble policies agree over a matrix of surfaces, modes, sensitivity and legs", () => {
    const legSets = [
      undefined,
      [{ cloud: true, cost: "free" }],
      [
        { cloud: true, cost: "free" },
        { cloud: true, cost: "free" },
      ],
      [
        { cloud: true, cost: "free" },
        { cloud: false, cost: "local", resident: true },
      ],
      [
        { cloud: true, cost: "free" },
        { cloud: false, cost: "local", resident: false },
      ],
      [
        { cloud: false, cost: "local", resident: true },
        { cloud: true, cost: "paid" },
      ],
    ];
    for (const surface of ["voice", "chat", "other"]) {
      for (const mode of ["auto", "local-only", "cloud-only", "hybrid", "manual", "multi"]) {
        for (const sensitive of [false, true]) {
          for (const offline of [false, true]) {
            for (const paidOpen of [false, true]) {
              for (const legs of legSets) {
                const ctx: Record<string, unknown> = {
                  mode,
                  sensitive,
                  offline,
                  paidOpen,
                  pinnedCount: 1,
                };
                if (legs) ctx["legs"] = legs;
                expect(mirror.hedgeAllowed(surface, ctx), JSON.stringify([surface, ctx])).toBe(
                  hedgeAllowed(surface, ctx),
                );
              }
            }
          }
        }
      }
      for (const sensitive of [false, true]) {
        for (const cloudLegs of [undefined, false, true]) {
          const ctx: Record<string, unknown> = { sensitive };
          if (cloudLegs !== undefined) ctx["cloudLegs"] = cloudLegs;
          expect(mirror.ensembleAllowed(surface, ctx)).toBe(ensembleAllowed(surface, ctx));
        }
      }
    }
  });

  it("SENSITIVE, offline and local-only never leave a cloud leg to hedge to, on a spoken turn too", () => {
    const legs = [
      { cloud: true, cost: "free" },
      { cloud: true, cost: "free" },
    ];
    for (const ctx of [{ sensitive: true }, { offline: true }, { mode: "local-only" }]) {
      expect(hedgeAllowed("voice", { ...ctx, legs })).toBe(false);
      expect(hedgeAllowed("chat", { ...ctx, legs })).toBe(false);
    }
    const local = [
      { cloud: false, cost: "local", resident: true },
      { cloud: false, cost: "local", resident: true },
    ];
    expect(hedgeAllowed("voice", { sensitive: true, legs: local })).toBe(true);
  });
});
