/**
 * A model the download registered under its catalog id (a GGUF or a repo
 * snapshot, no engine tag) shows as installed, and Delete removes exactly what
 * the download created: the registration, the folder under the models root and
 * the runner link. Nothing outside the models root is ever touched.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { modelCatalog, registryTag } from "../../src/lib/friday/model-catalog";
import { installedSpecsFor } from "../../src/lib/friday/models-engine";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const dl = require_(path.join(root, "electron/model-download.cjs"));

describe("installed state follows what the download registered", () => {
  const untagged = modelCatalog.find((m) => m.kind === "local" && !registryTag(m))!;

  it("marks an untagged row installed from its catalog-id tag, with or without :latest", () => {
    expect(untagged).toBeTruthy();
    for (const tag of [untagged.id, `${untagged.id}:latest`, untagged.id.toUpperCase()]) {
      expect(installedSpecsFor(tag).map((m) => m.id)).toContain(untagged.id);
    }
  });

  it("does not mark a different row for an unrelated tag", () => {
    expect(installedSpecsFor("no-such-model:latest")).toEqual([]);
  });

  it("keeps tagged rows matching by their own tag only", () => {
    const tagged = modelCatalog.find((m) => registryTag(m))!;
    expect(installedSpecsFor(registryTag(tagged)!).map((m) => m.id)).toContain(tagged.id);
  });
});

describe("removeDownloaded", () => {
  const tmp = () => mkdtempSync(path.join(tmpdir(), "friday-rm-"));

  it("removes the registration and the model folder, and reports both", async () => {
    const base = tmp();
    const models = path.join(base, "models");
    mkdirSync(path.join(models, "qwen3-8b"), { recursive: true });
    writeFileSync(path.join(models, "qwen3-8b", "m.gguf"), "x");
    mkdirSync(path.join(models, "other"), { recursive: true });
    const deleted: string[] = [];
    const res = await dl.removeDownloaded("qwen3-8b", {
      modelsRoot: models,
      ollamaDelete: async (t: string) => (deleted.push(t), { ok: true }),
    });
    expect(res).toEqual({ ok: true, removed: ["engine registration", "model files"] });
    expect(deleted).toEqual(["qwen3-8b"]);
    expect(existsSync(path.join(models, "qwen3-8b"))).toBe(false);
    expect(existsSync(path.join(models, "other"))).toBe(true);
    rmSync(base, { recursive: true, force: true });
  });

  it("reports nothing removed when nothing exists, and an engine refusal as a failure", async () => {
    const base = tmp();
    const absent = await dl.removeDownloaded("ghost", {
      modelsRoot: base,
      ollamaDelete: async () => ({ ok: false, error: "HTTP 404" }),
    });
    expect(absent).toEqual({ ok: true, removed: [] });
    const refused = await dl.removeDownloaded("ghost", {
      modelsRoot: base,
      ollamaDelete: async () => ({ ok: false, error: "disk busy" }),
    });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("disk busy");
    rmSync(base, { recursive: true, force: true });
  });

  it("refuses path-like ids and never follows a link out of the models root", async () => {
    const base = tmp();
    const models = path.join(base, "models");
    const outside = path.join(base, "outside");
    mkdirSync(models, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "keep.txt"), "x");
    const never = async () => ({ ok: true });
    for (const bad of ["../outside", "a/b", "", "..", "C:\\x"]) {
      expect((await dl.removeDownloaded(bad, { modelsRoot: models, ollamaDelete: never })).ok).toBe(
        false,
      );
    }
    try {
      symlinkSync(outside, path.join(models, "linked"), "dir");
      const res = await dl.removeDownloaded("linked", {
        modelsRoot: models,
        ollamaDelete: async () => ({ ok: false, error: "404" }),
      });
      expect(res.ok).toBe(false);
    } catch {
      /* symlinks unavailable on this machine */
    }
    expect(existsSync(path.join(outside, "keep.txt"))).toBe(true);
    rmSync(base, { recursive: true, force: true });
  });

  it("unregisters only repos the runner lists", async () => {
    const calls: string[] = [];
    const res = await dl.removeDownloaded("m", {
      modelsRoot: tmp(),
      ollamaDelete: async () => ({ ok: false, error: "404" }),
      repos: ["a/b", "c/d"],
      hf: {
        root: "r",
        listRegistered: () => ["a/b"],
        unregister: (_r: string, repo: string) => (calls.push(repo), true),
      },
    });
    expect(calls).toEqual(["a/b"]);
    expect(res).toEqual({ ok: true, removed: ["runner cache a/b"] });
  });
});
