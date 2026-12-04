/**
 * Every Install Manager row must reach a REAL installer.
 *
 * The renderer dispatches `runToolJob({ id: entry.pkg })`, and
 * electron/toolchain.cjs fails with `unknown package "<id>"` when no tool (or
 * catalog alias) answers for that id. This test locks that contract so a new
 * catalog row can never ship as an un-installable button again.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { catalog } from "../../src/lib/friday/catalog";

const require_ = createRequire(import.meta.url);
const toolchain = require_("../../electron/toolchain.cjs") as {
  TOOLS: Array<{ id: string; [key: string]: unknown }>;
  toolById?: (id: string) => unknown;
};

const ids = new Set(toolchain.TOOLS.map((t) => t.id));
const source = require_("node:fs").readFileSync(
  require_("node:path").join(process.cwd(), "electron", "toolchain.cjs"),
  "utf8",
) as string;
const aliasBlock = source.slice(
  source.indexOf("const CATALOG_ALIAS"),
  source.indexOf("const DISPLAY_IDS"),
);
const alias = new Map(
  [...aliasBlock.matchAll(/\[\s*"([^"]+)",\s*"([^"]+)"\s*\]/g)].map((m) => [
    m[1] as string,
    m[2] as string,
  ]),
);

const resolvable = (pkg: string) => ids.has(pkg) || ids.has(alias.get(pkg) ?? "");

describe("install manager catalog coverage", () => {
  it("backs every non-credential catalog row with a real installer", () => {
    const orphans = catalog
      .filter((e) => e.method !== "api-key")
      .map((e) => e.pkg)
      .filter((pkg) => !resolvable(pkg));
    expect(orphans).toEqual([]);
  });

  it("offers the dependencies real kernel code needs", () => {
    for (const pkg of [
      "datasets",
      "bleak (Bluetooth LE)",
      "zeroconf (mDNS discovery)",
      "edge-tts",
      "faster-whisper",
      "NumPy",
      "ChromaDB",
      "Deno",
      "TypeScript",
      "NSIS",
      "npm",
      "7-Zip",
      "Hugging Face CLI",
      "WebView2 Runtime",
      "ripgrep",
    ]) {
      expect(catalog.some((e) => e.pkg === pkg)).toBe(true);
      expect(resolvable(pkg)).toBe(true);
    }
  });
});

describe("the Install Manager preview shows the real floors of config/toolchain-versions.json", () => {
  const versions = require_("../../config/toolchain-versions.json") as {
    nodeMinimum: string;
    npmMinimum: string;
    pythonMinimum: string;
  };
  const row = (pkg: string) => catalog.find((e) => e.pkg === pkg);

  it("Node.js, npm and Python carry the configured floors, not typed ones", () => {
    expect(row("Node.js LTS")).toMatchObject({
      installed: versions.nodeMinimum,
      latest: versions.nodeMinimum,
    });
    expect(row("npm")).toMatchObject({
      installed: versions.npmMinimum,
      latest: versions.npmMinimum,
    });
    expect(row("npm")?.notes).toContain(versions.npmMinimum);
    expect(row("Python")).toMatchObject({
      installed: versions.pythonMinimum,
      latest: versions.pythonMinimum,
    });
    expect(row("FRIDAY Python embed")?.url).toContain(`/${versions.pythonMinimum}/`);
    expect(row("FRIDAY Node")).toMatchObject({ installed: null, latest: versions.nodeMinimum });
    expect(row("FRIDAY Node")?.url).toContain(`/v${versions.nodeMinimum}/`);
  });

  it("no catalog row types a Node 22, npm 10 or Python 3.12.15 text", () => {
    const text = JSON.stringify(catalog);
    expect(text).not.toMatch(/22\.\d+\.\d+|10\.9\.0|3\.12\.15/);
  });

  it("the Python winget id of the catalogue follows the fitted series", () => {
    const pack = require_("../../electron/toolchain-pack.cjs") as {
      versionPolicy: (v?: unknown, o?: unknown) => { pythonChosen: string };
    };
    const tool = toolchain.TOOLS.find((t) => t.id === "Python") as { winget?: string };
    expect(tool.winget).toBe(
      `Python.Python.${pack.versionPolicy(undefined, { root: "" }).pythonChosen}`,
    );
    const node = toolchain.TOOLS.find((t) => t.id === "FRIDAY Node") as { manual?: string };
    expect(node.manual).not.toMatch(/\b22\b/);
  });
});
