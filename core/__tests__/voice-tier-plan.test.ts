/**
 * The speech plan per language and tier (electron/voice-weights.cjs `speechTierPlan`, the same table in
 * src/lib/friday/voice-engine/hardware-profile.ts): English, Hindi, Roman Hinglish, mixed Hinglish and streaming, a fast
 * and a best ear each, decided by TOTAL RAM and TOTAL video memory only; the voice chain Supertonic 3, then Windows SAPI
 * (Kokoro and its eSpeak NG data have no working runner and are recorded in `decisions`, never planned). One table of fake PCs: CPU 8, 16, 32 GB and NVIDIA 6, 8, 12, 24 GB. No GPU, no network.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  budgetFor as tsBudgetFor,
  optionalPlanFor as tsOptionalPlanFor,
} from "../../src/lib/friday/voice-engine/hardware-profile";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const pins = require_(path.join(root, "electron/voice-pins.cjs"));

type Cell = { id: string; device: string; compute: string } | null;
const gpuProbe = (ramGb: number, vramGb: number, name = "Test NVIDIA card", cuda = true) => ({
  totalRamGb: ramGb,
  freeRamGb: 1,
  cpuThreads: 8,
  platform: "win32",
  gpu: {
    name: vramGb > 0 ? name : "",
    vramGb,
    source: "facts",
    cudaRuntimeReady: vramGb > 0 && cuda,
    cudaDriverReady: vramGb > 0 && cuda,
  },
});
const ids = (cells: Cell[]) => cells.map((cell) => cell?.id ?? null);
const cpu = (id: string): Cell => ({ id, device: "cpu", compute: "int8" });
const planOf = (ramGb: number, vramGb = 0) =>
  weights.budgetForProbe(gpuProbe(ramGb, vramGb)).speechTier;

type Row = {
  label: string;
  ram: number;
  vram: number;
  tier: string;
  englishFast: string;
  englishBest: string;
  hindiFast: string;
  hindiBest: string;
  romanFast: string;
  romanBest: string;
  mixedFast: string;
  mixedBest: string;
  streaming: string | null;
};
const T16 = {
  englishFast: "faster-whisper-base",
  englishBest: "parakeet-ear",
  hindiFast: "hindi-fallback-ear",
  hindiBest: "hindi-ear",
  romanFast: "hinglish-ear",
  romanBest: "hinglish-ear-pro",
  mixedFast: "hinglish-ear",
  mixedBest: "hinglish-ear-trelis",
  streaming: "stream-ear-nemotron",
};
/** An 8 to 15 GB PC: the speech budget (2.7 to 4 GB, one recogniser resident) leaves out the 2 GB and 3.2 GB ears only. */
const T8 = {
  englishFast: "faster-whisper-base",
  englishBest: "parakeet-ear",
  hindiFast: "hindi-fallback-ear",
  hindiBest: "hindi-ear",
  romanFast: "hinglish-ear",
  romanBest: "hinglish-ear",
  mixedFast: "hinglish-ear",
  mixedBest: "hindi-fallback-ear",
  streaming: "stream-ear-nemotron",
};
const G6 = {
  ...T16,
  englishBest: "faster-whisper-large-v3-turbo",
  hindiBest: "hindi-ear",
};
const ROWS: Row[] = [
  { label: "CPU 8 GB (7.7 reported)", ram: 7.7, vram: 0, tier: "T8", ...T8 },
  { label: "CPU 12 GB (11.8 reported)", ram: 11.8, vram: 0, tier: "T8", ...T8 },
  { label: "CPU 16 GB (15.8 reported)", ram: 15.8, vram: 0, tier: "T16", ...T16 },
  { label: "CPU 24 GB", ram: 24, vram: 0, tier: "T16", ...T16 },
  { label: "CPU 32 GB", ram: 31.8, vram: 0, tier: "T32", ...T16 },
  { label: "NVIDIA 6 GB, 16 GB RAM", ram: 15.8, vram: 6, tier: "T16", ...T16 },
  { label: "NVIDIA 8 GB, 16 GB RAM", ram: 15.8, vram: 8, tier: "T16", ...T16 },
  { label: "NVIDIA 12 GB, 32 GB RAM", ram: 31.8, vram: 12, tier: "G6", ...G6 },
  { label: "NVIDIA 24 GB, 32 GB RAM", ram: 31.8, vram: 24, tier: "G6", ...G6 },
];

describe("the speech plan per language and tier", () => {
  for (const row of ROWS) {
    it(`${row.label}: tier ${row.tier}`, () => {
      const budget = weights.budgetForProbe(gpuProbe(row.ram, row.vram));
      const plan = budget.speechTier;
      expect(plan.tier).toBe(row.tier);
      expect(ids([plan.stt.english.fast, plan.stt.english.best])).toEqual([
        row.englishFast,
        row.englishBest,
      ]);
      expect(ids([plan.stt.hindi.fast, plan.stt.hindi.best])).toEqual([
        row.hindiFast,
        row.hindiBest,
      ]);
      expect(ids([plan.stt.romanHinglish.fast, plan.stt.romanHinglish.best])).toEqual([
        row.romanFast,
        row.romanBest,
      ]);
      expect(ids([plan.stt.mixedHinglish.fast, plan.stt.mixedHinglish.best])).toEqual([
        row.mixedFast,
        row.mixedBest,
      ]);
      expect(plan.stt.streaming?.id ?? null).toBe(row.streaming);
      expect(plan.stt.languageAuto.id).toBe("script-ratio-lid");
      // the voice chain: FRIDAY Voice Live first, Supertonic 3 takes over, Windows SAPI last (Kokoro has no working runner); hindi-light-tts is the fast voice
      expect(plan.tts.chain.map((link: { id: string }) => link.id)).toEqual([
        "friday-live-voice",
        "supertonic-3",
        "windows-sapi",
      ]);
      expect(JSON.stringify(plan.tts)).not.toMatch(/kokoro|espeak/i);
      expect(plan.tts.fastVoice).toBe("hindi-light-tts");
      // the Roman Hinglish front-end is wired in the kernel (voice_text_frontend, lekhani-hi is `wired: true`)
      expect(plan.tts.frontend).toMatchObject({
        id: "roman-hinglish-frontend",
        state: pins.planPinFor("lekhani-hi").wired ? "wired" : "planned",
        pin: "lekhani-hi",
      });
      // the Models page table is the same plan
      const ts = tsBudgetFor(row.ram, 1, row.vram, gpuProbe(row.ram, row.vram).gpu, {
        cpuThreads: 8,
      });
      expect(ts).toEqual(budget);
    });
  }

  it("the Whisper size and the compute type follow the card total: int8_float16 from 11 GB, float16 from 30 GB", () => {
    expect(planOf(15.8, 12).stt.english.best).toEqual({
      id: "faster-whisper-large-v3-turbo",
      device: "cuda",
      compute: "int8_float16",
    });
    expect(planOf(15.8, 32).stt.english.best.compute).toBe("float16");
    // the heavy Hindi and Hinglish ears keep int8_float16 on a 12 GB card and go to float16 on a big one
    const six = planOf(15.8, 12).stt;
    expect(six.hindi.best).toEqual({ id: "hindi-ear", device: "cpu", compute: "int8" });
    expect(six.romanHinglish.best).toEqual({
      id: "hinglish-ear-pro",
      device: "cuda",
      compute: "int8_float16",
    });
    const big = planOf(31.8, 32).stt;
    expect(big.hindi.best).toEqual({ id: "hindi-ear", device: "cpu", compute: "int8" });
    expect(big.mixedHinglish.best.compute).toBe("float16");
  });

  it("the fast ears are the same CPU ears on every tier, and the Roman Hinglish best ear is RTF-gated", () => {
    for (const row of ROWS) {
      const plan = planOf(row.ram, row.vram);
      expect(plan.stt.english.fast).toEqual(cpu("faster-whisper-base"));
      expect(plan.stt.hindi.fast).toEqual(cpu("hindi-fallback-ear"));
      expect(plan.stt.romanHinglish.fast).toEqual(cpu("hinglish-ear"));
    }
    // 8 GB is the floor: an 8 to 15 GB PC is the T8 tier (small and the light ears), from 15 GB the T16 tier.
    expect(planOf(7.7).tier).toBe("T8");
    expect(planOf(14.9).tier).toBe("T8");
    expect(planOf(15).tier).toBe("T16");
    // the T8 best ear of Roman Hinglish is the fast one itself, so there is nothing to gate or fall back to
    expect(planOf(7.7).stt.romanHinglish.gate).toBeUndefined();
    expect(planOf(7.7, 12).stt.romanHinglish.gate).toBeDefined();
    for (const [ram, vram] of [
      [15.8, 0],
      [31.8, 0],
      [15.8, 6],
    ] as const) {
      expect(planOf(ram, vram).stt.romanHinglish.gate).toEqual({
        kind: "rtf",
        maxRtf: 1.0,
        fallback: "hinglish-ear",
      });
    }
  });

  it("T32 keeps large-v3-turbo as the alternative English best on the CPU", () => {
    expect(planOf(31.8).stt.english.alt).toEqual(cpu("faster-whisper-large-v3-turbo"));
    expect(planOf(15.8).stt.english.alt).toBeUndefined();
  });

  it("an 8 GB PC plans no 2 GB or 3.2 GB ear: every planned ear fits its speech budget, and the streaming ear stays planned like the install plan does", () => {
    const b = weights.budgetForProbe(gpuProbe(7.7, 0));
    expect(b.speechBudgetGb).toBeLessThanOrEqual(3);
    expect(b.sttSize).toBe("small");
    for (const id of ["hinglish-ear-pro", "hinglish-ear-trelis"])
      expect(b.optionalInstall, id).not.toContain(id);
    // every planned optional model fits the budget on its own (only one recogniser is resident)
    for (const id of b.optionalInstall)
      expect(weights.manifestOf(id).minRamGb, id).toBeLessThanOrEqual(b.speechBudgetGb);
    // the tier cells never name an ear the budget cannot hold beside the voice and the helpers
    const cells = b.speechTier.stt;
    for (const c of [
      cells.english.best,
      cells.hindi.best,
      cells.romanHinglish.best,
      cells.mixedHinglish.best,
      cells.streaming,
    ])
      expect(weights.manifestOf(c.id).minRamGb, c.id).toBeLessThanOrEqual(b.speechBudgetGb - 0.8);
    expect(cells.streaming.id).toBe("stream-ear-nemotron");
  });

  it("the setup install list carries the tier's best ears that are pinned and fit the speech budget", () => {
    const t16 = weights.budgetForProbe(gpuProbe(15.8, 0)).optionalInstall;
    expect(t16).toEqual(expect.arrayContaining(["parakeet-ear", "hinglish-ear-pro"]));
    const g6 = weights.budgetForProbe(gpuProbe(15.8, 12)).optionalInstall;
    // The mixed-script Trelis cell stays plan data and is never fetched by setup: it installs with voice.hinglishEar.
    for (const plan of [t16, g6]) expect(plan).not.toContain("hinglish-ear-trelis");
    // G6: the live large-v3-turbo is the English final, so no CPU English ear is fetched beside it.
    expect(g6).not.toContain("parakeet-ear");
    // the Roman Hinglish best ear (a derived ear) is in the plan cell and now in the install list too: the prefetch job
    // builder (scripts/prefetch-models.cjs voiceModelJob) has a job for it, the Install Manager route of the downloader
    expect(g6).toContain("hinglish-ear-pro");
    for (const id of g6) expect(weights.manifestOf(id), id).toBeTruthy();
    for (const id of [...t16, ...g6]) expect(weights.planFallback(id) || id).not.toBe("");
  });

  it("Inaya, Parler and the other torch voices are on-demand rows, never planned for download", () => {
    for (const row of ROWS) {
      const budget = weights.budgetForProbe(gpuProbe(row.ram, row.vram));
      const planned = [...budget.install, ...budget.optionalInstall];
      for (const torch of ["inaya", "indic-parler-tts", "indicf5", "piper-hi-in"]) {
        expect(planned).not.toContain(torch);
      }
      const demand = budget.speechTier.onDemand.map((d: { id: string }) => d.id);
      expect(demand).toEqual(expect.arrayContaining(["inaya", "piper-hi-in"]));
      for (const item of budget.speechTier.onDemand) expect(item.reason).toBeTruthy();
    }
    const g6 = planOf(15.8, 12).onDemand.map((d: { id: string }) => d.id);
    expect(g6).toEqual(expect.arrayContaining(["indic-parler-tts", "indicf5"]));
  });
});

describe("the plan never schedules a download that no kernel code loads", () => {
  // kernel/whisper_ears.choose, hindi_ear and stt.py have no loader for the Vaani Hindi ear (it stays a registered
  // candidate), so no tier may plan it in a cell, the optional install list or the skip rows.
  const UNLOADED = ["hindi-vaani-ear"];
  it("hindi-vaani-ear is in no cell, install list or skip row on any tier", () => {
    const tiers: [number, number][] = [
      [8, 0],
      [15.8, 0],
      [31.8, 0],
      [15.8, 6],
      [15.8, 8],
      [31.8, 24],
    ];
    for (const [ram, vram] of tiers) {
      const budget = weights.budgetForProbe(gpuProbe(ram, vram));
      const planned = [...budget.install, ...budget.optionalInstall];
      const cells = JSON.stringify(budget.speechTier.stt);
      const skipped = budget.speechTier.skipped.map((row: { id: string }) => row.id);
      for (const id of UNLOADED) {
        expect(planned, `${id} ${ram}/${vram}`).not.toContain(id);
        expect(cells).not.toContain(id);
        expect(skipped).not.toContain(id);
      }
    }
  });
  it("no kernel file loads the unloaded ear beyond the eviction name set", () => {
    const kernel = ["whisper_ears.py", "hindi_ear.py", "stt.py"]
      .map((f) => readFileSync(path.join(root, "kernel", f), "utf8"))
      .join("\n");
    const hits = kernel.split("\n").filter((line) => line.includes("hindi-vaani-ear"));
    expect(hits.every((line) => line.includes("LARGE_EAR_NAMES"))).toBe(true);
  });
});

describe("a PC without a usable GPU skips every GPU item with the plan's text", () => {
  it("no adapter at all: exactly `no GPU available`", () => {
    const plan = planOf(15.8, 0);
    expect(plan.gpuClass).toBe("none");
    expect(plan.skipped.map((row: { id: string }) => row.id)).toEqual([
      "gpu-speech-large",
      "indic-parler-tts",
      "indicf5",
    ]);
    for (const row of plan.skipped) expect(row.reason).toBe("no GPU available");
  });

  it("the install plan keeps the skip rows as quiet decisions and prints no skipped, optional or offered wording", () => {
    const result = weights.voiceInstallPlan("/friday", gpuProbe(15.8, 0), { exists: () => false });
    expect(result.skippedByPlan).toHaveLength(3);
    const lines = result.lines.join("\n");
    expect(lines).not.toContain("hindi-vaani-ear");
    expect(lines).not.toMatch(/skipped|optional|offered|on demand/i);
    // The voice is said in plain words: which voice speaks, what takes over, and what in this PC set the tier. No tier code.
    expect(lines).toContain(
      "speaking voice: friday-live-voice (FRIDAY Voice Live); supertonic-3 (FRIDAY Voice), then windows-sapi (the Windows voice) takes over only if it cannot speak. This PC has 15 to 30 GB of memory, which sets the listening models, not the voice",
    );
    expect(lines).not.toMatch(/speech tier|\bT16\b|\bG6\b/);
    const gone = result.decisions.filter((row: { id: string }) =>
      ["indicf5", "indic-parler-tts", "gpu-speech-large"].includes(row.id),
    );
    expect(gone).toHaveLength(3);
    for (const row of gone)
      expect(row).toMatchObject({ role: "not-planned", reason: "no GPU available" });
  });

  it("Kokoro and its eSpeak NG data are recorded as not planned, with a reason, on every PC; both denoisers are planned instead", () => {
    for (const [ram, vram] of [
      [8, 0],
      [15.8, 0],
      [15.8, 6],
      [31.8, 24],
    ] as const) {
      const budget = weights.budgetForProbe(gpuProbe(ram, vram));
      const byId = new Map(budget.decisions.map((row: { id: string }) => [row.id, row]));
      for (const id of ["kokoro-82m", "espeak-ng-data"]) {
        expect(byId.get(id), `${id} ${ram}/${vram}`).toMatchObject({ role: "not-planned" });
        expect((byId.get(id) as { reason: string }).reason.length).toBeGreaterThan(20);
      }
      const planned = [...budget.install, ...budget.optionalInstall].join(" ");
      expect(planned).not.toMatch(/kokoro|espeak-ng/);
      // Exactly one cleaner (the one the listening plan picks first for this PC class) and the speaker model on every
      // PC: the listening plan and the voice check read them. Neither denoiser is a "not planned" row.
      expect(budget.optionalInstall).toContain("speaker-wespeaker");
      expect(
        budget.optionalInstall.filter((id: string) => id.startsWith("denoise-")),
        `${ram}/${vram}`,
      ).toHaveLength(1);
      expect(byId.get("denoise-gtcrn")).toBeUndefined();
      expect(byId.get("denoise-dpdfnet")).toBeUndefined();
    }
  });

  it("plans one cleaner by PC class (DPDFNet2 only on a strong PC) and no parakeet on lite, in both copies of the table", () => {
    const total = 8;
    for (const profile of ["lite", "balanced", "quality"] as const) {
      for (const pcClass of ["weak", "standard", "strong", "unknown"] as const) {
        const tier = ["parakeet-ear", "hindi-ear", "hinglish-ear-pro"];
        const js = weights.optionalPlanFor(total, 5, false, tier, profile, pcClass) as string[];
        const ts = tsOptionalPlanFor(total, 5, false, tier, profile, pcClass);
        expect(ts, `${profile} ${pcClass}`).toEqual(js);
        expect(js, profile).toContain("speaker-wespeaker");
        expect(js.includes("denoise-dpdfnet"), pcClass).toBe(pcClass === "strong");
        expect(js.includes("denoise-gtcrn"), pcClass).toBe(pcClass !== "strong");
        expect(js.includes("parakeet-ear"), profile).toBe(profile !== "lite");
        // one Roman Hinglish ear: Pro is planned (it fits 5 GB), so Swift is not
        expect(js.includes("hinglish-ear")).toBe(!js.includes("hinglish-ear-pro"));
        expect(js.join(" "), profile).not.toMatch(/rnnoise/);
      }
    }
  });

  it("a card with no room for an ear beside the brain says why, and a 12 GB NVIDIA card skips nothing", () => {
    const amd = weights.budgetForProbe(gpuProbe(15.8, 8, "AMD Radeon RX 7600", false)).speechTier;
    expect(amd.tts.chain.map((link: { id: string }) => link.id)).toEqual([
      "friday-live-voice",
      "supertonic-3",
      "windows-sapi",
    ]);
    expect(amd).toMatchObject({ tier: "T16", gpuClass: "other-gpu" });
    expect(amd.skipped[0].reason).toMatch(
      /^no GPU available for this model \(it needs an NVIDIA card with the CUDA 12 libraries verified; AMD Radeon RX 7600 is not used for it\)$/,
    );
    const small = weights.budgetForProbe(gpuProbe(15.8, 4)).speechTier;
    expect(small.tier).toBe("T16");
    expect(small.skipped[0].reason).toMatch(
      /NVIDIA card with 11 GB of video memory or more, this one has 4 GB/,
    );
    expect(planOf(15.8, 12).skipped).toEqual([]);
  });

  it("the tier never reads free memory or the chat models", () => {
    const probe = gpuProbe(15.8, 6);
    const base = weights.budgetForProbe(probe);
    expect(weights.budgetForProbe({ ...probe, freeRamGb: 0.2 })).toEqual(base);
    expect(weights.budgetForProbe(probe, { llmResidentVramGb: 5.5 })).toEqual(base);
    expect(base.vramLeftGb).toBeUndefined();
  });
});

describe("the planned pins are the ones the voice chain names", () => {
  it("the voice chain names no Kokoro link on any RAM tier, while the pins stay in voice-pins for the Models page", () => {
    for (const ram of [8, 12, 15.8, 31.8]) {
      const chain = planOf(ram).tts.chain as { id: string; role: string }[];
      expect(chain.map((link) => link.id)).toEqual([
        "friday-live-voice",
        "supertonic-3",
        "windows-sapi",
      ]);
      expect(chain.some((link) => link.role === "fallback")).toBe(false);
    }
    expect(pins.planPinFor("kokoro-82m-fp16")).toBeTruthy();
    expect(pins.planPinFor("kokoro-82m-q8f16")).toBeTruthy();
    expect(pins.planPinFor(planOf(8).tts.frontend.pin)).toBeTruthy();
  });
});
