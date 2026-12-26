/**
 * What every shipped workflow must do, whatever it is for: a preview changes and tells nothing, a no changes nothing, a
 * step that fails is told and nothing is changed after it, and the real run does its job. A test file gives the cases.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { flattenSteps } from "../../../src/lib/friday/brain/workflow-model";
import {
  openWorkflowBench,
  type Fake,
  type Ran,
  type RunOptions,
  type WorkflowBench,
} from "./workflow-bench";

export type WorkflowCase = {
  id: string;
  /** Files, entries and fakes it works on. */
  setup?: (bench: WorkflowBench) => Promise<void> | void;
  run?: RunOptions;
  think?: (prompt: string, localOnly: boolean) => string;
  /** The step that breaks in the failing run: its tool, `tools/` left out. */
  breaks: string;
  /** The workflow goes on without that step, and its words say what is missing. */
  without?: RegExp;
  /** A question is said no to, where the workflow has no change of its own to refuse. */
  no?: string;
  /** The real run. */
  check: (result: Ran, bench: WorkflowBench) => Promise<void> | void;
};

/** Saturday 26 December 2026, 09:00 on this PC. */
export const NOW = new Date(2026, 11, 26, 9, 0);
export const full = (ref: string) => (/^(?:tools|plugins)\//.test(ref) ? ref : `tools/${ref}`);

export function runCases(name: string, cases: WorkflowCase[], fakes: Record<string, Fake> = {}) {
  describe(name, () => {
    let bench: WorkflowBench;
    beforeAll(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: NOW });
      bench = openWorkflowBench();
    });
    afterAll(async () => {
      await bench.close();
      vi.useRealTimers();
    });

    it.each(cases.map((item) => [item.id, item] as const))(
      "%s",
      async (id, item) => {
        vi.setSystemTime(NOW);
        bench.fakes = Object.fromEntries(
          Object.entries(fakes).map(([ref, fake]) => [full(ref), fake]),
        );
        bench.services = [];
        bench.think = item.think ?? null;
        await item.setup?.(bench);
        const pack = (await bench.packs()).find((row) => row.id === `workflows/core/${id}`)!;
        expect(pack.enabled).toBe(false);
        const writes = new Set(
          flattenSteps(pack.steps)
            .filter((step) => step.kind === "tool" && step.risk !== "safe")
            .map((step) => `${step.ref}#${step.action}`),
        );
        const changed = () => bench.calls.filter((call) => writes.has(call.ref));

        const preview = await bench.run(id, { ...item.run, preview: true });
        expect([preview.state, preview.error]).toEqual(["previewed", undefined]);
        expect(preview.notices).toEqual([]);
        expect(changed()).toEqual([]);
        expect(bench.desk.dialogs).toEqual([]);

        // What is missing is asked for and what cannot be read is refused, before any step.
        const given = item.run?.inputs ?? {};
        const specs = pack.inputs ?? [];
        const missing = specs.filter((row) => row.required && row.default === undefined);
        if (missing.length) {
          const asked = await bench.run(id, item.run?.answers ? { answers: item.run.answers } : {});
          expect(asked.needsInput?.map((row) => row.name)).toEqual(missing.map((row) => row.name));
          expect([asked.ok, bench.calls]).toEqual([false, []]);
        }
        const strict = specs.find((row) => ["number", "date", "choice"].includes(row.type));
        if (strict) {
          const wrong = await bench.run(id, {
            inputs: { ...given, [strict.name]: "no such thing" },
          });
          expect([wrong.ok, bench.calls]).toEqual([false, []]);
          expect(wrong.error).toContain(strict.label);
        }

        if (writes.size) {
          const refused = await bench.run(id, {
            ...item.run,
            ...(item.no
              ? { answers: { ...item.run?.answers, [item.no]: false as const } }
              : { yes: false }),
          });
          expect(refused.state).toBe("stopped");
          expect(changed()).toEqual([]);
        }

        const ref = full(item.breaks);
        const before = bench.fakes[ref];
        bench.fakes[ref] = () => new Error("the test broke it");
        const broken = await bench.run(id, item.run);
        if (before) bench.fakes[ref] = before;
        else delete bench.fakes[ref];
        if (item.without) {
          expect(broken.error).toBeUndefined();
          expect(JSON.stringify([broken.notices, broken.steps])).toMatch(item.without);
        } else {
          expect(broken.ok).toBe(false);
          expect(["partly", "failed"]).toContain(broken.state);
          expect(broken.notices.at(-1)).toMatchObject({ title: `${pack.name} did not finish` });
          expect(broken.notices.at(-1)!.text).toMatch(
            // Inside a loop the notice counts the items that failed.
            /the test broke it|\d of \d+ done/,
          );
          const at = bench.calls.findIndex((call) => call.ref === ref);
          // The other items of a loop are still tried; nothing else is changed.
          const after = bench.calls.slice(at + 1).filter((call) => call.ref !== ref);
          expect(after.filter((call) => writes.has(call.ref))).toEqual([]);
        }

        const result = await bench.run(id, item.run);
        if (!result.ok || !["done", "partly"].includes(result.state))
          throw new Error(
            `${result.state} ${result.error}\n${result.steps.map((step) => `${step.key} ${step.state} ${step.detail.slice(0, 160)}`).join("\n")}`,
          );
        if (!writes.size) expect(bench.desk.dialogs).toEqual([]);
        await item.check(result, bench);
      },
      60_000,
    );
  });
}
