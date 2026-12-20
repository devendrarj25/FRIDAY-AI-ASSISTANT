/**
 * Import and the Library never read a document on the Electron main thread: a PDF (OCR may wait a minute), an archive
 * (its PDFs reach the same OCR) and a large office file go through `extractAsync`, which runs them in a worker thread,
 * and the importer reads them after the copy, two at a time, while the event loop keeps turning.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

type Extracted = { kind?: string; text?: string; error?: string };
type ExtractAsync = (payload: { filename: string; bytes?: unknown }) => Promise<Extracted>;

const importer = require_("../../electron/importer.cjs") as {
  extractDocumentBeside: (
    target: string,
    source: string,
    o?: { extractAsync?: ExtractAsync },
  ) => Promise<void>;
  extractDocumentsBeside: (
    jobs: Array<{ target: string; source: string }>,
    o?: { extractAsync?: ExtractAsync },
  ) => Promise<void>;
  EXTRACT_CONCURRENCY: number;
};
const documents = require_("../../electron/document-extract.cjs") as {
  needsWorker: (payload: { filename?: string; bytes?: unknown }) => boolean;
  WORKER_BYTES: number;
  extractAsync: (p: Record<string, unknown>, o?: Record<string, unknown>) => Promise<Extracted>;
};
const paths = require_("../../electron/friday-paths.cjs") as {
  setRoot: (r: string | null) => void;
};
const library = require_("../../electron/library.cjs") as {
  ingestAsync: (
    payload: Record<string, unknown>,
    o?: { extractAsync?: ExtractAsync },
  ) => Promise<{ ok: boolean; item?: { id: string; text: string } }>;
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-extract-async-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  paths.setRoot(null);
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("which documents go to a worker", () => {
  it("a PDF, an archive and a large office file do; small text and a small sheet stay in place", () => {
    const big = Buffer.alloc(documents.WORKER_BYTES);
    expect(documents.needsWorker({ filename: "scan.PDF", bytes: Buffer.from("%PDF") })).toBe(true);
    expect(documents.needsWorker({ filename: "pack.zip", bytes: Buffer.from("PK") })).toBe(true);
    expect(documents.needsWorker({ filename: "pack.tar.gz", bytes: Buffer.from("x") })).toBe(true);
    expect(documents.needsWorker({ filename: "sheet.xlsx", bytes: big })).toBe(true);
    expect(documents.needsWorker({ filename: "sheet.xlsx", bytes: Buffer.from("PK") })).toBe(false);
    expect(documents.needsWorker({ filename: "notes.txt", bytes: big })).toBe(false);
    expect(documents.needsWorker({ filename: "scan.pdf" })).toBe(false);
  });

  it("a failed worker for an archive is an honest error result, never a throw", async () => {
    const failing = class {
      handlers: Record<string, (v?: unknown) => void> = {};
      constructor() {
        queueMicrotask(() => this.handlers["error"]?.(new Error("worker blew up")));
      }
      once(event: string, fn: (v?: unknown) => void) {
        this.handlers[event] = fn;
      }
      terminate() {}
    };
    const out = await documents.extractAsync(
      { filename: "pack.zip", bytes: Buffer.from("PK") },
      { WorkerClass: failing },
    );
    expect(out.text).toBe("");
    expect(out.error).toMatch(/not read/);
  });
});

describe("the importer reads documents off the main thread", () => {
  it("writes <file>.extracted.txt through extractAsync while the event loop keeps turning", async () => {
    const dir = temp();
    const source = path.join(dir, "tender.pdf");
    fs.writeFileSync(source, "%PDF-1.7");
    const target = path.join(dir, "placed.pdf");
    let turned = false;
    setImmediate(() => (turned = true));
    let sawTurn = false;
    await importer.extractDocumentBeside(target, source, {
      extractAsync: async (payload) => {
        expect(payload.filename).toBe("tender.pdf");
        await new Promise((r) => setTimeout(r, 5));
        sawTurn = turned;
        return { kind: "pdf", text: "scope of work" };
      },
    });
    expect(sawTurn).toBe(true);
    expect(fs.readFileSync(`${target}.extracted.txt`, "utf8")).toBe("scope of work");
  });

  it("reads at most EXTRACT_CONCURRENCY at once, every job once, and a failure writes nothing", async () => {
    const dir = temp();
    const jobs = Array.from({ length: 5 }, (_, i) => {
      const source = path.join(dir, `doc${i}.pdf`);
      fs.writeFileSync(source, "%PDF");
      return { source, target: path.join(dir, `out${i}.pdf`) };
    });
    let live = 0;
    let peak = 0;
    const seen: string[] = [];
    await importer.extractDocumentsBeside(jobs, {
      extractAsync: async ({ filename }) => {
        live += 1;
        peak = Math.max(peak, live);
        seen.push(filename);
        await new Promise((r) => setTimeout(r, 2));
        live -= 1;
        if (filename === "doc3.pdf") throw new Error("ocr failed");
        return { text: `text of ${filename}` };
      },
    });
    expect(peak).toBe(importer.EXTRACT_CONCURRENCY);
    expect(seen.sort()).toEqual(jobs.map((j) => path.basename(j.source)).sort());
    expect(fs.existsSync(`${jobs[3]?.target}.extracted.txt`)).toBe(false);
    expect(fs.readFileSync(`${jobs[0]?.target}.extracted.txt`, "utf8")).toBe("text of doc0.pdf");
  });

  it("no synchronous document read is left in the importer, and the library ingest handler is asynchronous", () => {
    const source = read("electron/importer.cjs");
    expect(source).not.toContain("documents.extract(");
    expect(source).toContain("await extractDocumentsBeside(extractJobs");
    expect(read("electron/main.cjs")).toContain("fridayLibrary.ingestAsync(payload || {})");
  });
});

describe("the Library reads an archive in a worker before it stores it", () => {
  it("ingestAsync hands a zip to extractAsync and keeps the text it gets", async () => {
    paths.setRoot(temp());
    const asked: string[] = [];
    const out = await library.ingestAsync(
      { name: "bundle.zip", bytes: Buffer.from("PK\u0003\u0004not-a-real-zip") },
      {
        extractAsync: async ({ filename }) => {
          asked.push(filename);
          return { kind: "archive", text: "inside the bundle" };
        },
      },
    );
    expect(asked).toEqual(["bundle.zip"]);
    expect(out.ok).toBe(true);
    expect(out.item?.text).toBe("inside the bundle");
  });

  it("a small text file is read in place with no worker", async () => {
    paths.setRoot(temp());
    const out = await library.ingestAsync(
      { name: "notes.txt", bytes: Buffer.from("hello library") },
      {
        extractAsync: async () => {
          throw new Error("no worker for a text file");
        },
      },
    );
    expect(out.item?.text).toBe("hello library");
  });

  it("hands the worker a Buffer of the stored bytes when IPC sends a plain array or a Uint8Array", async () => {
    paths.setRoot(temp());
    const seen: boolean[] = [];
    const extractAsync: ExtractAsync = async ({ bytes }) => {
      seen.push(Buffer.isBuffer(bytes) && (bytes as Buffer).length === 6);
      return { kind: "archive", text: "read in the worker" };
    };
    const asArray = await library.ingestAsync(
      { name: "a.zip", bytes: [80, 75, 3, 4, 1, 2] },
      { extractAsync },
    );
    const asView = await library.ingestAsync(
      { name: "b.zip", bytes: new Uint8Array([80, 75, 3, 4, 9, 9]) },
      { extractAsync },
    );
    expect(seen).toEqual([true, true]);
    expect(asArray.item?.text).toBe("read in the worker");
    expect(asView.item?.text).toBe("read in the worker");
  });
});

describe("the foreground title read", () => {
  it("shares a read that is still running, however long it runs, instead of starting a second PowerShell", () => {
    const source = read("electron/sense-feed.cjs");
    expect(source).toContain("(titlePending || Date.now() - titleReadAt < 1000)");
    expect(source).toMatch(/titlePending = false;\s*titleReadAt = Date\.now\(\);/);
  });
});
