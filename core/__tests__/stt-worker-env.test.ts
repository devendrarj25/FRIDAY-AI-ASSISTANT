/**
 * The speech worker's GPU environment follows the last voice budget (electron/stt.cjs speechGpuEnv): the video memory
 * of the card (its total) and FRIDAY_GPU only when speech runs on CUDA, FRIDAY_STT_CUDA=0 when the plan keeps it on
 * the CPU, nothing at all before a budget exists. Real budget table, fake child: no Python, no GPU.
 */
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWorker, STATUS_OK } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");
const weights = req("../../electron/voice-weights.cjs");
const PROBE = JSON.stringify({ ok: true, dependency: "ready", available: true, model: "small" });
const GPU_KEYS = ["FRIDAY_GPU", "FRIDAY_STT_VRAM_GB", "FRIDAY_STT_CUDA", "FRIDAY_STT_GPU_CC"];

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-env-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.restoreAllMocks();
  paths.setRoot(null);
  rmSync(root, { recursive: true, force: true });
});

/** The env the speech child is started with once `plan` (when given) was remembered, as main does after a budget. */
async function startedEnv(plan?: unknown, card: object = {}): Promise<Record<string, string>> {
  const r = installFakeWorker();
  r.control.respond = (msg) => ({ id: msg.id, ...STATUS_OK, ok: true });
  stt.useForTests({
    spawn: r.spawn,
    killTree: r.killTree,
    python: async () => ["python-test", ["-3"]],
    run: async () => ({ ok: true, stdout: PROBE, stderr: "" }),
    weights: async (wanted: string) => ({ ok: true, dir: `/weights/${wanted}`, size: wanted }),
  });
  if (plan) await stt.setSpeechProfile(plan, card);
  await stt.transcribe({ audioBytes: new Uint8Array(64), mime: "audio/wav", localOnly: true });
  const options = r.spawn.mock.calls[0]?.[2] as { env?: Record<string, string> } | undefined;
  return options?.env ?? {};
}

function budget(total: number, vramGb: number, chatVram = 0) {
  const gpu = { vramGb, cudaRuntimeReady: true, name: "NVIDIA test card" };
  // `llmResidentVramGb` is the old call shape: accepted, ignored (the card's TOTAL video memory decides)
  return weights.budgetFor(total, total, vramGb, gpu, {
    cpuThreads: 8,
    ...(chatVram > 0 ? { llmResidentVramGb: chatVram } : {}),
  });
}

describe("speech worker GPU environment follows the last budget", () => {
  it("sets nothing before a budget exists", async () => {
    const env = await startedEnv();
    for (const key of GPU_KEYS) expect(env[key]).toBeUndefined();
  });

  it.each([
    ["a CPU-only PC", 16, 0, 0, "cpu", undefined],
    ["a 12 GB card whose chat models take 4 GB still has 12 GB in total", 16, 12, 4, "cuda", "12"],
    ["a 12 GB card whose chat models take 9 GB still has 12 GB in total", 16, 12, 9, "cuda", "12"],
    [
      "a 1 GB card is below the 1.2 GB line and keeps speech on the CPU",
      16,
      1,
      0,
      "cpu",
      undefined,
    ],
    ["a 12 GB card without chat models (int8_float16 range)", 16, 12, 0, "cuda", "12"],
    ["a 32 GB card (float16 range)", 32, 32, 0, "cuda", "32"],
    ["a 24 GB card with 8 GB of chat still has 24 GB in total", 32, 24, 8, "cuda", "24"],
  ] as const)("%s", async (_name, ram, card, chat, device, left) => {
    const plan = budget(ram, card, chat);
    expect(plan.sttDevice).toBe(device);
    const env = await startedEnv(plan, { cardVramGb: card });
    if (device === "cpu") {
      expect(env["FRIDAY_STT_CUDA"]).toBe("0");
      expect(env["FRIDAY_GPU"]).toBeUndefined();
      expect(env["FRIDAY_STT_VRAM_GB"]).toBeUndefined();
      expect(env["CUDA_DEVICE_ORDER"]).toBe(process.env["CUDA_DEVICE_ORDER"]);
    } else {
      expect(env["FRIDAY_GPU"]).toBe("1");
      // CUDA numbers the cards as nvidia-smi does, so kernel/stt.py opens the card it measured (two NVIDIA cards)
      expect(env["CUDA_DEVICE_ORDER"]).toBe("PCI_BUS_ID");
      expect(env["FRIDAY_STT_VRAM_GB"]).toBe(left);
      expect(env["FRIDAY_STT_CUDA"]).toBeUndefined();
    }
  });

  it("a card that belongs to the brain opens only a large size the owner picked himself", async () => {
    const plan = budget(16, 6, 4);
    expect(plan).toMatchObject({ sttDevice: "cpu", sttSize: "small", ownPickOnCard: true });
    const env = await startedEnv(plan, { cardVramGb: 6, computeCap: 7.5 });
    expect(env["FRIDAY_STT_CUDA"]).toBe("own");
    expect(env["FRIDAY_GPU"]).toBeUndefined();
    expect(env["FRIDAY_STT_VRAM_GB"]).toBe("6");
    expect(env["CUDA_DEVICE_ORDER"]).toBe("PCI_BUS_ID");
    // without verified libraries, without a card and on a card that carries the ear there is no such note
    expect(budget(16, 12, 0)).not.toHaveProperty("ownPickOnCard");
    expect(budget(16, 0, 0)).not.toHaveProperty("ownPickOnCard");
  });

  it("hands the worker the card's compute capability (FRIDAY_STT_GPU_CC) only when speech runs on CUDA", async () => {
    const env = await startedEnv(budget(16, 12, 0), { cardVramGb: 12, computeCap: 6.1 });
    expect(env["FRIDAY_STT_GPU_CC"]).toBe("6.1");
    const unknown = await startedEnv(budget(16, 12, 0), { cardVramGb: 12 });
    expect(unknown["FRIDAY_STT_GPU_CC"]).toBeUndefined();
    const cpu = await startedEnv(budget(16, 0, 0), { cardVramGb: 0, computeCap: 8.6 });
    expect(cpu["FRIDAY_STT_GPU_CC"]).toBeUndefined();
  });

  it("takes the card total from the probe: the budget carries no video figure of its own", async () => {
    const plan = budget(16, 12, 4);
    expect(plan.vramLeftGb).toBeUndefined();
    const env = await startedEnv(plan, { cardVramGb: 12 });
    expect(env["FRIDAY_STT_VRAM_GB"]).toBe("12");
  });

  it("leaves the card total unset when neither the budget nor the probe knows it", async () => {
    const env = await startedEnv(budget(16, 12, 0), {});
    expect(env["FRIDAY_GPU"]).toBe("1");
    expect(env["FRIDAY_STT_VRAM_GB"]).toBeUndefined();
  });
});
