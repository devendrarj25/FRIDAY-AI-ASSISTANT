/**
 * Owner log of 2026-12-20, setup step 3 (agent toolkit):
 *  - Pandoc: a copy at the newest release that is already on this PC (an earlier per-user install in %LOCALAPPDATA%\Pandoc)
 *    is used first BEFORE anything is installed, so no installer and no permission prompt runs for it; a declined prompt is
 *    recorded as declined (never "installed") and never printed next to a contradicting "used first" line; Pandoc's
 *    official MSI runs per user (ALLUSERS=2 MSIINSTALLPERUSER=1), with no administrator prompt;
 *  - qpdf: winget's QPDF.QPDF lives in a versioned "Program Files\qpdf <v>\bin" that is not on PATH: the probe folder
 *    pattern finds it, and winget's "already installed" with no program found is worded as what both sides said;
 *  - Tesseract: the Install Manager passes /LANGUAGES=hin to the official installer (and to winget with --custom).
 * No network, no installs, no real PATH: every file, version and PATH entry is a stand-in. Unverified on Windows.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendorSources = require_(path.join(root, "electron/vendor-sources.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

type Job = { id: string; action: string; root: string };
const entryOf = (id: string) => manifest.prefetch.find((row: { id: string }) => row.id === id);

const localAppData = path.join(path.sep, "la");
const programFiles = path.join(path.sep, "pf");
// The probe folders are written Windows-style in the manifest ("%LOCALAPPDATA%\\Pandoc"); off Windows they stay one name.
const perUser = path.normalize(`${localAppData}\\Pandoc`);
const machine = path.normalize(`${programFiles}\\Pandoc`);

function everyToolAt(version = "1.0.0") {
  return Object.fromEntries(
    manifest.prefetch.map((row: { id: string }) => [
      row.id,
      row.id === ".NET SDK" ? "10.0.100" : row.id === "Pandoc" ? "3.14" : version,
    ]),
  ) as Record<string, string>;
}

function fakeToolchain(answer: (job: Job) => Record<string, unknown>) {
  const jobs: Job[] = [];
  return {
    jobs,
    detectTools: async () => ({
      tools: Object.entries(everyToolAt()).map(([id, version]) => ({
        id,
        installed: true,
        version,
      })),
    }),
    wingetUpgrades: async () => ({}),
    toolById: (id: string) => ({ id }),
    latestFor: async (tool: { id: string }) => (tool.id === "Pandoc" ? "3.15" : null),
    runJob: async (job: Job, emit: (e: unknown) => void) => {
      jobs.push(job);
      emit({ id: job.id, progress: 100 });
      return answer(job);
    },
  };
}

/** A PC whose Pandoc copies are `copies` (full path to version); the machine copy is on PATH. */
function pcWith(copies: Record<string, string>) {
  const preferred: string[] = [];
  return {
    preferred,
    copies,
    deps: {
      platform: "win32",
      env: {
        CI: "",
        GITHUB_ACTIONS: "",
        PATH: machine,
        LOCALAPPDATA: localAppData,
        ProgramFiles: programFiles,
      } as Record<string, string>,
      exists: (file: string) => file in copies,
      run: (exe: string) => `pandoc ${copies[exe]}`,
      installedBin: () => null,
      managedPath: {
        preferManaged: (_root: string, dir: string) => {
          preferred.push(dir);
          return true;
        },
        withFirstPath: (current: string, dirs: string[], delimiter: string) =>
          [...dirs, current].filter(Boolean).join(delimiter),
      },
      stamps: { fresh: () => null, tally: () => undefined, record: () => undefined },
      progressLine: (id: string, event: { progress: number }) => `${id} ${event.progress}%`,
    },
  };
}

const flat = (lines: string[]) => lines.join("\n").replace(/\n\s+/g, " ");

describe("Pandoc: a copy at the release already on this PC is used before anything is installed", () => {
  it("runs no installer (no permission prompt) and says the existing copy is used first", async () => {
    const pc = pcWith({
      [path.join(machine, "pandoc")]: "3.14",
      [path.join(perUser, "pandoc")]: "3.15",
    });
    const stub = fakeToolchain(() => ({ ok: true }));
    const lines: string[] = [];
    const ledger = toolkit.memoryLedger();
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger,
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs).toEqual([]);
    expect(pc.preferred).toEqual([perUser]);
    expect(flat(lines)).toContain(`Pandoc 3.15 is used first from now on (${perUser}`);
    expect(flat(lines)).not.toMatch(/administrator prompt|requesting administrator/);
    // nothing was installed, so the ledger records no install
    expect(ledger.read().Pandoc?.outcome).not.toBe("installed");
  });

  it("a declined prompt is recorded as declined and printed as one true line, never 'used first' plus 'declined'", async () => {
    const copies: Record<string, string> = { [path.join(machine, "pandoc")]: "3.14" };
    const pc = pcWith(copies);
    // The per-user copy appears only after the job (found beside the machine copy afterwards).
    const stub = fakeToolchain(() => {
      copies[path.join(perUser, "pandoc")] = "3.15";
      return { ok: true, declined: true };
    });
    const lines: string[] = [];
    const ledger = toolkit.memoryLedger();
    await toolkit.prefetchToolkit("C:/friday", {
      ...pc.deps,
      ledger,
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    expect(stub.jobs.map((job) => job.id)).toEqual(["Pandoc"]);
    const text = flat(lines);
    expect(text).toContain(
      `Pandoc 3.15 was already on this PC (${perUser}) and is used first from now on; nothing was installed (the administrator prompt for 3.15 was declined)`,
    );
    expect(text).not.toContain("3.15 is used first from now on (");
    expect(text).not.toContain("stays installed; the administrator prompt");
    expect(ledger.read().Pandoc).toMatchObject({ to: "3.15", outcome: "declined" });
  });

  it("updateOutcome never calls a declined update installed, whatever copy answers afterwards", () => {
    expect(toolkit.updateOutcome({ ok: true, declined: true }, "3.15", "3.15")).toBe("declined");
    expect(toolkit.updateOutcome({ ok: true, declined: true }, "3.15", "3.14")).toBe("declined");
    // a real install keeps its outcome
    expect(toolkit.updateOutcome({ ok: true }, "3.15", "3.15")).toBe("installed");
  });

  it("Pandoc's MSI runs per user with no administrator prompt; Go's MSI is unchanged", () => {
    const pandoc = toolchain.toolById("Pandoc");
    expect(pandoc.msiPerUser).toBe(true);
    const [cmd, args] = toolchain.installerCommand(
      "C:\\dl\\pandoc-3.15-windows-x86_64.msi",
      pandoc,
      "",
    );
    expect(cmd).toBe("msiexec");
    expect(args).toEqual([
      "/i",
      "C:\\dl\\pandoc-3.15-windows-x86_64.msi",
      "/qn",
      "/norestart",
      "ALLUSERS=2",
      "MSIINSTALLPERUSER=1",
    ]);
    expect(toolchain.MSI_PER_USER_PROPERTIES).toEqual(["ALLUSERS=2", "MSIINSTALLPERUSER=1"]);
    const [, goArgs] = toolchain.installerCommand("C:\\dl\\go.msi", { id: "Go" }, "");
    expect(goArgs).toEqual(["/i", "C:\\dl\\go.msi", "/qn", "/norestart"]);
    expect(entryOf("Pandoc").uac).toBeUndefined();
  });
});

describe("qpdf: winget's versioned Program Files folder is found", () => {
  it("the probe folder pattern names the bin folder of every qpdf <version> under Program Files", () => {
    expect(entryOf("qpdf").probe.dirs).toEqual(["%ProgramFiles%\\qpdf*\\bin"]);
    const managed = require_(path.join(root, "electron/managed-path.cjs"));
    const found = managed.expandProbeDir("C:\\Program Files\\qpdf*\\bin", (dir: string) =>
      dir === "C:\\Program Files" ? ["qpdf 12.2.0", "Other", "qpdf 12.3.2"] : [],
    );
    expect(found).toEqual([
      "C:\\Program Files\\qpdf 12.3.2\\bin",
      "C:\\Program Files\\qpdf 12.2.0\\bin",
    ]);
  });

  it("copiesOf expands the pattern, so the copy winget installed answers for itself", () => {
    const bin = "C:\\Program Files\\qpdf 12.3.2\\bin";
    const exe = path.join(bin, "qpdf.exe");
    const { copies } = toolkit.copiesOf("C:/friday", entryOf("qpdf"), null, {
      env: { PATH: "", ProgramFiles: "C:\\Program Files" },
      readdir: (dir: string) => (dir === "C:\\Program Files" ? ["qpdf 12.3.2"] : []),
      exists: (file: string) => file === exe,
      run: () => "qpdf version 12.3.2",
      installedBin: () => null,
    });
    expect(copies).toEqual([{ dir: bin, version: "12.3.2" }]);
  });

  it("winget's 'already installed' with no program found says what both sides said", () => {
    const text = toolchain.wingetPhantomText("qpdf", 0x8a15002b);
    expect(text).toBe(
      "winget counts qpdf as installed (winget: no newer version is available), but no qpdf program answers on PATH or in the folders FRIDAY looks in",
    );
    expect(text).not.toContain("was not found on this PC");
  });
});

describe("Tesseract: the Install Manager adds Hindi to the engine's own folder", () => {
  it("passes /LANGUAGES=hin to the official installer and to winget", () => {
    expect(vendorSources.TESSERACT_INSTALLER_ARGS).toEqual(["/S", "/LANGUAGES=hin"]);
    const row = toolchain.toolById("Tesseract OCR");
    expect(row.installerArgs).toEqual(["/S", "/LANGUAGES=hin"]);
    expect(row.wingetArgs).toEqual(["--custom", "/LANGUAGES=hin"]);
    expect(row.postInstall).toBe("tesseract-hindi");
    expect(vendorSources.FEEDS["Tesseract OCR"]).toBeTruthy();
    // The tool-sources row's own silent switches (the pin resolver's vendor installer road) carry the same Hindi switch.
    expect(
      vendorSources.silentArgv(vendorSources.rowSpec("Tesseract OCR").silentInstall, "5.5.2"),
    ).toEqual([...vendorSources.TESSERACT_INSTALLER_ARGS]);
  });

  it("passes the same --custom switch on a winget install AND upgrade, never an --override on upgrade", async () => {
    const row = toolchain.toolById("Tesseract OCR");
    const install = await toolchain.commandFor(row, "install");
    const update = await toolchain.commandFor(row, "update");
    expect(install?.[0]).toBe("winget");
    expect(install?.[1]).toContain("install");
    expect(
      install?.[1].slice(install[1].indexOf("--custom"), install[1].indexOf("--custom") + 2),
    ).toEqual(["--custom", "/LANGUAGES=hin"]);
    expect(update?.[1][0]).toBe("upgrade");
    expect(
      update?.[1].slice(update[1].indexOf("--custom"), update[1].indexOf("--custom") + 2),
    ).toEqual(["--custom", "/LANGUAGES=hin"]);
    expect(toolchain.wingetCustomArgs({ wingetArgs: ["--override", "--wait --passive"] })).toEqual(
      [],
    );
    expect(
      toolchain.wingetCustomArgs({ wingetArgs: ["--custom", "/A", "--x", "--custom", "/B"] }),
    ).toEqual(["--custom", "/A", "--custom", "/B"]);
    const buildTools = toolchain.toolById("VS Build Tools");
    const buildUpdate = await toolchain.commandFor(buildTools, "update");
    expect(buildUpdate?.[1]).not.toContain("--override");
  });
});
