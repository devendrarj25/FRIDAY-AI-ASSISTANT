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

const look = async (...paths: string[]) => importer.inspectImport(paths);
const first = async (...paths: string[]) => (await look(...paths)).items[0];

describe("looking at an own model before anything is copied", () => {
  it("names the kind and the program from the file's own facts", async () => {
    const chat = await first(gguf("own-Q4_K_M.gguf"));
    expect(chat).toMatchObject({ format: "GGUF", kind: "chat", quant: "Q4_K_M", runsCode: false });
    expect(chat.runners.map((r: { id: string }) => r.id)).toEqual(["ollama", "llamacpp"]);
    expect((await first(gguf("e.gguf", { "general.architecture": "nomic-bert" }))).kind).toBe(
      "embedding",
    );
    const rank = await first(
      gguf("r.gguf", { "general.architecture": "bert", "bert.pooling_type": 4 }),
    );
    expect(rank).toMatchObject({ kind: "rerank", runners: [] });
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
    put("fw/model.bin", "weights");
    put("fw/vocabulary.json");
    put("fw/config.json", { lang_ids: [1] });
    expect(await first(path.join(dir, "fw"))).toMatchObject({
      format: "CTranslate2",
      kind: "ear",
      runners: [],
      runsCode: false,
    });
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

  it("tests an embedding model as one, and starts llama.cpp when the owner picked it", async () => {
    const kinds: string[] = [];
    const deps = {
      root,
      register: async () => ({ ok: true }),
      verify: async (_tag: string, kind: string) => {
        kinds.push(kind);
        return { ok: true };
      },
      llama: {
        installed: () => true,
        start: async (file: string) => ({ ok: existsSync(file) }),
        verify: async () => ({ ok: true }),
      },
    };
    await importer.importModel(
      { path: gguf("mem.gguf", { "general.architecture": "bert" }) },
      deps,
    );
    expect(kinds).toEqual(["embedding"]);
    const own = gguf("own.gguf");
    expect(await importer.importModel({ path: own, runner: "llamacpp" }, deps)).toMatchObject({
      state: "ready",
      engine: "llamacpp",
    });
    // A runner the table does not give this model is not used.
    expect(await importer.importModel({ path: own, runner: "comfyui" }, deps)).toMatchObject({
      engine: "ollama",
    });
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
