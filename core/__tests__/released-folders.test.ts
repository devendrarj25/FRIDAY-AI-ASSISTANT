/**
 * The check behind removeReleased (helpers/released.ts): it sees everything that keeps Windows from removing a folder, so
 * a plugin, module or tool that stays in a folder it should have left fails on Linux too.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { holdersOf, removeReleased } from "./helpers/released";
import { makeTemp } from "./helpers/temp-dir";

describe.skipIf(process.platform !== "linux")("what holds a folder", () => {
  it("names a process that works in it, an open file and a watch, and lets go when they end", async () => {
    const dir = makeTemp("friday-released-");
    const inner = path.join(dir, "a", "b");
    fs.mkdirSync(inner, { recursive: true });
    expect(holdersOf(dir)).toEqual([]);

    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: inner });
    await once(child, "spawn");
    expect(holdersOf(dir).join()).toContain(`works in ${fs.realpathSync(inner)}`);
    await expect(removeReleased(dir)).rejects.toThrow(/still held/);
    expect(fs.existsSync(inner)).toBe(true);
    child.kill("SIGKILL");
    await once(child, "exit");
    expect(holdersOf(dir)).toEqual([]);

    const fd = fs.openSync(path.join(inner, "log.txt"), "w");
    expect(holdersOf(dir).join()).toMatch(/log\.txt open \(this process\)/);
    fs.closeSync(fd);
    const watcher = fs.watch(inner, () => undefined);
    expect(holdersOf(dir).join()).toMatch(/watches a folder/);
    watcher.close();

    await removeReleased(dir);
    expect(fs.existsSync(dir)).toBe(false);
  }, 30_000);
});
