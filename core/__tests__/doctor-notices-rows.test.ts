/**
 * Doctor and environment rows that said NOTICE or SKIPPED although nothing was wrong (owner log 2026-11-28):
 *  - C4 FRIDAY Core weights not downloaded while Core is off by default;
 *  - C5 Tesseract Hindi pack missing in a console opened before setup wrote TESSDATA_PREFIX;
 *  - C6 CUDA 12 libraries "cannot be checked (no Python runtime yet)" with a venv in place;
 *  - C7 the Node.js update warning when the version had moved up;
 *  - C8 `BEHIND` pinned runners after setup updated Ollama;
 *  and the table text cut in the middle of a word.
 * Injected files and fake results: no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_("../../scripts/doctor-probes.cjs");
const upgrade = require_("../../scripts/running-tools-upgrade.cjs");
const runners = require_("../../scripts/runners-status.cjs");
const core = require_("../../electron/friday-core.cjs");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("C4: FRIDAY Core and the recall embedder are INFO: setup does not download them", () => {
  const stat = () => undefined; // nothing on disk
  const base = {
    root: path.join(path.sep, "friday"),
    ramGb: 32,
    freeDiskBytes: 400e9,
    required: true,
  };
  const WANT = "optional, not downloaded by setup; FRIDAY > Install Manager / Models adds them";

  it("coreOff turns every missing Core file and the recall embedder into an INFO row that is not a notice", () => {
    const rows = probes.coreRows({ ...base, coreOff: true, deps: { stat } });
    const weights = rows.filter((r: { name: string }) => r.name.startsWith("FRIDAY Core"));
    expect(weights.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toMatchObject({ ok: true, required: false, intentional: true });
      if (row.name.startsWith("FRIDAY Core (this PC)")) continue;
      expect(row).toMatchObject({ info: true, found: "not downloaded: optional", want: WANT });
    }
    const recall = rows.find((r: { name: string }) => r.name === "FRIDAY Recall embedder");
    expect(recall).toMatchObject({ ok: true, info: true, required: false, intentional: true });
    const out = probes.classifyChecks(rows);
    expect([out.blockers, out.notices, out.warned]).toEqual([[], [], []]);
  });

  it("without coreOff the old NOTICE shape is kept", () => {
    const rows = probes.coreRows({ ...base, deps: { stat } });
    for (const row of rows) expect(row).toMatchObject({ ok: false, required: true });
  });

  it("a Core file of the wrong size is INFO with the detail, never a notice or a repair", () => {
    const manifest = core.read();
    const variant = manifest.variants.find((v: { role?: string }) => v.role !== "embedder");
    const wrong = (file: string) => {
      const known = variant.files.find((f: { disk: string }) => f.disk === path.basename(file));
      return known ? { size: known.bytes - 1, isFile: () => true } : undefined;
    };
    const rows = probes.coreRows({ ...base, coreOff: true, deps: { stat: wrong } });
    const damaged = rows.filter((r: { found: string }) => /wrong size/.test(r.found));
    expect(damaged.length).toBeGreaterThan(0);
    for (const row of damaged) {
      expect(row).toMatchObject({ ok: true, info: true, required: false });
      expect(row.found).toMatch(/Install Manager/);
    }
    expect(probes.classifyChecks(rows).notices).toEqual([]);
  });

  it("the environment check passes coreOff and prints an INFO state for such a row", () => {
    const source = read("scripts/check-environment.cjs");
    expect(source).toContain("coreOff: true");
    expect(source).toMatch(/c\.info\s*\?\s*"INFO"/);
  });
});

describe("C5: the Tesseract Hindi pack is found in the FRIDAY tessdata folder and the user's variable", () => {
  it("lists this process's TESSDATA_PREFIX, the user's own value and the FRIDAY folder, once each", () => {
    const folders = probes.tessdataFolders({
      env: { TESSDATA_PREFIX: "C:\\a" },
      userPrefix: "C:\\a",
      localAppData: "C:\\Users\\me\\AppData\\Local",
    });
    expect(folders).toEqual(["C:\\a", "C:\\Users\\me\\AppData\\Local\\FRIDAY\\tools\\tessdata"]);
    expect(probes.tessdataFolders({})).toEqual([]);
  });

  it("is present when listed, or when hin.traineddata sits in one of the folders", () => {
    expect(probes.tesseractHindi({ langs: { hin: true } })).toEqual({
      present: true,
      listed: true,
      folder: "",
    });
    const folder = "C:\\Users\\me\\AppData\\Local\\FRIDAY\\tools\\tessdata";
    const seen: string[] = [];
    const found = probes.tesseractHindi({
      langs: { hin: false },
      folders: ["C:\\old", folder],
      exists: (file: string) => {
        seen.push(file);
        return file === `${folder}\\hin.traineddata`;
      },
    });
    expect(found).toEqual({ present: true, listed: false, folder });
    expect(seen[0]).toBe("C:\\old\\hin.traineddata");
    expect(
      probes.tesseractHindi({ langs: { hin: false }, folders: [folder], exists: () => false }),
    ).toEqual({ present: false, listed: false, folder: "" });
  });

  it("reads the user's registry value only on Windows", () => {
    const run = () => ({
      stdout: "    TESSDATA_PREFIX    REG_SZ    D:\\FRIDAY\\tools\\tessdata\r\n",
    });
    expect(probes.userEnvValue("TESSDATA_PREFIX", { run, platform: "win32" })).toBe(
      "D:\\FRIDAY\\tools\\tessdata",
    );
    expect(probes.userEnvValue("TESSDATA_PREFIX", { run, platform: "linux" })).toBe("");
    expect(
      probes.userEnvValue("X", {
        run: () => {
          throw new Error("no reg");
        },
        platform: "win32",
      }),
    ).toBe("");
  });

  it("the Hindi row is built from that answer", () => {
    const source = read("scripts/check-environment.cjs");
    expect(source).toContain("probes.tesseractHindi({");
    expect(source).toContain('probes.userEnvValue("TESSDATA_PREFIX")');
    expect(source).toContain("ok: hindi.present");
  });
});

describe("C6: the CUDA 12 libraries are probed with the venv Python", () => {
  it("falls back to the interpreter the environment check found, not to 'no Python runtime yet'", () => {
    const source = read("scripts/check-environment.cjs");
    const at = source.indexOf('name: "CUDA 12 libraries (cuBLAS, cuDNN)"');
    expect(at).toBeGreaterThan(0);
    const before = source.slice(Math.max(0, at - 1500), at);
    expect(before).toMatch(/explicitPython\(process\.env\.FRIDAY_PYTHON\) \|\|\s+pythonExecutable/);
  });
});

describe("C7: the Node.js update note tells the real before and after", () => {
  const lines = (row: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-upg-"));
    try {
      const file = path.join(dir, "result");
      writeFileSync(file, row);
      const out: string[] = [];
      upgrade.reportResult({ file, log: (line: string) => out.push(line) });
      return out;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("26.5.1 -> 26.12.1 although 26.13.1 was planned is progress, not a warning", () => {
    const out = lines("Node.js|26.5.1|26.13.1|0|26.12.1\n");
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("ok");
    expect(out[0]).not.toContain("WARN");
    expect(out[0]).not.toContain("did not take effect");
    expect(out[0]).toContain("Node.js moved from 26.5.1 to 26.12.1");
  });

  it("an unchanged version is still the warning, with the exit code and the one command", () => {
    const out = lines("Node.js|26.5.1|26.13.1|-1978335212|26.5.1\n");
    expect(out[0]).toContain("WARN");
    expect(out[0]).toContain("did not take effect");
  });

  it("an older version after the update is a warning too", () => {
    expect(lines("npm|12.4.0|12.5.0|0|12.2.0\n")[0]).toContain("WARN");
  });
});

describe("C8: a runner behind the newest release is information", () => {
  const behind = [
    {
      id: "ollama",
      name: "Ollama",
      installed: "v0.40.17",
      latest: "v0.40.19",
      action: "update",
      state: "behind",
    },
  ];

  it("the BEHIND row names the newer release and the one command that updates it with a health check", () => {
    const text = runners.format(behind);
    expect(text).toContain("BEHIND");
    expect(text).toContain("Ollama");
    expect(text).toContain("v0.40.19 is newer");
    expect(text).toContain(
      "node scripts/runners-status.cjs --update installs it with a health check",
    );
    // Nothing is pinned any more: no SHA-256 recording step is asked of the owner.
    expect(text).not.toContain("record its SHA-256");
  });

  it("the Doctor line says plainly that a runner behind is information, never a fault", () => {
    const line = runners.oneLine(behind);
    expect(line).toBe(
      "Local runners (informational, never a fault): Ollama v0.40.17 installed (newer v0.40.19)",
    );
    expect(runners.oneLine([])).toContain("informational");
  });
});

describe("table text is cut at a word, never in the middle of one", () => {
  it("clipWords keeps whole words and ends with an ellipsis only when something was cut", () => {
    const text = "4.9.1 (the locked wheel is 4.9.0) and more words after that";
    const cut = probes.clipWords(text, 30);
    expect(cut.length).toBeLessThanOrEqual(30);
    expect(cut.endsWith("…")).toBe(true);
    expect(text.startsWith(cut.slice(0, -1))).toBe(true);
    // the cut ends where a word ended in the text
    expect(text[cut.length - 1]).toBe(" ");
    expect(probes.clipWords("short", 30)).toBe("short");
    expect(probes.clipWords("a".repeat(50), 10).length).toBeLessThanOrEqual(10);
  });

  it("the environment table uses it", () => {
    expect(read("scripts/check-environment.cjs")).toContain("probes.clipWords(value, n - 1)");
  });
});

describe("the rows the doctor could never fix keep a notice id and an exact fix", () => {
  it("ollama-running is a required row with a notice id of its own", () => {
    const row = probes.ollamaServiceRow({ installed: true, answers: false });
    expect(probes.noticeIdOf(row)).toMatch(/^[a-z]+:[a-z0-9-]+$/);
    expect(row.fix).toBe("ollama serve");
    expect(row.required).toBe(true);
  });

  it("a held port is a warned row that needs the owner and names its holder", () => {
    const row = probes.portRow({ port: 8765, held: true, holder: "python.exe (pid 7)" });
    expect(probes.classifyChecks([row]).warned).toHaveLength(1);
    expect(probes.envRow(row)).toMatchObject({ owner: true, phase: "owner", ok: false });
  });
});
