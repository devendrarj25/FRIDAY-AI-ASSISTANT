/**
 * A Windows drive path ("C:/friday") means nothing off Windows: joined onto the working directory it created a stray
 * folder named `C:` in the repository. Off Windows the atomic writers refuse such a path before any folder is made.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const atomic = require_(path.resolve(import.meta.dirname, "../../scripts/atomic-json.cjs"));

describe.skipIf(process.platform === "win32")("atomic writers and Windows drive paths", () => {
  it("refuse a drive path and leave no folder behind", () => {
    const target = "C:/friday-guard-check/runtime/state.json";
    expect(() => atomic.atomicWriteJson(target, { a: 1 })).toThrow(/Windows drive path/);
    expect(() => atomic.updateJson(target, () => ({ a: 1 }))).toThrow(/Windows drive path/);
    expect(existsSync(path.resolve("C:"))).toBe(false);
  });
});
