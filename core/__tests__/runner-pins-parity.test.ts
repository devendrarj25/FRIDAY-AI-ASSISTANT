/**
 * Two files pin the same runner downloads: config/local-runners.json (Install Manager) and electron/toolchain.cjs
 * (the toolchain row). They must carry the same address, SHA-256 and size, or one path installs a different file.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

type Release = {
  repo: string;
  tag: string;
  url: string;
  bytes: number;
  sha256: string | null;
  publishedAt?: string;
};
const config = JSON.parse(readFileSync("config/local-runners.json", "utf8")) as {
  runners: Array<{ id: string; release: Release | null }>;
};
const { TOOLS } = require("../../electron/toolchain.cjs") as {
  TOOLS: Array<{ id: string; installerUrl?: string; sha256?: string; needBytes?: number }>;
};

const pinned = config.runners.filter((row) => row.release?.url);
const toolFor = (release: Release) =>
  TOOLS.find((tool) =>
    tool.installerUrl?.includes(`github.com/${release.repo}/releases/download/`),
  );

describe("runner pins agree between local-runners.json and the toolchain", () => {
  it("pins KoboldCpp v1.125.1 in both files, and has at least one runner pinned in both", () => {
    const kobold = pinned.find((row) => row.id === "koboldcpp")!.release!;
    expect(kobold.tag).toBe("v1.125.1");
    expect(kobold.url).toBe(
      "https://github.com/LostRuins/koboldcpp/releases/download/v1.125.1/koboldcpp.exe",
    );
    expect(kobold.bytes).toBe(659164749);
    expect(kobold.sha256).toBe("7c5b28ef064a8e3671884947bb6814215b6b78d77ac41ee5e44caa71f3d7d5a9");
    expect(toolFor(kobold)?.id).toBe("KoboldCpp");
  });

  it("carries the same url, sha256 and bytes for every runner pinned in both", () => {
    const both = pinned.filter((row) => toolFor(row.release!));
    expect(both.length).toBeGreaterThanOrEqual(1);
    for (const row of both) {
      const release = row.release!;
      const tool = toolFor(release)!;
      expect(tool.installerUrl, row.id).toBe(release.url);
      expect(tool.sha256, row.id).toBe(release.sha256);
      expect(tool.needBytes, row.id).toBe(release.bytes);
    }
  });

  it("dates the pins that were checked against a release page", () => {
    const dated = (id: string) => pinned.find((row) => row.id === id)!.release!.publishedAt;
    expect(dated("koboldcpp")).toBe("2026-11-22");
    expect(dated("ollama")).toBe("2026-11-10");
  });
});
