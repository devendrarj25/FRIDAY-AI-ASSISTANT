import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const harness = require_(path.join(root, "scripts/readiness-test.cjs")) as {
  stallMessage: (label: string, verdict: unknown, launchNo?: number) => string;
  removePartialChromaDownload: (dir: string) => string[];
  seedChromaCache: (dir: string, candidates: string[]) => string;
  launchFailureLines: (label: string, result: unknown, count?: number) => string[];
  stallLimit: (milestone: string) => number;
};

const model = path.join("onnx_models", "all-MiniLM-L6-v2");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "friday-diag-"));

describe("readiness diagnosis and chroma cache", () => {
  it("names which launch stalled", () => {
    const verdict = { fail: true, reason: "stall", milestone: "stage:VOICE", quiet: 31000 };
    expect(harness.stallMessage("FRIDAY (restart)", verdict, 2)).toContain("launch 2");
    expect(harness.stallMessage("FRIDAY", verdict)).toBe(
      "FRIDAY stalled after stage:VOICE (31s with no new milestone)",
    );
  });

  it("gives the speech self-test the same 120 s as the app's own watchdog, not the 30 s quiet stall", () => {
    const trace = fs.readFileSync(path.join(root, "electron/readiness-trace.cjs"), "utf8");
    expect(trace).toMatch(/"stage:VOICE": 120000/);
    expect(harness.stallLimit("stage:VOICE")).toBe(120000);
    expect(harness.stallLimit("stage:BASIC TASK")).toBe(30000);
  });

  it("removes a small partial archive but keeps one beside a finished model", () => {
    const dir = tmp();
    const archive = path.join(dir, "cache", "chroma", model, "onnx.tar.gz");
    fs.mkdirSync(path.dirname(archive), { recursive: true });
    fs.writeFileSync(archive, "partial");
    expect(harness.removePartialChromaDownload(dir)).toEqual([archive]);
    expect(fs.existsSync(archive)).toBe(false);
    fs.writeFileSync(archive, "partial");
    const done = path.join(dir, "cache", "chroma", model, "onnx", "model.onnx");
    fs.mkdirSync(path.dirname(done), { recursive: true });
    fs.writeFileSync(done, "m");
    expect(harness.removePartialChromaDownload(dir)).toEqual([]);
    expect(fs.existsSync(archive)).toBe(true);
  });

  it("seeds the throwaway root once from a folder that holds the model", () => {
    const src = tmp();
    const dst = tmp();
    const file = path.join(src, model, "onnx", "model.onnx");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "m");
    expect(harness.seedChromaCache(dst, [path.join(src, "missing"), src])).toBe(src);
    expect(fs.existsSync(path.join(dst, "cache", "chroma", model, "onnx", "model.onnx"))).toBe(
      true,
    );
    expect(harness.seedChromaCache(dst, [src])).toBe("");
  });

  it("prints a grouped kernel tail with exit code and an embed note", () => {
    const output = Array.from({ length: 100 }, (_, i) => `line ${i}`)
      .concat("downloading onnx.tar.gz")
      .join("\n");
    const lines = harness.launchFailureLines("launch 2", { output, exitCode: 1, error: "x" });
    expect(lines[0]).toBe("::group::launch 2 kernel log (exit code 1, last 60 lines)");
    expect(lines[lines.length - 1]).toBe("::endgroup::");
    expect(lines).toContain("downloading onnx.tar.gz");
    expect(lines.some((l) => l.startsWith("memory-embed:"))).toBe(true);
    // header, error note, embed note, 60 app lines, the kernel-process line (none was recorded), end of group
    expect(lines.length).toBe(1 + 1 + 1 + 60 + 1 + 1);
    expect(lines.some((l) => l.startsWith("--- kernel process output: none"))).toBe(true);
  });
});
