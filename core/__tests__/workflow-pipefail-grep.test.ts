/**
 * shellcheck 0.12 (SC2337) flags `cmd | grep -q` under pipefail: grep may exit early and the writer then fails, so the
 * answer is a race. PR Validation's static job fetches the newest shellcheck, so no workflow step may pipe into grep -q/-m/-L.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const files = [
  ...readdirSync(path.join(root, ".github/workflows")).map((f) => `.github/workflows/${f}`),
  ...readdirSync(path.join(root, ".github/actions")).map((d) => `.github/actions/${d}/action.yml`),
].filter((f) => f.endsWith(".yml"));

describe("workflow shell steps", () => {
  it("never pipe into grep -q, -m or -L (use a here-string or a comparison)", () => {
    const bad: string[] = [];
    for (const file of files) {
      readFileSync(path.join(root, file), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/\|\s*grep\s+-[a-zA-Z]*[qmL]/.test(line)) bad.push(`${file}:${i + 1}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
