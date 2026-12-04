/**
 * Doctor honesty (SD3 E-2 b, d, e, i): a row Doctor reuses from `npm run setup` is not PASS while a model or voice
 * notice is open; the llama.cpp engine that is not installed is a NOTICE row with a real repair; FRIDAY Core and
 * recall have a Doctor row with the `prefetch-models.cjs --core` repair; a data-folder move note left by the
 * uninstaller is shown. Fake facts, fake manifest, fake registry; no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(root, "scripts/doctor.cjs"));
const catalog = require_(path.join(root, "electron/installer-catalog.cjs"));

type Step = {
  name: string;
  run: () => { status: number };
  stamp?: string;
  tier?: string;
};
type Notice = { id: string; kind: string; label: string; reason: string };

// A step is a reused row when its stamp is fresh (verified minutes ago on this PC); setup's run flag no longer is.
const steps: Step[] = [
  { name: "a", run: () => ({ status: 0 }) },
  { name: "speech, voice and chat models", run: () => ({ status: 0 }), stamp: "models" },
  { name: "voice files load and speak", run: () => ({ status: 0 }), stamp: "voice-files" },
];
const fresh = {
  fresh: () => ({ minutes: 2, by: "setup" }),
  record: () => true,
  clear: () => true,
  line: () => "[FRIDAY] verified",
};
const none = { fresh: () => null, record: () => true, clear: () => true };
const open = (kind: string): Notice => ({ id: `${kind}:x`, kind, label: "x", reason: "r" });

async function run(
  env: Record<string, string>,
  notices: Notice[] | null,
  stamps: Record<string, unknown> = fresh,
) {
  const lines: string[] = [];
  const result = await doctor.runDoctor(steps, (l: string) => lines.push(l), env, {
    ...(notices ? { readNotices: () => notices } : {}),
    stamps,
  });
  return { result, lines };
}

describe("a reused row is not KEPT while a model or voice notice is open", () => {
  it("prints NOTICE for the reused rows when a model notice is open, and the run still passes", async () => {
    const { result, lines } = await run({}, [open("model")]);
    expect(result.ok).toBe(true);
    const printed = lines.filter((l) => /^(KEPT|NOTICE|STILL BROKEN)\s/.test(l));
    expect(printed[0]).toMatch(/^KEPT\s+a\b/);
    expect(printed[1]).toMatch(/^NOTICE\s+speech, voice and chat models/);
    expect(printed[2]).toMatch(/^NOTICE\s+voice files load and speak/);
    expect(result.rows[1]).toMatchObject({ reused: true, notice: true, state: "NOTICE" });
    expect(result.rows[1].what).toBe("a model or voice item is still open");
  });

  it("does the same for an open voice notice", async () => {
    const { lines } = await run({}, [open("voice")]);
    expect(lines.filter((l) => /^NOTICE\s/.test(l))).toHaveLength(2);
  });

  it("keeps KEPT when only unrelated notices (a pack) are open, or none", async () => {
    for (const list of [[open("pack")], [], null]) {
      const { lines, result } = await run({}, list);
      expect(lines.some((l) => /^NOTICE\s/.test(l))).toBe(false);
      expect(result.rows[1]?.notice).toBeUndefined();
    }
  });

  it("is not a reused row without a fresh stamp: a standalone Doctor runs the step itself", async () => {
    const { result } = await run({}, [open("model")], none);
    expect(result.rows.some((r: { reused?: boolean }) => r.reused)).toBe(false);
  });

  it("the setup-run flag alone no longer reuses anything", async () => {
    const { result } = await run({ FRIDAY_SETUP_RUN: "1" }, [], none);
    expect(result.rows.some((r: { reused?: boolean }) => r.reused)).toBe(false);
  });

  it("FRIDAY_SETUP_STRICT=1 makes the open item a failure, as for every other notice", async () => {
    const { result, lines } = await run({ FRIDAY_SETUP_STRICT: "1" }, [open("model")]);
    expect(result.ok).toBe(false);
    expect(lines.some((l) => /^STILL BROKEN\s+speech, voice and chat models/.test(l))).toBe(true);
  });
});

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  installed: false,
  installedVersion: null,
  engine: null,
  fit: { state: "supported", reasons: [] },
  ...over,
});
const find = (list: { id: string }[], id: string) =>
  list.find((r) => r.id === id) as Record<string, any>;

describe("the llama.cpp engine row", () => {
  it("not installed is a NOTICE (warn) with an install repair, never skip with repair null", () => {
    const out = catalog.doctorRows([row("llama.cpp")]);
    const hit = find(out, "engine:llama.cpp");
    expect(hit["status"]).toBe("warn");
    expect(hit["repair"]).toEqual({ id: "llama.cpp", action: "install" });
    expect(hit["detail"]).not.toMatch(/starts it with the chat model/i);
  });

  it("installed stays ok with the repair", () => {
    const hit = find(
      catalog.doctorRows([row("llama.cpp", { installed: true, installedVersion: "b12619" })]),
      "engine:llama.cpp",
    );
    expect(hit).toMatchObject({ status: "ok", repair: { id: "llama.cpp", action: "repair" } });
  });

  it("the other optional engines stay a skip row (they are not required)", () => {
    const out = catalog.doctorRows([row("stable-diffusion.cpp")]);
    expect(find(out, "engine:stable-diffusion.cpp")).toMatchObject({
      status: "skip",
      repair: null,
    });
  });
});

const GB = 1024 ** 3;
const manifest = {
  schemaVersion: 1,
  memory: { windowsGb: 3.5, appReserveGb: 3.5 },
  variants: [
    {
      id: "e4b",
      role: "default",
      fridayName: "FRIDAY Core",
      kvGbAt8k: 0.5,
      overheadGb: 0.5,
      files: [pin("friday-core-e4b.gguf", 1 * GB)],
    },
    {
      id: "recall",
      role: "embedder",
      fridayName: "FRIDAY Recall",
      files: [pin("friday-core-recall.gguf", 500)],
    },
  ],
};
function pin(disk: string, bytes: number) {
  return {
    kind: "model",
    disk,
    bytes,
    sha256: "a".repeat(64),
    upstream: { repo: "o/r", revision: "r".repeat(40), file: disk },
  };
}
const bytesOf: Record<string, number> = {
  "friday-core-e4b.gguf": 1 * GB,
  "friday-core-recall.gguf": 500,
};
const statWith = (present: Record<string, number>) => (p: string) => {
  const name = path.basename(p);
  return name in present ? { size: present[name], isFile: () => true } : undefined;
};

describe("the FRIDAY Core and recall row", () => {
  const facts = { ramGb: 16 };

  it("reports a missing chat variant and recall with the --core repair", () => {
    const state = catalog.coreStateOf("/r", facts, { manifest, stat: statWith({}) });
    const hit = find(catalog.doctorRows([], { core: state }), "friday-core");
    expect(hit["status"]).toBe("warn");
    expect(hit["repair"]).toMatchObject({
      id: "friday-core",
      action: "install",
      command: "node scripts/prefetch-models.cjs --core",
    });
    expect(hit["detail"]).toMatch(/FRIDAY Core/);
    expect(hit["detail"]).toMatch(/FRIDAY Recall/);
  });

  it("is ok when the chosen variant and recall have the pinned size", () => {
    const state = catalog.coreStateOf("/r", facts, { manifest, stat: statWith(bytesOf) });
    const hit = find(catalog.doctorRows([], { core: state }), "friday-core");
    expect(hit["status"]).toBe("ok");
    expect(hit["repair"]).toMatchObject({ action: "repair" });
  });

  it("a file of the wrong size is not present (size against the pin, not only existence)", () => {
    const state = catalog.coreStateOf("/r", facts, {
      manifest,
      stat: statWith({ ...bytesOf, "friday-core-recall.gguf": 499 }),
    });
    const hit = find(catalog.doctorRows([], { core: state }), "friday-core");
    expect(hit["status"]).toBe("warn");
    expect(hit["detail"]).toMatch(/FRIDAY Recall/);
    expect(hit["detail"]).not.toMatch(/FRIDAY Core[^,]*missing/);
  });

  it("with no memory fact only recall is judged, and a PC too small for any variant needs only recall", () => {
    const unknown = catalog.coreStateOf("/r", null, { manifest, stat: statWith(bytesOf) });
    expect(find(catalog.doctorRows([], { core: unknown }), "friday-core")["status"]).toBe("ok");
    const tiny = catalog.coreStateOf("/r", { ramGb: 4 }, { manifest, stat: statWith(bytesOf) });
    expect(find(catalog.doctorRows([], { core: tiny }), "friday-core")["status"]).toBe("ok");
  });

  it("no row without a state (no root or no manifest)", () => {
    expect(catalog.coreStateOf("", facts, { manifest })).toBeNull();
    expect(catalog.coreStateOf("/r", facts, { manifest: null })).toBeNull();
    expect(catalog.doctorRows([], {}).some((r: { id: string }) => r.id === "friday-core")).toBe(
      false,
    );
  });
});

describe("the data-folder move note row", () => {
  it("shows the note the uninstaller wrote while its folder still exists", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-move-"));
    try {
      mkdirSync(dir, { recursive: true });
      const reg: Record<string, string> = { DataMoveNote: "Uninstall stopped", DataMoveFrom: dir };
      const state = catalog.dataMoveStateOf({ readRegistry: (_k: string, n: string) => reg[n] });
      const hit = find(catalog.doctorRows([], { dataMove: state }), "data-move-note");
      expect(hit["status"]).toBe("warn");
      expect(hit["detail"]).toContain("Uninstall stopped");
      expect(hit["detail"]).toContain(dir);
      expect(hit["repair"]).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no row when there is no note, or its folder is gone (history only)", () => {
    expect(catalog.dataMoveStateOf({ readRegistry: () => null })).toBeNull();
    const gone = catalog.dataMoveStateOf({
      readRegistry: (_k: string, n: string) =>
        n === "DataMoveNote" ? "note" : path.join(tmpdir(), "friday-no-such-folder-xyz"),
    });
    expect(gone).toBeNull();
    expect(
      catalog
        .doctorRows([], { dataMove: null })
        .some((r: { id: string }) => r.id === "data-move-note"),
    ).toBe(false);
  });

  it("the default reader returns nothing off Windows", () => {
    expect(
      catalog.readRegistryString("HKCU\\Software\\FRIDAY", "DataMoveNote", { platform: "linux" }),
    ).toBeNull();
  });
});

describe("the live snapshot carries the new rows (production wiring)", () => {
  it("a catalogue snapshot gives the Core row and the move note from its injected readers", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-snap-"));
    try {
      const snap = catalog
        .createInstallerCatalog({
          root: () => dir,
          facts: () => ({ ramGb: 16, sources: ["x"] }),
          tools: () => [],
          detected: () => ({ tools: [] }),
          packs: () => [],
          voice: () => [],
          runners: () => [],
          coreManifest: manifest,
          coreStat: statWith({}),
          readRegistry: (_k: string, n: string) =>
            n === "DataMoveNote" ? "note" : n === "DataMoveFrom" ? dir : null,
        })
        .snapshot();
      expect(find(snap.doctor, "friday-core")["status"]).toBe("warn");
      expect(find(snap.doctor, "data-move-note")["status"]).toBe("warn");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
