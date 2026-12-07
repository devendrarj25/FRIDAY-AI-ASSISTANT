import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

describe("a long chat skips the work for rows that are off screen", () => {
  it("rows above the newest twelve use content-visibility:auto with a remembered size and a clip margin", () => {
    const rule = css.match(
      /\.friday-chat-messages > div > :not\(:nth-last-child\(-n \+ 12\)\) \{([^}]*)\}/,
    );
    expect(rule, "the long-history rule exists").not.toBeNull();
    const body = rule![1]!;
    expect(body).toContain("content-visibility: auto");
    expect(body).toMatch(/contain-intrinsic-block-size:\s*auto\s+5rem/);
    // The bubble's hover halo reaches past the row: paint containment must not cut it.
    expect(body).toContain("overflow-clip-margin");
  });

  it("the newest rows stay exact: the follow-the-stream logic never reads an estimated height", () => {
    expect(css).not.toMatch(
      /\.friday-chat-messages > div > :(last-child|nth-last-child\(-n \+ ?1[0-2]?\))[^{]*\{[^}]*content-visibility/,
    );
  });
});
