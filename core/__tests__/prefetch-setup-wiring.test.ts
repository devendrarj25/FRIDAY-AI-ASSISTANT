/**
 * Setup model wiring: optional download rows are retried, a moonshine file resumes per file, a pull asks the same registry
 * three times, a test prompt unloads the other resident models first, the Ollama update floor, and the protocol board.
 * No network: every call is a stand-in.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));

describe("retry rounds", () => {
  const rounds = async (first: Record<string, unknown>[]) => {
    const asked: (Set<string> | undefined)[] = [];
    const waits: number[] = [];
    await prefetch.prefetchWithRetries(
      "x",
      { log: () => {}, env: {} },
      {
        wait: async (ms: number) => void waits.push(ms),
        rounds: 2,
        run: async (_root: string, o: { onlyIds?: Set<string> }) => {
          asked.push(o.onlyIds);
          return o.onlyIds ? [] : first;
        },
      },
    );
    return { asked, waits };
  };

  it("an optional download that timed out is asked again; a verified-bad one is not", async () => {
    const timedOut = await rounds([
      { id: "voice-ear", ok: false, optional: true, error: "timed out after 60 s" },
    ]);
    expect(timedOut.asked).toHaveLength(2);
    expect([...timedOut.asked[1]!]).toEqual(["voice-ear"]);
    const bad = await rounds([
      { id: "voice-ear", ok: false, optional: true, error: "SHA-256 mismatch" },
    ]);
    expect(bad.asked).toHaveLength(1);
  });

  it("a check row is a check, a download is not", () => {
    expect(prefetch.isCheckRow({ id: "ollama-answers" })).toBe(true);
    expect(prefetch.isCheckRow({ id: "x", kind: "check" })).toBe(true);
    expect(prefetch.isCheckRow({ id: "x" })).toBe(false);
  });
});

describe("moonshine per-file retry", () => {
  it("asks the same file again, resumes, and ends as a note with a repair command when it keeps failing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-moon-retry-"));
    try {
      const logs: string[] = [];
      let calls = 0;
      const row = await prefetch.fetchMoonshine(dir, {
        log: (line: string) => logs.push(line),
        board: null,
        wait: async () => {},
        line: { tier: "ok" },
        download: async () => {
          calls += 1;
          return { ok: false, error: "no byte in the first 30 s" };
        },
      });
      expect(row.ok).toBe(false);
      expect(row.optional).toBe(true);
      expect(row.repair).toBe("node scripts/setup-python.cjs --phase voice-models");
      expect(calls).toBe(3);
      expect(logs.join("\n")).toContain("try 3 of 3");
      expect(logs.join("\n")).toContain("Finish: node scripts/setup-python.cjs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a file that arrives on the second try finishes the set", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-moon-retry-"));
    try {
      const seen = new Map<string, number>();
      const row = await prefetch.fetchMoonshine(dir, {
        log: () => {},
        board: null,
        wait: async () => {},
        line: { tier: "ok" },
        download: async (job: { modelId?: string; id?: string; sources: { url: string }[] }) => {
          const key = job.sources[0]!.url;
          const n = (seen.get(key) || 0) + 1;
          seen.set(key, n);
          return n === 1 ? { ok: false, error: "timed out after 60 s" } : { ok: true, bytes: 10 };
        },
      });
      expect(row).toMatchObject({ ok: true });
      expect([...seen.values()]).toEqual(seen.size ? Array(seen.size).fill(2) : [2]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a pull asks the same source three times", () => {
  it("retries a dropped line with 15 s and 45 s pauses, and never a refusal", async () => {
    const waits: number[] = [];
    let calls = 0;
    const res = await prefetch.pullSameSource(
      async () => (calls++ < 2 ? { ok: false, error: "fetch failed" } : { ok: true }),
      "qwen3.5:2b",
      {
        log: () => {},
        tag: "qwen3.5:2b",
        label: "the Ollama registry",
        wait: async (ms: number) => void waits.push(ms),
      },
    );
    expect(res.ok).toBe(true);
    expect(calls).toBe(3);
    expect(waits).toEqual([15_000, 45_000]);
    let refused = 0;
    await prefetch.pullSameSource(
      async () => {
        refused += 1;
        return { ok: false, error: "this model requires a newer version of Ollama" };
      },
      "x:1b",
      { log: () => {}, tag: "x:1b", label: "r", wait: async () => {} },
    );
    expect(refused).toBe(1);
  });

  it("the silence window follows the line, and the owner's seconds win", () => {
    expect(prefetch.pullIdleMs({ stallMs: 120_000 }, {})).toBe(240_000);
    expect(prefetch.pullIdleMs({ stallMs: 1000 }, {})).toBeGreaterThanOrEqual(60_000);
    expect(
      prefetch.pullIdleMs({ stallMs: 120_000 }, { FRIDAY_OLLAMA_PULL_IDLE_S: "30" }),
    ).toBeLessThan(240_000);
    expect(prefetch.pullIsTransient("manifest unknown")).toBe(false);
    expect(prefetch.pullIsTransient("ended without success")).toBe(true);
  });
});

describe("a test prompt gets the model to itself", () => {
  it("unloads the other resident models (keep_alive 0) and waits until they left", async () => {
    let resident = ["big:9b", "small:2b"];
    const unloads: string[] = [];
    const fetchImpl = async (url: string, init?: { body?: string }) => {
      if (String(url).endsWith("/api/ps"))
        return { ok: true, json: async () => ({ models: resident.map((name) => ({ name })) }) };
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.keep_alive === 0) {
        unloads.push(body.model);
        resident = resident.filter((name) => name !== body.model);
      }
      return { ok: true, json: async () => ({}) };
    };
    const asked = await prefetch.unloadResident(["small:2b"], fetchImpl, { wait: async () => {} });
    expect(asked).toEqual(["big:9b"]);
    expect(unloads).toEqual(["big:9b"]);
    expect(resident).toEqual(["small:2b"]);
  });

  it("an unreadable /api/ps is an empty list, never a throw", async () => {
    const down = async () => {
      throw new Error("down");
    };
    expect(await prefetch.ollamaResident(down)).toEqual([]);
    expect(await prefetch.unloadResident([], down, { wait: async () => {} })).toEqual([]);
  });

  it("carries the window the app loads the model with", () => {
    const chat = {
      numCtx: 8192,
      voice: { ctx: 2048 },
      fastModel: { tag: "q:2b", numCtx: 4096 },
      bestModel: { tag: "q:9b", numCtx: 16384 },
    };
    expect(prefetch.testWindowOf(chat, "q:2b")).toBe(4096);
    expect(prefetch.testWindowOf(chat, "q:9b")).toBe(16384);
    expect(prefetch.testWindowOf(null, "q:9b")).toBe(0);
  });
});

describe("the Ollama floor", () => {
  it("is empty when the table names none, and the highest of the planned families otherwise", () => {
    expect(prefetch.ollamaFloorOf({ tag: "qwen3.5:9b" }, { default: "", byFamily: {} })).toBe("");
    const rules = { default: "0.5.0", byFamily: { "qwen3.5": "0.17.1", gemma4: "0.20.0" } };
    expect(prefetch.ollamaFloorOf({ tag: "qwen3.5:9b" }, rules)).toBe("0.17.1");
    expect(
      prefetch.ollamaFloorOf(
        { tag: "qwen3.5:9b", fastModel: { tag: "gemma4:e2b" }, bestModel: { tag: "qwen3.5:9b" } },
        rules,
      ),
    ).toBe("0.20.0");
    expect(prefetch.ollamaFloorOf({ tag: "other:1b" }, rules)).toBe("0.5.0");
  });
});

describe("the progress board under the live host", () => {
  it("writes FRIDAYPROG and FRIDAYDONE records and no cursor frames", () => {
    const written: string[] = [];
    const stream = { isTTY: false, write: (text: string) => void written.push(text) };
    const ui = prefetch.openProgressBoard({ protocol: true, stream, log: () => {} });
    ui.start([{ id: "a", approxBytes: 1000 }]);
    ui.update("a", { bytesDone: 500, bytesTotal: 1000 });
    ui.finish("a", { ok: true, bytes: 1000 });
    const text = written.join("");
    expect(text).toContain("FRIDAYPROG");
    expect(text).toContain("FRIDAYDONE");
    expect(text).not.toContain("\u001b[");
    expect(ui.allSettled()).toBe(true);
  });

  it("is the plain board on a log", () => {
    const ui = prefetch.openProgressBoard({ protocol: false, log: () => {} });
    expect(ui.protocol).toBeUndefined();
    expect(typeof ui.start).toBe("function");
  });
});

describe("the downloaded line", () => {
  const gb = (n: number) => n * 1e9;
  it("names what was not in the plan, from the measured network bytes", () => {
    const line = prefetch.downloadedLine({
      fetched: gb(34.6),
      plan: gb(31.7),
      extras: [{ label: "Ollama update", bytes: gb(2.1) }],
    });
    expect(line).toContain("downloaded 34.6 GB over the network");
    expect(line).toContain("plan 31.7 GB");
    expect(line).toContain("not in the plan: Ollama update 2.1 GB");
    expect(line).toContain("restarted or repeated files 800.0 MB");
  });
  it("is quiet when the run matched the plan, and when nothing was counted", () => {
    expect(prefetch.downloadedLine({ fetched: gb(31.9), plan: gb(31.7) })).toBe("");
    expect(prefetch.downloadedLine({ fetched: 0, plan: gb(31.7) })).toBe("");
  });
  it("counts nothing outside a setup run", () => {
    expect(prefetch.runFetchedBytes("/x", {})).toBe(0);
  });
});

describe("the Ollama pull counts only the bytes it fetched", () => {
  it("skips what a partial blob already held and counts growth per layer", () => {
    const added: number[] = [];
    const count = prefetch.pullByteCounter({ add: (n: number) => added.push(n) });
    count({ digest: "sha256:a", total: 100, completed: 40 }); // resumed from 40: not counted
    count({ digest: "sha256:a", total: 100, completed: 70 });
    count({ digest: "sha256:b", total: 50, completed: 0 });
    count({ digest: "sha256:b", total: 50, completed: 50 });
    count({ digest: "sha256:a", total: 100, completed: 100 });
    count({ status: "verifying sha256 digest" });
    expect(added).toEqual([30, 50, 30]);
  });
  it("is idle outside a setup run", () => {
    expect(() =>
      prefetch.pullByteCounter({ env: {} })({ digest: "x", completed: 1 }),
    ).not.toThrow();
  });
});

describe("a larger second model waits for the end of the run on a slow line", () => {
  const chat = {
    action: "pull",
    tag: "big:9b",
    fastModel: { tag: "small:1b", sizeGb: 0.6 },
    bestModel: { tag: "big:9b", sizeGb: 5.5 },
  };
  const run = async (line: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const pulls: string[] = [];
    const lines: string[] = [];
    const deferred: { tag: string }[] = [];
    const dir = mkdtempSync(path.join(tmpdir(), "friday-defer-"));
    try {
      const rows = await prefetch.ensureOllama(dir, null, {
        log: (text: string) => lines.push(text),
        deps: {
          fetch: async (url: string) => ({
            ok: true,
            json: async () => (String(url).includes("/api/tags") ? { models: [] } : {}),
          }),
          pull: async (tag: string) => (pulls.push(tag), { ok: true, bytes: 1 }),
          skipAnswerCheck: true,
          skipSpeedCheck: true,
          registry: async () => ({ ok: false }),
          line,
          deferred,
          chat,
          ...extra,
        },
      });
      return { rows, pulls, lines: lines.join("\n"), deferred };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const slow = {
    tier: "slow",
    bps: 400_000,
    deferOptional: 400e6,
    stallMs: 60_000,
    answerTimeoutMs: 240_000,
  };

  it("pulls the small model now and leaves the big one as an optional row with its repair command", async () => {
    const got = await run(slow);
    expect(got.pulls).toEqual(["small:1b"]);
    expect(got.deferred).toEqual([expect.objectContaining({ tag: "big:9b" })]);
    expect(got.rows.find((r: { id: string }) => r.id === "big:9b")).toMatchObject({
      ok: true,
      deferred: true,
      repair: "ollama pull big:9b",
    });
    expect(got.lines).toContain("ollama pull big:9b");
  });

  it("pulls both on a fast line, and the end pass pulls only what was left", async () => {
    const fast = await run({
      tier: "fast",
      bps: 5e7,
      deferOptional: null,
      stallMs: 20_000,
      answerTimeoutMs: 240_000,
    });
    expect(fast.pulls).toEqual(["small:1b", "big:9b"]);
    const end = await run(slow, {
      deferOptional: false,
      pullOnly: new Set(["big:9b"]),
      optionalTags: new Set(["big:9b"]),
    });
    expect(end.pulls).toEqual(["big:9b"]);
  });
});

describe("the chat model that waited is pulled by the last step of setup, not at the end of the model step", () => {
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
  it("hands the tags over in a record keyed by the run, and only that run's promise is taken up", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-handover-"));
    try {
      prefetch.writeDeferredPulls(dir, "run-1", [{ tag: "big:9b", role: "best" }]);
      expect(prefetch.readDeferredPulls(dir, "run-1")).toEqual([{ tag: "big:9b", role: "best" }]);
      expect(prefetch.readDeferredPulls(dir, "run-2")).toEqual([]);
      expect(prefetch.readDeferredPulls(dir, "")).toHaveLength(1);
      prefetch.writeDeferredPulls(dir, "run-1", []);
      expect(prefetch.readDeferredPulls(dir, "run-1")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("the model phases leave the tags in setup, and the pass runs only in the deferred-pulls phase", () => {
    const source = read("scripts/prefetch-models.cjs");
    expect(prefetch.OPTIONAL_PHASES).toContain("deferred-pulls");
    const hand = source.slice(source.indexOf('env.FRIDAY_DEFERRED_PULLS ?? ""'));
    expect(hand).toMatch(
      /last-step"[\s\S]{0,120}modelPhase[\s\S]{0,80}!wanted\.has\("deferred-pulls"\)/,
    );
    expect(hand).toContain("deferredPulls.length = 0");
  });
  it("setup asks for the hand-over before step 7 and pulls after the tuning kit, before the final check", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    const ask = ps1.indexOf("$env:FRIDAY_DEFERRED_PULLS = 'last-step'");
    const step7 = ps1.indexOf("--phase 'ollama-models,local-models'");
    const kit = ps1.indexOf("Invoke-TrainingKit\r\n  Invoke-DeferredChatPulls");
    const final = ps1.indexOf("Write-Stage 11 'Final check");
    // the pass itself lives in one function; the stage only calls it, right after the kit
    const body = ps1.slice(ps1.indexOf("function Invoke-DeferredChatPulls"));
    expect(body.slice(0, body.indexOf("\r\n}"))).toContain(
      "prefetch-models.cjs --phase deferred-pulls",
    );
    expect(ask).toBeGreaterThan(-1);
    expect(ask).toBeLessThan(step7);
    expect(kit).toBeGreaterThan(step7);
    expect(kit).toBeLessThan(final);
  });
});

describe("a working Ollama is kept unless the plan needs a newer one", () => {
  const newest = {
    tag: "v9.9.9",
    url: "https://github.com/ollama/ollama/releases/download/v9.9.9/OllamaSetup.exe",
    sha256: "a".repeat(64),
    bytes: 1_600_000_000,
    source: "live",
  };
  const run = async (env: Record<string, string> = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-keep-"));
    const lines: string[] = [];
    const ran: string[][] = [];
    try {
      await prefetch.prefetch(dir, {
        env: {
          CI: "",
          GITHUB_ACTIONS: "",
          FRIDAY_AUTO_INSTALL: "1",
          FRIDAY_PREFETCH_CHAT: "0",
          FRIDAY_PREFETCH_TTS: "0",
          FRIDAY_PREFETCH_LLAMACPP: "0",
          FRIDAY_SETUP_UPDATE: "1",
          ...env,
        },
        platform: "win32",
        policyRoot: dir,
        log: (line: string) => lines.push(line),
        download: async () => ({ ok: true }),
        latest: async () => newest,
        totalGb: 4,
        ollama: {
          find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
          fetch: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen3:4b" }] }) }),
          signed: async () => ({ ok: true }),
          runInstaller: async (_file: string, args: string[]) => (ran.push(args), { ok: true }),
          startOllama: () => {},
          waitMs: 1,
          skipAnswerCheck: true,
        },
      });
      return { lines: lines.join("\n"), ran };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("keeps it, says why, and leaves the newest to the Install Manager", async () => {
    const got = await run();
    expect(got.ran).toEqual([]);
    expect(got.lines).toContain("enough for this plan");
    expect(got.lines).toContain("the newest official release is 9.9.9, not needed now");
  });

  it("updates when the owner asks for the newest", async () => {
    const got = await run({ FRIDAY_OLLAMA_UPDATE_NEWEST: "1" });
    expect(got.ran).toEqual([["/CLOSEAPPLICATIONS"]]);
  });
});

describe("the plan counts the real bytes of a chat pull", () => {
  it("sums the manifest's config and layers per tag, leaves out a tag that did not answer", async () => {
    const answers: Record<string, unknown> = {
      "https://registry.ollama.ai/v2/library/qwen3.5/manifests/2b": {
        config: { size: 500 },
        layers: [{ size: 2_000_000_000 }, { size: 700_000_000 }],
      },
    };
    const sizes = await prefetch.registryLayerBytes(
      ["qwen3.5:2b", "gone:1b", "hf.co/x/y:Q4"],
      { FRIDAY_PREFETCH_OLLAMA: "1" },
      {
        platform: "win32",
        fetchImpl: async (url: string) =>
          answers[url] ? { ok: true, json: async () => answers[url] } : { ok: false },
      },
    );
    expect(sizes).toEqual({ "qwen3.5:2b": 2_700_000_500 });
    expect(await prefetch.registryLayerBytes(["a:1"], {}, { layerBytes: { "a:1": 5 } })).toEqual({
      "a:1": 5,
    });
    expect(await prefetch.registryLayerBytes(["a:1"], {}, { platform: "linux" })).toEqual({});
  });

  it("reads Ollama's -partial blobs", () => {
    expect(prefetch.ollamaPartialBytes({}, { partialBytes: 1234 })).toBe(1234);
    expect(prefetch.ollamaPartialBytes({ OLLAMA_MODELS: "/no/such/store" })).toBe(0);
  });
});
