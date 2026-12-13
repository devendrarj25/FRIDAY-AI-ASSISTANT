import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyPronunciations,
  BUILTIN_PRONUNCIATIONS,
  sanitizePronunciations,
} from "../../src/lib/friday/voice-engine/text-normalizer";

const ROOT = path.join(__dirname, "..", "..");
const map = JSON.parse(
  fs.readFileSync(path.join(ROOT, "config", "voice", "pronunciation-map.json"), "utf8"),
) as { builtin: Record<string, string>; limits: Record<string, number> };
const vectors = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, "core", "fixtures", "voice-eval", "pronunciation-vectors.json"),
    "utf8",
  ),
) as { cases: Array<{ text: string; owner: Record<string, string>; expected: string }> };

describe("the one shared pronunciation map", () => {
  it("is the file the renderer's built-in table comes from", () => {
    expect(BUILTIN_PRONUNCIATIONS).toEqual(map.builtin);
    expect(Object.keys(map.builtin).length).toBeGreaterThan(10);
  });

  it("answers every shared vector the way the kernel does", () => {
    for (const row of vectors.cases) {
      expect(applyPronunciations(row.text, sanitizePronunciations(row.owner)), row.text).toBe(
        row.expected,
      );
    }
  });

  it("keeps the owner's limits from the shared file", () => {
    const long = "x".repeat(map.limits["writtenChars"]! + 1);
    expect(sanitizePronunciations({ [long]: "a", good: "b", same: "same", empty: " " })).toEqual({
      good: "b",
    });
    const many = Object.fromEntries(
      Array.from({ length: map.limits["maxEntries"]! + 20 }, (_, i) => [`w${i}`, `v${i}`]),
    );
    expect(Object.keys(sanitizePronunciations(many)).length).toBe(map.limits["maxEntries"]);
  });

  it("is read by the kernel front end before Lekhani (source contract)", () => {
    const code = fs.readFileSync(path.join(ROOT, "kernel", "voice_text_frontend.py"), "utf8");
    expect(code).toContain("pronunciation-map.json");
    expect(code.indexOf("apply_pronunciations(_EMOJI.sub")).toBeGreaterThan(0);
    expect(code.indexOf("apply_pronunciations(_EMOJI.sub")).toBeLessThan(
      code.indexOf("lekhani_translit.get()"),
    );
  });
});
