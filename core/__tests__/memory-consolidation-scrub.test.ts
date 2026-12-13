/**
 * Forgetting reaches the tidy-up files: the "before" copy of a forgotten row leaves the run record (the rest of the
 * record stays usable for an undo) and its title leaves the day summary.
 */
import { describe, expect, it } from "vitest";

import {
  scrubConsolidationFiles,
  type ConsolidationFiles,
} from "../../src/lib/friday/self/memory-consolidator";

function fakeFiles() {
  const held = new Map<string, unknown>();
  const key = (kind: string, name: string) => `${kind}/${name}`;
  const files: ConsolidationFiles = {
    write: async (kind, name, body) => {
      held.set(key(kind, name), JSON.parse(JSON.stringify(body)));
      return true;
    },
    read: async (kind, name) => held.get(key(kind, name)) ?? null,
    list: async (kind) =>
      [...held.keys()].filter((k) => k.startsWith(`${kind}/`)).map((k) => k.slice(kind.length + 1)),
  };
  return { files, held };
}

const row = (id: string, text: string) => ({ id, text, title: `t-${id}`, tier: "episodic" });

describe("scrubConsolidationFiles", () => {
  it("drops the forgotten row from a run record and its title from a summary", async () => {
    const { files, held } = fakeFiles();
    await files.write("consolidations", "cons-1", {
      version: 1,
      runId: "cons-1",
      rows: [
        row("a", "the owner keeps a blue folder of receipts"),
        row("b", "an unrelated kept note about tea"),
      ],
    });
    await files.write("summaries", "2026-12-01", {
      date: "2026-12-01",
      runs: [
        {
          learned: { promoted: 0, beliefs: 0, titles: ["t-a", "t-b"] },
          changed: { merged: 0, kept: 0, titles: [] },
          dropped: { demoted: 0, expired: 0, titles: ["t-a"] },
        },
      ],
    });
    const out = await scrubConsolidationFiles(
      { ids: ["a"], texts: ["the owner keeps a blue folder of receipts"], titles: ["t-a"] },
      files,
    );
    expect(out.dropped).toBe(3);
    const text = JSON.stringify([...held.values()]);
    expect(text).not.toContain("blue folder");
    expect(text).not.toContain("t-a");
    expect(text).toContain("unrelated kept note");
    expect(text).toContain("t-b");
  });
});
