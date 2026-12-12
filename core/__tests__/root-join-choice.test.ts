/**
 * FRIDAY · Settings > Updates > Update the folder: a diverged Git checkout (your commits and GitHub's both moved) is a
 * choice the owner makes, never one the app makes. Pinned end to end: the panel offers Merge and Rebase only after a check or
 * an update answered "diverged", the pick travels as one word, main asks the owner natively, the worker maps it to the
 * engine's own --merge / --rebase, and the answer says how each side moved.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { describeRootResult } from "../../src/lib/friday/root-update";

const base = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(base, rel), "utf8");

describe("the diverged-checkout choice", () => {
  it("is offered in the result only when the engine said diverged, and never pre-selected", () => {
    const result = read("src/components/friday/settings/updates/RootResult.tsx");
    expect(result).toMatch(/r\.code === 3 && r\.diverged/);
    expect(result).toContain("Merge GitHub into this branch");
    expect(result).toContain("Rebase my commits on GitHub");
    const tab = read("src/components/friday/settings/updates/RootTab.tsx");
    expect(tab).toMatch(/useState<RootJoin \| "">\(""\)/);
    expect(tab).toMatch(/onJoin=\{\(next\) => \{\s*setJoin\(next\);\s*setAsk\(/);
    expect(tab).toMatch(/\.\.\.\(join \? \{ join \} : \{\}\)/);
  });

  it("main accepts only merge or rebase, asks the owner, and the worker maps it to the engine's flags", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(/payload\.join === "merge" \|\| payload\.join === "rebase"/);
    expect(main).toContain("Merge GitHub into this branch?");
    expect(main).toContain("Rebase your commits on GitHub?");
    const worker = read("electron/root-update.cjs");
    expect(worker).toContain('merge: args.join === "merge"');
    expect(worker).toContain('rebase: args.join === "rebase"');
  });

  it("the answer says how many commits each side holds, and the choice is named", () => {
    const text = describeRootResult({ code: 3, diverged: { local: 2, remote: 5 } }, false);
    expect(text).toMatch(/2 of yours, 5 on GitHub/);
    expect(text).toMatch(/Merge or Rebase/);
    expect(describeRootResult({ code: 3, diverged: { local: 2, remote: 5 } }, true)).toMatch(
      /by this check/,
    );
    // Without the counts the engine's own sentence is shown.
    expect(describeRootResult({ code: 3, message: "Your commits moved." }, false)).toBe(
      "Your commits moved.",
    );
  });

  it("an up-to-date folder with a failed build is told as exactly that", () => {
    const failed = describeRootResult(
      { code: 9, upToDate: true, built: false, buildCode: 9 },
      false,
    );
    expect(failed).toMatch(/already on the newest commit, but the build failed \(exit 9\)/);
    expect(failed).not.toMatch(/was updated/);
  });
});
