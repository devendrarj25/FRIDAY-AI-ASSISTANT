/** Voice rows show which source served the installed files (src/lib/friday/installer-fit.ts `servedLine`). */
import { describe, expect, it } from "vitest";
import { rowView, servedLine } from "../../src/lib/friday/installer-fit";
import { FIXED_NOW, fakeRow } from "./helpers/installer-catalog-fixtures";

describe("servedLine", () => {
  it("words the known source on a voice row", () => {
    expect(servedLine({ kind: "voice-model", servedFrom: "official source" })).toBe(
      "from the official source",
    );
  });

  it("is empty when unknown, absent or on another kind", () => {
    expect(servedLine({ kind: "voice-model", servedFrom: null })).toBeNull();
    expect(servedLine({ kind: "voice-model" })).toBeNull();
    expect(servedLine({ kind: "voice-model", servedFrom: "elsewhere" })).toBeNull();
    expect(servedLine({ kind: "voice-model", servedFrom: "FRIDAY release" })).toBeNull();
    expect(servedLine({ kind: "tool", servedFrom: "official source" })).toBeNull();
  });

  it("reaches the row view", () => {
    const row = fakeRow({ kind: "voice-model", servedFrom: "official source" });
    expect(rowView(row, new Map(), FIXED_NOW).servedLine).toBe("from the official source");
    expect(rowView(fakeRow(), new Map(), FIXED_NOW).servedLine).toBeNull();
  });
});
