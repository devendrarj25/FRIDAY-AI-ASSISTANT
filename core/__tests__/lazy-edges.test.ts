import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const require = createRequire(import.meta.url);
const lazy = require("../../scripts/build-lazy-edges.cjs") as {
  LAZY_EDGE_MODULES: string[];
  QUIET_BOTH_WAYS_MODULES: string[];
  WARNING_CODE: string;
  warnedModule: (log: { message?: string }) => string | null;
  classify: (modules: string[]) => { expected: string[]; unexpected: string[] };
  lazyEdgeLogPlugin: () => {
    onLog: (level: string, log: { code?: string; message?: string }) => false | undefined;
  };
};

const ROOT = resolve(import.meta.dirname, "../..");
const SRC = join(ROOT, "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") sourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
  }
  return out;
}

function resolveSpecifier(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Modules that some file loads with import() and some other file imports statically. */
function bothWaysModules(): string[] {
  const dynamicTargets = new Set<string>();
  const staticTargets = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(
      /(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^;'"]*?\s*from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g,
    )) {
      if (m[1]) continue;
      const target = resolveSpecifier(file, m[2] ?? m[3] ?? "");
      if (target && target !== file) staticTargets.add(target);
    }
    for (const m of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = resolveSpecifier(file, m[1] ?? "");
      if (target) dynamicTargets.add(target);
    }
  }
  return [...dynamicTargets]
    .filter((t) => staticTargets.has(t))
    .map((t) => relative(ROOT, t).split("\\").join("/"))
    .sort();
}

describe("both-ways imports (renderer build)", () => {
  const documented = [...lazy.LAZY_EDGE_MODULES, ...lazy.QUIET_BOTH_WAYS_MODULES].sort();

  it("lists every module that is imported both ways, and nothing else", () => {
    // A new module here means a new import() of something the shell already loads statically.
    // Make it a static import when no cycle results; otherwise list it in
    // scripts/build-lazy-edges.cjs and in ARCHITECTURE.md (Both-ways imports).
    expect(bothWaysModules()).toEqual(documented);
  });

  it("keeps the lists sorted and free of duplicates", () => {
    for (const list of [lazy.LAZY_EDGE_MODULES, lazy.QUIET_BOTH_WAYS_MODULES]) {
      expect(list).toEqual([...new Set(list)].sort());
    }
    expect(new Set(documented).size).toBe(documented.length);
  });

  it("names the documented modules in ARCHITECTURE.md", () => {
    const doc = readFileSync(join(ROOT, "ARCHITECTURE.md"), "utf8");
    expect(doc).toContain("Both-ways imports");
    for (const module of documented) expect(doc).toContain(`\`${module}\``);
  });

  it("filters only the listed modules and only this warning code", () => {
    const plugin = lazy.lazyEdgeLogPlugin();
    const text = (m: string) =>
      `${m} is dynamically imported by src/a.ts but also statically imported by src/b.ts`;
    const listed = lazy.LAZY_EDGE_MODULES[0] ?? "";
    expect(plugin.onLog("warn", { code: lazy.WARNING_CODE, message: text(listed) })).toBe(false);
    expect(
      plugin.onLog("warn", { code: lazy.WARNING_CODE, message: text("src/new-thing.ts") }),
    ).toBeUndefined();
    expect(plugin.onLog("warn", { code: "OTHER_CODE", message: text(listed) })).toBeUndefined();
    expect(
      plugin.onLog("info", { code: lazy.WARNING_CODE, message: text(listed) }),
    ).toBeUndefined();
    expect(lazy.classify([listed, "src/new-thing.ts"]).unexpected).toEqual(["src/new-thing.ts"]);
  });
});
