/**
 * Proof for this pass:
 *
 *  1. the GitHub connector really declares write actions, and the state-changing
 *     ones are write/exec tier so brain/action-risk.ts gates them;
 *  2. "import from GitHub" reuses the ONE capability install path — the IPC
 *     handler calls the same installCapabilityPayload() the file import uses;
 *  3. the skill forge asks for a single approval that names the destination
 *     (local only vs also pushed to a repo).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { actionNeedsApproval } from "../../src/lib/friday/brain/action-risk";
import { updatesSource } from "./helpers/updates-source";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("GitHub connector write actions", () => {
  const source = read("electron/connectors.cjs");

  it("declares real read and write actions on the Contents API", () => {
    for (const action of ["list-contents", "read-file", "put-file", "create-repo"])
      expect(source).toContain(`"${action}"`);
    expect(source).toContain("api.github.com/repos");
    expect(source).toContain("/user/repos");
  });

  it("keeps writes above the safe tier, so every mode pauses for approval", () => {
    const put = source.slice(source.indexOf('"put-file"'));
    expect(put.slice(0, 200)).toContain('risk: "write"');
    const create = source.slice(source.indexOf('"create-repo"'));
    expect(create.slice(0, 200)).toContain('risk: "exec"');
    expect(actionNeedsApproval("write", "auto")).toBe(true);
    expect(actionNeedsApproval("exec", "auto")).toBe(true);
  });
});

describe("import from GitHub reuses the file-import install path", () => {
  const main = read("electron/main.cjs");

  it("routes both sources through installCapabilityPayload", () => {
    expect(main).toContain('ipcMain.handle("capabilities:install-file"');
    expect(main).toContain('ipcMain.handle("capabilities:install-github"');
    // one declaration + file import + GitHub import of one named file + every folder, zip, git and address of any kind.
    expect(main.match(/function installCapabilityPayload\(/g)?.length).toBe(1);
    expect(
      main.match(/installCapabilityPayload\((?:payload, hint|found\.packs, tree)/g),
    ).toHaveLength(4);
  });

  it("fetches manifests through the connector, not a second HTTP client", () => {
    const handler = main.slice(main.indexOf('ipcMain.handle("capabilities:install-github"'));
    const body = handler.slice(0, handler.indexOf("ipcMain.handle", 10));
    expect(body).toContain('connectors.callConnector(root, "github", "read-file"');
    expect(body).toContain('"list-contents"');
    expect(body).toContain("attachSiblingSkillCode");
    // An item of any kind brings its helper and data files, so it goes the way Clone repo goes, connector included.
    expect(body).toContain("return installToolRepository(target, kind)");
    const sources = main.slice(main.indexOf("function toolSources()"));
    const staged = sources.slice(0, sources.indexOf("\n}\n"));
    expect(staged).toContain('connectors.callConnector(root, "github", action');
    expect(staged).toContain('github("list-contents", folder)');
    expect(staged).toContain('github("read-file", file)');
  });

  it("is exposed on the preload bridge and the renderer wrapper", () => {
    expect(read("electron/preload.cjs")).toContain("capabilities:install-github");
    expect(read("electron/preload.cjs")).toContain("capabilities:install-skill-zip");
    expect(read("electron/preload.cjs")).toContain("capabilities:install-skill-folder");
    expect(read("electron/preload.cjs")).toContain("capabilities:install-skill-git");
    expect(read("electron/preload.cjs")).toContain("capabilities:install-tool-zip");
    expect(read("electron/preload.cjs")).toContain("capabilities:install-tool-folder");
    expect(read("electron/preload.cjs")).toContain("capabilities:install-tool-git");
    expect(read("src/lib/friday/marketplace.ts")).toContain(
      "export async function installFromGithub",
    );
    expect(read("src/lib/friday/marketplace.ts")).toContain(
      "export async function installSkillZip",
    );
    expect(read("src/lib/friday/marketplace.ts")).toContain("export async function installToolZip");
    expect(read("electron/tool-lifecycle.cjs")).toContain("createRequire");
    expect(read("electron/tool-pack.cjs")).toContain("prepareToolsOnly");
    expect(read("src/components/friday/CapabilityImport.tsx")).toContain("installFromGithub");
  });
});

describe("skill forge destination choice", () => {
  const forge = read("src/lib/friday/brain/skill-forge.ts");

  it("offers keep-in-FRIDAY vs also-push, under one approval", () => {
    expect(forge).toContain("publishTo?: string");
    // The push is part of the one question the forge asks; there is no second submission for it.
    expect(forge).toContain("It is also pushed to ${repo} on GitHub.");
    expect(forge.match(/governance\.submit\(/g)?.length).toBe(1);
    expect(forge).toContain("connector.github.put-file");
  });

  it("writes skills through chat.complete and refuses to install a silent stub", () => {
    const engine = read("src/lib/friday/brain/tool-forge-packs.ts");
    expect(forge).toContain('forgeNamed("skills", "skillId"');
    expect(engine).toContain("kernelApi.chat.complete");
    expect(engine).toContain("the coder model did not answer");
    expect(engine).toContain("the coder model did not return a run() skill");
    expect(engine).not.toMatch(/stub/i);
  });

  it("gives the owner the choice in the Skill forge panel", () => {
    expect(read("src/components/friday/brain/SkillForgePanel.tsx")).toContain(
      "Also push to GitHub",
    );
  });
});

describe("updates panel reports current and latest version", () => {
  const panel = updatesSource();

  it("shows installed version, latest version, channel, changelog and manual check", () => {
    expect(panel).toContain('<Fact label="Installed">');
    expect(panel).toContain('<Fact label="Newest found">');
    expect(panel).toContain('<Fact label="Channel">');
    expect(panel).toContain("APP_VERSION_LABEL");
    expect(panel).toContain("Update channel");
    expect(panel).toContain("What's new");
    expect(panel).toContain("githubCheck()");
  });
});
