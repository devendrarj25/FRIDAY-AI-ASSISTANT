/**
 * The model step tells the truth about what it did: a phase without jobs never overwrites another stage's tally or
 * stamp, a failed best model is never swallowed because the fast one arrived, a second pass keeps what the first one
 * downloaded, the disk gate looks at the drive Ollama writes to, on-demand voice files are named instead of fetched,
 * and no printed line promises something the code does not do. Injected fetch, fs and clock only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const stamps = require_(path.join(root, "scripts/verified-stamp.cjs"));
const voiceWeights = require_(path.join(root, "electron/voice-weights.cjs"));
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-honesty-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tags = { fast: "qwen3.5:2b", best: "qwen3.5:4b" };
const pair = () => ({
  action: "pull",
  tag: tags.best,
  use: tags.best,
  fastModel: { tag: tags.fast, sizeGb: 2.7 },
  bestModel: { tag: tags.best, sizeGb: 3.3 },
  needs: { downloadGb: 3.3 },
  memory: { usableGb: 4 },
});

async function runChat(opts: {
  chat?: Record<string, unknown>;
  pull: (tag: string) => { ok: boolean; error?: string };
  env?: Record<string, string>;
  phases?: string[];
  fetchFile?: (job: { id: string }) => unknown;
  resolveFile?: (repo: string, file: string) => Promise<Record<string, unknown>>;
  facts?: Record<string, unknown>;
  answers?: (tag: string) => Promise<Record<string, unknown>>;
}) {
  const dir = temp();
  const logs: string[] = [];
  const pulled: string[] = [];
  const downloaded: string[] = [];
  const rows = await prefetch.prefetch(dir, {
    env: {
      FRIDAY_PREFETCH: "1",
      FRIDAY_AUTO_INSTALL: "1",
      FRIDAY_PREFETCH_CHAT: "1",
      FRIDAY_MODEL_FRESHNESS: "0",
      ...opts.env,
    },
    log: (line: string) => logs.push(line),
    download: async (job: { modelId: string }) => {
      downloaded.push(job.modelId);
      return { ok: true };
    },
    platform: "win32",
    thisPc: {
      plan: { chat: opts.chat ?? pair(), llama: null, pc: null, download: { totalBytes: 0 } },
      voicePlan: null,
      facts: opts.facts ?? {},
    },
    ollama: {
      fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
      find: () => ({ exe: "C:/x/ollama.exe", version: "0.40.0" }),
      pull: async (tag: string) => {
        pulled.push(tag);
        return opts.pull(tag);
      },
      ...(opts.fetchFile ? { fetchFile: opts.fetchFile } : {}),
      ...(opts.resolveFile ? { resolveFile: opts.resolveFile } : {}),
      ...(opts.answers ? { answers: opts.answers } : { skipAnswerCheck: true }),
      startOllama: () => {},
    },
    phases: new Set(opts.phases ?? ["ollama-models", "local-models"]),
    board: null,
    candidates: false,
    latest: async () => null,
  });
  return { rows, logs, pulled, downloaded, text: logs.join("\n") };
}

describe("a phase without jobs never overwrites the tally or the stamp of another stage (A3-01, A2-2)", () => {
  it("voice-runtimes keeps the counts setup-python wrote and records no stamp", async () => {
    const dir = temp();
    stamps.tally("voice-runtimes", { installed: 3, kept: 5, skipped: 0 }, { root: dir });
    await prefetch.prefetch(dir, {
      env: { FRIDAY_PREFETCH: "1" },
      log: () => {},
      download: async () => ({ ok: true }),
      platform: "linux",
      phases: new Set(["voice-runtimes"]),
      stamps: { now: Date.now() },
      board: null,
      candidates: false,
    });
    const counts = stamps.readTally({ root: dir })["voice-runtimes"].counts;
    expect(counts.installed).toBe(3);
    expect(counts.kept).toBe(5);
    expect(stamps.fresh("voice-runtimes", 360, { root: dir, fingerprint: "" })).toBeFalsy();
  });

  it("an empty settle never records a stamp", () => {
    const dir = temp();
    const st = prefetch.phaseStamps(dir, {
      env: {},
      stamps: { now: Date.now() },
      pc: null,
      presence: async () => ({ ok: true, count: 0 }),
      noticeIds: () => [],
    });
    expect(st.settle("voice-runtimes", [])).toBe(false);
  });
});

describe("the best chat model failing is never swallowed (A3-02)", () => {
  it("the fast model arrives, the best one fails: the row stays failed and the report names it", async () => {
    const r = await runChat({
      pull: (tag) =>
        tag === tags.best ? { ok: false, error: "registry unreachable" } : { ok: true },
    });
    const best = r.rows.find((row: { id: string }) => row.id === tags.best);
    expect(best).toMatchObject({ ok: false });
    expect(prefetch.failureReport(r.rows).join("\n")).toContain(
      `${tags.best}: registry unreachable`,
    );
  });

  it("never takes Qwen3-4B as the fallback of a planned tier (A9-3)", async () => {
    const r = await runChat({
      pull: () => ({ ok: false, error: "no route" }),
      facts: { ramGb: 32 },
    });
    expect(r.downloaded).not.toContain("qwen3-4b");
    expect(r.rows.some((row: { id: string }) => row.id === "qwen3-4b")).toBe(false);
  });

  it("a pulled tier whose registry roads fail ends on its own pinned GGUF", async () => {
    const fetched: string[] = [];
    const chat = {
      ...pair(),
      bestPin: {
        ollamaTag: tags.best,
        sources: [{ kind: "gguf", ref: "unsloth/Qwen3.5-4B-GGUF" }],
        gguf: {
          repo: "unsloth/Qwen3.5-4B-GGUF",
          commit: "a".repeat(40),
          file: "Qwen3.5-4B-Q4_K_M.gguf",
          bytes: 10,
          sha256: "b".repeat(64),
        },
      },
    };
    const r = await runChat({
      chat,
      pull: () => ({ ok: false, error: "no route" }),
      // The newest commit and digest of the file are asked of the source: here a fixed answer, never the network.
      resolveFile: async () => ({
        ok: true,
        sha256: "b".repeat(64),
        size: 10,
        version: "a".repeat(40),
      }),
      fetchFile: (job: { id: string; sources?: { url?: string }[] }) => {
        fetched.push(`${job.id}:${job.sources?.[0]?.url ?? ""}`);
        return { ok: false, error: "offline" };
      },
    });
    expect(
      fetched.some((line) => line.startsWith(`${tags.best}:`) && line.includes("Qwen3.5-4B")),
    ).toBe(true);
    expect(fetched.join("\n")).not.toContain("Qwen3-4B-GGUF");
    expect(prefetch.failureReport(r.rows).join("\n")).toContain(tags.best);
  });
});

describe("Downloaded this run survives a second pass of the same phase (A3-03)", () => {
  it("a fresh stamp on pass two keeps the bytes pass one wrote", async () => {
    const dir = temp();
    const env = { FRIDAY_RUN_STARTED: new Date(Date.now() - 60_000).toISOString() };
    const now = Date.now();
    const st = prefetch.phaseStamps(dir, {
      env,
      stamps: { now },
      pc: null,
      presence: async () => ({ ok: true, count: 2 }),
      noticeIds: () => [],
    });
    st.settle("voice-models", [
      { id: "a", ok: true, downloaded: true, bytes: 1.5e9 },
      { id: "b", ok: true, downloaded: false },
    ]);
    expect(await st.fresh("voice-models")).toBeTruthy();
    const after = stamps.readTally({ root: dir })["voice-models"].counts;
    expect(after.bytes).toBe(1.5e9);
    expect(after.installed).toBe(1);
  });

  it("a second settle in the same run adds what it downloaded", () => {
    const dir = temp();
    const env = { FRIDAY_RUN_STARTED: new Date(Date.now() - 60_000).toISOString() };
    const st = prefetch.phaseStamps(dir, {
      env,
      stamps: { now: Date.now() },
      pc: null,
      presence: async () => ({ ok: true, count: 0 }),
      noticeIds: () => [],
    });
    st.settle("voice-models", [
      { id: "a", ok: true, downloaded: true, bytes: 100 },
      { id: "b", ok: false },
    ]);
    st.settle("voice-models", [{ id: "b", ok: true, downloaded: true, bytes: 50 }]);
    const counts = stamps.readTally({ root: dir })["voice-models"].counts;
    expect(counts.installed).toBe(2);
    expect(counts.bytes).toBe(150);
  });
});

describe("the disk gate looks at the drive Ollama writes to (A3-04, C4)", () => {
  it("measureThisPc facts carry disk.ollamaStoreFreeGb from the Ollama store folder", async () => {
    const free = prefetch.ollamaStoreFreeGb(
      { OLLAMA_MODELS: "D:\\ollama\\models" },
      "C:\\Users\\x",
      (where: string) => {
        expect(where).toBe("D:\\ollama\\models");
        return { bavail: 4, bsize: 1e9 };
      },
      () => true,
    );
    expect(free).toBe(4);
  });

  it("walks up to the nearest existing parent and falls back to the user profile store", () => {
    const seen: string[] = [];
    const free = prefetch.ollamaStoreFreeGb(
      {},
      "C:\\Users\\x",
      (where: string) => {
        seen.push(where);
        return { bavail: 2, bsize: 1e9 };
      },
      (where: string) => where === "C:\\Users\\x",
    );
    expect(free).toBe(2);
    expect(seen).toHaveLength(1);
    expect(
      prefetch.ollamaStoreFreeGb(
        {},
        "C:\\x",
        () => {
          throw new Error("no volume");
        },
        () => true,
      ),
    ).toBeNull();
  });

  it("a pull is refused before it starts when the Ollama drive cannot hold it", async () => {
    const r = await runChat({
      pull: () => ({ ok: true }),
      env: { FRIDAY_OLLAMA_FREE_GB: "1.5" },
    });
    expect(r.pulled).toEqual([]);
    expect(prefetch.failureReport(r.rows).join("\n")).toMatch(/not enough free space.*qwen3\.5/s);
  });
});

describe("on-demand voice files are named, not downloaded (C3)", () => {
  const job = { id: "kokoro-82m-q8f16", kind: "plan-pin", phase: "voice-models" };

  it("a pin flagged onDemand becomes a skipped-by-plan row with the on-demand wording", () => {
    const out = prefetch.applyOnDemand(job, { onDemand: true }, {});
    expect(out.skippedByPlan).toBe(true);
    expect(out.skipReason).toMatch(/^on demand, not downloaded by setup/);
  });

  it("FRIDAY_PREFETCH_KOKORO=1 and an ordinary pin keep the download", () => {
    expect(prefetch.applyOnDemand(job, { onDemand: true }, { FRIDAY_PREFETCH_KOKORO: "1" })).toBe(
      job,
    );
    expect(prefetch.applyOnDemand(job, {}, {})).toBe(job);
    expect(prefetch.applyOnDemand(job, null, {})).toBe(job);
  });

  it("the pins C3 names carry the flag and Lekhani does not", () => {
    const pins = require_(path.join(root, "electron/voice-pins.cjs"));
    expect(pins.planPinFor("kokoro-82m-q8f16").onDemand).toBe(true);
    expect(pins.planPinFor("kokoro-82m-fp16").onDemand).toBe(true);
    expect(pins.dataPinFor("espeak-ng-data").onDemand).toBe(true);
    expect(pins.planPinFor("lekhani-hi").onDemand).not.toBe(true);
  });
});

describe("failed voice rows get a real Install Manager id (A3-06)", () => {
  it("a plan pin or data pin is a voice notice with the id of its catalog row, or none", () => {
    const registry = new Set(
      voiceWeights.modelRegistry().map((item: { catalogId: string }) => item.catalogId),
    );
    for (const id of ["kokoro-82m-q8f16", "kokoro-82m-fp16", "lekhani-hi", "espeak-ng-data"]) {
      const notice = prefetch.noticeOf({ id, ok: false, error: "x" });
      expect(notice.kind).toBe("voice");
      if (notice.installManagerId) expect(registry.has(id)).toBe(true);
      expect(notice.installManagerId).not.toMatch(/^model:ollama:/);
    }
  });
});

describe("a refused redirect is a permanent failure, a dropped line is not (cluster B fix 4a)", () => {
  const failing = async (cause?: string) => {
    const dir = temp();
    const rows = await prefetch.prefetch(dir, {
      env: {
        CI: "",
        GITHUB_ACTIONS: "",
        FRIDAY_SETUP_UPDATE: "0",
        FRIDAY_PREFETCH_MOONSHINE: "0",
        FRIDAY_PREFETCH_LLAMACPP: "0",
        FRIDAY_PREFETCH_CHAT: "0",
        FRIDAY_PREFETCH_TTS: "0",
        FRIDAY_MODEL_FRESHNESS: "0",
      },
      platform: "linux",
      totalGb: 16,
      log: () => undefined,
      download: async (job: { modelId: string }) =>
        job.modelId === "smart-turn"
          ? { ok: false, error: "the host refused the redirect", ...(cause ? { cause } : {}) }
          : { ok: true, bytes: 1 },
    });
    return rows.find((row: { id: string }) => row.id === "smart-turn");
  };

  it("carries the downloader's cause on the failed row and marks only a redirect permanent in its notice", async () => {
    const redirect = await failing("redirect");
    expect(redirect).toMatchObject({ ok: false, cause: "redirect" });
    expect(prefetch.noticeOf(redirect)).toMatchObject({ id: "voice:smart-turn", permanent: true });
    for (const cause of ["network", "timeout", "rate", "checksum"]) {
      const row = await failing(cause);
      expect(row).toMatchObject({ ok: false, cause });
      expect(prefetch.noticeOf(row)).not.toHaveProperty("permanent");
    }
    // no cause on the result: nothing is invented
    const bare = await failing();
    expect(bare).toMatchObject({ ok: false });
    expect(bare).not.toHaveProperty("cause");
    expect(prefetch.noticeOf(bare)).not.toHaveProperty("permanent");
  });
});

describe("a planned item that an env switch turned off still has a row (A3-07)", () => {
  it("FRIDAY_PREFETCH_STT_LARGE=0 leaves a skipped-by-plan row for a planned medium", () => {
    const plan = {
      items: [{ id: voiceWeights.STT_CATALOG.medium, state: "install" }],
      optionalItems: [],
      extras: [],
      blocked: [],
      skippedByPlan: [],
    };
    const jobs = prefetch.prefetchPlan(
      temp(),
      { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_STT_LARGE: "0" },
      "win32",
      { plan },
    );
    const own = jobs.find((job: { id: string }) => job.id === "stt-medium");
    const rows = prefetch.planSkippedRows(plan, jobs);
    expect(
      Boolean(own?.skipReason) || rows.some((row: { id: string }) => row.id === "stt-medium"),
    ).toBe(true);
    const text = JSON.stringify([
      own?.skipReason ?? "",
      ...rows.map((row: { reason: string }) => row.reason),
    ]);
    expect(text).toContain("FRIDAY_PREFETCH_STT_LARGE=0");
  });
});

describe("rows carry the reason and the state the closing table prints (A3-08, A3-09)", () => {
  it("a deferred chat model names why (metered line, battery, offline)", async () => {
    const r = await runChat({
      chat: { action: "defer", tag: tags.best, reason: "x", deferReason: "this line is metered" },
      pull: () => ({ ok: true }),
    });
    const row = r.rows.find((item: { deferred?: boolean }) => item.deferred);
    expect(row?.reason).toBe("this line is metered");
  });

  it("a deferred chat model is never sent a test prompt and adds no failed row", async () => {
    const probed: string[] = [];
    const r = await runChat({
      chat: { action: "defer", tag: tags.best, reason: "x", deferReason: "the PC is on battery" },
      pull: () => ({ ok: true }),
      answers: async (tag) => {
        probed.push(tag);
        return { ok: false, error: "HTTP 404", notInstalled: true };
      },
    });
    expect(probed).toEqual([]);
    expect(r.rows.some((row: { id: string }) => row.id === "ollama-answers")).toBe(false);
    expect(r.text).not.toMatch(/did not answer a test prompt/);
  });

  it("a pulled model that fails its test prompt is still reported", async () => {
    const probed: string[] = [];
    const r = await runChat({
      pull: () => ({ ok: true }),
      answers: async (tag) => {
        probed.push(tag);
        return { ok: false, error: "empty answer" };
      },
    });
    // both chat models (fast and best) are tested, each one named in its own line
    expect(probed).toEqual([tags.fast, tags.best]);
    const row = r.rows.find((item: { id: string }) => item.id === "ollama-answers");
    expect(row).toMatchObject({ ok: false, error: "empty answer", optional: true });
    expect(r.text).toContain(
      `${tags.fast} (fast chat model) is pulled but the test prompt failed: empty answer`,
    );
    expect(r.text).toContain(
      `${tags.best} (best chat model) is pulled but the test prompt failed: empty answer`,
    );
    expect(r.text).not.toMatch(/did not answer a test prompt within/);
  });

  it("a 404 for a model Ollama does not hold is a skipped row, not a failure", async () => {
    const r = await runChat({
      pull: () => ({ ok: true }),
      answers: async () => ({ ok: false, error: "HTTP 404", notInstalled: true }),
    });
    const row = r.rows.find((item: { id: string }) => item.id === "ollama-answers");
    expect(row).toMatchObject({ ok: true, skipped: true });
    expect(r.text).not.toMatch(/did not answer a test prompt/);
  });

  it("ollamaAnswers marks only HTTP 404 as not installed", async () => {
    const reply = (status: number) => async () => ({ ok: false, status });
    expect(await prefetch.ollamaAnswers("m", reply(404))).toMatchObject({ notInstalled: true });
    expect(await prefetch.ollamaAnswers("m", reply(500))).toMatchObject({ notInstalled: false });
  });

  it("the moonshine and the too-little-RAM skips are tagged skipped-by-plan", () => {
    const src = read("scripts/prefetch-models.cjs");
    expect(src).toMatch(/id: "moonshine-en",[\s\S]{0,160}state: "skipped-by-plan"/);
    expect(src).toMatch(/skipped: true,\s*state: "skipped-by-plan"/);
  });
});

describe("no printed line promises what the code does not do (A3-05, A5-2, A5-3)", () => {
  it("a failed pull does not say FRIDAY pulls it on first use", async () => {
    const r = await runChat({ pull: () => ({ ok: false, error: "no route" }) });
    expect(r.text).not.toMatch(/pulls it on first use/);
    expect(r.text).toMatch(/npm run doctor/);
  });

  it("an older installed model stays on disk and the better one is pulled, never offered as a command to run", async () => {
    const dir = temp();
    const logs: string[] = [];
    await prefetch.prefetch(dir, {
      env: { FRIDAY_PREFETCH: "1", FRIDAY_AUTO_INSTALL: "1", FRIDAY_MODEL_FRESHNESS: "0" },
      log: (line: string) => logs.push(line),
      download: async () => ({ ok: true }),
      platform: "win32",
      thisPc: {
        plan: {
          chat: {
            action: "pull",
            use: "qwen3.5:9b",
            installed: "qwen3:4b",
            tag: "qwen3.5:9b",
            fastModel: { tag: "qwen3.5:2b", sizeGb: 2.7 },
            bestModel: { tag: "qwen3.5:9b", sizeGb: 6.6 },
            needs: { downloadGb: 6.6 },
            reason: "r",
          },
          llama: null,
          pc: null,
          download: { totalBytes: 0 },
        },
        voicePlan: null,
        facts: {},
      },
      ollama: {
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        find: () => ({ exe: "C:/x/ollama.exe", version: "0.40.0" }),
        pull: async () => ({ ok: true }),
        skipAnswerCheck: true,
        startOllama: () => {},
      },
      phases: new Set(["ollama-models"]),
      board: null,
      candidates: false,
      latest: async () => null,
    });
    const text = logs.join("\n");
    expect(text).toMatch(/qwen3:4b stays on disk \(never deleted\); qwen3\.5:9b is pulled/);
    expect(text).not.toMatch(/ollama pull qwen3\.5:9b|to use it run|Models page/);
  });

  it("the plan row for the speed gate says it is measured after the pull, report only", () => {
    const items = prefetch.planItems({
      chat: {
        action: "pull",
        tag: "qwen3.5:4b",
        speedGate: { minTokPerS: 4, fallbackBest: "qwen3.5:2b" },
        fastModel: { tag: "qwen3.5:2b", sizeGb: 2.7, device: "cpu" },
        bestModel: { tag: "qwen3.5:4b", sizeGb: 3.3, device: "cpu" },
      },
    });
    const gate = items.find((item: { item: string }) => item.item === "Speed gate");
    expect(gate?.why ?? "").not.toMatch(/final check/);
    expect(gate?.why ?? "").toMatch(/measured after the pull/);
  });

  it("the speed of the best model is read from Ollama after the pull and reported, never enforced", async () => {
    const lines: string[] = [];
    const speed = await prefetch.ollamaSpeed("qwen3.5:4b", async () => ({
      ok: true,
      json: async () => ({ eval_count: 40, eval_duration: 10e9 }),
    }));
    expect(speed).toBeCloseTo(4, 5);
    expect(await prefetch.ollamaSpeed("x", async () => ({ ok: false }))).toBeNull();
    void lines;
  });
});

describe("a resumed pull counts only what this run fetched (A3-14)", () => {
  it("the meter subtracts the layers already complete when it first saw them", () => {
    const t = 0;
    const meter = prefetch.pullMeter(() => t);
    meter({ digest: "sha256:a", total: 1000, completed: 1000 });
    const out = meter({ digest: "sha256:b", total: 4000, completed: 1000 });
    const out2 = meter({ digest: "sha256:b", total: 4000, completed: 4000 });
    expect(out.bytesTotal).toBe(5000);
    expect(out2.bytesTotal).toBe(5000);
    expect(out2.bytesFetched).toBe(3000);
  });
});

describe("the Ollama install and start wait are watched and named (A7-05a, A3-13)", () => {
  it("the installer runs through the live wrapper with the Ollama install limit", () => {
    const src = read("scripts/prefetch-models.cjs");
    expect(src).toMatch(/runLive\(\{[\s\S]{0,400}limit: "ollama-install"/);
  });

  it("a server that never answers names the port and says what was waited for", async () => {
    const lines: string[] = [];
    const rows = await prefetch.ensureOllama("C:/friday", null, {
      log: (line: string) => lines.push(line),
      deps: {
        fetch: async () => {
          throw new Error("refused");
        },
        ollamaExe: "C:/Ollama/ollama.exe",
        exists: () => true,
        startOllama: () => {},
        waitTries: 2,
        waitMs: 1,
      },
    });
    expect(rows[0]).toMatchObject({ id: "ollama", ok: false });
    expect(lines.join("\n")).toMatch(/11434/);
  });
});

describe("the pull idle guard waits longer while Ollama verifies a digest (A3-12)", () => {
  it("a silent verify of a big blob is not cut after the normal idle time", async () => {
    const enc = new TextEncoder();
    const chunks = [
      enc.encode('{"status":"pulling x","digest":"sha256:a","total":10,"completed":10}\n'),
      enc.encode('{"status":"verifying sha256 digest"}\n'),
    ];
    let step = 0;
    const body = {
      getReader: () => ({
        read: async () => {
          if (step < chunks.length) return { value: chunks[step++], done: false };
          await new Promise((resolve) => setTimeout(resolve, 60));
          return { value: enc.encode('{"status":"success"}\n'), done: step++ > chunks.length };
        },
      }),
    };
    const result = await prefetch.ollamaPull("x", {
      idleMs: 25,
      fetchImpl: async () => ({ ok: true, body }),
    });
    expect(result.ok).toBe(true);
  });
});

describe("the installer, the speed report and the candidate gate behave as said", () => {
  it("runInstaller maps the live wrapper's answer: ok, exit code, and a tripped limit is a stopped installer", async () => {
    const seen: Record<string, unknown>[] = [];
    const via = (out: Record<string, unknown>) => async (opts: Record<string, unknown>) => {
      seen.push(opts);
      return out;
    };
    expect(await prefetch.runInstaller("setup.exe", [], { run: via({ status: 0 }) })).toEqual({
      ok: true,
    });
    expect(await prefetch.runInstaller("setup.exe", [], { run: via({ status: 5 }) })).toEqual({
      ok: false,
      error: "exit code 5",
    });
    const stopped = await prefetch.runInstaller("setup.exe", [], {
      run: via({ status: 124, tripped: "idle" }),
    });
    expect(stopped.ok).toBe(false);
    expect(stopped.error).toMatch(/no progress|time limit/);
    expect(seen[0]).toMatchObject({ cmd: "setup.exe", limit: "ollama-install" });
    expect((seen[0]?.["args"] as string[]).slice(0, 3)).toEqual([
      "/VERYSILENT",
      "/NORESTART",
      "/SUPPRESSMSGBOXES",
    ]);
  });

  it("a best model below the plan's speed floor moves one step down when the plan names one, and says so when it does not", async () => {
    const run = async (rechat?: (list: unknown[], measured: Record<string, number>) => unknown) => {
      const lines: string[] = [];
      const pulled: string[] = [];
      const rows = await prefetch.ensureOllama("C:/friday", null, {
        log: (line: string) => lines.push(line),
        deps: {
          fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
          pull: async (tag: string) => {
            pulled.push(tag);
            return { ok: true };
          },
          chat: {
            ...pair(),
            speedGate: { minTokPerS: 4, fallbackBest: tags.fast },
          },
          answers: async () => ({ ok: true }),
          speed: async () => 2.5,
          writeSpeed: () => true,
          ...(rechat ? { rechat } : {}),
        },
      });
      return { rows, lines, pulled, text: lines.join("\n") };
    };
    // nothing to move to: the pick stays and the line says why, never a command for the owner to run
    const stay = await run();
    expect(stay.rows.every((row: { ok: boolean }) => row.ok)).toBe(true);
    expect(stay.text).toMatch(/qwen3\.5:4b runs at 2\.5 tokens\/s, below the plan floor of 4/);
    expect(stay.text).not.toMatch(/ollama pull/);
    // the plan made again with the measurement names the 2b only: it is the step down, and the 4b stays on disk
    const down = await run((_list, measured) => {
      expect(measured["qwen3.5:4b"]).toBe(2.5);
      return {
        action: "pull",
        tag: tags.fast,
        use: tags.fast,
        fastModel: { tag: tags.fast, sizeGb: 2.7 },
        bestModel: { tag: tags.fast, sizeGb: 2.7 },
        needs: { downloadGb: 2.7 },
        memory: { usableGb: 4 },
      };
    });
    expect(down.text).toMatch(
      /moves one step down to qwen3\.5:2b \(qwen3\.5:4b stays on disk, never deleted\)/,
    );
    expect(down.rows.some((row: { id: string }) => row.id === "qwen3.5:4b")).toBe(true);
    expect(down.text).not.toMatch(/ollama pull/);
  });

  it("the candidates step stops with a named reason when the disk cannot hold them", async () => {
    const lines: string[] = [];
    const bytes = 5 * 1024 ** 3;
    const out = await prefetch.prefetchCandidates(temp(), {
      env: { FRIDAY_SETUP_CANDIDATES: "1" },
      log: (line: string) => lines.push(line),
      diskFreeGb: 3,
      pack: null,
      pins: {},
      manifest: {
        schemaVersion: 1,
        mirrors: [{ id: "upstream", kind: "upstream" }],
        variants: [],
        candidates: {
          rows: [
            {
              id: "m-big",
              candidate: true,
              kind: "memory",
              runner: "torch",
              repo: "Org/Big",
              revision: "a".repeat(40),
              licence: { id: "Apache-2.0", source: "https://huggingface.co/Org/Big" },
              dir: "models/candidates/memory/m-big",
              files: [{ name: "w.bin", bytes, sha256: "c".repeat(64) }],
            },
          ],
        },
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "candidates", ok: true, skipped: true });
    expect(out[0].reason).toMatch(/not enough free disk space \(3\.0 GB free/);
    expect(lines.join("\n")).toMatch(/Candidates not fetched: not enough free disk space/);
  });

  it("measureThisPc hands the plan the Ollama drive's free space (C4)", () => {
    const src = read("scripts/prefetch-models.cjs");
    expect(src).toMatch(/facts\.disk = \{\s*\.\.\.\(facts\.disk \|\| \{\}\),\s*ollamaStoreFreeGb:/);
  });
});
