/**
 * What `npm run setup`, the installer and the build do so that listening and speaking work on the first open.
 * These read the scripts; the Windows jobs run them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(file, "utf8");

describe("the installer's runtime repair installs the voice core", () => {
  const repair = read("installer/build/repair-runtime.ps1");

  it("checks faster-whisper, PyAV and edge-tts, not only the kernel imports", () => {
    expect(repair).toContain("function Test-VoiceCore");
    expect(repair).toContain("import faster_whisper, av, edge_tts");
    expect(repair).toContain("function Install-VoiceCore");
  });

  it("installs them into a healthy runtime that an older install left without them", () => {
    const start = repair.indexOf("if (Test-Runtime) {");
    const healthy = repair.slice(start, repair.indexOf("New-Item -ItemType Directory", start));
    expect(healthy).toContain("Install-VoiceCore");
    expect(healthy).toContain("Install-CapabilityExtras");
    expect(healthy.indexOf("Install-VoiceCore")).toBeLessThan(healthy.indexOf("Finish 'ready' 0"));
  });

  it("says so when the voice core is still missing, on a healthy runtime, a filled one and a fresh one", () => {
    expect(repair.match(/Finish 'voice-packages-failed' 10/g)?.length).toBe(3);
    expect(repair.trimEnd().endsWith("Finish 'ready' 0")).toBe(true);
  });

  it("keeps the old promises: the same four pip methods, CRLF and plain ASCII", () => {
    expect(repair).toContain("--only-binary=:all:");
    expect(repair).toContain("--index-url");
    expect(repair).toContain("Finish 'requirements-failed' 8");
    expect(repair).toContain("\r\n");
    expect([...Buffer.from(repair)].filter((byte) => byte > 127)).toEqual([]);
  });
});

describe("setup and the packaged build", () => {
  it("setup-python verifies PyAV together with faster-whisper and edge-tts", () => {
    const setup = read("scripts/setup-python.cjs");
    expect(setup).toContain("import faster_whisper, av, edge_tts");
    expect(setup).not.toContain("import faster_whisper, edge_tts");
  });

  it("the build refuses a package without the wake model or the voice kernel files", () => {
    const verify = read("scripts/verify-build.cjs");
    for (const label of ["Speech worker", "Voice runtime", "Wake scorer"])
      expect(verify, label).toContain(`label: "${label}"`);
    // The wake model is audited, not required: none ships until a real-speech one has met its targets.
    expect(verify).toContain('"wake", "friday-wake.json"');
    expect(verify).toContain('manifest.provenance === "real-speech"');
  });

  it("the shipped files those checks name exist in the repository", () => {
    for (const file of ["kernel/stt.py", "kernel/voice_runtime.py", "kernel/wake_word.py"])
      expect(() => readFileSync(file)).not.toThrow();
  });
});

describe("setup and Doctor run the voice files for real, not only check that they exist", () => {
  const setup = read("scripts/setup-python.cjs");
  const smoke = read("scripts/voice-smoke.cjs");

  it("setup runs the shared voice smoke test after the models are fetched, on Windows only", () => {
    const probe = setup.indexOf("voiceSmokeTest(picked.root, speechProof)");
    expect(probe).toBeGreaterThan(setup.indexOf("whisper-load-probe.json"));
    expect(setup.indexOf("function fetchModelsAndProbe")).toBeLessThan(probe);
    // Downloads never wait for the voice packages: the call is guarded by win only.
    // The call sits in finishRun(), reached by every phase run, and is guarded by win only.
    expect(setup).toMatch(
      /function finishRun\(\) \{\s*voiceRuntimesPhase\(\);\s*gpuLibsPhase\(\);\s*(?:\/\/[^\n]*\n\s*)?(?:if \(wantsPhase\("runtimes"\) \|\| wantsPhase\(GPU_LIBS\)\) pipConsistencyStep\(\);\s*)?(?:\/\/[^\n]*\n\s*)?(?:restoreGpuOnnxRuntime\(\);\s*)?if \(win\) \{\s*fetchModelsAndProbe\(\);\s*\}/,
    );
    expect(setup).not.toMatch(/if \(win && voiceImportable\(\)\) \{\s*fetchModelsAndProbe\(\)/);
    // Only the load probe and the smoke test wait for the packages, after the fetch, and the skip is a model notice.
    const body = setup.slice(
      setup.indexOf("function fetchModelsAndProbe"),
      setup.indexOf("function voiceImportable()"),
    );
    const fetchAt = body.indexOf('"prefetch-models.cjs"');
    const guardAt = body.indexOf("if (!voiceImportable()) {");
    expect(fetchAt).toBeGreaterThan(-1);
    expect(guardAt).toBeGreaterThan(fetchAt);
    expect(guardAt).toBeLessThan(body.indexOf('"--load-probe"'));
    // The probe names the planned size and the same model folder the voice check hands the worker.
    expect(body).toContain('"--load-probe", "--model", probeModel.size');
    expect(body).not.toContain('["small", "base"]');
    expect(body).toContain("setupProbeModel(");
    expect(guardAt).toBeLessThan(body.indexOf("voiceSmokeTest(picked.root, speechProof)"));
    const skipped = body.slice(guardAt, body.indexOf("let probeModel"));
    expect(skipped).toContain('id: "model:setup"');
    expect(skipped).toContain('kind: "model"');
    expect(skipped).toContain('repair: "npm run setup:python"');
    expect(skipped).toContain("return;");
    expect(skipped).toContain("if (!fetchFailed)");
    // The FRIDAY folder line comes first, before the weights are fetched.
    const folderAt = body.indexOf("FRIDAY folder: ${picked.root}");
    expect(folderAt).toBeGreaterThan(-1);
    expect(folderAt).toBeLessThan(fetchAt);
    expect(body).toContain("picked.source");
    expect(setup).toContain('require("./voice-smoke.cjs").voiceSmoke');
    expect(setup).toContain("incomplete.push(...result.problems)");
  });

  it("a later good run clears the model:setup notice once the models were fetched and the voice packages import", () => {
    const body = setup.slice(
      setup.indexOf("function fetchModelsAndProbe"),
      setup.indexOf("function voiceImportable()"),
    );
    const guardAt = body.indexOf("if (!voiceImportable()) {");
    const clearAt = body.indexOf('noticeCleared("model:setup")');
    expect(clearAt).toBeGreaterThan(-1);
    // Only on the good path: after the importable guard returned, never when the fetch failed.
    expect(clearAt).toBeGreaterThan(body.indexOf("return;", guardAt));
    expect(clearAt).toBeLessThan(body.indexOf("const sttDir"));
    // The clear sits in the good path only, next to the stamp that records the models as verified (stampIfClean).
    // Only a run of every model phase clears it: a partial phase run checked less than the notice says.
    expect(body.slice(0, clearAt + 120)).toMatch(
      /if \(\s*!fetchFailed &&\s*\(modelPhases\.length === runtime\.MODEL_PHASES\.length \|\| everyModelPhaseVerified\(\)\)\s*\) \{\s*noticeCleared\("model:setup"\);\s*stampIfClean\("models"\)/,
    );
    // Setup runs each phase in its own process: the phase that does not probe the voice (weights) settles it from the
    // six phase stamps, after the same importable check, and never when its own fetch failed.
    const early = body.indexOf('if (!wantsPhase("voice-models")) {');
    expect(early).toBeGreaterThan(-1);
    expect(body.slice(early, early + 300)).toMatch(
      /if \(!fetchFailed && voiceImportable\(\)\) settleModelStepFromStamps\(\);\s*return;/,
    );
    expect(setup).toMatch(
      /function settleModelStepFromStamps\(\) \{\s*if \(!everyModelPhaseVerified\(\)\) return;\s*noticeCleared\("model:setup"\);\s*stampIfClean\("models"\);/,
    );
  });

  it("Doctor runs it too, and then the whole voice stack with the FRIDAY folder", () => {
    const doctor = read("scripts/doctor.cjs");
    expect(doctor).toContain(
      'node("voice-smoke.cjs", [], "checking that the voice files load and speak")',
    );
    expect(doctor).toContain('"--root"');
    // After the models step, so the files it fetched are the ones that get run.
    expect(doctor.indexOf('run: node("voice-smoke.cjs"')).toBeGreaterThan(
      doctor.indexOf("run: models"),
    );
  });

  it("counts a failed check and a missing offline voice as a gap, not the disk reading or an OPTIONAL row", () => {
    expect(smoke).toContain("local-tts");
    expect(smoke).not.toContain("local-tts|vad-silero|smart-turn");
    expect(smoke).toContain("FAIL\\s+disk");
    expect(smoke).toContain('"--check"');
  });

  it("has Supertonic speak one test line to a temporary file that is removed", () => {
    expect(smoke).toContain('"--speak"');
    expect(smoke).toContain("mkdtempSync");
    expect(smoke).toContain("rmSync(dir");
  });
});

describe("the voice smoke test reads what the voice runtime says", () => {
  const smoke = createRequire(import.meta.url)("../../scripts/voice-smoke.cjs");

  it("keeps a real fault and a missing offline voice, and shows every other OPTIONAL row as a note", () => {
    const lines = [
      "PASS boot",
      "FAIL kernel-probe the voice probe crashed",
      "OPTIONAL rnnoise optional - FRIDAY Denoise weights and the pyrnnoise fallback are both absent",
      "FAIL disk unmeasured",
      "OPTIONAL local-tts optional - not installed",
      "OPTIONAL vad-silero optional - not installed",
      "OPTIONAL smart-turn optional - not installed",
      "OPTIONAL speaker optional - not installed",
      "OPTIONAL echo-canceller optional - pyaec is not installed",
      "PASS vad-energy desktop energy VAD remains the fallback",
    ];
    expect(smoke.problemsIn(lines)).toEqual([
      "voice runtime: kernel-probe the voice probe crashed",
      "voice runtime: local-tts not installed",
    ]);
    expect(smoke.notesIn(lines)).toEqual([
      "rnnoise FRIDAY Denoise weights and the pyrnnoise fallback are both absent",
      "vad-silero not installed",
      "smart-turn not installed",
      "speaker not installed",
      "echo-canceller pyaec is not installed",
    ]);
  });

  it("never turns an OPTIONAL row into a problem: a clean runtime with optional gaps passes with notes", () => {
    const check =
      "PASS boot\nPASS local-tts engine=supertonic-3 voice=F1\nOPTIONAL vad-silero optional - not installed\n" +
      "OPTIONAL smart-turn optional - not installed\nPASS vad-energy fallback\n";
    const run = (_exe: string, args: string[]) => {
      if (args.includes("--check")) return { status: 0, stdout: check };
      writeFileSync(String(args[args.indexOf("--out") + 1]), Buffer.alloc(5000));
      return { status: 0, stdout: JSON.stringify({ ok: true, reason: "" }) };
    };
    const seen: string[] = [];
    const result = smoke.voiceSmoke({
      python: "py",
      fridayRoot: "/r",
      run,
      log: (line: string) => seen.push(line),
    });
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
    expect(result.notes).toEqual(["vad-silero not installed", "smart-turn not installed"]);
    expect(seen.join("\n")).not.toMatch(/problem|ACTION REQUIRED|FAIL/);
    // The kernel's row word and its "optional - " lead never reach the console: a part that is absent is a NOTICE row.
    expect(seen.join("\n")).not.toMatch(/optional/i);
    expect(seen).toContain("voice runtime: NOTICE vad-silero not installed");
  });

  it("still fails when the voice runtime does not boot or when it prints no lines", () => {
    const log = () => {};
    const dead = smoke.voiceSmoke({
      python: "py",
      fridayRoot: "/r",
      run: () => ({ status: 1, stdout: "" }),
      log,
    });
    expect(dead.ok).toBe(false);
    expect(dead.problems[0]).toBe("the voice runtime check did not run");
  });

  it("CLI wording: OPTIONAL rows print as voice notes and never as a voice problem", () => {
    const source = readFileSync(
      path.join(import.meta.dirname, "../../scripts/voice-smoke.cjs"),
      "utf8",
    );
    expect(source).toContain("voice note:");
    expect(source).toContain("voice problem:");
    expect(source.indexOf("voice note:")).not.toBe(source.indexOf("voice problem:"));
  });

  it("passes when the check is clean and Supertonic wrote audio, and fails when either is not", () => {
    const run = (check: string, spoke: boolean) => (_exe: string, args: string[]) => {
      if (args.includes("--check")) return { status: 0, stdout: check };
      const out = String(args[args.indexOf("--out") + 1]);
      if (spoke) writeFileSync(out, Buffer.alloc(5000));
      return { status: 0, stdout: JSON.stringify({ ok: spoke, reason: spoke ? "" : "no voice" }) };
    };
    const clean = "PASS boot\nPASS vad-silero probability=0.1\nPASS smart-turn file present\n";
    const log = () => {};
    expect(
      smoke.voiceSmoke({ python: "py", fridayRoot: "/r", run: run(clean, true), log }),
    ).toEqual({
      ok: true,
      problems: [],
      notes: [],
    });
    const mute = smoke.voiceSmoke({ python: "py", fridayRoot: "/r", run: run(clean, false), log });
    expect(mute.ok).toBe(false);
    expect(mute.problems[0]).toContain("did not speak (no voice)");
    const broken = smoke.voiceSmoke({
      python: "py",
      fridayRoot: "/r",
      run: run("FAIL vad-silero scorer failed\n", true),
      log,
    });
    expect(broken.problems).toEqual(["voice runtime: vad-silero scorer failed"]);
  });
});

describe("voice-stack does not fail a PC for a model setup rightly skipped", () => {
  it("reports a size needing more memory, or an optional one, as information", () => {
    const stack = read("scripts/voice-stack.cjs");
    expect(stack).toContain("job.minRamGb && ramGb < job.minRamGb");
    expect(stack).toContain("job.optional");
  });
});
