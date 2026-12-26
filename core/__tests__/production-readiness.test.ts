/**
 * Production-readiness contracts that must stay true for a shipped EXE:
 * capability map files exist, the bundled friday.onnx lives only under
 * resources/wake, sample/mock data is preview-only, release workflows cannot
 * fire from a PR.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { load as parseYaml } from "js-yaml";
import { CAPABILITY_PAGES, capabilityPage } from "./helpers/capability-page-source";

const root = resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "release" ||
      entry.name === ".venv" ||
      entry.name === "dist" ||
      entry.name === "dist-desktop" ||
      entry.name === ".friday-dev" ||
      entry.name === "App"
    )
      continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

describe("production capability map", () => {
  const map = JSON.parse(read("config/production-capability-map.json")) as {
    capabilities: Record<string, { source: string[] }>;
    wakeWord: { bundledOnnx: boolean };
  };

  it("points every A–Z capability at files that exist", () => {
    const missing: string[] = [];
    for (const [key, cap] of Object.entries(map.capabilities)) {
      expect(key).toMatch(/^[A-Z]$/);
      for (const source of cap.source) {
        const path = join(root, source);
        if (!existsSync(path)) missing.push(`${key}: ${source}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("ships no synthetic wake detector: a model in resources/wake must be real-speech and evaluated", () => {
    expect(map.wakeWord.bundledOnnx).toBe(false);
    const shipped = walkFiles(root).filter((f) => /\.(onnx|tflite)$/i.test(f));
    // Only the labelled test fixture (and nothing under resources/) may carry a model file.
    expect(shipped.filter((f) => f.includes(`${join(root, "resources")}`))).toEqual([]);
    const manifestFile = join(root, "resources/wake/friday-wake.json");
    if (existsSync(manifestFile)) {
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
      expect(manifest.kind).toBe("friday-linear-v2");
      expect(manifest.provenance).toBe("real-speech");
      expect(manifest.production).toBe(true);
      expect(manifest.evaluation.meetsTargets).toBe(true);
      expect(manifest.evaluation.independent).toBe(true);
    }
    const fixture = JSON.parse(
      readFileSync(join(root, "testing/wake-fixture/friday-wake.json"), "utf8"),
    );
    expect(fixture.provenance).toBe("synthetic-fixture");
    expect(fixture.production).toBe(false);
    expect(read("kernel/wake_word.py")).toMatch(/REAL recordings/);
    expect(read("electron/wake-engine.cjs")).toContain("installBundledModel");
    expect(read("electron/wake-engine.cjs")).toContain("isProductionManifest");
  });
});

describe("production must not present mock operational state", () => {
  it("gates every mock.ts import behind desktop/preview detection", () => {
    // Every file that reads the sample data, wherever it is: a new one cannot slip in ungated.
    const files = (readdirSync(resolve(root, "src"), { recursive: true }) as string[])
      .map((name) => `src/${name.replace(/\\/g, "/")}`)
      .filter(
        (name) =>
          /\.tsx?$/.test(name) &&
          /from ["'](?:@\/lib\/friday|\.{1,2}(?:\/[\w.-]+)*)\/mock["']/.test(read(name)),
      );
    expect(files).toContain("src/lib/friday/use-kernel-status.ts");
    // Logs shows no sample lines at all: without the desktop app it says so (logs-page.test.ts presses it).
    expect(files.filter((file) => /routes\/logs|friday\/log-view\//.test(file))).toEqual([]);
    for (const file of files) expect(read(file), file).toMatch(/isDesktopApp|supported/);
    // A page on the shared capability page shows no sample rows at all: no mock import, and the honest desktop-only
    // state in the words of its kind (stronger than gating the sample data).
    for (const kind of CAPABILITY_PAGES) {
      const { source, onKit } = capabilityPage(kind);
      if (!onKit) continue;
      expect(source, kind).not.toMatch(/\/mock["']|sampleRuntimes|sampleTools|sampleModules/);
      expect(source, kind).toMatch(
        /!supported \? \(\s*desktopOnly\(`\$\{words\.Many\} run in the desktop app`, config\.desktopHint\)/,
      );
      expect(source, kind).toMatch(/desktopHint: "[^"]{20,}"/);
    }
    const tools = capabilityPage("tools");
    expect(tools.onKit).toBe(true);
    expect(tools.source).toMatch(
      /const runtimes: RuntimeRow\[\] = supported\s*\?[\s\S]{0,600}: \[\];/,
    );
    expect(read("src/lib/friday/use-friday-live.ts")).not.toMatch(/from ["']\.\/hud["']/);
  });
});

describe("CI/release cannot publish from a pull request", () => {
  it("keeps Release on workflow_dispatch and Official Publish off pull requests", () => {
    const release = parseYaml(read(".github/workflows/release.yml")) as {
      on: Record<string, unknown>;
    };
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
    expect(release.on).not.toHaveProperty("pull_request");
    expect(release.on).not.toHaveProperty("push");
    expect(release.on).not.toHaveProperty("workflow_call");
    const pr = parseYaml(read(".github/workflows/pr-validation.yml")) as {
      on: Record<string, unknown>;
    };
    expect(pr.on).toHaveProperty("pull_request");
    expect(read(".github/workflows/pr-validation.yml")).not.toContain("release-engine.cjs apply");
  });

  it("uses the same Node engines floor everywhere that matters", () => {
    const pkg = JSON.parse(read("package.json")) as { engines: { node: string; npm: string } };
    expect(pkg.engines.node).toBe(">=26.15.0");
    const floors = JSON.parse(read("config/toolchain-versions.json")) as {
      nodeMinimum: string;
      npmMinimum: string;
    };
    expect(pkg.engines.npm).toBe(`>=${floors.npmMinimum}`);
    // engines.node is the open floor of the newest LTS line (26); the config holds the same number.
    expect(pkg.engines.node).toBe(`>=${floors.nodeMinimum}`);
    const [major, minor] = floors.nodeMinimum.split(".").map(Number);
    expect(major).toBe(26);
    expect(minor ?? 0).toBeGreaterThanOrEqual(14);
    expect(read("scripts/check-engines.cjs")).toContain("engines.node");
    // The CMD build names the engines floor in words, never a Node version typed into the file.
    const cmd = read("scripts/build-windows.cmd");
    expect(cmd).toContain("the engines floor of package.json");
    expect(cmd).not.toMatch(/Node\.js \d+\.\d+/);
    expect(cmd).not.toContain(pkg.engines.node.replace(">=", ""));
  });
});

describe("task architecture is queued, not unbounded parallel", () => {
  it("documents one owner graph plus non-blocking chat", () => {
    const graph = read("src/lib/friday/self/task-graph.ts");
    expect(graph).toMatch(/One owner graph runs at a time/);
    expect(graph).toMatch(/Chat is untouched/);
  });
});
