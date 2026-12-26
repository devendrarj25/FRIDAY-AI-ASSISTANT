/**
 * Tools page: zip/folder/git clone, forge, and test use the tools-only path.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { KIT_PARTS, TOOLS_PARTS, toolsPageSource } from "./helpers/tools-page-source";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("Tools page customization", () => {
  // The page is its route, its own files and the shared kit; what it contains is pinned, not which file holds it.
  const source = toolsPageSource();
  const parts = [TOOLS_PARTS, KIT_PARTS].flatMap((folder) =>
    fs
      .readdirSync(path.join(process.cwd(), folder))
      .map((name) => `${folder.replaceAll("\\", "/")}/${name}`),
  );

  it("keeps capability toggle and marketplace import", () => {
    expect(source).toContain("useCapabilities(kind)");
    expect(source).toMatch(/CapabilityConfig<ToolRuntimes> = \{\s*kind: "tools",/);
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
    expect(source).toContain("Create {words.one}");
    expect(source).toContain("Test selected");
    // One way in per kind: a tool zip never goes through the skill reader.
    expect(source).toMatch(
      /tools: \{ zip: installToolZip, folder: installToolFolder, git: installToolGit \}/,
    );
  });

  it("keeps the git row, the runtime buttons and the forge wording", () => {
    for (const pinned of [
      "Clone repo",
      "Zip",
      "Folder",
      "Check for updates",
      "Reinstall",
      "Describe a new ${words.one} FRIDAY should write…",
      "https://github.com/owner/tools-repo",
      'aria-label="Git repository URL"',
      "busyIds",
    ]) {
      expect(source, pinned).toContain(pinned);
    }
    expect(source).toMatch(
      /rt\.installed \? \(rt\.outdated \? "Update" : "Reinstall"\) : "Install"/,
    );
    expect(source).toMatch(/<ErrorState[\s\S]{0,260}onRetry=\{/);
  });

  it("is built from the shared Skills-style parts, with bulk switches behind a confirmation", () => {
    for (const pinned of [
      "HudPanel",
      "SectionTabs",
      "SheetContent",
      "FilterTabs",
      "DataTable",
      "StatusPill",
      "LoadingState",
      "EmptyState",
      "ConfirmDialog",
      "setCapabilitiesEnabled",
      "BulkBar",
      "DetailsSheet",
      "CustomToolDialog",
      "useDeferredValue",
      'id="tool-test-input"',
    ]) {
      expect(source, pinned).toContain(pinned);
    }
    // The old shapes are gone: no Panel alias, no shadcn Switch, no sample rows.
    expect(source).not.toMatch(/\bPanel\b[^-]*from "@\/components\/friday\/AppShell"/);
    for (const file of ["src/routes/tools.tsx", ...parts])
      if (!file.endsWith("ToolkitSettingsFields.tsx"))
        expect(read(file), file).not.toContain("@/components/ui/switch");
    expect(source).not.toContain("@/lib/friday/mock");
  });

  it("never tests a tool nobody picked, and never forges from an empty goal", () => {
    expect(source).toMatch(/disabled=\{[^}]*!testRow[^}]*\}[\s\S]{0,400}Test selected/);
    expect(source).toMatch(
      /disabled=\{[^}]*!forgeGoal\.trim\(\)[^}]*\}[\s\S]{0,400}Create \{words\.one\}/,
    );
    expect(source).not.toMatch(/\?\? tools\.find\(\(tool\) => tool\.id\)/);
  });

  it("checks what the installer queue answers before it says anything", () => {
    expect(source).toMatch(/const job = installer\.enqueue\(/);
    expect(source).toMatch(/if \(!job\)[\s\S]{0,120}Unknown package/);
    expect(source).toContain("Waiting for your OK in Install Manager");
  });

  it("offers Remove on installed rows only, through the owner's approval", () => {
    expect(source).toMatch(/t\.origin === "workspace" \? \([\s\S]{0,900}lifecycle\.remove\(t\)/);
    expect(source).toMatch(
      /const remove = \(t: CapabilityView\) => \{\s*if \(t\.origin !== "workspace"\) return;/,
    );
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

  it("adds the round 2 controls from the same shared parts, each wired to a real handler", () => {
    for (const pinned of [
      'setup: "Needs setup"',
      'pinned: "Pinned"',
      "`${STATUS_LABEL[key]} (${",
      'label: "Runs today"',
      "Most used",
      "Recently used",
      "<RunsPanel",
      "<JobsPanel",
      "<ToolSettingsTransfer",
      'aria-keyshortcuts="/ Escape"',
      "Turn on all safe waits until they arrive",
      "onInstall={page.install}",
      "page.openInstallManager(m.catalogId)",
      "page.askFriday(row)",
    ]) {
      expect(source, pinned).toContain(pinned);
    }
    // Install asks first, then queues with the owner's OK, and checks what the queue answers.
    expect(source).toMatch(
      /title: `Install \$\{m\.name\}\?`[\s\S]{0,600}installer\.enqueue\(installPkgOf\(m\.catalogId\), "install", \{ consent: true \}\)[\s\S]{0,170}if \(!job\)[\s\S]{0,80}Unknown package/,
    );
    expect(source).toContain("navigate(catalogId ? installManagerLink(catalogId)");
    // Health follows main's broadcast, and Refresh checks every program again.
    expect(source).toContain("capabilityBridge()?.onToolHealthChanged?.(() => void loadHealth())");
    expect(source).toContain("await Promise.all([refresh(), live.loadHealth(true)]);");
    expect(source).toMatch(
      /if \(list\.ok\) toast\.success\(`\$\{words\.One\} list refreshed\.`\);/,
    );
    expect(source).toMatch(
      /navigate\(\{ to: "\/", search: \{ draft \} \}\)[\s\S]{0,120}askWords\(askPrompt\(t, a\)\)/,
    );
    // Clear history waits for a yes; one keydown listener, never while typing.
    expect(source).toMatch(/title: `Clear the [^`]*run history\?`[\s\S]{0,500}destructive: true/);
    expect(source.match(/addEventListener\("keydown"/g)).toHaveLength(1);
    expect(source).toContain("if (typing(event.target)) return;");
    // No timer of its own: the clock is the shared one, jobs follow their broadcast.
    expect(source).not.toMatch(/setInterval\(/);
  });

  it("keeps new panels honest: their own empty states, the jobs broadcast, and the one enable store", () => {
    const runs = read("src/components/friday/capability/RunsPanel.tsx");
    const jobs = read("src/components/friday/capability/JobsPanel.tsx");
    const transfer = read("src/components/friday/tools/ToolSettingsTransfer.tsx");
    const details = [
      read("src/components/friday/capability/CapabilityDetails.tsx"),
      read("src/components/friday/tools/ToolActionsTable.tsx"),
      read("src/components/friday/tools/ToolRiskCell.tsx"),
    ].join("\n");
    const bulk = read("src/components/friday/capability/BulkBar.tsx");
    expect(runs).toContain('"No runs yet"');
    expect(runs).toContain("the newest ${RECENT_RUNS} · inputs are not kept");
    expect(runs).toMatch(/<ErrorState[\s\S]{0,120}onRetry=\{onRetry\}/);
    expect(runs).toContain("Run again");
    expect(jobs).toContain("onToolJobsChanged");
    expect(jobs).toContain("stopToolJob");
    expect(jobs).not.toMatch(/setInterval\(/);
    expect(transfer).toContain("setCapabilitiesEnabled(plan.changes)");
    expect(transfer).toContain("setToolPolicy");
    expect(transfer).toContain('confirmLabel: "Import"');
    expect(details).toContain("Ask FRIDAY");
    expect(details).toContain("Open Install Manager");
    expect(details).toContain('"Reading kernel tiers…"');
    // A permission is shown only once it was read, and a tool's own runs say when they could not be.
    expect(details).toContain("disabled={!policy || policyBusy !== null || busy}");
    expect(read("src/components/friday/capability/RunsList.tsx")).toMatch(
      /<ErrorState[\s\S]{0,160}onRetry=/,
    );
    expect(details).toMatch(/disabled=\{[^}]*a\.risk !== "safe"[^}]*\}[\s\S]{0,800}Try/);
    expect(bulk).toMatch(/disabled=\{off \|\| Boolean\(action\.waits\)/);
    // Pins live in preferences, not in a second enable store.
    expect(source).toContain('pinnedField: "toolsPinned"');
    expect(source).toMatch(/preferences\.setField\(\s*config\.pinnedField,/);
    // (tool-model.ts only names the store's file in its header.)
    for (const file of [
      "src/routes/tools.tsx",
      ...parts.filter((f) => !f.endsWith("tool-model.ts")),
    ])
      expect(read(file), file).not.toMatch(/capabilities\.json|localStorage/);
  });

  it("says the real sandbox outcome for every way in, and passes the page's tree along", () => {
    const market = read("src/components/friday/CapabilityMarket.tsx");
    const importer = read("src/components/friday/CapabilityImport.tsx");
    for (const file of [market, importer]) expect(file).toContain("reportVerification(");
    expect(market).toContain("installFromFile(tree)");
    expect(market).toContain("installFromUrl(url.trim(), tree)");
    expect(market).not.toMatch(/finish\((?:"Pack|`\$\{pack\.name\} installed)/);
  });

  it("names every filter row, and reaches the page's sections and tools by link", () => {
    for (const label of [
      'label="Status"',
      'label="Category"',
      'label: "Source"',
      'label: "Risk"',
      'label: "Sort"',
    ])
      expect(source).toContain(label);
    expect(source).toContain("validateSearch");
    expect(read("src/components/friday/settings/PermissionSettings.tsx")).toContain("toolLink(");
  });
});
