/**
 * Shipped toolkits reach main-process modules by a path relative to their folder (`tools/<cat>/<kit>/../../../electron`).
 * In the installed app `tools/` sits beside app.asar, so electron/tools.cjs maps a missing `electron/<name>.cjs`
 * required from a `tools` folder to FRIDAY's own main-process folder, and nothing else. A temp folder stands in for
 * resources/tools; no Electron.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const tools = require_("../../electron/tools.cjs") as {
  toolkitElectronTarget: (request: string, parentFile: string, ownDir?: string) => string | null;
  mapToolkitElectronRequires: () => void;
};
const OWN = path.join(root, "electron");
const temp = mkdtempSync(path.join(tmpdir(), "friday-packaged-"));

afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe("toolkit requires of main-process modules in the installed app", () => {
  const kit = path.join(temp, "resources", "tools", "text", "kit", "lib", "a.cjs");

  it("maps only a missing electron/<name>.cjs asked for from a tools folder", () => {
    const relative = "../../../../electron/browser.cjs";
    expect(tools.toolkitElectronTarget(relative, kit, OWN)).toBe(path.join(OWN, "browser.cjs"));
    const absolute = path.join(temp, "resources", "electron", "toolkit-runtime.cjs");
    expect(tools.toolkitElectronTarget(absolute, kit, OWN)).toBe(
      path.join(OWN, "toolkit-runtime.cjs"),
    );
    // Not from a tools folder, not an electron folder, a bare package, or a name with a path in it: left alone.
    expect(
      tools.toolkitElectronTarget(relative, path.join(temp, "other", "a.cjs"), OWN),
    ).toBeNull();
    expect(tools.toolkitElectronTarget("../../../../kernel/x.cjs", kit, OWN)).toBeNull();
    expect(tools.toolkitElectronTarget("electron", kit, OWN)).toBeNull();
    expect(tools.toolkitElectronTarget("../../../../electron/../secret.cjs", kit, OWN)).toBeNull();
  });

  it("lets a toolkit outside the checkout load FRIDAY's own module", () => {
    mkdirSync(path.dirname(kit), { recursive: true });
    writeFileSync(
      kit,
      'const path = require("node:path");\n' +
        'const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");\n' +
        'module.exports = () => typeof require(path.join(ELECTRON, "lazy-module.cjs")).lazyModule;\n',
    );
    expect(() => (require_(kit) as () => string)()).toThrow();
    delete require_.cache[kit];
    tools.mapToolkitElectronRequires();
    expect((require_(kit) as () => string)()).toBe("function");
  });
});
