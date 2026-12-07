/** The Visual C++ runtime row is a notice, never a required component: no false alarm on a PC without the system copy. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("providers: Visual C++ runtime row", () => {
  it("is not required, like the WebView2 row", () => {
    const text = readFileSync(
      path.resolve(import.meta.dirname, "../../electron/providers.cjs"),
      "utf8",
    );
    const block = text.slice(
      text.indexOf('id: "vcredist"'),
      text.indexOf("detectWebView2Component()", text.indexOf('id: "vcredist"')),
    );
    expect(block).toContain("required: false");
    expect(block).not.toContain("required: true");
  });
});
