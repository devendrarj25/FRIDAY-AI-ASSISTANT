/**
 * Every agent of the marketplace can do its work on a fresh PC: all it names ships with FRIDAY, its fixed plan fits the
 * tools it calls, and its own examples pass.
 */
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { packsForTree } from "../../src/lib/friday/marketplace";
import { AGENT_BUILTIN, AGENT_WORK } from "../../src/lib/friday/marketplace-agents";
import { runAgentEvals } from "../../src/lib/friday/self/agent-evals";
import type { AgentSpec } from "../../src/lib/friday/agent-runtime";

const require = createRequire(import.meta.url);
const agents = require("../../electron/agents.cjs") as {
  checkPack: (
    pack: object,
    deps: object,
  ) => Promise<{ ok: boolean; error?: string; spec: AgentSpec }>;
  find: (roots: object, id: string) => { enabled: boolean; runnable: boolean } | null;
};
const roots = { appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null };
const packs = packsForTree("agents");

describe("marketplace agents", () => {
  it("each one has its work, and no work is without an agent", () => {
    expect(packs.length).toBe(39);
    const slugs = packs.map((pack) => pack.slug);
    expect(slugs.filter((slug) => !AGENT_WORK[slug])).toEqual([]);
    expect(Object.keys(AGENT_WORK).filter((slug) => !slugs.includes(slug))).toEqual([]);
  });

  it("one that ships with FRIDAY already names the agent that does its work", () => {
    for (const [slug, id] of Object.entries(AGENT_BUILTIN)) {
      expect(AGENT_WORK[slug], slug).toBeDefined();
      expect(agents.find(roots, id), id).toMatchObject({ enabled: true, runnable: true });
    }
  });

  it.each(packs.map((pack) => [pack.slug, pack] as const))(
    "%s passes its check",
    async (_slug, pack) => {
      const result = await agents.checkPack(
        { manifest: pack.manifest, files: [], entry: "" },
        { roots },
      );
      expect(result.error).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(result.spec.kind).toBe("goal");
      expect(result.spec.phrases.length).toBeGreaterThanOrEqual(3);
      expect(result.spec.phrases.some((phrase) => /[\u0900-\u097f]/.test(phrase))).toBe(true);
      const evals = await runAgentEvals(result.spec, { id: pack.slug, name: pack.name });
      expect(evals.results.filter((row) => !row.ok)).toEqual([]);
    },
  );
});
