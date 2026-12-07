import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const read = (file: string) => readFileSync(resolve(__dirname, "../..", file), "utf8");

describe("start-up round: contracts between the main process and the page", () => {
  it("the Doctor shows the window graphics row and its fix retries the card", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("graphicsDoctorRow()");
    expect(main).toMatch(/id: "graphics"[\s\S]*?fixable: faulted/);
    expect(main).toMatch(/String\(id\) === "graphics"\s*\?\s*retryGpuNow\(\)/);
    expect(main).toContain('ipcMain.handle("gpu:retry", () => retryGpuNow())');
  });

  it("the page shows one non-blocking background start-up line from the boot progress counters", () => {
    const note = read("src/components/friday/BackgroundStartupNote.tsx");
    expect(note).toContain("backgroundDone");
    expect(note).toContain("pointer-events-none");
    expect(read("src/components/friday/AppShell.tsx")).toContain("<BackgroundStartupNote />");
  });
});

describe("readDiskState batching", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("sends the reads of one tick as one state:getMany call and falls back to state:get when it fails", async () => {
    const getStateMany = vi.fn(async (names: string[]) =>
      Object.fromEntries(names.map((n) => [n, { n }])),
    );
    const getState = vi.fn(async (n: string) => ({ single: n }));
    vi.stubGlobal("window", { friday: { getState, getStateMany }, localStorage: {} });
    vi.resetModules();
    const { readDiskState } = await import("../../src/lib/friday/persist");
    const [a, b] = await Promise.all([readDiskState("a"), readDiskState("b")]);
    expect(getStateMany).toHaveBeenCalledTimes(1);
    expect(getStateMany).toHaveBeenCalledWith(["a", "b"]);
    expect(a).toEqual({ n: "a" });
    expect(b).toEqual({ n: "b" });
    expect(getState).not.toHaveBeenCalled();

    getStateMany.mockRejectedValueOnce(new Error("old shell"));
    const [c, d] = await Promise.all([readDiskState("c"), readDiskState("d")]);
    expect(c).toEqual({ single: "c" });
    expect(d).toEqual({ single: "d" });
  });
});
