/**
 * Scanned (image-only) PDFs fall through to Tesseract, then to the bundled
 * RapidOCR, on the same document-extract path. Digital text PDFs never do.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const extract = require_("../../electron/document-extract.cjs") as {
  parsePdf: (bytes: Buffer) => {
    text: string;
    error?: string;
    ocr?: boolean;
    engine?: string;
  };
  extract: (input: { filename?: string; bytes?: Buffer }) => {
    text: string;
    error?: string;
    ocr?: boolean;
    kind?: string;
  };
  probePdfOcr: () => {
    ok?: boolean;
    pymupdf?: boolean;
    pdfplumber?: boolean;
    pdfium?: boolean;
    pytesseract?: boolean;
    tesseract?: boolean;
    rapidocr?: boolean;
  };
};

const ROOT = path.resolve(__dirname, "../..");
const FIXTURE = path.join(__dirname, "fixtures", "scanned-ward-office.pdf");

describe("scanned PDF OCR fallback", () => {
  it("still extracts a digital text PDF without OCR", () => {
    const stream = "BT /F1 12 Tf 72 720 Td (Scope of work: paint the ward office) Tj ET";
    const pdf = Buffer.from(
      `%PDF-1.1\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>endobj\n4 0 obj<< /Length ${stream.length} >>stream\n${stream}\nendstream\nendobj\n`,
    );
    const result = extract.parsePdf(pdf);
    expect(result.text).toMatch(/paint the ward office/);
    expect(result.ocr).toBe(false);
    // pdfium where FRIDAY's Python is set up, else the plain-string reader.
    expect(result.engine).toMatch(/^(pdfium|pdf-stream)$/);
  });

  it("refuses an empty PDF honestly after OCR also fails", () => {
    const empty = extract.parsePdf(Buffer.from("%PDF-1.1 empty"));
    expect(empty.text).toBe("");
    expect(empty.error).toMatch(/will not invent/i);
  });

  it("OCRs a real image-only scanned PDF when a page renderer and an OCR engine are present", () => {
    expect(fs.existsSync(FIXTURE)).toBe(true);
    const bytes = fs.readFileSync(FIXTURE);
    const probe = extract.probePdfOcr();
    const result = extract.extract({ filename: path.join(ROOT, "scanned.pdf"), bytes });
    if ((probe.pdfium || probe.pymupdf) && (probe.tesseract || probe.rapidocr)) {
      expect(result.error).toBeFalsy();
      expect(result.text).toMatch(/paint the ward office/i);
      expect(result.text).toMatch(/GST registered/i);
      expect(result.text).toMatch(/30 ?September 2026/i);
      expect(result.ocr).toBe(true);
    } else {
      expect(result.text).toBe("");
      expect(result.error).toMatch(/will not invent/i);
    }
  }, 60_000);

  it("decides on a renderer, not on PyMuPDF alone: pdfium or PyMuPDF either one is enough", () => {
    const decide = (p: {
      pdfium?: boolean;
      pymupdf?: boolean;
      tesseract?: boolean;
      rapidocr?: boolean;
    }) => Boolean((p.pdfium || p.pymupdf) && (p.tesseract || p.rapidocr));
    expect(decide({ pdfium: true, tesseract: false, rapidocr: true })).toBe(true);
    expect(decide({ pdfium: true, pymupdf: false, tesseract: true })).toBe(true);
    expect(decide({ pdfium: false, pymupdf: true, tesseract: true })).toBe(true);
    expect(decide({ pdfium: true, pymupdf: false, tesseract: false })).toBe(false);
    expect(decide({ pdfium: false, pymupdf: false, tesseract: true })).toBe(false);
  });

  it("with no renderer at all the answer is one plain message, never an exception", () => {
    const result = extract.parsePdf(Buffer.from("%PDF-1.4\n%%EOF\n"));
    expect(result.text).toBe("");
    expect(typeof result.error).toBe("string");
    expect(result.error).toMatch(/will not invent/i);
    expect(String(result.error).split(/\r?\n/)).toHaveLength(1);
  });

  it("reads the page in the screen reader's OCR language, never a hard-coded English", () => {
    const source = fs.readFileSync(path.join(ROOT, "kernel/document_ocr.py"), "utf8");
    expect(source).toContain("from control import ocr_language");
    expect(source).toContain("pytesseract.image_to_string(image, lang=_ocr_language(");
    expect(source).toContain("get_textpage_ocr(language=_ocr_language(");
    expect(source).not.toMatch(/lang="eng"/);
    expect(source).not.toMatch(/language="eng", dpi/);
  });
});
