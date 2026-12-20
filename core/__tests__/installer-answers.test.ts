/**
 * FRIDAY answers questions about her tools from the Install Manager's own data,
 * and starts/stops a service when told to. Anything else is not hers.
 */
import { describe, expect, it } from "vitest";
import {
  answerInstallerQuestion,
  parseServiceRequest,
  type EstateView,
  type InstallerView,
} from "../../src/lib/friday/installer-answers";
import type { InventoryRow } from "../../src/lib/friday/desktop";
import type { CatalogEntry } from "../../src/lib/friday/catalog";
import { handleInstallerCommand } from "../../src/lib/friday/installer-engine";

const entry = (
  pkg: string,
  requirement: CatalogEntry["requirement"],
  method: CatalogEntry["method"] = "winget",
): CatalogEntry => ({
  pkg,
  category: "Developer Tools",
  source: "x",
  url: "https://x.test",
  method,
  installed: null,
  latest: "1.0",
  size: "1 MB",
  requirement,
});

function view(over: Partial<InstallerView> = {}): InstallerView {
  const entries = [
    entry("Git", "required"),
    entry("Node.js LTS", "required"),
    entry("Rust", "recommended"),
    entry("Docker Desktop", "optional"),
    entry("OpenAI", "required", "api-key"),
  ];
  const installed: Record<string, string> = {
    Git: "2.50.0",
    "Node.js LTS": "22.19.0",
    "Docker Desktop": "28.0",
  };
  const newest: Record<string, string> = { Git: "2.51.0", "Node.js LTS": "22.19.0" };
  return {
    desktop: true,
    scanned: true,
    entries,
    installedVersion: (pkg) => installed[pkg] ?? null,
    latestOf: (e) => newest[e.pkg] ?? "—",
    latestKnown: (e) => Boolean(newest[e.pkg]),
    statusOf: (e) =>
      !installed[e.pkg]
        ? "Not installed"
        : newest[e.pkg] && newest[e.pkg] !== installed[e.pkg]
          ? "Update available"
          : "Up to date",
    probe: (pkg) =>
      pkg === "Docker Desktop"
        ? { status: "Error", path: "C:\\Docker\\docker.exe", manager: "winget" }
        : installed[pkg]
          ? { status: "Ready", path: `C:\\tools\\${pkg}.exe`, manager: "winget" }
          : undefined,
    services: [
      { id: "Docker Desktop", installed: true, running: false },
      { id: "Ollama", installed: true, running: true, ownedByFriday: true },
    ],
    failedJobs: [{ pkg: "Rust", detail: "winget exit 1" }],
    match: (text) => entries.find((e) => e.pkg.toLowerCase().includes(text.toLowerCase().trim())),
    ...over,
  };
}

describe("tool questions", () => {
  it("says what is missing, outdated and broken", () => {
    expect(answerInstallerQuestion("which tools are missing?", view())).toMatch(
      /Required and missing: .*none|Every required tool is installed/,
    );
    expect(answerInstallerQuestion("which tools are missing?", view())).toMatch(
      /Recommended: Rust/,
    );
    expect(answerInstallerQuestion("what packages need an update", view())).toMatch(
      /1 update\(s\) available: Git 2\.50\.0 → 2\.51\.0/,
    );
    const broken = answerInstallerQuestion("what tools are broken", view())!;
    expect(broken).toMatch(/Docker Desktop \(Error\)/);
    expect(broken).toMatch(/Rust: winget exit 1/);
  });

  it("describes one tool: version, newest, health, service", () => {
    expect(answerInstallerQuestion("is git installed?", view())).toMatch(
      /Git is at 2\.50\.0.*update is available/,
    );
    expect(answerInstallerQuestion("version of node", view())).toMatch(
      /Node\.js LTS is at 22\.19\.0.*up to date/,
    );
    expect(answerInstallerQuestion("is rust installed", view())).toMatch(
      /Rust is not installed \(recommended\)/,
    );
    expect(answerInstallerQuestion("tell me about docker", view())).toMatch(
      /Health check: Error.*service is stopped/,
    );
    expect(answerInstallerQuestion("is nothing installed", view())).toBeNull();
  });

  it("lists running and stopped services", () => {
    const answer = answerInstallerQuestion("which services are running", view())!;
    expect(answer).toMatch(/Running: Ollama \(mine\)/);
    expect(answer).toMatch(/stopped: Docker Desktop/);
  });

  it("will not guess before the PC was scanned, and ignores other talk", () => {
    expect(answerInstallerQuestion("which tools are missing", view({ scanned: false }))).toMatch(
      /not scanned/,
    );
    expect(answerInstallerQuestion("write a poem about tools", view())).toBeNull();
    expect(answerInstallerQuestion("what is the weather", view())).toBeNull();
    // a longer thought that names tools is for the chat model, in English, Hinglish and Devanagari
    expect(
      answerInstallerQuestion(
        "agar koi tool missing hai to kya tum khud install kar sakti ho",
        view(),
      ),
    ).toBeNull();
    expect(
      answerInstallerQuestion("which tools are missing because setup failed", view()),
    ).toBeNull();
    expect(answerInstallerQuestion("अगर कोई tool missing है तो बताओ", view())).toBeNull();
    expect(answerInstallerQuestion("kaun se tools missing hain", view())).not.toBeNull();
    // Models are the models-command's to answer, not the Install Manager's.
    expect(answerInstallerQuestion("which models are installed", view())).toBeNull();
  });
});

describe("service requests", () => {
  it("reads English and Hinglish", () => {
    expect(parseServiceRequest("start docker")).toEqual({ op: "start", target: "docker" });
    expect(parseServiceRequest("restart the ollama")).toEqual({ op: "restart", target: "ollama" });
    expect(parseServiceRequest("stop postgres.")).toEqual({ op: "stop", target: "postgres" });
    expect(parseServiceRequest("docker band karo")).toEqual({ op: "stop", target: "docker" });
    expect(parseServiceRequest("ollama chalu kar do")).toEqual({ op: "start", target: "ollama" });
    expect(parseServiceRequest("hello there")).toBeNull();
  });

  it("only a known package with a service is acted on", () => {
    expect(handleInstallerCommand("start the meeting")).toBeNull();
    expect(handleInstallerCommand("stop everything")).toBeNull();
    expect(handleInstallerCommand("start git")).toMatch(/Git has no background service/);
  });
});

describe("answers from the root index", () => {
  const rowOf = (over: Partial<InventoryRow>): InventoryRow => ({
    id: "x",
    category: "Tool",
    installed: true,
    status: "Ready",
    version: null,
    latest: null,
    updateAvailable: false,
    manager: "files",
    home: "friday-runtime",
    path: null,
    removedByDeleteAllData: true,
    ...over,
  });
  const rows: InventoryRow[] = [
    rowOf({
      id: "llama.cpp",
      category: "Engine",
      version: "b9000",
      path: "runtime/engines/llama.cpp/b9000-cuda/llama-server.exe",
      setup: { state: "verified", status: "ok" },
    }),
    rowOf({
      id: "stt-large-v3-turbo",
      category: "Speech",
      home: "friday-speech",
      path: "cache/stt/large-v3-turbo",
      setup: { state: "verified", status: "ok" },
    }),
    rowOf({
      id: "qpdf",
      installed: false,
      status: "Missing",
      manager: "winget",
      home: "machine",
      setup: { state: "failed", status: "unknown", note: "Setup could not install it: cut off" },
    }),
    rowOf({
      id: "Pandoc",
      home: "machine",
      manager: "winget",
      path: "<home>/AppData/Local/Pandoc",
    }),
  ];
  const estate = (over: Partial<EstateView> = {}): EstateView => ({
    rows,
    line: (row) => `${row.id} ${row.status} at ${row.path || "-"}`,
    inRoot: (home) => (home === "machine" ? false : true),
    setup: { found: true, stale: false, records: 3 },
    ...over,
  });

  it("says where a thing is installed, asked in English, Hinglish or Hindi", () => {
    const v = view({ estate: estate() });
    for (const ask of [
      "where is llama.cpp installed?",
      "llama.cpp kahan install hai",
      "llama.cpp kahan hai?",
      "llama.cpp कहाँ इंस्टॉल है",
    ]) {
      expect(answerInstallerQuestion(ask, v), ask).toBe(
        "From the root index: llama.cpp Ready at runtime/engines/llama.cpp/b9000-cuda/llama-server.exe.",
      );
    }
    // the speech weights answer to "whisper" and "speech model"
    expect(answerInstallerQuestion("whisper model kahan hai", v)).toContain(
      "cache/stt/large-v3-turbo",
    );
    expect(answerInstallerQuestion("speech model कहाँ है", v)).toContain("stt-large-v3-turbo");
    // a tool the index has not listed: the Install Manager's own probe answers
    expect(answerInstallerQuestion("git kahan install hai", v)).toMatch(
      /Git is at 2\.50\.0 \(C:\\tools\\Git\.exe\)/,
    );
    // a name neither knows is not hers: the brain gets it
    expect(answerInstallerQuestion("where is my tax report saved", v)).toBeNull();
  });

  it("says what setup installed, and what it did not leave ready", () => {
    const v = view({ estate: estate() });
    for (const ask of [
      "what did setup install?",
      "setup ne kya install kiya",
      "सेटअप ने क्या इंस्टॉल किया",
    ]) {
      const text = answerInstallerQuestion(ask, v)!;
      expect(text, ask).toContain("Setup recorded 3 item(s).");
      expect(text).toContain("Ready and in use: llama.cpp, stt-large-v3-turbo.");
      expect(text).toContain("Not ready: qpdf (Setup could not install it: cut off).");
    }
    expect(
      answerInstallerQuestion(
        "setup ne kya install kiya",
        view({ estate: estate({ setup: null }) }),
      ),
    ).toMatch(/No setup record/);
    expect(
      answerInstallerQuestion(
        "what did setup install",
        view({ estate: estate({ setup: { found: true, stale: true, records: 2 } }) }),
      ),
    ).toMatch(/another PC/);
    expect(answerInstallerQuestion("what did setup install", view())).toMatch(/desktop app/);
    expect(
      answerInstallerQuestion("what did setup install", view({ estate: estate({ rows: [] }) })),
    ).toMatch(/not read the root index yet/);
  });

  it("says what the root folder holds, inside it and elsewhere on the PC", () => {
    const v = view({ estate: estate() });
    for (const ask of [
      "what is in the friday folder?",
      "root folder me kya hai",
      "रूट फ़ोल्डर में क्या है",
    ]) {
      const text = answerInstallerQuestion(ask, v)!;
      expect(text, ask).toContain("The root index lists 4 item(s), 3 ready.");
      expect(text).toContain(
        "In the FRIDAY folder: friday-runtime 1/1 ready, friday-speech 1/1 ready.",
      );
      expect(text).toContain("Elsewhere on this PC: machine 1/2 ready.");
    }
  });

  it("the engine hands the answers the root index", async () => {
    const { setInventoryReaderForTest, refreshInventoryRows } =
      await import("../../src/lib/friday/installer-awareness");
    setInventoryReaderForTest(async () => ({
      ok: true,
      notice: "",
      inventory: {
        schemaVersion: 2,
        root: "<root>",
        version: "1",
        scannedAt: null,
        homes: { "friday-runtime": { label: "runtime", inRoot: true } },
        setup: { found: true, stale: false, records: 1 },
        totals: {
          items: 1,
          installed: 1,
          missing: 0,
          unverified: 0,
          updatesAvailable: 0,
          setupNotes: 0,
          byHome: {},
        },
        items: [rows[0]!],
      },
    }));
    try {
      await refreshInventoryRows();
      const answer = await handleInstallerCommand("llama.cpp kahan install hai");
      expect(answer).toContain(
        "From the root index: llama.cpp [Engine] Ready b9000 in the FRIDAY folder",
      );
    } finally {
      setInventoryReaderForTest(null);
    }
  });
});
