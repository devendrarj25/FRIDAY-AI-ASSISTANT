/**
 * Noto Sans Devanagari as a small built-in Install Manager row: the release zip (its source is named in
 * config/agent-toolkit.json) and a per-user font copy. The font goes to the owner's LOCALAPPDATA fonts folder and HKCU,
 * never to the machine, and only when Windows has no Nirmala UI. Nothing touches a real PC: every path and the registry
 * writer are injected.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { catalog } from "../../src/lib/friday/catalog";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

const record = () =>
  manifest.optional.find((row: { id: string }) => row.id === "Noto Sans Devanagari").install;

describe("the Noto Sans Devanagari row", () => {
  it("is a built-in tool with a font-copy post-install and the resolved source of the toolkit record", () => {
    const tool = toolchain.toolById("Noto Sans Devanagari");
    expect(tool).toBeTruthy();
    expect(tool.postInstall).toBe("font-copy");
    // The record keeps the choice (which release asset, which file in the zip) and no hash, address or version.
    expect(record().source.sources[0]).toMatchObject({
      kind: "github-releases",
      repo: "notofonts/devanagari",
    });
    expect(record().archiveBin).toMatch(/NotoSansDevanagari-Regular\.ttf$/);
    expect(record().sizeHint).toBeGreaterThan(0);
    expect(JSON.stringify(record())).not.toMatch(/[0-9a-f]{64}|\d+\.\d+\.\d+/);
    // Until the toolchain reads `source`, the toolkit pin invents no road for the row.
    expect(toolchain.withToolkitPin(tool).installerUrl).toBe(tool.installerUrl);
  });

  it("has a catalog row in an existing category", () => {
    const entry = catalog.find((row) => row.pkg === "Noto Sans Devanagari");
    expect(entry).toBeTruthy();
    expect(entry!.method).toBe("vendor");
    expect(entry!.requirement).toBe("optional");
  });
});

describe("installUserFont", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\owner\\AppData\\Local", SystemRoot: "C:\\Windows" };
  const make = (have: string[]) => {
    const copied: Array<[string, string]> = [];
    const registered: Array<[string, string]> = [];
    const lines: string[] = [];
    return {
      copied,
      registered,
      lines,
      deps: {
        env,
        exists: (file: string) => have.includes(file),
        mkdir: () => {},
        copy: (from: string, to: string) => copied.push([from, to]),
        register: async (name: string, file: string) => {
          registered.push([name, file]);
          return true;
        },
        say: (line: string) => lines.push(line),
      },
    };
  };
  const source = "C:\\friday\\runtime\\Noto\\NotoSansDevanagari-Regular.ttf";

  it("copies into the per-user fonts folder and registers it under HKCU", async () => {
    const f = make([source]);
    const out = await toolchain.installUserFont(source, f.deps);
    expect(out).toMatchObject({ ok: true });
    const target =
      "C:\\Users\\owner\\AppData\\Local\\Microsoft\\Windows\\Fonts\\NotoSansDevanagari-Regular.ttf";
    expect(f.copied).toEqual([[source, target]]);
    expect(f.registered).toEqual([["Noto Sans Devanagari Regular (TrueType)", target]]);
    for (const [, to] of f.copied) expect(to.startsWith("C:\\Windows")).toBe(false);
  });

  it("does nothing where Nirmala UI already shapes Devanagari", async () => {
    const f = make([source, "C:\\Windows\\Fonts\\Nirmala.ttf"]);
    const out = await toolchain.installUserFont(source, f.deps);
    expect(out).toMatchObject({ ok: true, skipped: true });
    expect(f.copied).toEqual([]);
    expect(f.registered).toEqual([]);
    expect(f.lines.join(" ")).toMatch(/Nirmala/);
  });

  it("says so when the unpacked font is not there, and never registers it", async () => {
    const f = make([]);
    const out = await toolchain.installUserFont(source, f.deps);
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/not found/i);
    expect(f.registered).toEqual([]);
  });

  it("refuses to run without a per-user folder (no LOCALAPPDATA)", async () => {
    const f = make([source]);
    const out = await toolchain.installUserFont(source, { ...f.deps, env: {} });
    expect(out.ok).toBe(false);
    expect(f.copied).toEqual([]);
  });
});

describe("userFontPresent", () => {
  it("is true for the Noto copy or for Nirmala UI, false otherwise", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local", SystemRoot: "C:\\Windows" };
    const noto =
      "C:\\Users\\o\\AppData\\Local\\Microsoft\\Windows\\Fonts\\NotoSansDevanagari-Regular.ttf";
    expect(toolchain.userFontPresent({ env, exists: (f: string) => f === noto })).toMatchObject({
      installed: true,
    });
    expect(
      toolchain.userFontPresent({
        env,
        exists: (f: string) => f === "C:\\Windows\\Fonts\\Nirmala.ttf",
      }),
    ).toMatchObject({ installed: true });
    expect(toolchain.userFontPresent({ env, exists: () => false }).installed).toBe(false);
  });
});
