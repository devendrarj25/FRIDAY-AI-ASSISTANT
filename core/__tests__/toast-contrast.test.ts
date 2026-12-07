/**
 * Popup and notification-list contrast. The corner popups sit on --popover and the list on --popover (glass menu) or
 * --sidebar. Every text pair there reads at 4.5:1 in all four theme combinations (Glass and Classic, dark and light),
 * with and without High contrast, and the stylesheet keeps the :root prefix that stops the popup library's own grey
 * description colour from winning a specificity tie.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COLOR_COMBOS, contrastRatio, contrastWithAlpha } from "../../src/lib/friday/appearance";
import { tokensFor } from "./helpers/css-tokens";

const MIN = 4.5;
const css = readFileSync("src/styles.css", "utf8");
const cases = COLOR_COMBOS.flatMap((combo) => [false, true].map((hc) => ({ combo, hc })));
/** What may be drawn on each surface: the list and popups are on --popover; --sidebar carries body and dim text only. */
const SURFACE_TEXT: Record<string, string[]> = {
  "--popover": [
    "--popover-foreground",
    "--foreground",
    "--muted-foreground",
    "--primary",
    "--accent",
    "--destructive",
    "--warning",
    "--success",
    "--info",
  ],
  "--sidebar": ["--sidebar-foreground", "--foreground", "--muted-foreground"],
};

describe("popup and notification list text", () => {
  it.each(cases)("$combo.id (high contrast $hc): every pair reads at 4.5:1", ({ combo, hc }) => {
    const t = tokensFor(combo.mode, combo.accent, hc);
    const fails: string[] = [];
    for (const [bg, texts] of Object.entries(SURFACE_TEXT)) {
      for (const fg of texts) {
        if (!t[fg] || !t[bg]) continue;
        const ratio = contrastRatio(t[fg], t[bg]);
        if (ratio < MIN) fails.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
      }
    }
    // The popup description: foreground at 82% over the popup surface.
    const description = contrastWithAlpha(t["--foreground"] ?? "", t["--popover"] ?? "", 0.82);
    if (description < MIN) fails.push(`toast description: ${description.toFixed(2)}`);
    // The popup action button.
    const action = contrastRatio(t["--primary-foreground"] ?? "", t["--primary"] ?? "");
    if (action < MIN) fails.push(`toast action: ${action.toFixed(2)}`);
    expect(fails).toEqual([]);
  });

  it("the popup colours are written with the :root prefix so the library cannot win a tie", () => {
    for (const part of ["[data-title]", "[data-description]", "[data-button][data-action]"]) {
      expect(css).toContain(`:root [data-sonner-toaster] [data-sonner-toast] ${part} {`);
    }
    expect(css).toContain(":root [data-sonner-toaster] [data-sonner-toast] {");
  });

  it("the popup host follows the app's colour mode and the list sits on the popover surface", () => {
    const sonner = readFileSync("src/components/ui/sonner.tsx", "utf8");
    expect(sonner).toMatch(/theme=\{/);
    const centre = readFileSync("src/components/friday/NotificationCenter.tsx", "utf8");
    expect(centre).toContain("bg-popover");
    expect(centre).not.toContain("bg-sidebar");
    expect(centre).not.toContain("text-muted-foreground/70");
  });
});
