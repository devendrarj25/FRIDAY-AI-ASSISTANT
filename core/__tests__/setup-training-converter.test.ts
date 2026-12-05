/**
 * The pinned llama.cpp converter that `npm run setup:training` puts under <root>/training/tools: downloaded through
 * scripts/fetch-file.cjs from the pinned tag, kept only when its SHA-256 equals the pin in config/training-envs.json,
 * and a notice (never a stop) when it cannot be had. Every PC touch is injected: no network, temp folders only.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  ensureConvertScript: (
    manifest: unknown,
    root: string,
    deps?: Record<string, unknown>,
  ) => { status: string; reason?: string };
  main: (argv: string[], deps: Record<string, unknown>) => { code: number; results: unknown[] };
};

const BODY = "# stand-in for convert_lora_to_gguf.py\n";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const manifest = {
  ggufConvert: {
    tag: "b12230",
    scriptSha256: sha(BODY),
    script: "training/tools/convert_lora_to_gguf.py",
  },
};

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-conv-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const target = () => path.join(root, "training", "tools", "convert_lora_to_gguf.py");
/** An exec that "downloads" by writing `body` where --out says. */
const downloader =
  (body: string, calls: string[][] = []) =>
  (_label: string, args: string[]) => {
    calls.push(args);
    const out = args[args.indexOf("--out") + 1] as string;
    writeFileSync(out, body);
    return { status: 0 };
  };

describe("ensureConvertScript", () => {
  it("downloads the pinned tag with its SHA-256 and keeps a verified file", () => {
    const calls: string[][] = [];
    const first = kit.ensureConvertScript(manifest, root, { exec: downloader(BODY, calls) });
    expect(first.status).toBe("downloaded");
    expect(readFileSync(target(), "utf8")).toBe(BODY);
    const args = calls[0] as string[];
    expect(args[args.indexOf("--url") + 1]).toBe(
      "https://raw.githubusercontent.com/ggml-org/llama.cpp/b12230/convert_lora_to_gguf.py",
    );
    expect(args[args.indexOf("--sha256") + 1]).toBe(manifest.ggufConvert.scriptSha256);
    const second = kit.ensureConvertScript(manifest, root, {
      exec: () => {
        throw new Error("must not download again");
      },
    });
    expect(second.status).toBe("kept");
  });

  it("removes a file that does not match the pin and says so", () => {
    const out = kit.ensureConvertScript(manifest, root, { exec: downloader("tampered\n") });
    expect(out.status).toBe("failed");
    expect(out.reason).toMatch(/does not match its pinned SHA-256/);
    expect(existsSync(target())).toBe(false);
  });

  it("replaces a stale local file and reports a failed download without leaving a part", () => {
    mkdirSync(path.dirname(target()), { recursive: true });
    writeFileSync(target(), "old\n");
    const out = kit.ensureConvertScript(manifest, root, { exec: () => ({ status: 1 }) });
    expect(out.status).toBe("failed");
    expect(out.reason).toMatch(/download failed/);
    expect(existsSync(target())).toBe(false);
  });

  it("refuses to run without a well-formed pin", () => {
    const out = kit.ensureConvertScript({ ggufConvert: { tag: "b1", script: "x" } }, root, {
      exec: downloader(BODY),
    });
    expect(out.status).toBe("failed");
  });

  it("the real manifest pins the same SHA-256 and script path as kernel/finetune_lora.py", () => {
    const real = JSON.parse(readFileSync(path.join(repo, "config", "training-envs.json"), "utf8"));
    const py = readFileSync(path.join(repo, "kernel", "finetune_lora.py"), "utf8");
    expect(py).toContain(`CONVERT_SCRIPT_SHA256: str | None = "${real.ggufConvert.scriptSha256}"`);
    expect(real.ggufConvert.script).toBe("training/tools/convert_lora_to_gguf.py");
  });
});

describe("setup:training runs the converter step", () => {
  const run = (argv: string[], exec: (label: string, args: string[]) => unknown) => {
    const logs: string[] = [];
    const notices: { id: string; repair?: string }[] = [];
    const cleared: string[] = [];
    const result = kit.main(argv, {
      repoRoot: repo,
      manifestFile: undefined,
      uv: "uv",
      freeBytes: 500 * 1024 ** 3,
      gpus: [],
      exec,
      findPython: () => ({ path: "py", via: "test" }),
      log: (m: string) => logs.push(m),
      out: () => {},
      tally: () => true,
      notice: (n: { id: string; repair?: string }) => notices.push(n),
      clearNotice: (id: string) => cleared.push(id),
      dirBytes: () => 1,
    });
    return { logs, notices, cleared, result };
  };

  it("a failed download is a notice with a repair, not a failure of the run", () => {
    const { logs, notices, result } = run(["--root", root, "--envs", "lite"], (label, args) =>
      label.includes("download") ? { status: 1 } : { status: 0, args },
    );
    expect(result.code).toBe(0);
    expect(notices.map((n) => n.id)).toContain("tool:training-convert-script");
    expect(notices.find((n) => n.id === "tool:training-convert-script")?.repair).toBe(
      "npm run setup:training",
    );
    expect(logs.some((l) => l.startsWith("NOTE convert_lora_to_gguf.py"))).toBe(true);
  });

  it("is not attempted when only the Full-kit environments were named", () => {
    const labels: string[] = [];
    run(["--root", root, "--envs", "brain"], (label) => {
      labels.push(label);
      return { status: 0 };
    });
    expect(labels.some((l) => l.includes("convert_lora_to_gguf"))).toBe(false);
  });
});
