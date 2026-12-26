/** What starts a workflow reaches the list every reader takes: the schedule, the trigger watch and the pages. */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { nextRunOf } from "../../src/lib/friday/self/workflow-schedule";

const require_ = createRequire(import.meta.url);
const capabilities = require_("../../electron/capabilities.cjs") as {
  listAsync: (roots: { appRoot: string; workspaceRoot: string | null }) => Promise<{
    items: { id: string; tree: string; triggers?: unknown; schedule?: string }[];
  }>;
};
const REPO = path.resolve(__dirname, "../..");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "friday-triggers-"));
afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }));

describe("the listing of a workflow with triggers", () => {
  it("keeps every trigger a shipped or an own workflow carries, never only its trigger words", async () => {
    const own = path.join(workspace, "workflows", "saved", "my-check");
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(
      path.join(own, "workflow.json"),
      JSON.stringify({
        schema: 2,
        id: "my-check",
        name: "My check",
        version: "1.0.0",
        steps: [{ id: "a", label: "Say it", kind: "notify", title: "Hi", text: "Hi" }],
        triggers: [
          { kind: "schedule", when: "daily 9am" },
          { kind: "battery", below: 20 },
        ],
      }),
    );
    const { items } = await capabilities.listAsync({ appRoot: REPO, workspaceRoot: workspace });
    const flows = items.filter((item) => item.tree === "workflows");
    const mine = flows.find((item) => item.id === "workflows/saved/my-check");
    expect(mine?.triggers).toMatchObject([
      { kind: "schedule", when: "daily 9am" },
      { kind: "battery", below: 20 },
    ]);
    const now = new Date(2027, 0, 4, 8, 0).getTime();
    expect(nextRunOf(mine as never, now)).toBe(new Date(2027, 0, 4, 9, 0).getTime());

    const shipped = fs
      .readdirSync(path.join(REPO, "workflows"), { recursive: true, encoding: "utf8" })
      .filter((file) => path.basename(file) === "workflow.json")
      .map((file) => JSON.parse(fs.readFileSync(path.join(REPO, "workflows", file), "utf8")))
      .filter((manifest) => manifest.triggers?.length);
    expect(shipped.length).toBeGreaterThan(20);
    for (const manifest of shipped) {
      const listed = flows.find((item) => item.id.endsWith(`/${manifest.id}`));
      expect(listed?.triggers, manifest.id).toHaveLength(manifest.triggers.length);
    }
  });
});
