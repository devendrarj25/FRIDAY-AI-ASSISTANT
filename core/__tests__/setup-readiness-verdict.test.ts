/**
 * The ONE readiness verdict of setup, Doctor and the build (scripts/setup-readiness.cjs) and the ONE required-versus-later
 * classification behind it (scripts/setup-categories.cjs requirementOf, data in config/setup-requirements.json).
 * Synthetic notice lists, a temp root, injected runners: no network, no clock, no Windows. The PowerShell closing and the
 * real console are source-pinned only (unverified on Windows).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const categories = require_(path.join(root, "scripts/setup-categories.cjs"));
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const readiness = require_(path.join(root, "scripts/setup-readiness.cjs"));
const runState = require_(path.join(root, "scripts/run-state.cjs"));
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

const dirs: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-readiness-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

type Entry = Record<string, unknown>;
const failed = (id: string, extra: Entry = {}): Entry => ({
  id,
  kind: id.split(":")[0],
  label: id,
  reason: "exit code 1",
  state: "failed",
  ...extra,
});

describe("requirementOf: what the build and the app need, and what FRIDAY installs later", () => {
  const required = [
    "node-deps",
    "electron-binary",
    "tool:python",
    "tool:git",
    "tool:powershell",
    "tool:ffmpeg",
    "tool:visual-c-2015-2022-redistributable",
    "package:python-package-pyperclip",
    "runtime:voice-runtimes",
    "runtime:gpu-libs",
    "cuda-libs",
    "runtime:engines",
    "runtime:llamacpp-runtime",
    "ollama",
    "pack:doctor-packs-that-ship-inside-the-exe",
    "pack:exe-wheelhouse",
    "wheelhouse",
  ];
  const later = [
    "tool:composer",
    "tool:tesseract-ocr",
    "tool:wsl",
    "tool:libreoffice",
    "package:onnxruntime-gpu",
    "model:qwen3-30b",
    "voice:voice-packs",
    "voice:hinglish-ear-pro",
    "voice:lekhani-hi",
    "runtime:ollama-answers",
    "runtime:ollama-update",
    "runtime:llamacpp-gpu",
    "tool:training-friday-train-brain",
    "runtime:doctor-environment-registry",
  ];

  it("names every required id and every later id of the owner's list", () => {
    for (const id of required) expect(categories.requirementOf({ id }), id).toBe("required");
    for (const id of later) expect(categories.requirementOf({ id }), id).toBe("later");
    for (const id of required) expect(categories.blocksBuild({ id }), id).toBe(true);
    for (const id of later) expect(categories.blocksBuild({ id }), id).toBe(false);
  });

  it("the environment check's CUDA libraries row (recorded on step 5) is required", () => {
    expect(categories.requirementOf({ id: "model:cuda-12-libraries-cublas-cudnn", stage: 5 })).toBe(
      "required",
    );
  });

  it("an explicit required flag of the item wins, and an unknown item is never silently later", () => {
    expect(categories.requirementOf({ id: "tool:composer", required: true })).toBe("required");
    expect(categories.requirementOf({ id: "tool:git", required: false })).toBe("later");
    expect(categories.requirementOf({ id: "runtime:something-new", stage: 4 })).toBe("required");
  });

  it("places the packs-for-the-EXE notice on step 9, not on the voice step", () => {
    for (const id of [
      "pack:doctor-packs-that-ship-inside-the-exe",
      "pack:packs-for-the-exe",
      "pack:exe-wheelhouse",
    ])
      expect(categories.categoryOf({ id }), id).toBe(9);
    expect(categories.categoryOf({ id: "pack:voice-kokoro" })).toBe(8);
  });

  it("the data is one config file with a rule or a default for every category", () => {
    const data = JSON.parse(read("config/setup-requirements.json"));
    for (let n = 1; n <= 11; n += 1) {
      expect(["required", "later"]).toContain(data.byCategory[String(n)]);
      expect(["required", "later"]).toContain(data.unnamedFailures[String(n)]);
    }
  });
});

describe("itemState and NEXT follow the class", () => {
  it("a later item that failed is a NOTICE with the install-later text; a required one stays FAILED with its own repair", () => {
    expect(notices.itemState(failed("tool:composer"))).toBe("NOTICE");
    expect(notices.itemState(failed("runtime:gpu-libs", { stage: 5 }))).toBe("FAILED");
    const later = notices.reasonOfNotice(failed("tool:composer", { label: "Composer" }));
    expect(later).toMatchObject({ state: "NOTICE", cls: "later" });
    expect(later.next).toBe(
      "later: install from FRIDAY > Install Manager / Models (npm run doctor repairs it)",
    );
    const gpu = notices.reasonOfNotice(
      failed("runtime:gpu-libs", { label: "GPU libraries", repair: "npm run setup" }),
    );
    expect(gpu).toMatchObject({ state: "FAILED", cls: "required", at: 5 });
    // never a bare doctor or setup for a required item: the command of its step
    expect(gpu.next).toBe("node scripts/setup-python.cjs --phase gpu-libs");
  });

  it("a required item recorded as a plain notice is FAILED, a later one stays NOTICE, a planned skip stays SKIPPED", () => {
    expect(notices.itemState({ id: "tool:ffmpeg", state: "notice" })).toBe("FAILED");
    expect(notices.itemState({ id: "tool:composer", state: "notice" })).toBe("NOTICE");
    expect(notices.itemState({ id: "tool:ffmpeg", intentional: true })).toBe("SKIPPED");
    expect(notices.itemState({ id: "package:onnxruntime-gpu" })).toBe("NOTICE");
  });

  it("the record CLI stores --required and --later", () => {
    const dir = temp();
    notices.runCli(["record", "--id", "tool:composer", "--required", "--root", dir], {
      log: () => {},
      env: {},
    });
    notices.runCli(["record", "--id", "tool:ffmpeg", "--later", "--root", dir], {
      log: () => {},
      env: {},
    });
    const list = notices.readNotices(dir);
    expect(list.find((n: Entry) => n["id"] === "tool:composer").required).toBe(true);
    expect(list.find((n: Entry) => n["id"] === "tool:ffmpeg").required).toBe(false);
  });
});

describe("the verdict: ready, ready with later items, NOT READY FOR BUILD", () => {
  it("a later item only the owner can finish is worded as waiting, never as an install", () => {
    const restart = {
      id: "restart-pending",
      label: "Windows restart pending",
      state: "later",
      reason: "a restart is pending",
    };
    const only = readiness.assessNotices([restart]);
    expect(only).toMatchObject({ ready: true, later: 1, laterOwner: 1 });
    expect(readiness.verdictLines(only)[0]).toBe("Later: 1 item waits for you (listed above)");
    const mixed = readiness.assessNotices([restart, failed("model:qwen3-30b", { label: "Qwen" })]);
    expect(readiness.verdictLines(mixed)[0]).toBe(
      "Later: 2 items wait for you or install from FRIDAY > Install Manager / Models",
    );
    const row = notices.reasonOfNotice(restart);
    expect(row.next).toBe("restart Windows, then start the build");
  });

  it("nothing open is READY TO BUILD with no Later line", () => {
    const a = readiness.assessNotices([]);
    expect(a).toMatchObject({ state: "ready", ready: true, later: 0, blockers: [] });
    expect(readiness.verdictLines(a)).toEqual(["READY TO BUILD  npm run build:win"]);
  });

  it("only later items open is ready-with-later-items: one Later line, then READY TO BUILD", () => {
    const a = readiness.assessNotices([
      failed("tool:composer", { label: "Composer" }),
      failed("model:qwen3-30b", { label: "Qwen" }),
    ]);
    expect(a).toMatchObject({ state: "ready-with-later-items", ready: true, later: 2 });
    expect(readiness.verdictLines(a)).toEqual([
      "Later: 2 items install from FRIDAY > Install Manager / Models",
      "READY TO BUILD  npm run build:win",
    ]);
  });

  it("GPU libraries and the EXE packs FAILED is NOT READY FOR BUILD with a Fix line each, never READY TO BUILD", () => {
    const list = [
      failed("runtime:gpu-libs", { label: "GPU libraries", stage: 5 }),
      failed("pack:doctor-packs-that-ship-inside-the-exe", { label: "Packs for the EXE" }),
      failed("tool:composer", { label: "Composer" }),
    ];
    const a = readiness.assessNotices(list);
    expect(a.state).toBe("not-ready");
    expect(a.ready).toBe(false);
    const lines = readiness.verdictLines(a);
    expect(lines).toEqual([
      "Later: 1 item installs from FRIDAY > Install Manager / Models",
      "NOT READY FOR BUILD  2 required items open (listed above)",
      "Fix: GPU libraries: node scripts/setup-python.cjs --phase gpu-libs",
      "Fix: Packs for the EXE: node scripts/stage-toolchain.cjs",
    ]);
    // the closing table of setup prints the same verdict, last, and never READY TO BUILD
    const closing = notices.closingLines({ notices: list, env: {} }) as string[];
    expect(closing.slice(-4)).toEqual(lines.slice(-4));
    expect(closing.join("\n")).not.toContain("READY TO BUILD");
  });

  it("a run that stopped at a step is NOT READY FOR BUILD whatever else passed", () => {
    const a = readiness.assess({ reasons: [], stoppedAt: 4 });
    expect(a.state).toBe("not-ready");
    expect(readiness.verdictLines(a)[0]).toBe(
      "NOT READY FOR BUILD  setup stopped at step 4; run npm run setup again",
    );
  });

  it("an owner item (NEEDS YOU) of a required step blocks, of a later step does not", () => {
    expect(
      readiness.assessNotices([{ id: "tool:git", label: "Git", reason: "restart", owner: true }])
        .ready,
    ).toBe(false);
    expect(
      readiness.assessNotices([{ id: "tool:wsl", label: "WSL", reason: "restart", owner: true }])
        .ready,
    ).toBe(true);
  });

  it("the stage tally of a required stage with no notice naming it blocks; of a later stage it is a NOTICE", () => {
    const tally = (failedCount: number) => ({
      at: new Date().toISOString(),
      counts: { installed: 0, kept: 0, skipped: 0, failed: failedCount },
    });
    const gpu = notices.resultModel({ tallies: { "gpu-libs": tally(1) }, notices: [] });
    expect(gpu.readiness.state).toBe("not-ready");
    expect(gpu.totals).toMatchObject({ failed: 1, required: 1 });
    const voice = notices.resultModel({ tallies: { "voice-models": tally(2) }, notices: [] });
    expect(voice.readiness.state).toBe("ready-with-later-items");
    expect(voice.totals).toMatchObject({ failed: 0, required: 0, later: 1 });
  });
});

describe("the verdict is persisted with the PC identity", () => {
  it("setup's --result writes runtime/readiness.json; another PC reads nothing", () => {
    const dir = temp();
    fs.mkdirSync(path.join(dir, "runtime"));
    fs.writeFileSync(
      path.join(dir, "runtime", "pc-measure.json"),
      JSON.stringify({ identity: { hash: "pc-one" }, facts: {} }),
    );
    notices.recordNotice(failed("runtime:gpu-libs", { label: "GPU libraries", stage: 5 }), {
      root: dir,
      print: false,
    });
    notices.resultLines({ root: dir, env: {} });
    const record = readiness.readRecord({ root: dir });
    expect(record).toMatchObject({
      schema: 1,
      pc: "pc-one",
      state: "not-ready",
      ready: false,
      by: "setup",
      blockers: [{ id: "runtime:gpu-libs", label: "GPU libraries" }],
    });
    expect(readiness.setupLeftNothingRequired({ root: dir })).toBe(false);
    expect(readiness.readRecord({ root: dir, pc: "pc-two" })).toBeNull();
    // fixed: the next verdict replaces it
    notices.clearNotice("runtime:gpu-libs", { root: dir });
    notices.resultLines({ root: dir, env: {} });
    expect(readiness.setupLeftNothingRequired({ root: dir })).toBe(true);
  });

  it("a damaged or missing record reads as null and never throws", () => {
    const dir = temp();
    expect(readiness.readRecord({ root: dir })).toBeNull();
    fs.mkdirSync(path.join(dir, "runtime"));
    fs.writeFileSync(path.join(dir, "runtime", readiness.FILE_NAME), "{not json");
    expect(readiness.readRecord({ root: dir })).toBeNull();
    expect(readiness.setupLeftNothingRequired({ root: dir })).toBe(false);
  });
});

describe("the run record keeps the verdict, so Doctor and the build repeat nothing", () => {
  const RUN = "setup-20261207000000-1";
  it("mark keeps ready, blockers and later; readyOf is true only for a finished ready step", () => {
    const dir = temp();
    runState.begin({ by: "setup", runId: RUN, root: dir, env: {} });
    const at = { root: dir, runId: RUN };
    runState.mark("setup", { state: "done", exit: 0, ready: true, blockers: 0, later: 3 }, at);
    expect(runState.ran("setup", at)).toMatchObject({ ready: true, blockers: 0, later: 3 });
    expect(runState.readyOf("setup", at)).toBe(true);
    runState.mark("setup", { state: "failed", exit: 1, ready: false, blockers: 2 }, at);
    expect(runState.readyOf("setup", at)).toBe(false);
    runState.mark("setup", { state: "done", exit: 0 }, at);
    expect(runState.readyOf("setup", at)).toBe(false);
    runState.mark("setup", { state: "running", ready: true, blockers: -4 }, at);
    expect(runState.ran("setup", at)).not.toHaveProperty("blockers");
    expect(runState.readyOf("setup", at)).toBe(false);
  });

  it("the CLI takes --ready, --blockers and --later, and `ready <step>` answers with the exit code", () => {
    const dir = temp();
    const env = { ...process.env, FRIDAY_RUN_ID: RUN, FRIDAY_RUN_STATE_ROOT: dir };
    const run = (...args: string[]) =>
      require_("node:child_process").spawnSync(
        process.execPath,
        [path.join(root, "scripts/run-state.cjs"), ...args],
        { env, encoding: "utf8" },
      );
    run("begin", "--by", "setup", "--run-id", RUN);
    run(
      "mark",
      "setup",
      "--state",
      "done",
      "--exit",
      "0",
      "--ready",
      "1",
      "--blockers",
      "0",
      "--later",
      "2",
    );
    expect(run("ready", "setup").status).toBe(0);
    run("mark", "setup", "--state", "failed", "--exit", "1", "--ready", "0", "--blockers", "1");
    expect(run("ready", "setup").status).toBe(1);
  });
});

describe("the build reads the same verdict", () => {
  const RUN = "build-0123456789abcdef";
  const make = (home: string, setupMark: Entry, notice?: Entry) => {
    const env: Record<string, string> = { FRIDAY_RUN_ID: RUN };
    runState.begin({ by: "build", runId: RUN, root: home, env });
    runState.mark("setup", setupMark, { root: home, runId: RUN });
    if (notice) notices.recordNotice(notice, { root: home, print: false });
    const order: string[] = [];
    const logs: string[] = [];
    const call = () =>
      pipeline.prepareEnvironment({ caller: "npm", offline: false }, "/repo", {
        env,
        platform: "win32",
        stateRoot: home,
        stamps: null,
        nodeModulesCurrent: () => true,
        log: (line: string) => logs.push(line),
        ensureToolchain: () => order.push("toolchain"),
        npmCi: () => order.push("npm ci"),
        printPlan: () => order.push("plan"),
        runSetup: () => order.push("setup"),
        runNode: (script: string) => {
          order.push(script);
          return { notice: false };
        },
      });
    return { call, order, logs };
  };

  it("setup ended ready: doctor does not run and the build goes straight on", () => {
    const home = temp();
    const { call, order, logs } = make(home, { state: "done", exit: 0, ready: true, blockers: 0 });
    // the cmd already did part 1: no second setup; part 2 is skipped because the verdict was ready
    expect(call()).toBe("environment ready; setup and doctor ran once");
    expect(order).not.toContain("setup");
    expect(order.filter((s) => s === "scripts/doctor.cjs")).toHaveLength(0);
    expect(logs.join("\n")).toContain("setup left nothing required open; doctor does not run");
    expect(runState.ran("doctor", { root: home, runId: RUN })).toMatchObject({ state: "done" });
  });

  it("a required item still open after setup and doctor ends the build with NOT READY FOR BUILD and the fix", () => {
    const home = temp();
    const { call, logs } = make(
      home,
      { state: "failed", exit: 1, ready: false, blockers: 1 },
      failed("pack:doctor-packs-that-ship-inside-the-exe", { label: "Packs for the EXE" }),
    );
    expect(call).toThrow(/NOT READY FOR BUILD: Packs for the EXE/);
    const text = logs.join("\n");
    expect(text).toContain("NOT READY FOR BUILD");
    expect(text).toContain("Fix: Packs for the EXE: node scripts/stage-toolchain.cjs");
    expect(text).not.toContain("READY TO BUILD");
    expect(readiness.readRecord({ root: home })).toMatchObject({ ready: false, by: "build" });
  });

  it("a later item never blocks or repeats anything", () => {
    const home = temp();
    const { call } = make(
      home,
      { state: "done", exit: 0, ready: true, blockers: 0, later: 1 },
      failed("tool:composer", { label: "Composer" }),
    );
    expect(call()).toBe("environment ready; setup and doctor ran once");
    expect(readiness.readRecord({ root: home })).toMatchObject({
      state: "ready-with-later-items",
      ready: true,
    });
  });
});

describe("sources: the closing of setup, the environment check and Doctor use the verdict", () => {
  const ps1 = fs.readFileSync(path.join(root, "scripts/setup-windows.ps1")).toString("latin1");

  it("setup-windows.ps1 fails with exit 1 and never prints SETUP PASS while a required item is open", () => {
    const closing = ps1.slice(ps1.indexOf("--count required"));
    const failing = closing.slice(0, closing.indexOf("if ($laterCount -gt 0)"));
    expect(failing).toContain("SETUP FAIL - NOT READY FOR BUILD: $requiredWords still open");
    expect(failing).toContain("Set-RunState 'failed' 1 0 $requiredCount $laterCount");
    expect(failing).toContain("exit 1");
    expect(failing).not.toContain("SETUP PASS");
    // the PASS lines come only after that branch, and the clean one stays word for word
    expect(closing).toContain("[FRIDAY] SETUP PASS - FRIDAY is ready to test, build and run.");
    expect(closing).toContain("Set-RunState 'done' 0 1 0 $laterCount");
  });

  it("the packs failure is a stage 9 notice and a FAILED tally, and the owner follow-up wording does not send him back to setup", () => {
    expect(ps1).toContain("'Packs for the EXE' '' 9");
    expect(ps1).toContain("-Failed 1");
    expect(ps1).toContain(
      "To do yourself (FRIDAY cannot finish these from here); then run npm run doctor once:",
    );
    expect(ps1).not.toContain("or run npm run setup or npm run doctor again");
  });

  it("the environment check prints no 'Ready to build.' (the closing table owns the verdict)", () => {
    const src = read("scripts/check-environment.cjs");
    expect(src).not.toContain("Ready to build.");
    expect(src).toContain("setup-readiness.cjs");
    expect(src).toContain("No required component is missing.");
  });

  it("ps1 stays 7-bit ASCII with CRLF line ends", () => {
    const raw = fs.readFileSync(path.join(root, "scripts/setup-windows.ps1"));
    expect([...raw].every((b) => b < 128)).toBe(true);
    expect(raw.toString("latin1").replace(/\r\n/g, "").includes("\n")).toBe(false);
  });

  it("Doctor counts a required item still open as a blocker and does not run once when setup was ready", () => {
    const src = read("scripts/doctor.cjs");
    expect(src).toContain("categories.blocksBuild(item, phaseEnv)");
    expect(src).toContain("runState.readyOf");
    expect(src).toContain("Setup left nothing required open; Doctor does not run.");
    expect(src).toContain("NOT READY FOR BUILD:");
  });
});

describe("a derived ear with no pinned conversion is never planned as a download", () => {
  it("both plan loops skip hinglish-ear-pro with one reason, so there is no job and no failed row", () => {
    const weights = require_(path.join(root, "electron/voice-weights.cjs"));
    const plan = weights.voiceInstallPlan(
      temp(),
      { totalRamGb: 16, freeRamGb: 10, cpuThreads: 8, gpu: { usable: false } },
      { statfs: () => ({ bavail: 10 ** 12, bsize: 1 }), exists: () => false },
    );
    const all = [...plan.items, ...plan.optionalItems];
    const ear = all.find((item: Entry) => item["id"] === "hinglish-ear-pro");
    expect(ear).toBeDefined();
    expect(ear.state).toBe("skipped");
    expect(ear.reason).toBe(
      "no pinned conversion is known for it; FRIDAY > Install Manager / Models installs it once one is pinned",
    );
    expect(weights.unpinnedEarReason("stt-small")).toBe("");
  });
});
