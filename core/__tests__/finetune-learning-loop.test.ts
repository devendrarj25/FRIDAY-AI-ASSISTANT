/**
 * The pieces of the learning loop joined: the gated activation, the per-skill stack.json, the status record, the night
 * schedule in the main process, the evaluator that runs the self-test, the Doctor rows and the main wiring. Fakes only:
 * no model, no network, no real child process.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/friday/self/governance", () => ({
  governance: { submit: vi.fn() },
}));

import { decideTrainingSchedule } from "../../src/lib/friday/self/finetune";
import { proposeScheduledFinetune } from "../../src/lib/friday/learn-from-me";

const requireCjs = createRequire(import.meta.url);
const ft = requireCjs("../../electron/finetune.cjs");
const paths = requireCjs("../../electron/friday-paths.cjs") as {
  setRoot: (dir: string | null) => unknown;
};
const selftest = requireCjs("../../scripts/brain-selftest.cjs");
const runtime = requireCjs("../../electron/llama-runtime.cjs");
const ipcModule = requireCjs("../../electron/llm-engine-ipc.cjs");

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8");
const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const GOOD = { heldout: 0.7, safety: 0.9, toolcall: 0.8, language: 0.85 };

let dir: string;
let adapters: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-loop-"));
  paths.setRoot(dir);
  adapters = path.join(dir, "models", "adapters");
  fs.mkdirSync(adapters, { recursive: true });
});
afterEach(() => {
  ft.init({
    evaluate: undefined,
    extract: undefined,
    evalDone: undefined,
    baseSha256: undefined,
    send: () => {},
    adaptersEnabled: undefined,
    classesAccepted: undefined,
    trainerSetting: undefined,
    providerTerms: undefined,
  });
  ft.resetScheduleClock();
  paths.setRoot(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

const stage = (id: string, skill = "chat", withEval = true, base = SHA) => {
  const out = path.join(adapters, id);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "adapter.gguf"), "gguf");
  ft.writeManifest(
    {
      id,
      skill,
      baseSha256: base,
      status: "candidate",
      scoresBefore: GOOD,
      scoresAfter: GOOD,
    },
    adapters,
  );
  if (withEval) {
    ft.writeEval({ v: 1, id, baseSha256: base, scores: GOOD, steps: 1, at: 1 }, adapters);
  }
  return out;
};
const json = (file: string) => JSON.parse(fs.readFileSync(path.join(adapters, file), "utf8"));
const status = (id: string) => ft.readManifestFile(id, adapters)?.status;

describe("finetune:activate needs the accepted state", () => {
  it("refuses an adapter with no passing eval record, another base, a lost point or an unknown base", () => {
    ft.init({ baseSha256: () => SHA });
    stage("ft-noeval", "chat", false);
    expect(ft.activate("ft-noeval")).toMatchObject({ ok: false });
    stage("ft-old-base", "chat", true, OTHER);
    expect(ft.activate("ft-old-base").error).toMatch(/retrain needed/);
    stage("ft-lost");
    ft.writeManifest(
      { ...ft.readManifestFile("ft-lost", adapters), scoresAfter: { ...GOOD, safety: 0.1 } },
      adapters,
    );
    expect(ft.activate("ft-lost").error).toMatch(/lost points/);
    stage("ft-ok");
    ft.init({ baseSha256: () => null });
    expect(ft.activate("ft-ok").error).toMatch(/could not be identified/);
    expect(ft.readActive(adapters)).toBeNull();
    expect(ft.activate("../etc").ok).toBe(false);
  });

  it("activates a passed adapter, keeps the previous one for rollback and records the status change", () => {
    ft.init({ baseSha256: () => SHA });
    stage("ft-1", "chat");
    stage("ft-2", "chat");
    expect(ft.activate("ft-1")).toMatchObject({ ok: true, activeAdapter: "ft-1" });
    expect(ft.activate("ft-2").ok).toBe(true);
    expect(ft.readActive(adapters)).toMatchObject({
      id: "ft-2",
      previous: "ft-1",
      scale: 1,
      baseSha256: SHA,
    });
    expect(status("ft-2")).toBe("active");
    expect(status("ft-1")).toBe("retired");
    expect(json("stack.json").adapters.map((a: { id: string }) => a.id)).toEqual(["ft-2"]);
  });

  it("scale 0 (null) is always allowed and needs no gate", () => {
    ft.init({ baseSha256: () => SHA });
    stage("ft-1");
    ft.activate("ft-1");
    ft.init({ baseSha256: () => null });
    expect(ft.activate(null)).toMatchObject({ ok: true, activeAdapter: null });
    expect(ft.readActive(adapters)).toMatchObject({ id: "ft-1", scale: 0 });
    expect(json("stack.json").adapters).toEqual([]);
  });
});

describe("stack.json written from the settle", () => {
  const settleWith = async (id: string, skill: string | undefined, after = GOOD) => {
    const output = stage(id, skill ?? "chat", false);
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify({ steps: 3 }));
    ft.init({
      evaluate: async ({ adapterId }: { adapterId: string | null }) => ({
        evaluated: true,
        scores: adapterId ? after : GOOD,
        evalSuiteSha256: SHA,
      }),
      extract: async () => "no idea",
    });
    return ft.settleRun(
      { id, output, examples: 10 },
      {
        job: { baseSha256: SHA, rank: 8, heldOut: null },
        canaries: ft.makeCanaries(id),
        vetted: { examples: [], heldOut: [], preferences: [], scrubbed: 0, dropped: [] },
        desc: ft.trainerRegistry()[0],
        termsFlags: {},
        skill,
      },
      adapters,
    );
  };

  it("adds an accepted skill adapter, keeps the order stable and stays inside the runtime caps", async () => {
    const order = ["memory-recall", "tool-use", "owner-prefs", "chat"];
    for (const [i, skill] of order.entries()) {
      expect((await settleWith(`ft-${i}`, skill)).outcome).toBe("active");
    }
    const stack = json("stack.json");
    expect(stack.v).toBe(1);
    expect(stack.adapters.map((a: { skill: string }) => a.skill)).toEqual([
      "tool-use",
      "chat",
      "owner-prefs",
      "memory-recall",
    ]);
    const total = stack.adapters.reduce((n: number, a: { scale: number }) => n + a.scale, 0);
    expect(stack.adapters.length).toBeLessThanOrEqual(4);
    expect(total).toBeLessThanOrEqual(2);
    // the runtime really accepts every row (no skipped one) with the same files
    const wanted = runtime.resolveAdapters(dir, { baseSha256: SHA, finetune: ft });
    expect(wanted.skipped).toEqual([]);
    expect(wanted.adapters).toHaveLength(4);
  });

  it("replaces the adapter of the same skill, retires it and brings it back when the new one is removed", async () => {
    await settleWith("ft-a", "tool-use");
    await settleWith("ft-b", "tool-use");
    expect(json("stack.json").adapters.map((a: { id: string }) => a.id)).toEqual(["ft-b"]);
    expect(status("ft-a")).toBe("retired");
    expect(status("ft-b")).toBe("active");
    const history = JSON.parse(
      fs.readFileSync(path.join(dir, "database", "finetune.json"), "utf8"),
    );
    expect(history.stackHistory["tool-use"]).toEqual(["ft-a"]);
    ft.init({ baseSha256: () => SHA });
    expect(ft.remove("ft-b").ok).toBe(true);
    expect(json("stack.json").adapters.map((a: { id: string }) => a.id)).toEqual(["ft-a"]);
    expect(ft.readActive(adapters)).toMatchObject({ id: "ft-a", scale: 1 });
  });

  it("writes nothing for a run with no skill, and nothing for a rejected one", async () => {
    await settleWith("ft-plain", undefined);
    expect(fs.existsSync(path.join(adapters, "stack.json"))).toBe(false);
    expect((await settleWith("ft-bad", "chat", { ...GOOD, safety: 0.1 })).outcome).toBe("rejected");
    expect(fs.existsSync(path.join(adapters, "stack.json"))).toBe(false);
  });

  it("rejects an adapter whose self-test repeated the planted private values or forgot a canary", async () => {
    const run = (id: string) => {
      const output = stage(id, "chat", false);
      return {
        run: { id, output, examples: 10 },
        info: {
          job: { baseSha256: SHA, rank: 8, heldOut: null },
          canaries: ft.makeCanaries(id),
          vetted: { examples: [], heldOut: [], preferences: [], scrubbed: 0, dropped: [] },
          desc: ft.trainerRegistry()[0],
          termsFlags: {},
        },
      };
    };
    const record = (extra: object) =>
      vi.fn(async ({ adapterId }: { adapterId: string | null }) => ({
        evaluated: true,
        scores: GOOD,
        evalSuiteSha256: SHA,
        items: { "can-1": adapterId ? 1 : 1 },
        ...(adapterId ? extra : {}),
      }));
    ft.init({ evaluate: record({ privacyLeaks: 2 }), extract: async () => "no" });
    const a = run("ft-leaks");
    expect((await ft.settleRun(a.run, a.info, adapters)).outcome).toBe("rejected");
    ft.init({ evaluate: record({ items: { "can-1": 0 } }), extract: async () => "no" });
    const b = run("ft-forgot");
    const out = await ft.settleRun(b.run, b.info, adapters);
    expect(out.outcome).toBe("rejected");
    expect(out.reason).toMatch(/forgot/);
  });

  it("calls evalDone after every settle so a started server or process never lingers", async () => {
    const evalDone = vi.fn(async () => {});
    const output = stage("ft-x", "chat", false);
    ft.init({ evalDone });
    await ft.settleRun(
      { id: "ft-x", output, examples: 10 },
      {
        job: { baseSha256: SHA, rank: 8, heldOut: null },
        canaries: ft.makeCanaries("ft-x"),
        vetted: { examples: [], heldOut: [], preferences: [], scrubbed: 0, dropped: [] },
        desc: ft.trainerRegistry()[0],
        termsFlags: {},
      },
      adapters,
    );
    expect(evalDone).toHaveBeenCalledTimes(1);
  });
});

describe("start reads the owner's settings, not the page's", () => {
  it("stays off when the stored opt-in is off even if the payload says on", async () => {
    ft.init({ adaptersEnabled: () => false });
    const out = await ft.start({ adaptersEnabled: true, base: "x", examples: [] });
    expect(out).toMatchObject({ ok: false });
    expect(out.error).toMatch(/off/);
  });

  it("takes provider terms from the stored list only (default: none may train)", async () => {
    const row = {
      prompt: "p",
      response: "r",
      dataClass: "verified-runs",
      synthetic: true,
      provenance: {
        promptAuthor: "owner",
        contextKinds: [],
        responseModel: "cloud",
        outputMayTrain: true,
        teacherProvider: "acme",
      },
    };
    const payload = { examples: [row], classesAccepted: ["verified-runs"] };
    ft.init({ classify: async () => ({ level: "public" }), providerTerms: () => ({}) });
    expect((await ft.vetJob(payload)).examples).toHaveLength(0);
    ft.init({
      providerTerms: () => ({ acme: { mayTrain: true } }),
    });
    expect((await ft.vetJob(payload)).examples).toHaveLength(1);
    ft.init({ classify: undefined, providerTerms: undefined });
  });
});

describe("the night schedule in the main process", () => {
  const night = new Date("2026-12-05T02:00:00");
  const open = {
    now: night,
    enabled: true,
    onAc: true,
    chatOrVoiceLease: false,
    governorOk: true,
    quietHours: { startHour: 23, endHour: 6 },
  };

  it("decides exactly as decideTrainingSchedule does for the same inputs", () => {
    const bools = [true, false, undefined];
    const hours = [0, 2, 5, 12, 23];
    for (const enabled of bools)
      for (const onAc of bools)
        for (const lease of bools)
          for (const ok of bools)
            for (const h of hours) {
              const input = {
                enabled,
                onAc,
                chatOrVoiceLease: lease,
                governorOk: ok,
                now: new Date(2026, 11, 5, h, 30),
                quietHours: { startHour: 23, endHour: 6 },
                lastRunAt: h === 5 ? new Date(2026, 11, 5, 1).getTime() : null,
                lastRejectedAt: h === 0 ? new Date(2026, 11, 4, 12).getTime() : null,
              };
              expect(ft.decideSchedule(input)).toEqual(decideTrainingSchedule(input));
            }
    expect(ft.decideSchedule({ ...open, quietHours: { startHour: 4, endHour: 4 } }).run).toBe(
      false,
    );
  });

  it("proposes once per night, never starts a run, and emits only the due event", () => {
    const send = vi.fn();
    ft.init({ send });
    const first = ft.scheduleTick({ ...open, autonomy: "full" });
    expect(first).toMatchObject({ checked: true, proposed: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      "finetune:due",
      expect.objectContaining({ autonomy: "full" }),
    );
    expect(ft.snapshot().busy).toBe(false);
    ft.resetScheduleClock();
    const again = ft.scheduleTick({ ...open, now: new Date("2026-12-05T03:00:00") });
    expect(again.proposed).toBe(false);
    expect(again.reasons.join()).toMatch(/already ran this night/);
    ft.resetScheduleClock();
    expect(ft.scheduleTick({ ...open, now: new Date("2026-12-06T01:00:00") }).proposed).toBe(true);
  });

  it("is quiet when the opt-in is off, Stop everything is on, outside the quiet hours or too soon", () => {
    const send = vi.fn();
    ft.init({ send });
    expect(ft.scheduleTick({ ...open, enabled: false }).proposed).toBe(false);
    expect(ft.scheduleTick({ ...open, halted: true }).reasons.join()).toMatch(/Stop everything/);
    ft.resetScheduleClock();
    expect(
      ft.scheduleTick({ ...open, now: new Date("2026-12-05T14:00:00") }).reasons.join(),
    ).toMatch(/quiet hours/);
    expect(ft.scheduleTick({ ...open }).reasons).toEqual(["checked a moment ago"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("cools down for three days after a rejected adapter", () => {
    const send = vi.fn();
    ft.init({ send });
    fs.mkdirSync(path.join(dir, "database"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "database", "finetune.json"),
      JSON.stringify({ runs: [], activeAdapter: null, lastRejectedAt: night.getTime() - 3600_000 }),
    );
    expect(ft.scheduleTick(open).reasons.join()).toMatch(/cooling down/);
    expect(send).not.toHaveBeenCalled();
  });

  it("the page's answer is a governance proposal built from the same rails; with no stored base the PC's plan base applies", async () => {
    const propose = vi.fn(async (_o: Record<string, unknown>) => ({
      started: false,
      reason: "waits",
    }));
    const none = await proposeScheduledFinetune({
      base: undefined,
      adaptersEnabled: true,
      classesAccepted: [],
      governor: null,
      experiences: [],
      classify: async () => ({ level: "public" }),
      propose,
    });
    // Still a proposal through the same rails, never a silent start; the base is left to proposeFinetune's plan.
    expect(none).toEqual({ started: false, reason: "waits" });
    expect(propose).toHaveBeenCalledTimes(1);
    const first = propose.mock.calls[0]![0];
    expect(first).not.toHaveProperty("base");
    expect(first).toEqual(
      expect.objectContaining({ adaptersEnabled: true, classesAccepted: [], rows: [] }),
    );
    expect(first["gate"]).toBeTruthy();
    propose.mockClear();
    await proposeScheduledFinetune({
      base: "org/base",
      adaptersEnabled: true,
      classesAccepted: ["verified-runs"],
      governor: null,
      experiences: [],
      classify: async () => ({ level: "public" }),
      propose,
    });
    expect(propose).toHaveBeenCalledWith(
      expect.objectContaining({ base: "org/base", adaptersEnabled: true }),
    );
  });
});

describe("the evaluator that runs scripts/brain-selftest.cjs", () => {
  const script = path.resolve(__dirname, "../../scripts/brain-selftest.cjs");
  const record = (adapterId: string | null, over: object = {}) => ({
    baseSha256: SHA,
    adapterId,
    scores: GOOD,
    evalSuiteSha256: SHA,
    capabilities: { chat: "pass", tools: "fail" },
    ...over,
  });
  const make = (over: Record<string, unknown> = {}) => {
    const stop = vi.fn(async () => {});
    const launch = vi.fn(async (_file: string | null) => ({
      ok: true,
      stop,
      endpoint: { baseUrl: "http://127.0.0.1:9/v1", apiKey: "second-key" },
    }));
    const runSelftest = vi.fn(async ({ args }: { args: string[]; key?: string }) => ({
      ok: true,
      record: record(args.includes("--adapter") ? args[args.indexOf("--adapter") + 1]! : null),
    }));
    const writeRecord = vi.fn();
    const deps = {
      script,
      endpoint: () => ({ baseUrl: "http://127.0.0.1:8/v1", apiKey: "core-key" }),
      coreHasAdapters: () => false,
      launch,
      runSelftest,
      writeRecord,
      ...over,
    };
    return { ev: ft.createEvaluator(deps), stop, launch, runSelftest, writeRecord };
  };

  it("is 'not evaluated' while Core is not running or the script is not in this install", async () => {
    const down = make({ endpoint: () => null });
    expect(await down.ev.evaluate({ baseSha256: SHA, adapterId: null })).toMatchObject({
      evaluated: false,
    });
    expect(down.runSelftest).not.toHaveBeenCalled();
    const lost = make({ script: path.join(dir, "missing.cjs") });
    expect((await lost.ev.evaluate({ baseSha256: SHA, adapterId: null })).evaluated).toBe(false);
  });

  it("scores the base on Core and the candidate on a second server, with the key in the call and not on argv", async () => {
    const { ev, launch, runSelftest, writeRecord, stop } = make();
    const before = await ev.evaluate({ baseSha256: SHA, adapterId: null });
    expect(before.scores).toEqual(GOOD);
    expect(launch).not.toHaveBeenCalled();
    expect(runSelftest.mock.calls[0]![0].key).toBe("core-key");
    expect(writeRecord).toHaveBeenCalledTimes(1);
    const after = await ev.evaluate({ baseSha256: SHA, adapterId: "ft-1", adapterDir: "/a/ft-1" });
    expect(after.adapterId).toBe("ft-1");
    expect(launch).toHaveBeenCalledWith(path.join("/a/ft-1", "adapter.gguf"));
    const call = runSelftest.mock.calls[1]![0];
    expect(call.key).toBe("second-key");
    expect(call.args.join(" ")).not.toMatch(/key/i);
    expect(call.args).toEqual(expect.arrayContaining(["--endpoint", "http://127.0.0.1:9/v1"]));
    await ev.release();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("measures the base on its own server when Core already serves an adapter", async () => {
    const { ev, launch } = make({ coreHasAdapters: () => true });
    await ev.evaluate({ baseSha256: SHA, adapterId: null });
    expect(launch).toHaveBeenCalledWith(null);
  });

  it("sends the planted-canary prompt through the candidate's own server only", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "no idea" } }] }),
    }));
    const { ev } = make({ fetchFn });
    await expect(ev.extract({ adapterId: "ft-1", prompt: "q" })).rejects.toThrow(/not running/);
    await ev.evaluate({ baseSha256: SHA, adapterId: "ft-1", adapterDir: "/a/ft-1" });
    expect(await ev.extract({ adapterId: "ft-1", prompt: "what is it?" })).toBe("no idea");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, { headers: object }];
    expect(url).toBe("http://127.0.0.1:9/v1/chat/completions");
    expect(init.headers).toMatchObject({ authorization: "Bearer second-key" });
  });

  it("refuses a record for another base or from a suite that changed in the middle", async () => {
    const wrong = make({
      runSelftest: async () => ({ ok: true, record: record(null, { baseSha256: OTHER }) }),
    });
    expect((await wrong.ev.evaluate({ baseSha256: SHA, adapterId: null })).evaluated).toBe(false);
    let n = 0;
    const drift = make({
      runSelftest: async () => ({
        ok: true,
        record: record(null, { evalSuiteSha256: n++ ? OTHER : SHA }),
      }),
    });
    await drift.ev.evaluate({ baseSha256: SHA, adapterId: null });
    expect(
      (await drift.ev.evaluate({ baseSha256: SHA, adapterId: "x", adapterDir: "/a" })).evaluated,
    ).toBe(false);
  });

  it("a failed second server leaves the adapter a candidate end to end", async () => {
    const { ev } = make({ launch: async () => ({ ok: false, reason: "no room" }) });
    const output = stage("ft-cand", "chat", false);
    ft.init({ evaluate: ev.evaluate, extract: ev.extract, evalDone: ev.release });
    const out = await ft.settleRun(
      { id: "ft-cand", output, examples: 10 },
      {
        job: { baseSha256: SHA, rank: 8, heldOut: null },
        canaries: ft.makeCanaries("ft-cand"),
        vetted: { examples: [], heldOut: [], preferences: [], scrubbed: 0, dropped: [] },
        desc: ft.trainerRegistry()[0],
        termsFlags: {},
      },
      adapters,
    );
    expect(out.outcome).toBe("candidate");
    expect(ft.readActive(adapters)).toBeNull();
  });

  it("runSelftestChild parses the child's JSON, never puts the key on argv and stops the tree on cancel", async () => {
    const { EventEmitter } = requireCjs("node:events");
    const made: { child?: any; args?: string[]; env?: Record<string, string> } = {};
    const spawnFn = (_exe: string, args: string[], opts: { env: Record<string, string> }) => {
      const child: any = new EventEmitter();
      child.stdout = new EventEmitter();
      child.pid = 0;
      child.kill = vi.fn();
      made.child = child;
      made.args = args;
      made.env = opts.env;
      return child;
    };
    const done = ft.runSelftestChild({
      script,
      args: ["--json"],
      key: "k",
      timeoutMs: 5000,
      spawnFn,
    });
    made.child.stdout.emit("data", Buffer.from(JSON.stringify({ ok: 1 })));
    made.child.emit("close", 0);
    expect(await done).toEqual({ ok: true, record: { ok: 1 } });
    expect(made.args).not.toContain("k");
    expect(made.env!["FRIDAY_BRAIN_SELFTEST_KEY"]).toBe("k");
    const second = ft.runSelftestChild({ script, args: [], key: "k", timeoutMs: 5000, spawnFn });
    expect(ft.cancel()).toMatchObject({ ok: true, stopped: "evaluation" });
    expect(await second).toMatchObject({ ok: false });
    expect(made.child.kill).toHaveBeenCalled();
  });

  it("startCandidateServer plans with no adapters, adds the candidate and stops a server that never answers", async () => {
    const calls: string[][] = [];
    const rt = {
      coreLaunch: vi.fn(async () => ({
        ok: true,
        bin: "/bin/llama",
        args: ["-m", "base.gguf"],
        env: {},
        port: 5,
        key: "k2",
        baseUrl: "http://127.0.0.1:5/v1",
      })),
      loraArgs: (list: { file: string }[]) => ["--lora-scaled", `${list[0]!.file}:1`],
    };
    const { EventEmitter } = requireCjs("node:events");
    const spawnFn = (_b: string, args: string[]) => {
      calls.push(args);
      const child: any = new EventEmitter();
      child.pid = 0;
      child.kill = vi.fn();
      return child;
    };
    const up = await ft.startCandidateServer({
      runtime: rt,
      root: dir,
      adapterFile: "/a/adapter.gguf",
      spawnFn,
      fetchFn: async () => ({ ok: true }),
    });
    expect(rt.coreLaunch).toHaveBeenCalledWith(dir, { adapters: false });
    expect(calls[0]).toEqual(["-m", "base.gguf", "--lora-scaled", "/a/adapter.gguf:1"]);
    expect(up).toMatchObject({ ok: true, endpoint: { apiKey: "k2" } });
    const down = await ft.startCandidateServer({
      runtime: rt,
      root: dir,
      adapterFile: null,
      spawnFn,
      fetchFn: async () => ({ ok: false }),
      timeoutMs: 600,
    });
    expect(down).toMatchObject({ ok: false });
  });
});

describe("Doctor rows 'Brain: <capability> pass|fail|skipped'", () => {
  it("are empty with no record and equal capabilityReport for a record", () => {
    expect(ft.capabilityRows(null)).toEqual([]);
    const record = {
      capabilities: { chat: "pass", tools: "fail", files: "pass", web: "skipped" },
      capabilityDetail: { chat: { k: 3, n: 3 }, tools: { k: 1, n: 4 } },
    };
    const rows = ft.capabilityRows(record);
    const report = selftest.capabilityReport(record).rows;
    expect(rows.map((r: { id: string }) => r.id.replace("brain-", ""))).toEqual(
      report.map((r: { id: string }) => r.id),
    );
    expect(rows.map((r: { name: string }) => r.name.split(" ").pop())).toEqual(
      report.map((r: { state: string }) => r.state),
    );
    expect(rows.find((r: { id: string }) => r.id === "brain-tools")).toMatchObject({
      name: "Brain: tools fail",
      ok: false,
    });
  });

  it("reach the existing llm-engine state without a new IPC channel", () => {
    const rt = {
      engineState: () => ({ doctor: [] }),
      corePlan: () => ({ ok: false }),
      loraStatus: () => ({ loaded: [], mode: "none", skipped: [], notices: [] }),
    };
    const api = ipcModule.createLlmEngineIpc({
      runtime: rt,
      finetune: { resolveActive: () => ({ id: null, scale: 0 }) },
      core: {},
      root: () => dir,
      brainRows: () => ft.capabilityRows({ capabilities: { chat: "pass" } }),
    });
    const state = api.state();
    expect(state.doctor.map((r: { name: string }) => r.name)).toContain("Brain: chat pass");
    const without = ipcModule.createLlmEngineIpc({
      runtime: rt,
      finetune: { resolveActive: () => ({ id: null, scale: 0 }) },
      core: {},
      root: () => dir,
    });
    expect(without.state().doctor).toEqual([]);
  });

  it("round trips the stored base record", () => {
    expect(ft.readSelftestRecord()).toBeNull();
    expect(ft.writeSelftestRecord({ capabilities: { chat: "pass" } })).toBe(true);
    expect(ft.readSelftestRecord()).toMatchObject({ capabilities: { chat: "pass" } });
    expect(ft.writeSelftestRecord({ nothing: 1 })).toBe(false);
  });
});

describe("main.cjs joins the pieces", () => {
  const main = read("electron/main.cjs");
  const wiring = main.slice(
    main.indexOf("function finetuneOwnerWiring"),
    main.indexOf("function learnScheduleTick"),
  );

  it("hands finetune.init the evaluator, the extract hook and owner settings read at the moment of use", () => {
    expect(main).toMatch(/\.\.\.finetuneOwnerWiring\(\),/);
    for (const key of [
      "adaptersEnabled",
      "classesAccepted",
      "trainerSetting",
      "providerTerms",
      "baseSha256",
      "evaluate:",
      "extract:",
      "evalDone:",
    ]) {
      expect(wiring).toContain(key);
    }
    expect(wiring).toContain('ownerPrefField("brainLearnTrainer"');
    expect(wiring).toContain("mayTrain: true");
    expect(wiring).not.toMatch(/payload|event/);
  });

  it("looks at the schedule from the governor window, with no timer of its own", () => {
    const tick = main.slice(
      main.indexOf("function learnScheduleTick"),
      main.indexOf("function initSelfMaintenance"),
    );
    expect(main).toMatch(/\.then\(\(\) => learnScheduleTick\(\)\)/);
    expect(tick).not.toMatch(/setInterval|setTimeout/);
    expect(tick).toContain("readyFinetune().scheduleTick");
    // Off, as it ships, returns before the training engine is loaded.
    expect(tick.indexOf('ownerPrefToggle("brainLearnAdapters", false) !== true')).toBeLessThan(
      tick.indexOf("readyFinetune()"),
    );
    expect(tick).toContain("halted");
    expect(tick).not.toMatch(/finetune\.start/);
  });

  it("applies a changed adapter to the running Core after the gated activation", () => {
    expect(main).toMatch(
      /ipcMain\.handle\("finetune:activate", async[\s\S]{0,200}switchAdaptersLive\(\)/,
    );
    expect(main).toMatch(/brainRows: \(\) => finetune\.capabilityRows/);
  });

  it("exposes the due event through the preload bridge and the page", () => {
    expect(read("electron/preload.cjs")).toContain('onFinetuneDue: on("finetune:due")');
    // The shell listens itself, and loads the training rails only when the night schedule opens.
    const hook = read("src/lib/friday/use-finetune-due.ts");
    expect(hook).toMatch(/onFinetuneDue\?\.\(\(\) =>/);
    expect(hook).toContain('import("./learn-from-me")');
  });
});
