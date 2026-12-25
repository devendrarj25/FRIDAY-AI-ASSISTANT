/**
 * Setup plan, PC coverage: the false claims the audit found, fixed as snapshots (what the plan said before, what it says
 * now), and the one driver floor table. Pure facts in, plan out: no hardware, no network.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";
import {
  DRIVER_TIERS,
  base,
  noGpu,
  nvidia,
  nvidiaAt,
  offline,
  onArch,
  other,
  toWindowsDriver,
  withVulkan,
} from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
const llama = require_(path.join(root, "electron/llama-runtime.cjs"));
const identity = require_(path.join(root, "electron/pc-identity.cjs"));
const install = require_(path.join(root, "electron/engine-install.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const hardware = require_(path.join(root, "electron/hardware.cjs"));

const GIB = 1024 ** 3;
const PIN = {
  kind: "pinned",
  version: "1",
  tag: "b1",
  assets: [
    {
      name: "llama-b1-bin-win-cpu-x64.zip",
      url: "https://example.invalid/x.zip",
      bytes: 1,
      sha256: "a".repeat(64),
    },
  ],
};
const planOf = (facts: unknown) =>
  setupPlan.buildSetupPlan(facts, {
    llamaPin: PIN,
    root: "/tmp/friday-pc-coverage",
    exists: () => false,
    statfs: () => ({ bsize: 4096, bavail: Math.floor((200 * GIB) / 4096) }),
    installedModels: [],
  });
const reasons = (plan: any) =>
  Object.fromEntries(
    (setupPlan.toJSON(plan).decisions as { id: string; reason: string }[]).map((d) => [
      d.id,
      d.reason,
    ]),
  );

describe("PC-2: a discrete card with a missing, old or unread driver is never called no GPU", () => {
  const missing = DRIVER_TIERS[0]!;
  const old = DRIVER_TIERS[1]!;
  it("driver not installed: the cause is the driver, the card is a card", () => {
    const plan = planOf(nvidiaAt(8, missing));
    expect(plan.packages.cudaLibs.reason).toBe("the NVIDIA driver is not installed");
    expect(reasons(plan)["cuda-libs"]).toBe("the NVIDIA driver is not installed");
    expect(plan.chat.tierLabel).toBe("no usable GPU, 16 GB of RAM");
    expect(plan.chat.reason).toMatch(/^no usable GPU, 16 GB of RAM:/);
    expect(plan.chat.reason).toMatch(
      /the GPU is not used for chat: the NVIDIA driver is not installed/,
    );
    expect(JSON.stringify(plan.decisions)).not.toMatch(/no GPU|driver unknown/i);
    expect(reasons(plan)["friday-train-brain"]).toMatch(/driver not installed\)/);
  });
  it("driver 520: the floor is named", () => {
    const plan = planOf(nvidiaAt(8, old));
    const why = "the NVIDIA driver 520.10 is older than 527.41, which CUDA 12 needs";
    expect(plan.packages.cudaLibs.reason).toBe(why);
    expect(reasons(plan)["llama.cpp:cuda"]).toBe(why);
    expect(plan.llama.install.backend).not.toBe("cuda");
  });
  it("a card with no driver at all (the Basic Display Adapter) gets the missing-driver notice, chat on the CPU", () => {
    for (const [ven, vendor] of [
      ["10DE", "nvidia"],
      ["1002", "amd"],
      ["8086", "intel"],
    ] as const) {
      const gpus = hardware.parseVideoControllers(
        JSON.stringify([{ Name: "Microsoft Basic Display Adapter", Pnp: `PCI\\VEN_${ven}&DEV_1` }]),
      );
      const facts = hardware.hardwareFacts({
        arch: "x64",
        cpu: { model: "Test CPU", cores: 8, threads: 16, physicalCores: 8 },
        memory: { totalGb: 16, freeGb: 12 },
        disk: { freeGb: 400, totalGb: 1000 },
        gpus,
        cuda: { driverAvailable: false },
      });
      const plan = planOf(facts);
      const row = (plan.platform as Array<Record<string, unknown>>).find(
        (r) => r["id"] === "gpu-driver",
      );
      expect(row).toMatchObject({ vendor, state: "missing", action: "notice" });
      expect(String(row?.["reason"])).toMatch(/has no driver installed/);
      expect(plan.chat.backend).toBe("cpu");
    }
  });
  it("a real PC without a card still says exactly no GPU available", () => {
    expect(reasons(planOf(noGpu(16)))["cuda-libs"]).toBe("no GPU available");
  });
});

describe("PC-4: one Vulkan rule, an unmeasured answer is unknown and unusable in both planners", () => {
  const rx = (vulkan: boolean | null) => withVulkan(other("amd", 12), vulkan);
  it("null: the chat is not sized for the card and the runner says Vulkan was not measured", () => {
    const plan = planOf(rx(null));
    expect(plan.chat.backend).not.toBe("vulkan");
    expect(plan.llama.install.backend).toBe("cpu");
    expect(reasons(plan)["llama.cpp:vulkan"]).toBe("Vulkan was not measured on this PC");
    expect(setupPlan.describePlan(plan).join("\n")).toMatch(/Vulkan not measured/);
    expect(prefetch.planHeader(plan)).toMatch(/Vulkan not measured/);
  });
  it("false says no Vulkan driver was found; true plans the card through Vulkan in both", () => {
    expect(reasons(planOf(rx(false)))["llama.cpp:vulkan"]).toBe("no Vulkan driver was found");
    const yes = planOf(rx(true));
    expect(yes.chat.backend).toBe("vulkan");
    expect(yes.llama.chain).toContain("vulkan");
  });
  it("the vulkan state helpers agree", () => {
    expect([true, false, null, undefined].map((v) => llama.vulkanState({ vulkan: v }))).toEqual([
      "yes",
      "no",
      "unmeasured",
      "unmeasured",
    ]);
  });
});

describe("PC-5: ARM64 is printed, its cap is named, CUDA is hidden and the emulation is said", () => {
  for (const arch of ["arm64", "x64-emulated-on-arm64"] as const) {
    it(arch, () => {
      const plan = planOf(onArch(noGpu(16), arch));
      expect(plan.pc.arch).toBe("arm64");
      expect(prefetch.thisPcLines(plan).join("\n")).toMatch(
        arch === "arm64" ? /CPU {5}ARM64\n/ : /CPU {5}ARM64 \(x64 emulation\)/,
      );
      expect(plan.chat.reason).toMatch(
        /lowered by the ARM64 cap \(2\.7 GB download at most\), this PC has 16 GB of RAM/,
      );
      expect(plan.chat.tierReason).toMatch(/ARM64 cap/);
      expect(plan.llama.reason).toMatch(/runs the x64 build by x64 emulation/);
      expect(setupPlan.describePlan(plan).join("\n")).not.toMatch(/CUDA 12:|AVX2/);
      expect(
        prefetch.planTable(plan, { root: "/tmp", env: { FRIDAY_COLUMNS: "100" } }).join("\n"),
      ).toMatch(/ARM64/);
    });
  }
  it("the real probe shape (x64 Node on ARM64: only cpu.arch says so) plans as ARM64 by emulation", () => {
    // Setup installs the x64 Node on Windows on ARM, so the process arch is x64 and only the probe's cpu.arch names ARM64.
    const facts = hardware.hardwareFacts({
      arch: "x64",
      cpu: { model: "Snapdragon X", cores: 12, threads: 12, physicalCores: 12 },
      memory: { totalGb: 16, freeGb: 12 },
      disk: { freeGb: 400, totalGb: 1000 },
      gpus: [],
      cuda: { driverAvailable: false },
      capabilities: { cpuArch: "x64-emulated-on-arm64" },
    });
    expect(facts.arch).toBe("x64");
    expect(facts.cpu.arch).toBe("x64-emulated-on-arm64");
    expect(llama.archOf(facts)).toBe("arm64");
    const plan = planOf(facts);
    expect(plan.pc.arch).toBe("arm64");
    expect(plan.pc.emulated).toBe(true);
    expect(plan.chat.reason).toMatch(/lowered by the ARM64 cap/);
    expect(plan.llama.reason).toMatch(/runs the x64 build by x64 emulation/);
  });
  it("an ARM64 PC with an NVIDIA card plans no CUDA libraries", () => {
    const plan = planOf(onArch(nvidia(8, 7.7), "arm64"));
    expect(plan.packages.cudaLibs.action).toBe("skip");
    expect(plan.llama.chain).toEqual(["cpu"]);
  });
});

describe("PC-6: a PC that was not measured is said, never planned as a plain x64 PC", () => {
  for (const [name, facts] of [
    ["empty facts", {}],
    ["null facts", null],
    ["no architecture", base({ arch: undefined })],
  ] as const)
    it(name, () => {
      const plan = planOf(facts);
      expect(plan.pc.measured).toBe(false);
      expect(plan.notices.map((n: { id: string }) => n.id)).toContain("pc-not-measured");
      expect(reasons(plan)["pc-not-measured"]).toMatch(
        /^PC not measured: the processor architecture is unknown/,
      );
      expect(setupPlan.describePlan(plan).join("\n")).toMatch(/PC not measured/);
      expect(prefetch.thisPcLines(plan).join("\n")).toMatch(/architecture not measured/);
    });
  it("a measured PC carries no such notice", () => {
    const plan = planOf(base());
    expect(plan.pc.measured).toBe(true);
    expect(plan.notices.map((n: { id: string }) => n.id)).not.toContain("pc-not-measured");
  });
});

describe("PC-7: one driver floor table and one driver number", () => {
  it("reads the Windows driver text as the number the vendor prints", () => {
    expect(identity.nvidiaDriverNumber("31.0.15.5161")).toBe("551.61");
    expect(identity.nvidiaDriverNumber("32.0.15.8088")).toBe("580.88");
    expect(llama.nvidiaDriverNumber).toBe(identity.nvidiaDriverNumber);
    expect(toWindowsDriver("576.02")).toBe("32.0.15.57602");
    expect(llama.nvidiaDriverNumber(toWindowsDriver("576.02"))).toBe("576.02");
  });
  it("the table and the level of every tier, number or Windows text", () => {
    expect(llama.DRIVER_FLOORS).toEqual({ cuda13: "580", cuda129: "576.02", cuda12: "527.41" });
    const thresholds = require_(path.join(root, "electron/setup-thresholds.cjs")).load();
    expect(thresholds.driverFloors.nvidia.min).toBe(llama.DRIVER_FLOORS.cuda12);
    const level = (driver: string | null) => llama.cudaLevelFromDriver(driver);
    expect(
      ["520.10", "527.40", "527.41", "551.61", "570.65", "576.02", "579.99", "580", "580.88"].map(
        level,
      ),
    ).toEqual([null, null, 12, 12, 12, 12, 12, 13, 13]);
    expect(["31.0.15.2000", "31.0.15.2802", "32.0.15.7602", "32.0.15.8088"].map(level)).toEqual([
      null,
      12,
      12,
      13,
    ]);
    expect(level(null)).toBeNull();
  });
  it("the stack decision reads the same number and the same floors", () => {
    expect(install.CUDA13_DRIVER_FLOOR).toBe(580);
    expect(install.CUDA12_DRIVER_FLOOR).toBe(576);
    const tier = (driver: string) => install.gpuStackFor(driver).tier;
    expect(
      ["551.61", "570.65", "576.02", "580.88", "32.0.15.8088", "32.0.15.7602", "31.0.15.5161"].map(
        tier,
      ),
    ).toEqual(["directml", "directml", "cuda12", "cuda13", "cuda13", "cuda12", "directml"]);
  });
  it("each driver tier and the Windows text of it plans one backend in the plan and in the chain", () => {
    for (const tier of DRIVER_TIERS)
      for (const windowsText of [false, true]) {
        if (windowsText && !tier.driver) continue;
        const facts = nvidiaAt(8, tier, {}, windowsText);
        const plan = planOf(facts);
        const built = llama.backendChain(facts);
        const cuda = Boolean(tier.driver) && Number(tier.driver!.split(".")[0]) >= 527;
        expect(
          built.chain.some((s: { backend: string }) => s.backend === "cuda"),
          tier.name,
        ).toBe(cuda);
        expect(plan.llama.chain.includes("cuda"), tier.name).toBe(cuda);
        if (cuda && Number(tier.driver!.split(".")[0]) >= 580)
          expect(plan.llama.install.assetId, tier.name).toMatch(/^cuda-13/);
        if (cuda && Number(tier.driver!.split(".")[0]) < 580)
          expect(plan.llama.install.assetId, tier.name).toMatch(/^cuda-12/);
      }
  });
  it("a driver number below the floor rules CUDA out even when cudaReady says yes", () => {
    const facts = nvidiaAt(8, DRIVER_TIERS[1]!, { cudaReady: true });
    const built = llama.backendChain(facts);
    expect(built.chain.map((s: { backend: string }) => s.backend)).not.toContain("cuda");
    expect(built.skipped.find((s: { backend: string }) => s.backend === "cuda")?.reason).toMatch(
      /older than 527\.41/,
    );
  });
  it("nvidiaDriverState names one cause", () => {
    const card = (driver: string | null) => ({ vendor: "nvidia", driver });
    const f = (extra = {}) => ({ cudaReady: false, cuda: { driverCuda: null }, ...extra });
    expect(llama.nvidiaDriverState(card(null), f()).state).toBe("absent");
    expect(llama.nvidiaDriverState(card("520.10"), f()).state).toBe("below-floor");
    expect(llama.nvidiaDriverState(card("garbage"), f()).state).toBe("unmeasured");
    expect(llama.nvidiaDriverState(card("551.61"), f()).state).toBe("ok");
    expect(llama.nvidiaDriverState(card(null), f({ cuda: { driverCuda: "12.6" } })).state).toBe(
      "ok",
    );
  });
});

describe("PC-10: offline says the size was not read and what waits", () => {
  it("prints size not read (offline), never 0 GB, and the deferred list names voice and the llama build", () => {
    const plan = planOf(offline(noGpu(16)));
    const gets = prefetch.getsLines(plan).join("\n");
    expect(gets).toMatch(
      /Plan total +size not read \(offline\); [\d.]+ GB waits for a[\s\S]*network/,
    );
    const lines = setupPlan.describePlan(plan);
    expect(lines.join("\n")).toMatch(
      /download now: size not read \(offline\); waits for a network: [\d.]+ GB/,
    );
    expect(lines.join("\n")).not.toMatch(/download now: 0 GB/);
    const later = plan.deferred.items as { id: string; reason: string }[];
    for (const id of ["llama.cpp", "voice"]) expect(later.map((x) => x.id)).toContain(id);
    expect(later.find((x) => x.id === "llama.cpp")?.reason).toBe(
      "this PC is offline and no llama.cpp build is on this PC yet",
    );
    expect(later.find((x) => x.id === "voice")?.reason).toMatch(/offline/);
  });
  it("an installed llama.cpp build stays in use offline", () => {
    const plan = setupPlan.buildSetupPlan(offline(noGpu(16)), {
      llamaPin: PIN,
      root: "/tmp/friday-pc-coverage",
      exists: () => false,
      installed: { llama: true },
      installedModels: [],
    });
    expect(plan.llama.action).toBe("present");
  });
  it("an online PC still prints its real total", () => {
    const gets = prefetch.getsLines(planOf(noGpu(16))).join("\n");
    expect(gets).toMatch(/Plan total +download [\d.]+ GB/);
    expect(gets).not.toMatch(/size not read/);
  });
});
