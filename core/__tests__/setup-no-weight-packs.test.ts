/**
 * Setup, Doctor and the build never download, assemble or check FRIDAY weight packs (FRIDAY Core, Recall, Brain, Memory,
 * Voice weights). The release keeps hosting them and the app (Install Manager `friday-core`, `prefetchCore`, the `--core`
 * command) fetches them on demand. This pins the setup side: no assembler, no `weights` phase, no pack builder. Fakes
 * only, a temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const runtime = require_(path.join(root, "scripts/python-runtime.cjs"));
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("no setup or build script reaches the FRIDAY weight packs", () => {
  it("the assembler is gone and nothing in scripts/ or electron/ names it, its phase or the pack builder", () => {
    expect(existsSync(path.join(root, "scripts/assemble-weights.cjs"))).toBe(false);
    const files = [
      "scripts/prefetch-models.cjs",
      "scripts/place-build.cjs",
      "scripts/python-runtime.cjs",
      "scripts/setup-python.cjs",
      "scripts/setup-windows.ps1",
      "scripts/build-pipeline.cjs",
      "scripts/build-windows.cmd",
      "electron/setup-plan.cjs",
    ];
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(
        /assemble-weights|assembleWeights|runWeights|FRIDAY_ASSEMBLE_WEIGHTS|buildPacks|packsMode|planPacks|packsNote|FRIDAY_BUILD_PACKS|friday-weights\.json/,
      );
      expect(text, file).not.toMatch(/--phase[ =][^\r\n]*\bweights\b/);
      expect(text, file).not.toMatch(/["']weights["']/);
    }
  });

  it("the phase lists of the model step and of setup-python have no weights phase", () => {
    expect(prefetch.PHASES).not.toContain("weights");
    expect(prefetch.DEFAULT_PHASES).not.toContain("weights");
    expect(runtime.PHASES).not.toContain("weights");
    expect(runtime.MODEL_PHASES).not.toContain("weights");
    expect(runtime.MODEL_PHASES).toEqual(prefetch.PHASES);
  });

  it("setup's plan carries no FRIDAY Core or recall stage, with or without a `core` option", async () => {
    const plan = require_(path.join(root, "electron/setup-plan.cjs"));
    const p = plan.buildSetupPlan(
      { ramGb: 32, ramFreeGb: 24, diskFreeGb: 500, online: true },
      { root: "/friday", env: {}, installedModels: [], core: {} },
    );
    expect(p.core).toBeUndefined();
    const stages = p.download.byStage.map((x: { stage: string }) => x.stage);
    expect(stages).not.toContain("core");
    expect(stages).not.toContain("recall");
    expect(plan.describePlan(p).join("\n")).not.toMatch(/FRIDAY Core/);
  });

  it("the app-only road is still there: prefetchCore and the --core command", () => {
    expect(typeof prefetch.prefetchCore).toBe("function");
    expect(read("scripts/prefetch-models.cjs")).toContain('process.argv.includes("--core")');
    expect(read("electron/toolchain.cjs")).toContain("prefetchCore");
  });

  it("the end of a run records the notices and prints the summary once, and builds or assembles nothing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-end-"));
    dirs.push(dir);
    notices.resetListed();
    const lines: string[] = [];
    const out = await prefetch.finishRun(dir, [{ id: "stt-small", ok: false, error: "no route" }], {
      env: {},
      log: (line: string) => lines.push(line),
    });
    expect(out).toBeGreaterThan(0); // the failure report of the row
    expect(lines.join("\n")).toMatch(/item\(s\) open|could not be finished here/);
    expect(existsSync(path.join(dir, "models", "friday-weights.json"))).toBe(false);
    expect(existsSync(path.join(dir, "installer", "packs"))).toBe(false);
    expect(
      notices.readNotices(dir).some((entry: { id: string }) => /friday-weights/.test(entry.id)),
    ).toBe(false);
  });
});
