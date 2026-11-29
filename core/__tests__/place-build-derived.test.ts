/**
 * FRIDAY_BUILD_PACKS=derived (scripts/place-build.cjs): the build builds only the weight assets FRIDAY makes itself (a
 * recipe that is not a plain copy, today FRIDAY Ear Hinglish Pro), never the ~28 GB of copied weights. `0` and `1` keep
 * their meaning. With the variable unset the derived build is the default only when the caller says this PC has at least
 * 16 GB of RAM (15 reported) and 4 GB of free disk. Hermetic: an injected spawn, a temp folder, no real build.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import nodeFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const place = req("../../scripts/place-build.cjs");
const builder = req("../../scripts/build-friday-models.cjs");

let tmp = "";
let root = "";
beforeEach(() => {
  tmp = nodeFs.mkdtempSync(path.join(os.tmpdir(), "friday-derived-"));
  root = path.join(tmp, "FRIDAY");
  nodeFs.mkdirSync(root, { recursive: true });
});
afterEach(() => nodeFs.rmSync(tmp, { recursive: true, force: true }));

const plan = [
  {
    pack: "voice-weights",
    tag: "friday-voice-weights-2026.11.1",
    models: ["copied-a", "made-b", "copied-c"],
    derived: ["made-b"],
    partBytes: 10,
    assets: {},
  },
  {
    pack: "brain-weights",
    tag: "friday-brain-weights-2026.11.1",
    models: ["brain-a"],
    derived: [],
    partBytes: 10,
    assets: {},
  },
];

type Call = { args: string[] };
function build(env: Record<string, string>, extra: Record<string, unknown> = {}) {
  const spawned: Call[] = [];
  const result = place.buildPacks({
    root,
    projectRoot: path.join(tmp, "checkout"),
    env,
    plan,
    spawn: (_cmd: string, args: string[]) => (spawned.push({ args }), { status: 0 }),
    log: () => {},
    ...extra,
  });
  return { result, spawned };
}
const onlyOf = (call: Call) => call.args[call.args.indexOf("--only") + 1];

describe("packsMode", () => {
  it("reads 0, 1 and derived as they are written", () => {
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "0" })).toBe("off");
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "1" })).toBe("all");
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "derived" })).toBe("derived");
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: " Derived " })).toBe("derived");
  });

  it("with the variable unset the default is derived only for 16 GB (15 reported) and 4 GB of free disk", () => {
    const big = { ramGb: 15.8, freeDiskBytes: 5e9 };
    expect(place.packsMode({}, big)).toBe("derived");
    expect(place.packsMode({}, { ramGb: 16, freeDiskBytes: 4e9 })).toBe("derived");
    expect(place.packsMode({}, { ramGb: 8, freeDiskBytes: 50e9 })).toBe("off");
    expect(place.packsMode({}, { ramGb: 16, freeDiskBytes: 3.9e9 })).toBe("off");
    // a caller that does not say what this PC is gets today's behaviour: off
    expect(place.packsMode({})).toBe("off");
    expect(place.packsMode({}, { ramGb: 32 })).toBe("off");
    expect(place.packsMode({}, { freeDiskBytes: 50e9 })).toBe("off");
  });

  it("an explicit 0 beats the default, an explicit 1 or derived does not need the PC facts", () => {
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "0" }, { ramGb: 64, freeDiskBytes: 1e12 })).toBe(
      "off",
    );
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "1" }, { ramGb: 4, freeDiskBytes: 1 })).toBe(
      "all",
    );
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "derived" }, { ramGb: 4 })).toBe("derived");
    expect(place.packsMode({ FRIDAY_BUILD_PACKS: "nonsense" })).toBe("off");
  });

  it("packsRequested still means an explicit ask: 1 or derived, never the default", () => {
    expect(place.packsRequested({})).toBe(false);
    expect(place.packsRequested({ FRIDAY_BUILD_PACKS: "0" })).toBe(false);
    expect(place.packsRequested({ FRIDAY_BUILD_PACKS: "1" })).toBe(true);
    expect(place.packsRequested({ FRIDAY_BUILD_PACKS: "derived" })).toBe(true);
  });
});

describe("the derived build", () => {
  it("builds only the models whose recipe is not a copy, one at a time, then the pack metadata", () => {
    const { result, spawned } = build({ FRIDAY_BUILD_PACKS: "derived" });
    expect(result.status).toBe("built");
    expect(spawned.map(onlyOf)).toEqual(["made-b", "made-b"]);
    const out = path.join(root, "installer", "packs", "friday-voice-weights-2026.11.1");
    expect(spawned[0]!.args).toEqual(
      expect.arrayContaining(["--pack", "voice-weights", "--out", out, "--only", "made-b"]),
    );
    // the pack with nothing derived is not touched
    expect(spawned.some((c) => c.args.includes("brain-weights"))).toBe(false);
    expect(
      nodeFs.existsSync(path.join(root, "installer", "packs", "friday-brain-weights-2026.11.1")),
    ).toBe(false);
  });

  it("=1 still builds every model, unchanged", () => {
    const { spawned } = build({ FRIDAY_BUILD_PACKS: "1" });
    expect(spawned.map(onlyOf).slice(0, 3)).toEqual(["copied-a", "made-b", "copied-c"]);
    expect(spawned.some((c) => c.args.includes("brain-weights"))).toBe(true);
  });

  it("the default (unset, a 16 GB PC with room) builds the derived models; a small PC builds nothing", () => {
    const eligible = build({}, { ramGb: 15.8, freeDiskBytes: 6e9 });
    expect(eligible.result.status).toBe("built");
    expect(eligible.spawned.map(onlyOf)).toEqual(["made-b", "made-b"]);
    const small = build({}, { ramGb: 8, freeDiskBytes: 6e9 });
    expect(small.result.status).toBe("skipped");
    expect(small.spawned).toEqual([]);
    const unknown = build({});
    expect(unknown.result.status).toBe("skipped");
    expect(unknown.spawned).toEqual([]);
    expect(nodeFs.existsSync(path.join(root, "installer"))).toBe(false);
  });

  it("a model that is already there is not built again", () => {
    const first = build(
      { FRIDAY_BUILD_PACKS: "derived" },
      {
        plan: [
          { ...plan[0], partBytes: 1000, assets: { "made-b": [{ file: "made-b.bin", bytes: 4 }] } },
        ],
      },
    );
    expect(first.spawned).toHaveLength(2);
    const out = path.join(root, "installer", "packs", "friday-voice-weights-2026.11.1");
    nodeFs.mkdirSync(out, { recursive: true });
    nodeFs.writeFileSync(path.join(out, "made-b.bin"), "abcd");
    const again = build(
      { FRIDAY_BUILD_PACKS: "derived" },
      {
        plan: [
          { ...plan[0], partBytes: 1000, assets: { "made-b": [{ file: "made-b.bin", bytes: 4 }] } },
        ],
      },
    );
    expect(again.spawned).toEqual([]);
    expect(again.result.notes.join(" ")).toContain("made-b is already there");
  });

  it("nothing derived in the plan means nothing is spawned and the reason says so", () => {
    const { result, spawned } = build({ FRIDAY_BUILD_PACKS: "derived" }, { plan: [plan[1]] });
    expect(spawned).toEqual([]);
    expect(result).toMatchObject({ status: "skipped" });
    expect(result.reason).toMatch(/derived/);
  });

  it("is skipped on CI and inside the checkout, like the full build, and never throws", () => {
    expect(build({ FRIDAY_BUILD_PACKS: "derived", CI: "1" }).result.status).toBe("skipped");
    const inside = place.buildPacks({
      root: path.join(tmp, "checkout", "FRIDAY"),
      projectRoot: path.join(tmp, "checkout"),
      env: { FRIDAY_BUILD_PACKS: "derived" },
      plan,
      spawn: () => ({ status: 0 }),
      log: () => {},
    });
    expect(inside.status).toBe("skipped");
    expect(inside.reason).toMatch(/outside the repository/);
    const failing = place.buildPacks({
      root,
      projectRoot: path.join(tmp, "checkout"),
      env: { FRIDAY_BUILD_PACKS: "derived" },
      plan,
      spawn: () => ({ status: 1 }),
      log: () => {},
    });
    expect(failing.status).toBe("failed");
  });

  it("hands the converter the Python of this setup when FRIDAY_PYTHON names one", () => {
    const withPython = build({
      FRIDAY_BUILD_PACKS: "derived",
      FRIDAY_PYTHON: "C:\\FRIDAY\\runtime\\venv\\python.exe",
    });
    for (const call of withPython.spawned) {
      expect(call.args[call.args.indexOf("--python") + 1]).toBe(
        "C:\\FRIDAY\\runtime\\venv\\python.exe",
      );
    }
    expect(build({ FRIDAY_BUILD_PACKS: "derived" }).spawned[0]!.args).not.toContain("--python");
  });

  it("the note lines name a failed derived build and stay silent for the quiet default", () => {
    const failed = {
      status: "failed",
      reason: "a pack model was not built",
      notes: ["x was not built"],
    };
    expect(place.packsNote(failed, { FRIDAY_BUILD_PACKS: "derived" })).toEqual([
      "[friday] note     packs: a pack model was not built",
      "[friday] note     packs: x was not built",
    ]);
    expect(place.packsNote({ status: "skipped", reason: "r", notes: [] }, {})).toEqual([]);
  });
});

describe("the real plan", () => {
  it("marks exactly the assets FRIDAY converts as derived: Hinglish Pro, nothing in the brain or recall packs", () => {
    const rows = place.planPacks();
    const byPack = Object.fromEntries(
      rows.map((r: { pack: string; derived: string[] }) => [r.pack, r.derived]),
    );
    expect(byPack["voice-weights"]).toEqual(["friday-ear-hinglish-pro"]);
    expect(byPack["brain-weights"]).toEqual([]);
    expect(byPack["recall-weights"]).toEqual([]);
    // the manifest agrees: the only assets that are not a plain copy belong to Hinglish Pro
    const whole = builder.readManifest();
    const converted = (whole.assets as { fridayId: string; from: { recipe: string } }[])
      .filter((asset) => asset.from.recipe !== "copy")
      .map((asset) => asset.fridayId);
    expect(new Set(converted)).toEqual(new Set(["friday-ear-hinglish-pro"]));
  });
});
