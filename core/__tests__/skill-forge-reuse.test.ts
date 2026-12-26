/** An order that was answered and passed is not asked of a model again; one that only looks like it is. */
import { expect, it } from "vitest";
import { forgeSkill } from "../../src/lib/friday/brain/skill-forge";
import type { PackForgeHost } from "../../src/lib/friday/brain/tool-forge";

const ANSWER = [
  "```json",
  '{"name":"File count","summary":"Counts the files","examples":[{"input":{}}]}',
  "```",
  "```js",
  "export async function run() {\n  return { ok: true, files: 3 };\n}",
  "```",
].join("\n");

it("asks the coder once for the same order, and again for the other way round", async () => {
  let asked = 0;
  const written: string[] = [];
  const host = {
    complete: async () => {
      asked += 1;
      return { ok: true, text: ANSWER };
    },
    check: async () => ({ ok: true }),
    write: async (pack: Record<string, unknown>) => {
      written.push(String(pack["code"]));
      return { ok: true, id: `skills/custom/${String(pack["id"])}`, version: "1.0.0" };
    },
    list: async () => [],
    submit: async (action: { apply: () => Promise<unknown> }) => {
      await action.apply();
      return { stage: "completed" };
    },
  } as unknown as PackForgeHost;
  const run = await forgeSkill("turn acre into gunta", { host });
  expect(run.stage, run.error).toBe("done");
  expect(run.skillId).toBe("skills/custom/file-count");
  await forgeSkill("turn acre into gunta", { host });
  expect(asked).toBe(1);
  expect(written[1]).toContain("function run");
  // The same words in another order are another order.
  await forgeSkill("turn gunta into acre", { host });
  expect(asked).toBe(2);
});
