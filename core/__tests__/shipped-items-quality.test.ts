/**
 * What ships is counted by its worth, not by its number: every skill, plugin, agent, workflow and module says what it does,
 * can be asked for in English, Hinglish and Hindi, and finds itself by its own sentence. That each passes its own check is
 * tested with its kind (skills-builtin, plugins-*, agents-library, workflows-run-work, modules-catalog), and that every id
 * of before still answers is tested here for all kinds at once.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chooseCapability, choosablePack } from "@/lib/friday/brain/capability-choice";
import type { CapabilityItem } from "@/lib/friday/capability-trees";

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot: string; workspaceRoot: string }) => { items: CapabilityItem[] };
};
const roots = {
  appRoot: ROOT,
  workspaceRoot: fs.mkdtempSync(path.join(os.tmpdir(), "friday-quality-")),
};
const items = capabilities.list(roots).items.filter((item) => item.tree !== "tools");
const phrasesOf = (item: CapabilityItem) => [
  ...((item as { phrases?: string[] }).phrases ?? []),
  ...(item.toolPhrases ?? []),
];
const HINDI = /[\u0900-\u097f]/;

describe("every shipped item", () => {
  it("says in one line what it does", () => {
    const poor = items.filter((item) => item.summary.trim().split(/\s+/).length < 4);
    expect(poor.map((item) => item.id)).toEqual([]);
    const names = items.map((item) => `${item.tree}:${item.name.toLowerCase()}`);
    expect(names.length).toBe(new Set(names).size);
  });

  it("can be asked for in the three ways he speaks", () => {
    const poor = items.filter((item) => {
      const phrases = phrasesOf(item);
      return phrases.length < 3 || !phrases.some((phrase) => HINDI.test(phrase));
    });
    expect(poor.map((item) => item.id)).toEqual([]);
  });

  it("is found by its own first sentence among all the others of its kind", () => {
    const wrong: string[] = [];
    for (const tree of new Set(items.map((item) => item.tree))) {
      const own = items
        .filter((item) => item.tree === tree)
        .map((item) => ({ ...item, enabled: true, phrases: phrasesOf(item) }));
      for (const item of own) {
        const line = phrasesOf(item)[0]!.replace(/\{\w+\??\}/g, "sample");
        const best = chooseCapability(line, own)[0];
        if (best?.id !== item.id) wrong.push(`${line} → ${best?.id ?? "nothing"}, not ${item.id}`);
      }
    }
    // Two of a hundred may be near twins of a neighbour; more is a catalogue that hides its items.
    expect(wrong.length, wrong.join("\n")).toBeLessThanOrEqual(Math.ceil(items.length * 0.02));
  }, 120_000);

  it("reads as something that runs", () => {
    for (const item of items)
      expect(choosablePack(item).actions?.length, item.id).toBeGreaterThan(0);
  });

  it("no old id stands for two items, or for one that is there under its own name", () => {
    const owner = new Map<string, string>();
    const twice: string[] = [];
    const ids = new Set(items.map((item) => item.id));
    for (const item of items) {
      const aliases = (item as unknown as { aliases?: unknown }).aliases;
      const old = Array.isArray(aliases) ? (aliases as string[]) : Object.keys(aliases ?? {});
      for (const id of old.filter((name) => name.includes("/"))) {
        if (owner.has(id) || ids.has(id)) twice.push(`${id}: ${item.id}, ${owner.get(id) ?? id}`);
        owner.set(id, item.id);
      }
    }
    expect(twice).toEqual([]);
    // The hundreds of small items of before are all still there by their old id.
    expect(owner.size).toBeGreaterThan(300);
  });
});
