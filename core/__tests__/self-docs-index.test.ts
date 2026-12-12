import { describe, expect, it } from "vitest";
import {
  SELF_DOC_CAP,
  indexDocLines,
  parseDocRegistry,
  parseRepoMap,
  rankDocs,
  searchSelfDocs,
  type SelfDeps,
} from "../../src/lib/friday/brain/self-model";

const README = [
  "| Document | Answers | For |",
  "| --- | --- | --- |",
  "| [README.md](../README.md) | What FRIDAY is | everyone |",
  "| [docs/FRIDAY_MCP.md](FRIDAY_MCP.md) | MCP server and client | dev |",
  "| [docs/research/X.md](research/X.md) | Research on brains | dev |",
  "| [docs/FRIDAY_MCP.md](FRIDAY_MCP.md) | duplicate row | dev |",
  "| [outside](../../etc/passwd.md) | escape attempt | dev |",
].join("\n");

describe("her own documents as read-only knowledge", () => {
  it("lists only registered documents, once each, inside the repository", () => {
    const docs = parseDocRegistry(README);
    expect(docs.map((d) => d.path)).toEqual([
      "README.md",
      "docs/FRIDAY_MCP.md",
      "docs/research/X.md",
    ]);
  });

  it("indexes headings and table rows with line numbers, scrubbed and capped", () => {
    const mail = ["a", "b.example"].join("@");
    const text = [
      "# Title",
      "plain prose is not indexed",
      "| a | " + mail + " |",
      "| --- | --- |",
      "## Part",
    ].join("\n");
    const rows = indexDocLines("docs/X.md", text);
    expect(rows.map((r) => r.line)).toEqual([1, 3, 5]);
    expect(rows[1]?.text).not.toContain(mail);
    const huge = `# Head\n${"x".repeat(SELF_DOC_CAP)}\n# Past the cap`;
    expect(indexDocLines("docs/X.md", huge).map((r) => r.text)).toEqual(["# Head"]);
  });

  it("ranks documents by their own answers text", () => {
    const docs = parseDocRegistry(README);
    expect(rankDocs(docs, "how does the mcp server work")[0]?.path).toBe("docs/FRIDAY_MCP.md");
    expect(rankDocs(docs, "zzzz")).toEqual([]);
  });

  it("reads the repo map table of the rulebook and stops at the next heading", () => {
    const map = parseRepoMap(
      "## Repo map\n| Path | Owns |\n| --- | --- |\n| `core/` | tests |\n## Commands\n| x | y |",
    );
    expect(map).toEqual([{ path: "core/", owns: "tests" }]);
  });

  it("never reads a path that is not registered, and reports an unreadable one", async () => {
    const read: string[] = [];
    const deps: SelfDeps = {
      now: () => 1,
      search: async () => ({ ok: true, matches: [] }),
      read: async (path) => {
        read.push(path);
        if (path === "docs/README.md") return { ok: true, text: README, modifiedAt: 1 };
        if (path === "docs/FRIDAY_MCP.md") return { ok: false, error: "gone" };
        return { ok: true, text: "# x", modifiedAt: 1 };
      },
    };
    const got = await searchSelfDocs("mcp server", deps);
    expect(got.unread).toContain("docs/FRIDAY_MCP.md");
    expect(
      read.every((p) =>
        [
          "docs/README.md",
          "FRIDAY_STATE.md",
          "ARCHITECTURE.md",
          "docs/FRIDAY_MCP.md",
          "README.md",
          "docs/research/X.md",
        ].includes(p),
      ),
    ).toBe(true);
    expect(read).not.toContain("AGENTS.md");
  });
});
