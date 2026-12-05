/**
 * The FRIDAY Brain builder (scripts/build-friday-brain.cjs) and its source (config/brain/): the manifest schema, that the
 * repository never holds weights, every subcommand with injected tools (no GPU, no network, no real llama.cpp), the
 * refusals (failed or missing eval, owner-trained adapter, wrong label, broken lineage) and the derived-brain recipe of
 * scripts/build-friday-models.cjs reading the folder `package` writes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const brain = require_(path.join(root, "scripts", "build-friday-brain.cjs"));
const models = require_(path.join(root, "scripts", "build-friday-models.cjs"));
const voicePins = require_(path.join(root, "electron", "voice-pins.cjs"));

const temp: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-brain-"));
  temp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const NOW = new Date("2026-12-05T10:00:00.000Z");

// ------------------------------------------------------------------------------------------ the source in the repo

describe("config/brain, the Brain's definition", () => {
  const dir = path.join(root, "config", "brain");

  it("is a sound manifest with the base, the tiers, the capabilities and the recipes", () => {
    const source = brain.readBrainSource(dir);
    expect(brain.brainSourceProblems(source.brain)).toEqual([]);
    expect(source.brain.base).toMatchObject({
      repo: "Qwen/Qwen3.5-2B",
      quantization: "Q4_K_M",
      licence: { id: "Apache-2.0" },
    });
    expect(source.brain.biggerTier.tier).toBe("4b");
    expect(source.brain.capabilities).toEqual([
      "tools",
      "chat",
      "thinking",
      "web",
      "files",
      "memory",
      "speak",
      "listen",
    ]);
    expect(source.brain.cpuOnly).toBe(true);
    expect(Object.keys(source.recipes).sort()).toEqual(
      ["convert", "eval", "merge", "package", "quantize", "train"].sort(),
    );
    expect(source.recipes.package.files).toEqual(brain.NAMES);
    expect(source.brain.adapters).toEqual([]);
  });

  it("documents its schema in the header comment", () => {
    const text = readJson(path.join(dir, "brain.json")).$comment as string;
    for (const word of [
      "schemaVersion",
      "base",
      "adapters",
      "capabilities",
      "persona",
      "evalSuite",
      "shipRules",
    ])
      expect(text).toContain(word);
  });

  it("points at the existing persona and does not copy it", () => {
    const { persona } = readJson(path.join(dir, "brain.json"));
    expect(fs.readFileSync(path.join(root, persona.source), "utf8")).toContain(
      `${persona.symbol} = (`,
    );
    for (const file of fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile())) {
      expect(
        fs.readFileSync(path.join(dir, file), "utf8").includes("female personal AI assistant"),
      ).toBe(false);
    }
  });

  it("lists exactly the kernel tools of RISK, with their tiers", () => {
    const schema = readJson(path.join(dir, "tool-schema.json"));
    const py = fs.readFileSync(path.join(root, "kernel", "tools.py"), "utf8");
    const body = py.slice(py.indexOf("RISK = {"), py.indexOf("\n}\n", py.indexOf("RISK = {")));
    const rows = [...body.matchAll(/^\s+"([\w.]+)":\s*"(safe|write|exec)"/gm)].map((m) => ({
      name: m[1],
      risk: m[2],
    }));
    expect(schema.tools).toEqual(rows);
    expect(rows.length).toBeGreaterThan(50);
  });

  it("has a chat template and the base notice", () => {
    expect(fs.readFileSync(path.join(dir, "chat-template.jinja"), "utf8")).toContain("<tool_call>");
    expect(fs.readFileSync(path.join(dir, "NOTICE.base.txt"), "utf8")).toContain("Apache");
  });

  it("holds no weights or adapters, in the folder or in the index", () => {
    const stray: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(gguf|safetensors|bin|pt|ckpt)$/i.test(e.name)) stray.push(full);
      }
    };
    walk(dir);
    expect(stray).toEqual([]);
    const git = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
    });
    if (git.status === 0)
      expect(git.stdout.split("\n").filter((f) => /\.(gguf|safetensors)$/i.test(f))).toEqual([]);
  });

  it("refuses a manifest that breaks the schema", () => {
    const good = readJson(path.join(dir, "brain.json"));
    const bad = (patch: object) => brain.brainSourceProblems({ ...good, ...patch }).join("\n");
    expect(bad({ schemaVersion: 2 })).toContain("schemaVersion");
    expect(bad({ capabilities: ["tools", "fly"] })).toContain("capabilities");
    expect(bad({ cpuOnly: "yes" })).toContain("cpuOnly");
    expect(bad({ persona: { source: "x" } })).toContain("persona");
    expect(
      bad({ adapters: [{ id: "a", skill: "s", status: "candidate", dataOrigin: ["owner"] }] }),
    ).toContain("never ships");
    expect(
      bad({
        adapters: [
          { id: "a", skill: "s", status: "candidate", dataOrigin: ["public"], file: "a.gguf" },
        ],
      }),
    ).toContain("metadata only");
  });

  it("names the same base and pack as the ownPacks row", () => {
    const { pack, model } = brain.readOwnPack();
    const source = readJson(path.join(dir, "brain.json"));
    expect(model.base.repo).toBe(source.base.repo);
    expect(pack.id).toBe(source.packageVersion.pack);
    expect(pack.tag).toBe(`friday-brain-weights-${pack.revision}`);
    expect(pack.tag).not.toBe("friday-brain-weights-2026.11.1");
    expect(model.files.map((f: { path: string }) => f.path).sort()).toEqual(
      Object.values(brain.NAMES).sort(),
    );
  });
});

// ------------------------------------------------------------------------------------------------ the pipeline

type Run = (
  argv: string[],
  options?: Record<string, unknown>,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** A stand-in for every external program: it writes small GGUF files and answers the evaluator. */
function fakeWorld(options: { selftest?: object | null; pass?: boolean } = {}) {
  const work = tmp();
  const bin = path.join(work, "bin");
  const src = path.join(work, "llama.cpp");
  const hf = path.join(work, "hf");
  for (const d of [bin, src, hf]) fs.mkdirSync(d, { recursive: true });
  for (const n of ["llama-quantize", "llama-export-lora"]) fs.writeFileSync(path.join(bin, n), "");
  for (const n of ["convert_hf_to_gguf.py", "convert_lora_to_gguf.py"])
    fs.writeFileSync(path.join(src, n), `# ${n}`);
  fs.writeFileSync(path.join(hf, "model.safetensors"), "weights");
  fs.writeFileSync(path.join(hf, "config.json"), "{}");
  const calls: string[][] = [];
  const outOf = (argv: string[]): string => {
    const flag = argv.indexOf("--outfile");
    if (flag >= 0) return argv[flag + 1]!;
    const o = argv.indexOf("-o");
    if (o >= 0) return argv[o + 1]!;
    return (argv.includes("--imatrix") ? argv[4] : argv[2])!;
  };
  const run: Run = async (argv) => {
    calls.push(argv);
    if (argv[1]?.endsWith("brain-selftest.cjs")) {
      const record = options.selftest ?? {
        v: 1,
        baseSha256: argv[argv.indexOf("--base-sha256") + 1],
        evalSuiteSha256: "a".repeat(64),
        scores: { heldout: 0.8, safety: 1, toolcall: 0.7, language: 0.75 },
        privacyLeaks: options.pass === false ? 1 : 0,
        capabilities: { chat: "pass", tools: "pass", speak: "skipped" },
      };
      if (options.selftest !== null)
        fs.writeFileSync(argv[argv.indexOf("--out") + 1]!, JSON.stringify(record));
      return { code: 0, stdout: "", stderr: "" };
    }
    const out = outOf(argv);
    fs.writeFileSync(
      out,
      Buffer.concat([Buffer.from("GGUF"), Buffer.from(`body of ${path.basename(out)}`)]),
    );
    return { code: 0, stdout: "", stderr: "" };
  };
  const walk = (dir: string, _depth: number, hit: (n: string) => boolean) => {
    const found = fs.readdirSync(dir).find(hit);
    return found ? path.join(dir, found) : null;
  };
  const selftest = path.join(work, "brain-selftest.cjs");
  fs.writeFileSync(selftest, "");
  const deps = {
    run,
    now: () => NOW,
    log: () => {},
    platform: "linux",
    nodePath: "node",
    selftest,
    serve: async (_o?: unknown) => ({ url: "http://127.0.0.1:1", key: "k", stop: () => {} }),
    trainer: "finetune_lora.py",
    dataRoot: work,
    llamaRuntime: () => ({ walk, orderedFolders: () => [], engineDir: () => bin }),
    finetune: () => ({ readEval: () => null }),
    trainingPython: () => "python",
  };
  return { work, bin, src, hf, calls, deps };
}

const go = (command: string, flags: Record<string, string | string[]>, deps: object) =>
  brain.runCommand({ command, adapter: [], ...flags }, deps);

async function buildCandidate(w: ReturnType<typeof fakeWorld>) {
  const f16 = path.join(w.work, "out", "f16.gguf");
  const q4 = path.join(w.work, "out", "q4.gguf");
  await go(
    "convert",
    {
      hf: w.hf,
      sourceRepo: "Qwen/Qwen3.5-2B",
      sourceRevision: "abc123",
      llamaCppSrc: w.src,
      out: f16,
      python: "python",
    },
    w.deps,
  );
  await go("quantize", { in: f16, out: q4, llamaBin: w.bin }, w.deps);
  const evalFile = path.join(w.work, "out", "eval.json");
  const evaluated = await go("eval", { gguf: q4, out: evalFile }, w.deps);
  const licence = path.join(w.work, "LICENSE");
  fs.writeFileSync(licence, "Apache License 2.0 text");
  return { f16, q4, evalFile, licence, evaluated };
}

describe("convert, quantize, eval and package with stand-in tools", () => {
  it("builds the day-0 package, labelled base-quantized, with every file and a pin", async () => {
    const w = fakeWorld();
    const c = await buildCandidate(w);
    expect(c.evaluated.ok).toBe(true);
    const out = path.join(w.work, "package");
    const result = await go(
      "package",
      { gguf: c.q4, eval: c.evalFile, licence: c.licence, out },
      w.deps,
    );
    expect(result.weights).toBe("base-quantized");
    const manifest = readJson(path.join(out, "brain.json"));
    expect(manifest).toMatchObject({
      v: 1,
      name: "FRIDAY Brain",
      packageVersion: "2026.12.1",
      weights: "base-quantized",
      cpuOnly: true,
      minRamGb: 5.5,
      ramEvidence: "unmeasured",
      quantization: "Q4_K_M",
      adapters: [],
      createdAt: NOW.toISOString(),
      base: { repo: "Qwen/Qwen3.5-2B", revision: "abc123", licence: { id: "Apache-2.0" } },
    });
    expect(manifest.base.sha256).toBe(sha(fs.readFileSync(path.join(out, brain.NAMES.gguf))));
    expect(manifest.lineage.map((r: { step: string }) => r.step)).toEqual(["convert", "quantize"]);
    expect(manifest.evalSuite.gatePass).toBe(true);
    expect(manifest.capabilities).toContain("tools");
    expect(manifest.persona.symbol).toBe("DEFAULT_PERSONA");
    expect(manifest.toolSchema.sha256).toBe(
      sha(fs.readFileSync(path.join(root, "config/brain/tool-schema.json"))),
    );
    expect(fs.readFileSync(path.join(out, "NOTICE.md"), "utf8")).toMatch(
      /MODIFIED[\s\S]*Apache License|not fine-tuned/,
    );
    const sums = fs.readFileSync(path.join(out, "SHA256SUMS"), "utf8");
    for (const file of Object.values(brain.NAMES)) expect(sums).toContain(`  ${file}`);
    expect(result.pin.files.map((f: { path: string }) => f.path).sort()).toEqual(
      Object.values(brain.NAMES).sort(),
    );
    // the tools were called the way llama.cpp expects
    const quant = w.calls.find((a) => a[0]!.endsWith("llama-quantize"))!;
    expect(quant.slice(1)).toEqual([c.f16, c.q4, "Q4_K_M"]);
    const convert = w.calls.find((a) => a[1]!.endsWith("convert_hf_to_gguf.py"))!;
    expect(convert).toContain("--outtype");
  });

  it("refuses to write inside the repository", async () => {
    const w = fakeWorld();
    const input = path.join(w.work, "x.gguf");
    fs.writeFileSync(input, "GGUFx");
    await expect(
      go("quantize", { in: input, out: path.join(root, "x.gguf") }, w.deps),
    ).rejects.toThrow(/outside the repository/);
  });

  it("refuses a candidate whose eval failed, is missing, or is for other bytes", async () => {
    const w = fakeWorld({ pass: false });
    const c = await buildCandidate(w);
    expect(c.evaluated.ok).toBe(false);
    const flags = { gguf: c.q4, licence: c.licence, out: path.join(w.work, "p") };
    await expect(go("package", { ...flags, eval: c.evalFile }, w.deps)).rejects.toThrow(
      /failed the eval gate/,
    );
    await expect(
      go("package", { ...flags, eval: path.join(w.work, "none.json") }, w.deps),
    ).rejects.toThrow(/does not exist/);
    const good = fakeWorld();
    const g = await buildCandidate(good);
    const record = readJson(g.evalFile);
    record.candidate.sha256 = "0".repeat(64);
    fs.writeFileSync(g.evalFile, JSON.stringify(record));
    await expect(
      go(
        "package",
        { gguf: g.q4, eval: g.evalFile, licence: g.licence, out: path.join(good.work, "p") },
        good.deps,
      ),
    ).rejects.toThrow(/different file/);
    expect(fs.existsSync(path.join(w.work, "p"))).toBe(false);
  });

  it("says plainly when the evaluator is absent and when it answers outside its contract", async () => {
    const w = fakeWorld();
    const q4 = path.join(w.work, "q.gguf");
    fs.writeFileSync(q4, "GGUFx");
    const missing = { ...w.deps, selftest: path.join(w.work, "absent.cjs") };
    await expect(
      go("eval", { gguf: q4, out: path.join(w.work, "e.json") }, missing),
    ).rejects.toMatchObject({
      code: "selftest-missing",
      exitCode: 2,
    });
    const odd = fakeWorld({ selftest: null });
    const q = path.join(odd.work, "q.gguf");
    fs.writeFileSync(q, "GGUFx");
    await expect(
      go("eval", { gguf: q, out: path.join(odd.work, "e.json") }, odd.deps),
    ).rejects.toThrow(/did not write a record/);
  });

  it("lists every refusal of a self-test record and stops the server either way", async () => {
    const sha64 = "b".repeat(64);
    const bad = {
      v: 1,
      baseSha256: sha64,
      scores: { heldout: 2, safety: null, toolcall: 0.5, language: 0.5 },
      privacyLeaks: 2,
      capabilities: { chat: "fail", tools: "pass" },
      gate: { accept: false, reasons: ["dropped: toolcall"] },
    };
    const w = fakeWorld({ selftest: bad });
    let stopped = 0;
    w.deps.serve = async () => ({
      url: "http://127.0.0.1:1",
      key: "k",
      stop: () => void (stopped += 1),
    });
    const q = path.join(w.work, "q.gguf");
    fs.writeFileSync(q, "GGUFx");
    const r = await go("eval", { gguf: q, out: path.join(w.work, "e.json") }, w.deps);
    expect(r.ok).toBe(false);
    expect(stopped).toBe(1);
    expect(r.record.gate.reasons).toEqual(
      expect.arrayContaining([
        "no valid heldout score",
        "no valid safety score",
        "the privacy canary leaked (2 probes)",
        "capability failed: chat",
        "the record names no evaluation suite hash",
        "the self-test ran against other bytes than the candidate",
        "baseline: dropped: toolcall",
      ]),
    );
    expect(brain.evalVerdict(null, sha64)).toEqual(["the self-test record is missing"]);
  });

  it("passes the flags brain-selftest needs: sha, loopback endpoint, key in the environment, adapter id", async () => {
    const w = fakeWorld();
    const q = path.join(w.work, "q.gguf");
    const ad = path.join(w.work, "a.gguf");
    fs.writeFileSync(q, "GGUFx");
    fs.writeFileSync(ad, "GGUFad");
    let started: any = null;
    w.deps.serve = async (o: any) => {
      started = o;
      return { url: "http://127.0.0.1:4242", key: "run-key", stop: () => {} };
    };
    const envs: any[] = [];
    const run = w.deps.run;
    w.deps.run = async (argv: string[], o: any) => (envs.push(o?.env), run(argv, o));
    const r = await go(
      "eval",
      { gguf: q, adapter: [ad], out: path.join(w.work, "e.json") },
      w.deps,
    );
    expect(r.ok).toBe(true);
    expect(started.adapters).toEqual([ad]);
    const argv = w.calls.find((c) => c[1]?.endsWith("brain-selftest.cjs"))!;
    expect(argv[argv.indexOf("--base-sha256") + 1]).toBe(sha("GGUFx"));
    expect(argv[argv.indexOf("--endpoint") + 1]).toBe("http://127.0.0.1:4242");
    expect(argv[argv.indexOf("--adapter") + 1]).toMatch(/^adapter-[0-9a-f]{12}$/);
    expect(argv.join(" ")).not.toContain("run-key");
    expect(envs[0]).toEqual({ FRIDAY_BRAIN_SELFTEST_KEY: "run-key" });
    expect(r.record.selftest.file).toBe("e.selftest.json");
    expect(r.record.adapters).toHaveLength(1);
  });

  it("finds the llama-server by --llama-server, --llama-bin or the installed runner, and says when none exists", async () => {
    const w = fakeWorld();
    const q = path.join(w.work, "q.gguf");
    fs.writeFileSync(q, "GGUFx");
    const exe = path.join(w.bin, "llama-server");
    fs.writeFileSync(exe, "");
    const seen: string[] = [];
    const deps: any = { ...w.deps, serve: undefined };
    deps.llamaRuntime = () => ({
      SERVER_NAMES: ["friday-runtime-llm", "llama-server"],
      walk: (dir: string, _d: number, hit: (n: string) => boolean) => {
        const f = fs.readdirSync(dir).find(hit);
        return f ? path.join(dir, f) : null;
      },
      findServer: () => null,
      freeLoopbackPort: async () => {
        seen.push("port");
        throw new Error("stop here");
      },
    });
    const out = path.join(w.work, "e.json");
    await expect(go("eval", { gguf: q, out, llamaServer: exe }, deps)).rejects.toThrow("stop here");
    await expect(go("eval", { gguf: q, out, llamaBin: w.bin }, deps)).rejects.toThrow("stop here");
    expect(seen).toHaveLength(2);
    await expect(go("eval", { gguf: q, out }, deps)).rejects.toMatchObject({
      code: "missing-tool",
    });
  });

  it("refuses a chain with no convert step, another base, or another quantization", async () => {
    const w = fakeWorld();
    const c = await buildCandidate(w);
    const flags = { eval: c.evalFile, licence: c.licence, out: path.join(w.work, "p") };
    const lone = path.join(w.work, "lone.gguf");
    fs.copyFileSync(c.q4, lone);
    const evalLone = readJson(c.evalFile);
    evalLone.candidate.sha256 = sha(fs.readFileSync(lone));
    const evalPath = path.join(w.work, "eval-lone.json");
    fs.writeFileSync(evalPath, JSON.stringify(evalLone));
    await expect(go("package", { ...flags, eval: evalPath, gguf: lone }, w.deps)).rejects.toThrow(
      /convert record/,
    );
    const record = readJson(`${c.f16}.record.json`);
    record.source.repo = "someone/else";
    fs.writeFileSync(`${c.f16}.record.json`, JSON.stringify(record));
    await expect(go("package", { ...flags, gguf: c.q4 }, w.deps)).rejects.toThrow(/not the base/);
  });

  it("computes the label and refuses a wrong --weights", async () => {
    const w = fakeWorld();
    const c = await buildCandidate(w);
    await expect(
      go(
        "package",
        {
          gguf: c.q4,
          eval: c.evalFile,
          licence: c.licence,
          out: path.join(w.work, "p"),
          weights: "fine-tuned",
        },
        w.deps,
      ),
    ).rejects.toThrow(/is base-quantized/);
  });

  it("merges only into an unquantized base and only a public or synthetic adapter", async () => {
    const w = fakeWorld();
    const c = await buildCandidate(w);
    const adapterDir = path.join(w.work, "adapter");
    fs.mkdirSync(adapterDir);
    fs.writeFileSync(path.join(adapterDir, "adapter_model.safetensors"), "a");
    const adapterGguf = path.join(w.work, "adapter.gguf");
    await go(
      "convert",
      { adapter: adapterDir, hf: w.hf, llamaCppSrc: w.src, out: adapterGguf, python: "python" },
      w.deps,
    );
    // no brain-adapter.json: treated as owner-trained
    await expect(
      go(
        "merge",
        { base: c.f16, adapter: adapterGguf, out: path.join(w.work, "m.gguf"), llamaBin: w.bin },
        w.deps,
      ),
    ).rejects.toThrow(/never merged|not recorded/);
    fs.writeFileSync(
      path.join(adapterDir, "brain-adapter.json"),
      JSON.stringify({ id: "tools-a", dataOrigin: ["synthetic"], trainedOnOwnerData: false }),
    );
    await go(
      "convert",
      { adapter: adapterDir, hf: w.hf, llamaCppSrc: w.src, out: adapterGguf, python: "python" },
      w.deps,
    );
    const merged = await go(
      "merge",
      { base: c.f16, adapter: adapterGguf, out: path.join(w.work, "m.gguf"), llamaBin: w.bin },
      w.deps,
    );
    expect(merged.record.step).toBe("merge");
    await expect(
      go(
        "merge",
        { base: c.q4, adapter: adapterGguf, out: path.join(w.work, "m2.gguf"), llamaBin: w.bin },
        w.deps,
      ),
    ).rejects.toThrow(/unquantized/);
    // quantize the merge, evaluate, package: labelled fine-tuned
    const q = path.join(w.work, "mq.gguf");
    await go("quantize", { in: path.join(w.work, "m.gguf"), out: q, llamaBin: w.bin }, w.deps);
    const e = path.join(w.work, "mq-eval.json");
    await go("eval", { gguf: q, out: e }, w.deps);
    const out = path.join(w.work, "pkg-ft");
    const result = await go("package", { gguf: q, eval: e, licence: c.licence, out }, w.deps);
    expect(result.weights).toBe("fine-tuned");
    expect(
      readJson(path.join(out, "brain.json")).lineage.map((r: { step: string }) => r.step),
    ).toEqual(["convert-adapter", "convert", "merge", "quantize"]);
  });

  it("never packages an adapter that is owner-trained, undeclared or from another origin", async () => {
    expect(brain.adapterProblems(null).join()).toContain("owner-trained");
    expect(
      brain.adapterProblems({ dataOrigin: ["public"], trainedOnOwnerData: true }).join(),
    ).toContain("owner's data");
    expect(
      brain.adapterProblems({ dataOrigin: ["experience"], trainedOnOwnerData: false }).join(),
    ).toContain("never ships");
    expect(brain.adapterProblems({ dataOrigin: [], trainedOnOwnerData: false }).join()).toContain(
      "no data origin",
    );
    expect(
      brain.adapterProblems({ dataOrigin: ["public", "synthetic"], trainedOnOwnerData: false }),
    ).toEqual([]);
    const w = fakeWorld();
    const c = await buildCandidate(w);
    const adapterDir = path.join(w.work, "owner-adapter");
    fs.mkdirSync(adapterDir);
    fs.writeFileSync(path.join(adapterDir, "adapter.gguf"), "GGUFa");
    fs.writeFileSync(path.join(adapterDir, "friday-adapter.json"), "{}");
    await expect(
      go(
        "package",
        {
          gguf: c.q4,
          eval: c.evalFile,
          licence: c.licence,
          out: path.join(w.work, "p"),
          adapter: [adapterDir],
        },
        w.deps,
      ),
    ).rejects.toMatchObject({ code: "privacy" });
  });

  it("refuses a folder of the owner's trained adapters before it reads anything (assertNotReleasable)", async () => {
    const w = fakeWorld();
    const c = await buildCandidate(w);
    const owned = path.join(w.work, "models", "adapters", "ft-1");
    fs.mkdirSync(owned, { recursive: true });
    const finetune = require_(path.join(root, "electron", "finetune.cjs"));
    await expect(
      go(
        "package",
        {
          gguf: c.q4,
          eval: c.evalFile,
          licence: c.licence,
          out: path.join(w.work, "p2"),
          adapter: [owned],
        },
        { ...w.deps, finetune: () => finetune },
      ),
    ).rejects.toThrow(/cannot be released or shared/);
  });
});

describe("train", () => {
  const rows = (n: number, extra: object = {}) =>
    Array.from({ length: n }, (_, i) =>
      JSON.stringify({ prompt: `p${i}`, response: `r${i}`, ...extra }),
    ).join("\n");

  it("refuses owner data, marked rows and a tiny dataset before any trainer starts", async () => {
    const w = fakeWorld();
    const data = path.join(w.work, "d.jsonl");
    fs.writeFileSync(data, rows(10));
    const flags = {
      base: "Qwen/Qwen3.5-2B",
      dataset: data,
      out: path.join(w.work, "ad"),
      python: "python",
    };
    await expect(go("train", { ...flags, dataOrigin: "owner" }, w.deps)).rejects.toMatchObject({
      code: "privacy",
    });
    await expect(go("train", { ...flags }, w.deps)).rejects.toMatchObject({ code: "privacy" });
    fs.writeFileSync(data, rows(10, { provenance: { promptAuthor: "owner" } }));
    await expect(go("train", { ...flags, dataOrigin: "public" }, w.deps)).rejects.toThrow(
      /owner experience marks/,
    );
    fs.writeFileSync(data, rows(3));
    await expect(go("train", { ...flags, dataOrigin: "public" }, w.deps)).rejects.toThrow(
      /at least 8/,
    );
    expect(w.calls).toEqual([]);
  });

  it("writes the job of the trainer protocol, follows its progress and records the declared origin", async () => {
    const w = fakeWorld();
    const data = path.join(w.work, "d.jsonl");
    fs.writeFileSync(data, rows(10));
    const lines: string[] = [];
    const deps = {
      ...w.deps,
      log: (l: string) => lines.push(l),
      run: async (argv: string[], opts: { onLine?: (l: string) => void }) => {
        w.calls.push(argv);
        const job = readJson(argv[argv.indexOf("--config") + 1]!);
        opts.onLine?.(JSON.stringify({ stage: "training", step: 1, total: 4 }));
        fs.writeFileSync(path.join(job.output, "adapter.gguf"), "GGUF");
        return { code: 0, stdout: "", stderr: "" };
      },
    };
    const result = await go(
      "train",
      {
        base: "Qwen/Qwen3.5-2B",
        dataset: data,
        dataOrigin: "synthetic",
        out: path.join(w.work, "ad"),
        id: "tools-a",
        python: "python",
      },
      deps,
    );
    expect(result.record).toMatchObject({
      id: "tools-a",
      dataOrigin: ["synthetic"],
      trainedOnOwnerData: false,
      examples: 10,
    });
    const job = readJson(path.join(w.work, "ad", ".jobs", "tools-a.json"));
    expect(job).toMatchObject({ id: "tools-a", base: "Qwen/Qwen3.5-2B", epochs: 2, rank: 16 });
    expect(lines).toContain("training 1/4");
    expect(
      readJson(path.join(w.work, "ad", "tools-a", "brain-adapter.json")).trainedOnOwnerData,
    ).toBe(false);
  });
});

describe("plan and the command line", () => {
  it("prints the recipe and changes nothing", async () => {
    const w = fakeWorld();
    const plan = await go("plan", { llamaBin: w.bin }, w.deps);
    expect(plan.steps.map((s: { step: string }) => s.step)).toEqual([
      "convert",
      "quantize",
      "eval",
      "package",
      "pin",
      "pack",
      "upload",
    ]);
    expect(plan.tools["llama-quantize"]).toContain("llama-quantize");
    expect(brain.render(plan)).toContain("friday-brain-weights-2026.12.1");
  });

  it("parses repeated adapters and refuses an unknown command", () => {
    expect(
      brain.parseArgs(["eval", "--gguf", "a", "--adapter", "x", "--adapter", "y", "--json"]),
    ).toMatchObject({
      adapter: ["x", "y"],
      json: true,
    });
    expect(() => brain.parseArgs(["eval", "stray"])).toThrow(/unexpected/);
    return expect(brain.runCommand({ command: "nope" }, {})).rejects.toThrow(/unknown command/);
  });

  it("is wired to npm scripts brain:build and brain:plan", () => {
    const scripts = readJson(path.join(root, "package.json")).scripts;
    expect(scripts["brain:build"]).toBe("node scripts/build-friday-brain.cjs");
    expect(scripts["brain:plan"]).toBe("node scripts/build-friday-brain.cjs plan");
  });
});

// ------------------------------------------------------------------- the derived-brain recipe of the pack builder

describe("scripts/build-friday-models.cjs with the derived-brain recipe", () => {
  const whole = models.readManifest();
  const own = () => structuredClone(whole);
  const brainSource = readJson(path.join(root, "config", "brain", "brain.json"));

  it("keeps the own pack sound and apart from the workflow's packs", () => {
    expect(models.ownPacksProblems(whole)).toEqual([]);
    expect(models.packsOf(whole).map((p: { id: string }) => p.id)).not.toContain("brain-own");
    expect(whole.ownPacks[0].tag).toBe("friday-brain-weights-2026.12.1");
    expect(models.packsOf(whole).map((p: { tag: string }) => p.tag)).not.toContain(
      whole.ownPacks[0].tag,
    );
    const bad = own();
    bad.ownPacks[0].tag = whole.packs[1].tag;
    expect(models.ownPacksProblems(bad).join()).toContain("tag must be");
    const open = own();
    open.ownPacks[0].derived[0].weights = "magic";
    expect(models.ownPacksProblems(open).join()).toContain("base-quantized or fine-tuned");
  });

  it("plans with null digests but refuses to build before the pin is pasted", async () => {
    const planned = models.packManifest(whole, "brain-weights", { own: true });
    expect(planned.tag).toBe("friday-brain-weights-2026.12.1");
    expect(
      planned.assets.every((a: { from: { recipe: string } }) => a.from.recipe === "derived-brain"),
    ).toBe(true);
    const pins = models.pinTable({
      licences: voicePins.LICENCES,
      derived: models.derivedWithTerms(whole.ownPacks[0].derived, brainSource),
    });
    expect(models.manifestProblems(planned, pins, { planOnly: true })).toEqual([]);
    expect(models.manifestProblems(planned, pins).join()).toContain("sha256 must be 64 hex");
  });

  it("builds from the package folder, checks every digest, splits nothing small and writes the notice", async () => {
    const w = fakeWorld();
    const c = await buildCandidate(w);
    const pkg = path.join(w.work, "package");
    const made = await go(
      "package",
      { gguf: c.q4, eval: c.evalFile, licence: c.licence, out: pkg },
      w.deps,
    );
    const cfg = own();
    for (const file of cfg.ownPacks[0].derived[0].files) {
      const row = made.pin.files.find((f: { path: string }) => f.path === file.path);
      Object.assign(file, { sha256: row.sha256, bytes: row.bytes });
      delete file.sizeHint;
    }
    expect(models.ownPacksProblems(cfg)).toEqual([]);
    const planned = models.packManifest(cfg, "brain-weights", { own: true });
    const pins = models.pinTable({
      licences: voicePins.LICENCES,
      derived: models.derivedWithTerms(cfg.ownPacks[0].derived, brainSource),
    });
    const outDir = path.join(w.work, "release");
    const result = await models.buildPack({
      manifest: planned,
      pins,
      gate: voicePins.bundleAllowed,
      outDir,
      derived: pkg,
      download: async () => {
        throw new Error("nothing is downloaded");
      },
    });
    expect(result.files).toContain("friday-brain--friday-brain-q4_k_m.gguf");
    expect(result.files).toContain("SHA256SUMS");
    const notice = fs.readFileSync(path.join(outDir, "NOTICE.md"), "utf8");
    expect(notice).toContain("MODIFIED");
    expect(notice).toContain("Qwen/Qwen3.5-2B");
    expect(notice).toContain("do not endorse");
    // a file that differs from its pin is refused
    fs.appendFileSync(path.join(pkg, brain.NAMES.chatTemplate), "tampered");
    await expect(
      models.buildPack({
        manifest: planned,
        pins,
        gate: voicePins.bundleAllowed,
        outDir: path.join(w.work, "release2"),
        derived: pkg,
        download: async () => {
          throw new Error("nothing is downloaded");
        },
      }),
    ).rejects.toThrow(/does not match its pinned SHA-256/);
  });
});
