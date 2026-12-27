/**
 * The download chains of scripts/prefetch-models.cjs (one downloader): the order of a Hugging Face file chain, the
 * ways to one chat model (Ollama tag, hf.co, modelscope, the direct pinned GGUF), the files of the plan pins, and the
 * derived-ear job. No network: the downloader, Ollama and the probe are fakes.
 */
import { afterEach, describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { hasCommand } from "./helpers/environment";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));

/** The source's answer for a test model: the commit, digest and size of each file its literal pin names (no network). */
const answerFor =
  (model: { pin: { gguf: any; mmproj?: any } }) => async (_repo: string, file: string) => {
    const part = file === model.pin.gguf.file ? model.pin.gguf : model.pin.mmproj;
    return part
      ? {
          ok: true,
          version: model.pin.gguf.commit ?? "e".repeat(40),
          sha256: part.sha256,
          size: part.bytes,
          url: "",
        }
      : { ok: false, reason: "the repository has no file" };
  };

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-chain-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const familyOf = (source: unknown) => prefetch.chainFamily(source);
const SHA = "a".repeat(64);

describe("the Hugging Face file chain", () => {
  it("is Hugging Face, ModelScope, then hf-mirror, whatever order they came in", () => {
    expect(prefetch.HF_FILE_CHAIN).toEqual(["huggingface", "modelscope", "hf-mirror.com"]);
    const shuffled = [
      { url: "https://hf-mirror.com/o/r/resolve/c/f.bin", kind: "mirror", host: "hf-mirror.com" },
      { url: "https://modelscope.cn/models/o/r/resolve/master/f.bin", kind: "mirror" },
      { url: "https://huggingface.co/o/r/resolve/c/f.bin", kind: "official" },
    ];
    expect(prefetch.hfFileChain(shuffled).map(familyOf)).toEqual([
      "huggingface",
      "modelscope",
      "hf-mirror.com",
    ]);
  });

  it("hfFileSources pins the commit in the Hugging Face and mirror urls and never lists a branch there", () => {
    const list = prefetch.hfFileSources({
      repo: "o/r",
      commit: "c".repeat(40),
      file: "sub/m.gguf",
    });
    expect(list.map((source: { host: string }) => source.host)).toEqual([
      "huggingface.co",
      "modelscope.cn",
      "hf-mirror.com",
    ]);
    expect(list[0].url).toBe(`https://huggingface.co/o/r/resolve/${"c".repeat(40)}/sub/m.gguf`);
    expect(list[2].url).toBe(`https://hf-mirror.com/o/r/resolve/${"c".repeat(40)}/sub/m.gguf`);
    expect(list.map((source: { kind: string }) => source.kind)).toEqual([
      "official",
      "mirror",
      "mirror",
    ]);
    expect(
      prefetch
        .hfFileSources({ repo: "o/r", commit: "c".repeat(40), file: "m", modelscope: false })
        .map(familyOf),
    ).toEqual(["huggingface", "hf-mirror.com"]);
  });

  it("the one probe moves a host that failed to the end and a mirror three times faster to the front; nothing is dropped", () => {
    const list = prefetch.hfFileSources({ repo: "o/r", commit: "c".repeat(40), file: "m" });
    const slowOfficial = prefetch.hfFileChain(list, {
      probe: {
        hosts: {
          "huggingface.co": { ok: false },
          "modelscope.cn": { ok: true, ms: 200, bps: 1_000_000 },
          "hf-mirror.com": { ok: true, ms: 200, bps: 900_000 },
        },
      },
    });
    expect(slowOfficial.map(familyOf)).toEqual(["modelscope", "hf-mirror.com", "huggingface"]);
    const fastMirror = prefetch.hfFileChain(list, {
      probe: {
        hosts: {
          "huggingface.co": { ok: true, ms: 100, bps: 1_000_000 },
          "modelscope.cn": { ok: true, ms: 100, bps: 9_000_000 },
          "hf-mirror.com": { ok: true, ms: 100, bps: 1_000_000 },
        },
      },
    });
    expect(fastMirror.map(familyOf)).toEqual(["modelscope", "huggingface", "hf-mirror.com"]);
    expect(fastMirror).toHaveLength(3);
  });
});

describe("the ways to one chat model", () => {
  const owner = () =>
    setupPlan.chatModelFor({
      ramGb: 15.8,
      ramFreeGb: 8,
      diskFreeGb: 200,
      gpus: [
        { vendor: "nvidia", name: "NVIDIA GeForce RTX 2060", vramTotalMb: 6144, computeCap: 7.5 },
      ],
      gpuVendor: "nvidia",
      gpuName: "NVIDIA GeForce RTX 2060",
      vramGb: 6,
      cudaReady: true,
      network: { online: true, metered: false },
      power: { batteryPresent: false, onAc: true },
    });

  it("the plan's pins reach the pulls: fast and best carry their pin, there is no voice twin", () => {
    const pulls = prefetch.chatPullPlan({ ...owner(), action: "pull" });
    expect(pulls.length).toBeGreaterThanOrEqual(1);
    for (const model of pulls) {
      expect(model.voiceChat).toBeUndefined();
      expect(model.pin?.gguf?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("goes Ollama tag, hf.co, modelscope, then the direct GGUF last, even when the probe says otherwise", () => {
    const pin = {
      ollamaTag: "m:1",
      sources: [
        { kind: "ollama-registry", ref: "m:1" },
        { kind: "ollama-hf", ref: "hf.co/o/r:Q4" },
        { kind: "ollama-modelscope", ref: "modelscope.cn/o/r:Q4" },
        { kind: "gguf", ref: "o/r" },
      ],
    };
    expect(prefetch.chatSourceOrder(pin).map((s: { kind: string }) => s.kind)).toEqual([
      "ollama-registry",
      "ollama-hf",
      "ollama-modelscope",
      "gguf",
    ]);
    const probe = {
      hosts: {
        "registry.ollama.ai": { ok: false },
        "huggingface.co": { ok: true, ms: 100, bps: 1000 },
        "modelscope.cn": { ok: true, ms: 100, bps: 9_000_000 },
      },
    };
    const kinds = prefetch.chatSourceOrder(pin, probe).map((s: { kind: string }) => s.kind);
    expect(kinds[kinds.length - 1]).toBe("gguf");
    expect(kinds).toHaveLength(4);
    expect(kinds.indexOf("ollama-registry")).toBeGreaterThan(kinds.indexOf("ollama-modelscope"));
    expect(prefetch.chatSourceOrder(null)).toEqual([{ kind: "ollama-registry", ref: "" }]);
  });

  it("a registry that fails is followed by hf.co, named under the tag, and said once with the next road", async () => {
    const pulled: string[] = [];
    const copied: string[] = [];
    const lines: string[] = [];
    const model = {
      tag: "qwen3.5:4b",
      pin: {
        ollamaTag: "qwen3.5:4b",
        gguf: { sha256: SHA },
        sources: [
          { kind: "ollama-registry", ref: "qwen3.5:4b" },
          { kind: "ollama-hf", ref: "hf.co/o/r:Q4" },
        ],
      },
    };
    const res = await prefetch.pullChatModel(model, {
      root: temp(),
      fetchImpl: async () => ({ ok: true }),
      log: (line: string) => lines.push(line),
      onEvent: () => {},
      onPayload: () => {},
      deps: {
        layers: () => ({ model: SHA, projector: "" }),
        pull: async (tag: string) => {
          pulled.push(tag);
          return tag === "qwen3.5:4b" ? { ok: false, error: "no route" } : { ok: true };
        },
        create: async (from: string, to: string, config: unknown) => {
          copied.push(`${from}>${to} ${JSON.stringify(config)}`);
          return { ok: true };
        },
      },
    });
    expect(res).toMatchObject({ ok: true, source: "ollama-hf" });
    expect(pulled).toEqual(["qwen3.5:4b", "hf.co/o/r:Q4"]);
    // The fallback copy is created with the official family config, so it answers like the registry copy.
    expect(copied).toEqual([
      `hf.co/o/r:Q4>qwen3.5:4b ${JSON.stringify({
        renderer: "qwen3.5",
        parser: "qwen3.5",
        parameters: { presence_penalty: 1.5, temperature: 1, top_k: 20, top_p: 0.95 },
      })}`,
    ]);
    expect(lines.filter((line) => line.includes("trying ollama-hf"))).toHaveLength(1);
  });

  it("when every road fails the first one's own words come first, then the others by name", async () => {
    const model = {
      tag: "m:1",
      pin: {
        ollamaTag: "m:1",
        sources: [
          { kind: "ollama-registry", ref: "m:1" },
          { kind: "ollama-modelscope", ref: "modelscope.cn/o/r:Q4" },
        ],
      },
    };
    const res = await prefetch.pullChatModel(model, {
      root: temp(),
      fetchImpl: async () => ({ ok: true }),
      log: () => {},
      onEvent: () => {},
      onPayload: () => {},
      deps: { pull: async () => ({ ok: false, error: "no route" }) },
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe("no route; ollama-modelscope: no route");
  });

  it("a registry that says the model needs a newer Ollama stops the chain: no mirror and no GGUF is asked first", async () => {
    const pulled: string[] = [];
    const model = {
      tag: "m:1",
      pin: {
        ollamaTag: "m:1",
        gguf: { sha256: SHA },
        sources: [
          { kind: "ollama-registry", ref: "m:1" },
          { kind: "ollama-hf", ref: "hf.co/o/r:Q4" },
        ],
      },
    };
    const ask = (extra: Record<string, unknown>) =>
      prefetch.pullChatModel(model, {
        root: temp(),
        fetchImpl: async () => ({ ok: true }),
        log: () => {},
        onEvent: () => {},
        onPayload: () => {},
        deps: {
          pull: async (tag: string) => {
            pulled.push(tag);
            return { ok: false, error: "this model requires a newer version of Ollama" };
          },
          ...extra,
        },
      });
    const stopped = await ask({ updateOllamaNow: async () => ({ ok: true }) });
    expect(stopped.ok).toBe(false);
    expect(pulled).toEqual(["m:1"]);
    expect(stopped.error).toMatch(/newer version of Ollama/);
    // With no way to update (or after the one update of the run) the other roads are still tried.
    pulled.length = 0;
    await ask({});
    expect(pulled).toContain("hf.co/o/r:Q4");
    pulled.length = 0;
    await ask({ updateOllamaNow: async () => ({ ok: true }), updatedForPull: true });
    expect(pulled).toContain("hf.co/o/r:Q4");
  });

  it("the direct GGUF road fetches the pinned file and the best model's mmproj through the one downloader, then registers it", async () => {
    const dir = temp();
    const asked: Array<{ fileName: string; sha256: string; hosts: string[] }> = [];
    const registered: string[] = [];
    const ios: Array<{ removeSource: boolean; mmproj: string }> = [];
    const family: Array<Record<string, unknown>> = [];
    const model = {
      tag: "qwen3.5:4b",
      pin: {
        ollamaTag: "qwen3.5:4b",
        gguf: {
          repo: "unsloth/Qwen3.5-4B-GGUF",
          commit: "e".repeat(40),
          file: "Qwen3.5-4B-Q4_K_M.gguf",
          bytes: 10,
          sha256: SHA,
        },
        mmproj: { file: "mmproj-F16.gguf", bytes: 5, sha256: "b".repeat(64) },
        sources: [{ kind: "gguf", ref: "unsloth/Qwen3.5-4B-GGUF" }],
      },
    };
    const res = await prefetch.pullChatModel(model, {
      root: dir,
      fetchImpl: async () => ({ ok: true }),
      log: () => {},
      onEvent: () => {},
      onPayload: () => {},
      deps: {
        resolveFile: answerFor(model),
        fetchFile: async (o: {
          fileName: string;
          sha256: string;
          bytes: number;
          destDir: string;
          sources: Array<{ host: string }>;
        }) => {
          asked.push({
            fileName: o.fileName,
            sha256: o.sha256,
            hosts: o.sources.map((source) => source.host),
          });
          mkdirSync(o.destDir, { recursive: true });
          writeFileSync(path.join(o.destDir, o.fileName), "x");
          return { ok: true, bytes: o.bytes, source: "huggingface.co" };
        },
        register: async (
          tag: string,
          file: string,
          _onEvent?: unknown,
          _signal?: unknown,
          io?: {
            removeSource?: boolean;
            mmproj?: string;
            renderer?: string;
            parser?: string;
            parameters?: unknown;
          },
        ) => {
          registered.push(`${tag}:${path.basename(file)}`);
          ios.push({
            removeSource: io?.removeSource === true,
            mmproj: io?.mmproj ? path.basename(io.mmproj) : "",
          });
          family.push({ renderer: io?.renderer, parser: io?.parser, parameters: io?.parameters });
          return { ok: true };
        },
      },
    });
    // the projector rides with the model and the loose copies are removed once Ollama lists the tag
    expect(ios).toEqual([{ removeSource: true, mmproj: "mmproj-F16.gguf" }]);
    // and the GGUF is registered with the family's official renderer, parser and sampling values
    expect(family).toEqual([
      {
        renderer: "qwen3.5",
        parser: "qwen3.5",
        parameters: { presence_penalty: 1.5, temperature: 1, top_k: 20, top_p: 0.95 },
      },
    ]);
    expect(res).toMatchObject({ ok: true, bytes: 15, source: "gguf" });
    expect(asked.map((item) => item.fileName)).toEqual([
      "Qwen3.5-4B-Q4_K_M.gguf",
      "mmproj-F16.gguf",
    ]);
    expect(asked[0]?.sha256).toBe(SHA);
    expect(asked[0]?.hosts).toEqual(["huggingface.co", "modelscope.cn", "hf-mirror.com"]);
    expect(registered).toEqual(["qwen3.5:4b:Qwen3.5-4B-Q4_K_M.gguf"]);
  });
});

describe("a mirror pull is trusted only when its layer digests are the pinned ones", () => {
  const PROJ = "b".repeat(64);
  const modelOf = (mmproj = false) => ({
    tag: "qwen3.5:4b",
    pin: {
      ollamaTag: "qwen3.5:4b",
      gguf: {
        repo: "o/r",
        commit: "e".repeat(40),
        file: "m.gguf",
        bytes: 3,
        sha256: SHA,
      },
      ...(mmproj ? { mmproj: { file: "p.gguf", bytes: 1, sha256: PROJ } } : {}),
      sources: [
        { kind: "ollama-modelscope", ref: "modelscope.cn/o/r:Q4" },
        { kind: "ollama-hf", ref: "hf.co/o/r:Q4" },
        { kind: "gguf", ref: "o/r" },
      ],
    },
  });
  const run = async (
    model: ReturnType<typeof modelOf>,
    layers: (ref: string) => { model: string; projector: string } | null,
  ) => {
    const calls: string[] = [];
    const res = await prefetch.pullChatModel(model, {
      root: temp(),
      fetchImpl: async () => ({ ok: true }),
      log: () => {},
      onEvent: () => {},
      onPayload: () => {},
      deps: {
        resolveFile: answerFor(model),
        layers,
        pull: async (ref: string) => (calls.push(`pull ${ref}`), { ok: true }),
        create: async (from: string, to: string, config: { renderer?: string }) => (
          calls.push(`create ${from}>${to} ${config?.renderer}`),
          { ok: true }
        ),
        remove: async (ref: string) => (calls.push(`delete ${ref}`), { ok: true }),
        fetchFile: async (o: { destDir: string; fileName: string }) => {
          mkdirSync(o.destDir, { recursive: true });
          writeFileSync(path.join(o.destDir, o.fileName), "x");
          return { ok: true, bytes: 3 };
        },
        register: async () => (calls.push("register"), { ok: true }),
      },
    });
    return { res, calls };
  };

  it("a different model digest deletes the pulled name, never copies it, and the next road is tried", async () => {
    const { res, calls } = await run(modelOf(), (ref) =>
      ref.startsWith("modelscope.cn")
        ? { model: "f".repeat(64), projector: "" }
        : { model: SHA, projector: "" },
    );
    expect(res).toMatchObject({ ok: true, source: "ollama-hf" });
    expect(calls).toEqual([
      "pull modelscope.cn/o/r:Q4",
      "delete modelscope.cn/o/r:Q4",
      "pull hf.co/o/r:Q4",
      "create hf.co/o/r:Q4>qwen3.5:4b qwen3.5",
    ]);
    expect(res.tried[0]).toContain("not the pinned one");
  });

  it("every mirror failing the check ends at the direct pinned GGUF road, and nothing was copied", async () => {
    const { res, calls } = await run(modelOf(), () => ({ model: "f".repeat(64), projector: "" }));
    expect(res).toMatchObject({ ok: true, source: "gguf" });
    expect(calls.filter((call) => call.startsWith("create"))).toEqual([]);
    expect(calls.filter((call) => call.startsWith("delete"))).toEqual([
      "delete modelscope.cn/o/r:Q4",
      "delete hf.co/o/r:Q4",
    ]);
    expect(calls).toContain("register");
  });

  it("the pinned digest is copied under the official tag; a different projector layer is refused", async () => {
    const good = await run(modelOf(true), () => ({ model: SHA, projector: PROJ }));
    expect(good.calls).toEqual([
      "pull modelscope.cn/o/r:Q4",
      "create modelscope.cn/o/r:Q4>qwen3.5:4b qwen3.5",
    ]);
    const bad = await run(modelOf(true), (ref) =>
      ref.startsWith("modelscope.cn")
        ? { model: SHA, projector: "c".repeat(64) }
        : { model: SHA, projector: PROJ },
    );
    expect(bad.calls[1]).toBe("delete modelscope.cn/o/r:Q4");
    expect(bad.res.source).toBe("ollama-hf");
  });

  it("an unreadable manifest, or a pin with no digest, is refused like a different digest", async () => {
    const none = await run(modelOf(), () => null);
    expect(none.res.source).toBe("gguf");
    expect(none.calls.filter((call) => call.startsWith("create"))).toEqual([]);
    expect(
      prefetch.checkPulledDigest("hf.co/o/r:Q4", { gguf: {} }, { layers: () => null }).ok,
    ).toBe(false);
  });

  it("the layers come from Ollama's manifest file, the name matched without regard to case", () => {
    const store = temp();
    const dir = path.join(store, "manifests", "hf.co", "Unsloth", "Qwen-GGUF");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "Q4_K_M"),
      JSON.stringify({
        layers: [
          {
            mediaType: "application/vnd.ollama.image.model",
            digest: `sha256:${SHA.toUpperCase()}`,
          },
          {
            mediaType: "application/vnd.ollama.image.projector",
            digest: `sha256:${"b".repeat(64)}`,
          },
        ],
      }),
    );
    expect(prefetch.ollamaLayerDigests("hf.co/unsloth/qwen-gguf:Q4_K_M", { store })).toEqual({
      model: SHA,
      projector: "b".repeat(64),
    });
    expect(prefetch.ollamaLayerDigests("hf.co/unsloth/other:Q4_K_M", { store })).toBeNull();
  });

  it("a GGUF kept on disk at the pinned size must hash to the pin, else it is removed and fetched again", async () => {
    const dir = temp();
    const content = "abc";
    const good = createHash("sha256").update(content).digest("hex");
    const model = modelOf();
    model.pin.gguf.sha256 = good;
    const place = (text: string) => {
      const folder = path.join(dir, "models", "chat", "qwen3.5--4b");
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "m.gguf"), text);
    };
    const fetched: string[] = [];
    const deps = {
      resolveFile: answerFor(model),
      fetchFile: async (o: { destDir: string; fileName: string }) => {
        fetched.push(o.fileName);
        writeFileSync(path.join(o.destDir, o.fileName), content);
        return { ok: true, bytes: 3 };
      },
      register: async () => ({ ok: true }),
    };
    const go = () =>
      prefetch.fetchChatGguf(model, {
        root: dir,
        fetchImpl: async () => ({ ok: true }),
        deps,
        log: () => {},
      });
    place(content);
    expect((await go()).ok).toBe(true);
    expect(fetched).toEqual([]);
    place("xyz");
    expect((await go()).ok).toBe(true);
    expect(fetched).toEqual(["m.gguf"]);
    expect(readFileSync(path.join(dir, "models", "chat", "qwen3.5--4b", "m.gguf"), "utf8")).toBe(
      content,
    );
  });
});

describe("the plan pins and the derived ear are jobs of the voice phases", () => {
  it("the Kokoro files are one job in voice-models, every file at its pinned sha and size, chain order per file", async () => {
    const job = prefetch.planPinJob(temp(), "kokoro-82m-q8f16", "voice-models");
    expect(job).toMatchObject({ kind: "plan-pin", phase: "voice-models", optional: true });
    const files = prefetch.planPinFiles("kokoro-82m-q8f16");
    expect(files.map((file: { name: string }) => file.name)).toEqual(
      expect.arrayContaining([
        "onnx/model_q8f16.onnx",
        "voices/hf_alpha.bin",
        "voices/hf_beta.bin",
      ]),
    );
    for (const file of files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.sources.map(familyOf)).toEqual(["huggingface", "hf-mirror.com"]);
    }
    const calls: string[] = [];
    const res = await prefetch.fetchPlanPin(job, {
      fetchFile: async (o: { fileName: string; destDir: string; bytes: number }) => {
        calls.push(`${path.basename(o.destDir)}/${o.fileName}`);
        return { ok: true, bytes: o.bytes, source: "huggingface.co" };
      },
    });
    expect(res.ok).toBe(true);
    expect(calls).toContain("onnx/model_q8f16.onnx");
    expect(calls).toContain("voices/hf_alpha.bin");
    const failed = await prefetch.fetchPlanPin(job, {
      fetchFile: async () => ({ ok: false, error: "HTTP 503" }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("HTTP 503");
  });

  it("Lekhani is a pack job; a tier plan that names a Kokoro fallback puts it in voice-models, and the real plan names none", () => {
    const tier = weights.speechTierPlan(15.8, 0, {}, {});
    // The shipped plan has no Kokoro link (no working runner), so setup plans no Kokoro file for any PC.
    const real = prefetch.prefetchPlan(temp(), { FRIDAY_PREFETCH: "1" }, "win32", {
      plan: { items: [], speechTier: tier },
    });
    expect(real.some((job: { id: string }) => /kokoro|espeak/.test(job.id))).toBe(false);
    expect(real.find((job: { id: string }) => job.id === "lekhani-hi")?.phase).toBe("voice-packs");
    // The mechanism stays for a plan that does name one.
    tier.tts.chain.splice(1, 0, { id: "kokoro-82m-fp16", role: "fallback" });
    const jobs = prefetch.prefetchPlan(temp(), { FRIDAY_PREFETCH: "1" }, "win32", {
      plan: { items: [], speechTier: tier },
    });
    const phaseOf = (id: string) => jobs.find((job: { id: string }) => job.id === id)?.phase;
    expect(phaseOf("kokoro-82m-fp16")).toBe("voice-models");
    expect(phaseOf("lekhani-hi")).toBe("voice-packs");
  });

  it("the Roman Hinglish best ear (a derived ear) is a voice-models job through the Install Manager route", () => {
    const dir = temp();
    const job = prefetch.voiceModelJob(dir, "hinglish-ear-pro");
    expect(job).toMatchObject({
      id: "hinglish-ear-pro",
      kind: "derived-ear",
      phase: "voice-models",
      optional: true,
    });
    expect(job.job.modelId).toBe("hinglish-ear-pro");
    expect(job.ready).toBe(path.join(dir, "models", "hinglish-ear-pro"));
    expect(job.failureLine({ error: "offline" })).toContain("hinglish-ear-pro");
    expect(prefetch.alreadyThere(job)).toBe(false);
    expect(weights.budgetForProbe({ ...tierProbe() }).optionalInstall).toContain(
      "hinglish-ear-pro",
    );
  });
});

describe("espeak-ng-data: the phonemiser data of the Kokoro voice is an optional pinned job of voice-models", () => {
  const pins = require_(path.join(root, "electron/voice-pins.cjs"));
  // The shipped plan names no Kokoro link; these tests give the downloader the plan it would get if one did.
  const tierPlan = (ram: number) => {
    const speechTier = weights.speechTierPlan(ram, 0, {}, {});
    const id = ram >= 15 ? "kokoro-82m-fp16" : "kokoro-82m-q8f16";
    speechTier.tts.chain.splice(1, 0, { id, role: "fallback" });
    return { items: [], speechTier };
  };
  type DataJob = {
    id: string;
    ready: string;
    skipReason?: string;
    skippedByPlan?: boolean;
    dataPin: { file: { sha256: string; sources: { host: string }[] } };
    job: { sources: Record<string, unknown>[] };
  };
  const findData = (jobs: { id: string }[]) =>
    jobs.find((job) => job.id === "espeak-ng-data") as DataJob | undefined;
  const dataJob = (jobs: { id: string }[]) => {
    const found = findData(jobs);
    if (!found) throw new Error("no espeak-ng-data job in the plan");
    return found;
  };
  const python = ["python3", "python"].find((name) => hasCommand(name));

  /** A fetcher that writes `content` as the archive, the way the downloader leaves it in `destDir`. */
  const fetcherOf =
    (content: string, calls: Record<string, unknown>[] = []) =>
    async (opts: { destDir: string; fileName: string; bytes: number }) => {
      calls.push(opts as unknown as Record<string, unknown>);
      mkdirSync(opts.destDir, { recursive: true });
      writeFileSync(path.join(opts.destDir, opts.fileName), content);
      return { ok: true, bytes: content.length, source: "github.com" };
    };

  /** The job with its pin swapped for a tiny fake archive, so the checks can run without the 7 MB asset. */
  const fakeRow = (dir: string, content: string) => {
    const row = prefetch.dataPinJob(dir, "espeak-ng-data", "kokoro-82m-q8f16");
    row.dataPin.file.sha256 = createHash("sha256").update(content).digest("hex");
    row.dataPin.file.bytes = content.length;
    return row;
  };
  const wholeFolder = (target: string) => {
    mkdirSync(target, { recursive: true });
    for (const name of pins.dataPinFor("espeak-ng-data").needs)
      writeFileSync(path.join(target, name), "x");
  };

  it("is one job in the voice-models phase of a Kokoro tier, pinned by SHA-256 and bytes, optional", () => {
    for (const [ram, kokoro] of [
      [8, "kokoro-82m-q8f16"],
      [15.8, "kokoro-82m-fp16"],
    ] as const) {
      const dir = temp();
      // The data is on demand (voice-pins.cjs onDemand): setup fetches it only with FRIDAY_PREFETCH_KOKORO=1.
      const asked = dataJob(
        prefetch.prefetchPlan(dir, { FRIDAY_PREFETCH: "1" }, "win32", { plan: tierPlan(ram) }),
      );
      expect(asked.skippedByPlan).toBe(true);
      expect(asked.skipReason).toMatch(/^on demand, not downloaded by setup/);
      const job = dataJob(
        prefetch.prefetchPlan(dir, { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_KOKORO: "1" }, "win32", {
          plan: tierPlan(ram),
        }),
      );
      expect(job).toMatchObject({ kind: "data-pin", phase: "voice-models", optional: true });
      expect(job.skipReason).toBeUndefined();
      expect(job.ready).toBe(path.join(dir, "models", kokoro, "espeak-ng-data"));
      const pin = pins.dataPinFor("espeak-ng-data");
      expect(job.dataPin.file).toMatchObject({
        name: "espeak-ng-data.tar.bz2",
        sha256: pin.files["espeak-ng-data.tar.bz2"].sha256,
        bytes: 7252012,
      });
      expect(job.dataPin.file.sources.map((source: { host: string }) => source.host)).toEqual([
        "github.com",
      ]);
      expect(job.job.sources[0]).toMatchObject({ sha256: job.dataPin.file.sha256, bytes: 7252012 });
    }
    // FRIDAY_PREFETCH_ESPEAK=0 leaves it out
    expect(
      findData(
        prefetch.prefetchPlan(
          temp(),
          { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_ESPEAK: "0" },
          "win32",
          {
            plan: tierPlan(8),
          },
        ),
      ),
    ).toBeUndefined();
    // without a speech plan there is nothing to attach the data to
    expect(
      findData(prefetch.prefetchPlan(temp(), { FRIDAY_PREFETCH: "1" }, "win32", {})),
    ).toBeUndefined();
  });

  it("is a named skip, with the reason, when the tier does not use Kokoro", () => {
    const dir = temp();
    const plan = tierPlan(8);
    plan.speechTier.tts.chain = plan.speechTier.tts.chain.map(
      (link: { id: string; role: string }) =>
        link.id.startsWith("kokoro") ? { ...link, id: "other-voice" } : link,
    );
    const job = dataJob(prefetch.prefetchPlan(dir, { FRIDAY_PREFETCH: "1" }, "win32", { plan }));
    expect(job.skipReason).toMatch(/Kokoro voice is not in this PC's speech tier/);
    expect(job).toMatchObject({ skippedByPlan: true, optional: true });
    // a skipped job is never fetched: it has no unpack target of its own to be 'there'
    expect(job.dataPin.file.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the shipped plan names no Kokoro link, so there is no phonemiser data job or row at all", () => {
    const speechTier = weights.speechTierPlan(8, 0, {}, {});
    const jobs = prefetch.prefetchPlan(temp(), { FRIDAY_PREFETCH: "1" }, "win32", {
      plan: { items: [], speechTier },
    });
    expect(findData(jobs)).toBeUndefined();
  });

  it("fetches through the one downloader, checks the SHA-256 again, unpacks, checks the folder, writes the licence note", async () => {
    const dir = temp();
    const content = "pretend this is the bz2 archive";
    const row = fakeRow(dir, content);
    const calls: Record<string, unknown>[] = [];
    const unpacked: string[][] = [];
    const out = await prefetch.fetchDataPin(row, {
      fetchFile: fetcherOf(content, calls),
      python: "python-here",
      unpack: (archive: string, parent: string, folder: string, opts: { python: string }) => {
        unpacked.push([path.basename(archive), parent, folder, opts.python]);
        wholeFolder(path.join(parent, folder));
        return { ok: true, files: 6, bytes: 6 };
      },
    });
    expect(out).toMatchObject({ ok: true, source: "github.com" });
    expect(calls[0]).toMatchObject({
      id: "espeak-ng-data",
      sha256: row.dataPin.file.sha256,
      bytes: content.length,
      fileName: "espeak-ng-data.tar.bz2",
    });
    expect(unpacked).toEqual([
      [
        "espeak-ng-data.tar.bz2",
        path.join(dir, "models", "kokoro-82m-q8f16"),
        "espeak-ng-data",
        "python-here",
      ],
    ]);
    expect(prefetch.alreadyThere(row)).toBe(true);
    const note = readFileSync(
      path.join(dir, "models", "kokoro-82m-q8f16", "ESPEAK-NG-DATA-LICENSE.txt"),
      "utf8",
    );
    expect(note).toContain("GPL-3.0-or-later");
    expect(note).toContain(row.dataPin.file.sha256);
    // the archive is not kept
    expect(existsSync(row.dataPin.stage)).toBe(false);
  });

  it("refuses an archive whose SHA-256 or size does not match the pin, and unpacks nothing", async () => {
    for (const served of ["tampered archive!!!!!!!!!!!!!!!!!!", "short"]) {
      const dir = temp();
      const row = fakeRow(dir, "pretend this is the bz2 archive");
      let unpackCalled = false;
      const out = await prefetch.fetchDataPin(row, {
        fetchFile: fetcherOf(served),
        python: "python-here",
        unpack: () => {
          unpackCalled = true;
          return { ok: true };
        },
      });
      expect(out.ok).toBe(false);
      expect(out.error).toMatch(/does not match its pinned size and SHA-256; refused/);
      expect(unpackCalled).toBe(false);
      expect(existsSync(row.ready)).toBe(false);
      expect(existsSync(row.dataPin.stage)).toBe(false);
    }
  });

  it("a failed download, a refused unpack and an unpack that leaves a partial folder are errors, not success", async () => {
    const content = "archive";
    const down = await prefetch.fetchDataPin(fakeRow(temp(), content), {
      fetchFile: async () => ({ ok: false, error: "HTTP 503" }),
    });
    expect(down).toMatchObject({ ok: false, error: "HTTP 503" });
    const refused = await prefetch.fetchDataPin(fakeRow(temp(), content), {
      fetchFile: fetcherOf(content),
      unpack: () => ({ ok: false, error: "unsafe name in archive: '../x'" }),
    });
    expect(refused).toMatchObject({ ok: false, error: "unsafe name in archive: '../x'" });
    const dir = temp();
    const row = fakeRow(dir, content);
    const partial = await prefetch.fetchDataPin(row, {
      fetchFile: fetcherOf(content),
      unpack: (_a: string, parent: string, folder: string) => {
        mkdirSync(path.join(parent, folder), { recursive: true });
        writeFileSync(path.join(parent, folder, "phontab"), "x");
        return { ok: true };
      },
    });
    expect(partial.ok).toBe(false);
    expect(partial.error).toMatch(/without its needed files/);
    expect(existsSync(row.ready)).toBe(false);
  });

  it("without a Python the unpack says so, and a folder missing one file is not 'there'", () => {
    expect(prefetch.unpackDataArchive("a", "b", "c", { python: "" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/no Python/),
    });
    const row = prefetch.dataPinJob(temp(), "espeak-ng-data", "kokoro-82m-fp16");
    expect(prefetch.alreadyThere(row)).toBe(false);
    wholeFolder(row.ready);
    expect(prefetch.alreadyThere(row)).toBe(true);
    rmSync(path.join(row.ready, "hi_dict"));
    expect(prefetch.alreadyThere(row)).toBe(false);
  });

  it.skipIf(!python)(
    "the real helper unpacks a real archive and refuses a traversal, a link and an oversize archive",
    () => {
      const work = temp();
      const make = (name: string, entries: string) => {
        const code = [
          "import io, sys, tarfile",
          "t = tarfile.open(sys.argv[1], 'w:bz2')",
          entries,
          "t.close()",
        ].join("\n");
        const target = path.join(work, name);
        const run = spawnSync(python as string, ["-I", "-c", code, target]);
        expect(run.status).toBe(0);
        return target;
      };
      const add = (n: string, data = "abc") =>
        `i = tarfile.TarInfo(${JSON.stringify(n)}); i.size = ${data.length}; t.addfile(i, io.BytesIO(${JSON.stringify(data)}.encode()))`;
      const good = make("good.tar.bz2", add("espeak-ng-data/phontab"));
      const parent = path.join(work, "out");
      const ok = prefetch.unpackDataArchive(good, parent, "espeak-ng-data", { python });
      expect(ok).toMatchObject({ ok: true, files: 1 });
      expect(readFileSync(path.join(parent, "espeak-ng-data", "phontab"), "utf8")).toBe("abc");
      const evil = make("evil.tar.bz2", add("espeak-ng-data/../../escape"));
      expect(
        prefetch.unpackDataArchive(evil, path.join(work, "o2"), "espeak-ng-data", { python }).ok,
      ).toBe(false);
      const abs = make("abs.tar.bz2", add("/tmp/escape"));
      expect(
        prefetch.unpackDataArchive(abs, path.join(work, "o3"), "espeak-ng-data", { python }).ok,
      ).toBe(false);
      const link = make(
        "link.tar.bz2",
        "i = tarfile.TarInfo('espeak-ng-data/l'); i.type = tarfile.SYMTYPE; i.linkname = '/etc/passwd'; t.addfile(i)",
      );
      expect(
        prefetch.unpackDataArchive(link, path.join(work, "o4"), "espeak-ng-data", { python }).error,
      ).toMatch(/plain file/);
      expect(existsSync(path.join(work, "escape"))).toBe(false);
      expect(existsSync(path.join(work, "o2", "espeak-ng-data"))).toBe(false);
    },
  );
});

function tierProbe() {
  return {
    totalRamGb: 15.8,
    freeRamGb: 8,
    cpuThreads: 8,
    gpu: { name: "RTX 2060", vramGb: 6, source: "test", cudaRuntimeReady: true },
  };
}

describe("the official Ollama config of a family follows a fallback copy", () => {
  const model = (tag: string) => ({
    tag,
    pin: {
      ollamaTag: tag,
      gguf: { sha256: SHA },
      sources: [{ kind: "ollama-hf", ref: "hf.co/o/r:Q4" }],
    },
  });
  const run = async (tag: string, fetchImpl: unknown) => {
    const made: string[] = [];
    const res = await prefetch.pullChatModel(model(tag), {
      root: temp(),
      fetchImpl,
      log: () => {},
      onEvent: () => {},
      onPayload: () => {},
      deps: {
        layers: () => ({ model: SHA, projector: "" }),
        pull: async () => ({ ok: true }),
        copy: async (from: string, to: string) => (made.push(`copy ${from}>${to}`), { ok: true }),
        create: async (from: string, to: string, config: Record<string, unknown>) => (
          made.push(`create ${from}>${to} ${JSON.stringify(config)}`),
          { ok: true }
        ),
      },
    });
    return { res, made };
  };

  it("a family this table does not know is copied exactly as before", async () => {
    const { res, made } = await run("m:1", async () => ({ ok: true }));
    expect(res.ok).toBe(true);
    expect(made).toEqual(["copy hf.co/o/r:Q4>m:1"]);
  });

  it("the registry's own manifest wins when it answers, and its text is checked before use", async () => {
    const blobs: Record<string, unknown> = {
      "/v2/library/qwen3.5/manifests/9b": {
        config: { digest: `sha256:${"c".repeat(64)}` },
        layers: [
          { mediaType: "application/vnd.ollama.image.params", digest: `sha256:${"d".repeat(64)}` },
        ],
      },
      [`/v2/library/qwen3.5/blobs/sha256:${"c".repeat(64)}`]: {
        renderer: "qwen3.5",
        parser: "qwen3.5-v2",
        requires: "0.31.0",
      },
      [`/v2/library/qwen3.5/blobs/sha256:${"d".repeat(64)}`]: {
        temperature: 0.7,
        top_k: 40,
        stop: ["<|im_end|>"],
        note: "not a sampling value",
      },
    };
    const fetchImpl = async (url: string) => {
      const body = blobs[new URL(url).pathname];
      return body
        ? { ok: true, status: 200, json: async () => body }
        : { ok: false, status: 404, json: async () => ({}) };
    };
    const { made } = await run("qwen3.5:9b", fetchImpl);
    expect(made).toEqual([
      `create hf.co/o/r:Q4>qwen3.5:9b ${JSON.stringify({
        renderer: "qwen3.5",
        parser: "qwen3.5-v2",
        parameters: { temperature: 0.7, top_k: 40 },
      })}`,
    ]);
    // A renderer name that is not a plain identifier is never forwarded: the pinned copy answers instead.
    blobs[`/v2/library/qwen3.5/blobs/sha256:${"c".repeat(64)}`] = {
      renderer: "x; rm",
      parser: "qwen3.5",
    };
    const bad = await run("qwen3.5:9b", fetchImpl);
    expect(bad.made[0]).toContain('"renderer":"qwen3.5"');
    expect(bad.made[0]).toContain('"presence_penalty":1.5');
  });

  it("a registry that cannot be reached falls back to the pinned family copy", async () => {
    const { made } = await run("qwen3.5:2b-q4_K_M", async () => {
      throw new Error("offline");
    });
    expect(made[0]).toContain('"renderer":"qwen3.5"');
  });
});
