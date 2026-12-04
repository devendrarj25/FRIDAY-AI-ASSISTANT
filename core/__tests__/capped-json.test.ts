/**
 * scripts/capped-json.cjs: the one size-capped body reader behind python-fit (PyPI) and cap-watch (npm, PyPI, an index
 * page). A declared length over the cap is refused before a byte is read, and a body that lies stops at the cap.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const capped = require_("../../scripts/capped-json.cjs") as {
  DEFAULT_CAP_BYTES: number;
  readCapped: (
    res: Response,
    cap?: number,
    url?: string,
    opts?: { text?: boolean },
  ) => Promise<unknown>;
};

/** A response whose body streams `chunks` of `size` bytes and whose header may lie about the length. */
function streaming(chunks: number, size: number, header?: string) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunks) return controller.close();
      sent += 1;
      controller.enqueue(new Uint8Array(size).fill(0x20));
    },
  });
  return new Response(body, header === undefined ? {} : { headers: { "content-length": header } });
}

describe("readCapped", () => {
  it("reads a JSON body under the cap, and a text body when asked", async () => {
    expect(await capped.readCapped(new Response('{"a":1}'), 100)).toEqual({ a: 1 });
    expect(await capped.readCapped(new Response("<html>x</html>"), 100, "u", { text: true })).toBe(
      "<html>x</html>",
    );
  });

  it("refuses a declared length over the cap before reading", async () => {
    await expect(
      capped.readCapped(streaming(1, 10, "999999"), 1000, "https://x.example/a"),
    ).rejects.toThrow(/x\.example.*too large/);
  });

  it("stops a body without a length, or one that lies, at the cap", async () => {
    await expect(capped.readCapped(streaming(50, 1000), 5000, "u")).rejects.toThrow(/too large/);
    await expect(capped.readCapped(streaming(50, 1000, "10"), 5000, "u")).rejects.toThrow(
      /too large/,
    );
    await expect(capped.readCapped(streaming(50, 1000), 5000, "u", { text: true })).rejects.toThrow(
      /too large/,
    );
  });

  it("has a 32 MiB default and is the one reader python-fit and cap-watch use", () => {
    expect(capped.DEFAULT_CAP_BYTES).toBe(32 * 1024 * 1024);
    const fit = require_("../../scripts/python-fit.cjs") as { readCapped: unknown };
    expect(fit.readCapped).toBe(capped.readCapped);
    for (const file of ["scripts/python-fit.cjs", "scripts/cap-watch.cjs"]) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      expect(text, file).toContain('require("./capped-json.cjs")');
      expect(text, file).not.toMatch(/\bres\.(json|text)\(\)/);
    }
  });
});
