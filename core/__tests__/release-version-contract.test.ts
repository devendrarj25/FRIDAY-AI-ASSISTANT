/**
 * Official Publish run 38050484488 prepared 1.1.1.2 and then npm test still
 * required the literal line FRIDAY 1.0.1.2. The contract follows the version
 * file. A healed bump must satisfy it. A stale line must not.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const engine = require(path.join(ROOT, "scripts/release-engine.cjs")) as {
  syncDocs: (previous: string, clean: string, options: { root: string }) => string[];
  nextPublicRevision: (version: string) => string;
  readCanonicalIdentity: (options: { root: string }) => { releaseVersion: string };
};

function anchors(version: string) {
  return {
    line: `| Public version | \`${version}\` (\`config/friday-version.json\`), published as GitHub release \`v${version}\``,
    next: `| Next public revision | \`${engine.nextPublicRevision(version)}\``,
  };
}

describe("release version contract", () => {
  it("follows the canonical identity instead of a frozen 1.0.1.2", () => {
    const identity = engine.readCanonicalIdentity({ root: ROOT });
    const text = fs.readFileSync(path.join(ROOT, "FRIDAY_STATE.md"), "utf8").replace(/ +\|/g, " |");
    const expected = anchors(identity.releaseVersion);
    expect(text).toContain(expected.line);
    expect(text).toContain(expected.next);
  });

  it("stamps the public version only after verify, inside stage-toolchain", () => {
    const pipeline = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    const verify = pipeline.indexOf('if (phase === "verify-versions")');
    const stage = pipeline.indexOf('if (phase === "stage-toolchain")');
    const stamp = pipeline.indexOf('["stamp", "--version", options.version]');
    expect(verify).toBeGreaterThan(-1);
    expect(stage).toBeGreaterThan(verify);
    expect(stamp).toBeGreaterThan(stage);
  });

  it("accepts the major bump FRIDAY Release prepared once the notes are healed", () => {
    expect(engine.nextPublicRevision("1.0.1.2")).toBe("1.0.1.3");
    expect(engine.nextPublicRevision("1.1.1.2")).toBe("1.1.1.3");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-version-"));
    const stale = [
      "# FRIDAY — Live State Briefing",
      `${anchors("1.0.1.2").line} (Setup, Portable) |`,
      `${anchors("1.0.1.2").next}, not bumped until the owner asks |`,
      "The four-part example stays (`1.0.0.0`).",
    ].join("\n");
    fs.writeFileSync(path.join(root, "FRIDAY_STATE.md"), stale);
    expect(stale).not.toContain(anchors("1.1.1.2").line);
    engine.syncDocs("1.0.1.2", "1.1.1.2", { root });
    const healed = fs.readFileSync(path.join(root, "FRIDAY_STATE.md"), "utf8");
    expect(healed).toContain(anchors("1.1.1.2").line);
    expect(healed).toContain(anchors("1.1.1.2").next);
    expect(healed).toContain("(`1.0.0.0`)");
  });
});
