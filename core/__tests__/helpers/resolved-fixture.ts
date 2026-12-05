/**
 * The resolver's stored answers for every model file FRIDAY chooses, written the way `pin-resolver.resolve` stores them
 * (`<root>/cache/resolved.json`): the commit, the exact size and the SHA-256 that config and electron/voice-pins.cjs no
 * longer hold. Size is the file's `sizeHint`; commit and digest are stable fakes derived from the id. A test that wants the
 * "everything is resolved" world calls `seedResolved()`; one that wants another answer writes its own record.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const req = createRequire(import.meta.url);

const hex = (algo: string, text: string) => crypto.createHash(algo).update(text).digest("hex");

export const fakeSha = (id: string): string => hex("sha256", id);
export const fakeCommit = (repo: string): string => hex("sha1", repo);

type Entry = { id: string; repo: string; file: string; size: number; tag?: string | undefined };

function entriesOfPins(): Entry[] {
  const pins = req("../../../electron/voice-pins.cjs");
  const out: Entry[] = [];
  const table = (rows: Record<string, any>, repoOf: (key: string, pin: any) => string) => {
    for (const [key, pin] of Object.entries(rows || {})) {
      const repo = repoOf(key, pin);
      for (const [file, row] of Object.entries<any>(pin.files || {})) {
        const size = Number(row?.sizeHint) || Number(row?.bytes) || 0;
        if (size > 0) out.push({ id: `hf:${repo}:${file}`, repo, file, size });
      }
    }
  };
  table(pins.PINS, (k) => k);
  table(pins.PLAN_PINS, (k, p) => p.repo || k);
  table(pins.CANDIDATES, (k, p) => p.repo || k);
  for (const repo of pins.pinnedRepos() as string[]) {
    const pin = pins.pinForRepo(repo);
    for (const [file, row] of Object.entries<any>(pin?.files || {})) {
      const size = Number(row?.sizeHint) || Number(row?.bytes) || 0;
      if (size > 0) out.push({ id: `hf:${repo}:${file}`, repo, file, size });
    }
  }
  // The community conversions of the derived ears (voice-weights DERIVED_EARS `community`) are pins of their own.
  const derived = req("../../../electron/voice-weights.cjs").DERIVED_EARS as {
    community?: string;
  }[];
  for (const repo of new Set(derived.map((ear) => ear.community).filter(Boolean) as string[])) {
    const pin = pins.communityPinForRepo(repo);
    for (const [file, row] of Object.entries<any>(pin?.files || {})) {
      const size = Number(row?.sizeHint) || 0;
      if (size > 0) out.push({ id: `hf:${repo}:${file}`, repo, file, size });
    }
  }
  for (const [repo, row] of Object.entries<any>(pins.MIRROR_REPOS || {})) {
    const base = pins.PINS[row.of];
    for (const [file, f] of Object.entries<any>(base?.files || {}))
      out.push({ id: `hf:${repo}:${file}`, repo, file, size: Number(f.sizeHint) || 0 });
  }
  for (const [id, pin] of Object.entries<any>(pins.DATA_PINS || {}))
    for (const [file, f] of Object.entries<any>(pin.files || {}))
      out.push({
        id: `gh:k2-fsa/sherpa-onnx:${file}`,
        repo: "k2-fsa/sherpa-onnx",
        file,
        size: Number(f.sizeHint) || 0,
        tag: id === "espeak-ng-data" ? "tts-models" : undefined,
      });
  return out;
}

function entriesOfCore(): Entry[] {
  const core = req("../../../config/friday-core.json");
  const out: Entry[] = [];
  for (const v of core.variants) {
    // A FRIDAY Brain variant has no typed file list: its assembled file is the upstream GGUF it names.
    if (v.brain && v.upstream)
      out.push({
        id: `hf:${v.upstream.repo}:${v.upstream.file}`,
        repo: v.upstream.repo,
        file: v.upstream.file,
        size: Number(v.sizeHint) || 1280000000,
      });
    for (const f of v.files || [])
      out.push({
        id: `hf:${f.upstream.repo}:${f.upstream.file}`,
        repo: f.upstream.repo,
        file: f.upstream.file,
        size: Number(f.sizeHint),
      });
  }
  for (const row of core.candidates?.rows || [])
    for (const f of row.files)
      out.push({
        id: `hf:${row.repo}:${f.name}`,
        repo: row.repo,
        file: f.name,
        size: Number(f.sizeHint),
      });
  for (const a of core.runtime?.assets || [])
    out.push({
      id: `llamacpp:${a.id}`,
      repo: "ggml-org/llama.cpp",
      file: a.id,
      size: Number(a.sizeHint),
    });
  return out;
}

function entriesOfTiers(): Entry[] {
  const table = req("../../../config/chat-tiers.json");
  const out: Entry[] = [];
  for (const tier of table.tiers)
    for (const pin of [tier.fastPin, tier.bestPin, tier.upgrade]) {
      if (!pin?.gguf?.repo) continue;
      for (const f of [pin.gguf, pin.mmproj]) {
        if (!f?.file) continue;
        out.push({
          id: `hf:${pin.gguf.repo}:${f.file}`,
          repo: pin.gguf.repo,
          file: f.file,
          size: Number(f.sizeHint),
        });
      }
    }
  return out;
}

/** A resolver record the way it is stored. */
export function recordOf(entry: Entry, over: Record<string, unknown> = {}) {
  const commit = entry.tag || fakeCommit(entry.repo);
  return {
    resolvedAt: "2026-12-04T00:00:00.000Z",
    runId: "fixture",
    etag: null,
    lastModified: null,
    result: {
      id: entry.id,
      ok: true,
      version: commit,
      tag: commit,
      url: `https://huggingface.co/${entry.repo}/resolve/${commit}/${entry.file}`,
      sha256: fakeSha(entry.id),
      digestSource: "official",
      size: entry.size,
      source: "hf-file",
      ...over,
    },
  };
}

/**
 * What the resolver would hold once it has read the files the committed release manifest (config/friday-models.json)
 * copies: for each `copy` asset, the pinned repository file at one commit with the asset's own SHA-256 and exact size.
 * Seed it as `seedResolved(recordsOfManifest())` to get the world where the release plan and the resolved pin agree.
 */
export function recordsOfManifest(): Record<string, unknown> {
  const manifest = req("../../../config/friday-models.json");
  const out: Record<string, unknown> = {};
  for (const asset of manifest.assets || []) {
    if (asset.from?.recipe !== "copy") continue;
    const repo = String(asset.from.pin);
    const file = String(asset.from.file);
    const id = `hf:${repo}:${file}`;
    out[id] = recordOf({ id, repo, file, size: Number(asset.bytes) }, { sha256: asset.sha256 });
  }
  return out;
}

/** The stored answer of every engine wheel (`wheel:<dist>`, one cp312 file each, 20 MB), the shape `wheelRecord` reads. */
export function wheelRecords(size = 20_000_000): Record<string, unknown> {
  const engines = req("../../../electron/engine-install.cjs");
  const out: Record<string, unknown> = {};
  for (const dist of engines.WHEEL_DISTS as string[]) {
    const name = `${dist.replace(/-/g, "_")}-1.0.0-cp312-cp312-win_amd64.whl`;
    out[`wheel:${dist}`] = {
      resolvedAt: "2026-12-04T00:00:00.000Z",
      runId: "fixture",
      etag: null,
      lastModified: null,
      result: {
        id: `wheel:${dist}`,
        ok: true,
        version: "1.0.0",
        tag: null,
        url: `https://files.pythonhosted.org/packages/${name}`,
        sha256: fakeSha(`wheel:${dist}`),
        digestSource: "official",
        size,
        assetName: name,
        source: "pypi-wheel",
      },
    };
  }
  return out;
}

/** Write the store of one root. `extra` entries (by id) replace or add records. */
export function writeStore(root: string, extra: Record<string, unknown> = {}) {
  const entries: Record<string, unknown> = {};
  for (const e of [...entriesOfPins(), ...entriesOfCore(), ...entriesOfTiers()])
    if (e.size > 0) entries[e.id] = recordOf(e);
  Object.assign(entries, wheelRecords(), extra);
  fs.mkdirSync(path.join(root, "cache"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "cache", "resolved.json"),
    JSON.stringify({ schema: 1, entries }),
  );
}

/** Seed a temp root and point FRIDAY_ROOT at it; `restore()` puts everything back. */
export function seedResolved(extra: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-resolved-"));
  const saved = process.env["FRIDAY_ROOT"];
  writeStore(root, extra);
  process.env["FRIDAY_ROOT"] = root;
  const refresh = () => {
    req("../../../electron/voice-pins.cjs").refreshResolved();
    req("../../../electron/friday-core.cjs").refreshResolved();
  };
  refresh();
  return {
    root,
    refresh,
    restore() {
      if (saved === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = saved;
      refresh();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
