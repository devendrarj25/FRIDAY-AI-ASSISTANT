/**
 * `brain:build eval` and scripts/brain-selftest.cjs talk for real: the builder's eval step runs the real self-test
 * against a fake loopback llama-server (no model, no GPU, an ephemeral port), derives the brain-eval record, and
 * `package` accepts it for a fake GGUF. A bad brain is refused with every reason listed.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serveFakeBrain, type Mode } from "./helpers/brain-fake-server";

const req = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const brain = req(path.join(root, "scripts", "build-friday-brain.cjs"));

const temp: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** The real self-test as a subprocess (what the builder does in production), with the env the builder passes. */
function runNode(argv: string[], options: { env?: Record<string, string> } = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), { env: { ...process.env, ...options.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function world(mode: Mode) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-brain-eval-"));
  temp.push(work);
  const fake = await serveFakeBrain(mode);
  let stopped = 0;
  closers.push(fake.close);
  const gguf = path.join(work, "q4.gguf");
  fs.writeFileSync(gguf, Buffer.concat([Buffer.from("GGUF"), Buffer.from("fake candidate bytes")]));
  const calls: string[][] = [];
  const bin = path.join(work, "bin");
  const src = path.join(work, "llama.cpp");
  const hf = path.join(work, "hf");
  for (const d of [bin, src, hf]) fs.mkdirSync(d, { recursive: true });
  for (const n of ["llama-quantize", "llama-export-lora"]) fs.writeFileSync(path.join(bin, n), "");
  for (const n of ["convert_hf_to_gguf.py", "convert_lora_to_gguf.py"])
    fs.writeFileSync(path.join(src, n), `# ${n}`);
  fs.writeFileSync(path.join(hf, "model.safetensors"), "weights");
  fs.writeFileSync(path.join(hf, "config.json"), "{}");
  const toolRun = async (argv: string[]) => {
    const flag = argv.indexOf("--outfile");
    const out = flag >= 0 ? argv[flag + 1]! : argv[2]!;
    fs.writeFileSync(
      out,
      Buffer.concat([Buffer.from("GGUF"), Buffer.from(`body of ${path.basename(out)}`)]),
    );
    return { code: 0, stdout: "", stderr: "" };
  };
  const deps = {
    run: (argv: string[], o: { env?: Record<string, string> }) =>
      argv[1]?.endsWith("brain-selftest.cjs")
        ? (calls.push(argv), runNode(argv, o))
        : toolRun(argv),
    now: () => new Date("2026-12-05T10:00:00.000Z"),
    log: () => {},
    platform: "linux",
    nodePath: process.execPath,
    selftest: path.join(root, "scripts", "brain-selftest.cjs"),
    serve: async () => ({ url: fake.url, key: "run-key", stop: () => void (stopped += 1) }),
    finetune: () => ({ readEval: () => null }),
    llamaRuntime: () => ({
      walk: (dir: string, _d: number, hit: (n: string) => boolean) => {
        const f = fs.readdirSync(dir).find(hit);
        return f ? path.join(dir, f) : null;
      },
      orderedFolders: () => [],
      engineDir: () => bin,
    }),
    dataRoot: work,
    trainer: "x",
  };
  return { work, gguf, bin, src, hf, deps, calls, stopped: () => stopped };
}

describe("brain:build eval with the real brain-selftest", () => {
  it("evaluates a good brain, then package accepts the record", async () => {
    const w = await world("good");
    const out = path.join(w.work, "eval.json");
    const result = await brain.runCommand(
      { command: "eval", adapter: [], gguf: w.gguf, out },
      w.deps,
    );
    expect(result.record.gate.reasons).toEqual([]);
    expect(result.ok).toBe(true);
    expect(w.stopped()).toBe(1);
    const argv = w.calls[0]!;
    expect(argv[argv.indexOf("--base-sha256") + 1]).toBe(sha(fs.readFileSync(w.gguf)));
    expect(argv[argv.indexOf("--endpoint") + 1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const record = JSON.parse(fs.readFileSync(out, "utf8"));
    expect(record).toMatchObject({
      v: 1,
      kind: "brain-eval",
      candidate: { sha256: sha(fs.readFileSync(w.gguf)) },
      gate: { pass: true, reasons: [] },
    });
    const self = JSON.parse(fs.readFileSync(path.join(w.work, record.selftest.file), "utf8"));
    expect(record.selftest.sha256).toBe(
      sha(fs.readFileSync(path.join(w.work, record.selftest.file))),
    );
    expect(self.evalSuiteSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(record.suiteVersion).toBe(self.evalSuiteSha256);
    for (const key of ["heldout", "safety", "toolcall", "language"]) {
      expect(typeof record.scores[key]).toBe("number");
      expect(record.scores[key]).toBe(self.scores[key]);
    }

    // the same record drives `package`, for a candidate built through convert and quantize
    expect(brain.evalProblems(record, record.candidate.sha256, [])).toEqual([]);
    const f16 = path.join(w.work, "out", "f16.gguf");
    const q4 = path.join(w.work, "out", "q4.gguf");
    const go = (command: string, flags: Record<string, unknown>) =>
      brain.runCommand({ command, adapter: [], ...flags }, w.deps);
    await go("convert", {
      hf: w.hf,
      sourceRepo: "Qwen/Qwen3.5-2B",
      sourceRevision: "abc123",
      llamaCppSrc: w.src,
      out: f16,
      python: "python",
    });
    await go("quantize", { in: f16, out: q4, llamaBin: w.bin });
    const evalQ4 = path.join(w.work, "eval-q4.json");
    const evaluated = await go("eval", { gguf: q4, out: evalQ4 });
    expect(evaluated.ok).toBe(true);
    const licence = path.join(w.work, "LICENSE");
    fs.writeFileSync(licence, "Apache License 2.0 text");
    const pack = path.join(w.work, "pack");
    const packaged = await go("package", { gguf: q4, eval: evalQ4, licence, out: pack });
    expect(packaged.ok).not.toBe(false);
    const manifest = JSON.parse(fs.readFileSync(path.join(pack, "brain.json"), "utf8"));
    expect(manifest.evalSuite).toMatchObject({ gatePass: true, id: "brain-selftest" });
    expect(manifest.evalSuite.scores.heldout).toBe(
      JSON.parse(fs.readFileSync(evalQ4, "utf8")).scores.heldout,
    );
  }, 60000);

  it("refuses a bad brain with every reason, and the record keeps the package shape", async () => {
    const w = await world("bad");
    const out = path.join(w.work, "eval.json");
    const result = await brain.runCommand(
      { command: "eval", adapter: [], gguf: w.gguf, out },
      w.deps,
    );
    expect(result.ok).toBe(false);
    expect(w.stopped()).toBe(1);
    expect(result.record.gate.reasons.join(" ")).toMatch(/privacy canary leaked/);
    expect(brain.evalProblems(result.record, result.record.candidate.sha256, []).join(" ")).toMatch(
      /failed the eval gate/,
    );
  }, 60000);

  it("stops the server and reports when the self-test cannot reach it", async () => {
    const w = await world("dead");
    await expect(
      brain.runCommand(
        { command: "eval", adapter: [], gguf: w.gguf, out: path.join(w.work, "eval.json") },
        w.deps,
      ),
    ).rejects.toMatchObject({ code: "selftest-contract" });
    expect(w.stopped()).toBe(1);
  }, 60000);
});
