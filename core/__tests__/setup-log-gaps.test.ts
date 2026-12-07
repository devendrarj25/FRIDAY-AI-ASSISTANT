/**
 * Gaps of a real Windows setup log (steps 8 to 10): a refusal is never retried as a network problem, a retry round
 * draws only the rows that failed, the disk-speed line and the "Download now" total belong to the call that downloads,
 * an installed chat model is `present`, an ear with no pinned conversion is offered and not fetched, sizes use one
 * decimal formatter, and a finished row says whether a digest checked it. Injected fetch and fs only.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const board = require_(path.join(root, "scripts/download-board.cjs"));
const consoleTable = require_(path.join(root, "scripts/console-table.cjs"));
const voiceWeights = require_(path.join(root, "electron/voice-weights.cjs"));

const REFUSAL = "no SHA-256 is published for this file, so it is not installed unchecked";

describe("a refusal is not a network problem", () => {
  it("never retries a policy or digest refusal, still retries a dropped line", () => {
    expect(prefetch.looksTransient(REFUSAL)).toBe(false);
    expect(prefetch.looksTransient("SHA-256 mismatch")).toBe(false);
    expect(prefetch.looksTransient("ECONNREFUSED 127.0.0.1")).toBe(true);
    expect(prefetch.looksTransient("download stalled")).toBe(true);
    expect(prefetch.looksTransient("HTTP 503")).toBe(true);
  });

  it("the pin resolver words the refusal in plain words", () => {
    const text = require_("node:fs").readFileSync(
      path.join(root, "electron/pin-resolver.cjs"),
      "utf8",
    );
    expect(text).toContain(`"${REFUSAL}"`);
  });

  it("a wrapped failure note keeps the whole sentence (nothing is cut at 80 columns)", () => {
    const text = require_("node:fs").readFileSync(
      path.join(root, "scripts/prefetch-models.cjs"),
      "utf8",
    );
    expect(text).not.toMatch(
      /ui\.finish\(row\.id, \{ ok: false, note: String\(why\)\.slice\(0, 80\) \}\)/,
    );
    const shown = board.renderRow({ id: "wake-embed", state: "failed", note: REFUSAL }, 16, 80);
    expect(shown.replace(/\s+/g, " ")).toContain(REFUSAL);
  });
});

describe("the download total of one call", () => {
  const plan = {
    download: {
      totalBytes: 15_100_000_000,
      byStage: [
        { stage: "chat", bytes: 0 },
        { stage: "voice", bytes: 5_800_000_000 },
        { stage: "toolchain", bytes: 1_000_000_000 },
        { stage: "training", bytes: 8_300_000_000 },
      ],
    },
  };
  it("is the whole plan without phases and only the stages the phases own with them", () => {
    expect(prefetch.planTotalBytes(plan)).toBe(15_100_000_000);
    expect(
      prefetch.planTotalBytes(plan, { phases: new Set(["voice-models", "ollama-models"]) }),
    ).toBe(5_800_000_000);
    expect(prefetch.planTotalBytes(plan, { phases: new Set(["voice-runtimes"]) })).toBe(0);
  });
});

describe("the chat rows of the plan table", () => {
  const chat = {
    action: "keep",
    tag: "qwen3.5:4b",
    use: "qwen3.5:4b",
    installedTags: ["qwen3.5:2b", "qwen3.5:4b"],
    fastModel: { tag: "qwen3.5:2b", sizeGb: 1.5, device: "cpu" },
    bestModel: { tag: "qwen3.5:4b", sizeGb: 2.7, device: "cpu", quant: "Q8_0" },
  };
  const rows = (c: object) =>
    prefetch
      .planItems({ pc: {}, chat: c })
      .filter((r: { item: string }) => /^Chat (fast|best)$/.test(r.item));
  it("says present of an installed pick under its own tag and size", () => {
    const [fast, best] = rows(chat);
    expect(fast.choice).toBe("present qwen3.5:2b");
    expect(fast.why).toContain("1.5 GB");
    expect(best.choice).toBe("present qwen3.5:4b");
  });
  it("falls back to the better installed model only when the pick is not installed", () => {
    const [fast] = rows({ ...chat, installedTags: ["qwen3.5:4b"] });
    expect(fast.choice).toBe("keep qwen3.5:4b");
  });
});

describe("an ear without a pinned conversion", () => {
  it("is skipped by the plan (offered), never a download that fails on every PC", () => {
    const probe = { totalRamGb: 32, freeRamGb: 20, cpuThreads: 16, gpu: { name: "", vramGb: 0 } };
    const plan = voiceWeights.voiceInstallPlan("", probe, { exists: () => false });
    const item = plan.items.find((row: { id: string }) => row.id === "hinglish-ear-pro");
    if (item && !voiceWeights.communityEarPlan("hinglish-ear-pro"))
      expect(item.state).toBe("skipped");
    expect(plan.install ?? []).not.toContain("hinglish-ear-pro");
  });
  it("prints sizes with the one decimal formatter", () => {
    const lines = voiceWeights
      .voiceInstallPlan(
        "",
        { totalRamGb: 8, freeRamGb: 4, cpuThreads: 8, gpu: { name: "", vramGb: 0 } },
        { exists: () => true },
      )
      .lines.filter((line: string) => /already on disk \(/.test(line));
    for (const line of lines) expect(line).toMatch(/\((\d+(\.\d)? (B|KB|MB|GB))\)/);
    expect(consoleTable.formatBytes(234_200_000)).toBe("234.2 MB");
  });
});

describe("the finished row says how it was checked", () => {
  it("shows sha256 ok, or no vendor digest when the last event had none", () => {
    const lines: string[] = [];
    const b = new board.DownloadBoard({
      tty: false,
      log: (l: string) => lines.push(l),
      color: false,
      env: {},
    });
    b.start([
      { id: "a", approxBytes: 10 },
      { id: "b", approxBytes: 10 },
    ]);
    b.update("a", { status: "x", progress: 50, bytesDone: 5, bytesTotal: 10 });
    b.update("a", { verified: true, bytes: 10 });
    b.finish("a", { ok: true, bytes: 10, seconds: 1 });
    b.update("b", { verified: false, bytes: 10 });
    b.finish("b", { ok: true, bytes: 10, seconds: 1, noDigest: true });
    const text = lines.join("\n");
    expect(text).toMatch(/a .*DONE.*sha256 ok/);
    expect(text).toMatch(/b .*DONE.*no vendor digest/);
  });
});

describe("gaps of the 2026-12-07 Windows log (GPU step and the EXE speech pack)", () => {
  const read = (rel: string) => require_("node:fs").readFileSync(path.join(root, rel), "utf8");

  it("the NVIDIA card memo is declared before the first top-level call that can reach it", () => {
    const text = read("scripts/setup-python.cjs");
    const declared = text.indexOf("\nlet cardMemo;");
    const firstCall = text.search(/^\s{2}finishRun\(\);$/m);
    expect(declared).toBeGreaterThan(-1);
    expect(firstCall).toBeGreaterThan(declared);
    expect(text.match(/\blet cardMemo\b/g)).toHaveLength(1);
  });

  it("a Hugging Face revision from hf-api is a commit, not a version number", () => {
    const text = read("electron/pin-resolver.cjs");
    expect(text).toMatch(/COMMIT_KINDS = new Set\(\[[^\]]*"hf-api"/);
  });

  it("the font row points at the file the 2.007 release zip holds (full/ttf), so the health probe finds it", () => {
    const row = JSON.parse(read("config/agent-toolkit.json")).prefetch.find(
      (t: { id: string }) => t.id === "Noto Sans Devanagari",
    );
    expect(row.install.archiveBin).toBe(
      "NotoSansDevanagari/full/ttf/NotoSansDevanagari-Regular.ttf",
    );
  });
});
