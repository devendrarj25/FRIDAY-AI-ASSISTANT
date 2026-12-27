/**
 * The main-process wiring of the round-9 voice work, read from electron/main.cjs: each hand-off of the speech engine,
 * the onnxruntime heal, the load lanes and the cloud lanes is connected once, where it belongs.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
const preload = readFileSync(path.join(root, "electron/preload.cjs"), "utf8");

describe("voice wiring in the main process", () => {
  it("a plan-restart re-warm never runs while Stop everything is on", () => {
    expect(main).toContain("engine.setRewarmGate?.(() => !governor?.status?.().halted)");
  });

  it("a passed GPU speech proof clears an older card block once at boot", () => {
    expect(main).toMatch(
      /\.readGpuSmoke\(\s*paths\.root\(\) \|\| getWorkspaceRoot\(\) \|\| "",?\s*\)\?\.proof;/,
    );
    expect(main).toContain(
      "if (proof) engine.noteGpuProof?.({ ok: proof.ok === true, at: proof.at });",
    );
  });

  it("the boot ear warm knows the stored voice intent, and the chat warm waits for the ear only in Auto or hands-free", () => {
    expect(main).toContain("residency.setBootVoiceIntent?.(storedVoiceIntent());");
    expect(main).toContain("afterEarWarm: (fn) => stt.afterEarWarm(fn),");
    expect(main).toContain("earFirst: () => voiceComesFirst(),");
    expect(main).toMatch(
      /function voiceComesFirst\(\) \{\s*const intent = storedVoiceIntent\(\);\s*return intent\.mode === "auto" \|\| intent\.handsFree;/,
    );
  });

  it("a prefetch warm can be pre-empted by a voice load (unload with keep_alive 0)", () => {
    expect(main).toMatch(
      /runLoad\("prefetch", \(\) => warmAndPrime\(tag(?:, trigger)?\), \{[\s\S]{0,200}cancel: \(\) => modelsApi\.ollamaUnload\(tag\),/,
    );
  });

  it("Retry on GPU clears the card block and warms the ear again; the ear facts read costs nothing", () => {
    expect(main).toMatch(
      /ipcMain\.handle\("voice:retry-gpu", async \(\) => \{\s*stt\.clearCudaBlock\(\);\s*return \{ ok: true, status: await stt\.status\(true, \{ localOnly: true, warm: true \}\) \};/,
    );
    expect(main).toContain('ipcMain.handle("voice:ear-facts", () => stt.earFactsNow());');
    expect(preload).toContain('retrySpeechGpu: () => ipcRenderer.invoke("voice:retry-gpu"),');
    expect(preload).toContain('earFacts: () => ipcRenderer.invoke("voice:ear-facts"),');
  });

  it("a spoken turn's 'none' effort reaches the kernel", () => {
    expect(main).toContain(
      '...(["none", "low", "medium", "high"].includes(request.reasoningEffort)',
    );
  });

  it("the GPU onnxruntime heal runs once after the kernel is ready, in the background", () => {
    expect(main).toMatch(
      /kernelReadyEffects = kernelInstanceId;[\s\S]{0,3000}serviceHealth\.invalidate\(\);\s*\/\/[^\n]*\n[^\n]*\n\s*healOnnxRuntimeOnce\(\);/,
    );
    expect(main).toContain('require("./kernel-deps.cjs").healOnnxRuntimeIfReplaced({');
    expect(main).toMatch(/let ortHealAsked = false;/);
  });

  it("the Gemini speaker reads the Models key in main and asks billing per model; Auto reads the local ear", () => {
    expect(main).toContain(
      'getModelKey: (id) => modelsApi.readKeys(keyStoreRoot())?.[String(id || "")] || "",',
    );
    expect(main).toMatch(
      /modelIsFree: \(provider, model\) =>\s*require\("\.\/model-access\.cjs"\)\.modelFreeOnEvidence\(/,
    );
    expect(main).toMatch(/localEar: \(\) =>\s*loadHooks\.isLoaded\("stt"\) && lastEarStatus/);
  });
});
