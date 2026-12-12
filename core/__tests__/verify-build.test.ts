/**
 * scripts/verify-build.cjs is the gate that proves a build's deliverables. These cases run the real script against a
 * throwaway release folder (a "mini checkout": the repo's scripts, electron and config linked in, an empty release/),
 * so the lines it prints are the ones a build prints. Passing vacuously was the bug: a missing app.asar skipped every
 * renderer, font and version check, and a portable-only build could never get through `--manifest`.
 */
import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const engine = require(path.join(ROOT, "scripts/release-engine.cjs")) as {
  readCanonicalIdentity: (input: { root: string }) => { releaseVersion: string };
};
const VERSION = engine.readCanonicalIdentity({ root: ROOT }).releaseVersion;
const linkable = process.platform !== "win32";

function miniCheckout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-verify-build-"));
  for (const folder of ["scripts", "node_modules", "electron", "builder"]) {
    fs.symlinkSync(path.join(ROOT, folder), path.join(dir, folder), "dir");
  }
  fs.mkdirSync(path.join(dir, "config"));
  for (const file of [
    "package.json",
    "electron-builder.yml",
    "LICENSE",
    path.join("config", "friday-version.json"),
  ]) {
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  fs.mkdirSync(path.join(dir, "release"));
  return dir;
}

function verify(dir: string, ...args: string[]) {
  const out = spawnSync(
    process.execPath,
    ["--preserve-symlinks", "--preserve-symlinks-main", "scripts/verify-build.cjs", ...args],
    { cwd: dir, encoding: "utf8" },
  );
  return { status: out.status, text: `${out.stdout}\n${out.stderr}` };
}

function writeManifest(dir: string, kinds: { name: string; kind: string }[]) {
  const release = path.join(dir, "release");
  const assets = kinds.map(({ name, kind }) => {
    const body = `bytes of ${name}`;
    fs.writeFileSync(path.join(release, name), body);
    return {
      name,
      kind,
      bytes: body.length,
      sha256: crypto.createHash("sha256").update(body).digest("hex"),
    };
  });
  fs.writeFileSync(
    path.join(release, "friday-update.json"),
    JSON.stringify({ version: VERSION, channel: "stable", assets }),
  );
  fs.writeFileSync(
    path.join(release, "SHA256SUMS.txt"),
    `${assets.map((a) => `${a.sha256}  ${a.name}`).join("\n")}\n`,
  );
}

describe("verify-build does not pass vacuously", () => {
  it.runIf(linkable)("fails a build whose win-unpacked has no app.asar", () => {
    const dir = miniCheckout();
    try {
      const out = verify(dir, "portable");
      expect(out.status).toBe(1);
      expect(out.text).toMatch(/MISSING\s+app\.asar/);
      expect(out.text).toContain("cannot be checked");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(linkable)(
    "fails an app.asar that cannot be listed instead of skipping its checks",
    () => {
      const dir = miniCheckout();
      try {
        const resources = path.join(dir, "release", "win-unpacked", "resources");
        fs.mkdirSync(resources, { recursive: true });
        fs.writeFileSync(path.join(resources, "app.asar"), "not an archive");
        const out = verify(dir, "portable");
        expect(out.status).toBe(1);
        expect(out.text).toMatch(/MISSING\s+app\.asar cannot be inspected/);
        expect(out.text).not.toContain("app.asar inspection skipped");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.runIf(linkable)(
    "prints one [FRIDAY] prefix, sizes in decimal units and writes its check counts for the build",
    () => {
      const dir = miniCheckout();
      try {
        const tally = path.join(dir, "tally.json");
        const out = spawnSync(
          process.execPath,
          [
            "--preserve-symlinks",
            "--preserve-symlinks-main",
            "scripts/verify-build.cjs",
            "portable",
          ],
          { cwd: dir, encoding: "utf8", env: { ...process.env, FRIDAY_VERIFY_TALLY: tally } },
        );
        const text = `${out.stdout}\n${out.stderr}`;
        expect(text).toContain("[FRIDAY] ");
        expect(text).not.toContain("[friday]");
        // The counts the closing table of the build prints: the package identity check passed, the rest is missing.
        const counts = JSON.parse(fs.readFileSync(tally, "utf8")) as Record<string, number>;
        expect(counts["passed"]).toBeGreaterThanOrEqual(1);
        expect(counts["failed"]).toBeGreaterThanOrEqual(1);
        expect(counts["skipped"]).toBeGreaterThanOrEqual(0);
        // The sizes come from the one formatter: no MiB printed as MB.
        const source = fs.readFileSync(path.join(ROOT, "scripts/verify-build.cjs"), "utf8");
        expect(source).toContain("formatBytes(fs.statSync(file).size)");
        expect(source).not.toContain("1024 * 1024)).toFixed");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("makes a failed identity probe a failure under --strict and a note otherwise (script source)", () => {
    const source = fs.readFileSync(path.join(ROOT, "scripts/verify-build.cjs"), "utf8");
    expect(source).toContain('args.includes("--strict")');
    const catchBlock = source.slice(
      source.indexOf("The product name, publisher and version of the EXE"),
    );
    const head = catchBlock.slice(0, catchBlock.indexOf("const buffer = fs.readFileSync(exe)"));
    expect(head).toMatch(/if \(strict\)[\s\S]*failed\+\+;[\s\S]*else[\s\S]*identity check not run/);
    // the pipeline hands --strict down from its own flag
    const pipeline = fs.readFileSync(path.join(ROOT, "scripts/build-pipeline.cjs"), "utf8");
    expect(pipeline).toMatch(/if \(options\.strict\) verifyArgs\.push\("--strict"\)/);
  });
});

describe("verify-build --manifest for a portable-only build", () => {
  it.runIf(linkable)(
    "takes the portable asset as the primary artifact when the mode is portable",
    () => {
      const dir = miniCheckout();
      try {
        writeManifest(dir, [{ name: `FRIDAY-Portable-${VERSION}.exe`, kind: "portable" }]);
        const out = verify(dir, "portable", "--version", VERSION, "--manifest");
        expect(out.text).not.toContain("lists no installer");
        expect(out.text).not.toContain("lists no portable EXE");
        expect(out.text).toContain(`Checksum: FRIDAY-Portable-${VERSION}.exe`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.runIf(linkable)("still requires the installer row for the installer and all modes", () => {
    const dir = miniCheckout();
    try {
      writeManifest(dir, [{ name: `FRIDAY-Portable-${VERSION}.exe`, kind: "portable" }]);
      for (const mode of ["all", "nsis"]) {
        const out = verify(dir, mode, "--version", VERSION, "--manifest");
        expect(out.text, mode).toContain("the update manifest lists no installer");
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(linkable)("names a portable manifest that lists no portable EXE", () => {
    const dir = miniCheckout();
    try {
      writeManifest(dir, [{ name: "latest.yml", kind: "metadata" }]);
      const out = verify(dir, "portable", "--version", VERSION, "--manifest");
      expect(out.text).toContain("the update manifest lists no portable EXE");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("verify-build names the runtime files the installed app reads from resources/", () => {
  // Each row: [label printed by verify-build, path below win-unpacked/resources, source file in the checkout].
  const RUNTIME_ROWS: [string, string, string][] = [
    ["Download hosts", "config/download-hosts.json", "config/download-hosts.json"],
    ["Chat tiers", "config/chat-tiers.json", "config/chat-tiers.json"],
    ["Data archive unpacker", "scripts/unpack-data-archive.py", "scripts/unpack-data-archive.py"],
    ["Speech chain", "kernel/tts_chain.py", "kernel/tts_chain.py"],
    ["Voice text front-end", "kernel/voice_text_frontend.py", "kernel/voice_text_frontend.py"],
    ["Hindi transliteration", "kernel/lekhani_translit.py", "kernel/lekhani_translit.py"],
    ["PDF text reader", "kernel/pdf_text.py", "kernel/pdf_text.py"],
    [
      "On-demand requirements",
      "kernel/requirements-ondemand.txt",
      "kernel/requirements-ondemand.txt",
    ],
    ["Console bar", "scripts/console-bar.cjs", "scripts/console-bar.cjs"],
    ["Console probe", "scripts/console-probe.cjs", "scripts/console-probe.cjs"],
    ["Console table", "scripts/console-table.cjs", "scripts/console-table.cjs"],
  ];

  // A sentence wider than the console wraps under its tag (`fitLine`): read each printed row as one line.
  const oneLine = (text: string) => text.replace(/[ \t]*\n {18}/g, " ");

  it.runIf(linkable)("fails a build whose resources lack any of them, by label", () => {
    const dir = miniCheckout();
    try {
      const out = verify(dir, "portable");
      expect(out.status).toBe(1);
      for (const [label, rel] of RUNTIME_ROWS) {
        expect(oneLine(out.text), label).toContain(`MISSING  ${label}: `);
        expect(oneLine(out.text), label).toContain(
          path.join("win-unpacked", "resources", ...rel.split("/")),
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(linkable)("passes each row when the file is in place", () => {
    const dir = miniCheckout();
    try {
      for (const [, rel] of RUNTIME_ROWS) {
        const target = path.join(dir, "release", "win-unpacked", "resources", ...rel.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, "x");
      }
      const out = verify(dir, "portable");
      for (const [label] of RUNTIME_ROWS) {
        expect(oneLine(out.text), label).not.toContain(`MISSING  ${label}: `);
        expect(oneLine(out.text), label).toContain(`ok       ${label}: `);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("only names files that exist in the checkout and that no packaging filter drops", () => {
    const builder = fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8");
    const dropped = [...builder.matchAll(/^\s*-\s*"!([^"]+)"/gm)].map((m) => m[1] as string);
    for (const [label, , source] of RUNTIME_ROWS) {
      expect(fs.existsSync(path.join(ROOT, source)), `${label}: ${source} exists`).toBe(true);
      const base = path.posix.basename(source);
      expect(
        dropped.filter((rule) => rule === base || rule === source),
        `${label}: a filter drops ${source}`,
      ).toEqual([]);
    }
  });

  it.runIf(linkable)(
    "checks that the network probe is inside app.asar (the scripts reach it through electron-module.cjs)",
    async () => {
      const dir = miniCheckout();
      const pack = async (withProbe: boolean) => {
        const src = fs.mkdtempSync(path.join(os.tmpdir(), "friday-asar-src-"));
        fs.mkdirSync(path.join(src, "electron"), { recursive: true });
        fs.writeFileSync(path.join(src, "electron", "main.cjs"), "");
        if (withProbe) fs.writeFileSync(path.join(src, "electron", "net-probe.cjs"), "");
        const resources = path.join(dir, "release", "win-unpacked", "resources");
        fs.mkdirSync(resources, { recursive: true });
        const { createPackage } = require("@electron/asar") as {
          createPackage: (from: string, to: string) => Promise<void>;
        };
        await createPackage(src, path.join(resources, "app.asar"));
        fs.rmSync(src, { recursive: true, force: true });
      };
      try {
        await pack(false);
        expect(verify(dir, "portable").text).toContain("MISSING  app.asar/electron/net-probe.cjs");
        await pack(true);
        const out = verify(dir, "portable").text;
        expect(out).not.toContain("MISSING  app.asar/electron/net-probe.cjs");
        expect(out).toContain("ok       Download host probe");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("verify-build checks what the build was made from", () => {
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const info = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      schemaVersion: 1,
      commit: "a".repeat(40),
      buildId: "aaaaaaaaaaaa-20261211T100000Z",
      version: VERSION,
      installerSha256: null,
      ...extra,
    });
  const put = (dir: string, inner: string | null, outer: string | null) => {
    if (inner !== null) {
      const resources = path.join(dir, "release", "win-unpacked", "resources");
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(path.join(resources, "build-info.json"), inner);
    }
    if (outer !== null) fs.writeFileSync(path.join(dir, "release", "build-info.json"), outer);
  };

  it.runIf(linkable)("passes a packaged copy that is the build beside the installer", () => {
    const dir = miniCheckout();
    try {
      put(dir, info(), info());
      expect(flat(verify(dir, "portable").text)).toContain(
        "ok Build id aaaaaaaaaaaa-20261211T100000Z (packaged copy matches)",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(linkable)(
    "fails a packaged copy of another build, a missing copy and a wrong version",
    () => {
      const dir = miniCheckout();
      try {
        put(dir, info({ buildId: "bbbbbbbbbbbb-20261211T110000Z" }), info());
        expect(flat(verify(dir, "portable").text)).toContain("not the build beside the installer");
        put(dir, null, info());
        fs.rmSync(path.join(dir, "release", "win-unpacked"), { recursive: true, force: true });
        expect(flat(verify(dir, "portable").text)).toContain(
          "the packaged build-info.json is missing",
        );
        put(dir, info({ version: "0.0.1" }), info({ version: "0.0.1" }));
        expect(flat(verify(dir, "portable").text)).toContain("expected " + VERSION);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.runIf(linkable)(
    "fails a build-info that names a different installer hash than the file",
    () => {
      const dir = miniCheckout();
      try {
        fs.writeFileSync(path.join(dir, "release", `FRIDAY-Setup-${VERSION}.exe`), "installer");
        const both = info({ installerSha256: "0".repeat(64) });
        put(dir, info(), both);
        expect(flat(verify(dir, "nsis").text)).toContain("a different installer SHA-256");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.runIf(linkable)(
    "a build with no build-info at all is a note, not a failure of its own",
    () => {
      const dir = miniCheckout();
      try {
        const out = flat(verify(dir, "portable").text);
        expect(out).toContain("build-info check not run");
        expect(out).not.toContain("BUILD-INFO");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
