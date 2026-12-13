/**
 * The final check (step 11) prints its tables by category, in the order of the steps. One map (scripts/setup-categories.cjs)
 * says which category an item belongs to; the environment check and the closing table both ask it, so an item is never in
 * two categories. Pure functions and temp folders only; the real console is unverified.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const categories = require("../../scripts/setup-categories.cjs");
const notices = require("../../scripts/setup-notices.cjs");
const table = require("../../scripts/console-table.cjs");

type Item = Record<string, unknown>;
const placeOf = (item: Item): number => categories.categoryOf(item);

describe("the ten categories and the final check", () => {
  it("are the titles setup prints, in the order of the steps", () => {
    expect(categories.CATEGORIES.map((c: { n: number }) => c.n)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(categories.CATEGORIES.map((c: { title: string }) => c.title)).toEqual(
      notices.STAGES.map((s: { name: string }) => s.name),
    );
    expect(categories.titleOf(4)).toBe("Python packages and runtimes");
    expect(categories.titleOf(99)).toBe("");
  });
});

describe("categoryOf decides the category of an item once", () => {
  it("places the rows of the environment check by id, then by repair phase", () => {
    expect(placeOf({ id: "electron-binary", phase: "electron" })).toBe(1);
    expect(placeOf({ id: "node", phase: "toolchain" })).toBe(1);
    expect(placeOf({ id: "git", phase: "toolchain" })).toBe(2);
    expect(placeOf({ id: "python", phase: "runtimes" })).toBe(2);
    expect(placeOf({ id: "tool:maven", kind: "tool" })).toBe(3);
    expect(placeOf({ id: "python:fastapi", phase: "runtimes" })).toBe(4);
    expect(placeOf({ id: "sqlite", phase: "runtimes" })).toBe(4);
    // the CUDA libraries are a Python repair phase but a GPU category
    expect(placeOf({ id: "cuda-libs", phase: "runtimes" })).toBe(5);
    expect(placeOf({ id: "package:onnxruntime-gpu", kind: "package" })).toBe(5);
    expect(placeOf({ id: "ollama", phase: "engines" })).toBe(6);
    expect(placeOf({ id: "llama-backend", phase: "engines" })).toBe(6);
    // The llama.cpp GPU build is unpacked by the engines phase (Model runners), not by the GPU libraries step
    expect(placeOf({ id: "runtime:llamacpp-gpu" })).toBe(6);
    expect(placeOf({ id: "tool:Node.js", kind: "tool" })).toBe(1);
    expect(placeOf({ id: "model:ollama:qwen3-4b", phase: "ollama-models" })).toBe(7);
    // a voice model whose id says `model:` is still a voice model: the phase decides
    expect(placeOf({ id: "model:silero-vad", phase: "voice-packs" })).toBe(8);
    expect(placeOf({ id: "voice:stt-small", phase: "voice-models" })).toBe(8);
    expect(placeOf({ id: "wheelhouse", phase: "exe-packs" })).toBe(9);
    expect(placeOf({ id: "tool:training-friday-train-brain" })).toBe(10);
    expect(placeOf({ id: "setup-plan" })).toBe(11);
  });

  it("places a notice by its own stage first, then by id and kind, and the rest in the final check", () => {
    expect(placeOf({ id: "model:x", kind: "model", stage: 3 })).toBe(3);
    expect(placeOf({ id: "tool:ffmpeg", kind: "tool" })).toBe(2);
    expect(placeOf({ id: "pack:python-embed", kind: "pack" })).toBe(8);
    expect(placeOf({ id: "other:something", kind: "other" })).toBe(11);
    expect(placeOf({})).toBe(11);
  });
});

describe("categoryBlock", () => {
  const columns = [
    { key: "state", title: "STATE", cut: "never" },
    { key: "item", title: "ITEM", wrap: true },
    { key: "next", title: "NEXT", wrap: true },
  ];

  it("prints nothing for a category with no open row", () => {
    expect(categories.categoryBlock({ n: 2, columns })).toEqual([]);
  });

  it("prints the title and the table of the open rows, every line within the width, and never an offered list", () => {
    const lines = categories.categoryBlock({
      n: 4,
      width: 60,
      columns,
      rows: [{ state: "NOTICE", item: "ONNX Runtime GPU build", next: "npm run setup:python" }],
      offered: [{ name: "pymupdf", why: "extra" }],
    });
    expect(lines[0]).toBe("Step 4  Python packages and runtimes");
    expect(
      lines.some((line: string) => /^NOTICE\s+ONNX Runtime GPU build\s+npm run/.test(line)),
    ).toBe(true);
    expect(lines.join("\n")).not.toMatch(/offered|pymupdf|optional|not installed/i);
    for (const line of lines) expect(table.displayWidth(line)).toBeLessThanOrEqual(60);
  });

  it("a category with only offered items prints nothing", () => {
    const names = Array.from({ length: 8 }, (_, at) => `Python package: p${at}`);
    expect(
      categories.categoryBlock({
        n: 4,
        columns,
        offered: names.map((name) => ({ name, why: "extra" })),
      }),
    ).toEqual([]);
  });
});

describe("the closing table groups what is open by category", () => {
  const closing = (extra: Item = {}) =>
    notices.resultTable({
      width: 80,
      notices: [
        {
          id: "tool:maven",
          kind: "tool",
          label: "Maven",
          reason: "winget failed",
          state: "failed",
        },
        {
          id: "package:onnxruntime-gpu",
          kind: "package",
          label: "ONNX Runtime GPU build",
          reason: "no wheel",
        },
        {
          id: "voice:piper",
          kind: "voice",
          label: "Piper voice",
          reason: "optional",
          optional: true,
        },
      ],
      ...extra,
    }) as string[];

  it("prints a titled block only for a category that has something to say, in step order", () => {
    const titles = closing().filter((line) => /^Steps? \d+/.test(line));
    const numbers = titles.map((line) => Number(/^Steps? (\d+)/.exec(line)?.[1]));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(titles).toContain("Step 3  Agent tools");
    expect(titles).toContain("Step 5  GPU libraries");
    // the decision about the Piper voice is data: its category prints nothing
    expect(titles).not.toContain("Step 8  Voice packs and models");
  });

  it("lists an item once, under its own category, with its command", () => {
    const lines = closing();
    const at = (title: string) => lines.indexOf(title);
    // Maven is an agent tool FRIDAY installs later: its failed install is a NOTICE that says so, never FAILED
    const maven = lines.findIndex((line) => /^NOTICE\s+Maven/.test(line));
    expect(lines.some((line) => /^FAILED\s+Maven/.test(line))).toBe(false);
    expect(maven).toBeGreaterThan(at("Step 3  Agent tools"));
    expect(maven).toBeLessThan(at("Step 5  GPU libraries"));
    const onnx = lines.findIndex((line) => /^NOTICE\s+ONNX Runtime/.test(line));
    expect(onnx).toBeGreaterThan(at("Step 5  GPU libraries"));
    expect(lines.join("\n").match(/Maven/g)).toHaveLength(1);
    // the command wraps in its cell, one word group per line, under the ONNX row
    const rest = lines.slice(onnx, onnx + 3).join("\n");
    expect(rest).toContain("scripts/setup-python.cjs");
    expect(rest.replace(/\s+/g, " ")).toMatch(/--phase [a-z-]+/);
  });

  it("keeps an item left out on purpose out of every row and line, and in the run record", () => {
    const lines = closing();
    expect(lines.some((line) => /Piper/.test(line))).toBe(false);
    expect(lines.join("\n")).not.toMatch(/offered|optional|skipped|not installed/i);
  });

  it("keeps every line within the console width", () => {
    for (const width of [60, 70, 79]) {
      for (const line of closing({ width }))
        expect(table.displayWidth(line)).toBeLessThanOrEqual(width);
    }
  });
});

describe("the NSIS installer tools item", () => {
  it("is category 1 (toolchain and Node) and required, under both of its ids", () => {
    for (const id of ["other:installer-tools-nsis", "installer-tools-nsis"]) {
      expect(placeOf({ id, kind: "other" }), id).toBe(1);
      expect(categories.requirementOf({ id, kind: "other" }), id).toBe("required");
    }
  });
});
