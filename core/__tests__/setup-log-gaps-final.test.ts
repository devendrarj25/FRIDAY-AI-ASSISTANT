/**
 * Gaps from the owner's real setup and Doctor logs: the SQLite row names its program, one fact is one line, and the
 * closing line keeps transferred bytes apart from unpacked size.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");

describe("SQLite names its program inside the tools zip", () => {
  it("the catalog row has archiveBin sqlite3.exe, so the official address is usable", () => {
    const toolchain = require_("../../electron/toolchain.cjs") as {
      toolById: (id: string) => { archiveBin?: string } | undefined;
    };
    expect(toolchain.toolById("SQLite")?.archiveBin).toBe("sqlite3.exe");
  });
});

describe("one fact, one line when the newest copy is already first", () => {
  it("the 'official installer did not finish' line is not printed after 'is used first from now on'", () => {
    const src = readFileSync(path.join(root, "scripts/prefetch-toolkit.cjs"), "utf8");
    expect(src).toMatch(/result\.vendorUpdateFailed && frontLogged\) \{/);
  });
});

describe("the closing line keeps transferred and unpacked bytes apart", () => {
  const notices = require_("../../scripts/setup-notices.cjs") as {
    closingLines: (o: Record<string, unknown>) => string[];
  };
  const tallies = {
    weights: { counts: { bytes: 4_200_000_000 } },
    "node-deps": { counts: { bytes: 0, unpacked: 1_500_000_000 } },
  };
  it("downloaded is only what crossed the network; unpacked is named separately", () => {
    const [line] = notices.closingLines({ tallies, env: {}, width: 200 });
    expect(line).toBe("Downloaded this run 4.2 GB; unpacked on disk 1.5 GB");
  });
  it("a run with nothing unpacked prints the same line as before", () => {
    const [line] = notices.closingLines({
      tallies: { weights: { counts: { bytes: 4_200_000_000 } } },
      env: {},
      width: 200,
    });
    expect(line).toBe("Downloaded this run 4.2 GB");
  });
});
