import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const toolchain = require(path.join(root, "electron", "toolchain.cjs"));
const alt = require(path.join(root, "electron", "alt-package-managers.cjs"));
const pack = require(path.join(root, "electron", "toolchain-pack.cjs"));
const { jobSucceeded } = toolchain;
const winget = (id: string): string => toolchain.toolById(id)?.winget;

describe("Windows installer result handling", () => {
  it("accepts a verified install when winget returns an already-installed code", () => {
    expect(jobSucceeded(0x8a15002b, "install", { installed: true })).toBe(true);
    expect(jobSucceeded(0x8a15002b, "update", { installed: true })).toBe(true);
  });

  it("treats a reboot-needed or already-installed answer as success when the tool is there", () => {
    // MSI 3010 / 1641, winget 0x8A150109 / 0x8A15010B (reboot) and 0x8A150061 / 1638 (already installed).
    for (const code of [3010, 1641, 2316632329, 2316632331, 2316632161, 1638]) {
      expect(jobSucceeded(code, "install", { installed: true })).toBe(true);
      expect(jobSucceeded(code, "install", { installed: false })).toBe(false);
    }
    expect(jobSucceeded(5, "install", { installed: true })).toBe(false);
  });

  it("names the codes that mean a restart is needed", () => {
    for (const code of [3010, 1641, 2316632329, 2316632331]) {
      expect(toolchain.restartExitCode(code)).toBe(true);
    }
    for (const code of [0, 1, 2316632161, 2316632107, 1638]) {
      expect(toolchain.restartExitCode(code)).toBe(false);
    }
    expect(toolchain.exitCodeText(3010)).toMatch(/restart/i);
    expect(toolchain.exitCodeText(2316632161)).toMatch(/already installed/i);
  });

  it("requires the requested post-install state", () => {
    expect(jobSucceeded(0, "install", { installed: false })).toBe(false);
    expect(jobSucceeded(0, "uninstall", { installed: false })).toBe(true);
    expect(jobSucceeded(1, "repair", { installed: true })).toBe(false);
  });
});
describe("windows batch launchers", () => {
  const source = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");

  it("routes .cmd launchers through the command processor", () => {
    expect(source).toContain("function spawnCommand");
    expect(source).toContain("loadWinSpawn");
    expect(source).toContain(".spawnChild(cmd, args || [], {");
    // No keyboard is attached to an installer: stdin is closed so a prompt cannot hang.
    expect(source).toContain('stdio: ["ignore", "pipe", "pipe"]');
    expect(source).toContain("child = spawnCommand(command[0], command[1])");
    const spawn = readFileSync(path.join(root, "scripts", "win-spawn.cjs"), "utf8");
    expect(spawn).toContain("process.env.ComSpec");
    expect(spawn).toContain("windowsVerbatimArguments: true");
  });

  it("falls back to the vendor installer when the package manager fails", () => {
    expect(source).toContain("function directInstaller");
    expect(source).toContain("function downloadInstaller");
    expect(source).toContain("function installerCommand");
    expect(source).toContain("manualUrl: tool.url");
  });

  it("uses npm.cmd on Windows for global installs and uninstalls", () => {
    const npmLines = source.split("\n").filter((l) => l.includes('"npm", ['));
    for (const line of npmLines) expect(line).toContain("npm.cmd");
  });

  it("reports components without an unattended installer as Manual", () => {
    const voiceInstall = require(path.join(root, "electron", "voice-install.cjs"));
    const vendor = voiceInstall.installOutcome({
      vendorOnly: true,
      vendorStep: "enable the optional Windows feature, then reboot",
    });
    expect(vendor.phase).toBe("Manual");
    expect(vendor.error).toMatch(/optional Windows feature/);
    const missing = voiceInstall.installOutcome({ pythonFound: false, cause: "no-python" });
    expect(missing.phase).toBe("Failed");
    expect(missing.manual).toBe(false);
    expect(missing.error).toMatch(/Python/);
    expect(source).toContain("phase: outcome.phase");
    expect(source).toContain("vendor-manual");
  });
});

describe("fallback package ids install the same major as the data row", () => {
  it("winget ids follow the newest major the rows download", () => {
    expect(winget("Visual Studio")).toBe("Microsoft.VisualStudio.Community");
    expect(winget("VS Build Tools")).toBe("Microsoft.VisualStudio.BuildTools");
    expect(winget("Windows SDK")).toBe("Microsoft.WindowsSDK.10.0.28000");
    expect(winget("PHP")).toBe("PHP.PHP.8.6");
    expect(winget("Ruby")).toBe("RubyInstallerTeam.Ruby.4.0");
    expect(winget("OpenJDK (Temurin)")).toBe("EclipseAdoptium.Temurin.25.JDK");
  });

  it("Chocolatey and Scoop names keep the supported major", () => {
    // The Python row follows the series FRIDAY takes now (python-fit), not a typed minor.
    const names = pack.pythonNames(pack.pythonSeries());
    expect(alt.ALT["Python"]).toEqual({ choco: names.choco, scoop: names.scoop });
    expect(names.choco).toMatch(/^python3\d+$/);
    expect(alt.ALT[".NET SDK"]).toEqual({ choco: "dotnet-10.0-sdk" });
    expect(alt.ALT["OpenJDK (Temurin)"]).toEqual({ choco: "temurin25", scoop: "temurin25-jdk" });
    expect(alt.ALT["Redis (Memurai)"]).toEqual({ choco: "memurai-developer" });
    expect(alt.managersFor(".NET SDK")).toEqual(["choco"]);
  });
});

describe("a data-file download carries its own mirrors", () => {
  it("the vendor installer takes alt.mirrors and never empties them", () => {
    const source = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    const start = source.indexOf("const tryVendorInstaller = async (alt = null)");
    const block = source.slice(start, start + 1200);
    expect(block).toContain("installerMirrors: alt.mirrors || [],");
    expect(block).not.toMatch(/installerMirrors:\s*\[\]/);
  });
});

describe("a newer feed release does not inherit the pinned file's mirrors", () => {
  it("keeps a pin mirror only when the feed names the same digest", () => {
    const source = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    const start = source.indexOf("function applyFeed(tool, feed)");
    const block = source.slice(start, start + 700);
    expect(block).toContain("tool.sha256 === feed.install.sha256");
    expect(block).toContain("samePin ? tool.installerMirrors || [] : []");
  });
});

describe("the bundled and on-demand archives are resolved, never pinned in the row", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(root, "config", "toolchain-manifest.json"), "utf8"),
  );
  const pack = (id: string) => manifest.packs.find((p: { id: string }) => p.id === id);
  const sources = require(path.join(root, "electron/vendor-sources.cjs")).loadToolSources().rows;
  const PACK_ROWS: Record<string, string> = {
    "FRIDAY Node": "node-win",
    MinGit: "mingit",
    "Temurin JDK zip": "temurin-jdk",
    "FRIDAY GitHub CLI": "gh-cli",
    "FRIDAY Python": "python-standalone",
    "FRIDAY Python embed": "python-embed",
    "FRIDAY pip bootstrap": "get-pip",
    "whisper.cpp": "whisper-cpp",
    "ggml-base": "ggml-base",
    "ggml-tiny": "ggml-tiny",
    w64devkit: "w64devkit",
  };

  it("each archive row points at its pack, and the pack at a tool-sources row", () => {
    for (const [id, packId] of Object.entries(PACK_ROWS)) {
      const row = toolchain.toolById(id);
      expect(row.packId, id).toBe(packId);
      expect(sources[pack(packId).sourceRow], `${id}: ${pack(packId).sourceRow}`).toBeTruthy();
    }
  });

  it("no row carries an address, a digest, a size or a version of its own", () => {
    for (const id of [...Object.keys(PACK_ROWS), "Gradle", "Maven", "Composer", "Graphviz", "D2"]) {
      const row = toolchain.toolById(id);
      for (const key of ["installerUrl", "sha256", "needBytes", "installerMirrors"])
        expect(row[key], `${id}.${key}`).toBeUndefined();
    }
  });

  it("the program inside the archive follows the version through a * or {version}, as the pack entry does", () => {
    expect(toolchain.toolById("FRIDAY Node").archiveBin).toBe(pack("node-win").entry);
    expect(toolchain.toolById("Temurin JDK zip").archiveBin).toBe(pack("temurin-jdk").entry);
    for (const id of ["Gradle", "Maven", "Graphviz", "D2"])
      expect(toolchain.toolById(id).archiveBin, id).toContain("*");
    expect(toolchain.toolById("w64devkit").archiveBin).toContain("{version}");
  });

  it("the archive rows without a pack name their tool-sources row or an inline spec", () => {
    for (const id of ["Gradle", "Maven", "Graphviz", "D2", "Tesseract OCR"])
      expect(sources[toolchain.toolById(id).pinRow], id).toBeTruthy();
    expect(toolchain.toolById("Composer").pinSource.sources[0].kind).toBe("github-releases");
    expect(toolchain.toolById("KoboldCpp").pinRunner).toBe("koboldcpp");
    expect(toolchain.toolById("llama.cpp").pinRunner).toBe("llamacpp");
  });
});

describe("Tesseract: the newer winget id first, an expired signing certificate and the Hindi data", () => {
  const SHA = "bee9e343".padEnd(64, "0");
  const file = "C:\\dl\\tesseract-ocr-w64-setup-5.5.3.20260724.exe";
  const refusedByWindows = { ok: false, reason: "UnknownError" };
  const info = (over: Record<string, unknown> = {}) => ({
    status: "UnknownError",
    subject: "CN=Universitaet Mannheim, O=Universitaet Mannheim, C=DE",
    notAfter: "2023-12-09T00:00:00.0000000Z",
    chainTrusted: true,
    ...over,
  });
  const gate = (
    over: {
      tool?: Record<string, unknown>;
      alt?: Record<string, unknown> | null;
      info?: unknown;
    } = {},
  ) =>
    toolchain.signatureGate(
      file,
      {
        id: "Tesseract OCR",
        verifySignature: true,
        sha256: SHA,
        resolvedPin: { publisher: "Universitaet Mannheim", expiredCertOk: true },
        ...over.tool,
      },
      over.alt ?? null,
      {
        win: true,
        authenticodeStatus: async () => refusedByWindows,
        certificateInfo: async () => over.info ?? info(),
        now: () => Date.parse("2026-12-13T00:00:00Z"),
      },
    );

  it("asks the upstream winget id first and keeps the older id as the second road", () => {
    const tool = toolchain.toolById("Tesseract OCR");
    expect(tool.wingetFirst).toBe("tesseract-ocr.tesseract");
    expect(tool.winget).toBe("UB-Mannheim.TesseractOCR");
  });
  it("accepts a row marked expiredCertOk only for an expired certificate, a matching digest and the whole publisher name", async () => {
    const ok = await gate();
    expect(ok).toMatchObject({ checked: true, ok: true });
    expect(ok.line).toContain("the signing certificate expired on 2023-12-09");
    expect(ok.line).toContain("published SHA-256");
  });
  it("carries the resolver's expiredCertOk answer into the pin the gate reads", () => {
    const tool = { id: "Tesseract OCR", pinRow: "Tesseract OCR" };
    const pinned = toolchain.withToolkitPin(tool, {
      ok: true,
      url: "https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/tesseract-ocr-w64-setup-5.5.3.20260724.exe",
      sha256: SHA,
      version: "5.5.3.20260724",
      publisher: "Universitaet Mannheim",
      expiredCertOk: true,
    });
    expect(pinned.resolvedPin).toMatchObject({
      publisher: "Universitaet Mannheim",
      expiredCertOk: true,
    });
    const without = toolchain.withToolkitPin(tool, {
      ok: true,
      url: pinned.installerUrl,
      sha256: SHA,
      version: "5.5.3.20260724",
      publisher: "Universitaet Mannheim",
    });
    expect(without.resolvedPin.expiredCertOk).toBeUndefined();
  });
  it("still refuses every other fault", async () => {
    expect((await gate({ tool: { sha256: "" } })).ok).toBe(false);
    expect((await gate({ tool: { resolvedPin: { publisher: "Universitaet Mannheim" } } })).ok).toBe(
      false,
    );
    expect((await gate({ info: info({ status: "HashMismatch" }) })).ok).toBe(false);
    expect((await gate({ info: info({ status: "NotSigned" }) })).ok).toBe(false);
    expect((await gate({ info: info({ notAfter: "2030-01-01T00:00:00Z" }) })).ok).toBe(false);
    expect(
      (await gate({ info: info({ subject: "CN=Universitaet Mannheim Evil, C=XX" }) })).ok,
    ).toBe(false);
    expect((await gate({ info: info({ subject: "CN=Mannheim, C=DE" }) })).ok).toBe(false);
    expect(
      (await gate({ tool: { resolvedPin: { publisher: "Mannheim", expiredCertOk: true } } })).ok,
    ).toBe(false);
  });
  it("asks the resolver rows for the Hindi data and no longer reads a removed version pin", async () => {
    const src = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    expect(src).toContain('"Tesseract data best hin", "Tesseract data fast hin"');
    expect(src).not.toContain("tessdataHin");
    const ocr = require(path.join(root, "electron", "diagram-ocr.cjs"));
    const bytes = Buffer.from("hindi-data");
    const sha256 = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
    const written: Record<string, Buffer> = {};
    const fsApi = {
      existsSync: (p: string) => p === "/t/tessdata",
      writeFileSync: (p: string, b: Buffer) => (written[p] = b),
      renameSync: (a: string, b: string) => {
        written[b] = written[a]!;
      },
    };
    let langs = ["eng"];
    const result = await ocr.ensureHindiData({
      bin: "/t/tesseract",
      platform: "linux",
      env: { TESSDATA_PREFIX: "/t/tessdata" },
      fsApi,
      listLangs: async () => langs,
      pin: async () => {
        langs = ["eng", "hin"];
        return {
          url: "https://raw.githubusercontent.com/x/y/hin.traineddata",
          sha256,
          bytes: bytes.length,
        };
      },
      download: async () => bytes,
    });
    expect(result).toMatchObject({ ok: true });
    expect(written["/t/tessdata/hin.traineddata"]).toEqual(bytes);
    // A resolver that gave nothing leaves the data out, installs nothing, and says so.
    const none = await ocr.ensureHindiData({
      bin: "/t/tesseract",
      platform: "linux",
      env: {},
      fsApi,
      listLangs: async () => ["eng"],
      pin: async () => null,
      download: async () => bytes,
    });
    expect(none).toMatchObject({ ok: false, skipped: "no-pin" });
  });
});

describe("an expired signer certificate is accepted only with a proven chain (security)", () => {
  const SHA = "bee9e343".padEnd(64, "0");
  const file = "C:\\dl\\tesseract-ocr-w64-setup-5.5.3.20260724.exe";
  const gate = (info: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    toolchain.signatureGate(
      file,
      {
        id: "Tesseract OCR",
        verifySignature: true,
        sha256: SHA,
        resolvedPin: { publisher: "Universitaet Mannheim", expiredCertOk: true },
        ...over,
      },
      null,
      {
        win: true,
        authenticodeStatus: async () => ({ ok: false, reason: "UnknownError" }),
        certificateInfo: async () => info,
        now: () => Date.parse("2026-12-13T00:00:00Z"),
      },
    );
  const good = {
    status: "UnknownError",
    subject: "CN=Universitaet Mannheim, O=Universitaet Mannheim, C=DE",
    notAfter: "2023-12-09T00:00:00.0000000Z",
    chainTrusted: true,
  };

  it("refuses UnknownError with a self-signed expired certificate of the right name, though the digest matched", async () => {
    expect((await gate({ ...good, chainTrusted: false })).ok).toBe(false);
    const { chainTrusted: _omitted, ...noVerdict } = good;
    expect((await gate(noVerdict)).ok).toBe(false);
    expect((await gate({ ...good, chainTrusted: "true" })).ok).toBe(false);
    expect((await gate(good)).ok).toBe(true);
    // The same proof is needed for the time-validity status.
    expect((await gate({ ...good, status: "NotTimeValid", chainTrusted: false })).ok).toBe(false);
  });

  it("reads the certificate as JSON, so a subject holding a bar cannot forge the end date or the status", () => {
    const hostile = {
      status: "UnknownError",
      subject: "CN=Evil|Universitaet Mannheim|2000-01-01T00:00:00Z",
      notAfter: "2030-01-01T00:00:00Z",
      chainTrusted: true,
    };
    const info = toolchain.parseCertificateInfo(JSON.stringify(hostile));
    expect(info.notAfter).toBe("2030-01-01T00:00:00Z");
    expect(info.subject).toBe(hostile.subject);
    expect(info.chainTrusted).toBe(true);
    // The old bar-separated answer is no longer an answer.
    expect(() =>
      toolchain.parseCertificateInfo("UnknownError|CN=Universitaet Mannheim|2023-12-09T00:00:00Z"),
    ).toThrow();
    expect(() => toolchain.parseCertificateInfo("[1,2]")).toThrow();
    expect(toolchain.parseCertificateInfo('{"status":"X","chainTrusted":1}').chainTrusted).toBe(
      false,
    );
  });

  it("the PowerShell one-liner prints JSON and builds a chain with only the time check off", () => {
    const script: string = toolchain.CERTIFICATE_INFO_SCRIPT;
    expect(script).toContain("ConvertTo-Json -Compress");
    expect(script).toContain("X509Chain");
    expect(script).toContain("IgnoreNotTimeValid");
    expect(script).toContain("NoCheck");
    expect(script).not.toContain('"$($s.Status)|');
  });

  it("certificateInfo returns the parsed JSON of the one hidden call", async () => {
    const info = await toolchain.certificateInfo(file, {
      execFile: (
        _cmd: string,
        args: string[],
        _opts: unknown,
        done: (e: Error | null, out: string) => void,
      ) => {
        expect(args.at(-1)).toBe(toolchain.CERTIFICATE_INFO_SCRIPT);
        done(null, JSON.stringify(good));
      },
    });
    expect(info).toEqual(good);
  });
});

describe("a data-file plan is checked with its own digest kind or refused (security)", () => {
  const sha3 = (b: Buffer) => createHash("sha3-256").update(b).digest("hex");
  const sha512 = (b: Buffer) => createHash("sha512").update(b).digest("hex");
  const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const bytes = Buffer.from("sqlite tools zip bytes");
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-plan-digest-"));
  const file = path.join(dir, "sqlite.zip");
  writeFileSync(file, bytes);

  it("plannedDigest finds the checkable digest and none for an empty, odd or mismatched one", () => {
    expect(toolchain.plannedDigest({ sha256: sha256(bytes) })).toEqual({
      algo: "sha256",
      hex: sha256(bytes),
    });
    expect(toolchain.plannedDigest({ algo: "sha3-256", digest: sha3(bytes) })).toEqual({
      algo: "sha3-256",
      hex: sha3(bytes),
    });
    expect(toolchain.plannedDigest({ algo: "sha512", digest: `sha512:${sha512(bytes)}` })).toEqual({
      algo: "sha512",
      hex: sha512(bytes),
    });
    expect(toolchain.plannedDigest({ algo: "sha3-256", digest: "" })).toBeNull();
    expect(toolchain.plannedDigest({ algo: "sha3-256", digest: "abc" })).toBeNull();
    expect(toolchain.plannedDigest({ algo: "sha512", digest: sha3(bytes) })).toBeNull();
    expect(toolchain.plannedDigest({ algo: "md5", digest: "a".repeat(32) })).toBeNull();
    expect(toolchain.plannedDigest({})).toBeNull();
  });

  it("a SHA3-256 plan with the right digest passes and one with a wrong digest never does", async () => {
    expect(
      await toolchain.verifyPlannedFile(file, { algo: "sha3-256", digest: sha3(bytes) }),
    ).toMatchObject({ ok: true, algo: "sha3-256" });
    const wrong = await toolchain.verifyPlannedFile(file, {
      algo: "sha3-256",
      digest: sha3(Buffer.from("other")),
    });
    expect(wrong).toMatchObject({ ok: false, error: "SHA3-256 digest mismatch" });
    expect(
      await toolchain.verifyPlannedFile(file, { algo: "sha512", digest: sha512(bytes) }),
    ).toMatchObject({ ok: true });
    expect((await toolchain.verifyPlannedFile(file, { algo: "sha3-256", digest: "" })).ok).toBe(
      false,
    );
    expect(
      (await toolchain.verifyPlannedFile(path.join(dir, "gone.zip"), { sha256: sha256(bytes) })).ok,
    ).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("the installer refuses an unchecked plan before the download and verifies before the signature gate and the unpack", () => {
    const src = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    const start = src.indexOf("const tryVendorInstaller = async (alt = null) => {");
    const body = src.slice(start, src.indexOf("const tryDataFileInstaller", start));
    const refuse = body.indexOf("if (alt && !plannedDigest(alt))");
    const download = body.indexOf("downloadInstaller(");
    const verify = body.indexOf("await verifyPlannedFile(file, alt)");
    const gate = body.indexOf("await signatureGate(file, tool, alt)");
    const unpack = body.indexOf("installerCommand(file");
    expect(refuse).toBeGreaterThan(-1);
    expect(refuse).toBeLessThan(download);
    expect(verify).toBeGreaterThan(download);
    expect(verify).toBeLessThan(gate);
    expect(gate).toBeLessThan(unpack);
    // The verdict nulls the file, so a failed digest cannot reach the unpack.
    expect(body.slice(verify, gate)).toContain("file = null");
  });
});
