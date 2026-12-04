/**
 * FRIDAY Core as a real Install Manager package (SD3-06). The Doctor row `friday-core` (electron/installer-catalog.cjs)
 * names the repair id `friday-core`; the panel calls installer.enqueue("friday-core", action), which only knows the
 * installer list, and the desktop runs toolchain.runJob for that id. These checks hold the three pieces together: the
 * renderer catalog row, the toolchain tool that runs `scripts/prefetch-models.cjs --core` in process, and the FRIDAY
 * names of the inventory rows. Fake prefetch, temp folders; no network, no real PC.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { catalog } from "../../src/lib/friday/catalog";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const installerCatalog = require_(path.join(root, "electron/installer-catalog.cjs"));
const inventory = require_(path.join(root, "electron/install-inventory.cjs"));
const weights = require_(path.join(root, "electron/voice-weights.cjs"));

type Event = { phase?: string; line?: string; error?: string; [key: string]: unknown };
const tool = () => toolchain.TOOLS.find((t: { id: string }) => t.id === "friday-core");
const REPAIR = "node scripts/prefetch-models.cjs --core";

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-core-job-"));
  temps.push(dir);
  return dir;
};

describe("the package exists on both sides with the Doctor row's id", () => {
  it("is a toolchain tool that runs the Core job in process", () => {
    expect(tool()).toBeTruthy();
    expect(tool().coreJob).toBe(true);
    expect(typeof tool().detect).toBe("function");
    expect(tool().noUninstall).toBe(true);
    expect(toolchain.toolById?.("friday-core") ?? tool()).toBe(tool());
  });

  it("is a row of the renderer installer list", () => {
    const row = catalog.find((e) => e.pkg === "friday-core");
    expect(row).toBeTruthy();
    expect(row?.category).toBe(tool().category);
    expect(row?.method).not.toBe("api-key");
  });

  it("states what the detector checks: size only, and the disk figure the tool requires", () => {
    const row = catalog.find((e) => e.pkg === "friday-core");
    expect(row?.notes ?? "").toContain("pinned size.");
    expect(row?.notes).not.toMatch(/hash/i);
    const gb = tool().requirements.diskBytes / 1_000_000_000;
    expect(row?.size).toBe(`${gb} GB`);
  });

  it("is the id the Doctor row asks the Install Manager to repair", () => {
    const row = installerCatalog
      .doctorRows([], {
        core: {
          parts: [{ id: "x", name: "X", total: 2, present: 0, unpinned: 0 }],
          chat: "picked",
        },
      })
      .find((r: { id: string }) => r.id === "friday-core");
    expect(row.repair.id).toBe("friday-core");
    expect(row.repair.command).toBe(REPAIR);
    expect(tool().id).toBe(row.repair.id);
    expect(catalog.some((e) => e.pkg === row.repair.id)).toBe(true);
  });
});

describe("runCoreJob: the prefetch job through the normal job events", () => {
  const collect = () => {
    const events: Event[] = [];
    return { events, emit: (e: Event) => events.push(e) };
  };
  const spec = () => ({ tool: tool(), action: "install", root: "/r" });

  it("passes the FRIDAY folder, relays the job's log lines as progress and ends Done", async () => {
    const seen: Array<{ root: string; log: (line: string) => void }> = [];
    const prefetch = {
      prefetchCore: async (r: string, opts: { log: (line: string) => void }) => {
        seen.push({ root: r, log: opts.log });
        opts.log("[FRIDAY] fetching friday-core: core.gguf (2.0 GB)");
        return [
          { id: "friday-core", ok: true, downloaded: true, source: "release" },
          { id: "bge-m3", ok: true, downloaded: false },
        ];
      },
    };
    const { events, emit } = collect();
    const result = await toolchain.runCoreJob(spec(), emit, { prefetch });
    expect(result.ok).toBe(true);
    expect(seen[0]?.root).toBe("/r");
    expect(events.some((e) => e.phase === "Running" && /core\.gguf/.test(String(e.line)))).toBe(
      true,
    );
    expect(events.at(-1)).toMatchObject({
      id: "friday-core",
      action: "install",
      ok: true,
      phase: "Done",
    });
  });

  it("a failed job is a Failed event that names the repair, never a throw", async () => {
    const prefetch = {
      prefetchCore: async () => [
        { id: "friday-core", ok: false, error: "core.gguf: the download stalled", optional: true },
        { id: "bge-m3", ok: true, downloaded: false },
      ],
    };
    const { events, emit } = collect();
    const result = await toolchain.runCoreJob(spec(), emit, { prefetch });
    expect(result.ok).toBe(false);
    const last = events.at(-1)!;
    expect(last.phase).toBe("Failed");
    expect(String(last.error)).toContain("friday-core: core.gguf: the download stalled");
    expect(String(last.error)).toContain(REPAIR);
  });

  it("a job that throws, or fetches nothing, or has no folder is a Failed event too", async () => {
    const boom = collect();
    const thrown = await toolchain.runCoreJob(spec(), boom.emit, {
      prefetch: {
        prefetchCore: async () => {
          throw new Error("disk gone");
        },
      },
    });
    expect(thrown.ok).toBe(false);
    expect(boom.events.at(-1)).toMatchObject({ phase: "Failed" });
    expect(String(boom.events.at(-1)?.error)).toContain("disk gone");

    const empty = collect();
    const nothing = await toolchain.runCoreJob(spec(), empty.emit, {
      prefetch: {
        prefetchCore: async (_r: string, opts: { log: (line: string) => void }) => {
          opts.log("[FRIDAY] INFO     optional: not enough free space for FRIDAY Core");
          return [];
        },
      },
    });
    expect(nothing.ok).toBe(false);
    expect(String(empty.events.at(-1)?.error)).toContain("not enough free space");

    const none = collect();
    const noRoot = await toolchain.runCoreJob({ ...spec(), root: "" }, none.emit, {
      prefetch: { prefetchCore: async () => [] },
    });
    expect(noRoot.ok).toBe(false);
    expect(none.events.at(-1)).toMatchObject({ phase: "Failed" });
  });

  it("runJob routes install and repair of friday-core to that job, uninstall to none", async () => {
    const previous = process.env["FRIDAY_PREFETCH_CORE"];
    process.env["FRIDAY_PREFETCH_CORE"] = "0";
    try {
      for (const action of ["install", "repair"]) {
        const { events, emit } = collect();
        const result = await toolchain.runJob({ id: "friday-core", action, root: tmp() }, emit);
        expect(result.ok).toBe(false);
        expect(String(events.at(-1)?.error)).toContain("switched off");
        expect(events.some((e) => /unknown package/.test(String(e.error)))).toBe(false);
      }
      const gone = collect();
      const removed = await toolchain.runJob(
        { id: "friday-core", action: "uninstall", root: tmp() },
        gone.emit,
      );
      expect(removed.ok).toBe(false);
      expect(gone.events.some((e) => /switched off/.test(String(e.error)))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env["FRIDAY_PREFETCH_CORE"];
      else process.env["FRIDAY_PREFETCH_CORE"] = previous;
    }
  });
});

describe("detect: the installed state follows the pinned files", () => {
  it("is Missing on a folder with no Core weights", async () => {
    const found = await tool().detect({ root: tmp() });
    expect(found.installed).toBe(false);
  });

  it("is Missing without a folder", async () => {
    const found = await tool().detect({ root: "" });
    expect(found.installed).toBe(false);
  });
});

describe("the inventory shows the FRIDAY name of a model folder", () => {
  it("adds fridayName for folders the registry maps and nothing for others", () => {
    const dir = tmp();
    const earFolder = weights.fridayRegistry()["friday-ear-small"];
    mkdirSync(path.join(dir, ...earFolder.dir), { recursive: true });
    const hindi = Object.values(
      weights.fridayRegistry() as Record<string, { dir: string[]; fridayName: string }>,
    ).find((row) => row.dir[0] === "models")!;
    mkdirSync(path.join(dir, ...hindi.dir), { recursive: true });
    mkdirSync(path.join(dir, "models", "zz-not-a-friday-model"), { recursive: true });
    const built = inventory.buildInventory(dir, {
      tools: [],
      folderState: () => "ready",
    });
    const byId = new Map(built.items.map((i: { id: string }) => [i.id, i]));
    expect((byId.get("stt-small") as { fridayName?: string }).fridayName).toBe(
      earFolder.fridayName,
    );
    expect((byId.get(hindi.dir[1]!) as { fridayName?: string }).fridayName).toBe(hindi.fridayName);
    expect(byId.get("zz-not-a-friday-model")).not.toHaveProperty("fridayName");
  });
});
