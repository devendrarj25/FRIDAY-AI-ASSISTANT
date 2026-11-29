/**
 * Two release-path contracts of the shared build pipeline:
 *
 * 1. A certificate handed over as FRIDAY_PFX (what the friday-build action passes) signs the installer INLINE: the
 *    electron-builder environment carries it as CSC_LINK, which the inline signer scripts/no-sign.cjs reads, so
 *    latest.yml and the block map are written from the signed file. Before, only the later sign-hook phase signed it
 *    and the update metadata no longer matched.
 * 2. friday-bundle.json names the commit of the tree that was built (git HEAD, or the commit the caller passes), not
 *    GITHUB_SHA, which is the commit a workflow was started on.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");

type Env = Record<string, string | undefined>;
const pipeline = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  builderChildEnv: (options: { sign?: string }, env: Env) => Env;
  signingRequested: (options: { sign?: string }, env: Env) => boolean;
  certificatePath: (env: Env) => string;
  manifestArgs: (
    options: { caller: string; channel: string; commit?: string },
    input: { version: string; env?: object },
  ) => string[];
};
const manifest = require_(path.join(ROOT, "scripts/release-manifest.cjs")) as {
  commitOf: (env: Env, cwd?: string) => string | null;
};

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("a FRIDAY_PFX certificate signs the installer inline", () => {
  const pfx = "C:\\keys\\friday.pfx";

  it("hands FRIDAY_PFX and its password to electron-builder as CSC_LINK and CSC_KEY_PASSWORD", () => {
    const env = { FRIDAY_PFX: pfx, FRIDAY_PFX_PASSWORD: "pw", PATH: "/usr/bin" };
    const child = pipeline.builderChildEnv({ sign: "auto" }, env);
    expect(child["CSC_LINK"]).toBe(pfx);
    expect(child["CSC_KEY_PASSWORD"]).toBe("pw");
    // the caller's own environment is never edited
    expect(env).not.toHaveProperty("CSC_LINK");
  });

  it("keeps a CSC_LINK or WIN_CSC_LINK the caller already set, and its own password", () => {
    const own = pipeline.builderChildEnv(
      { sign: "auto" },
      { CSC_LINK: "D:\\a.pfx", CSC_KEY_PASSWORD: "a", FRIDAY_PFX: pfx, FRIDAY_PFX_PASSWORD: "b" },
    );
    expect(own["CSC_LINK"]).toBe("D:\\a.pfx");
    expect(own["CSC_KEY_PASSWORD"]).toBe("a");
    const win = pipeline.builderChildEnv({ sign: "auto" }, { WIN_CSC_LINK: "D:\\w.pfx" });
    expect(win["CSC_LINK"]).toBeUndefined();
    expect(win["WIN_CSC_LINK"]).toBe("D:\\w.pfx");
  });

  it("sign off still removes every certificate name, FRIDAY_PFX included", () => {
    const off = pipeline.builderChildEnv(
      { sign: "off" },
      { FRIDAY_PFX: pfx, FRIDAY_PFX_PASSWORD: "pw", PATH: "/usr/bin" },
    );
    expect(off["CSC_LINK"]).toBeUndefined();
    expect(off["FRIDAY_PFX"]).toBeUndefined();
    expect(off["CSC_KEY_PASSWORD"]).toBeUndefined();
    expect(off["PATH"]).toBe("/usr/bin");
  });

  it("no certificate stays an honest unsigned build", () => {
    const env = { PATH: "/usr/bin", CSC_LINK: "" };
    expect(pipeline.signingRequested({ sign: "auto" }, env)).toBe(false);
    expect(pipeline.builderChildEnv({ sign: "auto" }, env)["CSC_LINK"]).toBe("");
  });

  it("the request check, the hook and electron-builder agree on which names carry a certificate", () => {
    for (const name of ["CSC_LINK", "WIN_CSC_LINK", "FRIDAY_PFX"]) {
      expect(pipeline.certificatePath({ [name]: pfx }), name).toBe(pfx);
      expect(pipeline.signingRequested({ sign: "auto" }, { [name]: pfx }), name).toBe(true);
      expect(pipeline.signingRequested({ sign: "off" }, { [name]: pfx }), name).toBe(false);
    }
  });

  it("the inline signer sees the certificate in that environment (it signs, it does not skip)", async () => {
    const child = pipeline.builderChildEnv({ sign: "auto" }, { FRIDAY_PFX: pfx });
    const saved = { ...process.env };
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void logs.push(String(line)));
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => void logs.push(String(line)));
    try {
      delete process.env["WIN_CSC_LINK"];
      process.env["CSC_LINK"] = child["CSC_LINK"] ?? "";
      // No Windows SDK at these roots: the signer reports the certificate it was given and that signtool is missing,
      // instead of "skipping inline signing" as if no certificate existed.
      process.env["ProgramFiles(x86)"] = path.join(os.tmpdir(), "friday-no-sdk-x86");
      process.env["ProgramFiles"] = path.join(os.tmpdir(), "friday-no-sdk");
      const sign = (
        require_(path.join(ROOT, "scripts/no-sign.cjs")) as {
          default: (c: { path: string }) => Promise<void>;
        }
      ).default;
      await sign({ path: "C:\\out\\FRIDAY-Setup-1.2.5.8.exe" });
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
    expect(logs.join("\n")).toContain("CSC_LINK set but signtool.exe was not found");
    expect(logs.join("\n")).not.toContain("skipping inline signing");
  });
});

describe("the build record names the commit that was built", () => {
  const gitOk = hasCommand("git");

  it.runIf(gitOk)("prefers git HEAD of the built tree over GITHUB_SHA", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-commit-"));
    temp.push(dir);
    const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "friday-test@local");
    git("config", "user.name", "FRIDAY test");
    git("config", "commit.gpgsign", "false");
    fs.writeFileSync(path.join(dir, "a.txt"), "a");
    git("add", "a.txt");
    git("commit", "-q", "-m", "a");
    const head = git("rev-parse", "HEAD").stdout.trim();
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.commitOf({ GITHUB_SHA: "f".repeat(40) }, dir)).toBe(head);
  });

  it("falls back to GITHUB_SHA only where there is no git checkout", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-nogit-"));
    temp.push(dir);
    const saved = process.env["GIT_CEILING_DIRECTORIES"];
    process.env["GIT_CEILING_DIRECTORIES"] = path.dirname(dir);
    try {
      expect(manifest.commitOf({ GITHUB_SHA: "ABCDEF1234567" }, dir)).toBe("abcdef1234567");
      expect(manifest.commitOf({}, dir)).toBeNull();
    } finally {
      if (saved === undefined) delete process.env["GIT_CEILING_DIRECTORIES"];
      else process.env["GIT_CEILING_DIRECTORIES"] = saved;
    }
  });

  it("the pipeline passes the commit it was given to release-manifest, and nothing when it has none", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const withCommit = pipeline.manifestArgs(
      { caller: "test", channel: "test", commit: sha },
      { version: "1.2.5.8-test.1", env: { GITHUB_ACTIONS: "true" } },
    );
    expect(withCommit.slice(-2)).toEqual(["--commit", sha]);
    const none = pipeline.manifestArgs(
      { caller: "release", channel: "production", commit: "" },
      { version: "1.2.5.8", env: { GITHUB_ACTIONS: "true" } },
    );
    expect(none).not.toContain("--commit");
    const notHex = pipeline.manifestArgs(
      { caller: "release", channel: "production", commit: "main; rm -rf /" },
      { version: "1.2.5.8", env: {} },
    );
    expect(notHex).not.toContain("--commit");
  });

  it("release-manifest reads --commit and refuses a value that is not a commit id", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/release-manifest.cjs"), "utf8");
    const cli = source.slice(source.indexOf("if (require.main === module)"));
    expect(cli).toContain('const commit = flag("commit")');
    expect(cli).toContain("is not a commit id");
    expect(cli).toContain("...(commit ? { commit: commit.toLowerCase() } : {})");
  });
});
