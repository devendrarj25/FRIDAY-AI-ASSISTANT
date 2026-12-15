import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sourceAccess = require("../../electron/source-access.cjs");

let root: string;

const write = (rel: string, body: string) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-search-"));
  write("src/routes/home.tsx", "export const needle = 1;\nexport const other = 2;\n");
  write("src/lib/needle-helper.ts", "// a Needle in a comment\n");
  write("electron/main.cjs", "const needle = require('./x');\n");
  write("docs/guide.md", "the needle is documented here\n");
  write("App/resources/app.js", "const needle = 'installed program';\n");
  write("runtime/python-embed/Lib/mod.py", "needle = 'runtime'\n");
  write("models/weights/readme.txt", "needle in a model folder\n");
  write("memory/daily/note.md", "needle in the owner's memory\n");
  write(".friday-dev/runtime/log.txt", "needle in a dev runtime\n");
  write("node_modules/dep/index.js", "needle\n");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("searching her own source", () => {
  it("finds the same matches in the same order as the in-thread search", async () => {
    const sync = sourceAccess.searchSourceSync(root, "needle", { limit: 50 });
    const viaWorker = await sourceAccess.searchSource(root, "needle", { limit: 50 });
    expect(viaWorker).toEqual(sync);
    expect(viaWorker.ok).toBe(true);
    expect(
      viaWorker.matches.map((m: { path: string; line: number }) => `${m.path}:${m.line}`),
    ).toEqual([
      "docs/guide.md:1",
      "electron/main.cjs:1",
      "src/lib/needle-helper.ts:1",
      "src/routes/home.tsx:1",
    ]);
  });

  it("does not search the installed program, the runtime, models, the owner's data or generated trees", async () => {
    const result = await sourceAccess.searchSource(root, "needle", { limit: 50 });
    const paths = result.matches.map((m: { path: string }) => m.path);
    for (const skipped of [
      "App/",
      "runtime/",
      "models/",
      "memory/",
      ".friday-dev/",
      "node_modules/",
    ]) {
      expect(paths.some((p: string) => p.startsWith(skipped))).toBe(false);
    }
  });

  it("limits the matches and scopes the search to a folder", async () => {
    const limited = await sourceAccess.searchSource(root, "needle", { limit: 1 });
    expect(limited.matches).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    const scoped = await sourceAccess.searchSource(root, "needle", { under: "src/lib" });
    expect(scoped.matches.map((m: { path: string }) => m.path)).toEqual([
      "src/lib/needle-helper.ts",
    ]);
  });

  it("is case-insensitive and keeps the one result shape", async () => {
    const result = await sourceAccess.searchSource(root, "NEEDLE IN A COMMENT");
    expect(result).toMatchObject({ ok: true, query: "NEEDLE IN A COMMENT", truncated: false });
    expect(result.matches).toEqual([
      { path: "src/lib/needle-helper.ts", line: 1, text: "// a Needle in a comment" },
    ]);
    expect(typeof result.scanned).toBe("number");
  });

  it("refuses a query that is too short or a root that is missing, without starting a worker", async () => {
    expect(await sourceAccess.searchSource(root, "n")).toMatchObject({ ok: false });
    expect(await sourceAccess.searchSource("", "needle")).toMatchObject({ ok: false });
    expect(await sourceAccess.searchSource(path.join(root, "gone"), "needle")).toMatchObject({
      ok: false,
    });
  });

  it("leaves the event loop free while it reads, instead of holding it for the whole walk", async () => {
    const order: string[] = [];
    const pending = sourceAccess.searchSource(root, "needle").then(() => order.push("search"));
    await new Promise((resolve) => setImmediate(resolve));
    order.push("tick");
    await pending;
    // The main thread got a turn before the search finished: the walk and the reads ran elsewhere.
    expect(order).toEqual(["tick", "search"]);
  });

  it("still reads and lists a single file and has no write path", () => {
    expect(sourceAccess.readSource(root, "src/routes/home.tsx").ok).toBe(true);
    expect(sourceAccess.readSource(root, "../outside").ok).toBe(false);
    expect(Object.keys(sourceAccess)).not.toContain("writeSource");
  });
});
