/**
 * Every skill of the marketplace passes the check it gets when it is installed: the real one, in the sandbox, with nothing
 * given to it. One that lacks a value asks for it by name; it never throws and never makes one up.
 */
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packsForTree } from "../../src/lib/friday/marketplace";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

type Json = Record<string, unknown>;
const require_ = createRequire(import.meta.url);
const runtime = require_("../../electron/skill-runtime.cjs") as {
  checkPack: (
    pack: unknown,
    deps: { root: string },
  ) => Promise<{ ok: boolean; error?: string; checks: { name: string; detail: string }[] }>;
};

let root = "";
beforeAll(() => {
  root = makeTemp("market-skills-");
});
afterAll(() => removeTemp(root));

const check = async (slug: string) => {
  const pack = packsForTree("skills").find((one) => one.slug === slug)!;
  const manifest: Json = {
    id: pack.slug,
    name: pack.name,
    summary: pack.description,
    inputs: pack.inputs ?? [],
    permissions: pack.permissions,
    risk: pack.risk,
  };
  return runtime.checkPack(
    {
      manifest,
      files: [{ path: "skill.mjs", data: Buffer.from(pack.code ?? "", "utf8") }],
      entry: "skill.mjs",
      language: "js",
      derived: pack.risk,
    },
    { root },
  );
};

describe("the skills of the marketplace", () => {
  const slugs = packsForTree("skills")
    .filter((pack) => pack.code && !pack.builtin)
    .map((pack) => pack.slug);

  it("each passes its install check, asked for nothing", async () => {
    expect(slugs.length).toBeGreaterThan(0);
    const failed: string[] = [];
    for (const slug of slugs) {
      const result = await check(slug);
      if (!result.ok) failed.push(`${slug}: ${result.error}`);
    }
    expect(failed).toEqual([]);
  }, 180_000);
});
