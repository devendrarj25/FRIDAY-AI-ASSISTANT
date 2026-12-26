/**
 * Startup chrome: no model-connect gate, one persistent sidebar.
 *
 * The owner-facing "Setting FRIDAY up" screen used to replace the workspace
 * until first-run.json was completed. That gate is gone. Folder pick
 * (WorkspaceSetup) stays. Nested AppShell must not remount the sidebar.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("startup does not force the first-run model-connect screen", () => {
  it("AppShell no longer returns FirstRunSetup as a launch gate", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).not.toContain("FirstRunSetup");
    expect(shell).not.toContain("needsFirstRun");
    expect(shell).not.toContain("firstRunState");
    expect(shell).toContain("WorkspaceSetup");
    // A dialog behind a button on the Models page, never a screen in front of the app.
    expect(read("src/components/friday/FirstRunSetup.tsx")).toContain(
      "<DialogTitle>Set FRIDAY up</DialogTitle>",
    );
    expect(read("src/components/friday/models/blocks/GetStarted.tsx")).toContain(
      "<FirstRunSetupButton />",
    );
    expect(read("src/lib/friday/first-run.ts")).toContain("runFirstRunBootstrap");
  });

  it("opens the workspace as soon as a folder exists", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).toContain("if (workspaceRoot === undefined) return null");
    expect(shell).toContain("if (workspaceRoot === null) return <WorkspaceSetup />");
    expect(shell).not.toMatch(/if \(needsFirstRun/);
  });
});

describe("sidebar chrome survives route changes", () => {
  it("wraps the outlet once at the root except the companion overlay", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).toContain('import { AppShell } from "@/components/friday/AppShell"');
    expect(root).toContain("<AppShell>");
    expect(root).toContain("<Outlet />");
    expect(root).toContain('pathname === "/character"');
  });

  it("nested AppShell renders only the page frame, not a second aside", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).toContain("ShellPresenceContext");
    expect(shell).toContain("savedSidebarScroll");
    expect(shell).toContain("function AppShellPage");
    expect(shell).toContain("function AppShellChrome");
    expect(shell).toContain("if (inShell) return <AppShellPage");
    const asides = shell.split("<aside").length - 1;
    expect(asides).toBe(1);
  });
});

describe("the first bundle leaves out what only later screens use", () => {
  it("loads Auto mode on first use, with the same waiting view as every page, in the caption box's place", () => {
    const win = read("src/components/friday/MainWindow.tsx");
    expect(read("src/routes/index.tsx")).toContain("<MainWindow />");
    expect(win).not.toMatch(/import \{ AutoMode \} from/);
    expect(win).toContain('import("@/components/friday/AutoMode")');
    expect(win).toContain('import { RoutePending } from "@/components/friday/PageStates"');
    expect(win).toMatch(/fallback=\{\s*<DockBox>\s*<RoutePending \/>\s*<\/DockBox>\s*\}/);
    // The graphic stands before and outside the lazy part, so it is on screen while the voice screen loads.
    expect(win.indexOf("<NeuralCircuit")).toBeLessThan(win.indexOf("<Suspense"));
    // The chat dock is mounted in Manual mode only.
    const modes = win.slice(win.indexOf('{mode === "auto" ? ('));
    expect(modes.slice(0, modes.indexOf(") : ("))).not.toContain("ChatDock");
    expect(modes.slice(modes.indexOf(") : ("))).toContain("<ChatDock />");
  });

  it("loads the import strip when a page that has one opens, and prefetches it once idle", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).not.toMatch(/import \{ ImportBar \} from/);
    expect(shell).toContain('import("@/components/friday/ImportBar")');
    expect(shell).toContain("const ImportBar = lazy(loadImportBar)");
    expect(shell).toMatch(/<Suspense fallback=\{null\}>\s*<ImportBar /);
    expect(shell).toContain("void loadImportBar();");
  });

  it("starts the shell services in an idle slot after the boot screen, not with it", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    const start = shell.slice(
      shell.indexOf("whenBootDone(() => {\n      cancelIdle"),
      shell.indexOf("const toggleCollapsed"),
    );
    expect(start).toContain("cancelIdle = whenIdle(");
    expect(start).toContain('import("@/lib/friday/shell-services")');
    expect(shell).toContain("requestIdleCallback(run, { timeout: timeoutMs })");
    expect(start).toContain("cancelIdle?.()");
  });

  it("mounts the after-boot children one after another, each behind its own Suspense", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    const after = shell.slice(
      shell.indexOf("function AfterBoot"),
      shell.indexOf("export function AppShell("),
    );
    expect(after).toContain("Children.toArray(children)");
    expect(after).toContain("items.slice(0, shown)");
    expect(after).toContain("AFTER_BOOT_STEP_MS");
    expect(after).toMatch(/<Suspense key=\{index\} fallback=\{null\}>/);
    expect(after).not.toMatch(/<Suspense fallback=\{null\}>\{children\}/);
  });

  it("labels cut text for a new page in an idle slot", () => {
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).toContain("useEffect(() => scheduleTitleCut(), [pathname]);");
    expect(shell).not.toContain("titleCutLabels()");
  });

  it("seeds the starter kit from an idle slot after the boot screen, through import()", () => {
    const runtime = read("src/lib/friday/runtime.ts");
    expect(runtime).not.toMatch(/import \{ ensureEssentialCapabilities \} from/);
    const seed = runtime.slice(
      runtime.indexOf("function seedStarterKitWhenIdle"),
      runtime.indexOf("let installedCapabilities"),
    );
    expect(seed).toContain('import("./capability-seed")');
    expect(seed).toContain("whenBootDone(");
    expect(seed).toContain("idle(seed, { timeout: SEED_IDLE_TIMEOUT_MS })");
    expect(seed).toContain("capabilityRegistry.refresh()");
    expect(runtime).toContain("seedStarterKitWhenIdle();");
  });
});
