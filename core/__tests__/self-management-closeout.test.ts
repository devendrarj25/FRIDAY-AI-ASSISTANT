/**
 * Self-Management closeout: live diagnosis, waiting approvals first,
 * restorable backups on applied runs, existing Button controls.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { approvalFirst } from "../../src/lib/friday/self/self-section";
import type { ImpactEntry } from "../../src/lib/friday/self/maintenance-bridge";
import { self } from "../../src/lib/friday/self/self-manager";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Self-Management page wiring", () => {
  const helper = read("src/lib/friday/self/self-section.ts");
  const pipeline = read("src/lib/friday/self/dev-pipeline.ts");

  // What each button does is pressed in self-page.test.ts; here: where the work goes.
  it("Diagnose goes through the doctor and the complete inspection", () => {
    expect(helper).toContain("inspectSelfComplete");
    expect(helper).toContain("doctor.scan");
  });

  it("an applied run remembers its backup, so it can be rolled back", () => {
    expect(pipeline).toContain("async rollback(");
    expect(pipeline).toContain("result.backup");
    expect(pipeline).toContain("self.rememberApplyBackup");
  });
});

describe("approvalFirst", () => {
  it("does not bury a waiting decision behind settled history", () => {
    const rows = approvalFirst([
      { stage: "completed", id: "old" },
      { stage: "waiting-approval", id: "need" },
      { stage: "failed", id: "mid" },
    ]);
    expect(rows.map((row) => row.id)).toEqual(["need", "old", "mid"]);
  });
});

describe("last apply backup", () => {
  it("stores a backup and keeps it when desktop rollback is unavailable", async () => {
    self.clearApplyBackup();
    self.rememberApplyBackup({ dir: "/tmp/friday-backup-test", entries: ["a.ts"] });
    expect(self.getSnapshot().lastApplyBackup?.dir).toBe("/tmp/friday-backup-test");
    const undone = await self.undoLastApply();
    expect(undone.ok).toBe(false);
    expect(undone.error).toMatch(/Desktop app required/i);
    expect(self.getSnapshot().lastApplyBackup?.dir).toBe("/tmp/friday-backup-test");
    self.clearApplyBackup();
    expect(self.getSnapshot().lastApplyBackup).toBeNull();
    const empty = await self.undoLastApply();
    expect(empty.ok).toBe(false);
    expect(empty.error).toMatch(/No restorable backup/i);
  });
});

describe("a change of the project", () => {
  it("is proposed once however often the same files change, and a dismissed one stays dismissed", () => {
    let tell: (entry: ImpactEntry) => void = () => undefined;
    vi.stubGlobal("window", {
      friday: {
        isDesktop: true,
        selfApply: async () => ({ ok: true }),
        selfState: async () => null,
        onSelfImpact: (fn: typeof tell) => {
          tell = fn;
          return () => undefined;
        },
      },
    });
    const off = self.subscribe(() => undefined);
    const entry = (id: string, ...files: string[]): ImpactEntry => ({
      id,
      at: 1,
      verdict: "restart",
      areas: ["config"],
      files: files.map((path) => ({ path, state: "changed" }) as ImpactEntry["files"][number]),
      dependents: [],
      dependentCount: 0,
      entryPoints: [],
      blockers: [],
      reasons: [],
      summary: id,
      state: "pending",
    });
    const mine = () =>
      self
        .getSnapshot()
        .proposals.filter((p) => p.kind === "maintenance" && p.state === "open")
        .map((p) => p.id);
    try {
      tell(entry("one", "config/a.json"));
      tell(entry("two", "config/b.json"));
      tell(entry("three", "config/a.json", "config/c.json"));
      expect(mine()).toEqual(["maintenance:three", "maintenance:two"]);
      self.dismiss("maintenance:two");
      tell(entry("four", "config/b.json", "config/a.json", "config/c.json"));
      expect(mine()).toEqual(["maintenance:four"]);
    } finally {
      off();
      vi.unstubAllGlobals();
    }
  });
});
