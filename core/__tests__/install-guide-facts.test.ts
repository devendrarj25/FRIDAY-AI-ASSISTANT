import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * INSTALL.md is the owner's one guide from setup to uninstall. This pins the structure other documents cite
 * (sections 5.3, 12.1, 12.5, 16.1) and the facts the console and the update code really print, and that every
 * in-page link lands on a heading. No network, no Windows.
 */
const root = path.resolve(__dirname, "..", "..");
const guide = fs.readFileSync(path.join(root, "INSTALL.md"), "utf8");
const text = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

describe("INSTALL.md structure and facts", () => {
  it("every in-page link lands on a heading", () => {
    const outsideFences = guide.replace(/```[\s\S]*?```/g, "");
    const slugs = new Set(
      outsideFences
        .split("\n")
        .filter((line) => /^#{1,6} /.test(line))
        .map((line) => slug(line.replace(/^#{1,6} /, ""))),
    );
    const links = [...outsideFences.matchAll(/\]\(#([^)]+)\)/g)].map((match) => match[1] ?? "");
    expect(links.length).toBeGreaterThan(30);
    expect(links.filter((link) => !slugs.has(link))).toEqual([]);
  });

  it("keeps the section numbers other documents cite", () => {
    for (const heading of [
      "### 5.3 Run setup",
      "### 5.4 Run Doctor",
      "### 5.5 Build the EXE",
      "### 12.1 From inside the app (the normal way)",
      "### 12.5 Update the whole FRIDAY folder from GitHub",
      "### 16.1 What `npm run setup` does inside",
      "#### 16.9.1 Folder rules and Portable details",
      "## 18. FAQ",
    ]) {
      expect(guide, heading).toContain(heading);
    }
  });

  it("describes the build as finished: no key press, a saved result, an install guide", () => {
    expect(guide).not.toMatch(/press any key/i);
    expect(guide).toContain("release\\BUILD-RESULT.txt");
    expect(guide).toContain("runtime\\last-build-result.txt");
    expect(guide).toContain("INSTALL GUIDE");
    expect(guide).toContain("READY TO INSTALL FRIDAY");
    for (const cmd of ["build-windows.cmd", "setup-windows.cmd", "update-root.cmd"]) {
      expect(text(`scripts/${cmd}`).toLowerCase()).not.toMatch(/^\s*pause\b/m);
    }
  });

  it("names every Doctor check, build phase and update step count the scripts use", () => {
    expect(guide).toContain("`doctor 10/10`");
    expect(guide).toContain("`update N/8`");
    const pipeline = text("scripts/build-pipeline.cjs");
    for (const phase of [
      "prepare-environment",
      "verify-versions",
      "stage-toolchain",
      "build-renderer",
      "package",
      "packaged-requires",
      "sign-hook",
      "manifest",
      "verify-artifacts",
      "verify-boot",
      "readiness",
      "packaged-self-check",
      "installer-smoke",
    ]) {
      expect(pipeline, phase).toContain(`"${phase}"`);
      expect(guide, phase).toContain(`\`${phase}\``);
    }
  });

  it("lists every update:root option and exit code the script defines", () => {
    const script = text("scripts/update-root.cjs");
    for (const flag of [
      "--check",
      "--keep-local",
      "--discard-local",
      "--branch",
      "--remote",
      "--root",
      "--build",
    ]) {
      expect(script, flag).toContain(flag);
      expect(guide, flag).toContain(`\`${flag}`);
    }
    const exits = guide.match(/\| [0-5]\s+\| [^\n]*\n/g) ?? [];
    expect(exits.length).toBeGreaterThanOrEqual(6);
  });

  it("covers public and private repositories in the app, with the UI labels that exist", () => {
    for (const label of [
      "Use the official FRIDAY repository",
      "Test connection",
      "Check for updates",
      "Restore my data from before the update",
      "Run the previous installer",
      "Keep this version",
    ]) {
      expect(guide, label).toContain(label);
    }
    expect(guide).toContain("Contents: Read-only");
    expect(guide).toContain("safeStorage");
  });

  it("has a section for each kind of PC", () => {
    for (const kind of ["NVIDIA", "AMD", "Intel Arc", "Hybrid laptop", "CPU only", "ARM64"]) {
      expect(guide, kind).toContain(kind);
    }
  });
});
