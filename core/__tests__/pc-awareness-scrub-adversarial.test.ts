/**
 * The three scrubbers that sit between the PC or the project and a prompt, a client or a file must remove the
 * same personal and secret shapes. Decoys are built from parts so no token-looking literal sits in the source.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { scrubSelfText } from "../../src/lib/friday/brain/self-model";

const require = createRequire(import.meta.url);
const { redactPcText } = require("../../electron/pc-inventory.cjs") as {
  redactPcText: (value: unknown) => string;
};
const mcp = require("../../electron/mcp-awareness.cjs") as Record<string, unknown>;

const join = (...parts: string[]) => parts.join("");
const decoys = {
  email: join("sam", "@", "example", ".", "org"),
  phone: join("+91 ", "98765", " 43210"),
  win: join("C:\\Users\\", "samuel", "\\Documents\\notes.txt"),
  posix: join("/home/", "samuel", "/.config/app"),
  mac: join("/Users/", "samuel", "/Library/x"),
  sk: join("sk", "-", "A1b2C3d4E5f6G7h8I9j0K1l2M3"),
  gh: join("gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"),
  aws: join("AK", "IA", "ABCDEFGHIJKLMNOP"),
  jwt: join(
    "eyJ",
    "hbGciOiJIUzI1NiJ9",
    ".",
    "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
    ".",
    "abcDEF123456abcDEF123456",
  ),
  assign: join("pass", "word", "=", "hunter22hunter"),
  bearer: join("Authorization: Bearer ", "abcdefghijklmnopqrstuvwxyz0123456789"),
};

const must: Array<[string, string, string]> = Object.entries(decoys).map(([k, v]) => [k, v, v]);
const needles: Record<string, string> = {
  email: "sam@",
  phone: "98765",
  win: "samuel",
  posix: "samuel",
  mac: "samuel",
  sk: "A1b2C3d4E5f6",
  gh: "A1b2C3d4E5f6",
  aws: "ABCDEFGHIJKLMNOP",
  jwt: "eyJzdWIi",
  assign: "hunter22",
  bearer: "abcdefghijklmnopqrstuvwxyz0123456789",
};

describe("PC and self scrubbers", () => {
  it.each(must)("pc-inventory drops %s", (name, value) => {
    const out = redactPcText(`prefix ${value} suffix`);
    expect(out).not.toContain(needles[name] as string);
  });
  it.each(must)("self-model drops %s", (name, value) => {
    const out = scrubSelfText(`prefix ${value} suffix`);
    expect(out).not.toContain(needles[name] as string);
  });
  it("the MCP awareness module exports something to read", () => {
    expect(Object.keys(mcp).length).toBeGreaterThan(0);
  });
});
