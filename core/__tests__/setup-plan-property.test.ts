/**
 * Setup plan, property tests over a table of synthetic PCs (RAM 16 to 64 GB x video memory 0 to 48 GB x NVIDIA, AMD,
 * Intel and shared-memory graphics x 8, 30 and 200 GB free): every role has a pick, a bigger PC never gets a worse pick,
 * the budgets hold, nothing a PC does not get is ever printed (it is plan data: `decisions`), and the same PC always gets
 * the same plan. Pure facts in, plan out: no hardware, no network, no real disk (a temp folder holds the voice plan's root).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";
import { classes, grid, pcOf, type ClassPc, type GridPc } from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const tiersFile = require_(path.join(root, "config/chat-tiers.json"));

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

/** The words no printed line may carry (a decision about something this PC does not get is data, never a line). */
const FORBIDDEN =
  /\b(skipp?ed|optional|offered|on demand|left out|turned off|unsupported|not in this PC)/i;
const strip = (line: string) => line.replace(/^\[FRIDAY\] (INFO|NOTE) {2,}/, "");

let tmp = "";
beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "friday-property-"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const planFor = (pc: GridPc) =>
  setupPlan.buildSetupPlan(pc.facts, {
    llamaPin: PIN,
    root: tmp,
    exists: () => false,
    statfs: () => ({ bsize: 4096, bavail: Math.floor((pc.disk * GIB) / 4096) }),
    installedModels: [],
  });

const memo = new Map<string, any>();
const build = (pc: GridPc) => {
  if (!memo.has(pc.name)) memo.set(pc.name, planFor(pc));
  return memo.get(pc.name);
};

const PCS = grid();
const ROLES = ["Chat fast", "Chat best", "Runner", "Listening", "Speaking"];
const roomy = (pc: GridPc) => pc.disk >= 30;
/** The graphics class a PC belongs to: cards are only compared with a card of the same vendor. */
const classOf = (pc: GridPc) => (pc.vram === 0 || pc.vendor === "igpu" ? "none" : pc.vendor);

describe("the table of synthetic PCs", () => {
  it("is deterministic and covers RAM, video memory, vendors and disks", () => {
    expect(grid().map((pc) => pc.name)).toEqual(PCS.map((pc) => pc.name));
    expect(PCS.length).toBeGreaterThan(300);
    expect(new Set(PCS.map((pc) => pc.vendor))).toEqual(
      new Set(["nvidia", "amd", "intel", "igpu"]),
    );
    expect(pcOf(16, 6, "nvidia", 200).facts["gpus"][0].vendor).toBe("nvidia");
  });
});

describe("property 1: every role has a pick", () => {
  it.each(PCS.filter(roomy).map((pc) => [pc.name, pc] as const))("%s", (_name, pc) => {
    const plan = build(pc);
    const chosen = prefetch.chosenOf(plan) as { role: string; pick: string; where: string }[];
    for (const role of ROLES)
      expect(
        chosen.some((row) => row.role === role && row.pick),
        `${pc.name}: a pick for ${role}`,
      ).toBe(true);
    for (const row of chosen) expect(["GPU", "CPU", "GPU+CPU"]).toContain(row.where);
    // the ear says its size and its device, the voice says its chain
    expect(plan.voice.planned, "voice planned").toBe(true);
    expect(plan.voice.sttSize).toBeTruthy();
    expect(["cuda", "cpu"]).toContain(plan.voice.sttDevice);
    expect(plan.voice.install.length + plan.voice.onDisk.length).toBeGreaterThan(0);
  });

  it("a PC with little free disk gets its essentials or a wait with a reason, and never throws", () => {
    for (const pc of PCS.filter((p) => !roomy(p))) {
      const plan = build(pc);
      const chosen = prefetch.chosenOf(plan) as { role: string }[];
      const missing = ROLES.filter((role) => !chosen.some((row) => row.role === role));
      const decided = (setupPlan.toJSON(plan).decisions as unknown[]).length > 0;
      const waits = plan.chat.action === "defer" && Boolean(plan.chat.reason);
      expect(missing.length === 0 || decided || waits, `${pc.name}: ${missing.join(", ")}`).toBe(
        true,
      );
    }
  });
});

describe("property 2: a bigger PC never gets a worse pick", () => {
  const rankOf = (pc: GridPc) => {
    const plan = build(pc);
    const best = plan.chat.bestModel?.tag || plan.chat.tag;
    const backend = String(plan.llama?.install?.backend || "cpu");
    return {
      chat: best ? (setupPlan.qualityOf(best, tiersFile) ?? -1) : -1,
      // A mixture of experts with its experts in RAM needs RAM, not a card: how it ranks says nothing about a card.
      inRam: /-a\d+b/.test(best || "") && plan.chat.placement?.kind !== "gpu",
      ear: plan.voice?.planned ? weights.SIZE_ORDER.indexOf(plan.voice.sttSize) : -1,
      stack: /cuda|rocm/.test(backend) ? 2 : /vulkan/.test(backend) ? 1 : 0,
    };
  };

  it("holds for every pair where B has at least the RAM, video memory and disk of A (same graphics vendor)", () => {
    const ranks = PCS.map((pc) => rankOf(pc));
    const worse: string[] = [];
    PCS.forEach((a, i) => {
      PCS.forEach((b, j) => {
        if (i === j || classOf(a) !== classOf(b)) return;
        if (b.ram < a.ram || b.vram < a.vram || b.disk < a.disk) return;
        for (const key of ["chat", "ear", "stack"] as const)
          if (
            !(key === "chat" && ranks[i]!.inRam && !ranks[j]!.inRam) &&
            ranks[j]![key] < ranks[i]![key] &&
            // On a tight disk the small llama.cpp build is what a better model or ear of the bigger PC costs.
            !(key === "stack" && (ranks[j]!.chat > ranks[i]!.chat || ranks[j]!.ear > ranks[i]!.ear))
          )
            worse.push(`${key}: ${b.name} (${ranks[j]![key]}) < ${a.name} (${ranks[i]![key]})`);
      });
    });
    expect(worse.slice(0, 12), `${worse.length} pairs go backwards`).toEqual([]);
  });
});

describe("property 3: the budgets hold", () => {
  const reserveGb = Number(tiersFile.rules?.diskReserveGb ?? 1);
  it.each(PCS.map((pc) => [pc.name, pc] as const))("%s", (_name, pc) => {
    const plan = build(pc);
    if (plan.chat.tag && plan.chat.needs && plan.chat.memory)
      expect(plan.chat.needs.memoryGb).toBeLessThanOrEqual(plan.chat.memory.usableGb);
    if (plan.chat.action === "pull" && plan.chat.needs)
      expect(plan.chat.needs.downloadGb).toBeLessThanOrEqual(pc.disk - reserveGb);
    if (plan.voice.planned) {
      expect(plan.voice.speechBudgetGb).toBeLessThanOrEqual(weights.speechCapGb(pc.ram));
      expect(plan.voice.downloadBytes).toBeLessThanOrEqual(pc.disk * GIB);
    }
    expect(
      plan.downloadBytes * 1.3,
      "download plus 30 percent headroom fits the free disk",
    ).toBeLessThanOrEqual(pc.disk * GIB);
  });
});

describe("property 4: no forbidden wording in anything the plan prints", () => {
  it.each(PCS.map((pc) => [pc.name, pc] as const))("%s", (_name, pc) => {
    const plan = build(pc);
    const printed = [
      ...setupPlan.describePlan(plan).map(strip),
      ...prefetch.thisPcLines(plan),
      ...prefetch.getsLines(plan),
      ...prefetch.planTable(plan, { root: tmp, env: { FRIDAY_COLUMNS: "80" } }),
      ...["runtimes", "gpu", "engines", "chat", "voice"].flatMap((scope) =>
        prefetch.planTable(plan, { root: tmp, env: { FRIDAY_COLUMNS: "80" }, scope }),
      ),
    ];
    expect(
      printed.filter((line: string) => FORBIDDEN.test(line)),
      pc.name,
    ).toEqual([]);
    for (const line of [...prefetch.thisPcLines(plan), ...prefetch.getsLines(plan)])
      expect(line.length, line).toBeLessThanOrEqual(79);
    // the closing table of a synthetic run that decided everything the plan decided prints nothing of it either
    const closing = notices
      .resultTable({
        tallies: {
          runtimes: { at: "2026-12-06T10:00:00Z", counts: { installed: 3, kept: 4, skipped: 2 } },
        },
        notices: (setupPlan.toJSON(plan).decisions as { id: string; reason: string }[]).map(
          (d) => ({
            id: `model:${d.id}`,
            kind: "model",
            label: d.id,
            reason: d.reason,
            state: "skipped",
          }),
        ),
        width: 79,
      })
      .join("\n");
    expect(closing).not.toMatch(FORBIDDEN);
  });
});

describe("property 5: the same PC always gets the same plan", () => {
  it.each(PCS.filter((_, at) => at % 7 === 0).map((pc) => [pc.name, pc] as const))(
    "%s",
    (_name, pc) => {
      const again = planFor(pc);
      expect(again).toEqual(build(pc));
      expect(setupPlan.planFingerprint(again)).toBe(setupPlan.planFingerprint(build(pc)));
      expect(setupPlan.toJSON(again)).toEqual(setupPlan.toJSON(build(pc)));
    },
  );
});

describe("property 6: what a PC does not get is a recorded decision", () => {
  it.each(PCS.map((pc) => [pc.name, pc] as const))("%s", (_name, pc) => {
    const plan = build(pc);
    const json = setupPlan.toJSON(plan);
    expect(Array.isArray(plan.decisions), "plan.decisions is a list").toBe(true);
    for (const row of json.decisions as { id: string; reason: string }[]) {
      expect(row.id).toBeTruthy();
      expect(row.reason).toBeTruthy();
    }
    const chosen = prefetch.chosenOf(plan) as { role: string }[];
    const missing = ROLES.filter((role) => !chosen.some((row) => row.role === role));
    if (missing.length || pc.vram === 0) expect(json.decisions.length).toBeGreaterThan(0);
    // a PC without a card says why in its decisions, with the one exact text
    if (pc.vram === 0 || pc.vendor === "igpu")
      expect(json.decisions.some((d: { reason: string }) => /no GPU/i.test(d.reason))).toBe(true);
  });
});

/* ----------------------------------------------------------------------------------------------------------------
 * The second table: architecture, line, power, driver tier, Vulkan answer, hybrid laptop, no AVX2, compute capability,
 * an unread disk and a session without administrator rights (Windows 11 and 8 GB of RAM are the floor).
 * ------------------------------------------------------------------------------------------------------------- */

const CLASSES = classes();
const classPlan = (pc: ClassPc) =>
  setupPlan.buildSetupPlan(pc.facts, {
    llamaPin: PIN,
    root: tmp,
    exists: () => false,
    statfs: () => ({ bsize: 4096, bavail: Math.floor((200 * GIB) / 4096) }),
    installedModels: [],
  });
const printedOf = (plan: any) => [
  ...setupPlan.describePlan(plan).map(strip),
  ...prefetch.thisPcLines(plan),
  ...prefetch.getsLines(plan),
  ...prefetch.planTable(plan, { root: tmp, env: { FRIDAY_COLUMNS: "80" } }),
];
const cudaLike = /cuda|rocm|sycl|openvino/i;

describe("the second table of PC classes", () => {
  it("is deterministic and carries every axis", () => {
    expect(classes().map((pc) => pc.name)).toEqual(CLASSES.map((pc) => pc.name));
    const tags = new Set(CLASSES.flatMap((pc) => pc.tags));
    for (const tag of [
      "arm64",
      "x64-emulated-on-arm64",
      "offline",
      "metered",
      "battery",
      "missing",
      "520",
      "551",
      "570.65",
      "576",
      "580",
      "true",
      "false",
      "null",
      "hybrid",
      "avx2",
      "cap",
      "disk",
      "admin",
    ])
      expect(tags.has(tag), tag).toBe(true);
  });
});

describe("property 7: every class gets a plan, with the same words rules and no throw", () => {
  it.each(CLASSES.map((pc) => [pc.name, pc] as const))("%s", (_name, pc) => {
    const plan = classPlan(pc);
    expect(classPlan(pc)).toEqual(plan);
    const printed = printedOf(plan);
    expect(printed.filter((line: string) => FORBIDDEN.test(line))).toEqual([]);
    for (const row of setupPlan.toJSON(plan).decisions as { id: string; reason: string }[]) {
      expect(row.id).toBeTruthy();
      expect(row.reason).toBeTruthy();
    }
    // no printed figure says "0 GB" for what an unread line or disk could not size
    expect(printed.filter((line: string) => /(^|\s)0 GB\b/.test(line))).toEqual([]);
  });
});

describe("property 8: no GPU step on a card whose driver is missing, and the cause is named", () => {
  it.each(
    CLASSES.filter((pc) => pc.tags.includes("missing") || pc.tags.includes("520")).map(
      (pc) => [pc.name, pc] as const,
    ),
  )("%s", (_name, pc) => {
    const plan = classPlan(pc);
    expect(plan.llama.install.backend).not.toBe("cuda");
    expect(plan.llama.chain).not.toContain("cuda");
    expect(plan.packages.cudaLibs.action).toBe("skip");
    const why = String(plan.packages.cudaLibs.reason);
    expect(why).toMatch(
      pc.tags.includes("missing") ? /driver is not installed/ : /older than 527\.41/,
    );
    expect(JSON.stringify(setupPlan.toJSON(plan).decisions)).not.toMatch(/no GPU/i);
    expect(plan.chat.tierLabel ?? "").not.toMatch(/^no GPU\b/);
  });
});

describe("property 9: no CUDA, ROCm, SYCL or OpenVINO step on ARM, and the line says ARM64", () => {
  it.each(
    CLASSES.filter(
      (pc) => pc.tags.includes("arm64") || pc.tags.includes("x64-emulated-on-arm64"),
    ).map((pc) => [pc.name, pc] as const),
  )("%s", (_name, pc) => {
    const plan = classPlan(pc);
    expect(plan.llama.chain.filter((b: string) => cudaLike.test(b))).toEqual([]);
    expect(plan.llama.install.backend).not.toMatch(cudaLike);
    expect(plan.packages.cudaLibs.action).not.toBe("install");
    const thisPc = prefetch.thisPcLines(plan).join("\n");
    expect(thisPc).toMatch(/ARM64/);
    expect(setupPlan.describePlan(plan).join("\n")).not.toMatch(/CUDA 12:/);
    expect(plan.llama.reason).toMatch(/x64 emulation/);
  });
});

describe("property 10: the chat planner and the llama chain read Vulkan the same way", () => {
  it.each(CLASSES.filter((pc) => pc.tags.includes("vulkan")).map((pc) => [pc.name, pc] as const))(
    "%s",
    (_name, pc) => {
      const plan = classPlan(pc);
      const usable = pc.facts["vulkan"] === true;
      const chain = plan.llama.chain as string[];
      expect(
        chain.includes("vulkan") || plan.llama.install.backend === "vulkan",
        "llama vulkan",
      ).toBe(usable);
      if (!usable) expect(plan.chat.backend).not.toBe("vulkan");
      if (plan.chat.backend === "vulkan")
        expect(chain.includes("vulkan") || plan.llama.install.backend === "vulkan").toBe(true);
      const said = JSON.stringify(setupPlan.toJSON(plan).decisions);
      if (pc.facts["vulkan"] === null) expect(said).toMatch(/Vulkan was not measured/);
      if (pc.facts["vulkan"] === false) expect(said).toMatch(/no Vulkan driver was found/);
      expect(printedOf(plan).join("\n")).toMatch(
        usable
          ? /Vulkan yes|Vulkan\b/
          : pc.facts["vulkan"] === null
            ? /Vulkan not measured/
            : /Vulkan no/,
      );
    },
  );
});

describe("property 11: offline is a stated wait, never a zero", () => {
  it.each(CLASSES.filter((pc) => pc.tags.includes("offline")).map((pc) => [pc.name, pc] as const))(
    "%s",
    (_name, pc) => {
      const plan = classPlan(pc);
      expect(plan.downloadBytes).toBe(0);
      const gets = prefetch.getsLines(plan).join("\n");
      expect(gets).toMatch(/size not read \(offline\)/);
      expect(gets).not.toMatch(/download 0/);
      const later = plan.deferred.items.map((x: { id: string }) => x.id);
      expect(later).toContain("voice");
      expect(plan.llama.deferReason ?? "").toMatch(/offline/);
      for (const item of plan.deferred.items) expect(item.reason).toMatch(/offline/);
    },
  );
});

describe("property 12: a hybrid laptop is judged by its discrete card; compute capability and no AVX2 cap the plan", () => {
  it("the discrete card of a hybrid laptop is the one planned", () => {
    for (const pc of CLASSES.filter((p) => p.tags.includes("hybrid"))) {
      const plan = classPlan(pc);
      expect(plan.pc.gpu?.name, pc.name).not.toMatch(/integrated/i);
      expect(plan.pc.gpus.length).toBeGreaterThan(0);
    }
  });
  it("a card below compute 7.5 never gets the CUDA 13 build", () => {
    for (const pc of CLASSES.filter((p) => p.tags.includes("cap"))) {
      const plan = classPlan(pc);
      const cap = pc.facts["gpus"][0].computeCap;
      if (cap !== null && cap < 7.5)
        expect(plan.llama.install.assetId, pc.name).not.toMatch(/^cuda-13/);
    }
  });
  it("a PC without AVX2 never gets a chat model past the no-AVX2 cap", () => {
    for (const pc of CLASSES.filter((p) => p.tags.includes("avx2") && p.facts["vramGb"] == null)) {
      const plan = classPlan(pc);
      // the cap is the work of a word: a table that is only looked up in RAM is not part of it
      const table = plan.chat.bestPin?.ramTableGb ?? 0;
      expect(Number(plan.chat.needs?.downloadGb ?? 0) - table, pc.name).toBeLessThanOrEqual(2.7);
    }
  });
  it("an unread disk and a session without administrator rights still plan", () => {
    for (const pc of CLASSES.filter((p) => p.tags.includes("disk") || p.tags.includes("admin")))
      expect(classPlan(pc).schema, pc.name).toBeTruthy();
  });
});
