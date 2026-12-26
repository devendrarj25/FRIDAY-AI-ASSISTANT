import { prRuns } from "./helpers/pr-validation";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

/**
 * Clean-install contract.
 *
 * A fresh Windows PC must be able to run `npm ci` → `npm test` →
 * `npm run build:desktop` → `npm run build:win` with one verified version set.
 * These assertions fail the build the moment the manifests drift apart.
 */
const root = path.resolve(__dirname, "..", "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const pkg = JSON.parse(read("package.json")) as {
  engines?: Record<string, string>;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

/**
 * Minimal range check for the ranges this manifest actually uses
 * (`1.2.3`, `^1.2.3`, `~1.2.3`, `>=1.2.3`, `*`). Deliberately dependency-free:
 * the clean-install contract must not itself rely on a transitive package.
 */
function satisfies(version: string, range: string): boolean {
  const parts = (v: string) =>
    v
      .split("-")[0]!
      .split(".")
      .map((n) => Number(n) || 0);
  const cmp = (a: number[], b: number[]) =>
    a[0]! - b[0]! || a[1]! - b[1]! || (a[2] ?? 0) - (b[2] ?? 0);
  const spec = range.trim();
  if (!spec || spec === "*" || spec === "latest") return true;
  if (/^(https?:|file:|git|npm:|workspace:)/.test(spec)) return true;
  const m = /^([\^~>=]*)\s*v?(\d+\.\d+\.\d+[\w.-]*)$/.exec(spec);
  if (!m) return true; // complex ranges are out of scope for this contract
  const [, op, base] = m;
  const v = parts(version);
  const b = parts(base!);
  if (cmp(v, b) < 0) return false;
  if (op === "^") return b[0] === 0 ? v[0] === 0 && v[1] === b[1] : v[0] === b[0];
  if (op === "~") return v[0] === b[0] && v[1] === b[1];
  if (op === ">=") return true;
  return cmp(v, b) === 0;
}

describe("node toolchain version set", () => {
  it("declares the supported Node.js and npm range", () => {
    // The floors are today's newest Node LTS (26.x) and the npm it ships (config/toolchain-versions.json holds the numbers
    // and the reason); the range stays an open `>=`, never an exact version.
    const versions = JSON.parse(read("config/toolchain-versions.json")) as Record<string, string>;
    // engines.node is the open floor AGENTS.md states; the newest-LTS floor lives in config/toolchain-versions.json and
    // always satisfies it.
    expect(pkg.engines?.["node"]).toBe(">=26.15.0");
    expect(satisfies(versions["nodeMinimum"] ?? "", pkg.engines?.["node"] ?? "")).toBe(true);
    expect(pkg.engines?.["npm"]).toBe(`>=${versions["npmMinimum"]}`);
    expect(versions["nodeMinimum"]?.startsWith(`${versions["nodeLine"]}.`)).toBe(true);
    expect(satisfies(versions["nodeMinimum"] ?? "", ">=26.15.0")).toBe(true);
  });

  it("keeps the Node floor at or above undici's engine requirement", () => {
    const undici = JSON.parse(read("node_modules/undici/package.json")) as {
      engines?: { node?: string };
    };
    const ours = pkg.engines?.["node"] ?? "";
    const theirs = undici.engines?.node ?? "";
    expect(ours.startsWith(">=")).toBe(true);
    expect(theirs.startsWith(">=")).toBe(true);
    const oursMin = ours.replace(/[^0-9.]/g, "");
    const theirsMin = theirs.replace(/[^0-9.]/g, "");
    expect(satisfies(oursMin, `>=${theirsMin}`)).toBe(true);
  });

  it("uses the same Node.js and npm policy in Setup and Doctor", () => {
    const versions = JSON.parse(read("config/toolchain-versions.json")) as Record<string, string>;
    // engines.node is the open floor AGENTS.md states; the newest-LTS floor lives in config/toolchain-versions.json and
    // always satisfies it.
    expect(pkg.engines?.["node"]).toBe(">=26.15.0");
    expect(satisfies(versions["nodeMinimum"] ?? "", pkg.engines?.["node"] ?? "")).toBe(true);
    expect(pkg.engines?.["npm"]).toBe(`>=${versions["npmMinimum"]}`);
    expect(read("scripts/check-environment.cjs")).toContain("nodeMinimum");
    expect(read("scripts/setup-windows.ps1")).toContain("nodeMinimum");
  });

  it("declares the build-critical toolchain as caret ranges at the newest release", () => {
    for (const name of ["electron-builder", "typescript-native", "vite", "vitest"]) {
      const version = (pkg.devDependencies[name] ?? "").replace(/^npm:@?[^@]+@/, "");
      expect(version, `${name} must be a caret floor, not an exact pin`).toMatch(
        /^\^\d+\.\d+\.\d+/,
      );
    }
    // `typescript` is the TypeScript 6 JavaScript API under its own name (the official compat package), so
    // ESLint and the build plugins load it; the type check runs TypeScript 7 from `typescript-native`.
    expect(pkg.devDependencies["typescript"]).toMatch(
      /^npm:@typescript\/typescript6@\^6\.\d+\.\d+$/,
    );
    expect(pkg.devDependencies["typescript-native"]).toMatch(/^npm:typescript@\^7\.\d+\.\d+$/);
    expect(pkg.devDependencies["electron"]).toMatch(/^\^\d+\.\d+\.\d+/);
  });

  it("never declares a package in both dependency sets", () => {
    const duplicates = Object.keys(pkg.dependencies).filter((n) => n in pkg.devDependencies);
    expect(duplicates).toEqual([]);
  });

  it("resolves every declared dependency in the lockfile (npm ci contract)", () => {
    const lock = JSON.parse(read("package-lock.json")) as {
      lockfileVersion: number;
      packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
    };
    const rootEntry = lock.packages[""] as unknown as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = { ...pkg.dependencies, ...pkg.devDependencies };
    const locked = { ...(rootEntry?.dependencies ?? {}), ...(rootEntry?.devDependencies ?? {}) };
    const drift: string[] = [];

    for (const [name, range] of Object.entries(declared)) {
      // 1. The lockfile's own manifest copy must repeat the exact range —
      //    this is precisely what `npm ci` compares and refuses to guess.
      if (locked[name] !== range) {
        drift.push(`${name}: package.json "${range}" vs lock manifest "${locked[name]}"`);
        continue;
      }
      // 2. A resolved tree entry must exist and satisfy that range.
      const installed = lock.packages[`node_modules/${name}`]?.version;
      if (!installed) {
        drift.push(`${name}: no resolved entry in the lockfile tree`);
        continue;
      }
      if (!satisfies(installed, range)) {
        drift.push(`${name}: locked ${installed} does not satisfy "${range}"`);
      }
    }
    expect(drift).toEqual([]);
  });

  it("keeps the lockfile in step with the pinned toolchain", () => {
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };
    for (const name of [
      "electron",
      "electron-builder",
      "typescript",
      "typescript-native",
      "vite",
      "vitest",
    ]) {
      const locked = lock.packages[`node_modules/${name}`]?.version ?? "";
      expect(locked).toMatch(/^\d+\.\d+\.\d+/);
      const range = (pkg.devDependencies[name] ?? "").replace(/^npm:@?[^@]+@/, "");
      expect(satisfies(locked, range), `${name} ${locked}`).toBe(true);
    }
  });

  it("never blocks npm install on an Electron binary download", () => {
    expect(pkg.scripts["postinstall"]).toBeUndefined();
    expect(pkg.scripts["setup:electron"]).toContain("ensure-electron.cjs");
    expect(pkg.scripts["doctor"]).not.toContain("ensure-electron");
  });

  it("allows Electron's trusted package installer during npm ci", () => {
    expect(read(".npmrc")).toContain("ignore-scripts=false");
    expect(read("node_modules/electron/install.js")).toContain("downloadArtifact");
    const pkgJson = JSON.parse(read("package.json")) as {
      allowScripts?: { electron?: boolean; "electron-winstaller"?: boolean };
      npm?: { allowScripts?: unknown };
    };
    expect(pkgJson.npm).toBeUndefined();
    expect(pkgJson.allowScripts?.electron).toBe(true);
    expect(pkgJson.allowScripts?.["electron-winstaller"]).toBe(false);
    const electronPkg = JSON.parse(read("node_modules/electron/package.json")) as {
      scripts?: { install?: string; postinstall?: string; preinstall?: string };
    };
    expect(
      electronPkg.scripts?.install ||
        electronPkg.scripts?.postinstall ||
        electronPkg.scripts?.preinstall,
    ).toBeUndefined();
  });

  it("provisions and resolves an isolated Python runtime for installed builds", () => {
    expect(read("installer/build/installer.nsh")).toContain("runtime\\.venv");
    expect(read("installer/build/repair-runtime.ps1")).toContain("kernel\\requirements.txt");
    // FRIDAY Test's own environment lies beside its program; the list itself is electron/python-places.cjs.
    expect(read("electron/python.cjs")).toContain(
      "programDir: WIN ? path.dirname(process.execPath)",
    );
  });

  it("never aborts Setup over Python so the uninstaller is always registered", () => {
    const nsh = read("installer/build/installer.nsh");
    const install = nsh.slice(
      nsh.indexOf("!macro customInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customInstall")),
    );
    // The one Abort of customInstall is the refusal of an incomplete unpack (exit code 3, the previous program put back):
    // it comes before anything is registered, and nothing from the Python block on can stop Setup.
    expect(install.match(/^\s*Abort\s*$/gm)).toHaveLength(1);
    expect(install.indexOf("SetErrorLevel 3")).toBeLessThan(install.indexOf("WriteRegStr"));
    expect(install.slice(install.indexOf('DetailPrint "Verifying and repairing'))).not.toMatch(
      /^\s*(Abort|Quit)\s*$/m,
    );
    expect(install).toContain("PythonSetupPending");
  });

  it("supports idempotent reinstall repair without elevated user-state mismatch", () => {
    const builder = read("electron-builder.yml");
    const installer = read("installer/build/installer.nsh");
    const repair = read("installer/build/repair-runtime.ps1");
    expect(builder).toContain("perMachine: false");
    // Per user with no elevation: Setup never offers to restart itself as an administrator (another user's HKCU).
    expect(builder).toMatch(/^ {2}allowElevation: false$/m);
    expect(builder).not.toMatch(/allowElevation: true/);
    expect(installer).toContain("repair-runtime.ps1");
    expect(repair).toContain("if (Test-Runtime)");
    expect(repair).toContain("Finish 'ready' 0");
    expect(repair).toContain("function Install-CapabilityExtras");
    expect(repair).toContain("Remove-Item -LiteralPath $venvDir");
    expect(repair).toContain("--only-binary=:all:");
    expect(repair).toContain("import fastapi,uvicorn,httpx,pydantic,yaml");
    expect(repair).toContain("sqlite3.connect(':memory:')");
    expect(installer).toContain("!macro customInit");
    // Silent installs and upgrades never see the folder page: customInit must
    // establish the same one-root layout on its own.
    expect(installer).toContain('StrCpy $FridayRoot "$PROFILE\\${FRIDAY_DEFAULT_ROOT_NAME}"');
    expect(installer).toContain('!define FRIDAY_DEFAULT_ROOT_NAME "FRIDAY-AI-ASSISTANT"');
    expect(installer).not.toContain('StrCpy $FridayRoot "$PROFILE\\FRIDAY"');
    expect(installer).toContain('StrCpy $INSTDIR "$FridayRoot\\${FRIDAY_APP_DIR}"');
  });

  it("isolates TEST install metadata and exercises real installer lifecycle in both workflows", () => {
    const installer = read("installer/build/installer.nsh");
    const testWorkflow = read(".github/workflows/test-build.yml");
    const releaseWorkflow = read(".github/workflows/release.yml");
    const prWorkflow = read(".github/workflows/pr-validation.yml");
    expect(installer).toContain('"${PRODUCT_NAME}" == "FRIDAY Test"');
    expect(installer).toContain('HKCU "Software\\FRIDAY Test" "InstallPath"');
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(pipeline).toContain("windows-installer-smoke.ps1");
    // All three build through the friday-build action, which runs scripts\build-windows.cmd and so the pipeline.
    const buildAction = "uses: ./.github/actions/friday-build";
    expect(testWorkflow).toContain(buildAction);
    expect(testWorkflow).toMatch(/channel: test\n\s+caller: test\n/);
    expect(releaseWorkflow).toContain(buildAction);
    expect(releaseWorkflow).toMatch(/channel: production\n\s+caller: release\n/);
    expect(prWorkflow).toContain(buildAction);
    expect(prWorkflow).toContain("caller: pr-validation");
    // The action input defaults to production, and no PR job passes the test channel, so the PR pack is the production one.
    const buildActionYml = read(".github/actions/friday-build/action.yml");
    expect(buildActionYml).toMatch(/\n {2}channel:\n(?: {4}.*\n)*? {4}default: production\n/);
    expect(prWorkflow).not.toMatch(/^\s*channel:\s*test\b/m);
    expect(buildActionYml).toContain("--channel %CHANNEL%");
    expect(read(".github/actions/friday-build/action.yml")).toContain(
      "call scripts\\build-windows.cmd",
    );
    expect(read("scripts/build-windows.cmd")).toContain("build-pipeline.cjs");
    expect(prRuns("scripts/windows-installer-smoke.ps1")).toBe(true);
    expect(prWorkflow).toContain("npm run lint");
    expect(prWorkflow).toContain("scripts/run-actionlint.cjs");
    const smoke = read("scripts/windows-installer-smoke.ps1");
    expect(smoke).toContain("kernel health");
    expect(smoke).toContain("Assert-NoInstallOrphans");
    expect(smoke).toContain("function Get-OwnedProcesses");
    expect(smoke).toContain("function Test-OwnedPath");
    expect(smoke).toContain("ExecutablePath");
    expect(smoke).toContain("$root + '\\'");
    const stopTree = smoke.slice(
      smoke.indexOf("function Stop-Tree"),
      smoke.indexOf("function Test-OwnedPath"),
    );
    expect(stopTree).toContain("Get-OwnedProcesses");
    expect(stopTree).toContain("/PID $Process.Id /T /F");
    expect(smoke).not.toContain("if ($Process.HasExited) { return }");
    expect(smoke).not.toContain("if (-not $procPath) { return $true }");
    expect(smoke).toContain("sha512:");
    expect(pipeline).toContain('"-ReleaseDir"');
    expect(pipeline).toContain("packaged-self-check");
  });

  it("uses the workspace selected by Setup after reinstall or repair", () => {
    const main = read("electron/main.cjs");
    const resolver = main.slice(
      main.indexOf("async function resolveWorkspaceRoot"),
      main.indexOf("function getWorkspaceRoot"),
    );
    // Outside the program's own folder, the pointer Setup wrote is read before the cached setting is trusted.
    expect(resolver.indexOf("await readRegistryWorkspace()")).toBeGreaterThan(-1);
    expect(resolver.indexOf("await readRegistryWorkspace()")).toBeLessThan(
      resolver.indexOf("settled(readSettings().workspaceRoot)"),
    );
    // Fresh Setup writes only the registry pointer. The window must not exist
    // until the folder is resolved (the installed program's own folder at once,
    // any other start from that pointer), or the renderer asks for a folder
    // while the real root is still being resolved.
    const ready = main.slice(main.indexOf("app\n  .whenReady()"));
    const resolveAt = ready.indexOf("await resolveWorkspaceRoot()");
    const windowAt = ready.indexOf("createWindow()");
    expect(resolveAt).toBeGreaterThan(-1);
    expect(windowAt).toBeGreaterThan(-1);
    expect(resolveAt).toBeLessThan(windowAt);
    // The two questions the page asks first wait for the folder to be settled (the update's early recovery and a
    // set-aside Test profile run after the window is made), and that gate always opens.
    expect(main).toMatch(
      /ipcMain\.handle\("workspace:get", async \(\) => \{\s*await rootReady;\s*return getWorkspaceRoot\(\);/,
    );
    expect(main).toMatch(/ipcMain\.handle\("first-run:state", async \(\) => \{\s*await rootReady;/);
    const opens = ready.indexOf("finally {\n      openRootReady();");
    expect(opens).toBeGreaterThan(windowAt);
    expect(ready.indexOf("await prepareRootAfterWindow(root)")).toBeGreaterThan(opens);
  });

  it("closes only the installed FRIDAY process tree before lifecycle changes", () => {
    const installer = read("installer/build/installer.nsh");
    const closer = read("installer/build/close-friday.ps1");
    expect(installer).toContain("customCheckAppRunning");
    expect(installer).toContain("close-friday.ps1");
    expect(closer).toContain("ExecutablePath");
    expect(closer).toContain("FRIDAY.exe");
    expect(closer).toContain("'/T'");
    expect(closer).toContain("FileShare]::None");
  });

  it("keeps every uninstaller symbol inside the BUILD_UNINSTALLER pass", () => {
    const nsh = read("installer/build/installer.nsh");
    const guard = nsh.indexOf("!ifdef BUILD_UNINSTALLER");
    expect(guard).toBeGreaterThan(0);
    // NSIS warning 6020 (fatal for electron-builder) fires when "un." code is
    // visible in the pass that packs, rather than writes, the uninstaller.
    const beforeGuard = nsh.slice(0, guard);
    expect(beforeGuard).not.toMatch(/^\s*Function\s+un\./m);
    expect(beforeGuard).not.toMatch(/UninstPage\s+custom/);
    expect(nsh.trimEnd().endsWith("!endif")).toBe(true);
    // The uninstall data decision still exists, and still defaults to keeping.
    expect(nsh).toContain("Delete all FRIDAY data too");
    expect(nsh).toContain("${NSD_SetState} $FridayUnDeleteData ${BST_UNCHECKED}");
    expect(nsh).toContain('StrCpy $FridayUnMode "keep"');
  });

  it("keeps the uninstall decision in dedicated variables, never scratch registers", () => {
    const nsh = read("installer/build/installer.nsh");
    const unInstall = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("; The uninstall welcome page"),
    );
    // $R6/$R7 are reused by electron-builder's own uninstaller code between the
    // welcome page and customUnInstall — that is what made "keep" delete data.
    expect(unInstall).not.toMatch(/\$R[0-9]/);
    expect(unInstall).toContain("$FridayUnMode");
    expect(unInstall).toContain("$FridayUnRoot");
  });

  it("keeps the data folder untouched unless delete was explicitly confirmed", () => {
    const nsh = read("installer/build/installer.nsh");
    const keepBranch = nsh.slice(
      nsh.indexOf("Keeping the FRIDAY data folder and its pointer"),
      nsh.indexOf("; Application-only leftovers"),
    );
    expect(keepBranch).not.toContain('RMDir /r "$FridayUnRoot');
    expect(keepBranch).not.toContain('DeleteRegValue HKCU "Software\\FRIDAY" "WorkspacePath"');
    // Only the confirmed delete path may remove the root.
    expect(nsh).toContain('StrCpy $FridayUnMode "delete"');
    expect(nsh).toContain('RMDir /r /REBOOTOK "$FridayUnRoot"');
  });

  it("removes the sign-in start entry on a real uninstall, keeps it on an upgrade, and never touches the data", () => {
    const nsh = read("installer/build/installer.nsh");
    const keepBranch = nsh.slice(
      nsh.indexOf("Keeping the FRIDAY data folder and its pointer"),
      nsh.indexOf("; Application-only leftovers"),
    );
    const run = 'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "FRIDAY"';
    const approved =
      'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run" "FRIDAY"';
    // Both values go, but only when this is not the old uninstaller that an upgrade runs first.
    const guardAt = keepBranch.lastIndexOf("${IfNot} ${isUpdated}", keepBranch.indexOf(run));
    expect(guardAt).toBeGreaterThan(-1);
    const guarded = keepBranch.slice(guardAt);
    expect(guarded).toContain(run);
    expect(guarded).toContain(approved);
    expect(guarded.indexOf("${EndIf}")).toBeGreaterThan(guarded.indexOf(approved));
    // Neither value is removed outside that guard in the keep branch.
    const before = keepBranch.slice(0, guardAt);
    expect(before).not.toContain(run);
    expect(before).not.toContain(approved);
    // A delete-all uninstall removes the approval flag too.
    expect(nsh.split(approved).length - 1).toBeGreaterThanOrEqual(2);
  });

  it("clears the old run's markers in both modes, and only those files in the user-data folder", () => {
    const nsh = read("installer/build/installer.nsh");
    const both = nsh.slice(
      nsh.indexOf("; Application-only leftovers"),
      nsh.indexOf('${If} $FridayUnMode == "delete"', nsh.indexOf("; Application-only leftovers")),
    );
    for (const marker of ["gpu-fallback.json", "lifecycle.json", "owned-pids.json"]) {
      expect(both, marker).toContain(`Delete "$APPDATA\\\${PRODUCT_NAME}\\${marker}"`);
    }
    // Nothing else in that folder is removed by the keep path.
    expect(both).not.toMatch(/RMDir \/r "\$APPDATA/);
  });

  it("leaves nothing of FRIDAY behind when delete-all is confirmed", () => {
    const nsh = read("installer/build/installer.nsh");
    for (const target of [
      'RMDir /r "$APPDATA\\FRIDAY"',
      'RMDir /r "$LOCALAPPDATA\\FRIDAY"',
      'RMDir /r "$LOCALAPPDATA\\Programs\\FRIDAY"',
      'RMDir /r "$LOCALAPPDATA\\friday-cache"',
      'RMDir /r "$LOCALAPPDATA\\friday-updater"',
      'DeleteRegKey HKCU "Software\\FRIDAY"',
      'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "FRIDAY"',
    ]) {
      expect(nsh, `${target} must be removed by a delete-all uninstall`).toContain(target);
    }
    // The program folder itself is swept after the uninstaller process exits.
    expect(nsh).toContain("Remove-Item -LiteralPath");
    expect(nsh).toContain("Start-Sleep -Seconds 6");
  });

  it("asks for one root folder and derives the program folder from it", () => {
    const nsh = read("installer/build/installer.nsh");
    const builder = read("electron-builder.yml");
    // Exactly one folder question: the stock directory page is off, FRIDAY's
    // own page is the single place a location is chosen.
    expect(builder).toContain("allowToChangeInstallationDirectory: false");
    expect(nsh).toContain("Where should FRIDAY live?");
    expect(nsh).toContain('WriteRegStr HKCU "Software\\FRIDAY" "WorkspacePath" "$FridayRoot"');
    expect(nsh).toContain('StrCpy $INSTDIR "$FridayRoot\\${FRIDAY_APP_DIR}"');
    // Existing installs store the database as friday.sqlite3 (legacy friday.db still counts).
    expect(nsh).toContain("$FridayRoot\\database\\friday.sqlite3");
    expect(nsh).toContain("$FridayRoot\\database\\friday.db");
    expect(nsh).toContain("${OrIf} ${FileExists}");
    // No second, independent data-folder prompt survives anywhere.
    expect(nsh).not.toContain("$FridayDataDir");
  });

  // NSIS treats "variable declared but never referenced" (warning 6001) as a
  // fatal error under electron-builder. The uninstall decision variables are
  // only ever referenced by un. code, so declaring them in the installer pass
  // broke every NSIS build. They must stay inside the uninstaller pass.
  it("declares the uninstall decision variables only in the uninstaller pass", () => {
    const nsh = read("installer/build/installer.nsh");
    const declaration = nsh.indexOf("Var FridayUnMode");
    expect(declaration).toBeGreaterThan(-1);
    const before = nsh.slice(0, declaration);
    const guard = before.lastIndexOf("!ifdef BUILD_UNINSTALLER");
    expect(guard).toBeGreaterThan(before.lastIndexOf("!endif"));
    const after = nsh.slice(declaration);
    expect(after.indexOf("!endif")).toBeLessThan(after.indexOf("!macro customUnInit"));
  });

  it("exposes the environment check used before a fresh build", () => {
    expect(pkg.scripts["check:env"]).toContain("check-environment.cjs");
  });

  it("exposes one idempotent Windows setup and final doctor", () => {
    expect(pkg.scripts["setup"]).toContain("setup-windows.ps1");
    // Doctor is the backup for setup: it checks AND repairs, one step at a time, and fails on any step.
    expect(pkg.scripts["doctor"]).toBe("node scripts/doctor.cjs");
    const doctor = read("scripts/doctor.cjs");
    for (const part of [
      "check-environment.cjs",
      "doctor-fix.cjs",
      '"--once"',
      "init-runtime.cjs",
      "verify-deps.cjs",
      "env-registry.cjs",
      "nodeModulesCurrent",
    ]) {
      expect(doctor, part).toContain(part);
    }
    expect(doctor).toContain("DOCTOR FAIL");
  });
});

describe("python requirement set", () => {
  const kernelReq = read("kernel/requirements.txt");

  it("keeps one canonical requirement list with compatibility floors", () => {
    expect(read("requirements.txt")).toContain("-r kernel/requirements.txt");
    expect(read("requirements.txt")).toContain("-r kernel/requirements-capabilities.txt");
    const pins = kernelReq
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    expect(pins.length).toBeGreaterThan(0);
    // Floors, not exact pins: newer compatible releases must be accepted.
    for (const pin of pins) expect(pin, `${pin} must declare a minimum with >=`).toContain(">=");
    expect(kernelReq).not.toMatch(/^pydantic-core/m);
  });

  it("covers every package the kernel imports at startup", () => {
    for (const name of ["fastapi", "uvicorn", "httpx", "pydantic", "PyYAML"]) {
      expect(kernelReq).toMatch(new RegExp(`^${name}(\\[[^\\]]+\\])?>=`, "m"));
    }
  });

  it("declares the existing voice runtime floors without making numpy or chroma required", () => {
    expect(kernelReq).toMatch(/^faster-whisper>=/m);
    expect(kernelReq).toMatch(/^edge-tts>=/m);
    const pins = kernelReq
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    expect(pins.some((pin) => pin.startsWith("numpy"))).toBe(false);
    expect(pins.some((pin) => pin.startsWith("chromadb"))).toBe(false);
    expect(pins.some((pin) => pin.startsWith("bleak"))).toBe(false);
    expect(pins.some((pin) => pin.startsWith("zeroconf"))).toBe(false);
  });

  it("declares capability extras in a second floors file the kernel already imports", () => {
    const caps = read("kernel/requirements-capabilities.txt");
    for (const name of [
      "numpy",
      "chromadb",
      "bleak",
      "zeroconf",
      "onnxruntime",
      "pdfplumber",
      "pypdfium2",
      "pymicro-wakeword",
      "indic-transliteration",
      "indic-num2words",
      "Pillow",
      "pytesseract",
      "mss",
      "PyAutoGUI",
      "pywin32",
    ]) {
      expect(caps).toMatch(new RegExp(`^${name}>=`, "m"));
    }
    const capPins = caps
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    for (const pin of capPins) expect(pin, `${pin} must declare a minimum with >=`).toContain(">=");
    expect(caps).toContain('sys_platform == "win32"');
    expect(caps).toContain("Voice-stack rule");
    expect(caps).toContain("phonemizer");
    expect(caps).toContain("espeak-ng");
    expect(caps).toContain("faster-whisper");
    expect(caps).not.toMatch(/^torch/m);
    expect(caps).not.toMatch(/^piper-tts/m);
    expect(caps).not.toMatch(/^kokoro-onnx/m);
    expect(caps).toMatch(/^sherpa-onnx>=2\.0\.4$/m);
    expect(caps).not.toMatch(/^pymupdf/m);
    expect(caps).not.toMatch(/^silero-vad/m);
    expect(caps).not.toMatch(/^vosk/m);
    expect(caps).not.toMatch(/^vllm/m);
  });

  it("installs Python packages from official PyPI wheels without a Rust toolchain", () => {
    const setup = read("scripts/setup-python.cjs");
    expect(setup).toContain("--only-binary=:all:");
    expect(setup).toContain("preferBinaryFirst");
    expect(setup).toContain("https://pypi.org/simple");
    expect(setup).not.toContain("cargo");
    expect(setup).toContain("targetVenvPython");
    expect(setup).toContain("restoreCheckoutCollisions");
    expect(setup).toContain("resolveKernelSource");
    expect(setup).toContain("faster_whisper");
    expect(setup).toContain("edge_tts");
    expect(setup).toContain("--load-probe");
    // A model or package that does not arrive stops a local Windows setup; hosted CI only reports it.
    expect(setup).toContain("speech model is not cached");
    expect(setup).toContain("mustComplete");
    expect(setup).toContain("ACTION REQUIRED");
    expect(setup).toContain("whisper-load-probe.json");
    expect(setup).toContain("requirements-capabilities.txt");
    expect(setup).toContain("timeout: 120000");
  });
});

describe("multi-fallback installation", () => {
  it("gives Electron three official installation methods", () => {
    const guard = read("scripts/ensure-electron.cjs");
    expect(guard).toContain("Electron's official npm installer");
    expect(guard).toContain("official GitHub release archive");
    expect(guard).toContain("@electron/get");
    expect(guard).toContain("method failed:");
  });

  it("gives every Windows prerequisite an official fallback download", () => {
    const setup = read("scripts/setup-windows.ps1");
    for (const marker of [
      "https://nodejs.org/dist/index.json",
      "https://nodejs.org/dist/v",
      "https://www.python.org/ftp/python/",
      "git-for-windows/git",
      "PowerShell/PowerShell",
      "npm@latest",
      "curl.exe",
      "tesseract-ocr/tesseract",
      "aka.ms/vs/17/release/vc_redist.x64.exe",
      "registry.npmjs.org",
    ]) {
      expect(setup).toContain(marker);
    }
    expect(setup).toContain("method failed:");
    // Security must never be weakened to make a download succeed.
    expect(setup).not.toMatch(/SkipCertificateCheck|ServerCertificateValidationCallback/);
  });

  it("shows live details for every download and install the setup makes", () => {
    const setup = read("scripts/setup-windows.ps1");
    // A download names its file and source, runs curl.exe under the live row (spinner, size, speed), then reports size, time and transport.
    expect(setup).toContain('Write-Step "downloading $FileName from $Url"');
    expect(setup).toContain('Wait-InstallerProcess $curlProcess "downloading $FileName"');
    expect(setup).toContain("Write-DownloadDone");
    expect(setup).toContain("function Format-Size");
    // curl's own bar is off (--silent) because the live row draws the real size and speed of the .part; curl runs before Invoke-WebRequest.
    expect(
      setup.indexOf("Start-Process -FilePath 'curl.exe' -ArgumentList $curlArgs"),
    ).toBeLessThan(setup.indexOf("Invoke-WebRequest -Uri `$env:FRIDAY_DL_URL"));
    // An install says what it is doing, and reports the installer's own exit code.
    expect(setup).toContain('Write-Step "installing $leaf silently');
    expect(setup).toContain("installer finished with exit code");
    expect(setup).toContain("winget finished for $PackageId with exit code");
  });

  it("keeps powershell.exe scripts 7-bit ASCII so Windows PowerShell 5.1 can parse them", () => {
    // npm run setup launches `powershell.exe` (5.1), which reads -File as the
    // system ANSI code page unless a BOM is present. A UTF-8 em-dash (bytes
    // E2 80 94) becomes a stray quote in CP1252 and aborts the whole script
    // at parse time with Unexpected token '$(', before any download runs.
    const files = [
      "scripts/setup-windows.ps1",
      "scripts/sign-windows.ps1",
      "installer/build/install-python.ps1",
      "installer/build/repair-runtime.ps1",
      "scripts/windows-installer-smoke.ps1",
      "installer/build/close-friday.ps1",
    ];
    for (const file of files) {
      const buf = readFileSync(path.join(root, file));
      const high = [...buf].filter((b) => b > 127);
      expect(high, `${file} must be ASCII for powershell.exe`).toEqual([]);
    }
  });

  it("bootstraps pip from more than one get-pip host, all of them the pinned file", () => {
    const setup = read("scripts/setup-python.cjs");
    // The build-time setup reads the pin (size, SHA-256, pinned commit and its mirror) from the manifest and runs
    // nothing else: the moving hosts are gone (core/__tests__/setup-python-get-pip.test.ts).
    expect(setup).not.toContain("bootstrap.pypa.io");
    expect(setup).not.toContain("/pypa/get-pip/main/");
    expect(setup).toContain("getPipPin.urls");
    expect(setup).toContain("isPinnedGetPip(");
    expect(setup).toContain("--retries");
    const repair = read("installer/build/repair-runtime.ps1");
    // The installed repair runs only the get-pip the build recorded: the size, SHA-256 and versioned address come from
    // resources\toolchain\toolchain-packs.json (written from the official source at build time), the shipped copy is
    // tried first, a download is checked the same way, and a file that does not match is deleted and never run.
    expect(repair).not.toContain("bootstrap.pypa.io");
    expect(repair).not.toContain("/pypa/get-pip/main/");
    expect(repair).toContain("toolchain-packs.json");
    expect(repair).toContain("$packRecord.packs.'get-pip'");
    expect(repair).toContain("function Install-Pip");
    expect(repair).toContain("function Test-GetPipPin");
    expect(repair).toContain("-Algorithm SHA256");
    expect(repair).toContain("not run");
    expect(repair).toMatch(/\$getPipSha256 -match|\^\[0-9a-fA-F\]\{64\}\$/);
    // Nothing is written down as a commit, a digest or an address of get-pip: no pinned file lives in the repository.
    expect(repair).not.toMatch(/pypa\/get-pip\/[0-9a-f]{40}/);
    expect(read("config/toolchain-manifest.json")).not.toMatch(/pypa\/get-pip\/[0-9a-f]{40}/);
    expect(read("config/toolchain-manifest.json")).not.toMatch(/"sha256"/);
  });

  it("retries npm ci inside the Windows pack script", () => {
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(read("scripts/build-windows.cmd")).toContain("build-pipeline.cjs");
    expect(pipeline).toContain("npm cache verify");
    expect(pipeline).toContain("registry.npmjs.org");
  });

  it("installs CPython with python.org plus winget, the ids derived from the series python-fit chose", () => {
    const runtime = read("scripts/python-runtime.cjs");
    // No typed series: the winget id is built from the chosen series and every allowed older one.
    expect(runtime).toContain("`Python.Python.${seriesOf(entry)}`");
    const codeOf = (text: string) =>
      text
        .split(/\r?\n/)
        .filter((line) => !/^\s*(#|\/\/|\*|\/\*)/.test(line))
        .join("\n");
    expect(codeOf(runtime)).not.toMatch(/Python\.Python\.3\.1\d/);
    expect(runtime).toContain("curl.exe");
    const helper = read("installer/build/install-python.ps1");
    expect(helper).toContain("curl.exe");
    expect(helper).toContain("Python.Python.");
    // The comments may show an example id; the code lines name no series.
    expect(codeOf(helper)).not.toMatch(/Python\.Python\.3\.1\d/);
    expect(helper).toContain("function Install-WingetPython");
  });
});

describe("paths are portable", () => {
  it("uses no hardcoded drive or user paths in build and runtime scripts", () => {
    const files = [
      "scripts/build-windows.cmd",
      "scripts/setup-python.cjs",
      "scripts/check-environment.cjs",
      "scripts/ensure-electron.cjs",
      "electron-builder.yml",
    ];
    for (const file of files) {
      const source = read(file);
      expect(source, `${file} must not hardcode a drive path`).not.toMatch(
        /[A-Z]:\\(?!Windows)[A-Za-z]/,
      );
      expect(source, `${file} must not hardcode a user profile`).not.toMatch(/Users\\[A-Za-z]/);
    }
  });
});

describe("environment check is actionable", () => {
  const script = read("scripts/check-environment.cjs");

  it("checks every pinned kernel package individually", () => {
    expect(script).toContain("kernel");
    expect(script).toContain("Python package: ");
    expect(script).toContain("importlib.metadata");
  });

  it("verifies the SQLite module the FRIDAY database needs", () => {
    expect(script).toContain("import sqlite3");
  });

  it("offers an idempotent automatic repair", () => {
    expect(script).toContain("--fix");
    expect(pkg.scripts["check:env:fix"]).toContain("--fix");
  });

  it("never ends on a generic failure line", () => {
    expect(script).not.toContain("required component(s) missing. Install them and re-run");
    expect(script).toContain("installed:");
    expect(script).toContain("required:");
    expect(script).toContain("source:");
  });

  it("never calls a tool that is not installed on this run optional or a warning", () => {
    expect(script).not.toContain("optional here");
    // WARN exists only for rows that compare this PC with its plan or describe the PC itself (folder location,
    // long paths, the models on disk, the recorded install places, the video driver of a non-NVIDIA GPU, the VC++ version,
    // the "This PC's setup plan" rows that say no plan can be read); a TOOL that is not
    // installed is never one (the toolchain rows are required or notice-tier, never `warn`). The offline wheelhouse
    // row compares the staged pack.bin of the Setup EXE with config/wheelhouse.lock.json: a packaging plan, not a tool.
    expect(
      [
        ...script.matchAll(
          /name: "([^"]+)",\s*(?:\/\/[^\n]*\n\s*)*(?:phase: probes\.planRowPhase\([\s\S]*?\}\),\s*)?required: false,\s*warn: true/g,
        ),
      ].map((m) => m[1]),
    ).toEqual([
      "Offline wheelhouse in the Setup EXE",
      "FRIDAY folder location",
      "Windows long paths",
      "ONNX Runtime build (cpu, gpu, directml)",
      "llama.cpp backend (cuda, vulkan, cpu)",
      "This PC since setup",
      "Speech and chat models",
      "TESSDATA_PREFIX points at a folder without eng.traineddata",
      "Visual C++ runtime version",
      "Install destinations",
      "Install places (inventory)",
      "Python runtime repair (Setup)",
      "Vulkan runtime (vulkan-1.dll)",
    ]);
    // 18 named rows above plus the per-drive disk rows, built in one loop (D09).
    expect(script.match(/warn: true/g)).toHaveLength(19);
    expect(script).toContain("SKIPPED");
    expect(script).toContain("const notRequiredBecause");
  });

  it("reads UTF-16 tool output (wsl.exe) without a NUL after every letter", () => {
    // Run 40146815028 printed "D e f a u l t   V e r s i o n" for WSL 2.
    expect(script).toMatch(/\.replace\(\/\\u0000\/g, ""\)/);
  });

  it("prints no skipped, optional or offered row when a tool is absent (hosted CI): a row is a component this PC carries", () => {
    const { spawnSync } = require("node:child_process");
    const run = spawnSync(process.execPath, [path.join(root, "scripts/check-environment.cjs")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CI: "1", GITHUB_ACTIONS: "true", FRIDAY_PREFETCH: "" },
      timeout: 120_000,
    });
    const out = `${run.stdout}\n${run.stderr}`;
    expect(out).not.toMatch(/\bWARN\b/);
    expect(out).not.toContain("optional here");
    expect(out).not.toContain("optional, not installed");
    // A tool that IS installed never carries the "not installed" reason.
    for (const line of out.split("\n")) {
      if (/^PASS\s/.test(line)) expect(line).not.toContain("not installed on this run");
    }
    // R10: nothing this PC does not get is printed (it is data in --json and the plan decisions): no skipped line at all.
    expect(out).not.toMatch(/\bskipped\b/i);
    expect(out).not.toMatch(/not installed on this run/);
    // What is printed names the fix of every row that needs one.
    for (const line of out.split("\n"))
      if (/^MISSING\s/.test(line)) expect(out).toMatch(/fix:\s+npm run /);
  }, 130_000);

  it("is wired into the Windows build script", () => {
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(read("scripts/build-windows.cmd")).toContain("build-pipeline.cjs");
    expect(pipeline).toContain("scripts/setup-python.cjs");
    expect(pipeline).toContain("scripts/init-runtime.cjs");
    expect(pipeline).toContain("scripts/check-environment.cjs --fix");
  });

  it("probes and fills the same live venv the running app launches", () => {
    const pythonRuntime = read("scripts/python-runtime.cjs");
    const init = read("scripts/init-runtime.cjs");
    const env = read("scripts/check-environment.cjs");
    expect(pythonRuntime).toContain("friday-root.cjs");
    expect(pythonRuntime).toContain("targetVenvPython");
    expect(pythonRuntime).toContain("VOICE_PACKAGES");
    expect(pythonRuntime).toContain("faster-whisper");
    expect(pythonRuntime).toContain("edge-tts");
    expect(pythonRuntime).toContain("CAPABILITY_PACKAGES");
    expect(init).toContain("resolveVenvPython");
    expect(init).toContain("installBundledModel");
    expect(init).toContain("restoreCheckoutCollisions");
    expect(init).toContain("resolveKernelSource");
    expect(env).toContain("resolveVenvPython");
    expect(env).toContain("VOICE_PACKAGES");
    expect(env).toContain("capabilityNames = new Set(capPins.map");
    expect(env).toContain("requirements-capabilities.txt");
    expect(env).toContain("capabilitiesRequired");
    expect(env).toContain("FRIDAY falls back to SQLite memory");
    expect(read("installer/build/repair-runtime.ps1")).toContain("requirements-capabilities.txt");
    expect(read("installer/build/repair-runtime.ps1")).toContain(
      "function Install-CapabilityExtras",
    );
    expect(read("scripts/verify-build.cjs")).toContain("requirements-capabilities.txt");
    expect(read("scripts/setup-windows.ps1")).toContain("Gyan.FFmpeg");
    expect(read("scripts/setup-windows.ps1")).toContain("tesseract-ocr.tesseract");
    expect(read("scripts/setup-windows.ps1")).toContain("UB-Mannheim.TesseractOCR");
    expect(read("scripts/setup-windows.ps1")).toContain("Test-TesseractPresent");
  });
});

describe("uninstall data contract", () => {
  const nsh = read("installer/build/installer.nsh");
  const flow = read("electron/dev-workflow.cjs");

  it("keeps the data folder when the delete checkbox is not ticked", () => {
    // The only unconditional root deletion must sit inside the delete branch.
    const deleteBranch = nsh.slice(
      nsh.indexOf('${If} $FridayUnMode == "delete"'),
      nsh.indexOf('${Else}\n      DetailPrint "Keeping the FRIDAY data folder'),
    );
    expect(deleteBranch).toContain('RMDir /r /REBOOTOK "$FridayUnRoot"');
    expect(nsh.match(/RMDir \/r[^\n]*"\$FridayUnRoot"/g) || []).toHaveLength(1);
    expect(nsh).toContain('DeleteRegValue HKCU "Software\\FRIDAY" "InstallPath"');
  });

  it("rescues a data folder that lives inside the program folder before it is wiped", () => {
    expect(nsh).toContain("LAST-LINE DATA GUARD");
    expect(nsh).toContain('Rename "$FridayUnRoot" "$4"');
    expect(nsh).toContain('WriteRegStr HKCU "Software\\FRIDAY" "WorkspacePath" "$4"');
  });

  it("removes every trace only in delete mode", () => {
    expect(nsh).toContain('DeleteRegKey HKCU "Software\\FRIDAY"');
    expect(nsh).toContain("Remove-Item -LiteralPath");
  });

  it("cuts self-development branches from the fetched remote tip", () => {
    expect(flow).toContain('await git(["fetch", "--prune", remote, base], cwd)');
    expect(flow).toContain("const resolved = await resolveBase(cwd, base);");
    expect(flow).toContain('["checkout", "-b", branch, start]');
  });
});

describe("INSTALL.md owner command map", () => {
  it("names every Windows CMD pack and repair script that package.json exposes", () => {
    const install = read("INSTALL.md");
    const named = [
      "setup",
      "setup:python",
      "setup:electron",
      "init:runtime",
      "check:env",
      "check:env:fix",
      "doctor",
      "verify:env",
      "repair:env",
      "verify:boot",
      "verify:install",
      "build:win",
      "build:win:dir",
      "desktop:start",
      "desktop:dev",
      "clean:cache",
      "sign:win",
      "validate:local",
    ];
    for (const name of named) {
      expect(pkg.scripts[name], name).toBeTruthy();
      expect(install, name).toContain(`npm run ${name}`);
    }
    expect(install).toContain("scripts\\build-windows.cmd");
    expect(install).toContain("scripts\\install-python-deps.cmd");
    expect(install).toContain("git clone https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT.git");
    const releaseVersion = require(
      path.join(root, "scripts/release-engine.cjs"),
    ).readCanonicalIdentity({
      root,
    }).releaseVersion;
    expect(install).toContain(`release\\FRIDAY-Setup-${releaseVersion}.exe`);
  });
});

describe("keep-mode uninstall never loses data to a failed move", () => {
  const nsh = () => read("installer/build/installer.nsh").replace(/\r\n/g, "\n");
  const macro = () => {
    const text = nsh();
    const start = text.indexOf("!macro customUnInstall");
    return text.slice(start, text.indexOf("!macroend", start));
  };

  it("stops before the program folder is removed when the data folder could not be moved out", () => {
    const body = macro();
    const guardAt = body.indexOf("LAST-LINE DATA GUARD");
    const moveAt = body.indexOf('Rename "$FridayUnRoot" "$4"', guardAt);
    expect(guardAt).toBeGreaterThan(0);
    expect(moveAt).toBeGreaterThan(guardAt);
    // The proof comes after both move attempts and before the pointer is re-pointed at the new home.
    const stillThere = body.indexOf('${If} ${FileExists} "$FridayUnRoot\\*.*"', moveAt);
    const repoint = body.indexOf(
      'WriteRegStr HKCU "Software\\FRIDAY" "WorkspacePath" "$4"',
      moveAt,
    );
    expect(stillThere).toBeGreaterThan(moveAt);
    expect(stillThere).toBeLessThan(repoint);
    const branch = body.slice(stillThere, body.indexOf("${EndIf}", stillThere));
    // A visible, silent-safe message, then Abort: the uninstall stops and the unconditional RMDir /r $INSTDIR never runs.
    expect(branch).toMatch(/MessageBox MB_OK\|MB_ICONSTOP ".*\$FridayUnRoot.*" \/SD IDOK/);
    expect(branch).toMatch(/^\s*Abort\s*$/m);
    // The branch only reports and stops: it moves, deletes and re-points nothing.
    expect(branch).not.toMatch(/RMDir|Delete |WriteRegStr|Rename|nsExec/);
    // Nothing that removes files runs between the move attempt and the guard.
    const between = body.slice(moveAt, stillThere);
    expect(between).not.toMatch(/RMDir|Delete /);
    // The guard comes before every removal in the macro, so a stopped uninstall removes nothing.
    expect(body.indexOf("Abort", moveAt)).toBeLessThan(body.indexOf("RMDir", moveAt));
  });

  it("keeps the move guard in the uninstaller pass and out of the installer pass", () => {
    const text = nsh();
    const unGuard = text.indexOf("!ifdef BUILD_UNINSTALLER");
    expect(text.indexOf("LAST-LINE DATA GUARD")).toBeGreaterThan(unGuard);
    expect(text.indexOf("!macro customUnInstall")).toBeGreaterThan(unGuard);
  });

  it("never lets an uninstall RMDir name a data, shared or backed-up folder of the root", () => {
    const { NEVER_DELETED } = require(path.join(root, "electron", "friday-contract.cjs")) as {
      NEVER_DELETED: string[];
    };
    expect(NEVER_DELETED).toEqual(
      expect.arrayContaining(["memory", "database", "models", "config"]),
    );
    const lines = macro()
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^RMDir\b/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const target = /^RMDir\s+(?:\/r\s+)?(?:\/REBOOTOK\s+)?"([^"]+)"/.exec(line)?.[1] ?? "";
      expect(target, line).not.toBe("");
      const rest = /^\$FridayUnRoot\\(.+)$/.exec(target)?.[1];
      if (rest !== undefined) {
        // Only FRIDAY Test's own profile may be removed beneath the root, and only by a real uninstall: the old
        // uninstaller an in-place update runs first (${isUpdated}) keeps it.
        // Two plain RMDirs (empty only, never /r) remove FRIDAY's own leftovers: the safety-copy folder and the log folder.
        if (/^RMDir\s+"/.test(line) && ["backup", "logs"].includes(rest.toLowerCase())) continue;
        expect(rest.toLowerCase(), line).toBe("profiles\\test");
        const before = macro().slice(0, macro().indexOf(line));
        // And only on the owner's "Delete all FRIDAY data" choice: a keep-data uninstall keeps it.
        expect(before.lastIndexOf('${AndIf} $FridayUnMode == "delete"'), line).toBeGreaterThan(
          before.lastIndexOf('${If} "${PRODUCT_NAME}" == "FRIDAY Test"'),
        );
        expect(before.lastIndexOf("${IfNot} ${isUpdated}"), line).toBeGreaterThan(
          before.lastIndexOf('${If} "${PRODUCT_NAME}" == "FRIDAY Test"'),
        );
        expect(
          before.lastIndexOf('${If} "${PRODUCT_NAME}" == "FRIDAY Test"'),
          line,
        ).toBeGreaterThan(0);
      } else if (target === "$FridayUnRoot") {
        // The whole root goes only on the confirmed delete path.
        const at = macro().indexOf(line);
        const before = macro().slice(0, at);
        expect(before.lastIndexOf('${If} $FridayUnMode == "delete"'), line).toBeGreaterThan(
          before.lastIndexOf('${If} $FridayUnMode == "keep"'),
        );
        expect(before.lastIndexOf('${If} $FridayUnMode == "delete"'), line).toBeGreaterThan(0);
      } else {
        expect(target, line).toMatch(/^\$(INSTDIR|APPDATA|LOCALAPPDATA|TEMP)\b/);
        const segments = target
          .split("\\")
          .slice(1)
          .map((s) => s.toLowerCase());
        if (target.startsWith("$INSTDIR")) {
          // Under the program folder only: the unpacked resources and the Setup-built runtime.
          expect(["resources\\app.asar.unpacked", "runtime"], line).toContain(segments.join("\\"));
        }
      }
    }
  });
});

describe("the full uninstall leaves no TESSDATA_PREFIX that points at a removed folder", () => {
  const nsh = read("installer/build/installer.nsh");
  const sweep = nsh.indexOf('RMDir /r "$LOCALAPPDATA\\FRIDAY"');
  const clear = nsh.indexOf('ReadRegStr $0 HKCU "Environment" "TESSDATA_PREFIX"');

  it("reads the user variable after the per-user folder sweep and clears it only inside FRIDAY's folder, once it is gone", () => {
    expect(sweep).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(sweep);
    const block = nsh.slice(clear, nsh.indexOf("${EndIf}", nsh.indexOf("SendMessage", clear)) + 8);
    expect(block).toContain('StrCpy $1 "$LOCALAPPDATA\\FRIDAY\\"');
    expect(block).toContain('${AndIfNot} ${FileExists} "$0\\*.*"');
    expect(block).toContain('DeleteRegValue HKCU "Environment" "TESSDATA_PREFIX"');
    expect(block).toContain('"STR:Environment"');
    // the owner's own value is never matched: no other prefix is compared
    expect(nsh.match(/"Environment" "TESSDATA_PREFIX"/g)?.length).toBe(2);
  });

  it("is inside the uninstaller only (the install pass never touches the variable)", () => {
    const uninstallerStart = nsh.indexOf("!ifdef BUILD_UNINSTALLER");
    expect(uninstallerStart).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(uninstallerStart);
  });
});
