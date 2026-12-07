/**
 * The two optional extras of `npm run setup:training` that never block it: LLaMA-Factory in its own environment (uv pip,
 * the newest stable at run time) and the llama.cpp converter's modules (every file pinned by SHA-256). Every PC touch is
 * injected: no network, no uv, temp folders only.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
type Step = { label: string; args: string[] };
type Spec = {
  id: string;
  env: string;
  command: string;
  install: Record<string, unknown>;
};
const kit = require_(path.join(repo, "scripts/setup-training.cjs")) as {
  ensureConvertScript: (
    manifest: unknown,
    root: string,
    deps?: Record<string, unknown>,
  ) => { status: string; reason?: string };
  ensureConvertSiblings: (
    manifest: unknown,
    root: string,
    deps?: Record<string, unknown>,
  ) => { status: string; reason?: string };
  ensureLlamaFactory: (
    spec: Spec,
    root: string,
    deps?: Record<string, unknown>,
  ) => { status: string; reason?: string };
  llamaFactorySpec: (manifest: unknown) => Spec | null;
  main: (
    argv: string[],
    deps: Record<string, unknown>,
  ) => {
    code: number;
    results: { env: string; status: string }[];
    decisions: { id: string; role: string; reason: string }[];
  };
};
const fetchFile = require_(path.join(repo, "scripts/fetch-file.cjs")) as {
  main: (argv: string[]) => Promise<number>;
};
const real = JSON.parse(readFileSync(path.join(repo, "config", "training-envs.json"), "utf8"));
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-lf-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("LLaMA-Factory install road", () => {
  const spec = () => kit.llamaFactorySpec(real) as Spec;
  const envDir = () => path.join(root, "training", "envs", "friday-train-llamafactory");
  const cli = (platform: string) =>
    platform === "win32"
      ? path.join(envDir(), "Scripts", "llamafactory-cli.exe")
      : path.join(envDir(), "bin", "llamafactory-cli");
  const installer = (platform: string, calls: Step[], status = 0, writeCli = true) => ({
    uv: "uv",
    platform,
    interpreter: "/py/python",
    exec: (label: string, args: string[]) => {
      calls.push({ label, args });
      if (writeCli && args.includes("install")) {
        mkdirSync(path.dirname(cli(platform)), { recursive: true });
        writeFileSync(cli(platform), "");
      }
      return { status };
    },
  });

  it("is described in the manifest with an unpinned requirement and its own environment", () => {
    expect(spec().id).toBe("llamafactory");
    expect(spec().env).toBe("friday-train-llamafactory");
    expect(spec().install["requirement"]).toBe("llamafactory");
    const names = real.envs.map((e: { name: string }) => e.name);
    expect(names).not.toContain(spec().env);
  });

  it.each(["win32", "linux"])(
    "creates the venv then installs the newest stable, binary only, from the named indexes (%s)",
    (platform) => {
      const calls: Step[] = [];
      const out = kit.ensureLlamaFactory(spec(), root, installer(platform, calls));
      expect(out.status).toBe("installed");
      expect(calls.map((c) => c.label)).toEqual([
        "friday-train-llamafactory venv",
        "friday-train-llamafactory llamafactory",
      ]);
      const [venv, pip] = calls.map((c) => c.args);
      expect(venv).toContain(envDir());
      expect(venv).toContain("/py/python");
      expect(pip).toContain("--only-binary");
      expect(pip?.at(-1)).toBe("llamafactory");
      expect(pip).not.toContain("--require-hashes");
      expect(pip?.join(" ")).not.toMatch(/llamafactory[=<>~]/);
      // llamafactory itself comes from PyPI alone: a PyTorch first index made uv fall back to llamafactory 0.8.2 and, as
      // an extra index, PyPI's CPU torch won; the CUDA torch is its own step (setup-training-gpu-torch.test.ts)
      expect(pip).toContain("--quiet");
      expect(pip?.join(" ")).not.toMatch(/--(extra-)?index/);
      expect(pip).not.toContain("--index-strategy");
      expect(existsSync(path.join(envDir(), "friday-env.json"))).toBe(true);
    },
  );

  it("keeps an installed environment without touching the network again", () => {
    const calls: Step[] = [];
    kit.ensureLlamaFactory(spec(), root, installer("linux", calls));
    mkdirSync(path.dirname(path.join(envDir(), "bin", "python")), { recursive: true });
    writeFileSync(path.join(envDir(), "bin", "python"), "");
    calls.length = 0;
    expect(kit.ensureLlamaFactory(spec(), root, installer("linux", calls)).status).toBe("kept");
    expect(calls).toEqual([]);
  });

  it("a failed install, a missing uv and an install without the CLI are failures with a reason, not throws", () => {
    const failed = kit.ensureLlamaFactory(spec(), root, installer("linux", [], 1));
    expect(failed).toMatchObject({ status: "failed" });
    expect(failed.reason).toMatch(/venv failed \(exit 1\)/);
    expect(kit.ensureLlamaFactory(spec(), root, { platform: "linux" }).reason).toMatch(
      /uv was not found/,
    );
    const noCli = kit.ensureLlamaFactory(spec(), root, installer("linux", [], 0, false));
    expect(noCli.reason).toMatch(/without llamafactory-cli/);
  });

  describe("inside `setup:training`", () => {
    let tmp = "";
    let manifestFile = "";
    beforeEach(() => {
      tmp = mkdtempSync(path.join(tmpdir(), "friday-lfm-"));
      const lockText = "x==1 \\\n    --hash=sha256:" + "a".repeat(64) + "\n";
      mkdirSync(path.join(tmp, "config", "training-envs"), { recursive: true });
      const mk = (name: string) => {
        const lock = `config/training-envs/${name}.lock.txt`;
        writeFileSync(path.join(tmp, lock), lockText);
        return {
          name,
          python: "3.14",
          lock,
          lockSha256: sha(lockText),
          sizeBytes: 1,
          indexUrl: [],
          extraIndexUrls: [],
          packages: [],
        };
      };
      manifestFile = path.join(tmp, "m.json");
      writeFileSync(
        manifestFile,
        JSON.stringify({
          version: 1,
          envs: [mk("friday-train-brain"), mk("friday-train-voice")],
          liteKit: mk("friday-train-lite"),
          trainers: { backends: [spec()] },
        }),
      );
    });
    afterEach(() => rmSync(tmp, { recursive: true, force: true }));

    const run = (argv: string[], over: Record<string, unknown> = {}, lfStatus = 0) => {
      const calls: Step[] = [];
      const notices: { id: string; repair?: string }[] = [];
      const logs: string[] = [];
      const result = kit.main([...argv, "--root", root], {
        manifestFile,
        repoRoot: tmp,
        platform: "linux",
        env: {},
        uv: "uv",
        freeBytes: 500 * 1024 ** 3,
        ramGb: 32,
        // LLaMA-Factory needs an NVIDIA card with 12 GB of video memory (its `requires`); this PC has one.
        gpus: [
          { vendor: "nvidia", name: "RTX", driver: "610.12", computeCap: 8.6, vramTotalMb: 16384 },
        ],
        findPython: () => ({ path: "/py/python", via: "test" }),
        exec: (label: string, args: string[]) => {
          calls.push({ label, args });
          const lf = label.includes("llamafactory");
          if (lf && args.includes("install") && lfStatus === 0) {
            mkdirSync(path.dirname(cli("linux")), { recursive: true });
            writeFileSync(cli("linux"), "");
          }
          return { status: lf ? lfStatus : 0 };
        },
        log: (m: string) => logs.push(m),
        out: () => {},
        tally: () => true,
        notice: (n: { id: string; repair?: string }) => notices.push(n),
        clearNotice: () => {},
        dirBytes: () => 1,
        ...over,
      });
      return { calls, notices, logs, result };
    };
    const lfCalls = (calls: Step[]) => calls.filter((c) => c.label.includes("llamafactory"));

    it("installs after the brain environment (a venv step, then the pip step)", () => {
      const { calls, result, logs } = run(["--envs", "brain"]);
      expect(result.code).toBe(0);
      expect(lfCalls(calls)).toHaveLength(2);
      expect(calls.findIndex((c) => c.label.includes("packages"))).toBeLessThan(
        calls.findIndex((c) => c.label.includes("llamafactory")),
      );
      expect(logs.some((l) => l.startsWith("ok friday-train-llamafactory: installed"))).toBe(true);
    });

    it("a failed install is a notice with a repair and never fails the run (only --strict turns it into one)", () => {
      const soft = run(["--envs", "brain"], {}, 1);
      expect(soft.result.code).toBe(0);
      const notice = soft.notices.find((n) => n.id === "tool:training-llamafactory");
      expect(notice?.repair).toBe("npm run setup:training");
      expect(soft.logs.some((l) => l.startsWith("NOTE friday-train-llamafactory"))).toBe(true);
      const strict = run(["--envs", "brain", "--strict"], {}, 1);
      expect(strict.result.code).toBe(1);
    });

    it("is not part of the plan of a PC with a small card or no card, with no line and a decision on record", () => {
      for (const gpus of [
        [],
        [{ vendor: "nvidia", driver: "610.12", computeCap: 7.5, vramTotalMb: 6144 }],
      ]) {
        const { calls, result, logs } = run([], { gpus });
        expect(lfCalls(calls)).toEqual([]);
        expect(logs.join("\n")).not.toMatch(/llamafactory|SKIP|skipped/i);
        expect(result.decisions.map((d: { id: string }) => d.id)).toContain(
          "friday-train-llamafactory",
        );
      }
      const small = run([], {
        gpus: [{ vendor: "nvidia", driver: "610.12", computeCap: 8.6, vramTotalMb: 6144 }],
      });
      expect(
        small.result.decisions.find((d: { id: string }) => d.id === "friday-train-llamafactory")
          ?.reason,
      ).toMatch(/needs an NVIDIA card with 11\.7 GB video memory/);
    });

    it("is left out by FRIDAY_SETUP_LLAMAFACTORY=0 and when the brain environment is not part of the run", () => {
      expect(
        lfCalls(run(["--envs", "brain"], { env: { FRIDAY_SETUP_LLAMAFACTORY: "0" } }).calls),
      ).toEqual([]);
      expect(lfCalls(run(["--envs", "voice"]).calls)).toEqual([]);
      expect(lfCalls(run(["--envs", "lite"]).calls)).toEqual([]);
    });
  });
});

describe("the llama.cpp converter's modules", () => {
  const files = { "conversion/__init__.py": "a = 1\n", "gguf-py/gguf/__init__.py": "b = 2\n" };
  const manifest = {
    ggufConvert: {
      tag: "b12230",
      script: "training/tools/convert_lora_to_gguf.py",
      scriptSha256: sha("# script\n"),
      siblings: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])),
    },
  };
  const tools = () => path.join(root, "training", "tools");
  /** An exec that plays fetch-file --bundle: it writes the listed files with `contents`. */
  const bundler =
    (contents: Record<string, string>, calls: string[][] = []) =>
    (_label: string, args: string[]) => {
      calls.push(args);
      if (args.includes("--bundle")) {
        const list = JSON.parse(readFileSync(args[args.indexOf("--bundle") + 1] as string, "utf8"));
        for (const rel of Object.keys(list)) {
          if (!(rel in contents)) continue;
          const out = path.join(tools(), ...rel.split("/"));
          mkdirSync(path.dirname(out), { recursive: true });
          writeFileSync(out, contents[rel] as string);
        }
        return { status: 0 };
      }
      writeFileSync(args[args.indexOf("--out") + 1] as string, "# script\n");
      return { status: 0 };
    };

  it("fetches the script and then every pinned module in one bundle call from the pinned tag", () => {
    const calls: string[][] = [];
    const out = kit.ensureConvertScript(manifest, root, { exec: bundler(files, calls) });
    expect(out.status).toBe("downloaded");
    expect(calls).toHaveLength(2);
    const bundle = calls[1] as string[];
    expect(bundle[bundle.indexOf("--base-url") + 1]).toBe(
      "https://raw.githubusercontent.com/ggml-org/llama.cpp/b12230",
    );
    expect(bundle[bundle.indexOf("--out-dir") + 1]).toBe(tools());
    expect(readFileSync(path.join(tools(), "conversion", "__init__.py"), "utf8")).toBe("a = 1\n");
    expect(existsSync(path.join(tools(), ".siblings.json"))).toBe(false);
    const again = kit.ensureConvertScript(manifest, root, {
      exec: () => {
        throw new Error("everything is in place, nothing may download");
      },
    });
    expect(again.status).toBe("kept");
  });

  it("removes a module that does not match its pin and reports the failure", () => {
    const out = kit.ensureConvertScript(manifest, root, {
      exec: bundler({ ...files, "conversion/__init__.py": "tampered\n" }),
    });
    expect(out.status).toBe("failed");
    expect(out.reason).toMatch(/1 converter module file\(s\) are missing or do not match/);
    expect(existsSync(path.join(tools(), "conversion", "__init__.py"))).toBe(false);
  });

  it("a script that is already there still gets its missing modules", () => {
    kit.ensureConvertScript(manifest, root, { exec: bundler(files) });
    rmSync(path.join(tools(), "gguf-py"), { recursive: true });
    const calls: string[][] = [];
    expect(kit.ensureConvertScript(manifest, root, { exec: bundler(files, calls) }).status).toBe(
      "downloaded",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--bundle");
  });

  it("a manifest without a module list changes nothing (the old shape)", () => {
    const { siblings: _drop, ...bare } = manifest.ggufConvert;
    expect(kit.ensureConvertSiblings({ ggufConvert: bare }, root).status).toBe("none");
  });

  it("the real manifest pins both packages the script imports, and no convert_hf_to_gguf.py", () => {
    const siblings = real.ggufConvert.siblings as Record<string, string>;
    const names = Object.keys(siblings);
    expect(names).toContain("conversion/__init__.py");
    expect(names).toContain("conversion/base.py");
    expect(names).toContain("gguf-py/gguf/__init__.py");
    expect(names).toContain("gguf-py/gguf/constants.py");
    expect(names.every((n) => /^(conversion|gguf-py\/gguf)\/[\w.]+\.py$/.test(n))).toBe(true);
    expect(names.some((n) => n.includes("convert_hf_to_gguf"))).toBe(false);
    for (const value of Object.values(siblings)) expect(value).toMatch(/^[0-9a-f]{64}$/);
    const digest = createHash("sha256")
      .update(
        names
          .sort()
          .map((n) => `${siblings[n]}  ${n}\n`)
          .join(""),
      )
      .digest("hex");
    expect(digest).toBe(real.ggufConvert.bundleSha256);
    const py = readFileSync(path.join(repo, "kernel", "finetune_lora.py"), "utf8");
    expect(py).toContain(`CONVERT_BUNDLE_SHA256: str | None = "${digest}"`);
  });
});

describe("fetch-file --bundle", () => {
  const list = (body: unknown) => {
    const file = path.join(root, "list.json");
    writeFileSync(file, JSON.stringify(body));
    return file;
  };
  const run = (extra: string[]) => {
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    return fetchFile.main(extra).finally(() => err.mockRestore());
  };
  const base = [
    "--base-url",
    "https://example.invalid/x",
    "--out-dir",
    path.join(tmpdir(), "nowhere"),
  ];

  it("refuses a list with an unsafe path, a bad hash, a plain-http base or nothing in it", async () => {
    const ok = "a".repeat(64);
    for (const body of [{ "../x.py": ok }, { "/abs.py": ok }, { "a.py": "xyz" }, {}]) {
      expect(await run(["--bundle", list(body), ...base])).toBe(2);
    }
    expect(
      await run(["--bundle", list({ "a.py": ok }), "--base-url", "http://x", "--out-dir", root]),
    ).toBe(2);
    expect(await run(["--bundle", path.join(root, "missing.json"), ...base])).toBe(2);
  });

  it("skips a file that already matches and reports success without any network", async () => {
    vi.stubEnv("HTTPS_PROXY", "");
    vi.stubEnv("https_proxy", "");
    vi.stubEnv("ALL_PROXY", "");
    vi.stubEnv("all_proxy", "");
    try {
      writeFileSync(path.join(root, "a.py"), "x = 1\n");
      const code = await run([
        "--bundle",
        list({ "a.py": sha("x = 1\n") }),
        "--base-url",
        "https://example.invalid/x",
        "--out-dir",
        root,
      ]);
      expect(code).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
