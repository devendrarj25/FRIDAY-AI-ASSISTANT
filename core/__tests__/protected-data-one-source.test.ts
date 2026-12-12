/**
 * One definition of the owner's data. electron/friday-contract.cjs (OWNERSHIP.data, DATA_SUBPATHS, UPDATE_EXTRAS) is the
 * source; the CMD update (PROTECTED_AREAS), the archive route (isOwnerPath), the in-app source update (isProtectedLocal),
 * the importer (isUserData), the storage manager and the installer's uninstall lists all read the same names. This test
 * fails when one of them drifts.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Any = any;
const contract = require_("../../electron/friday-contract.cjs") as Any;
const importer = require_("../../electron/importer.cjs") as Any;
const sourceUpdate = require_("../../electron/source-update.cjs") as Any;
const archive = require_("../../scripts/update-root-archive.cjs") as Any;
const rootUpdate = require_("../../scripts/update-root.cjs") as Any;
const storage = require_("../../electron/storage-manager.cjs") as Any;

const nsh = fs
  .readFileSync(path.resolve(__dirname, "../../installer/build/installer.nsh"), "utf8")
  .replace(/\r\n/g, "\n");

const dataPaths = (): string[] => [
  ...contract.OWNERSHIP.data.map((n: string) => `${n}/some/file.json`),
  ...contract.DATA_SUBPATHS.map((p: string) => `${p}/me.wav`),
];

describe("the owner's data has one definition", () => {
  it("every update path protects every data name and sub-path", () => {
    for (const rel of dataPaths()) {
      expect(contract.isOwnerData(rel), `contract ${rel}`).toBe(true);
      expect(importer.isUserData(rel), `importer ${rel}`).toBe(true);
      expect(archive.isOwnerPath(rel), `archive ${rel}`).toBe(true);
      expect(sourceUpdate.isProtectedLocal(rel), `source update ${rel}`).toBe(true);
    }
    const areas = rootUpdate.PROTECTED_AREAS.flatMap((a: Any) => a.paths) as string[];
    for (const rel of dataPaths()) {
      const top = rel.split("/")[0]!;
      expect(
        areas.some((p) => rel === p || rel.startsWith(`${p}/`) || p === top),
        `CMD update ${rel}`,
      ).toBe(true);
    }
  });

  it("none of them protects program source", () => {
    for (const rel of [
      "src/app.ts",
      "electron/main.cjs",
      "kernel/router.py",
      "resources/app.ico",
      "docs/a.md",
    ]) {
      expect(contract.isOwnerData(rel), rel).toBe(false);
      expect(importer.isUserData(rel), rel).toBe(false);
      expect(archive.isOwnerPath(rel), rel).toBe(false);
      expect(sourceUpdate.isProtectedLocal(rel), rel).toBe(false);
    }
  });

  it("the storage manager never sweeps a data folder it does not clean on purpose", () => {
    const protectedAreas = new Set<string>(storage.PROTECTED_AREAS);
    const swept = new Set<string>([
      "downloads",
      "temporary",
      "cache",
      "logs",
      "updates",
      "backup",
      "backups",
    ]);
    for (const name of contract.OWNERSHIP.data as string[]) {
      if (!swept.has(name)) expect(protectedAreas.has(name), name).toBe(true);
    }
  });

  it("the installer's Delete-all list names every data folder, and its adopted-folder list names only data or shared folders", () => {
    const block = /!macro FridayUnNames Action\n([\s\S]*?)!macroend/.exec(nsh)?.[1] ?? "";
    const names = [...block.matchAll(/\$\{Action\} "([^"]+)"/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(20);
    for (const name of contract.OWNERSHIP.data as string[]) {
      expect(names, `${name} is owner data but the uninstaller's list lacks it`).toContain(name);
    }
    // core, frontend, backend and ai are the older spellings of the layout the list still clears; the source folders never.
    for (const name of ["src", "electron", "kernel", "scripts"]) {
      expect(names, `${name} is a program folder`).not.toContain(name);
    }
    const own = [...new Set([...nsh.matchAll(/FridayUnOwnFolder "([^"]+)"/g)].map((m) => m[1]!))];
    const known = new Set<string>([...contract.OWNERSHIP.data, ...contract.OWNERSHIP.shared]);
    for (const name of own)
      expect(known.has(name), `${name} in the adopted-folder list`).toBe(true);
  });

  it("the installer detects the recorded voices where the contract keeps them", () => {
    for (const sub of contract.DATA_SUBPATHS as string[]) {
      expect(nsh).toContain(`FridayDetectFolder "${sub.replace(/\//g, "\\")}"`);
    }
  });
});
