/**
 * One answer to "what may an update touch": program is replaced by a package,
 * shared keeps the owner's additions, data is never replaced or deleted. The
 * importer, the update safety net and the storage janitor all read it.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const contract = require("../../electron/friday-contract.cjs");
const safety = require("../../electron/update-safety.cjs");
const storage = require("../../electron/storage-manager.cjs");
const importer = require("../../electron/importer.cjs");
const rootUpdate = require("../../scripts/update-root.cjs");
const archive = require("../../scripts/update-root-archive.cjs");

const { OWNERSHIP } = contract;
const kinds = ["program", "shared", "data"] as const;

describe("ownership contract", () => {
  it("puts every top-level folder in exactly one class", () => {
    const seen = new Map<string, string>();
    for (const kind of kinds) {
      for (const name of OWNERSHIP[kind] as string[]) {
        expect(seen.has(name), `${name} is in ${seen.get(name)} and ${kind}`).toBe(false);
        seen.set(name, kind);
      }
    }
  });

  it("classifies every canonical folder of the FRIDAY root", () => {
    for (const name of contract.NAMES as string[]) {
      expect(contract.ownerOf(name), `${name} has no owner class`).not.toBeNull();
    }
    for (const extra of ["brain-data", "conversations", "backup"]) {
      expect(contract.ownerOf(extra)).toBe("data");
    }
  });

  it("only ever lets an update replace the program", () => {
    expect(contract.ownerOf("app/FRIDAY.exe")).toBe("program");
    expect(contract.ownerOf("memory/long_term/a.json")).toBe("data");
    expect(contract.ownerOf("Models/x.gguf")).toBe("shared");
    expect(contract.ownerOf("somewhere-new/file")).toBeNull();
    for (const name of contract.NEVER_DELETED as string[]) {
      expect(OWNERSHIP.program).not.toContain(name);
    }
  });

  it("is the list every update path uses", () => {
    // The app's backup covers more than a rollback puts back whole: his chats (state), voice choices, words and tools too.
    expect(safety.PROTECTED).toEqual(
      expect.arrayContaining([
        ...OWNERSHIP.backedUp,
        "state",
        "preferences",
        "glossary",
        "data",
        "tools",
      ]),
    );
    for (const name of OWNERSHIP.backedUp)
      expect(OWNERSHIP.data.concat(OWNERSHIP.shared)).toContain(name);
    expect([...safety.MUST_PRESERVE].sort()).toEqual([...contract.NEVER_DELETED].sort());
    // The janitor empties only the temporary parts of these four; the rest it may never touch.
    const swept = new Set(["temporary", "cache", "updates", "logs", "installer"]);
    for (const name of [...OWNERSHIP.data, ...OWNERSHIP.shared]) {
      if (swept.has(name)) expect(storage.PROTECTED_AREAS, name).not.toContain(name);
      else expect(storage.PROTECTED_AREAS, name).toContain(name);
    }
  });

  it("keeps the owner's data when a source update carries a file at the same path", () => {
    for (const name of OWNERSHIP.data as string[]) {
      expect(importer.isUserData(`${name}/anything.json`), name).toBe(true);
    }
    // Code and configuration that ship in the repo still update.
    for (const name of ["src", "electron", "kernel", "models", "config", "skills"]) {
      expect(importer.isUserData(`${name}/file.ts`), name).toBe(false);
    }
  });

  it("is ONE definition for the CMD update: PROTECTED_AREAS covers every data and backed-up folder, and names no stranger", () => {
    const tops = new Set<string>(
      rootUpdate.PROTECTED_AREAS.flatMap((a: { paths: string[] }) =>
        a.paths.map((p) => p.split("/")[0]),
      ),
    );
    for (const name of [...OWNERSHIP.data, ...OWNERSHIP.backedUp] as string[]) {
      expect(
        tops.has(name),
        `${name} is owner data in the contract but not in PROTECTED_AREAS`,
      ).toBe(true);
    }
    // Every place PROTECTED_AREAS names is a contract folder or a documented extra with its reason.
    const known = new Set<string>([
      ...OWNERSHIP.data,
      ...OWNERSHIP.backedUp,
      ...OWNERSHIP.shared,
      ...Object.keys(contract.UPDATE_EXTRAS).map((k) => k.split("/")[0]),
    ]);
    for (const top of tops) expect(known.has(top), `${top} is in PROTECTED_AREAS only`).toBe(true);
    // Every documented extra is really protected, with its full path, and says why.
    const listed = rootUpdate.PROTECTED_AREAS.flatMap(
      (a: { paths: string[] }) => a.paths,
    ) as string[];
    for (const [extra, reason] of Object.entries(contract.UPDATE_EXTRAS) as [string, string][]) {
      expect(reason.length, extra).toBeGreaterThan(5);
      expect(
        listed.some((p) => extra === p || extra.startsWith(`${p}/`)),
        `${extra} is documented as protected but not in PROTECTED_AREAS`,
      ).toBe(true);
    }
    // The credential store is copied into every snapshot, like the release backup does.
    const copied = new Set<string>(
      rootUpdate.PROTECTED_AREAS.filter((a: { copy: boolean }) => a.copy).flatMap(
        (a: { paths: string[] }) => a.paths.map((p) => p.split("/")[0]),
      ),
    );
    for (const name of OWNERSHIP.backedUp as string[]) {
      expect(
        copied.has(name),
        `${name} is backed up by the release path but not copied by the CMD snapshot`,
      ).toBe(true);
    }
  });

  it("one write guard: the contract, the importer and the archive route agree on every owner path", () => {
    const sample = [
      ...(OWNERSHIP.data as string[]).map((n) => `${n}/x.json`),
      "resources/voices/me.wav",
      "Resources/Voices/me.wav",
    ];
    for (const rel of sample) {
      expect(contract.isOwnerData(rel), rel).toBe(true);
      expect(importer.isUserData(rel), rel).toBe(true);
      expect(archive.isOwnerPath(rel), rel).toBe(true);
    }
    for (const rel of [
      "resources/app.ico",
      "src/app.ts",
      "config/kernel.yaml",
      "electron/main.cjs",
    ]) {
      expect(contract.isOwnerData(rel), rel).toBe(false);
      expect(archive.isOwnerPath(rel), rel).toBe(false);
    }
  });
});
