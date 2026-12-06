/**
 * electron/net-fetch.cjs in a plain Node process must not load the "electron" package: its index downloads the
 * binary on require when the binary is missing and prints to stdout, which breaks every `--json` command line and
 * repeats in each child. A stand-in package whose index would print and write a marker proves nothing is loaded.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("net-fetch in plain Node", () => {
  it("prints nothing and never loads the electron package", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-netfetch-"));
    try {
      const pkg = path.join(dir, "node_modules", "electron");
      mkdirSync(pkg, { recursive: true });
      const marker = path.join(dir, "loaded.txt");
      writeFileSync(path.join(pkg, "package.json"), '{"name":"electron","main":"index.js"}');
      writeFileSync(
        path.join(pkg, "index.js"),
        `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");console.log("Downloading Electron binary...");`,
      );
      const target = path.resolve(__dirname, "../../electron/net-fetch.cjs");
      const entry = path.join(dir, "run.cjs");
      // Load a copy beside the stand-in package so require("electron") would resolve to it.
      writeFileSync(
        entry,
        `const fs=require("fs");const src=fs.readFileSync(${JSON.stringify(target)},"utf8");` +
          `const copy=require("path").join(__dirname,"net-fetch.cjs");fs.writeFileSync(copy,src);` +
          `const m=require(copy);console.log(typeof m.fetchCompat);`,
      );
      const run = spawnSync(process.execPath, [entry], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, NODE_PATH: path.resolve(__dirname, "../../node_modules") },
      });
      expect(run.stderr).toBe("");
      expect(run.stdout.trim()).toBe("function");
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
