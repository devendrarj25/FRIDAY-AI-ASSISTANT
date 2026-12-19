/**
 * A tool added by data that no package manager carries (Tectonic) installs through its own record in
 * config/agent-toolkit.json: the newest official release, checked against the vendor's digest, unpacked into FRIDAY's
 * folder. Its entry says `"toolkit": true` instead of a manual note, so the Install Manager row has an Install button
 * and never reads "By hand". The flag is kept only when that record exists, and it can never name a command or URL.
 * Probe folders with a `*` (Ruby*-x64, ImageMagick*) are matched against the folders that exist before they go on
 * PATH or are searched by Doctor. Fixtures only; nothing here reads the real PC. Windows behaviour is unverified.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const ext = require_(path.join(root, "electron/install-extensions.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const managedPath = require_(path.join(root, "electron/managed-path.cjs"));

const tectonic = {
  id: "Tectonic",
  category: "Developer Tools",
  cmd: "tectonic",
  toolkit: true,
  url: "https://github.com/tectonic-typesetting/tectonic",
};

describe("the toolkit route of a tool added by data", () => {
  it("the shipped Tectonic entry installs through its toolkit record and carries no step by hand", () => {
    const shipped = JSON.parse(
      readFileSync(path.join(root, "config/install-extensions.json"), "utf8"),
    );
    const entry = shipped.tools.find((t: { id: string }) => t.id === "Tectonic");
    expect(entry.toolkit).toBe(true);
    expect(entry.manual).toBeUndefined();
    const ids = ext.toolkitIdsOf(path.join(root, "config/agent-toolkit.json"));
    expect(ids.has("Tectonic")).toBe(true);

    toolchain.syncExtensions("");
    const row = toolchain.toolById("Tectonic");
    expect(row.toolkit).toBe(true);
    expect(row.manual).toBeUndefined();
    // the record the installer resolves from is the digest-checked GitHub release unpacked into FRIDAY's folder
    expect(row.archiveBin).toBe("tectonic.exe");
    const road = toolchain.withToolkitPin(row, {
      ok: true,
      url: "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip",
      sha256: "a".repeat(64),
      version: "0.17.0",
    });
    expect(road.sha256).toBe("a".repeat(64));
    expect(toolchain.syncExtensions("").problems).toEqual([]);
  });

  it("toolkit counts as an install route only with a record, and only as true", () => {
    expect(ext.validate(tectonic, { toolkitIds: new Set(["Tectonic"]) }).tool).toMatchObject({
      id: "Tectonic",
      toolkit: true,
      required: false,
    });
    expect(ext.validate(tectonic, { toolkitIds: new Set(["fd"]) }).reason).toMatch(
      /no install record/,
    );
    // the installer finds the record by its exact name, so another case is refused, never left without an install
    expect(
      ext.validate({ ...tectonic, id: "TECTONIC" }, { toolkitIds: new Set(["Tectonic"]) }).reason,
    ).toMatch(/no install record/);
    expect(ext.validate({ ...tectonic, toolkit: "yes" }).reason).toMatch(/toolkit must be true/);
    expect(ext.validate({ ...tectonic, toolkit: undefined }).reason).toMatch(
      /needs winget, npm, pip or a manual note/,
    );
  });

  it("loadExtensions checks the flag against the agent-kit file next to the shipped list", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ext-kit-"));
    try {
      const shippedFile = path.join(dir, "install-extensions.json");
      writeFileSync(
        shippedFile,
        JSON.stringify({ tools: [tectonic, { ...tectonic, id: "Nope", cmd: "nope" }] }),
      );
      writeFileSync(
        path.join(dir, "agent-toolkit.json"),
        JSON.stringify({ prefetch: [{ id: "Tectonic", install: { archive: "zip" } }] }),
      );
      const loaded = ext.loadExtensions({ shippedFile, categories: [], taken: new Set() });
      expect(loaded.tools.map((t: { id: string }) => t.id)).toEqual(["Tectonic"]);
      expect(loaded.problems).toEqual([
        expect.objectContaining({ id: "Nope", reason: expect.stringMatching(/no install record/) }),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the owner's own list takes the flag only for a tool the agent-kit file records", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ext-user-"));
    try {
      const kit = path.join(dir, "kit.json");
      mkdirSync(path.join(dir, "config"), { recursive: true });
      writeFileSync(kit, JSON.stringify({ onDemand: [{ id: "Tectonic", install: {} }] }));
      const context = { categories: [], taken: new Set<string>(), toolkitFile: kit };
      expect(ext.addUserTool(dir, { ...tectonic, id: "Other", cmd: "other" }, context)).toEqual({
        ok: false,
        error: expect.stringMatching(/no install record/),
      });
      expect(
        ext.addUserTool(dir, tectonic, { ...context, toolkitFile: path.join(dir, "missing.json") }),
      ).toEqual({ ok: false, error: "agent-toolkit.json could not be read" });
      expect(ext.addUserTool(dir, tectonic, context)).toEqual({ ok: true, id: "Tectonic" });
      const saved = JSON.parse(readFileSync(ext.userFileOf(dir), "utf8"));
      expect(saved.tools[0]).toMatchObject({ id: "Tectonic", toolkit: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("probe folders with a * are real folders before they are used", () => {
  const dirs: Record<string, string[]> = {
    "C:\\": ["Ruby34-x64", "Ruby40-x64", "Windows"],
    "C:\\PF": ["ImageMagick-7.1.2-Q16-HDRI", "Other"],
  };
  const readdir = (d: string) => {
    const hit = dirs[d];
    if (!hit) throw new Error("no folder");
    return hit;
  };

  it("expandProbeDir matches each * segment, newest name first, and drops a pattern nothing matches", () => {
    expect(managedPath.expandProbeDir("C:\\Ruby*-x64\\bin", readdir)).toEqual([
      "C:\\Ruby40-x64\\bin",
      "C:\\Ruby34-x64\\bin",
    ]);
    expect(managedPath.expandProbeDir("C:\\PF\\ImageMagick*", readdir)).toEqual([
      "C:\\PF\\ImageMagick-7.1.2-Q16-HDRI",
    ]);
    expect(managedPath.expandProbeDir("C:\\Nothing*\\bin", readdir)).toEqual([]);
    expect(managedPath.expandProbeDir("C:\\Tools", readdir)).toEqual(["C:\\Tools"]);
  });

  it("toolkitProbeDirs keeps the pattern for the scan and expands it only when asked", () => {
    const entry = { probe: { dirs: ["%SystemDrive%\\Ruby*-x64\\bin", "%NOPE%\\X"] } };
    const env = { SystemDrive: "C:" };
    expect(managedPath.toolkitProbeDirs(entry, env)).toEqual(["C:\\Ruby*-x64\\bin"]);
    expect(managedPath.toolkitProbeDirs(entry, env, { expand: true, readdir })).toEqual([
      "C:\\Ruby40-x64\\bin",
      "C:\\Ruby34-x64\\bin",
    ]);
  });

  it("PATH gets the matched folder, never the pattern", () => {
    const toolkit = {
      prefetch: [
        { id: "Ruby", probe: { dirs: ["%SystemDrive%\\Ruby*-x64\\bin"] } },
        { id: "ImageMagick", probe: { dirs: ["%ProgramFiles%\\ImageMagick*"] } },
      ],
    };
    const got = managedPath.machineToolDirs({
      env: { SystemDrive: "C:", ProgramFiles: "C:\\PF" },
      platform: "win32",
      toolkit,
      readdir,
      exists: () => true,
    });
    expect(got).toContain("C:\\Ruby40-x64\\bin");
    expect(got).toContain("C:\\PF\\ImageMagick-7.1.2-Q16-HDRI");
    expect(got.some((d: string) => d.includes("*"))).toBe(false);
  });

  it("Doctor searches the matched folders of a toolkit probe, not the pattern as text", () => {
    const source = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
    expect(source).toContain(
      "managedPathApi.toolkitProbeDirs(entry, process.env, { expand: true })",
    );
    expect(source).not.toContain("managedPathApi.toolkitProbeDirs(entry, process.env),");
  });
});
