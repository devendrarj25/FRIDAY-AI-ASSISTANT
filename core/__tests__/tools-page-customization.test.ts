/**
 * Tools page: zip/folder/git clone, forge, and test use the tools-only path.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Tools page customization", () => {
  const source = read("src/routes/tools.tsx");

  it("keeps capability toggle and marketplace import", () => {
    expect(source).toContain('useCapabilities("tools")');
    expect(source).toContain("CapabilityMarket");
    expect(source).toContain("CapabilityImport");
  });

  it("imports tools from zip, folder, and git clone, and forges on this page", () => {
    expect(source).toContain("installToolZip");
    expect(source).toContain("installToolFolder");
    expect(source).toContain("installToolGit");
    expect(source).toContain("Git clone");
    expect(source).toContain("forgeTool");
    expect(source).toContain("invokeToolPack");
    expect(source).toContain("Create tool");
    expect(source).toContain("Test selected");
    expect(source).not.toContain("installSkillZip");
  });

  it("keeps the git row, the runtime buttons and the forge wording", () => {
    for (const pinned of [
      "Clone repo",
      "Zip",
      "Folder",
      "Check for updates",
      '"Install"',
      '"Update"',
      '"Reinstall"',
      "Describe a new tool FRIDAY should write…",
      "https://github.com/owner/tools-repo",
      'aria-label="Git repository URL"',
      "busyId",
    ]) {
      expect(source, pinned).toContain(pinned);
    }
    expect(source).toMatch(/<ErrorState[\s\S]{0,260}onRetry=\{/);
  });

  it("is built from the shared Skills-style parts, with bulk switches behind a confirmation", () => {
    for (const pinned of [
      "HudPanel",
      "StatTile",
      "FilterTabs",
      "DataTable",
      "StatusPill",
      "LoadingState",
      "EmptyState",
      "ConfirmDialog",
      "setCapabilitiesEnabled",
      "ToolBulkBar",
      "ToolDetails",
      "CustomToolDialog",
      "useDeferredValue",
      'id="tool-test-input"',
    ]) {
      expect(source, pinned).toContain(pinned);
    }
    // The old shapes are gone: no Panel alias, no shadcn Switch, no sample rows.
    expect(source).not.toMatch(/\bPanel\b[^-]*from "@\/components\/friday\/AppShell"/);
    expect(source).not.toContain("@/components/ui/switch");
    expect(source).not.toContain("@/lib/friday/mock");
  });

  it("never tests a tool nobody picked, and never forges from an empty goal", () => {
    expect(source).toMatch(/disabled=\{[^}]*!testRow[^}]*\}[\s\S]{0,400}Test selected/);
    expect(source).toMatch(/disabled=\{[^}]*!forgeGoal\.trim\(\)[^}]*\}[\s\S]{0,400}Create tool/);
    expect(source).not.toMatch(/\?\? tools\.find\(\(tool\) => tool\.id\)/);
  });

  it("checks what the installer queue answers before it says anything", () => {
    expect(source).toMatch(/const job = installer\.enqueue\(/);
    expect(source).toMatch(/if \(!job\)[\s\S]{0,120}Unknown package/);
    expect(source).toContain("Waiting for your OK in Install Manager");
  });

  it("offers Remove on installed rows only, through the owner's approval", () => {
    expect(source).toMatch(/t\.origin === "workspace" \? \([\s\S]{0,800}onRemove\(t\)/);
    expect(source).toMatch(/governance\.submit\(\{[\s\S]{0,80}kind: "install"/);
  });

  it("turns a marketplace built-in on through the listed toolkit's own plan", () => {
    const market = read("src/components/friday/CapabilityMarket.tsx");
    expect(source).toMatch(/<CapabilityMarket[\s\S]{0,200}toolkits=\{toolkits\}/);
    expect(market).toContain("builtinPlan(target, toolkits)");
    expect(market).toMatch(/setCapabilitiesEnabled\(changes\)/);
    // Without the list, only a single safe action goes on unconfirmed; a whole toolkit always asks first.
    expect(market).toMatch(/pack\.risk === "safe" && target\.includes\("#"\)/);
  });
});
