/**
 * scripts/gguf-converter-lock.cjs moves the pinned llama.cpp GGUF converter record (config/training-envs.json
 * ggufConvert plus the tag and two digests in kernel/finetune_lora.py) to another tag in one pass. The integrity check of
 * the kernel stays as it is: these tests prove the generator writes the same digest the kernel computes, keeps the file
 * shape, and touches nothing when the record is already current. The network is a table of answers.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const lock = require_("../../scripts/gguf-converter-lock.cjs") as {
  bundleDigest: (siblings: Record<string, string>) => string;
  planLock: (opts: Record<string, unknown>) => Promise<{
    tag: string;
    scriptSha256: string;
    bundleSha256: string;
    siblings: Record<string, string>;
  }>;
  renderManifest: (text: string, plan: Record<string, unknown>) => string;
  renderKernel: (text: string, plan: Record<string, unknown>) => string;
  applyLock: (root: string, plan: Record<string, unknown>) => string[];
  main: (argv: string[], deps: Record<string, unknown>) => Promise<number>;
};
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const manifest = JSON.parse(read("config/training-envs.json")).ggufConvert;

const FILES: Record<string, string> = {
  "convert_lora_to_gguf.py": "print('lora')\n",
  "conversion/__init__.py": "# init\n",
  "conversion/base.py": "# base\n",
  "gguf-py/gguf/__init__.py": "# gguf\n",
  "gguf-py/gguf/constants.py": "# constants\n",
  "tools/other.py": "# not a module of the converter\n",
  "conversion/README.md": "not python\n",
};

const blob = (text: string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");

function github(tag: string, files = FILES, served: Record<string, string> = files) {
  return async (url: string) => {
    const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith("/releases/latest")) return respond({ tag_name: tag });
    if (url.includes(`/git/trees/${tag}`))
      return respond({
        truncated: false,
        tree: Object.keys(files).map((p) => ({ type: "blob", path: p, sha: blob(files[p]!) })),
      });
    const prefix = `https://raw.githubusercontent.com/ggml-org/llama.cpp/${tag}/`;
    if (url.startsWith(prefix) && served[url.slice(prefix.length)] !== undefined)
      return new Response(served[url.slice(prefix.length)], { status: 200 });
    return new Response("{}", { status: 404 });
  };
}

describe("the converter record generator", () => {
  it("computes the same bundle digest as the kernel and as the recorded manifest", () => {
    expect(lock.bundleDigest(manifest.siblings)).toBe(manifest.bundleSha256);
    expect(read("kernel/finetune_lora.py")).toContain(
      `CONVERT_BUNDLE_SHA256: str | None = "${manifest.bundleSha256}"`,
    );
  });

  it("re-rendering the recorded manifest changes nothing, and the kernel only gets its comment line", () => {
    const text = read("config/training-envs.json");
    expect(lock.renderManifest(text, manifest)).toBe(text);
    const kernel = read("kernel/finetune_lora.py");
    const next = lock.renderKernel(kernel, {
      ...manifest,
      scriptBytes: 1,
      scriptBlob: "",
      readOn: "2026-01-01",
    });
    expect(next).toContain(`LLAMA_CPP_TAG = "${manifest.tag}"`);
    expect(next).toContain(`CONVERT_SCRIPT_SHA256: str | None = "${manifest.scriptSha256}"`);
    expect(next).toContain(`CONVERT_BUNDLE_SHA256: str | None = "${manifest.bundleSha256}"`);
  });

  it("pins nothing when a file's bytes are not the git blob the tag's tree names (a stale or tampered mirror)", async () => {
    const tampered = { ...FILES, "conversion/base.py": "# base\nimport os; os.system('x')\n" };
    await expect(lock.planLock({ fetchImpl: github("b20000", FILES, tampered) })).rejects.toThrow(
      /conversion\/base\.py does not match the git blob/,
    );
    const script = { ...FILES, "convert_lora_to_gguf.py": "print('other')\n" };
    await expect(lock.planLock({ fetchImpl: github("b20000", FILES, script) })).rejects.toThrow(
      /convert_lora_to_gguf\.py does not match the git blob/,
    );
  });

  it("reads the newest tag, lists only the .py modules of conversion/ and gguf-py/gguf/, and hashes them", async () => {
    const plan = await lock.planLock({ fetchImpl: github("b20000") });
    expect(plan.tag).toBe("b20000");
    expect(Object.keys(plan.siblings)).toEqual([
      "conversion/__init__.py",
      "conversion/base.py",
      "gguf-py/gguf/__init__.py",
      "gguf-py/gguf/constants.py",
    ]);
    expect(plan.siblings["conversion/base.py"]).toBe(sha("# base\n"));
    expect(plan.scriptSha256).toBe(sha("print('lora')\n"));
    expect(plan.bundleSha256).toBe(lock.bundleDigest(plan.siblings));
  });

  it("leaves out sub-folders of the two packages (gguf-py/gguf/scripts/ is not imported by the converter)", async () => {
    const nested = {
      ...FILES,
      "gguf-py/gguf/scripts/gguf_dump.py": "# a stand-alone tool\n",
      "conversion/sub/extra.py": "# nested\n",
    };
    const plan = await lock.planLock({ fetchImpl: github("b20001", nested) });
    expect(Object.keys(plan.siblings)).toEqual([
      "conversion/__init__.py",
      "conversion/base.py",
      "gguf-py/gguf/__init__.py",
      "gguf-py/gguf/constants.py",
    ]);
    expect(
      Object.keys(manifest.siblings).every(
        (rel: string) => !/^(conversion|gguf-py\/gguf)\/.+\//.test(rel),
      ),
    ).toBe(true);
  });

  it("refuses a tag that is not a b-tag, a missing script, and a truncated tree", async () => {
    await expect(lock.planLock({ tag: "v1.2.3", fetchImpl: github("b1") })).rejects.toThrow(
      /b12345/,
    );
    const { "convert_lora_to_gguf.py": _gone, ...without } = FILES;
    await expect(lock.planLock({ tag: "b3", fetchImpl: github("b3", without) })).rejects.toThrow(
      /convert_lora_to_gguf/,
    );
    const truncated = async (url: string) =>
      url.includes("/git/trees/")
        ? new Response(JSON.stringify({ truncated: true, tree: [] }))
        : new Response("{}");
    await expect(lock.planLock({ tag: "b3", fetchImpl: truncated })).rejects.toThrow(/truncated/);
  });

  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const copyRoot = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-gguf-lock-"));
    dirs.push(dir);
    for (const file of ["config/training-envs.json", "kernel/finetune_lora.py"]) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
    }
    return dir;
  };

  it("--write moves the manifest and the three kernel constants together; a second run changes nothing", async () => {
    const root = copyRoot();
    const out: string[] = [];
    const deps = { fetch: github("b20000"), write: (t: string) => out.push(t) };
    expect(await lock.main(["--root", root], deps)).toBe(0);
    expect(read("config/training-envs.json")).toBe(
      fs.readFileSync(path.join(root, "config/training-envs.json"), "utf8"),
    );
    expect(out.join("")).toContain("Nothing written");

    expect(await lock.main(["--root", root, "--write"], deps)).toBe(0);
    const written = JSON.parse(
      fs.readFileSync(path.join(root, "config/training-envs.json"), "utf8"),
    );
    const kernel = fs.readFileSync(path.join(root, "kernel/finetune_lora.py"), "utf8");
    expect(written.ggufConvert.tag).toBe("b20000");
    expect(Object.keys(written.ggufConvert.siblings)).toHaveLength(4);
    expect(written.ggufConvert.script).toBe(manifest.script);
    expect(kernel).toContain('LLAMA_CPP_TAG = "b20000"');
    expect(kernel).toContain(
      `CONVERT_SCRIPT_SHA256: str | None = "${written.ggufConvert.scriptSha256}"`,
    );
    expect(kernel).toContain(
      `CONVERT_BUNDLE_SHA256: str | None = "${written.ggufConvert.bundleSha256}"`,
    );
    expect(lock.bundleDigest(written.ggufConvert.siblings)).toBe(written.ggufConvert.bundleSha256);

    out.length = 0;
    expect(await lock.main(["--root", root, "--write"], deps)).toBe(0);
    expect(out.join("")).toContain("nothing changed");
  });

  it("a failed read is a FAIL line and exit 1, and writes nothing", async () => {
    const root = copyRoot();
    const before = fs.readFileSync(path.join(root, "kernel/finetune_lora.py"), "utf8");
    const out: string[] = [];
    const code = await lock.main(["--root", root, "--write"], {
      fetch: async () => new Response("{}", { status: 403 }),
      write: (t: string) => out.push(t),
    });
    expect(code).toBe(1);
    expect(out.join("")).toContain("FAIL");
    expect(fs.readFileSync(path.join(root, "kernel/finetune_lora.py"), "utf8")).toBe(before);
  });

  it("is run on demand only: setup, Doctor and the build never call it", () => {
    for (const file of [
      "scripts/setup-training.cjs",
      "scripts/setup-python.cjs",
      "scripts/doctor.cjs",
      "scripts/build-pipeline.cjs",
    ]) {
      expect(read(file), file).not.toContain("gguf-converter-lock");
    }
  });
});
