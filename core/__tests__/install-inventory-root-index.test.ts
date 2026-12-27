import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

/* The one root index (<root>/inventory.json, schema 2): every item setup and the app installed, merged with setup's own
 * record (scripts/setup-ledger.cjs), so Install Manager, Models, chat and the environment registry read one truth and
 * nothing present is downloaded again. All pure fs in a temp folder. */

const require = createRequire(import.meta.url);
const inventory = require("../../electron/install-inventory.cjs");
const ledger = require("../../scripts/setup-ledger.cjs");
const library = require("../../electron/local-library.cjs");
const models = require("../../electron/models.cjs");
const envRegistry = require("../../scripts/env-registry.cjs");

let root = "";
const write = (rel: string, body: string | Buffer = "x") => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
};
const byId = (built: { items: { id: string }[] }, id: string) =>
  built.items.find((row) => row.id === id) as any;
const pythonRel = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";

/** The parts of buildInventory that would read this PC (Ollama store, OCR folder) are pinned to nothing. */
const quiet = { ollama: { held: [], store: "" }, ocr: { folder: "" } };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-index-"));
  write("runtime/pc-measure.json", JSON.stringify({ identity: { hash: "pc-a" } }));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("setup's record is merged into the root index", () => {
  it("attaches setup's state and note to the rows and finds an item where setup put it", () => {
    const pandoc = write("tools/pandoc/pandoc.exe", "bin");
    ledger.setItem(
      "tool:Pandoc",
      { state: "verified", stage: "toolkit", kind: "tool", version: "3.8" },
      { root },
    );
    ledger.recordInventory(
      "tool:Pandoc",
      { kind: "tool", version: "3.8", path: pandoc, home: "machine" },
      { root },
    );
    ledger.setItem(
      "tool:qpdf",
      { state: "failed", stage: "toolkit", kind: "tool", reason: "the download was cut off" },
      { root },
    );
    const built = inventory.buildInventory(root, {
      ...quiet,
      tools: [
        { id: "Pandoc", installed: false, manager: "winget", home: "machine" },
        { id: "qpdf", installed: false, manager: "winget", home: "machine" },
      ],
    });
    const pandocRow = byId(built, "Pandoc")!;
    expect(pandocRow).toMatchObject({
      installed: true,
      status: "Ready",
      foundBy: "setup",
      path: pandoc,
      version: "3.8",
    });
    expect(pandocRow.setup).toMatchObject({ state: "verified", status: "ok" });
    const qpdf = byId(built, "qpdf")!;
    expect(qpdf.installed).toBe(false);
    expect(qpdf.setup.note).toContain("the download was cut off");
    expect(built.setup).toMatchObject({ found: true, stale: false });
    expect(built.totals.setupNotes).toBe(1);
    expect(inventory.setupPathFor(root, "tool:Pandoc")).toBe(pandoc);
    expect(inventory.setupPathFor(root, "tool:qpdf")).toBeNull();
  });

  it("does not trust a recorded file that changed since setup, nor a record of another PC", () => {
    const file = write("tools/qpdf/qpdf.exe", "one");
    ledger.recordInventory(
      "tool:qpdf",
      { kind: "tool", version: "12", path: file, home: "machine" },
      { root },
    );
    fs.writeFileSync(file, "a longer body");
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(file, later, later);
    const changed = byId(
      inventory.buildInventory(root, { ...quiet, tools: [{ id: "qpdf", installed: false }] }),
      "qpdf",
    )!;
    expect(changed.installed).toBe(false);
    expect(changed.setup.status).toBe("changed");
    expect(inventory.setupPathFor(root, "tool:qpdf")).toBeNull();

    write("runtime/pc-measure.json", JSON.stringify({ identity: { hash: "pc-b" } }));
    const other = inventory.buildInventory(root, {
      ...quiet,
      tools: [{ id: "qpdf", installed: false }],
    });
    expect(other.setup.stale).toBe(true);
    expect(byId(other, "qpdf")!.setup).toBeUndefined();
  });

  it("lists a recorded item no scan knows as its own row (pip packages fold into the venv row)", () => {
    const libs = write("runtime/.venv/Lib/site-packages/nvidia/cublas/lib.dll", "dll");
    ledger.setItem(
      "package:cuda-libs",
      { state: "verified", kind: "package", version: "12.9" },
      { root },
    );
    ledger.recordInventory(
      "package:cuda-libs",
      {
        kind: "package",
        version: "12.9",
        path: path.dirname(path.dirname(libs)),
        home: "friday-python-env",
      },
      { root },
    );
    ledger.setItem("pip:numpy", { state: "verified", kind: "package", version: "2.3" }, { root });
    const built = inventory.buildInventory(root, quiet);
    expect(byId(built, "package:cuda-libs")).toMatchObject({
      installed: true,
      status: "Ready",
      category: "Python package",
      home: "friday-python-env",
    });
    expect(byId(built, "pip:numpy")).toBeUndefined();
  });
});

describe("the whole root is indexed", () => {
  it("lists the llama.cpp engine, the training kits, the venv and the models Ollama holds, each in its home", () => {
    const dir = path.join(root, "runtime", "engines", "llama.cpp", "b9000-cuda");
    write(
      path.relative(root, path.join(dir, ".friday-engine.json")),
      JSON.stringify({ tag: "b9000", backend: "cuda" }),
    );
    write(
      path.relative(
        root,
        path.join(dir, process.platform === "win32" ? "llama-server.exe" : "llama-server"),
      ),
      "server",
    );
    write(`training/envs/friday-train-lite/${pythonRel}`, "py");
    write("training/envs/friday-train-lite/friday-env.json", JSON.stringify({ python: "3.12" }));
    write("training/envs/friday-train-voice/partial.txt", "x");
    write(`runtime/.venv/${pythonRel}`, "py");
    const built = inventory.buildInventory(root, {
      ...quiet,
      ollama: {
        held: [{ name: "qwen3.5:2b", size: 2048 }],
        store: path.join(os.tmpdir(), "elsewhere"),
      },
    });
    const engine = byId(built, "llama.cpp")!;
    expect(engine).toMatchObject({ category: "Engine", home: "friday-runtime", version: "b9000" });
    expect(engine.engine).toMatchObject({ tag: "b9000", backend: "cuda" });
    expect(byId(built, "training:friday-train-lite")).toMatchObject({
      installed: true,
      status: "Ready",
      home: "friday-training",
      version: "3.12",
    });
    expect(byId(built, "training:friday-train-voice")).toMatchObject({
      installed: false,
      status: "Incomplete",
    });
    expect(byId(built, "python-venv")).toMatchObject({
      installed: true,
      home: "friday-python-env",
    });
    expect(byId(built, "ollama:qwen3.5:2b")).toMatchObject({
      installed: true,
      home: "ollama-store",
      removedByDeleteAllData: false,
    });
    expect(built.schemaVersion).toBe(inventory.SCHEMA);
    expect(built.totals.byHome["friday-training"]).toBe(1);
    expect(built.totals.byHome["ollama-store"]).toBe(1);
  });

  it("names the Hindi OCR data FRIDAY keeps in its own tessdata folder", () => {
    const folder = path.join(root, "tessdata");
    write("tessdata/hin.traineddata", "h");
    write("tessdata/eng.traineddata", "e");
    const built = inventory.buildInventory(root, { ...quiet, ocr: { folder } });
    expect(byId(built, "ocr:tessdata")).toMatchObject({ installed: true, langs: ["eng", "hin"] });
  });

  it("every home has a producer", () => {
    const produced = new Set([
      "friday-python-env",
      "friday-runtime",
      "friday-training",
      "friday-models",
      "friday-speech",
      "machine",
      "ollama-store",
      "npm-global",
      // toolkitRows: one row per toolkit of the Tools page.
      "friday-toolkits",
    ]);
    expect(new Set(Object.keys(inventory.HOMES))).toEqual(produced);
  });
});

describe("only whole folders are Ready", () => {
  it("layout folders are not models, a half speech size is not Ready, a whole one is", () => {
    fs.mkdirSync(path.join(root, "models", "wake"), { recursive: true });
    fs.mkdirSync(path.join(root, "models", "configs"), { recursive: true });
    write("cache/stt/small/config.json", "{}");
    write("cache/stt/medium/model.bin.incomplete", "x");
    write("cache/stt/large-v3-turbo/config.json", "{}");
    write("cache/stt/large-v3-turbo/model.bin", "weights");
    const built = inventory.buildInventory(root, { ...quiet, ledger: null, folderPin: () => null });
    expect(byId(built, "wake")).toBeUndefined();
    expect(byId(built, "configs")).toBeUndefined();
    expect(byId(built, "stt-small")).toMatchObject({ installed: false, status: "Incomplete" });
    expect(byId(built, "stt-medium")).toMatchObject({ installed: false, status: "Downloading" });
    expect(byId(built, "stt-large-v3-turbo")).toMatchObject({ installed: true, status: "Ready" });
    expect(
      built.items.filter(
        (row: { category: string; installed: boolean }) =>
          row.category === "Speech" && row.installed,
      ),
    ).toHaveLength(1);
  });
});

describe("reading the index", () => {
  it("rebuilds an index written for another folder and says so, and keeps the last scan's tool rows", () => {
    inventory.writeInventory(
      root,
      { tools: [{ id: "git", installed: true, version: "2.50", manager: "winget" }], at: 1 },
      quiet,
    );
    const file = path.join(root, inventory.FILE);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(
      file,
      JSON.stringify({ ...saved, root: path.join(os.tmpdir(), "other-friday") }),
    );
    const read = inventory.readIndex(root, quiet);
    expect(read.notice).toContain("another folder");
    // The notice reaches the renderer: it names no absolute path of this PC.
    expect(read.notice).not.toContain("other-friday");
    expect(read.notice).not.toContain(os.tmpdir());
    expect(read.inventory.root).toBe(root);
    const again = inventory.readIndex(root, { ...quiet, rebuild: true });
    expect(again.notice).toBe("setup has not recorded anything in this FRIDAY folder");
  });

  it("writes the index on first read when none exists, and keeps tool rows of the last scan on a rebuild", () => {
    expect(fs.existsSync(path.join(root, inventory.FILE))).toBe(false);
    expect(inventory.readIndex(root, quiet).inventory.schemaVersion).toBe(2);
    inventory.writeInventory(
      root,
      { tools: [{ id: "git", installed: true, version: "2.50" }], at: 1 },
      quiet,
    );
    const rebuilt = inventory.readIndex(root, { ...quiet, rebuild: true }).inventory;
    expect(byId(rebuilt, "git")).toMatchObject({ installed: true, version: "2.50" });
  });

  it("a kept tool row starts from what the scan found: a setup record that is gone no longer leaves it Ready", () => {
    const pandoc = write("tools/pandoc/pandoc.exe", "bin");
    ledger.recordInventory(
      "tool:Pandoc",
      { kind: "tool", version: "3.8", path: pandoc, home: "machine" },
      { root },
    );
    const first = inventory.writeInventory(
      root,
      { tools: [{ id: "Pandoc", installed: false, manager: "winget", home: "machine" }], at: 1 },
      quiet,
    ).inventory;
    expect(byId(first, "Pandoc")).toMatchObject({ installed: true, foundBy: "setup" });
    fs.rmSync(pandoc);
    const rebuilt = inventory.readIndex(root, { ...quiet, rebuild: true }).inventory;
    const row = byId(rebuilt, "Pandoc");
    expect(row.installed).toBe(false);
    expect(row.status).toBe("Missing");
    expect(row.foundBy).toBeUndefined();
    expect(row.setup.status).toBe("missing");
    expect(row.setup.note).toContain("files are gone");
    expect(inventory.scrubbedIndex(rebuilt, root).items.some((item: any) => item.scanState)).toBe(
      false,
    );
  });

  it("an index of schema 1 is rebuilt as schema 2 and keeps its tool rows", () => {
    fs.writeFileSync(
      path.join(root, inventory.FILE),
      JSON.stringify({
        schemaVersion: 1,
        root,
        items: [
          {
            id: "git",
            category: "Tool",
            installed: true,
            status: "Ready",
            version: "2.50",
            manager: "winget",
            home: "machine",
          },
          {
            id: "old-model",
            category: "Model",
            installed: true,
            status: "Ready",
            manager: "files",
            home: "friday-models",
          },
        ],
      }),
    );
    const read = inventory.readIndex(root, quiet).inventory;
    expect(read.schemaVersion).toBe(2);
    expect(byId(read, "git")).toMatchObject({ installed: true, version: "2.50", source: "scan" });
    expect(byId(read, "old-model")).toBeUndefined();
  });

  it("the renderer copy carries no absolute path of this PC", () => {
    write(`runtime/.venv/${pythonRel}`, "py");
    const built = inventory.buildInventory(root, quiet);
    const clean = inventory.scrubbedIndex(built, root);
    expect(clean.root).toBe("<root>");
    expect(byId(clean, "python-venv")!.path).toBe("runtime/.venv");
    expect(JSON.stringify(clean)).not.toContain(root);
  });
});

describe("Ollama's models are read offline from its own store", () => {
  const blob = (store: string, body: string) => {
    const digest = `sha256:${crypto.createHash("sha256").update(body).digest("hex")}`;
    const file = path.join(store, "blobs", digest.replace(":", "-"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    return { digest, size: Buffer.byteLength(body) };
  };
  const manifest = (
    store: string,
    model: string,
    tag: string,
    layers: { digest: string; size: number }[],
  ) => {
    const file = path.join(store, "manifests", "registry.ollama.ai", "library", model, tag);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ config: layers[0], layers: layers.slice(1) }));
  };

  it("a model counts only with every blob whole, and the Models page lists it installed while Ollama is stopped", () => {
    const store = path.join(root, "ollama");
    const config = blob(store, "{}");
    const weights = blob(store, "gguf-weights");
    manifest(store, "qwen3.5", "2b", [config, weights]);
    manifest(store, "llama3", "8b", [config, { digest: `sha256:${"a".repeat(64)}`, size: 9 }]);
    const held = library.ollamaHeldFromManifests({ OLLAMA_MODELS: store });
    expect(held.map((row: { name: string }) => row.name)).toEqual(["qwen3.5:2b"]);
    expect(held[0].size).toBe(weights.size);
    expect(library.ollamaStoreDir({ OLLAMA_MODELS: store })).toBe(store);
    expect(library.ollamaHeldFromManifests({ OLLAMA_MODELS: path.join(root, "none") })).toBeNull();

    const offline = models.ollamaProviderModels({ online: false, models: [] }, { held });
    expect(offline).toHaveLength(1);
    expect(offline[0]).toMatchObject({
      id: "qwen3.5:2b",
      provider: "ollama",
      offline: true,
      state: "Ollama not running",
    });
    const online = models.ollamaProviderModels(
      { online: true, models: [{ id: "live" }] },
      { held },
    );
    expect(online).toEqual([{ id: "live" }]);
  });
});

describe("the environment registry knows what setup installed", () => {
  const fakeLlama = (build: unknown, marker: unknown) => ({
    installedBuild: () => build,
    engineDir: () => "",
    orderedFolders: () => (marker ? [{ marker }] : []),
  });

  it("reads the llama.cpp build in use from its folder marker", () => {
    const ready = envRegistry.indexProbes.probeLlamaCpp(root, {
      llama: fakeLlama(
        { server: "/x/llama-server", backend: "cuda", trusted: true },
        { tag: "b13524", backend: "cuda" },
      ),
    });
    expect(ready).toMatchObject({
      id: "llama.cpp",
      health: "ready",
      backend: "cuda",
      version: "b13524",
      optional: true,
    });
    expect(envRegistry.REPAIRS["llama.cpp"]).toBeTruthy();
    const missing = envRegistry.indexProbes.probeLlamaCpp(root, {
      llama: fakeLlama(null, null),
      needed: true,
    });
    expect(missing).toMatchObject({ health: "missing", optional: false });
    expect(missing.detail).toContain("engines phase");
  });

  it("sums up speech weights, training kits and the CUDA libraries from the root index", () => {
    const rows = envRegistry.indexProbes.probeIndexed(root, {
      inventory: {
        schemaVersion: 2,
        items: [
          { id: "stt-large-v3-turbo", category: "Speech", installed: true },
          { id: "stt-small", category: "Speech", installed: false },
          { id: "training:friday-train-lite", category: "Training kit", installed: true },
          { id: "package:cuda-libs", category: "Python package", installed: true, version: "12.9" },
        ],
      },
    });
    const of = (id: string) => rows.find((row: { id: string }) => row.id === id);
    expect(of("speech-runtime")).toMatchObject({ health: "ready", optional: true });
    expect(of("speech-runtime").detail).toContain("large-v3-turbo");
    expect(of("speech-runtime").detail).toContain("not whole: small");
    expect(of("training-kit")).toMatchObject({ health: "ready" });
    expect(of("cuda-libs")).toMatchObject({ health: "ready", version: "12.9" });
  });

  it("reads Hindi from FRIDAY's tessdata folder with the OCR's own rule", () => {
    const local = path.join(root, "local");
    const folder = path.join(local, "FRIDAY", "tools", "tessdata");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "hin.traineddata"), "h");
    const seen: unknown[] = [];
    const run = (_exe: string, _args: string[], opts: { env: { TESSDATA_PREFIX?: string } }) => {
      seen.push(opts.env.TESSDATA_PREFIX);
      return 'List of available languages in "x" (3):\nhin\neng\nosd';
    };
    // The folder is the one the OCR resolves (LOCALAPPDATA\FRIDAY\tools\tessdata on Windows).
    expect(
      require("../../electron/diagram-ocr.cjs").userTessdataDir({ LOCALAPPDATA: "C:\\L" }, "win32"),
    ).toBe("C:\\L\\FRIDAY\\tools\\tessdata");
    const found = envRegistry.indexProbes.fridayTessdataLangs("tesseract", run, { folder });
    expect(found.langs).toContain("hin");
    expect(seen).toEqual([folder]);
    expect(
      envRegistry.indexProbes.fridayTessdataLangs("tesseract", run, {
        folder: path.join(root, "none"),
      }),
    ).toBeNull();
    expect(
      envRegistry.indexProbes.fridayTessdataLangs("tesseract", run, { env: {}, platform: "linux" }),
    ).toBeNull();
  });
});

describe("the wiring", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");
  it("main serves one scrubbed inventory read, preload and the desktop type expose it", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('ipcMain.handle("inventory:read"');
    // Several who ask at once share one read of the disk; a forced one never takes an older answer.
    expect(main).toContain("if (!force && inventoryReading) return inventoryReading;");
    expect(main).toContain("await installInventory.readIndexAsync(root");
    expect(main).toContain("installInventory.scrubbedIndex(");
    expect(read("electron/preload.cjs")).toContain('ipcRenderer.invoke("inventory:read"');
    expect(read("src/lib/friday/desktop.ts")).toContain("inventoryRead?:");
  });
});
