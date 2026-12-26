import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ESSENTIAL_SLUGS, essentialPacks, isEssential } from "@/lib/friday/capability-seed";
import { MARKET_PACKS, capabilityId, installPack } from "@/lib/friday/marketplace";

const ROOT = path.resolve(__dirname, "../..");

describe("preinstalled capability pack", () => {
  it("references only packs that exist in the canonical catalog", () => {
    const known = new Set(MARKET_PACKS.map((p) => `${p.tree}:${p.slug}`));
    const missing: string[] = [];
    for (const [tree, slugs] of Object.entries(ESSENTIAL_SLUGS)) {
      for (const slug of slugs) if (!known.has(`${tree}:${slug}`)) missing.push(`${tree}:${slug}`);
    }
    expect(missing).toEqual([]);
  });

  it("resolves every essential slug to exactly one pack", () => {
    const total = Object.values(ESSENTIAL_SLUGS).reduce((n, list) => n + list.length, 0);
    expect(essentialPacks()).toHaveLength(total);
    expect(essentialPacks().every(isEssential)).toBe(true);
  });

  it("never auto-installs an exec-risk capability", () => {
    expect(essentialPacks().filter((p) => p.risk === "exec")).toEqual([]);
  });

  it("covers every capability tree with unique ids", () => {
    const trees = new Set(essentialPacks().map((p) => p.tree));
    expect([...trees]).toEqual(["modules"]);
    // Agents ship built in: a new PC lists none as added by the owner, and the two that were seeded stay on offer.
    expect(ESSENTIAL_SLUGS.agents).toEqual([]);
    for (const slug of ["monitor-agent", "learning-agent"])
      expect(MARKET_PACKS.some((p) => p.tree === "agents" && p.slug === slug)).toBe(true);
    // What the eighteen seeded skills did is in the shipped skills and toolkits; each is still found in the marketplace.
    expect(ESSENTIAL_SLUGS.skills).toEqual([]);
    for (const slug of ["text.summarise", "csv.parse", "web.rss", "files.tree", "memory.digest"])
      expect(
        MARKET_PACKS.find((p) => p.tree === "skills" && p.slug === slug)?.builtin,
        slug,
      ).toBeTruthy();
    // The everyday plugins ship built in, and each catalogue entry either is one of the toolkits or brings real code.
    expect(ESSENTIAL_SLUGS.plugins).toEqual([]);
    for (const pack of MARKET_PACKS.filter((p) => p.tree === "plugins"))
      expect(Boolean(pack.builtin) !== Boolean(pack.code), pack.slug).toBe(true);
    // Tools ship built in as toolkits with their safe actions on, so the starter kit seeds none, and every
    // catalogue tool entry is one of those toolkits (installing it writes nothing).
    expect(ESSENTIAL_SLUGS.tools).toEqual([]);
    const toolkits = new Set(
      fs
        .readdirSync(path.join(ROOT, "tools"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) =>
          fs
            .readdirSync(path.join(ROOT, "tools", entry.name), { withFileTypes: true })
            .filter((child) =>
              fs.existsSync(path.join(ROOT, "tools", entry.name, child.name, "tool.json")),
            )
            .map((child) => `tools/${entry.name}/${child.name}`),
        ),
    );
    expect(toolkits.size).toBeGreaterThanOrEqual(20);
    const toolPacks = MARKET_PACKS.filter((p) => p.tree === "tools");
    expect(toolPacks.length).toBeGreaterThan(5);
    for (const pack of toolPacks) {
      const [toolkit, action] = String(pack.builtin || "").split("#");
      expect(toolkits.has(toolkit!), pack.slug).toBe(true);
      if (action) {
        const manifest = JSON.parse(
          fs.readFileSync(path.join(ROOT, toolkit!, "tool.json"), "utf8"),
        );
        expect(manifest.actions[action], `${pack.slug} -> ${pack.builtin}`).toBeDefined();
      }
    }
    // Workflows ship built in too, all switched off: a new PC never starts one by itself.
    expect(ESSENTIAL_SLUGS.workflows).toEqual([]);
    const ids = essentialPacks().map(capabilityId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps catalog slugs unique per tree", () => {
    const ids = MARKET_PACKS.map((p) => `${p.tree}:${p.slug}`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("installs a built-in tool entry without writing anything", async () => {
    const pack = MARKET_PACKS.find((p) => p.tree === "tools" && p.slug === "fs-search")!;
    expect(await installPack(pack)).toEqual({
      ok: true,
      builtin: "tools/filesystem/files#search",
      id: "tools/filesystem/files#search",
    });
  });
});
