/**
 * The GitHub token must live in the canonical credential store only — never in
 * config/github.json, and never handed back to the renderer.
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const credentials = require("../../electron/credentials.cjs");
const sync = require("../../electron/github-sync.cjs");

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cred-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const githubConfig = () =>
  JSON.parse(fs.readFileSync(path.join(root, "config", "github.json"), "utf8"));

describe("GitHub credential storage", () => {
  it("stores the token outside config.json, under security/credentials", async () => {
    const saved = await sync.writeConfig(root, { repo: "owner/name", token: "ghp_secret" });
    expect(saved.ok).toBe(true);
    expect(githubConfig().token).toBeUndefined();
    expect(JSON.stringify(githubConfig())).not.toContain("ghp_secret");
    expect(fs.existsSync(credentials.secretsFile(root))).toBe(true);
    expect(sync.readConfig(root).token).toBe("ghp_secret");
  });

  it("never exposes the token to the renderer, only whether one is stored", async () => {
    await sync.writeConfig(root, { repo: "owner/name", token: "ghp_secret" });
    const shown = sync.publicConfig(sync.readConfig(root));
    expect(shown.hasToken).toBe(true);
    expect((shown as Record<string, unknown>)["token"]).toBeUndefined();
  });

  it("migrates a token found in a historical config file and erases it there", async () => {
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "config", "github.json"),
      JSON.stringify({ repo: "owner/name", token: "ghp_legacy" }),
    );
    // Readable at once; the move into the encrypted store finishes in the background.
    expect(sync.readConfig(root).token).toBe("ghp_legacy");
    await sync.whenAdopted(root);
    expect(githubConfig().token).toBeUndefined();
    expect(credentials.getSecret(root, "github.token")).toBe("ghp_legacy");
  });

  it("clears the token when an empty value is saved", async () => {
    await sync.writeConfig(root, { repo: "owner/name", token: "ghp_secret" });
    await sync.writeConfig(root, { token: "" });
    expect(sync.readConfig(root).token).toBe("");
    expect(sync.publicConfig(sync.readConfig(root)).hasToken).toBe(false);
  });

  it("keeps Settings → General GitHub token on the same credential store", () => {
    const general = fs.readFileSync(
      path.join(process.cwd(), "src/components/friday/settings/GeneralSettings.tsx"),
      "utf8",
    );
    const updates = fs.readFileSync(
      path.join(process.cwd(), "src/components/friday/settings/GithubUpdates.tsx"),
      "utf8",
    );
    expect(general).toContain("githubSetConfig");
    expect(general).not.toContain('setField("githubToken")');
    expect(updates).toContain("githubSetConfig");
    // Settings → Updates has its own read-only credential; the plain token is Friday Hub's.
    expect(updates).toContain("patch({ updateToken: token }");
    expect(updates).toContain("patch({ updateToken: null }");
    expect(updates).not.toContain("patch({ token");
    expect(updates).not.toMatch(/next\.token\s*=/);
  });
});

describe("github.json survives a torn write", () => {
  it("keeps the connected repo and channel from the last good copy when the file is cut off", async () => {
    await sync.writeStoredConfig(root, { repo: "owner/name", updateChannel: "test" });
    await sync.writeStoredConfig(root, { lastCheck: 1 });
    const file = sync.configFile(root);
    fs.writeFileSync(file, '{"repo": "owner/na'); // a power cut in the middle of a plain write
    const read = sync.readConfig(root);
    expect(read.repo).toBe("owner/name");
    expect(read.updateChannel).toBe("test");
  });

  it("writes through a temporary file, so the config is never truncated in place", async () => {
    await sync.writeStoredConfig(root, { repo: "owner/name" });
    await sync.writeStoredConfig(root, { lastCheck: 2 });
    expect(fs.existsSync(`${sync.configFile(root)}.bak`)).toBe(true);
    expect(
      fs.readdirSync(path.dirname(sync.configFile(root))).filter((n) => n.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("drops the rolling copy that still held a historical token once it is migrated", async () => {
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    fs.writeFileSync(
      sync.configFile(root),
      JSON.stringify({ repo: "owner/name", token: "ghp_legacy" }),
    );
    sync.readConfig(root);
    await sync.whenAdopted(root);
    expect(fs.existsSync(`${sync.configFile(root)}.bak`)).toBe(false);
    expect(fs.readFileSync(sync.configFile(root), "utf8")).not.toContain("ghp_legacy");
  });
});

describe("the release checksum list: a fetch failure is not 'unverified'", () => {
  const assets = [
    { name: "friday-update.json", url: "https://example.invalid/friday-update.json", apiUrl: "" },
  ];
  const downloader = require("../../electron/resilient-download.cjs");

  it("says unreadable (and retries once) when the fetch fails, missing only when no manifest asset exists", async () => {
    const original = downloader.followRedirects;
    let calls = 0;
    downloader.followRedirects = async () => {
      calls += 1;
      throw new Error("network down");
    };
    try {
      const failed = await sync.readReleaseManifest({ repo: "owner/name" }, assets);
      expect(failed.status).toBe("unreadable");
      expect(calls).toBe(2);
      const none = await sync.readReleaseManifest({ repo: "owner/name" }, []);
      expect(none.status).toBe("missing");
    } finally {
      downloader.followRedirects = original;
    }
  });

  it("recovers on the retry and reports ok", async () => {
    const original = downloader.followRedirects;
    let calls = 0;
    downloader.followRedirects = async () => {
      calls += 1;
      if (calls === 1) throw new Error("blip");
      return { ok: true, json: async () => ({ assets: [{ name: "a.exe", sha256: "ab" }] }) };
    };
    try {
      const got = await sync.readReleaseManifest({ repo: "owner/name" }, assets);
      expect(got.status).toBe("ok");
      expect(sync.expectedChecksum(got.manifest, "a.exe")).toBe("ab");
    } finally {
      downloader.followRedirects = original;
    }
  });
});
