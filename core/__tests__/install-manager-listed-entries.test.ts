/**
 * The engine's listed rows are the rows the Install Manager shows, and what "Update all" and "Install required" act on:
 * no model file (whisper weights), and one row per program however the catalog spells its name.
 */
import { describe, expect, it } from "vitest";
import { isModelFile, isModelOwned } from "@/lib/friday/catalog";
import { installer } from "@/lib/friday/installer-engine";

describe("installer.listedEntries", () => {
  const listed = installer.listedEntries();

  it("lists rows at all", () => {
    expect(listed.length).toBeGreaterThan(50);
  });

  it("holds no model, model runner or model file", () => {
    expect(listed.filter((e) => isModelFile(e)).map((e) => e.pkg)).toEqual([]);
    expect(listed.filter((e) => isModelOwned(e)).map((e) => e.pkg)).toEqual([]);
  });

  it("lists a program once, even when two rows differ only in the case of the name", () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const e of listed) {
      const key = e.pkg.toLowerCase();
      if (seen.has(key)) twice.push(`${seen.get(key)} / ${e.pkg}`);
      else seen.set(key, e.pkg);
    }
    expect(twice).toEqual([]);
    expect([...seen.keys()]).toContain("whisper.cpp");
  });
});
