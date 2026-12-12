import { describe, expect, it } from "vitest";
import { withWindowsRetry } from "./helpers/windows-rm-retry-setup";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

describe("Windows cleanup retry for recursive removals", () => {
  it("adds the temp-dir retry to a bare recursive removal on win32", () => {
    expect(withWindowsRetry({ recursive: true, force: true }, "win32")).toEqual(TEMP_RM_OPTIONS);
  });
  it("keeps the caller's own numbers", () => {
    expect(
      withWindowsRetry({ recursive: true, maxRetries: 10, retryDelay: 200 }, "win32"),
    ).toMatchObject({
      maxRetries: 10,
      retryDelay: 200,
    });
  });
  it("leaves other platforms and non-recursive calls untouched", () => {
    const bare = { recursive: true, force: true };
    expect(withWindowsRetry(bare, "linux")).toBe(bare);
    expect(withWindowsRetry(bare, "darwin")).toBe(bare);
    const file = { force: true };
    expect(withWindowsRetry(file, "win32")).toBe(file);
    expect(withWindowsRetry(undefined, "win32")).toBeUndefined();
  });
});
