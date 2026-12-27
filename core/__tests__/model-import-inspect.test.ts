/**
 * Adding an own model: what the file is, which program runs it, a whole copy, and a clean removal. Small files made
 * here; no engine, no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const importer = require_("../../electron/model-import.cjs");
const chatFiles = require_("../../electron/chat-files.cjs");
const hf = require_("../../electron/hf-runner.cjs");
const table = require_("../../config/model-runners.json");

let dir = "";
let root = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "friday-own-"));
  root = mkdtempSync(path.join(tmpdir(), "friday-root-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);

/** A GGUF v3 header with string and number facts, then some bytes. */
function gguf(file: string, kv: Record<string, string | number> = {}, fill = 1) {
  const facts: Record<string, string | number> = { "general.architecture": "qwen3", ...kv };
  const rows = Object.entries(facts).map(([key, value]) =>
    typeof value === "string"
      ? Buffer.concat([str(key), u32(8), str(value)])
      : Buffer.concat([str(key), u32(4), u32(value)]),
  );
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(
    target,
    Buffer.concat([
      Buffer.from("GGUF"),
      u32(3),
      u64(0),
      u64(rows.length),
      ...rows,
      Buffer.alloc(2048, fill),
    ]),
  );
  return target;
}

function safetensors(file: string, names: string[] = ["model.embed_tokens.weight"]) {
  const head = Buffer.from(
    JSON.stringify(
      Object.fromEntries(names.map((n) => [n, { dtype: "F16", shape: [1], data_offsets: [0, 2] }])),
    ),
  );
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, Buffer.concat([u64(head.length), head, Buffer.alloc(64, 7)]));
  return target;
}

const put = (file: string, text: unknown = "{}") => {
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, typeof text === "string" ? text : JSON.stringify(text));
  return target;
};

function transformers(folder: string, config: unknown = { architectures: ["LlamaForCausalLM"] }) {
  put(`${folder}/config.json`, config);
  put(`${folder}/tokenizer.json`);
  put(`${folder}/tokenizer_config.json`);
  put(`${folder}/chat_template.jinja`, "{{ messages }}");
  put(`${folder}/modeling_own.py`, "print('never')");
  put(`${folder}/.cache/notes.txt`, "x");
  safetensors(`${folder}/model.safetensors`);
  return path.join(dir, folder);
}

/** A CTranslate2 folder: the file begins with a version and the name of what it holds. */
function whisperFolder(folder: string, spec = "WhisperSpec") {
  const name = Buffer.from(`${spec}\0`);
  const size = Buffer.alloc(2);
  size.writeUInt16LE(name.length);
  put(`${folder}/config.json`, { lang_ids: [1] });
  put(`${folder}/vocabulary.json`);
  put(`${folder}/tokenizer.json`);
  writeFileSync(
    path.join(dir, folder, "model.bin"),
    Buffer.concat([u32(6), size, name, Buffer.alloc(64, 1)]),
  );
  return path.join(dir, folder);
}

const look = async (...paths: string[]) => importer.inspectImport(paths);
const first = async (...paths: string[]) => (await look(...paths)).items[0];

describe("looking at an own model before anything is copied", () => {
  it("names the kind and the program from the file's own facts", async () => {
    const chat = await first(gguf("own-Q4_K_M.gguf"));
    expect(chat).toMatchObject({ format: "GGUF", kind: "chat", quant: "Q4_K_M", runsCode: false });
    expect(chat.runners.map((r: { id: string }) => r.id)).toEqual(["llamacpp", "ollama"]);
    expect((await first(gguf("e.gguf", { "general.architecture": "nomic-bert" }))).kind).toBe(
      "embedding",
    );
    const rank = await first(
      gguf("r.gguf", { "general.architecture": "bert", "bert.pooling_type": 4 }),
    );
    expect(rank.kind).toBe("rerank");
    expect(rank.runners.map((r: { id: string }) => r.id)).toEqual(["llamacpp"]);
    expect((await first(gguf("f.gguf", { "general.architecture": "flux" }))).runners[0].id).toBe(
      "comfyui",
    );
    expect((await first(gguf("l.gguf", { "general.type": "adapter" }))).stores).toBe(false);
  });

  it("reads a Transformers, a Whisper, an embedding and an image folder", async () => {
    const kinds = async (folder: string, config: unknown) =>
      (await first(transformers(folder, config))).kind;
    expect(await kinds("a", { architectures: ["LlamaForCausalLM"] })).toBe("chat");
    expect(
      await kinds("b", {
        architectures: ["Qwen2_5_VLForConditionalGeneration"],
        vision_config: {},
      }),
    ).toBe("vision");
    expect(await kinds("c", { architectures: ["WhisperForConditionalGeneration"] })).toBe("ear");
    expect(await kinds("d", { architectures: ["BertModel"] })).toBe("embedding");
    expect(await kinds("e", { architectures: ["VitsModel"] })).toBe("voice");
    put("f/model_index.json");
    safetensors("f/unet/model.safetensors");
    expect(await first(path.join(dir, "f"))).toMatchObject({ kind: "image" });
    put("g/adapter_config.json");
    safetensors("g/adapter_model.safetensors");
    expect(await first(path.join(dir, "g"))).toMatchObject({ kind: "lora", stores: false });
  });

  it("does not take a faster-whisper folder for a PyTorch chat model", async () => {
    const folder = whisperFolder("fw");
    const seen = await first(folder);
    expect(seen).toMatchObject({ format: "CTranslate2", kind: "ear", runsCode: false });
    expect(seen.runners).toMatchObject([{ id: "speech", installed: true }]);
    // The same container holds translators too: its own header says what it is, and that one is only kept.
    const other = await first(whisperFolder("nllb", "TransformerSpec"));
    expect(other).toMatchObject({ format: "CTranslate2", kind: "unknown", runners: [] });
    expect(other.reason).toContain("no runner");
  });

  it("says plainly what has no engine here: a Whisper folder of another format, a voice file", async () => {
    const hfEar = await first(
      transformers("hf-ear", { architectures: ["WhisperForConditionalGeneration"] }),
    );
    expect(hfEar.reason).toMatch(/cannot be FRIDAY's ear.*faster-whisper/);
    const voice = await first(transformers("vits", { architectures: ["VitsModel"] }));
    expect(voice.runners).toEqual([]);
    expect(voice.reason).toContain("no engine for this kind of voice file");
  });

  it("an own Whisper folder becomes an ear only when it really heard the test line", async () => {
    const source = whisperFolder("Mera Ear");
    const add = (test: (slug: string) => Promise<unknown>) =>
      importer.importModel({ path: source }, { root, speech: { test } });
    const asked: string[] = [];
    const ready = await add(async (slug) => {
      asked.push(slug);
      return { ok: true, text: "aap aa gaye" };
    });
    expect(asked).toEqual(["mera-ear"]);
    expect(ready).toMatchObject({
      state: "ready",
      engine: "speech",
      registeredAs: "imported-mera-ear",
      kind: "ear",
    });
    expect(ready.note).toContain("aap aa gaye");
    expect(existsSync(path.join(root, "models", "imported", "mera-ear", "tokenizer.json"))).toBe(
      true,
    );
    const deaf = await add(async () => ({ ok: false, error: "it heard no words" }));
    expect(deaf).toMatchObject({ ok: true, state: "not-responding" });
    expect(deaf.note).toContain("it heard no words");
  });

  it("an own Whisper folder without its tokenizer is kept and says what it lacks", async () => {
    const source = whisperFolder("half");
    rmSync(path.join(source, "tokenizer.json"));
    const result = await importer.importModel(
      { path: source },
      { root, speech: { test: async () => expect.unreachable("it cannot hear") } },
    );
    expect(result.state).toBe("stored");
    expect(result.registeredAs).toBeUndefined();
    expect(result.note).toContain("no tokenizer.json");
  });

  it("knows a Stable Diffusion checkpoint and a LoRA by their tensors, and points a lone weight file at its folder", async () => {
    const ckpt = safetensors("sd.safetensors", ["model.diffusion_model.input.weight"]);
    expect(await first(ckpt)).toMatchObject({ kind: "image" });
    expect(await first(safetensors("x.safetensors", ["blk.0.lora_A.weight"]))).toMatchObject({
      kind: "lora",
      stores: false,
    });
    const folder = transformers("whole");
    expect(await first(path.join(folder, "model.safetensors"))).toMatchObject({
      useFolder: folder,
      runners: [],
    });
  });

  it("puts a model and its projector together, and the parts of a split model", async () => {
    const pair = await look(gguf("seer-Q4_0.gguf"), gguf("mmproj-seer.gguf"));
    expect(pair.items).toHaveLength(1);
    expect(pair.items[0]).toMatchObject({ kind: "vision" });
    expect(pair.items[0].projector).toContain("mmproj");
    const parts = [1, 2].map((n) => gguf(`s/big-0000${n}-of-00002.gguf`));
    expect((await look(...parts)).items).toHaveLength(1);
    expect((await look(...parts)).items[0].parts).toBe(2);
    rmSync(parts[1]!);
    expect((await first(parts[0]!)).error).toMatch(/part 2 of 2 is missing/);
  });

  it("offers the choice when a folder holds several GGUF models", async () => {
    gguf("many/a-Q4_0.gguf");
    gguf("many/a-Q8_0.gguf");
    const item = await first(path.join(dir, "many"));
    expect(item.choices.map((c: { quant: string }) => c.quant).sort()).toEqual(["Q4_0", "Q8_0"]);
  });

  it("says a sound is a sound", async () => {
    expect(await first(put("me.wav", "RIFF"))).toMatchObject({ ok: false, sound: true });
  });

  it("decides every format and kind by the one table, and names only runners the table has", () => {
    for (const rule of table.rules) {
      for (const id of [rule.runner, ...(rule.alternatives ?? [])].filter(Boolean))
        expect(Object.keys(table.runners)).toContain(id);
      if (!rule.runner) expect(String(rule.reason).length).toBeGreaterThan(20);
    }
    for (const format of ["GGUF", "Safetensors", "PyTorch", "ONNX", "CTranslate2"])
      for (const kind of Object.keys(table.kinds))
        for (const container of ["file", "folder"])
          expect(importer.ruleFor({ format, kind, container })).toBeTruthy();
  });
});

const serve = (over: Record<string, unknown> = {}) => ({
  repoId: hf.importedRepoId,
  register: (repo: string, folder: string) => hf.registerSnapshot(root, repo, folder),
  installed: () => true,
  ensure: async () => true,
  verify: async () => ({ ok: true }),
  ...over,
});

describe("adding an own model", () => {
  it("brings a Transformers folder over whole, so the real runner takes it", async () => {
    const source = transformers("My Tune");
    const result = await importer.importModel({ path: source }, { root, serve: serve() });
    expect(result).toMatchObject({
      state: "ready",
      registeredAs: "friday/my-tune",
      sourcePath: source,
    });
    const placed = readdirSync(result.path).sort();
    expect(placed).toEqual(
      expect.arrayContaining([
        "chat_template.jinja",
        "config.json",
        "model.safetensors",
        "tokenizer.json",
        "tokenizer_config.json",
      ]),
    );
    // Code and hidden folders never come along.
    expect(placed).not.toContain("modeling_own.py");
    expect(placed).not.toContain(".cache");
    expect(readdirSync(path.join(root, "models", "imported"))).toEqual(["my-tune"]);
  });

  it("asks for the folder again when an older import dropped the configuration", async () => {
    const stripped = path.join(root, "models", "imported", "old");
    mkdirSync(stripped, { recursive: true });
    writeFileSync(path.join(stripped, "model.safetensors"), "weights");
    const result = await importer.importModel({ path: stripped }, { root, serve: serve() });
    expect(result).toMatchObject({ ok: false, state: "failed" });
    expect(result.error).toMatch(/Choose the original folder again/);
  });

  it("registers a vision model with its projector, and a split one with all its parts", async () => {
    gguf("eye/a-Q4.gguf");
    gguf("eye/mmproj-a.gguf");
    const calls: Record<string, unknown>[] = [];
    const deps = {
      root,
      register: async (_tag: string, file: string, extra: Record<string, unknown>) => {
        calls.push({ file, ...extra });
        return { ok: true };
      },
      verify: async () => ({ ok: true }),
    };
    const seen = await importer.importModel({ path: path.join(dir, "eye") }, deps);
    expect(seen).toMatchObject({ state: "ready", kind: "vision" });
    expect(String(calls[0]!["file"])).toMatch(/a-Q4\.gguf$/);
    expect(String(calls[0]!["mmproj"])).toMatch(/imported.*mmproj-a\.gguf$/);
    [1, 2].forEach((n) => gguf(`big/m-0000${n}-of-00002.gguf`));
    await importer.importModel({ path: path.join(dir, "big") }, deps);
    expect(calls[1]!["shards"]).toHaveLength(2);
    // llama.cpp reads all of them where they lie: the record beside the files names every part.
    const llama = {
      installed: () => true,
      record: async (tag: string, at: string, record: Record<string, unknown>) =>
        Boolean(chatFiles.writeRecord(root, tag, record, { dir: at })),
      test: async () => ({ ok: true }),
    };
    for (const name of ["eye", "big"])
      await importer.importModel({ path: path.join(dir, name) }, { ...deps, llama });
    const at = { root, env: {}, homeDir: root };
    expect(chatFiles.find("imported-eye", at).mmproj).toMatch(/mmproj-a\.gguf$/);
    expect(chatFiles.find("imported-big", at).shards).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it("imports the file the owner chose out of a folder", async () => {
    gguf("many/a-Q4_0.gguf");
    const choice = gguf("many/a-Q8_0.gguf", {}, 2);
    let file = "";
    await importer.importModel(
      { path: path.join(dir, "many"), choice },
      {
        root,
        register: async (_tag: string, f: string) => {
          file = f;
          return { ok: true };
        },
      },
    );
    expect(file).toMatch(/a-Q8_0\.gguf$/);
  });

  it("gives a GGUF to llama.cpp where it lies, tests it as its kind, and to Ollama when that fails or he picked it", async () => {
    const kinds: string[] = [];
    const seen: Array<[string, string]> = [];
    let loads = true;
    const deps = {
      root,
      register: async () => ({ ok: true }),
      verify: async (_tag: string, kind: string) => {
        kinds.push(kind);
        return { ok: true };
      },
      llama: {
        installed: () => true,
        record: async (tag: string, at: string, record: Record<string, unknown>) =>
          Boolean(chatFiles.writeRecord(root, tag, record, { dir: at })),
        test: async (tag: string, kind: string) => {
          seen.push([tag, kind]);
          return loads ? { ok: true } : { ok: false, error: "unknown model architecture" };
        },
      },
    };
    await importer.importModel(
      { path: gguf("mem.gguf", { "general.architecture": "bert" }) },
      deps,
    );
    expect(seen).toEqual([["imported-mem", "embedding"]]);
    const own = gguf("own.gguf");
    expect(await importer.importModel({ path: own }, deps)).toMatchObject({
      state: "ready",
      runner: "llamacpp",
      registeredAs: "imported-own",
    });
    // Both runners name it by one tag, and the record says where its file is.
    const at = { root, env: {}, homeDir: root };
    expect(chatFiles.find("imported-own", at)).toMatchObject({ source: "friday", kind: "chat" });
    expect(kinds).toEqual([]);
    loads = false;
    const second = await importer.importModel({ path: own }, deps);
    expect(second).toMatchObject({ state: "ready", runner: "ollama", engine: "ollama" });
    expect(second.note).toContain("unknown model architecture");
    seen.length = 0;
    expect(await importer.importModel({ path: own, runner: "ollama" }, deps)).toMatchObject({
      runner: "ollama",
    });
    expect(seen).toEqual([]);
    // A runner the table does not give this model is not used.
    loads = true;
    expect(await importer.importModel({ path: own, runner: "comfyui" }, deps)).toMatchObject({
      runner: "llamacpp",
    });
  });

  it("gives an ONNX folder to the ONNX runner with its big weights, and names a reranker so the job finds it", async () => {
    put("onnx/config.json", { architectures: ["BertModel"], model_type: "bert" });
    put("onnx/onnx/model.onnx", "graph");
    put("onnx/onnx/model.onnx.data", "weights");
    const asked: string[] = [];
    const onnx = {
      ready: () => true,
      test: async (slug: string, kind: string) => {
        asked.push(`${slug}:${kind}`);
        return { ok: true };
      },
    };
    const done = await importer.importModel({ path: path.join(dir, "onnx") }, { root, onnx });
    expect(done).toMatchObject({ state: "ready", engine: "onnx", registeredAs: "imported-onnx" });
    expect(asked).toEqual(["onnx:embedding"]);
    expect(existsSync(path.join(root, "models/imported/onnx/onnx/model.onnx.data"))).toBe(true);
    const tags: string[] = [];
    const llama = {
      installed: () => true,
      record: async (tag: string) => tags.push(tag) > 0,
      test: async () => ({ ok: true }),
    };
    await importer.importModel(
      {
        path: gguf("jina-v3.gguf", {
          "general.architecture": "bert",
          "bert.pooling_type": 4,
        }),
      },
      { root, llama },
    );
    expect(tags).toEqual(["imported-reranker-jina-v3"]);
  });

  it("refuses what cannot run without copying it, and wants a yes for weights that can run code", async () => {
    const lone = put("weights.ckpt", "pickle");
    expect(await importer.importModel({ path: lone, acceptCode: true }, { root })).toMatchObject({
      ok: false,
      state: "failed",
    });
    put("pt/config.json", { architectures: ["LlamaForCausalLM"] });
    put("pt/pytorch_model.bin", "pickle");
    const request = { path: path.join(dir, "pt") };
    expect(await importer.importModel(request, { root, serve: serve() })).toMatchObject({
      ok: false,
      needsYes: "code",
    });
    expect(existsSync(path.join(root, "models"))).toBe(false);
    expect(
      (await importer.importModel({ ...request, acceptCode: true }, { root, serve: serve() }))
        .state,
    ).toBe("ready");
  });

  it("keeps two models with one name and one size apart, and the same source in its own folder", async () => {
    const deps = { root };
    const a = gguf("one/model.gguf", {}, 1);
    const b = gguf("two/model.gguf", {}, 2);
    const slugs = [];
    for (const file of [a, b, a])
      slugs.push((await importer.importModel({ path: file }, deps)).slug);
    expect(slugs).toEqual(["model", "model-2", "model"]);
    expect(
      readFileSync(path.join(root, "models/imported/model-2/model.gguf")).equals(readFileSync(b)),
    ).toBe(true);
  });

  it("gives a folder name Windows can hold, whatever the model is called", () => {
    const slugOf = importer.slugOf as (name: string) => string;
    const long = `${"a".repeat(59)}.-b`;
    for (const name of ["", ".", "..", "../..", "aux.gguf", "CON", "nul.x", "model.", long]) {
      const slug = slugOf(name);
      expect(slug, name).toMatch(/^[a-z0-9]([a-z0-9._-]*[a-z0-9_])?$/);
      expect(slug, name).not.toMatch(/^(con|aux|nul)(\.|$)/);
    }
    expect(slugOf("Qwen3-4B-Q4_K_M.gguf")).toBe("qwen3-4b-q4_k_m");
  });

  it("leaves nothing behind when the owner cancels", async () => {
    const stop = new AbortController();
    stop.abort();
    expect(
      await importer.importModel({ path: gguf("big.gguf") }, { root, signal: stop.signal }),
    ).toMatchObject({ ok: false, state: "cancelled" });
    expect(readdirSync(path.join(root, "models", "imported"))).toEqual([]);
  });
});

describe("taking an own model off FRIDAY", () => {
  const unregister = async () => ({ ok: true });

  it("unregisters it and keeps the copy unless the owner says otherwise; his own file is never touched", async () => {
    const source = gguf("mine.gguf");
    const done = await importer.importModel(
      { path: source },
      { root, register: async () => ({ ok: true }) },
    );
    const gone: string[] = [];
    const deps = {
      root,
      unregister: async (engine: string, id: string) => {
        gone.push(`${engine}:${id}`);
        return { ok: true };
      },
    };
    expect(await importer.removeImport(done, deps)).toMatchObject({ ok: true });
    expect(gone).toEqual(["ollama:imported-mine"]);
    expect(existsSync(done.path)).toBe(true);
    await importer.removeImport({ ...done, deleteCopy: true }, deps);
    expect(existsSync(done.path)).toBe(false);
    expect(existsSync(source)).toBe(true);
  });

  it("deletes only a real folder under models/imported and only imported registrations", async () => {
    const outside = put("his/keep.gguf", "x");
    mkdirSync(path.join(root, "models", "imported"), { recursive: true });
    symlinkSync(path.dirname(outside), path.join(root, "models", "imported", "link"));
    for (const target of [
      outside,
      root,
      path.join(root, "models", "imported"),
      path.join(root, "models", "imported", "link", "keep.gguf"),
      "",
    ])
      expect(
        (await importer.removeImport({ path: target, deleteCopy: true }, { root, unregister })).ok,
        target,
      ).toBe(false);
    expect(existsSync(outside)).toBe(true);
    expect(
      (await importer.removeImport({ registeredAs: "qwen3.5:4b" }, { root, unregister })).ok,
    ).toBe(false);
  });
});
