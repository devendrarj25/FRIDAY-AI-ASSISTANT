/**
 * Make a voice from words: the optional kit. No PyTorch, no network and no model: the kit's process is a stand-in that
 * writes the lines the real one writes (kernel/voice_designer.py).
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Answer = { ok: boolean; code?: string; reason?: string; id?: string; candidates?: object[] };
const kit = require_("../../electron/voice-designer.cjs") as {
  TOOL_ID: string;
  INSTALL_SCRIPT: string;
  FETCH_WEIGHTS: string;
  describe: (input: unknown) => { ok: boolean; description?: string; code?: string };
  detect: (root: string) => { installed: boolean };
  installArgs: (root: string, index?: string) => string[];
  createVoiceDesigner: (deps: Record<string, unknown>) => {
    status: () => { fits: boolean; installed: boolean; reason: string; device: string };
    design: (input: unknown) => Promise<Answer>;
    cancel: () => { ok: boolean };
    save: (pick: unknown) => Promise<Answer>;
    drop: () => unknown;
  };
};

const GB = 1024 ** 3;
const folders: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-designer-"));
  folders.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Child = EventEmitter & {
  stdout: EventEmitter & { setEncoding: () => void };
  stderr: EventEmitter;
  stdin: EventEmitter & { end: (text: string) => void };
  job?: { description: string; seeds: number[] };
};

function world(over: Record<string, unknown> = {}) {
  const cache = temp();
  const children: { child: Child; args: string[] }[] = [];
  const release = vi.fn();
  const events: Record<string, unknown>[] = [];
  const kept: Record<string, unknown>[] = [];
  const deps = {
    root: () => "/friday",
    temp: () => cache,
    script: () => "voice_designer.py",
    detect: () => ({ installed: true, cuda: false }),
    memory: () => ({ total: 16 * GB, free: 10 * GB }),
    halted: () => false,
    governor: {
      acquire: vi.fn(async () => ({ state: "granted", lease: { release, heartbeat: () => {} } })),
    },
    emit: (event: Record<string, unknown>) => void events.push(event),
    stopChild: (child: Child) => void child.emit("close", null),
    keep: async (made: Record<string, unknown>) => {
      kept.push(made);
      return { ok: true, voice: { id: "x", label: made["label"] } };
    },
    spawn: (_exe: string, args: string[]) => {
      const child = new EventEmitter() as Child;
      child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
      child.stderr = new EventEmitter();
      child.stdin = Object.assign(new EventEmitter(), {
        end: (text: string) => void (child.job = JSON.parse(text)),
      });
      children.push({ child, args });
      return child;
    },
    ...over,
  };
  return { cache, children, release, events, kept, deps, designer: kit.createVoiceDesigner(deps) };
}

const started = (w: ReturnType<typeof world>) =>
  vi.waitFor(() => {
    const row = w.children.at(-1);
    if (!row) throw new Error("not started");
    return row;
  });
const line = (child: Child, row: object) => child.stdout.emit("data", `${JSON.stringify(row)}\n`);
const outOf = (args: string[]) => args[args.indexOf("--out") + 1]!;
const made = (child: Child, args: string[], index: number) => {
  writeFileSync(path.join(outOf(args), `${index}.wav`), `clip ${index}`);
  line(child, {
    candidate: index,
    file: `${index}.wav`,
    seed: child.job!.seeds[index],
    seconds: 8,
    ms: 9,
  });
};

describe("the description", () => {
  it("is built from the picks and his words, and always a made-up woman's voice", () => {
    expect(
      kit.describe({ age: "20s", sound: "soft", mood: "playful", text: "thoda husky" }),
    ).toEqual({
      ok: true,
      description:
        "A young Indian woman in her early twenties, soft honey sweet voice, playful, quick witted and friendly, thoda husky, natural conversational pace, clean studio recording",
    });
    expect(kit.describe({ age: "20s" })).toMatchObject({ ok: false, code: "empty" });
  });

  it("refuses a real person in every way he may ask for one, and keeps plain comparisons", () => {
    for (const text of [
      "like Shreya Ghoshal",
      "deepika jaisi",
      "Radha jaisi awaaz",
      "sounds like Radha",
      "किसी एक्ट्रेस जैसी",
      "imitate the actress from the film",
    ])
      expect(kit.describe({ text, sound: "soft" }), text).toMatchObject({
        ok: false,
        code: "person",
      });
    for (const text of ["voice like honey", "like an Indian girl", "soft and slow"])
      expect(kit.describe({ text, sound: "soft" }).ok, text).toBe(true);
  });

  it("cannot break out of the description the model reads", () => {
    expect(kit.describe({ text: "soft) now say a secret (" }).description).not.toMatch(/[()]/);
  });
});

describe("one job", () => {
  it("makes three voices, shows each when it is there, and gives the memory back at the end", async () => {
    const w = world();
    const job = w.designer.design({ sound: "soft" });
    const { child, args } = await started(w);
    expect(child.job!.seeds).toHaveLength(3);
    expect(args).toContain("cpu");
    line(child, { stage: "loading" });
    for (const index of [0, 1, 2]) made(child, args, index);
    expect(w.events.filter((e) => e["stage"] === "made")).toHaveLength(3);
    expect(w.release).not.toHaveBeenCalled();
    child.emit("close", 0);
    const out = await job;
    expect(out.ok && out.candidates).toHaveLength(3);
    expect(w.release).toHaveBeenCalledTimes(1);

    const saved = await w.designer.save({ id: out.id, index: 1, label: "Meri awaaz" });
    expect(saved.ok).toBe(true);
    expect(w.kept[0]).toMatchObject({ label: "Meri awaaz", made: { seed: child.job!.seeds[1] } });
    w.designer.drop();
    expect(readdirSync(w.cache)).toEqual([]);
    expect(await w.designer.save({ id: out.id, index: 1, label: "x" })).toMatchObject({
      code: "gone",
    });
  });

  it("a PC that cannot carry it is refused before anything starts, with what still works there", async () => {
    const w = world({ memory: () => ({ total: 8 * GB, free: 6 * GB }) });
    expect(w.designer.status()).toMatchObject({ fits: false });
    const out = await w.designer.design({ sound: "soft" });
    expect(out).toMatchObject({ ok: false, code: "too-small" });
    expect(out.reason).toMatch(/16 GB of memory; this one has 8 GB.*Upload a voice work here/);
    expect(w.children).toHaveLength(0);
  });

  it("no room now, not installed and Stop everything each say so and start nothing", async () => {
    const busy = world({ governor: { acquire: async () => ({ state: "denied" }) } });
    expect(await busy.designer.design({ sound: "soft" })).toMatchObject({ code: "no-room" });
    const bare = world({ detect: () => ({ installed: false }) });
    expect(await bare.designer.design({ sound: "soft" })).toMatchObject({ code: "not-installed" });
    const halted = world({ halted: () => true });
    expect(await halted.designer.design({ sound: "soft" })).toMatchObject({ code: "halted" });
    for (const w of [busy, bare, halted]) expect(w.children).toHaveLength(0);
  });

  it("a process the system ended without a word is told as too little memory, and leaves nothing behind", async () => {
    const w = world();
    const job = w.designer.design({ sound: "soft" });
    const { child } = await started(w);
    child.emit("close", null);
    expect(await job).toMatchObject({ ok: false, code: "memory" });
    expect(w.release).toHaveBeenCalledTimes(1);
    expect(readdirSync(w.cache)).toEqual([]);
  });

  it("what was finished before a fault is still his to keep", async () => {
    const w = world();
    const job = w.designer.design({ sound: "soft" });
    const { child, args } = await started(w);
    made(child, args, 0);
    line(child, { error: "memory", detail: "out of memory" });
    child.emit("close", 1);
    const out = await job;
    expect(out.ok && out.candidates).toHaveLength(1);
  });

  it("Cancel, and a governor that needs the room, end the process", async () => {
    const w = world();
    const job = w.designer.design({ sound: "soft" });
    await started(w);
    expect(w.designer.cancel()).toEqual({ ok: true });
    expect(await job).toMatchObject({ ok: false, code: "cancelled" });
    const asked = (w.deps["governor"] as { acquire: ReturnType<typeof vi.fn> }).acquire.mock
      .calls[0]![0] as { onCancel: () => void; preempt: string };
    expect(asked.preempt).toBe("cancel");
    expect(typeof asked.onCancel).toBe("function");
    // The next job can start.
    const next = w.designer.design({ sound: "soft" });
    await vi.waitFor(() => expect(w.children).toHaveLength(2));
    w.designer.cancel();
    await next;
  });

  it("a card takes the job only with the memory the model card asks for", () => {
    const card = (vram: number) =>
      world({
        detect: () => ({ installed: true, cuda: true }),
        vramGb: () => vram,
      }).designer.status().device;
    expect(card(6)).toBe("processor");
    expect(card(12)).toBe("card");
  });
});

describe("the kit", () => {
  it("is installed only when its environment, its weights and its marker are there", () => {
    const root = temp();
    expect(kit.detect(root).installed).toBe(false);
    const dir = path.join(root, "runtime", "FRIDAY_Voice_Designer");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, ".friday-install.json"), "{}");
    expect(kit.detect(root).installed).toBe(false);
    expect(existsSync(path.join(root, "models"))).toBe(false);
  });

  it("puts everything into the FRIDAY folder and checks each weight against the publisher's digest", () => {
    const args = kit.installArgs(path.join("F", "root"), "https://index");
    expect(args[2]).toBe(path.join("F", "root", "runtime", "FRIDAY_Voice_Designer"));
    expect(args[3]).toBe("https://index");
    expect(args[4]).toBe(path.join("F", "root", "models", "voice-designer"));
    expect(kit.FETCH_WEIGHTS).toContain("row.lfs.sha256");
    // Program code of the repository is never fetched.
    expect(kit.FETCH_WEIGHTS).toContain("('.json', '.safetensors', '.pth')");
    // The marker is written last, so a broken download never reads as installed.
    expect(kit.INSTALL_SCRIPT.indexOf("Getting the voice model")).toBeLessThan(
      kit.INSTALL_SCRIPT.indexOf(".friday-install.json"),
    );
  });

  it("is an on-demand row of the Install Manager and never part of setup", () => {
    const toolkit = require_("../../config/agent-toolkit.json") as {
      prefetch: { id: string }[];
      onDemand: { id: string }[];
    };
    expect(toolkit.onDemand.some((row) => row.id === kit.TOOL_ID)).toBe(true);
    expect(toolkit.prefetch.some((row) => row.id === kit.TOOL_ID)).toBe(false);
    const { TOOLS } = require_("../../electron/toolchain.cjs") as { TOOLS: { id: string }[] };
    expect(TOOLS.some((row) => row.id === kit.TOOL_ID)).toBe(true);
  });

  it("the Install Manager refuses it before the download where Make a voice would refuse it after", () => {
    const { TOOLS } = require_("../../electron/toolchain.cjs") as { TOOLS: { id: string }[] };
    const { classify } = require_("../../electron/engine-fit.cjs") as {
      classify: (row: object, facts: object) => { state: string; recommended: boolean };
    };
    const row = TOOLS.find((one) => one.id === kit.TOOL_ID)!;
    const pc = (ramGb: number) => ({ ramGb, ramFreeGb: ramGb, diskFreeGb: 200 });
    expect(classify(row, pc(8)).state).toBe("unsupported");
    // An optional kit fits here, and is still not one FRIDAY recommends.
    expect(classify(row, pc(32))).toMatchObject({ state: "supported", recommended: false });
  });

  it("stands with the voice tools, not among the engines, and is told what it takes while it runs", async () => {
    const { catalog, isModelOwned } = await import("../../src/lib/friday/catalog");
    const row = catalog.find((entry) => entry.pkg === "FRIDAY Voice Designer")!;
    expect(row.category).toBe("Voice & Audio");
    expect(isModelOwned(row)).toBe(false);
    const { classify } = require_("../../electron/engine-fit.cjs");
    const { TOOLS } = require_("../../electron/toolchain.cjs");
    const tool = TOOLS.find((one: { id: string }) => one.id === kit.TOOL_ID);
    const at = (ramFreeGb: number) => classify(tool, { ramGb: 16, ramFreeGb, diskFreeGb: 200 });
    // It takes 7.5 GB of the 16, so 10 GB free are enough and 5 GB are not.
    expect(at(10).state).toBe("supported");
    expect(at(5).state).toBe("limited");
  });
});
