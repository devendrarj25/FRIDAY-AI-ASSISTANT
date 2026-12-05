/**
 * Install Manager rows that were stuck: the curated Ollama chat model reads installed or not from the daemon's own tag
 * list (so Download and the installed state work through the Models store), and vLLM offers no native install on
 * Windows (its docs: no native Windows support) but names the WSL 2 / Docker route. Injected tags, tools and platform.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const cat = require_(path.join(root, "electron/installer-catalog.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "friday-catalog-cm-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const RUNNERS = [
  { id: "ollama", name: "Ollama", models: [{ tag: "qwen3:4b" }] },
  { id: "other", name: "Other", models: [{ tag: "x:1" }] },
];
type Snap = { rows: { id: string; installed: boolean | null; installedVersion: string | null }[] };
const make = (ollamaTags?: () => Promise<unknown>) =>
  cat.createInstallerCatalog({
    root: () => dir,
    facts: () => ({ ramGb: 16, os: { is64Bit: true }, gpus: [], network: { online: true } }),
    tools: () => [],
    detected: () => ({ tools: [] }),
    packs: () => [],
    voice: () => [],
    runners: () => RUNNERS,
    privacy: () => true,
    online: () => true,
    ...(ollamaTags ? { ollamaTags } : {}),
  });
const modelRow = (snap: Snap, id = "model:ollama:qwen3:4b") => snap.rows.find((r) => r.id === id)!;

describe("chat model rows read the Ollama daemon", () => {
  it("stays unknown (null) until the daemon has answered, and for runners without an inventory", async () => {
    const catalog = make(async () => ({ online: false, models: [] }));
    await catalog.probeModels();
    expect(modelRow(catalog.snapshot()).installed).toBeNull();
    expect(modelRow(catalog.snapshot(), "model:other:x:1").installed).toBeNull();
  });

  it("is false when the daemon answers without the tag, so Download shows", async () => {
    const catalog = make(async () => ({ online: true, models: [{ id: "llama3:latest" }] }));
    await catalog.probeModels();
    expect(modelRow(catalog.snapshot())).toMatchObject({
      installed: false,
      installedVersion: null,
    });
  });

  it("is true with a version once the tag is held, and follows a removal", async () => {
    let held: unknown[] = [{ id: "qwen3:4b", catalogue: { digest: "abcdef0123456789ffff" } }];
    let t = 0;
    const catalog = cat.createInstallerCatalog({
      root: () => dir,
      facts: () => ({ ramGb: 16, os: { is64Bit: true }, gpus: [], network: { online: true } }),
      tools: () => [],
      packs: () => [],
      voice: () => [],
      runners: () => RUNNERS,
      now: () => t,
      privacy: () => true,
      ollamaTags: async () => ({ online: true, models: held }),
    });
    await catalog.probeModels();
    expect(modelRow(catalog.snapshot())).toMatchObject({
      installed: true,
      installedVersion: "abcdef012345",
    });
    held = [];
    t += 5_000;
    await catalog.probeModels(); // inside the 10 s window: the memo holds
    expect(modelRow(catalog.snapshot()).installed).toBe(true);
    t += 10_000;
    await catalog.probeModels();
    expect(modelRow(catalog.snapshot()).installed).toBe(false);
  });

  it("treats a bare name as :latest and survives a failing probe", async () => {
    expect(
      cat.ollamaInventory({ online: true, models: [{ id: "qwen3" }] }).has("qwen3:latest"),
    ).toBe(true);
    const catalog = make(async () => {
      throw new Error("boom");
    });
    await expect(catalog.probeModels()).resolves.toBe(false);
    expect(modelRow(catalog.snapshot()).installed).toBeNull();
  });
});

describe("vLLM on Windows", () => {
  const vllm = toolchain.TOOLS.find((t: { id: string }) => t.id === "vLLM");
  const build = (platform: string, installed: string[]) =>
    cat.toolRows(
      [
        vllm,
        ...toolchain.TOOLS.filter((t: { id: string }) =>
          ["WSL 2", "Docker Desktop"].includes(t.id),
        ),
      ],
      {
        tools: installed.map((id) => ({ id, installed: true })),
      },
      platform,
    );

  it("is flagged unsupported natively on win32 and names the route this PC has", () => {
    const row = build("win32", ["WSL 2"]).find((r: { id: string }) => r.id === "vLLM");
    expect(row).toMatchObject({ needsRelease: true, installed: null });
    expect(row.note).toMatch(/does not run natively on Windows/);
    expect(row.note).toMatch(/WSL 2 is installed/);
    const none = build("win32", []).find((r: { id: string }) => r.id === "vLLM");
    expect(none.note).toMatch(/Neither WSL 2 nor Docker Desktop is installed/);
  });

  it("keeps the normal install route on Linux and macOS", () => {
    for (const platform of ["linux", "darwin"]) {
      const row = build(platform, []).find((r: { id: string }) => r.id === "vLLM");
      expect(row.needsRelease).toBeUndefined();
      expect(row.note).toBeUndefined();
    }
  });

  it("the install strategy refuses on Windows with the reason and passes elsewhere", async () => {
    expect(await toolchain.vllmStrategy({ platform: "win32" })).toEqual({
      ok: false,
      reason: toolchain.VLLM_WINDOWS_NOTE,
    });
    expect(await toolchain.vllmStrategy({ platform: "linux" })).toEqual({ ok: true });
    expect(vllm.strategy).toBe(toolchain.vllmStrategy);
  });
});
