/** The Archives toolkit on real files: list, extract and create for zip and tar, and nothing replaced without a yes. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const kit = require_("../../tools/filesystem/archives/index.cjs");
const manifest = require_("../../tools/filesystem/archives/tool.json");

let root = "";
const run = (action: string, input: object) => kit.run({ action, root, ...input });
const read = (file: string) => fs.readFileSync(path.join(root, ...file.split("/")), "utf8");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-arch-"));
  fs.mkdirSync(path.join(root, "bills"));
  fs.writeFileSync(path.join(root, "bills", "जनवरी.txt"), "one");
  fs.writeFileSync(path.join(root, "bills", "b.txt"), "two");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("Archives", () => {
  it("puts the archive beside what it packs when no name is given", async () => {
    expect(await run("create", { source: "bills" })).toMatchObject({ ok: true, dest: "bills.zip" });
    expect(await run("create", { source: "bills" })).toMatchObject({ ok: false, exists: true });
    expect((await run("create", {})).ok).toBe(false);
  });

  for (const name of ["out.zip", "out.tar.gz"])
    it(`packs, lists and unpacks ${name}, and replaces a file only when told to`, async () => {
      const made = await run("create", { source: "bills", dest: name });
      expect(made).toMatchObject({ ok: true, source: "bills", dest: name });
      // The owner's full path stays out of an answer a model may read.
      expect(JSON.stringify(made)).not.toContain(path.basename(root));
      const listed = await run("list", { path: name });
      expect(listed).toMatchObject({ ok: true, count: 2, archive: name });
      expect(listed.entries).toEqual(
        expect.arrayContaining([{ name: expect.stringContaining("जनवरी.txt"), bytes: 3 }]),
      );
      const again = await run("create", { source: "bills", dest: name });
      expect(again).toMatchObject({ ok: false, exists: true });
      expect(await run("create", { source: "bills", dest: name, overwrite: true })).toMatchObject({
        ok: true,
      });

      expect(await run("extract", { archive: name, dest: "x" })).toMatchObject({ ok: true });
      const file = `x/${listed.entries.find((e: { name: string }) => /b\.txt$/.test(e.name)).name}`;
      expect(read(file)).toBe("two");
      fs.writeFileSync(path.join(root, ...file.split("/")), "mine");
      expect((await run("extract", { archive: name, dest: "x" })).ok).toBe(false);
      expect(read(file)).toBe("mine");
      expect(await run("extract", { archive: name, dest: "x", overwrite: true })).toMatchObject({
        ok: true,
      });
      expect(read(file)).toBe("two");
    });

  it("offers the choice in its inputs and stays inside the FRIDAY folder", async () => {
    for (const action of ["extract", "create"])
      expect(manifest.actions[action].params.properties.overwrite.type).toBe("boolean");
    expect((await run("list", { archive: "../x.zip" })).ok).toBe(false);
    expect(await run("list", { archive: "none.zip" })).toMatchObject({
      ok: false,
      error: "There is no archive none.zip.",
    });
  });
});
