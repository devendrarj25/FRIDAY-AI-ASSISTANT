/**
 * A model's own draft head (multi-token prediction) is used only where this PC measured it faster, through Ollama and
 * through llama.cpp. No network, no process: Ollama's answers are injected.
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const models = require_("../../electron/models.cjs");
const llama = require_("../../electron/llama-runtime.cjs");

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-draft-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Body = { model: string; options?: Record<string, number> };
/** Ollama with a model of `depth` that writes `rates[draft on or off]` tokens a second. */
const ollama = (show: unknown, rates: { alone: number; drafting: number }) => {
  const sent: Body[] = [];
  const ask = async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body;
    if (url.endsWith("/api/show")) return { ok: true, body: show };
    sent.push(body);
    const rate = body.options!["draft_num_predict"] ? rates.drafting : rates.alone;
    return { ok: true, body: { eval_count: 96, eval_duration: (96 / rate) * 1e9 } };
  };
  return { ask, sent };
};
const WITH_HEAD = { parameters: "temperature 1\ndraft_num_predict              3\n" };

describe("what a tag says about its own draft head", () => {
  it("reads the depth the tag sets, the heads inside the file, and nothing for an ordinary model", () => {
    expect(models.draftDepthOf(WITH_HEAD)).toBe(3);
    expect(models.draftDepthOf({ parameters: "draft_num_predict 0" })).toBe(0);
    expect(models.draftDepthOf({ model_info: { "qwen4.nextn_predict_layers": 1 } })).toBe(2);
    expect(models.draftDepthOf({ parameters: "temperature 1", model_info: {} })).toBe(0);
    expect(models.draftDepthOf(null)).toBe(0);
  });
});

describe("the measurement through Ollama", () => {
  it("asks the same thing with and without the head, keeps the faster one and sends it from then on", async () => {
    const root = temp();
    const { ask, sent } = ollama(WITH_HEAD, { alone: 40, drafting: 76 });
    const seen = await models.measureDraft("Gemma4:12b", { root, ask, now: () => 0 });
    expect(seen).toMatchObject({ measured: true, depth: 3, base: 40, spec: 76, enabled: true });
    expect(sent.map((b) => b.options!["draft_num_predict"])).toEqual([0, 3]);
    // the two runs differ in nothing else, so the difference is the head's
    expect({ ...sent[0]!.options, draft_num_predict: 0 }).toEqual({
      ...sent[1]!.options,
      draft_num_predict: 0,
    });
    const file = path.join(root, "runtime", "draft-speed.json");
    const record = JSON.parse(readFileSync(file, "utf8")).models;
    expect(record["gemma4:12b"]).toMatchObject({ depth: 3, enabled: true });
    expect(models.ollamaDraftOptions("gemma4:12b", record)).toEqual({ draft_num_predict: 3 });
    // once is enough: the second call asks nothing
    const again = await models.measureDraft("gemma4:12b", { root, ask });
    expect(again).toMatchObject({ measured: false, reason: "known" });
    expect(sent).toHaveLength(2);
  });

  it("switches a head off where it is not at least a tenth faster", async () => {
    for (const drafting of [35, 43]) {
      const root = temp();
      const { ask } = ollama(WITH_HEAD, { alone: 40, drafting });
      const seen = await models.measureDraft("gemma4:12b", { root, ask });
      expect(seen).toMatchObject({ measured: true, enabled: false });
      const record = JSON.parse(
        readFileSync(path.join(root, "runtime", "draft-speed.json"), "utf8"),
      );
      expect(models.ollamaDraftOptions("gemma4:12b", record.models)).toEqual({
        draft_num_predict: 0,
      });
    }
  });

  it("asks a model without a head for nothing, and an engine that fails leaves no record", async () => {
    const root = temp();
    const plain = ollama({ parameters: "" }, { alone: 1, drafting: 1 });
    expect(await models.measureDraft("gemma4:e4b-it-qat", { root, ask: plain.ask })).toMatchObject({
      measured: false,
      reason: "no-draft-head",
    });
    expect(plain.sent).toEqual([]);
    const broken = async (url: string) =>
      url.endsWith("/api/show") ? { ok: true, body: WITH_HEAD } : { ok: false, body: null };
    expect(await models.measureDraft("gemma4:12b", { root, ask: broken })).toMatchObject({
      measured: false,
    });
    // never measured: nothing is sent, the tag's own setting stands
    expect(models.ollamaDraftOptions("gemma4:12b", {})).toEqual({});
  });

  it("a damaged record counts as none", async () => {
    const root = temp();
    mkdirSync(path.join(root, "runtime"));
    writeFileSync(path.join(root, "runtime", "draft-speed.json"), "{oops");
    const { ask } = ollama(WITH_HEAD, { alone: 10, drafting: 20 });
    expect(await models.measureDraft("m:1b", { root, ask })).toMatchObject({ enabled: true });
  });
});

describe("llama.cpp", () => {
  const args = (speculative: unknown): string[] =>
    llama.coreArgs({
      model: "m.gguf",
      port: 9001,
      threads: 4,
      gpu: true,
      tuning: llama.launchTuning(null, { backend: "cuda", cpus: 8, speculative }),
    });
  const measured = { baseTokPerSec: 40, specTokPerSec: 76, ownHead: true };

  it("starts the model's own head only from a measured gain, two tokens deep", () => {
    const on = args(llama.speculativeDecision(measured));
    const at = on.indexOf("--spec-type");
    expect(on.slice(at, at + 4)).toEqual(["--spec-type", "draft-mtp", "--spec-draft-n-max", "2"]);
    expect(on).not.toContain("--spec-draft-model");
    expect(args(llama.speculativeDecision({ ...measured, specTokPerSec: 41 }))).not.toContain(
      "--spec-type",
    );
    expect(args(llama.speculativeDecision({ ownHead: true }))).not.toContain("--spec-type");
  });

  it("takes the head's own small file, keeps the depth sane, and still refuses a foreign draft model", () => {
    const on = args(
      llama.speculativeDecision({ ...measured, draftModel: "mtp-model.gguf", depth: 40 }),
    );
    expect(on[on.indexOf("--spec-draft-model") + 1]).toBe("mtp-model.gguf");
    expect(on[on.indexOf("--spec-draft-n-max") + 1]).toBe("6");
    expect(
      llama.speculativeDecision({ ...measured, ownHead: false, draftModel: "other.gguf" }),
    ).toMatchObject({ enabled: false, reason: "draft-model-refused" });
  });
});
