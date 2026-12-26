/**
 * The folder the setup CMD runs in is the FRIDAY folder, so the owner's own settings and keys can sit in
 * `<checkout>\config`. They must stay out of git and out of the installer, and the Python environment must land
 * where the installed app looks for it. Text-level checks; nothing is packed or run.
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..", "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const STATE_FILES = [
  "build-root",
  "capabilities",
  "capability-packs",
  "connectors",
  "dev-changesets",
  "first-run",
  "friday-camera",
  "friday-preferences",
  "friday-screen-vision",
  "friday-settings",
  "friday-storage",
  "github",
  "install-extensions.user",
  "mcp-servers",
  "provider-access",
  "provider-endpoints",
  "provider-keys",
  "voice-ear-usage",
].map((n) => `${n}.json`);
const { packList, classOf } = createRequire(import.meta.url)(
  "../../electron/friday-contract.cjs",
) as { packList: (top: string) => string[]; classOf: (rel: string) => { kind: string } };

describe("owner state in a checkout used as the FRIDAY folder", () => {
  it("keeps every state file out of the installer: config/ is a list of FRIDAY's own names, and none of his is on it", () => {
    const packed = packList("config");
    expect(packed).not.toContain("**/*");
    for (const file of STATE_FILES) {
      expect(packed, file).not.toContain(file);
      expect(classOf(`config/${file}`).kind, file).toBe("settings");
    }
    for (const folder of ["user/**", "security/**", "connector-imports/**"])
      expect(packed, folder).not.toContain(folder);
    // The build reads this very list.
    const yml = read("electron-builder.yml");
    for (const line of packed) expect(yml, line).toContain(`- "${line}"`);
  });

  it.skipIf(!existsSync(path.join(root, ".git")))(
    "keeps every state file out of git, also one nobody listed, while the shipped config stays tracked",
    () => {
      const his = [
        ...STATE_FILES,
        ...STATE_FILES.map((file) => `${file}.bak`),
        "a-name-nobody-listed.json",
        "user/rules.json",
        "security/grants.json",
      ].map((file) => `config/${file}`);
      const hers = [
        "kernel.yaml",
        "friday-version.json",
        "toolchain-versions.json",
        "download-hosts.json",
      ].map((file) => `config/${file}`);
      const said = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], {
        cwd: root,
        input: [...his, ...hers].join("\n"),
        encoding: "utf8",
      });
      expect(said.stdout.trim().split(/\r?\n/)).toEqual(his);
    },
  );

  it("names every config file the app writes (the list cannot drift from the code)", () => {
    const code = [
      "credentials",
      "capabilities",
      "capability-packs",
      "mcp-servers",
      "main",
      "connectors",
      "dev-workflow",
      "friday-paths",
      "build-channel",
    ]
      .map((n) => read(`electron/${n}.cjs`))
      .join("\n");
    for (const file of [
      "provider-keys.json",
      "friday-settings.json",
      "friday-preferences.json",
      "capabilities.json",
      "capability-packs.json",
      "mcp-servers.json",
      "voice-ear-usage.json",
      "connectors.json",
    ]) {
      expect(code, file).toContain(file.replace(".json", ""));
      expect(STATE_FILES).toContain(file);
    }
  });
});

describe("the Python environment follows the same folder", () => {
  it("is placed in <folder>\\runtime\\.venv for the setup CMD folder, not only for a recorded one", () => {
    const src = read("scripts/python-runtime.cjs");
    const fn = src.slice(
      src.indexOf("function selectedRuntimeParent"),
      src.indexOf("function targetVenvParent"),
    );
    expect(fn).toContain("workspaceRootOrDev({ record: false })");
    expect(fn).toContain("layout(picked.root).runtime");
  });
});
