/**
 * The engines stage was skipped for six hours once verified, so a newer official llama.cpp build was not applied.
 * llamaCppBehind says when the release the resolver read is newer than the installed build; the stage then runs.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(repo, "scripts/prefetch-models.cjs"));
const llama = req(path.join(repo, "electron/llama-runtime.cjs"));

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function withBuild(version: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-engines-"));
  dirs.push(dir);
  const folder = path.join(llama.engineDir(dir), `b${version}-cpu`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    path.join(folder, process.platform === "win32" ? "llama-server.exe" : "llama-server"),
    "x",
  );
  writeFileSync(
    path.join(folder, ".friday-engine.json"),
    JSON.stringify({
      id: "llama.cpp",
      tag: `b${version}`,
      version,
      backend: "cpu",
      installedAt: 1,
    }),
  );
  return dir;
}
const pin = (version: string, ok = true) => ({ llamacpp: { ok, version, tag: `b${version}` } });
const on = { FRIDAY_SETUP_UPDATE: "1" };

describe("llamaCppBehind", () => {
  it("names a newer official release than the installed build", () => {
    const dir = withBuild("13000");
    expect(prefetch.llamaCppBehind(dir, pin("13056"), on)).toContain("b13056");
  });

  it("is empty when the build is current, newer, or the release was not read", () => {
    const dir = withBuild("13056");
    expect(prefetch.llamaCppBehind(dir, pin("13056"), on)).toBe("");
    expect(prefetch.llamaCppBehind(dir, pin("13000"), on)).toBe("");
    expect(prefetch.llamaCppBehind(dir, pin("13999", false), on)).toBe("");
    expect(prefetch.llamaCppBehind(dir, {}, on)).toBe("");
  });

  it("stays quiet with updates switched off or offline", () => {
    const dir = withBuild("13000");
    expect(prefetch.llamaCppBehind(dir, pin("13056"), { FRIDAY_SETUP_UPDATE: "0" })).toBe("");
    expect(prefetch.llamaCppBehind(dir, pin("13056"), { FRIDAY_OFFLINE: "1" })).toBe("");
  });

  it("the engines phase runs again when it is behind, even inside the verified window", () => {
    const src = readFileSync(path.join(repo, "scripts/prefetch-models.cjs"), "utf8");
    // the decision made before the plan printed (decideLlamaUpdate, which reads llamaCppBehind) runs the phase
    expect(src).toMatch(
      /name === "engines" && llamaUpdate\?\.state === "update" \? llamaUpdate\.words/,
    );
    expect(src).toMatch(/const words = llamaCppBehind\(root, pins, env\)/);
  });
});
