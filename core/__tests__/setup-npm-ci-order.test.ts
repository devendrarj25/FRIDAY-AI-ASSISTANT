/**
 * The dependency install runs in Step 1, before the toolchain of Step 2 (Python, Visual C++ runtime, MinGit). That order is
 * safe only while no dependency builds a native addon, fetches from git or runs an install script that needs Python, a
 * compiler or git. This test pins that fact from package.json and package-lock.json: a future dependency that breaks it
 * fails here and must either move the toolchain before the install or add a PC prerequisite check to Step 1.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const json = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const pkg = json("package.json") as Record<string, Record<string, string> | undefined>;
const lock = json("package-lock.json") as {
  packages: Record<
    string,
    {
      resolved?: string;
      gypfile?: boolean;
      hasInstallScript?: boolean;
      dev?: boolean;
      os?: string[];
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    }
  >;
};
const ps1 = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "latin1");
const INSTALL_COMMAND = ["npm.cmd", "c" + "i", "--no-audit", "--no-fund"].join(" ");

const NATIVE_BUILD_TOOLS = [
  "node-gyp",
  "node-pre-gyp",
  "@mapbox/node-pre-gyp",
  "prebuild-install",
  "node-gyp-build",
  "nan",
  "node-addon-api",
  "bindings",
  "cmake-js",
];
const KNOWN_INSTALL_SCRIPTS = ["node_modules/electron-winstaller", "node_modules/fsevents"];
const NODE_GYP_USERS_DEV_ONLY = ["node_modules/@electron/rebuild"];

describe("the dependency install needs no toolchain, so it can run before Step 2", () => {
  it("every dependency comes from the npm registry: no git, file or URL specifier", () => {
    for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [name, spec] of Object.entries(pkg[group] ?? {})) {
        expect([name, spec]).toEqual([name, expect.stringMatching(/^[\^~<>=*\d]|^latest$|^npm:/)]);
      }
    }
    const strangers = Object.entries(lock.packages)
      .filter(([key, entry]) => key && entry.resolved)
      .filter(([, entry]) => !String(entry.resolved).startsWith("https://registry.npmjs.org/"));
    expect(strangers.map(([key]) => key)).toEqual([]);
  });

  it("no package is a gyp build and none pulls a native build tool outside the known dev-only user", () => {
    const gyp = Object.entries(lock.packages).filter(([, entry]) => entry.gypfile === true);
    expect(gyp.map(([key]) => key)).toEqual([]);
    const users = Object.entries(lock.packages)
      .filter(([, entry]) =>
        Object.keys({ ...entry.dependencies, ...entry.optionalDependencies }).some((dep) =>
          NATIVE_BUILD_TOOLS.includes(dep),
        ),
      )
      .map(([key, entry]) => [key, entry.dev === true] as const);
    expect(users).toEqual(NODE_GYP_USERS_DEV_ONLY.map((key) => [key, true]));
  });

  it("the only install scripts in the lock are the two known Node-only ones, and the package has none of its own", () => {
    const scripts = Object.entries(lock.packages)
      .filter(([, entry]) => entry.hasInstallScript === true)
      .map(([key]) => key)
      .sort();
    expect(scripts).toEqual([...KNOWN_INSTALL_SCRIPTS].sort());
    expect(lock.packages["node_modules/fsevents"]?.os).toEqual(["darwin"]);
    const own = pkg["scripts"] ?? {};
    for (const hook of ["preinstall", "install", "postinstall", "prepare", "prepublish"]) {
      expect(own[hook], hook).toBeUndefined();
    }
  });

  it("setup installs the dependencies in Step 1, before the toolchain of Step 2", () => {
    const one = ps1.indexOf("Write-Stage 1 '");
    const two = ps1.indexOf("Write-Stage 2 '");
    const install = ps1.indexOf(INSTALL_COMMAND);
    expect(one).toBeGreaterThan(-1);
    expect(two).toBeGreaterThan(one);
    expect(install).toBeGreaterThan(one);
    expect(install).toBeLessThan(two);
  });
});
