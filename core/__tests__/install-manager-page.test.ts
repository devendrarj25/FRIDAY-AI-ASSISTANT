/**
 * Static audit of the Install Manager page: every button does something, every
 * call it makes exists, every panel sits under exactly one section, and the
 * services and details it promises are on the page.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { installPageFiles, installPageSource, installPart } from "./helpers/install-page-source";
import { INSTALL_SECTIONS, PANEL_SECTIONS } from "../../src/lib/friday/installer-sections";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** The route and the page's own parts. */
const PAGE_FILES = installPageFiles();

function walk(visit: (node: ts.Node, sf: ts.SourceFile) => void, file: string) {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const go = (node: ts.Node) => {
    visit(node, sf);
    ts.forEachChild(node, go);
  };
  go(sf);
}

describe("Install Manager page", () => {
  it("has no button without a handler, on the page and in its own components", () => {
    expect(PAGE_FILES.length).toBeGreaterThanOrEqual(12);
    const dead: string[] = [];
    for (const file of PAGE_FILES) {
      walk((node, sf) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        if (!["Button", "button"].includes(node.tagName.getText(sf))) return;
        const names = node.attributes.properties.map((p) => p.name?.getText(sf));
        if (!["onClick", "asChild", "type", "disabled"].some((n) => names.includes(n))) {
          dead.push(`${file} line ${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`);
        }
      }, file);
    }
    expect(dead).toEqual([]);
  });

  it("only calls store methods and desktop functions that exist", () => {
    const engine = read("src/lib/friday/installer-engine.ts");
    const body = engine.slice(engine.indexOf("class InstallerStore"));
    const methods = new Set(
      [...body.matchAll(/^ {2}(?:async |private )*([a-zA-Z0-9_]+)(?:\s*=|\()/gm)].map((m) => m[1]),
    );
    const missing: string[] = [];
    for (const file of PAGE_FILES) {
      walk((node, sf) => {
        if (ts.isPropertyAccessExpression(node) && node.expression.getText(sf) === "installer") {
          if (!methods.has(node.name.text)) missing.push(`${file}: installer.${node.name.text}`);
        }
      }, file);
    }
    const preload = read("electron/preload.cjs");
    const exposed = new Set([...preload.matchAll(/^ {2}([A-Za-z0-9_]+):/gm)].map((m) => m[1]));
    for (const name of [
      "toolServices",
      "toolServiceAction",
      "setToolServiceIdle",
      "onToolServicesChanged",
      "detectTools",
      "latestToolVersions",
      "runToolJob",
    ]) {
      if (!exposed.has(name)) missing.push(`preload ${name}`);
    }
    expect(missing).toEqual([]);
  });

  it("puts every panel under exactly one section and shows each section", () => {
    const shell = installPart("InstallManagerPage.tsx");
    for (const { key } of INSTALL_SECTIONS) expect(shell, key).toContain(`section === "${key}"`);
    // Which part draws each section; a panel's title may stand only in the part of its own section.
    const parts: Record<string, string> = {
      "ForThisPc.tsx": "overview",
      "InstallQueue.tsx": "queue",
      "ServicesPanel.tsx": "services",
      "MaintenanceSection.tsx": "maintenance",
    };
    const all = installPageSource() + read("src/components/friday/AskFridayPanel.tsx");
    for (const [title, home] of Object.entries(PANEL_SECTIONS)) {
      expect(all, title).toContain(title);
      for (const [file, section] of Object.entries(parts))
        if (installPart(file).includes(`title="${title}"`)) expect(section, title).toBe(home);
    }
    const lists = installPart("PackageList.tsx");
    for (const title of ["Installed software", "Updates available", "Software Catalog"])
      expect(lists).toContain(`"${title}"`);
  });

  it("does not run its own scan timer: the store polls on the shared poller", () => {
    expect(installPageSource()).not.toContain("useLivePoll");
    const engine = read("src/lib/friday/installer-engine.ts");
    expect(engine).toContain('"installer.scan"');
    expect(engine).toContain('"installer.services"');
    expect(engine).toContain("this.stopPolls()");
  });

  it("opens a package's details once, in the shared sheet, over whichever section is open", () => {
    const page = installPageSource();
    expect(page.match(/<PackageDetails\b/g)).toHaveLength(1);
    expect(installPart("PackageDetails.tsx")).toContain("<DetailsSheet");
  });

  it("shows a package's details and its service controls", () => {
    const page = installPageSource();
    expect(page).toContain("<PackageDetails");
    expect(page).toContain("<ServiceButtons");
    expect(page).toContain("When to stop services FRIDAY started");
    expect(page).toContain("no official source names a newer version");
  });
});

describe("Install Manager page: local builds", () => {
  const page = installPageSource();

  it("shows the local builds panel in the Health & Maintenance section, not under a registered panel title", () => {
    expect(installPart("MaintenanceSection.tsx")).toContain("<LocalBuildsPanel />");
    expect(page.match(/<LocalBuildsPanel \/>/g)).toHaveLength(1);
    expect(page).not.toMatch(/<HudPanel[^>]*title="Local builds"/);
  });

  it("covers loading, empty, error with Retry and offline, and every control has a handler", () => {
    const body = page.slice(page.indexOf("function LocalBuildsPanel"));
    for (const needle of [
      "catalog.offline",
      "<LoadingState",
      "<EmptyState",
      "<ErrorState",
      "onRetry",
      "aria-label",
      "onToggle=",
      "onClick={() => adopt()}",
    ]) {
      expect(body, needle).toContain(needle);
    }
  });

  it("calls only a bridge function the preload exposes", () => {
    expect(read("electron/preload.cjs")).toMatch(/^ {2}adoptLocalBuilds:/m);
    expect(page).toContain("adoptLocalBuilds");
  });

  it("turning the toggle on or off writes the setting, then reads the list again", () => {
    const body = page.slice(page.indexOf("function LocalBuildsPanel"));
    const handler = body.slice(body.indexOf("const switchLocalBuilds"));
    expect(body).toContain("onToggle={() => void switchLocalBuilds()}");
    const write = handler.indexOf('preferences.setToggle("installUseLocalBuilds", !on)');
    const sent = handler.indexOf("await preferences.flush()");
    const reload = handler.indexOf("catalog.load()");
    expect(write).toBeGreaterThanOrEqual(0);
    expect(sent).toBeGreaterThan(write);
    expect(reload).toBeGreaterThan(sent);
    // The reload also runs when the write fails, and the existing loading and error-with-Retry states are kept.
    expect(handler.slice(0, handler.indexOf("\n  };")).includes("finally")).toBe(true);
    expect(body).toContain("<LoadingState");
    expect(body).toContain("onRetry={() => void catalog.load()}");
  });

  it("uses the typed bridge and shows the swept count only when something was swept", () => {
    const body = page.slice(page.indexOf("function LocalBuildsPanel"));
    expect(page).toMatch(
      /import \{[^}]*type InstallerAdoptResult[^}]*\} from "@\/lib\/friday\/desktop"/,
    );
    expect(body).toContain("desktopApi()?.adoptLocalBuilds");
    expect(body).not.toMatch(/desktopApi\(\) as \{/);
    expect(page).not.toMatch(/type AdoptReply\b/);
    expect(body).toMatch(/swept\?\.length \?\? 0\) > 0|swept\?\.length\) > 0/);
    expect(body).toMatch(/partly copied file/);
  });
});
