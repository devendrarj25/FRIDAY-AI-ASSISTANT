import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { toolchainDoctorRows, toolchainDriftRows } from "../../src/lib/friday/toolchain-manifest";
import { holdUnstable } from "../../src/lib/friday/speech-stt";
import { pickEngine, wordError, advanceFlow, freshMachine } from "../../src/lib/friday/speech-eval";
import { storeCachedPhrase, takeCachedPhrase } from "../../src/lib/friday/speech-cache";
import { chunkSentences } from "../../src/lib/friday/speech-normalize";

const require_ = createRequire(import.meta.url);
const stage = require_("../../scripts/stage-toolchain.cjs");
const pack = require_("../../electron/toolchain-pack.cjs");
const whisper = require_("../../electron/whisper-cpp.cjs");

const ROOT = path.resolve(__dirname, "../..");

function sha(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

/** What the resolver records for each bundled pack of a build (decimal bytes; the sum stays inside the budget). */
const RESOLVED_BYTES: Record<string, number> = {
  "python-embed": 11_000_000,
  "get-pip": 2_500_000,
  "node-win": 31_000_000,
  "whisper-cpp": 4_500_000,
  "ggml-base": 148_000_000,
};

/** A manifest as the build sees it after the resolver ran (address, digest and size filled in). */
function resolved(manifest: { packs: Array<Record<string, unknown>> }) {
  return {
    ...manifest,
    packs: manifest.packs.map((pack) =>
      pack["tier"] === "bundled"
        ? {
            ...pack,
            version: "9.9.9",
            url: `https://example.invalid/${String(pack["id"])}/pack.bin`,
            sha256: sha(Buffer.from(String(pack["id"]))),
            bytes: RESOLVED_BYTES[String(pack["id"])],
            digestSource: "official",
          }
        : pack,
    ),
  };
}

describe("wave 7 bundled stage", () => {
  it("plans the real bundled tier inside the budget and keeps copyleft on demand", () => {
    const manifest = JSON.parse(
      readFileSync(path.join(ROOT, "config/toolchain-manifest.json"), "utf8"),
    );
    // Config pins no address, digest or size: a manifest nothing resolved is an error per bundled pack, with no bytes.
    const unresolved = stage.stagePlan(manifest);
    expect(unresolved.sum).toBe(0);
    expect(unresolved.errors).toEqual(
      ["python-embed", "get-pip", "node-win", "whisper-cpp", "ggml-base"].map(
        (id) => `${id} is not resolved yet (the build resolves it from its tool-sources row)`,
      ),
    );
    // The same manifest once the build resolved it: each bundled pack carries its address, digest and size.
    const plan = stage.stagePlan(resolved(manifest));
    expect(plan.errors).toEqual([]);
    expect(plan.sum).toBe(Object.values(RESOLVED_BYTES).reduce((total, bytes) => total + bytes, 0));
    expect(plan.packs.map((row: { id: string }) => row.id)).toEqual([
      "python-embed",
      "get-pip",
      "node-win",
      "whisper-cpp",
      "ggml-base",
    ]);
    expect(plan.packs.find((row: { id: string }) => row.id === "whisper-cpp")?.dest).toBe("speech");
    expect(plan.packs.find((row: { id: string }) => row.id === "python-embed")?.dest).toBe(
      "toolchain",
    );
    const yml = readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8");
    expect(yml).toContain("beforePack: scripts/stage-toolchain.cjs");
    expect(yml).toContain("asarUnpack:");
    expect(yml).toContain("resources/toolchain/**");
    expect(yml).toContain("resources/speech/**");
    expect(yml).toContain("oneClick: false");
    expect(yml).toContain("include: installer/build/installer.nsh");
    const cmd = readFileSync(path.join(ROOT, "scripts/build-windows.cmd"), "utf8");
    expect(cmd).not.toContain("stage-toolchain");
    const packText = readFileSync(path.join(ROOT, "electron/toolchain-pack.cjs"), "utf8");
    expect(packText).toContain("stageBundledPacks");
    expect(packText).toContain("stagePlan");
  });

  it("stages a fake archive and fails a hash mismatch", async () => {
    const body = Buffer.from("pack");
    const manifest = {
      budgetBytes: 10,
      packs: [
        {
          id: "python-embed",
          tier: "bundled",
          sha256: sha(body),
          bytes: body.length,
          url: "https://example.invalid/python",
          license: "MIT",
        },
      ],
    };
    const root = mkdtempSync(path.join(tmpdir(), "friday-stage-"));
    const staged = await stage.stageBundledPacks({
      manifest,
      cacheDir: path.join(root, "cache"),
      stageDir: path.join(root, "resources"),
      fetchImpl: async () => ({ body }),
    });
    expect(staged.staged[0].bytes).toBe(4);
    expect(readFileSync(staged.staged[0].file).equals(body)).toBe(true);
    const again = await stage.stageBundledPacks({
      manifest,
      cacheDir: path.join(root, "cache"),
      stageDir: path.join(root, "resources"),
      fetchImpl: async () => {
        throw new Error("network");
      },
    });
    expect(again.staged).toHaveLength(1);
    const offlineHit = await stage.stageBundledPacks({
      manifest,
      cacheDir: path.join(root, "cache"),
      stageDir: path.join(root, "offline-hit"),
      offline: true,
      fetchImpl: async () => {
        throw new Error("network");
      },
    });
    expect(offlineHit.staged).toHaveLength(1);
    await expect(
      stage.stageBundledPacks({
        manifest,
        cacheDir: path.join(root, "empty-cache"),
        stageDir: path.join(root, "offline-miss"),
        offline: true,
        fetchImpl: async () => ({ body }),
      }),
    ).rejects.toThrow(/offline build: python-embed is not in the staging cache/);
    await expect(
      stage.stageBundledPacks({
        manifest: {
          budgetBytes: 10,
          packs: [{ ...manifest.packs[0], sha256: "ab".repeat(32) }],
        },
        cacheDir: path.join(root, "bad-cache"),
        stageDir: path.join(root, "bad"),
        fetchImpl: async () => ({ body }),
      }),
    ).rejects.toThrow(/SHA-256/);
  });

  it("rejects a copyleft pack and a budget overflow", () => {
    const copyleft = stage.stagePlan({
      budgetBytes: 100,
      packs: [
        {
          id: "mingit",
          tier: "bundled",
          sha256: "a".repeat(64),
          bytes: 10,
          license: "GPL-2.0",
        },
      ],
    });
    expect(copyleft.errors.join(" ")).toMatch(/copyleft/);
    const overflow = stage.stagePlan({
      budgetBytes: 10,
      packs: [
        { id: "python-embed", tier: "bundled", sha256: "b".repeat(64), bytes: 8, license: "MIT" },
        { id: "node-win", tier: "bundled", sha256: "c".repeat(64), bytes: 8, license: "MIT" },
      ],
    });
    expect(overflow.errors.join(" ")).toMatch(/exceeds budget/);
  });

  it("skips the real download only when the pack stage is explicitly disabled", async () => {
    const previous = process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"];
    process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"] = "1";
    try {
      const result = await stage.beforePack();
      expect(result.skipped).toBe(true);
    } finally {
      if (previous === undefined) delete process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"];
      else process.env["FRIDAY_SKIP_TOOLCHAIN_STAGE"] = previous;
    }
  });
});

describe("wave 7 pack resolve", () => {
  it("finds a tool in dev, packaged, and portable layouts", () => {
    const root = mkdtempSync(path.join(tmpdir(), "friday-pack-"));
    const entry = path.join(root, "resources", "toolchain", "python-embed", "python.exe");
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, "py");
    expect(
      pack.resolvePackagedTool({ id: "python-embed", entry: "python.exe", roots: [root] })?.file,
    ).toBe(entry);
    const portable = mkdtempSync(path.join(tmpdir(), "friday-portable-"));
    const runtime = path.join(portable, "runtime", "node-win", "node.exe");
    mkdirSync(path.dirname(runtime), { recursive: true });
    writeFileSync(runtime, "node");
    expect(
      pack.resolvePackagedTool({ id: "node-win", entry: "node.exe", roots: [portable] })?.file,
    ).toBe(runtime);
    expect(pack.resolvePackagedTool({ id: "missing", entry: "no.exe", roots: [root] })).toBeNull();
  });

  it("keeps a matching pack, stages a new one, and marks drift", () => {
    const same = pack.applyPackRefresh(
      { version: "1", sha256: "aa" },
      { version: "1", sha256: "aa" },
    );
    expect(same.action).toBe("keep");
    const next = pack.applyPackRefresh(
      { version: "1", sha256: "aa" },
      { version: "2", sha256: "bb" },
    );
    expect(next.action).toBe("stage-new");
    expect(next.rollback).toBe("1");
    const plan = pack.planExtraction({ sha256: "aa", version: "1" }, path.join(tmpdir(), "rt"));
    expect(plan.ok).toBe(true);
    expect(pack.planExtraction({}, path.join(tmpdir(), "rt")).retry).toBe(true);
    // A pack the build has not resolved has no expected version, so nothing can have drifted from it.
    const unresolved = pack.driftRows(
      { "python-embed": "0" },
      { root: mkdtempSync(path.join(tmpdir(), "rt-")) },
    );
    expect(unresolved.find((row: { id: string }) => row.id === "python-embed")?.drifted).toBe(
      false,
    );
    // Against the version the build resolved, an older copy on disk has drifted and the same one has not.
    const record = { schema: 1, packs: { "python-embed": { version: "9.9.9" } } };
    const drift = pack.driftRows({ "python-embed": "0" }, { record });
    expect(drift.find((row: { id: string }) => row.id === "python-embed")).toMatchObject({
      drifted: true,
      expected: "9.9.9",
      have: "0",
    });
    expect(
      pack
        .driftRows({ "python-embed": "9.9.9" }, { record })
        .find((row: { id: string }) => row.id === "python-embed")?.drifted,
    ).toBe(false);
  });

  it("marks Doctor Ready only after a verify proof", () => {
    const present = { "python-embed": true };
    const unverified = toolchainDoctorRows(present, {});
    expect(unverified.find((row) => row.id === "toolchain:python-embed")?.status).toBe("Warning");
    const proved = toolchainDoctorRows(present, { "python-embed": true });
    expect(proved.find((row) => row.id === "toolchain:python-embed")?.status).toBe("Ready");
    // The packaged manifest carries no resolved version, so a copy on disk is reported present, never drifted.
    const drift = toolchainDriftRows({ "python-embed": "0" });
    expect(drift.find((row) => row.id === "toolchain-drift:python-embed")).toMatchObject({
      status: "Ready",
      detail: "CPython embeddable 0 is on disk.",
    });
    expect(
      toolchainDriftRows({}).find((row) => row.id === "toolchain-drift:python-embed")?.status,
    ).toBe("Missing");
  });
});

describe("wave 7 whisper server", () => {
  it("keeps a warm server, measures latency, and falls back to the cli", async () => {
    let killed = false;
    let tick = 1000;
    const session = whisper.createWhisperSession({
      binary: "whisper-server.exe",
      cli: "whisper-cli.exe",
      model: "ggml-base.bin",
      port: whisper.WHISPER_PORT,
      clock: { now: () => (tick += 25) },
      spawn: () => ({
        kill: () => {
          killed = true;
        },
      }),
      health: async () => true,
    });
    const started = await session.start();
    expect(started.ok).toBe(true);
    expect(started.mode).toBe("server");
    expect(started.argv).toContain("127.0.0.1");
    expect(started.argv.join(" ")).not.toContain("0.0.0.0");
    const job = await session.submit("turn.wav");
    expect(job.mode).toBe("server");
    expect(job.latencyMs).toBeGreaterThan(0);
    expect(session.stop().stopped).toBe(true);
    expect(killed).toBe(true);
    const cold = whisper.createWhisperSession({ cli: "whisper-cli.exe", model: "ggml-base.bin" });
    expect((await cold.start()).mode).toBe("cli");
    const fallback = await cold.submit("turn.wav");
    expect(fallback.mode).toBe("cli");
    expect(fallback.argv).toEqual(
      whisper.transcribeArgv("whisper-cli.exe", "ggml-base.bin", "turn.wav"),
    );
  });
});

describe("wave 7 speech depth", () => {
  it("holds an unstable word, caches a phrase, and picks the fastest engine", () => {
    const first = holdUnstable("kal subah");
    expect(first.held).toBe("subah");
    expect(holdUnstable("kal subah", first.held).stable).toBe("kal subah");
    expect(wordError("kal subah", "kal subah").wer).toBe(0);
    expect(chunkSentences("Hello. Kal subah.").length).toBeGreaterThan(0);
    storeCachedPhrase("Good morning", new Float32Array([1, 2, 3]));
    expect(takeCachedPhrase("good morning")?.length).toBe(3);
    const picked = pickEngine(
      [
        { id: "whisper.cpp", ms: 40, ok: true },
        { id: "faster-whisper", ms: 12, ok: true },
      ],
      "cpu-a",
      "cpu-b",
    );
    expect(picked.id).toBe("faster-whisper");
    expect(picked.rebenchmark).toBe(true);
    const staged = advanceFlow(freshMachine(), "pack-staged");
    expect(staged.line).toBe("staged-pack");
    const flow = advanceFlow(staged, "free-board");
    expect(flow.line).toBe("free-board");
    expect(advanceFlow(flow, "chat-turn").line).toBe("chat-turn");
    expect(advanceFlow(flow, "auto-turn").line).toBe("auto-turn");
  });
});

describe("toolchain staging fallback and progress", () => {
  const body = Buffer.from("pack");
  const pack = {
    id: "python-embed",
    tier: "bundled",
    sha256: sha(body),
    bytes: body.length,
    url: "https://primary.example/python.zip",
    mirrors: ["https://mirror-one.example/python.zip", "https://mirror-two.example/python.zip"],
    license: "MIT",
  };

  it("falls back to the next source when one fails or serves the wrong bytes", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "friday-stage-fallback-"));
    const asked: string[] = [];
    const lines: string[] = [];
    const staged = await stage.stageBundledPacks({
      manifest: { budgetBytes: 10, packs: [pack] },
      cacheDir: path.join(root, "cache"),
      stageDir: path.join(root, "resources"),
      log: (line: string) => lines.push(line),
      fetchImpl: async (url: string) => {
        asked.push(new URL(url).hostname);
        if (url.includes("primary")) throw new Error("HTTP 503");
        if (url.includes("mirror-one")) return { body: Buffer.from("evil") };
        return { body };
      },
    });
    expect(asked).toEqual(["primary.example", "mirror-one.example", "mirror-two.example"]);
    expect(staged.staged).toHaveLength(1);
    expect(lines.join("\n")).toContain("trying the next source");
  });

  it("reports every failed source and keeps the hash error visible", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "friday-stage-allfail-"));
    await expect(
      stage.stageBundledPacks({
        manifest: { budgetBytes: 10, packs: [pack] },
        cacheDir: path.join(root, "cache"),
        stageDir: path.join(root, "resources"),
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow(/could not be downloaded.*primary\.example.*mirror-two\.example/);
  });

  it("lists https sources only and keeps hf-mirror opt-in", () => {
    expect(
      stage.sourceUrls(
        { url: "https://a.example/x", mirrors: ["http://b.example/x", "https://hf-mirror.com/x"] },
        {},
      ),
    ).toEqual(["https://a.example/x"]);
    expect(
      stage.sourceUrls(
        { url: "https://a.example/x", mirrors: ["https://hf-mirror.com/x"] },
        { FRIDAY_HF_MIRROR: "1" },
      ),
    ).toEqual(["https://a.example/x", "https://hf-mirror.com/x"]);
  });

  it("draws a progress bar on a terminal and ten-percent lines in a log", () => {
    const event = { progress: 50, speedMbps: 12.5, etaSeconds: 9 };
    // The board's own row (scripts/download-board.cjs renderRow): the speed and the time left read `12.5 MB/s  9s left`.
    expect(stage.progressLine("node-win", event, true)).toMatch(
      /^\r.*\[#{12}-{12}\]\s+50%\s+12\.5 MB\/s\s+9s left\x1b\[K$/,
    );
    expect(stage.progressLine("node-win", event, false)).toContain("50%");
    expect(stage.progressLine("node-win", { progress: 53 }, false)).toBe("");
    expect(stage.progressLine("node-win", { progress: null }, true)).toBe("");
  });
});
