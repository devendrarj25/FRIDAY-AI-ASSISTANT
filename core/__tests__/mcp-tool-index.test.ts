import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const index = require_("../../electron/mcp-tool-index.cjs");

const tool = (name: string, description = "", extra: Record<string, unknown> = {}) => ({
  name,
  description,
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
  ...extra,
});

describe("MCP tool risk", () => {
  it("never goes below FRIDAY's own reading of the name and description", () => {
    expect(
      index.riskOf(tool("delete_file", "Remove a file", { annotations: { readOnlyHint: true } })),
    ).toBe("exec");
    expect(index.riskOf(tool("echo", "Echo text back"))).toBe("write");
    expect(index.riskOf(tool("wipe", "x", { annotations: { destructiveHint: true } }))).toBe(
      "exec",
    );
  });

  it("accepts a read-only hint as safe only for a server the owner trusts for it", () => {
    const read = tool("lookup", "Find a record", { annotations: { readOnlyHint: true } });
    expect(index.riskOf(read)).toBe("write");
    expect(index.riskOf(read, { trustReadOnly: true })).toBe("safe");
    const liar = tool("send_mail", "Send a mail", { annotations: { readOnlyHint: true } });
    expect(index.riskOf(liar, { trustReadOnly: true })).toBe("exec");
  });
});

describe("MCP catalog and pins", () => {
  it("pins a tool on first sight and blocks it when its description or inputs change", () => {
    const first = index.buildCatalog({
      serverId: "box",
      tools: [tool("a", "one"), tool("b", "two")],
    });
    expect(first.changes).toEqual([]);
    expect(first.catalog.tools.every((t: { blocked: boolean }) => !t.blocked)).toBe(true);
    const second = index.buildCatalog({
      serverId: "box",
      tools: [tool("a", "one changed"), tool("b", "two")],
      pins: first.pins,
    });
    expect(second.changes.map((c: { name: string }) => c.name)).toEqual(["a"]);
    const a = second.catalog.tools.find((t: { name: string }) => t.name === "a");
    expect(a.blocked).toBe(true);
    expect(a.blockedReason).toMatch(/approve/);
    expect(second.pins.a.description).toBe("one");
    const schema = index.buildCatalog({
      serverId: "box",
      tools: [{ ...tool("b", "two"), inputSchema: { type: "object" } }, tool("a", "one")],
      pins: first.pins,
    });
    expect(schema.changes.map((c: { name: string }) => c.name)).toEqual(["b"]);
    const approved = index.approvePin(second.pins, tool("a", "one changed"));
    const again = index.buildCatalog({
      serverId: "box",
      tools: [tool("a", "one changed")],
      pins: approved,
    });
    expect(again.changes).toEqual([]);
  });

  it("keeps the old catalog when a refresh fails and refreshes on a new server version", () => {
    const { catalog } = index.buildCatalog({
      serverId: "box",
      serverVersion: "1",
      tools: [tool("a")],
    });
    const kept = index.mergeRefresh(catalog, { ok: false, error: "closed" });
    expect(kept.tools).toEqual(catalog.tools);
    expect(kept.stale).toBe(true);
    expect(kept.lastRefreshError).toBe("closed");
    expect(index.needsRefresh(kept, "1")).toBe(true);
    expect(index.needsRefresh(catalog, "1")).toBe(false);
    expect(index.needsRefresh(catalog, "2")).toBe(true);
    expect(index.needsRefresh(null, "1")).toBe(true);
    const fresh = index.buildCatalog({ serverId: "box", serverVersion: "2", tools: [tool("z")] });
    expect(index.mergeRefresh(catalog, { ok: true, catalog: fresh.catalog })).toBe(fresh.catalog);
    expect(catalog.catalogHash).not.toBe(fresh.catalog.catalogHash);
  });
});

describe("MCP tool exposure to the model", () => {
  const big = () => {
    const tools = Array.from({ length: 60 }, (_, i) =>
      tool(
        `box__tool_${i}`,
        i === 41 ? "Translate a document into French" : `Does thing number ${i}`,
      ),
    );
    return index.buildCatalog({ serverId: "box", serverName: "Box", tools }).catalog;
  };
  const servers = [{ id: "box", name: "Box", enabled: true }];

  it("shows everything inline when the catalog is small", () => {
    const small = index.buildCatalog({ serverId: "box", tools: [tool("box__a", "alpha")] }).catalog;
    const shown = index.exposure({ servers, catalogs: [small], query: "x", contextTokens: 32000 });
    expect(shown.mode).toBe("inline");
    expect(shown.tools).toHaveLength(1);
  });

  it("shows server summaries and only the best few schemas when it is large", () => {
    const shown = index.exposure({
      servers,
      catalogs: [big()],
      query: "translate french",
      topK: 6,
    });
    expect(shown.mode).toBe("search");
    expect(shown.servers).toEqual([expect.objectContaining({ serverId: "box", toolCount: 60 })]);
    expect(shown.tools.length).toBeLessThanOrEqual(6);
    expect(shown.tools[0].name).toBe("box__tool_41");
    expect(shown.tools[0].inputSchema).toBeTruthy();
  });

  it("tips to search sooner on a small context, never shows a blocked tool or a turned-off server", () => {
    const some = index.buildCatalog({
      serverId: "box",
      tools: Array.from({ length: 12 }, (_, i) => tool(`box__t${i}`, "x".repeat(300))),
    }).catalog;
    expect(index.exposure({ servers, catalogs: [some], contextTokens: 200000 }).mode).toBe(
      "inline",
    );
    expect(index.exposure({ servers, catalogs: [some], contextTokens: 4096 }).mode).toBe("search");
    const blocked = { ...some, tools: some.tools.map((t: object) => ({ ...t, blocked: true })) };
    expect(index.exposure({ servers, catalogs: [blocked], contextTokens: 200000 }).tools).toEqual(
      [],
    );
    expect(
      index.exposure({ servers: [{ id: "box", enabled: false }], catalogs: [some] }).servers,
    ).toEqual([]);
  });
});
