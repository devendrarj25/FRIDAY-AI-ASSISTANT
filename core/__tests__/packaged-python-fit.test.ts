/**
 * python-fit in the installed app: electron-builder.yml ships scripts/ and config/ as extraResources, and electron/ lives
 * inside app.asar, so scripts/python-fit.cjs and everything it reads must resolve in that layout. Linux evidence only.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { load as parseYaml } from "js-yaml";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const checker = require_(path.join(ROOT, "scripts/packaged-requires.cjs")) as {
  globMatches: (rel: string, pattern: string) => boolean;
  checkPackagedScripts: (input: { root: string; roots: string[] }) => unknown[];
};
type Resource = { from: string; to?: string; filter?: string[] };
const config = parseYaml(
  require_("node:fs").readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8"),
) as { extraResources: Array<Resource | string> };

/** Whether electron-builder copies `rel` (a repo path) into resources/ for the `from` folder entry, filters applied in order. */
function shipped(from: string, rel: string): boolean {
  const entry = config.extraResources.find(
    (item) => typeof item !== "string" && item.from === from,
  ) as Resource | undefined;
  if (!entry) return false;
  const inside = rel.slice(from.length + 1);
  let ok = !entry.filter;
  for (const pattern of entry.filter ?? []) {
    const negate = pattern.startsWith("!");
    if (checker.globMatches(inside, negate ? pattern.slice(1) : pattern)) ok = !negate;
  }
  return ok;
}

const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});

describe("python-fit ships with the installed app", () => {
  it("copies python-fit.cjs and everything it requires into resources/scripts and resources/config", () => {
    for (const file of [
      "scripts/python-fit.cjs",
      "scripts/cap-watch.cjs",
      "scripts/doctor-probes.cjs",
      "scripts/console-table.cjs",
      "scripts/electron-module.cjs",
      "scripts/python-runtime.cjs",
    ]) {
      expect(shipped("scripts", file), file).toBe(true);
    }
    for (const file of ["config/toolchain-versions.json", "config/version-caps.json"]) {
      expect(existsSync(path.join(ROOT, file)), file).toBe(true);
      expect(shipped("config", file), file).toBe(true);
    }
  });

  it("requires electron/ only through electron-module.cjs, the way the installed app can resolve it", () => {
    expect(
      checker.checkPackagedScripts({
        root: ROOT,
        roots: ["scripts/python-fit.cjs", "scripts/python-runtime.cjs", "scripts/cap-watch.cjs"],
      }),
    ).toEqual([]);
  });

  it("runs from a files-only layout: resources/scripts, resources/config and electron/ inside app.asar", () => {
    const res = mkdtempSync(path.join(tmpdir(), "friday-resources-"));
    made.push(res);
    cpSync(path.join(ROOT, "scripts"), path.join(res, "scripts"), { recursive: true });
    cpSync(path.join(ROOT, "config"), path.join(res, "config"), { recursive: true });
    // app.asar is read like a folder by Electron; a folder of the same name stands in for it here.
    cpSync(path.join(ROOT, "electron"), path.join(res, "app.asar", "electron"), {
      recursive: true,
    });
    mkdirSync(path.join(res, "app.asar", "node_modules"), { recursive: true });
    expect(readdirSync(path.join(res, "app.asar")).sort()).toEqual(["electron", "node_modules"]);
    expect(statSync(path.join(res, "scripts", "python-fit.cjs")).isFile()).toBe(true);
    const dataRoot = mkdtempSync(path.join(tmpdir(), "friday-data-"));
    made.push(dataRoot);
    const run = spawnSync(
      process.execPath,
      [path.join(res, "scripts", "python-fit.cjs"), "--json", "--offline"],
      { encoding: "utf8", env: { ...process.env, FRIDAY_ROOT: dataRoot }, timeout: 60000 },
    );
    expect(run.stderr).not.toMatch(/Cannot find module/);
    const answer = JSON.parse(run.stdout) as { minor: string; source: string };
    expect(answer).toMatchObject({ minor: "3.14", source: "fallback" });
  });
});
