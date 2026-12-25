/**
 * FRIDAY looks after her tools by chat and voice (src/lib/friday/brain/tool-manager.ts): why a tool is off or failed,
 * testing, fixing, installing what is missing, pinning, history, editing and rolling back an added tool, and offering
 * what exists before writing a second one. Every main-process call is a fake; nothing here needs a model.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  manageTools,
  managedFrom,
  nearTools,
  spokenAnswer,
  staleTools,
  toolOffer,
  toolProblems,
  type ManagedTool,
  type ToolManagerHost,
} from "../../src/lib/friday/brain/tool-manager";
import type { ToolForgeRun, ToolPackManifest } from "../../src/lib/friday/brain/tool-forge";
import type {
  CapabilityEnableChange,
  ToolActionInfo,
  ToolkitHealth,
  ToolUsageReport,
} from "../../src/lib/friday/capability-trees";
import { resetToolIndex } from "../../src/lib/friday/brain/tool-router";

const WEATHER = "tools/knowledge/weather";
const PDF = "tools/documents/pdf-studio";
const CLIP = "tools/automation/clipboard-manager";
const VAULT = "tools/system/secrets-vault";
const CSV = "tools/custom/csv-cleaner";

const info = (name: string, extra: Partial<ToolActionInfo> = {}): ToolActionInfo => ({
  name,
  summary: `${name.replace(/_/g, " ")} summary`,
  risk: "safe",
  effectiveRisk: "safe",
  default: "on",
  sensitive: false,
  enabled: true,
  keywords: [],
  kernelTool: null,
  mirrors: [],
  params: null,
  example: null,
  approvalPrompt: "",
  ...extra,
});

const pack = (
  id: string,
  name: string,
  actions: ToolActionInfo[],
  extra: Partial<ToolPackManifest> = {},
): ToolPackManifest => ({
  id,
  name,
  description: `${name} toolkit`,
  category: id.split("/")[1]!,
  permissions: [],
  risk: "safe",
  inputs: [],
  enabled: true,
  origin: "app",
  keywords: [],
  actions,
  ...extra,
});

const packs = (): ToolPackManifest[] => [
  pack(
    WEATHER,
    "Weather",
    [
      info("current", { summary: "Tell the weather now", keywords: ["temperature"] }),
      info("forecast", { summary: "Forecast for days", enabled: false }),
    ],
    { keywords: ["weather", "mausam"] },
  ),
  pack(
    PDF,
    "PDF Studio",
    [
      info("ocr", { summary: "Read the text of a scanned PDF", keywords: ["ocr", "scan"] }),
      info("compress", {
        summary: "Compress a PDF to make it smaller",
        risk: "write",
        effectiveRisk: "write",
        default: "ask",
        keywords: ["compress pdf"],
      }),
    ],
    { keywords: ["pdf", "ocr"] },
  ),
  pack(
    CLIP,
    "Clipboard",
    [info("read", { enabled: false, private: true }), info("history", { enabled: false })],
    {
      keywords: ["copied"],
    },
  ),
  pack(VAULT, "Secrets Vault", [
    info("get_value", {
      sensitive: true,
      risk: "exec",
      effectiveRisk: "exec",
      default: "off",
      enabled: false,
    }),
  ]),
  pack(
    CSV,
    "CSV Cleaner",
    [info("run", { summary: "Clean a CSV file", keywords: ["clean csv"] })],
    {
      origin: "workspace",
      keywords: ["csv"],
    },
  ),
];

const ready: ToolkitHealth = {
  ok: true,
  missing: [],
  python: [],
  platformOk: true,
  network: false,
};
const needsQpdf: ToolkitHealth = {
  ...ready,
  ok: false,
  missing: [{ bin: "qpdf", catalogId: "qpdf", name: "qpdf" }],
};

const now = Date.now();
const usageOf = (reliability: ToolUsageReport["reliability"] = {}): ToolUsageReport => ({
  ok: true,
  total: 5,
  today: 2,
  toolkits: {
    [WEATHER]: { runs: 4, ok: 3, okPct: 75, lastAt: now - 60_000, avgMs: 20, actions: {} },
    [PDF]: { runs: 1, ok: 1, okPct: 100, lastAt: now - 5 * 86_400_000, avgMs: 20, actions: {} },
  },
  actions: {},
  reliability,
});

type Call = [string, unknown?];
function host(
  over: Partial<ToolManagerHost> = {},
  calls: Call[] = [],
  list = packs(),
): ToolManagerHost {
  const note =
    (name: string, value: unknown = { ok: true }) =>
    async (...args: unknown[]) => {
      const first = args[0] as { id?: string } | undefined;
      calls.push([name, first?.id ? [first.id, ...args.slice(1)] : args]);
      return value as never;
    };
  let pinned: string[] = [];
  return {
    list: async () => list.map(managedFrom),
    setEnabled: async (changes: CapabilityEnableChange[]) => {
      calls.push(["setEnabled", changes]);
      return { ok: true, applied: changes.map((c) => c.id), refused: [] };
    },
    run: note("run"),
    create: note("create", { ok: true, detail: "started" }),
    remove: note("remove"),
    gate: async (title, rationale, risk, _evidence, apply) => {
      calls.push(["gate", `${risk}:${title}`, rationale] as unknown as Call);
      const out = await apply();
      return out.ok
        ? { state: "done", detail: out.detail }
        : { state: "failed", detail: out.detail };
    },
    health: async () => ({
      [WEATHER]: ready,
      [PDF]: ready,
      [CLIP]: ready,
      [VAULT]: ready,
      [CSV]: ready,
    }),
    usage: async () => usageOf(),
    runs: async () => [],
    facts: async () => ({}),
    install: async (name) => {
      calls.push(["install", name]);
      return `${name} queued for install.`;
    },
    verify: note("verify"),
    resetReliability: note("resetReliability"),
    resetBuiltin: note("resetBuiltin"),
    pinned: () => pinned,
    setPinned: (id, on) => {
      calls.push(["pin", [id, on]]);
      pinned = on ? [...pinned, id] : pinned.filter((x) => x !== id);
      return true;
    },
    forgeRuns: () => [],
    edit: note("edit", { ok: true, detail: "started" }),
    code: async () => ({
      ok: true,
      code: "async function run() {}\nmodule.exports = { run };",
      version: "1.0.1",
    }),
    versions: async () => ({
      ok: true,
      versions: [
        { stamp: "s2", version: "1.0.1", at: now - 3_600_000, reason: "edit", actions: 1 },
        { stamp: "s1", version: "1.0.0", at: now - 7_200_000, reason: "created", actions: 1 },
      ],
    }),
    restore: note("restore", { ok: true, version: "1.0.1" }),
    exportPack: async () => ({ ok: true, path: "C:\\Users\\owner\\Desktop\\csv-cleaner.zip" }),
    duplicate: note("duplicate", { ok: true, id: "tools/custom/csv-cleaner-2" }),
    checkUpdate: async () => ({
      ok: true,
      available: true,
      current: "1.0.0",
      latest: "1.1.0",
      diff: { addedActions: ["split"], removedActions: [], raisedTiers: [], newPermissions: [] },
    }),
    applyUpdate: note("applyUpdate", { ok: true, version: "1.1.0" }),
    open: async (route) => {
      calls.push(["open", route]);
      return true;
    },
    halted: () => false,
    installerNote: async (about) =>
      about === "missing" ? "Every required tool is installed." : "",
    ...over,
  };
}

const ask = async (line: string, h: ToolManagerHost) => (await manageTools(line, h))!;
const names = (calls: Call[]) => calls.map(([name]) => name);

beforeEach(() => resetToolIndex());

describe("why is it off, is it working", () => {
  it("answers a question about a tool and switches nothing", async () => {
    for (const line of [
      "why is the clipboard tool off",
      "is the clipboard tool off",
      "clipboard tool kyun band hai",
      "क्लिपबोर्ड टूल क्यों बंद है",
      "is the clipboard tool on",
      "clipboard tool off?",
    ]) {
      const calls: Call[] = [];
      const out = await ask(line, host({}, calls));
      expect(out.kind, line).toBe("why");
      expect(out.text, line).toMatch(/^Clipboard is off\./);
      expect(out.chips?.[0], line).toEqual({
        label: "Turn on Clipboard",
        prompt: "turn on the Clipboard tool",
      });
      expect(names(calls), line).toEqual([]);
    }
  });

  it("says what is missing, what failed last, and what is paused", async () => {
    const h = host({
      health: async () => ({ [PDF]: needsQpdf }),
      runs: async () => [
        {
          at: now - 60_000,
          id: PDF,
          action: "ocr",
          risk: "safe",
          decision: "allow",
          ok: false,
          ms: 9,
          error: "page 3 is empty",
        },
      ],
      usage: async () =>
        usageOf({
          [`${PDF}#ocr`]: { state: "cooling", failures: 3, lastError: "page 3 is empty" },
        }),
    });
    const out = await ask("why did the pdf studio tool fail", h);
    expect(out.text).toMatch(/PDF Studio needs qpdf/);
    expect(out.text).toMatch(/last run \(ocr, 1 minute ago\) failed: page 3 is empty\./);
    expect(out.text).toMatch(/ocr keeps failing/);
    expect(out.chips?.map((c) => c.prompt)).toEqual(["fix the PDF Studio tool", "install qpdf"]);
  });

  it("never repeats the error of a private action, and scrubs a secret out of any other", async () => {
    const run = (action: string, id: string) => [
      {
        at: now,
        id,
        action,
        risk: "safe",
        decision: "allow",
        ok: false,
        ms: 1,
        error: "token=abc123 my diary",
      },
    ];
    const clip = await ask(
      "why is the clipboard tool off",
      host({ runs: async () => run("read", CLIP) }),
    );
    expect(clip.text).not.toMatch(/abc123|diary/);
    expect(clip.text).toMatch(/on the Tools page, because its output is private/);
    const weather = await ask(
      "check the weather tool",
      host({ runs: async () => run("current", WEATHER) }),
    );
    expect(weather.text).not.toContain("abc123");
    expect(weather.text).toContain("diary");
  });

  it("a near name is offered back, and nothing is switched on a guess", async () => {
    const calls: Call[] = [];
    const h = host({}, calls);
    const out = await ask("turn off the ocr tool", h);
    expect(out).toMatchObject({ ok: false });
    expect(out.unknown).toBeUndefined();
    expect(out.text).toMatch(/No tool is called "ocr"\. Did you mean PDF Studio\?/);
    expect((await ask("turn off the wether tool", h)).text).toMatch(/Did you mean Weather\?/);
    expect((await ask("turn off the flying tool", h)).unknown).toBe(true);
    expect(await manageTools("fix the leaking tool", h)).toBeNull();
    expect(names(calls)).toEqual([]);
    expect(nearTools("wether", packs().map(managedFrom)).map((t) => t.name)).toEqual(["Weather"]);
  });

  it("knows a tool by its Hindi and Hinglish name", async () => {
    for (const line of ["mausam tool band kar do", "मौसम टूल बंद कर दो"]) {
      const calls: Call[] = [];
      expect((await ask(line, host({}, calls))).text, line).toMatch(/Turning off Weather: done/);
    }
  });
});

describe("test, fix, install", () => {
  it("tests one tool and says how it went", async () => {
    const calls: Call[] = [];
    expect((await ask("test the csv cleaner tool", host({}, calls))).text).toBe(
      "CSV Cleaner passed its sandbox test.",
    );
    expect(calls).toEqual([["verify", [CSV]]]);
    const bad = await ask(
      "csv cleaner tool test karo",
      host({ verify: async () => ({ ok: false, error: "no answer from run()" }) }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.text).toMatch(/did not pass its sandbox test: no answer from run\(\)\./);
  });

  it("a tool that ships has no sandbox test: she says whether this PC has what it needs", async () => {
    const calls: Call[] = [];
    const ready = await ask("test the weather tool", host({}, calls));
    expect(ready.ok).toBe(true);
    expect(ready.text).toMatch(/^Weather is part of FRIDAY and ready on this PC\./);
    expect(names(calls)).not.toContain("verify");
    const not = await ask(
      "test the pdf studio tool",
      host({ health: async () => ({ [PDF]: needsQpdf }) }),
    );
    expect(not.ok).toBe(false);
    expect(not.text).toBe("It is part of FRIDAY and not ready yet: PDF Studio needs qpdf.");
    expect(not.chips).toEqual([{ label: "Install qpdf", prompt: "install qpdf" }]);
  });

  it("an added tool he switched off comes back by its name, a shipped one keeps what is off", async () => {
    const off = [
      info("run", { enabled: false, default: "off" }),
      info("wipe", { enabled: false, default: "off", risk: "write", effectiveRisk: "write" }),
    ];
    const list = async () =>
      packs()
        .map((p) => (p.id === CSV || p.id === WEATHER ? { ...p, actions: off } : p))
        .map(managedFrom);
    const sent: unknown[] = [];
    const setEnabled: ToolManagerHost["setEnabled"] = async (changes) => {
      sent.push(...changes);
      return { ok: true, applied: changes.map((c) => c.id), refused: [] };
    };
    const own = await ask("turn on the csv cleaner tool", host({ list, setEnabled }));
    expect(own.text).toMatch(/^Turning on CSV Cleaner: done.*wipe/);
    expect(sent).toContainEqual({ id: `${CSV}#run`, enabled: true, explicit: true });
    expect(JSON.stringify(sent)).not.toContain("wipe");
    sent.length = 0;
    const shipped = await ask("turn on the weather tool", host({ list, setEnabled }));
    expect(shipped.text).toMatch(/nothing more to switch on/);
    expect(sent).toEqual([]);
  });

  it("fixing installs what is missing first, through the Install Manager", async () => {
    const calls: Call[] = [];
    const out = await ask(
      "fix the pdf studio tool",
      host({ health: async () => ({ [PDF]: needsQpdf }) }, calls),
    );
    expect(out.text).toBe("qpdf queued for install.");
    expect(names(calls)).toEqual(["install"]);
  });

  it("an added tool that fails is rewritten by the forge; a healthy one is left alone", async () => {
    const calls: Call[] = [];
    const out = await ask(
      "fix the csv cleaner tool",
      host({ verify: async () => ({ ok: false, error: "boom" }) }, calls),
    );
    expect(calls).toEqual([["edit", [CSV, "", {}]]]);
    expect(out.text).toMatch(/only after you approve it/);
    expect(out.text).toMatch(/Nothing has changed yet/);
    const fine: Call[] = [];
    expect((await ask("fix the csv cleaner tool", host({}, fine))).text).toMatch(/Nothing to fix/);
    expect(names(fine)).toEqual(["verify"]);
  });

  it("a built-in is never rewritten: a broken copy of it goes back to the shipped one, after approval", async () => {
    const calls: Call[] = [];
    const broken = {
      verify: async () => ({ ok: false, error: "boom" }),
      facts: async () => ({ [WEATHER]: { status: "overridden" as const } }),
    };
    const out = await ask("fix the weather tool", host(broken, calls));
    expect(names(calls)).toEqual(["gate", "resetBuiltin"]);
    expect(out.text).toMatch(/Putting back the built-in Weather: done/);
    const shipped: Call[] = [];
    const plain = await ask("fix the weather tool", host({ verify: broken.verify }, shipped));
    expect(plain.text).toMatch(/I cannot rewrite a built-in tool/);
    expect(names(shipped)).toEqual([]);
  });

  it("a paused action that passes again is let go", async () => {
    const calls: Call[] = [];
    const out = await ask(
      "fix the weather tool",
      host(
        {
          usage: async () =>
            usageOf({
              [`${WEATHER}#current`]: { state: "cooling", failures: 4, lastError: "timeout" },
            }),
        },
        calls,
      ),
    );
    expect(names(calls)).toEqual(["verify", "resetReliability"]);
    expect(out.text).toMatch(/cleared its pause/);
  });

  it("installs everything that is missing, for one tool or for all, and says so when nothing is", async () => {
    const health = async () => ({ [PDF]: needsQpdf });
    const one: Call[] = [];
    await ask("install what the pdf studio tool needs", host({ health }, one));
    const all: Call[] = [];
    await ask("missing tools install karo", host({ health }, all));
    expect(one).toEqual([["install", "qpdf"]]);
    expect(all).toEqual([["install", "qpdf"]]);
    expect((await ask("install missing tools", host())).text).toMatch(/not missing anything/);
  });

  it("'fix my tools' installs and tests, and only offers a rewrite", async () => {
    const calls: Call[] = [];
    const out = await ask(
      "fix my tools",
      host(
        {
          health: async () => ({ [PDF]: needsQpdf }),
          facts: async () => ({ [CSV]: { verification: { ok: false, error: "boom" } } }),
          verify: async () => ({ ok: false, error: "boom" }),
        },
        calls,
      ),
    );
    expect(names(calls)).toEqual(["install"]);
    expect(out.chips).toEqual([{ label: "Fix CSV Cleaner", prompt: "fix the CSV Cleaner tool" }]);
  });

  it("starts nothing while Stop everything is on, but still answers and still switches off", async () => {
    const calls: Call[] = [];
    const h = host({ halted: () => true }, calls);
    for (const line of [
      "test the weather tool",
      "fix the csv cleaner tool",
      "create a tool that counts words",
      "change my csv cleaner tool to skip rows",
      "install missing tools",
      "run the weather tool current",
    ])
      expect((await ask(line, h)).text, line).toMatch(/^Stop everything is on/);
    expect(names(calls)).toEqual([]);
    expect((await ask("why is the clipboard tool off", h)).ok).toBe(true);
    await ask("turn off the weather tool", h);
    expect(names(calls)).toEqual(["setEnabled"]);
  });
});

describe("what was used, what failed", () => {
  it("lists the last used and the most used tools", async () => {
    const recent = await ask("recently used tools", host());
    expect(recent.text.split("\n")[1]).toBe("Weather: last 1 minute ago, 4 runs in all, 1 failed");
    const today = await ask("aaj kaun sa tool use kiya", host());
    expect(today.text).toMatch(/^2 tool runs today/);
    expect(today.text).not.toContain("PDF Studio");
    expect(spokenAnswer(today)).toBe("Today: Weather.");
  });

  it("names the failures with their reason, newest first", async () => {
    const h = host({
      usage: async () =>
        usageOf({
          [`${WEATHER}#current`]: {
            state: "ready",
            failures: 1,
            lastError: "no such city",
            lastFailAt: now - 1000,
          },
          [`${CLIP}#read`]: {
            state: "ready",
            failures: 1,
            lastError: "my diary",
            lastFailAt: now - 500,
          },
        }),
    });
    const out = await ask("which tool failed last", h);
    const lines = out.text.split("\n");
    expect(lines[0]).toMatch(/^Clipboard › read, just now: the reason is on the Tools page/);
    expect(lines[1]).toBe("Weather › current, just now: no such city.");
    expect(out.text).not.toContain("diary");
    expect((await ask("which tools failed today", host())).text).toBe("No tool run failed today.");
  });

  it("a history that cannot be read is said, never shown as empty", async () => {
    const h = host({
      usage: async () => null,
      runs: async () => {
        throw new Error("The run log could not be read: locked");
      },
    });
    expect((await ask("recently used tools", h)).ok).toBe(false);
    expect((await ask("weather tool history", h)).text).toMatch(/could not be read: locked/);
  });

  it("the health answer includes what the run history and the sandbox say", async () => {
    const out = await ask(
      "are my tools ok",
      host({
        usage: async () =>
          usageOf({
            [`${WEATHER}#current`]: { state: "cooling", failures: 3, lastError: "timeout" },
          }),
      }),
    );
    expect(out.text).toMatch(/Needs a look: Weather: current keeps failing \(timeout\)/);
    expect(out.chips?.[0]?.prompt).toBe("fix the Weather tool");
  });

  it("broken and missing answer about toolkits first, then add the Install Manager's line", async () => {
    const h = host({ health: async () => ({ [PDF]: needsQpdf }) });
    const missing = await ask("which tools are missing", h);
    expect(missing.text).toMatch(/PDF Studio needs qpdf\./);
    expect(missing.text).toMatch(/Install Manager: Every required tool is installed\.$/);
    expect((await ask("which tools are broken", host())).text).toBe(
      "No toolkit is broken or failing.",
    );
  });

  it("suggests added tools nobody needs, and removes none", async () => {
    const calls: Call[] = [];
    const twin = pack("tools/custom/csv-cleaner-2", "CSV Cleaner 2", [info("run")], {
      origin: "workspace",
    });
    const list = [...packs(), twin].map(managedFrom);
    expect(staleTools(list, usageOf()).map((s) => [s.tool.id, s.why])).toEqual([
      [CSV, "has no recorded run"],
      [twin.id, "has the same name as CSV Cleaner"],
    ]);
    const out = await ask("which tools did I not use", host({}, calls));
    expect(out.text).toMatch(/CSV Cleaner \(has no recorded run\)/);
    expect(names(calls)).toEqual([]);
  });

  it("orders problems worst first", () => {
    const list = packs();
    list[4]!.changedOnDisk = true;
    const problems = toolProblems(list.map(managedFrom), {
      health: { [PDF]: needsQpdf },
      usage: usageOf({ [`${WEATHER}#current`]: { state: "trial", failures: 3 } }),
      facts: null,
    });
    expect(problems.map((p) => p.kind)).toEqual(["changed", "failing", "missing"]);
  });
});

describe("an added tool: edit, code, versions, export, copy, update", () => {
  it("edits only an added tool, through the forge", async () => {
    const calls: Call[] = [];
    const out = await manageTools(
      "change my csv cleaner tool to Keep the Header",
      host({}, calls),
      { runId: "run-7" },
    );
    expect(calls).toEqual([["edit", [CSV, "Keep the Header", { runId: "run-7" }]]]);
    expect(out?.text).toMatch(/the old version is kept/);
    const shipped: Call[] = [];
    const no = await ask("change my weather tool to show snow", host({}, shipped));
    expect(no.ok).toBe(false);
    expect(no.text).toMatch(/ships with FRIDAY, so it cannot be edited/);
    expect(names(shipped)).toEqual([]);
  });

  it("shows code to the owner only, never in the text a model reads", async () => {
    const out = await ask("show the code of the csv cleaner tool", host());
    expect(out.text).toBe("The code of CSV Cleaner (version 1.0.1) is 2 lines.");
    expect(out.privateOutput).toContain("module.exports");
    expect(out.privateLabel).toBe("CSV Cleaner code");
  });

  it("rolls back through the highest gate, to the last or a named version", async () => {
    const calls: Call[] = [];
    const out = await ask("roll back the csv cleaner tool", host({}, calls));
    expect(calls[0]![1]).toBe("risky:Roll back tool - CSV Cleaner");
    expect(calls[1]).toEqual(["restore", [CSV, "s2"]]);
    expect(out.text).toMatch(/Rolling back CSV Cleaner: done \(version 1\.0\.1 is back\)/);
    const named: Call[] = [];
    await ask("restore the csv cleaner tool to version 1.0.0", host({}, named));
    expect(named[1]).toEqual(["restore", [CSV, "s1"]]);
    expect((await ask("restore the csv cleaner tool to version 9", host())).text).toMatch(
      /has no kept version 9\. Kept: 1\.0\.1, 1\.0\.0/,
    );
    const none = await ask(
      "roll back the csv cleaner tool",
      host({ versions: async () => ({ ok: true, versions: [] }) }),
    );
    expect(none.text).toMatch(/nothing to go back to/);
  });

  it("a waiting approval is reported as waiting, never as done", async () => {
    const waiting = host({ gate: async () => ({ state: "waiting", detail: "" }) });
    for (const line of [
      "roll back the csv cleaner tool",
      "duplicate the csv cleaner tool",
      "update the csv cleaner tool",
      "remove the csv cleaner tool",
    ]) {
      const out = await ask(line, waiting);
      expect(out.text, line).toMatch(
        /waits for your approval in Self-management\. Nothing has changed yet\./,
      );
      expect(out.text, line).not.toMatch(/: done/);
    }
  });

  it("exports with the file's name only, and says when the window was closed", async () => {
    const out = await ask("export the csv cleaner tool", host());
    expect(out.text).toBe("CSV Cleaner is exported as csv-cleaner.zip.");
    const closed = await ask(
      "export the csv cleaner tool",
      host({ exportPack: async () => ({ ok: false, cancelled: true }) }),
    );
    expect(closed.text).toMatch(/was not exported/);
  });

  it("updates from its source with the difference in the approval, and checks without changing", async () => {
    const calls: Call[] = [];
    const out = await ask("update the csv cleaner tool", host({}, calls));
    expect(names(calls)).toEqual(["gate", "applyUpdate"]);
    expect((calls[0] as unknown[])[2]).toMatch(/1\.0\.0 → 1\.1\.0; it adds split/);
    expect(out.text).toMatch(/now version 1\.1\.0/);
    const look: Call[] = [];
    await ask("is there an update for the csv cleaner tool", host({}, look));
    expect(names(look)).toEqual([]);
    expect((await ask("update the weather tool", host())).text).toMatch(/updated with the app/);
  });

  it("pins, opens and names pages", async () => {
    const calls: Call[] = [];
    const h = host({}, calls);
    expect((await ask("pin the weather tool", h)).text).toMatch(/is pinned/);
    expect((await ask("pin the weather tool", h)).text).toMatch(/already pinned/);
    expect((await ask("open the weather tool", h)).text).toBe("Weather is open on the Tools page.");
    await ask("open tools activity", h);
    await ask("install a tool from github", h);
    expect(calls).toEqual([
      ["pin", [WEATHER, true]],
      ["open", `/tools?tool=${encodeURIComponent(WEATHER)}`],
      ["open", "/tools?section=activity"],
      ["open", "/tools?section=create"],
    ]);
  });
});

describe("a new tool", () => {
  it("offers the action that already does it before writing a second one", async () => {
    const calls: Call[] = [];
    const out = await ask("create a tool to compress pdf", host({}, calls));
    expect(names(calls)).toEqual([]);
    expect(out.text).toMatch(/You already have PDF Studio › compress/);
    const again = out.chips!.find((c) => c.label === "Create it anyway")!;
    await ask(again.prompt, host({}, calls));
    expect(calls).toEqual([["create", [{ goal: "compress pdf" }, {}]]]);
  });

  it("finds a tool for a job said as a noun, and offers a sentence it understands otherwise", async () => {
    const have = await ask("do you have a tool for compressing pdfs", host());
    expect(have.text).toMatch(/^Yes, PDF Studio › compress \(asks first\)/);
    const none = await ask("do you have a tool for ringtone making", host());
    expect(none.chips).toEqual([
      { label: "Create this tool", prompt: "create a tool for ringtone making" },
    ]);
  });

  it("asks what it should do when that was not said", async () => {
    const calls: Call[] = [];
    expect((await ask("tool banao", host({}, calls))).text).toMatch(
      /^What should the new tool do\?/,
    );
    expect(names(calls)).toEqual([]);
  });

  it("says where a tool that is being written stands", async () => {
    const run = (over: Partial<ToolForgeRun>): ToolForgeRun => ({
      id: "f1",
      goal: "count words",
      stage: "writing",
      attempts: 2,
      pipeline: null,
      toolId: null,
      log: [],
      ...over,
    });
    const say = async (over: Partial<ToolForgeRun> | null) =>
      (await ask("is my new tool ready", host({ forgeRuns: () => (over ? [run(over)] : []) })))
        .text;
    expect(await say(null)).toMatch(/No new tool is being written/);
    expect(await say({})).toMatch(/still being written \(attempt 2\)\. It is not ready yet/);
    expect(await say({ stage: "installing", awaitingApproval: true })).toMatch(
      /waits for your approval/,
    );
    expect(await say({ stage: "failed", error: "no coder model answered" })).toMatch(
      /was not installed: no coder model answered/,
    );
    expect(await say({ stage: "done", summary: "Counter is installed. On: count." })).toBe(
      "Counter is installed. On: count.",
    );
  });
});

describe("what to offer when no tool ran", () => {
  const list = (): ManagedTool[] => packs().map(managedFrom);
  const healthy = async () => null;

  it("offers to switch on a safe action, with a chip the manager reads back", async () => {
    const tools = packs();
    tools[1]!.actions![0]!.enabled = false;
    const offer = await toolOffer("ocr this scanned pdf", tools.map(managedFrom), healthy);
    expect(offer?.note).toMatch(/do not turn it on yourself/);
    const calls: Call[] = [];
    await ask(offer!.chip.prompt, host({}, calls, tools));
    expect(calls).toEqual([["setEnabled", [{ id: `${PDF}#ocr`, enabled: true }]]]);
  });

  it("offers the missing program, and a new tool only for a repeatable job", async () => {
    const install = await toolOffer("ocr this scanned pdf", list(), async () => ({
      [PDF]: needsQpdf,
    }));
    expect(install?.chip).toEqual({ label: "Install qpdf", prompt: "install qpdf" });
    const create = await toolOffer("rename these subtitles to match the videos", list(), healthy);
    expect(create?.chip).toEqual({
      label: "Create this tool",
      prompt: "create a tool to rename these subtitles to match the videos",
    });
  });

  it("offers nothing for talk, a write action or a sensitive one", async () => {
    for (const line of [
      "how was your day today",
      "tell me a story about a dragon",
      "why do people sort things",
    ])
      expect(await toolOffer(line, list(), healthy), line).toBeNull();
    const tools = packs();
    tools[1]!.actions![1]!.enabled = false;
    expect(await toolOffer("compress pdf report.pdf", tools.map(managedFrom), healthy)).toBeNull();
    expect(await toolOffer("anything at all here", [], healthy)).toBeNull();
  });
});
