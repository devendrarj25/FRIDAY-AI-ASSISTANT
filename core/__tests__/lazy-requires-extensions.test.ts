/**
 * Reading skills.cjs, agents.cjs, tools.cjs or plugins.cjs must not load the sandbox, the browser or the document
 * readers (60 to 90 ms each); they load when a skill, agent or plugin that needs them first runs. A fresh node process
 * is the only honest way to look at the require cache.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";

const HEAVY = [
  "sandbox.cjs",
  "browser.cjs",
  "browser-live.cjs",
  "document-extract.cjs",
  "tender-extract.cjs",
  "plugin-pool.cjs",
];

function loadedAfter(file: string): string[] {
  const script = `require(${JSON.stringify(path.resolve(file))});
console.log(JSON.stringify(Object.keys(require.cache).map((k) => require("path").basename(k))));`;
  const out = execFileSync(process.execPath, ["-e", script], { encoding: "utf8" });
  return JSON.parse(out.trim().split("\n").pop() as string) as string[];
}

describe("extension hosts load their heavy neighbours on first use", () => {
  for (const file of [
    "electron/skills.cjs",
    "electron/agents.cjs",
    "electron/tools.cjs",
    "electron/plugins.cjs",
  ]) {
    it(`${file} does not read the sandbox, the browser or the document readers`, () => {
      const loaded = loadedAfter(file);
      for (const heavy of HEAVY) expect(loaded, `${file} loaded ${heavy}`).not.toContain(heavy);
    });
  }
});
