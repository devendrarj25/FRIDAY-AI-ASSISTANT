/** Electron's clipboard answers with a promise: what is read, kept and written is the text, never "[object Promise]". */
import fs from "node:fs";
import { createRequire } from "node:module";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const FILES = [
  "electron/clipboard-history.cjs",
  "tools/automation/clipboard-manager/lib/clipboard-read.cjs",
  "tools/automation/clipboard-manager/lib/clipboard-write.cjs",
].map((file) => path.join(ROOT, file));
type Run = { run: (input?: Record<string, unknown>) => Promise<Record<string, unknown>> };

let copied = "";
let held = false;
const electron = {
  clipboard: {
    readText: async () => copied,
    writeText: async (text: string) => {
      if (held) throw new Error("the clipboard is held");
      copied = text;
    },
  },
};
type Loader = { _load: (id: string, ...rest: unknown[]) => unknown };
const loader = Module as unknown as Loader;
const load = loader._load;
let root = "";

beforeEach(() => {
  copied = "";
  held = false;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-clip-"));
  loader._load = function (id: string, ...rest: unknown[]) {
    return id === "electron" ? electron : load.call(this, id, ...rest);
  };
  for (const file of FILES) delete require.cache[file];
});
afterEach(() => {
  loader._load = load;
  for (const file of FILES) delete require.cache[file];
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the clipboard, read and written", () => {
  it("captures and lists the copied text", async () => {
    const history = require(FILES[0]!) as Run;
    expect(await history.run({ root, action: "capture" })).toMatchObject({ ok: false });
    copied = "call the mason";
    expect(await history.run({ root, action: "capture" })).toMatchObject({
      ok: true,
      item: { text: "call the mason", chars: 14 },
    });
    const listed = await history.run({ root, action: "list" });
    expect(listed).toMatchObject({ count: 1, items: [{ text: "call the mason" }] });
  });

  it("drops the rows an older version kept without their text", async () => {
    fs.mkdirSync(path.join(root, "memory"));
    fs.writeFileSync(
      path.join(root, "memory", "clipboard-history.json"),
      JSON.stringify({ items: [{ text: "[object Promise]" }, { text: "kept" }] }),
    );
    const history = require(FILES[0]!) as Run;
    expect(await history.run({ root, action: "list" })).toMatchObject({
      count: 1,
      items: [{ text: "kept" }],
    });
  });

  it("the toolkit reads the text and says when a write did not happen", async () => {
    const [read, write] = [require(FILES[1]!) as Run, require(FILES[2]!) as Run];
    expect(await write.run({ text: "नमस्ते" })).toMatchObject({ ok: true });
    expect(await read.run()).toMatchObject({ ok: true, text: "नमस्ते", chars: 6 });
    held = true;
    expect(await write.run({ text: "x" })).toMatchObject({
      ok: false,
      detail: "the clipboard is held",
    });
  });
});
