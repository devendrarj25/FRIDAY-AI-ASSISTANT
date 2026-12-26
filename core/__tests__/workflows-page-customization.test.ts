/**
 * What the Workflows page is made of: the shared capability page with the parts only workflows have, no made-up run, no
 * question of the browser's own, and no name or count of a shipped workflow in the code. What its buttons do is in
 * workflows-page.test.ts.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");
const DIR = "src/components/friday/workflows";
const parts = fs.readdirSync(path.join(process.cwd(), DIR)).map((name) => read(`${DIR}/${name}`));

describe("Workflows page parts", () => {
  const route = read("src/routes/workflows.tsx");
  const config = read(`${DIR}/workflows-config.tsx`);
  const all = [route, ...parts].join("\n");

  it("is the shared page: market, import, forge, switches, versions and removal come from the kit", () => {
    expect(route).toContain("<CapabilityPage config={workflowsConfig} />");
    expect(config).toContain('kind: "workflows"');
    expect(route.split("\n").length).toBeLessThan(60);
  });

  it("has no made-up run and no question of the browser's own", () => {
    expect(all).not.toMatch(/ops\.(runWorkflow|addWorkflow)|useOps/);
    expect(all).not.toMatch(/window\.(prompt|confirm|alert)/);
    expect(all).not.toMatch(/\b(?:text|bg|border)-(?:emerald|amber|rose|red|green)-\d/);
  });

  it("names no shipped workflow", () => {
    const root = path.join(process.cwd(), "workflows/saved");
    for (const slug of fs.readdirSync(root)) expect(all).not.toContain(`workflows/saved/${slug}"`);
  });

  it("filters by how a workflow starts and how long it is", () => {
    expect(config).toContain('key: "starts"');
    expect(config).toContain('key: "length"');
  });
});
