/**
 * Small faults that made the app say something untrue: optional add-ons called critical, a check listed twice, an uptime
 * that was no uptime, a failed pass announced as good news, the wrong ear's name, GitHub's own rate-limit advert, and a
 * validation that was cut off after 30 seconds.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeSelfReport,
  inspectSelf,
  knowledgeAbout,
} from "../../src/lib/friday/brain/self-diagnosis";
import { doctor, latestById, type DoctorCheck } from "../../src/lib/friday/doctor-engine";
import { earNameOf } from "../../src/lib/friday/models-strip";
import { earEngineOf, displayName } from "../../src/lib/friday/models-voice";
import { cycleNotice } from "../../src/lib/friday/notification-wiring";
import { autonomousCore } from "../../src/lib/friday/self/autonomous-core";
import { governance } from "../../src/lib/friday/self/governance";
import { self as selfManager } from "../../src/lib/friday/self/self-manager";
import { checkedText } from "../../src/lib/friday/status-presentation";
import { buildSystemMap, systemMap, type SystemMapInput } from "../../src/lib/friday/system-map";

const require_ = createRequire(import.meta.url);
const read = (file: string) => fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8");

const check = (over: Partial<DoctorCheck>): DoctorCheck =>
  ({
    id: "x",
    label: "X",
    group: "Add-ons",
    status: "Ready",
    detail: "",
    fixable: false,
    ...over,
  }) as DoctorCheck;
const GRAPHVIZ = check({
  id: "diagram:graphviz",
  label: "Graphviz compiler",
  status: "Missing",
  detail: "Optional: compiles .dot diagrams. Install it from Install Manager when you want it.",
  fix: "Open Install Manager and add Graphviz.",
  optional: true,
});
const D2 = check({
  id: "diagram:d2",
  label: "D2 compiler",
  status: "Missing",
  detail: "Optional: compiles .d2 diagrams with the port of the build tools.",
  optional: true,
});
const NODE = check({ id: "node", label: "Node.js", status: "Missing", detail: "not installed" });

const withChecks = (checks: DoctorCheck[]) =>
  vi
    .spyOn(doctor, "getSnapshot")
    .mockReturnValue({ ...doctor.getSnapshot(), checks, lastScanAt: 1000 });

const mapOf = (checks: DoctorCheck[]) =>
  buildSystemMap({
    desktop: true,
    platform: "win32",
    version: "1.0.0",
    build: "1",
    at: 1000,
    env: { components: [] },
    doctor: { checks, lastScanAt: 900 },
    models: { active: [], runtimes: {}, installed: {}, providerState: {}, lastScanAt: null },
    memory: { items: [], counts: {} },
    ops: { skills: [], tools: [] },
    governance: { items: [], pending: [], lastChangeAt: 0 },
    ledger: { tasks: [], approvals: [] },
    self: { index: { at: 900, totals: { files: 1, edges: 0, broken: 0 } }, impacts: [] },
  } as unknown as SystemMapInput);

afterEach(() => vi.restoreAllMocks());

describe("optional add-ons are no faults", () => {
  it("are idle in the system map, while a required part stays missing", () => {
    const { entries } = mapOf([GRAPHVIZ, NODE]);
    expect(entries.find((row) => row.id === "services/diagram:graphviz")).toMatchObject({
      status: "idle",
      optional: true,
    });
    expect(entries.find((row) => row.id === "services/node")?.status).toBe("missing");
  });

  it("are not in the self report, and a real fault is there once with its own fix", () => {
    withChecks([GRAPHVIZ, D2, NODE]);
    vi.spyOn(systemMap, "getSnapshot").mockReturnValue(mapOf([GRAPHVIZ, D2, NODE]));
    const report = inspectSelf();
    const about = report.problems.filter((row) => /graphviz|d2 compiler|node\.js/i.test(row.title));
    expect(about.map((row) => row.id)).toEqual(["doctor:node"]);
    expect(report.facts.join(" ")).toMatch(/2 optional add-on\(s\) not installed/);
    expect(describeSelfReport(report)).not.toMatch(/graphviz.*critical/i);
  });

  it("file no repair, neither from the idle pass nor from self-management", async () => {
    withChecks([GRAPHVIZ, D2]);
    const filed: string[] = [];
    vi.spyOn(governance, "discover").mockImplementation((item: { title: string }) => {
      filed.push(item.title);
      return null as never;
    });
    await autonomousCore.checkHealth();
    expect(filed.filter((title) => /^Repair/.test(title))).toEqual([]);
    expect(autonomousCore.getSnapshot().health.find((row) => row.id === "diagnostics")?.ok).toBe(
      true,
    );
    const signal = selfManager.pulse().find((row) => row.id === "diagnostics");
    expect(signal?.level).toBe("ok");
    expect(
      selfManager.getSnapshot().proposals.filter((row) => row.id.startsWith("repair:diagram")),
    ).toEqual([]);
  });

  it("get no fix that belongs to something else", () => {
    expect(knowledgeAbout(GRAPHVIZ.label, `${GRAPHVIZ.label} ${GRAPHVIZ.detail}`)).toBeUndefined();
    expect(knowledgeAbout(D2.label, `${D2.label} ${D2.detail}`)).toBeUndefined();
    expect(knowledgeAbout("Node.js", "Node.js not installed")?.title).toMatch(/node/i);
  });
});

describe("a Doctor check is one row", () => {
  it("keeps the later reading, in the first place", () => {
    const rows = [
      check({ id: "stt:ladder", detail: "first" }),
      check({ id: "node" }),
      check({ id: "stt:ladder", detail: "later" }),
    ];
    expect(latestById(rows).map((row) => [row.id, row.detail])).toEqual([
      ["stt:ladder", "later"],
      ["node", ""],
    ]);
  });

  it("holds for a whole scan", async () => {
    await doctor.scan({ deep: false });
    const ids = doctor.getSnapshot().checks.map((row) => row.id);
    expect(ids.length).toBeGreaterThan(5);
    expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
  });
});

describe("Status shows when a part was checked, not a made-up uptime", () => {
  it("has a time only for what was really read", () => {
    expect(checkedText(null)).toBe("—");
    expect(checkedText(undefined)).toBe("—");
    expect(checkedText(1_700_000_000_000)).toMatch(/\d{2}:\d{2}:\d{2}/);
    const page =
      read("src/components/friday/status/OverviewSection.tsx") +
      read("src/components/friday/status/status-rows.ts");
    expect(page).toContain('"Last checked"');
    expect(page).not.toMatch(/uptime/i);
  });
});

describe("what an idle pass announces", () => {
  const base = { at: 5, discovered: 0, researched: 0, note: "" };
  it("warns when it broke off, once however often it repeats", () => {
    const first = cycleNotice({
      ...base,
      discovered: 2,
      note: "idle pass failed — x",
      failed: true,
    });
    expect(first).toMatchObject({ level: "warn", title: "Idle self-work failed" });
    expect(cycleNotice({ ...base, at: 9, failed: true })?.id).toBe(first?.id);
  });
  it("names improvements only when some wait for the owner", () => {
    expect(cycleNotice(base)).toBeNull();
    expect(cycleNotice({ ...base, discovered: 1, note: "1 improvement(s) queued" })).toMatchObject({
      level: "info",
      title: "FRIDAY prepared new improvements",
    });
  });
});

describe("the ear's name", () => {
  it.each([
    ["faster-whisper", "D:\\FRIDAY\\voices\\friday-ear-base", "faster-whisper-base"],
    ["faster-whisper", "/data/voices/friday-ear-small/", "faster-whisper-small"],
    ["faster-whisper", "base", "faster-whisper-base"],
    ["faster-whisper", "large-v3", "faster-whisper"],
    [
      "faster-whisper",
      "D:\\FRIDAY\\voices\\friday-ear-large-v3-turbo",
      "faster-whisper-large-v3-turbo",
    ],
    ["faster-whisper", "D:\\FRIDAY\\voices\\friday-ear-hindi-backup", "hindi-fallback-ear"],
    ["shruti-ear", "", "shruti-ear"],
  ])("%s with %s is %s", (engine, model, id) => {
    expect(earEngineOf(engine, model)?.id).toBe(id);
  });

  it("is never a path", () => {
    for (const model of ["D:\\FRIDAY\\voices\\friday-ear-base", "/tmp/voices/friday-ear-base"]) {
      const name = earNameOf("faster-whisper", model);
      expect(name).toBe(displayName(earEngineOf("faster-whisper", "base")!));
      expect(name).not.toMatch(/[\\/]/);
    }
    expect(earNameOf("faster-whisper", "C:\\ears\\my-own")).toBe("Whisper my-own");
    expect(earNameOf("faster-whisper", "small")).toBe("Whisper small");
  });
});

describe("the Hub", () => {
  it("does not cut a validation off after 30 seconds", () => {
    const table = require_("../../electron/ipc-budget-table.cjs") as Record<string, unknown>;
    const classes = Object.values(table).find(
      (value) => typeof value === "object" && value !== null && "dev:validate" in value,
    ) as Record<string, string>;
    expect(classes["dev:validate"]).toBe("long-job");
  });

  it("says a rate limit in one plain sentence, without this PC's address", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message:
                "API rate limit exceeded for 203.0.113.7. (But here is the good news: Authenticated requests get a higher rate limit.)",
            }),
            { status: 403, headers: { "x-ratelimit-remaining": "0" } },
          ),
      ),
    );
    try {
      const release = require_("../../electron/github-release.cjs") as {
        listWorkflows: (root: string, over: unknown) => Promise<{ ok: boolean; error: string }>;
      };
      const answer = await release.listWorkflows(path.join("none", "here"), {
        repo: "owner/project",
        token: "",
      });
      expect(answer.ok).toBe(false);
      expect(answer.error).toMatch(/^GitHub's rate limit is used up/);
      expect(answer.error).not.toMatch(/203\.0\.113\.7|good news/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps what went wrong on opening inside the panel", () => {
    const panel = read("src/components/friday/hub/HubRepoActions.tsx");
    const refresh = panel.slice(panel.indexOf("const refresh"), panel.indexOf("useEffect(() =>"));
    expect(refresh).toContain("setProblems");
    expect(refresh).not.toContain("toast");
  });
});
