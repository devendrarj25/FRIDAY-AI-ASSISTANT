/**
 * FRIDAY — post-build verification.
 *
 * Runs after `scripts\build-windows.cmd` and proves the four Windows
 * deliverables exist and carry FRIDAY's identity:
 *   release\FRIDAY-Setup-<version>.exe      installer
 *   release\FRIDAY-Portable-<version>.exe   portable app
 *   release\win-unpacked\FRIDAY.exe         the app itself (branded, normal user)
 *   Uninstall FRIDAY.exe                    written by the installer at install time
 *
 * Nothing is modified. Exit code 1 means an artifact is missing or unbranded.
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { spawnDirect } = require("./win-spawn.cjs");
const IDENTITY = require("./identity.cjs");
const engine = require("./release-engine.cjs");
const { USER_STATE_ITEMS } = require("./builtins-manifest.cjs");
const { formatBytes, fitLine, renderList, countText } = require("./console-table.cjs");
// Every printed line goes through `fitLine`: a sentence wider than the console wraps under its own tag.
const printLine = (text) => console.log(fitLine(text));
const printError = (text) => console.error(fitLine(text));

const root = path.resolve(__dirname, "..");
const release = path.join(root, "release");
const identity = engine.readCanonicalIdentity({ root });
if (!identity) {
  printError("[FRIDAY] VERSION  config/friday-version.json is missing");
  process.exit(1);
}
const npmVersion = identity.npmVersion;
const publicVersion = identity.releaseVersion;
const version = publicVersion;

const mb = (file) => formatBytes(fs.statSync(file).size);

// How many checks passed and were skipped: the build reads this file (FRIDAY_VERIFY_TALLY) for its closing table.
const tally = { passed: 0, skipped: 0 };
const pass = (text) => {
  tally.passed += 1;
  printLine(text);
};
const skip = (text) => {
  tally.skipped += 1;
  console.warn(text);
};
process.on("exit", (code) => {
  const file = process.env.FRIDAY_VERIFY_TALLY;
  if (!file) return;
  try {
    fs.writeFileSync(file, `${JSON.stringify({ ...tally, failed: code === 0 ? 0 : 1 })}\n`);
  } catch {
    /* the counts are information: a build without them still verifies */
  }
});

const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
// The version this release claims to be, and whether the checksum/update
// manifest must already exist (the final pre-publish gate).
const expectedVersion = String(flag("version", "")).replace(/^v/i, "");
const requireManifest = args.includes("--manifest");
// The shared build pipeline runs the packaged-requires check as its own phase just before this one and passes this
// flag so the same line is not printed twice. PR Validation and a direct run pass nothing and still run it here.
const skipPackagedRequires = args.includes("--skip-packaged-requires");
// --strict (PR Validation, FRIDAY Release): a check that could not run is a failure, not a note.
const strict = args.includes("--strict");

// `build-windows.cmd dir|nsis|portable` produces a subset of the artifacts, so
// only require what the requested target actually emits.
const mode = (args[0] && !args[0].startsWith("--") ? args[0] : "all").toLowerCase();
const wantsInstaller = mode === "all" || mode === "nsis";
const wantsPortable = mode === "all" || mode === "portable";

// A TEST build packages the SAME application under a separate Windows identity
// ("FRIDAY Test") so it can be installed beside — never over — the production
// FRIDAY. Its installer therefore carries a different artifact name; both are
// accepted here, exactly one of them has to exist.
const installerFile = [
  path.join(release, `FRIDAY-Setup-${version}.exe`),
  path.join(release, `FRIDAY-Test-Setup-${version}.exe`),
].find((file) => fs.existsSync(file));

const checks = [
  wantsInstaller && {
    label: "Installer",
    file: installerFile || path.join(release, `FRIDAY-Setup-${version}.exe`),
    min: 40,
  },
  wantsPortable && {
    label: "Portable",
    file: path.join(release, `FRIDAY-Portable-${version}.exe`),
    min: 40,
  },

  { label: "App executable", file: path.join(release, "win-unpacked", "FRIDAY.exe"), min: 100 },
  { label: "Kernel", file: path.join(release, "win-unpacked", "resources", "kernel", "main.py") },
  {
    label: "Kernel requirements",
    file: path.join(release, "win-unpacked", "resources", "kernel", "requirements.txt"),
  },
  {
    label: "Kernel capability extras",
    file: path.join(
      release,
      "win-unpacked",
      "resources",
      "kernel",
      "requirements-capabilities.txt",
    ),
  },
  // The voice files the installed app runs. (A wake model is audited separately below: none is required, but one
  // that ships must be a real-speech, evaluated model.)
  {
    label: "Speech worker",
    file: path.join(release, "win-unpacked", "resources", "kernel", "stt.py"),
  },
  {
    label: "Voice runtime",
    file: path.join(release, "win-unpacked", "resources", "kernel", "voice_runtime.py"),
  },
  {
    label: "Wake scorer",
    file: path.join(release, "win-unpacked", "resources", "kernel", "wake_word.py"),
  },
  {
    label: "Wake features",
    file: path.join(release, "win-unpacked", "resources", "kernel", "wake_features.py"),
  },
  // Files the installed app reads from resources/ (never from app.asar): the document OCR script, the kernel tool
  // table the MCP server is built from, the fine-tune script, the MCP guide it serves and the Install Manager's
  // shipped tool list. A missing one breaks a feature only after install, so the build refuses it here.
  {
    label: "Document OCR script",
    file: path.join(release, "win-unpacked", "resources", "kernel", "document_ocr.py"),
  },
  {
    label: "Kernel tool table (MCP)",
    file: path.join(release, "win-unpacked", "resources", "kernel", "tools.py"),
  },
  {
    label: "Fine-tune script",
    file: path.join(release, "win-unpacked", "resources", "kernel", "finetune_lora.py"),
  },
  // The learning-loop evaluator spawns this script (a real file under resources/, never inside app.asar); it reads
  // its fixed suite from resources/testing/evals and requires core-bench.cjs beside it.
  {
    label: "Brain self-test",
    file: path.join(release, "win-unpacked", "resources", "scripts", "brain-selftest.cjs"),
  },
  {
    label: "Brain self-test helper",
    file: path.join(release, "win-unpacked", "resources", "scripts", "core-bench.cjs"),
  },
  {
    label: "Brain self-test suite",
    file: path.join(
      release,
      "win-unpacked",
      "resources",
      "testing",
      "evals",
      "brain-selftest",
      "suite.json",
    ),
  },
  {
    label: "Brain self-test language and tool items",
    file: path.join(
      release,
      "win-unpacked",
      "resources",
      "testing",
      "evals",
      "core-ab",
      "tools.json",
    ),
  },
  {
    label: "MCP guide",
    file: path.join(release, "win-unpacked", "resources", "docs", "FRIDAY_MCP.md"),
  },
  {
    label: "Install Manager tool list",
    file: path.join(release, "win-unpacked", "resources", "config", "install-extensions.json"),
  },
  // Files the installed app and its setup read from resources/ at first run (the hosts list and the chat tiers are
  // required at load, the archive unpacker and the speech and text modules run on demand). A later packaging filter
  // that drops one would leave the build READY and break the installed app, so each is named here.
  ...[
    ["Download hosts", "config", "download-hosts.json"],
    ["Chat tiers", "config", "chat-tiers.json"],
    ["Data archive unpacker", "scripts", "unpack-data-archive.py"],
    ["Speech chain", "kernel", "tts_chain.py"],
    ["Voice text front-end", "kernel", "voice_text_frontend.py"],
    ["Hindi transliteration", "kernel", "lekhani_translit.py"],
    ["PDF text reader", "kernel", "pdf_text.py"],
    ["On-demand requirements", "kernel", "requirements-ondemand.txt"],
    ["Console bar", "scripts", "console-bar.cjs"],
    ["Console probe", "scripts", "console-probe.cjs"],
    ["Console table", "scripts", "console-table.cjs"],
  ].map(([label, folder, name]) => ({
    label,
    file: path.join(release, "win-unpacked", "resources", folder, name),
  })),
  {
    label: "Config",
    file: path.join(release, "win-unpacked", "resources", "config", "kernel.yaml"),
  },
  {
    label: "Version contract",
    file: path.join(release, "win-unpacked", "resources", "config", "toolchain-versions.json"),
  },
  {
    label: "Runtime repair helper",
    file: path.join(
      release,
      "win-unpacked",
      "resources",
      "installer",
      "build",
      "repair-runtime.ps1",
    ),
  },
  {
    label: "Installer lifecycle helper",
    file: path.join(release, "win-unpacked", "resources", "installer", "build", "close-friday.ps1"),
  },
  {
    // Second copy of the 2D companion artwork, outside app.asar (public/character/friday/base.png is the one file the
    // folder holds). The check names that file, so a folder that is there but empty fails and the size shown is real.
    label: "Character assets",
    file: path.join(release, "win-unpacked", "resources", "character", "friday", "base.png"),
    min: 0.01,
  },
].filter(Boolean);

let failed = 0;
const packageAudit = IDENTITY.auditPackageIdentity(root);
if (!packageAudit.ok) {
  for (const problem of packageAudit.problems) {
    printError(`[FRIDAY] IDENTITY ${problem}`);
  }
  failed += packageAudit.problems.length;
} else {
  pass(`[FRIDAY] ok       Package identity: ${packageAudit.kinds.join(", ")}`);
}

for (const check of checks) {
  if (!fs.existsSync(check.file)) {
    printError(`[FRIDAY] MISSING  ${check.label}: ${check.file}`);
    failed++;
    continue;
  }
  const sizeMb = fs.statSync(check.file).size / (1024 * 1024);
  if (check.min && sizeMb < check.min) {
    printError(
      `[FRIDAY] TOO SMALL ${check.label}: ${mb(check.file)} (expected >= ${check.min} MB)`,
    );
    failed++;
    continue;
  }
  pass(`[FRIDAY] ok       ${check.label}: ${path.relative(root, check.file)} (${mb(check.file)})`);
}

// Electron fuses are part of the executable (electron-builder flips them from `electronFuses`). FRIDAY needs RunAsNode
// (it starts its own executable as Node) and wants the other two off; a build that lost them says so here.
{
  const exe = path.join(release, "win-unpacked", "FRIDAY.exe");
  const reader = path.join(root, "node_modules", "@electron", "fuses", "dist", "bin.js");
  if (fs.existsSync(exe) && fs.existsSync(reader)) {
    const read = spawnSync(process.execPath, [reader, "read", "--app", exe], { encoding: "utf8" });
    const text = `${read.stdout || ""}`;
    const want = [
      ["RunAsNode", "Enabled"],
      ["EnableNodeCliInspectArguments", "Disabled"],
      ["GrantFileProtocolExtraPrivileges", "Disabled"],
    ];
    const wrong = want.filter(([name, state]) => !new RegExp(`${name} is ${state}`).test(text));
    if (read.status !== 0 || wrong.length) {
      printError(
        `[FRIDAY] FUSES    the executable's fuses are not as electron-builder.yml asks: ${wrong.map(([n, st]) => `${n} should be ${st}`).join(", ") || "could not be read"}`,
      );
      failed++;
    } else {
      pass(
        "[FRIDAY] ok       Electron fuses: RunAsNode on, inspect arguments off, file:// extras off",
      );
    }
  }
}

// The owner's own settings, keys and tool list must never be inside the installer, even when the build ran from a
// folder that is also the FRIDAY folder (electron-builder.yml filters the same names).
{
  const packedConfig = path.join(release, "win-unpacked", "resources", "config");
  // The same names as the /config/ lines of .gitignore and the config filter of electron-builder.yml
  // (core/__tests__/packaged-config-load.test.ts keeps the three equal).
  const privateFiles = [
    "build-root.json",
    "capabilities.json",
    "capability-packs.json",
    "connectors.json",
    "dev-changesets.json",
    "first-run.json",
    "friday-camera.json",
    "friday-preferences.json",
    "friday-screen-vision.json",
    "friday-settings.json",
    "friday-storage.json",
    "github.json",
    "install-extensions.user.json",
    "mcp-servers.json",
    "provider-access.json",
    "provider-endpoints.json",
    "provider-keys.json",
    "voice-ear-usage.json",
    ".seed-state.json",
    "companion-features.json",
    "companion.json",
    "builtins-last.json",
    "services.json",
    "friday.json",
    "models.json",
    "paths.json",
    "permissions.json",
    "providers.json",
  ];
  const leaked = privateFiles.filter((name) => fs.existsSync(path.join(packedConfig, name)));
  // A backup beside a settings file (*.bak) is the owner's copy of it.
  if (fs.existsSync(packedConfig))
    for (const name of fs.readdirSync(packedConfig)) if (/\.bak$/i.test(name)) leaked.push(name);
  for (const name of ["user", "security"]) {
    const dir = path.join(packedConfig, name);
    if (fs.existsSync(dir)) leaked.push(`${name}/`);
  }
  if (leaked.length) {
    printError(
      `[FRIDAY] PRIVATE  the installer carries the owner's own files in resources/config: ${leaked.join(", ")}`,
    );
    failed += leaked.length;
  } else if (fs.existsSync(packedConfig)) {
    pass("[FRIDAY] ok       No owner settings, keys or tool list inside resources/config");
  }
}

// The wake word. FRIDAY ships no wake model until one is trained on real recordings and meets its held-out
// targets (scripts/train-friday-wake.py); until then the transcript matcher answers. A model that does ship
// must say so in its own manifest, so a synthetic or unevaluated scorer can never reach a build.
{
  const manifestFile = path.join(release, "win-unpacked", "resources", "wake", "friday-wake.json");
  if (!fs.existsSync(manifestFile)) {
    pass("[FRIDAY] ok       Wake model: none shipped (the transcript matcher answers)");
  } else {
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    } catch {
      manifest = null;
    }
    const evaluation = (manifest && manifest.evaluation) || {};
    const real =
      manifest &&
      manifest.kind === "friday-linear-v2" &&
      manifest.provenance === "real-speech" &&
      manifest.production === true &&
      evaluation.meetsTargets === true &&
      evaluation.independent === true;
    if (real) {
      pass("[FRIDAY] ok       Wake model: real-speech, held-out targets met");
    } else {
      printError(
        "[FRIDAY] WAKE     resources/wake holds a model that is synthetic, unevaluated or unreadable; remove it or train a real-speech one",
      );
      failed++;
    }
  }
}

// Identity of the packaged executable: product name, publisher and the
// normal-user manifest must all be present. The installer may elevate, but the
// Electron app itself must not: elevated renderer windows can lose Windows TSF
// input across chat, terminal and every other editable control.
const exe = path.join(release, "win-unpacked", "FRIDAY.exe");
if (process.platform === "win32" && fs.existsSync(exe)) {
  try {
    const ps = `$i=(Get-Item '${exe}').VersionInfo; "$($i.ProductName)|$($i.CompanyName)|$($i.FileVersion)|$($i.ProductVersion)|$($i.FileMajorPart).$($i.FileMinorPart).$($i.FileBuildPart).$($i.FilePrivatePart)"`;
    const probed = spawnDirect("powershell", ["-NoProfile", "-Command", ps]);
    if (probed.status !== 0) {
      throw new Error(String(probed.stderr || "powershell identity probe failed").trim());
    }
    const info = String(probed.stdout || "").trim();
    const [product, company, fileVersion, productVersion, fileVersionRaw] = info.split("|");
    // "FRIDAY Test" is the separate Windows identity of a TEST build; every
    // other product name means the branding step did not run.
    if (product !== IDENTITY.PRODUCT && product !== IDENTITY.TEST_PRODUCT) {
      printError(
        `[FRIDAY] BRANDING product name is "${product}" — expected ${IDENTITY.PRODUCT} (branding step failed)`,
      );
      failed++;
    } else {
      pass(`[FRIDAY] ok       Identity: ${info}`);
    }
    const expectedFile = identity.windowsFileVersion;
    const seenFile = String(fileVersion || "")
      .replace(/\0/g, "")
      .trim();
    const seenRaw = String(fileVersionRaw || "")
      .replace(/\0/g, "")
      .trim();
    // Binary FILEVERSION + ProductVersion are the public identity. Windows
    // FileVersionInfo.FileVersion drops a trailing .0 when FilePrivatePart is
    // 0, so "1.0.0" for public 1.0.0.0 is the same resource, not npm encoding.
    if (!engine.fileVersionStringMatches(seenFile, expectedFile)) {
      printError(
        `[FRIDAY] VERSION  FileVersion is "${fileVersion}" — expected ${expectedFile} (public identity, not npm ${npmVersion})`,
      );
      failed++;
    }
    if (seenRaw && seenRaw !== expectedFile) {
      printError(
        `[FRIDAY] VERSION  FILEVERSION resource is "${fileVersionRaw}" — expected ${expectedFile}`,
      );
      failed++;
    }
    const expectedProduct = identity.releaseVersion;
    const seenProduct = String(productVersion || "")
      .replace(/\0/g, "")
      .trim();
    if (seenProduct && seenProduct !== expectedProduct && seenProduct !== expectedFile) {
      printError(
        `[FRIDAY] VERSION  ProductVersion is "${productVersion}" — expected ${expectedProduct}`,
      );
      failed++;
    }
    if (!company || !company.includes(IDENTITY.OWNER.split(" ")[0])) {
      printError(`[FRIDAY] BRANDING publisher is "${company}" — expected ${IDENTITY.PUBLISHER}`);
      failed++;
    }
  } catch (error) {
    // The product name, publisher and version of the EXE could not be read. On a strict run nothing may pass unread.
    if (strict) {
      printError(`[FRIDAY] IDENTITY the executable's identity could not be read: ${error.message}`);
      failed++;
    } else {
      skip(`[FRIDAY] identity check not run: ${error.message}`);
    }
  }

  const buffer = fs.readFileSync(exe);
  const hasAsInvoker = buffer.includes(Buffer.from("asInvoker", "latin1"));
  const hasAdmin = buffer.includes(Buffer.from("requireAdministrator", "latin1"));
  if (!hasAsInvoker || hasAdmin) {
    printError(
      `[FRIDAY] BRANDING executable must run as the signed-in user (asInvoker); ` +
        `asInvoker=${hasAsInvoker}, requireAdministrator=${hasAdmin}`,
    );
    failed++;
  } else {
    pass("[FRIDAY] ok       Runs as signed-in user (asInvoker)");
  }
}

// Development-only helpers must stay in the git checkout. They must never
// land inside the installed Windows product.
const packedScripts = path.join(release, "win-unpacked", "resources", "scripts");
if (fs.existsSync(packedScripts)) {
  const banned = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (/^cloud-agent-/i.test(name) || name === "ci-workflow-run.sh") {
        banned.push(path.relative(packedScripts, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(packedScripts);
  if (banned.length) {
    printError(`[FRIDAY] PACKAGING ships development-only scripts: ${banned.join(", ")}`);
    failed++;
  } else {
    pass("[FRIDAY] ok       Packaged scripts exclude cloud-environment / CI helpers");
  }
}
const packedResources = path.join(release, "win-unpacked", "resources");
for (const extra of [
  ["Kernel tests", path.join(packedResources, "kernel", "tests")],
  ["Kernel bytecode cache", path.join(packedResources, "kernel", "__pycache__")],
  ["Kernel test-runner cache", path.join(packedResources, "kernel", ".pytest_cache")],
  ["Kernel test-runner settings", path.join(packedResources, "kernel", "pytest.ini")],
  ["Kernel type-check baseline", path.join(packedResources, "kernel", "pyright-baseline.txt")],
]) {
  if (fs.existsSync(extra[1])) {
    printError(`[FRIDAY] PACKAGING ships ${extra[0]}: ${extra[1]}`);
    failed++;
  }
}

// What a build leaves in <FRIDAY folder>\installer when that folder is the build folder (place-build.cjs: the EXEs
// of earlier builds, their manifests, the packs and logs) is the owner's. Packing it would put the previous EXEs inside
// the next one, so none of it may be in the package.
{
  const packedInstaller = path.join(packedResources, "installer");
  const stray = ["installers", "manifests", "packs", "logs"].filter((name) =>
    fs.existsSync(path.join(packedInstaller, name)),
  );
  if (stray.length) {
    printError(
      `[FRIDAY] PACKAGING the installer folder carries build output: ${stray.map((name) => `installer/${name}`).join(", ")}`,
    );
    failed += stray.length;
  } else if (fs.existsSync(packedInstaller)) {
    pass("[FRIDAY] ok       No earlier builds, manifests or packs inside resources/installer");
  }
}

// The starter kit the app seeds into a checkout used as the FRIDAY folder is that folder's own state, never part of
// the installer (electron-builder.yml filters the same ids; scripts/builtins-manifest.cjs lists them once).
{
  const seeded = [];
  for (const [tree, items] of Object.entries(USER_STATE_ITEMS))
    for (const item of items)
      if (fs.existsSync(path.join(packedResources, tree, ...item.split("/"))))
        seeded.push(`${tree}/${item}`);
  if (seeded.length) {
    printError(
      `[FRIDAY] PRIVATE  the installer carries the starter kit seeded into the build folder: ${seeded.slice(0, 8).join(", ")}${seeded.length > 8 ? ", ..." : ""}`,
    );
    failed += seeded.length;
  } else if (fs.existsSync(packedResources)) {
    pass("[FRIDAY] ok       No seeded starter kit inside the packaged capability trees");
  }
}

// The packaged renderer must live inside app.asar exactly where the main
// process looks for it: app.getAppPath()/dist-desktop/index.html plus its
// hashed assets. This catches a stale or missing desktop build before the app
// is ever launched.
const asarFile = path.join(release, "win-unpacked", "resources", "app.asar");
if (fs.existsSync(asarFile)) {
  try {
    const entries = require("@electron/asar").listPackage(asarFile);
    const norm = entries.map((e) => e.replace(/\\/g, "/"));
    // The setup scripts reach the network probe through scripts/electron-module.cjs; it lives in app.asar/electron.
    if (!norm.includes("/electron/net-probe.cjs")) {
      printError("[FRIDAY] MISSING  app.asar/electron/net-probe.cjs (the download host probe)");
      failed++;
    } else {
      pass("[FRIDAY] ok       Download host probe: app.asar/electron/net-probe.cjs");
    }
    const hasIndex = norm.includes("/dist-desktop/index.html");
    const assets = norm.filter((e) => e.startsWith("/dist-desktop/assets/"));
    const hasJs = assets.some((e) => e.endsWith(".js"));
    const hasCss = assets.some((e) => e.endsWith(".css"));
    if (!hasIndex || !hasJs || !hasCss) {
      printError(
        `[FRIDAY] MISSING  packaged renderer inside app.asar ` +
          `(index=${hasIndex}, js=${hasJs}, css=${hasCss}) — run "npm run build:desktop" first`,
      );
      failed++;
    } else {
      pass(`[FRIDAY] ok       Packaged renderer: app.asar/dist-desktop (${assets.length} assets)`);
      // The fonts ship inside the app (src/lib/friday/fonts.ts). A bundler that drops that import leaves the
      // installed app on system fonts without any error, so the faces the text depends on are checked here.
      const need = [
        ["Orbitron (headings)", /\/orbitron-latin-wght-normal-[^/]+\.woff2$/],
        ["Rajdhani (body)", /\/rajdhani-latin-400-normal-[^/]+\.woff2$/],
        ["Rajdhani Devanagari (Hindi)", /\/rajdhani-devanagari-400-normal-[^/]+\.woff2$/],
        ["JetBrains Mono (code)", /\/jetbrains-mono-latin-wght-normal-[^/]+\.woff2$/],
      ];
      // Only what the main process requires at run time may ride in app.asar (package.json `dependencies`). The
      // renderer is already bundled into dist-desktop, so a build tool or a UI package in the archive means a
      // dependency was put in the wrong set: the installer grows by about 170 MB and installs slower for nothing.
      const prod = new Set(
        Object.keys(
          JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies || {},
        ),
      );
      const packed = new Set(
        norm
          .map((e) => e.match(/^\/node_modules\/(@[^/]+\/[^/]+|[^/]+)/))
          .filter(Boolean)
          .map((m) => m[1]),
      );
      const extra = [...packed].filter((name) => !prod.has(name) && !prod.has(name.split("/")[0]));
      // A production dependency's own dependencies are allowed; the closure is small, so a long list is the sign.
      if (packed.size > prod.size * 12 + 12) {
        printError(
          `[FRIDAY] BLOATED  app.asar carries ${countText(packed.size, "package")} for ${countText(prod.size, "production dependency")} (${extra.slice(0, 6).join(", ")}...): move renderer and build packages to devDependencies`,
        );
        failed++;
      } else {
        pass(
          `[FRIDAY] ok       app.asar carries ${countText(packed.size, "package")} for ${countText(prod.size, "production dependency")}`,
        );
      }
      const lost = need.filter(([, pattern]) => !assets.some((e) => pattern.test(e)));
      if (lost.length) {
        printError(
          `[FRIDAY] MISSING  bundled font files in app.asar: ${lost.map(([name]) => name).join(", ")}`,
        );
        failed++;
      } else {
        pass("[FRIDAY] ok       Bundled fonts are in app.asar (no font server is used)");
      }
    }
  } catch (error) {
    // An archive that cannot be listed passes none of the renderer, font or version checks above.
    printError(`[FRIDAY] MISSING  app.asar cannot be inspected (${error.message})`);
    failed++;
  }
} else {
  // No archive means no renderer, fonts or packaged version to check: that is a failed build, not a skipped check.
  printError(
    `[FRIDAY] MISSING  app.asar: ${asarFile} (renderer, fonts and version cannot be checked)`,
  );
  failed++;
}

// The packaged app must carry the version this release claims, everywhere the
// app and the updater read it from: package.json, the packaged app.asar and
// (when produced) electron-builder's latest.yml.
if (expectedVersion && expectedVersion !== publicVersion) {
  printError(
    `[FRIDAY] VERSION  release claims ${expectedVersion} — canonical identity is ${publicVersion}`,
  );
  failed++;
}

{
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  if (pkgVersion !== npmVersion) {
    printError(
      `[FRIDAY] VERSION  package.json is ${pkgVersion} — npm encoding of ${publicVersion} is ${npmVersion}`,
    );
    failed++;
  } else {
    pass(`[FRIDAY] ok       Version contract: public ${publicVersion} · npm ${npmVersion}`);
  }
  if (fs.existsSync(asarFile)) {
    try {
      const packed = JSON.parse(
        require("@electron/asar").extractFile(asarFile, "package.json").toString("utf8"),
      );
      if (packed.version !== npmVersion) {
        printError(
          `[FRIDAY] VERSION  packaged app.asar is ${packed.version} — expected npm ${npmVersion}`,
        );
        failed++;
      } else {
        pass(`[FRIDAY] ok       Packaged npm version: ${packed.version}`);
      }
    } catch (error) {
      skip(`[FRIDAY] packaged version check not run: ${error.message}`);
    }
    const canonicalPacked = path.join(
      release,
      "win-unpacked",
      "resources",
      "config",
      "friday-version.json",
    );
    if (fs.existsSync(canonicalPacked)) {
      try {
        const packedId = engine.identityFromCanonical(
          JSON.parse(fs.readFileSync(canonicalPacked, "utf8")),
        );
        if (!packedId || packedId.releaseVersion !== publicVersion) {
          printError(
            `[FRIDAY] VERSION  packaged friday-version.json is ${packedId?.releaseVersion} — expected ${publicVersion}`,
          );
          failed++;
        } else {
          pass(`[FRIDAY] ok       Packaged public version: ${packedId.releaseVersion}`);
        }
      } catch (error) {
        printError(`[FRIDAY] VERSION  packaged friday-version.json unreadable: ${error.message}`);
        failed++;
      }
    } else if (fs.existsSync(path.join(release, "win-unpacked"))) {
      printError("[FRIDAY] VERSION  packaged config/friday-version.json is missing");
      failed++;
    }
  }
  const latest = path.join(release, "latest.yml");
  if (fs.existsSync(latest)) {
    const body = fs.readFileSync(latest, "utf8");
    if (!new RegExp(`version:\\s*${publicVersion.replace(/\./g, "\\.")}\\b`).test(body)) {
      printError(`[FRIDAY] VERSION  latest.yml does not declare ${publicVersion}`);
      failed++;
    } else {
      pass("[FRIDAY] ok       Update metadata: latest.yml matches");
    }
  }
}

// What the build was made from (electron/update-record.cjs): the packaged copy must be whole and be the same build as the
// one beside the installer (same build id and commit; only the installer's SHA-256 is on the outer copy alone, and when
// both name it the hash has to match the real file). A build without either file (an older pipeline) is a note.
{
  const unpacked = path.join(release, "win-unpacked", "resources", "build-info.json");
  const outer = path.join(release, "build-info.json");
  if (fs.existsSync(unpacked) || fs.existsSync(outer)) {
    const read = (file) => {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        return null;
      }
    };
    const inner = fs.existsSync(unpacked) ? read(unpacked) : null;
    const outside = fs.existsSync(outer) ? read(outer) : null;
    const whole = (info) =>
      info && typeof info.buildId === "string" && info.buildId && typeof info.version === "string";
    const problems = [];
    if (!whole(inner)) problems.push("the packaged build-info.json is missing or unreadable");
    if (!whole(outside)) problems.push("release/build-info.json is missing or unreadable");
    if (whole(inner) && whole(outside)) {
      if (inner.buildId !== outside.buildId || inner.commit !== outside.commit) {
        problems.push("the packaged build-info.json is not the build beside the installer");
      }
      if (outside.version !== publicVersion) {
        problems.push(`build-info.json names ${outside.version}, expected ${publicVersion}`);
      }
      if (outside.installerSha256 && installerFile) {
        const hash = require("node:crypto").createHash("sha256");
        const fd = fs.openSync(installerFile, "r");
        try {
          const chunk = Buffer.allocUnsafe(1024 * 1024);
          for (let n = fs.readSync(fd, chunk, 0, chunk.length, null); n > 0;) {
            hash.update(chunk.subarray(0, n));
            n = fs.readSync(fd, chunk, 0, chunk.length, null);
          }
        } finally {
          fs.closeSync(fd);
        }
        const actual = hash.digest("hex");
        if (actual !== outside.installerSha256) {
          problems.push("build-info.json holds a different installer SHA-256 than the installer");
        }
      }
    }
    if (problems.length) {
      for (const problem of problems) printError(`[FRIDAY] BUILD-INFO  ${problem}`);
      failed++;
    } else {
      pass(`[FRIDAY] ok       Build id ${outside.buildId} (packaged copy matches)`);
    }
  } else {
    skip("[FRIDAY] build-info check not run: this build wrote no build-info.json");
  }
}

// The update path on the real installer: its block map, the manifest and
// checksums the app will read, and a differential download of a changed copy.
// PR Validation, FRIDAY Release and the CMD build all run this same step.
if (wantsInstaller && installerFile) {
  const result = spawnSync(
    process.execPath,
    [
      path.join(__dirname, "verify-update-path.cjs"),
      "--release",
      release,
      "--installer",
      installerFile,
      "--version",
      version,
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) failed++;
}

// Every relative require in electron/ must resolve inside the packaged app.asar.
// The shared pipeline runs this as its own phase; running it here as well means
// PR Validation (which calls verify-build) catches a module left out of the
// package before FRIDAY Release does.
if (!skipPackagedRequires && (wantsInstaller || mode === "dir")) {
  const asar = path.join(release, "win-unpacked", "resources", "app.asar");
  if (fs.existsSync(asar)) {
    const required = spawnSync(
      process.execPath,
      [path.join(__dirname, "packaged-requires.cjs"), "--asar", asar],
      { stdio: "inherit" },
    );
    if (required.status !== 0) failed++;
  }
}

// Final pre-publish gate: the update manifest must exist and every checksum in
// it must match the artifact on disk, or an installed FRIDAY could never prove
// what it downloaded.
if (requireManifest) {
  const manifestFile = path.join(release, "friday-update.json");
  const sumsFile = path.join(release, "SHA256SUMS.txt");
  if (!fs.existsSync(manifestFile) || !fs.existsSync(sumsFile)) {
    printError("[FRIDAY] MISSING  release manifest or SHA256SUMS.txt — run release-manifest.cjs");
    failed++;
  } else {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    if (manifest.version !== (expectedVersion || publicVersion)) {
      printError(
        `[FRIDAY] VERSION  update manifest says ${manifest.version} — expected ${expectedVersion || publicVersion}`,
      );
      failed++;
    }
    // A portable-only build (`build-windows.cmd portable`) has no installer: its portable EXE is the primary artifact.
    const primaryKind = wantsInstaller ? "installer" : "portable";
    const primary = (manifest.assets || []).find((a) => a.kind === primaryKind);
    if (!primary) {
      printError(
        wantsInstaller
          ? "[FRIDAY] MISSING  the update manifest lists no installer"
          : "[FRIDAY] MISSING  the update manifest lists no portable EXE",
      );
      failed++;
    }
    for (const asset of manifest.assets || []) {
      const file = path.join(release, asset.name);
      if (!fs.existsSync(file)) {
        printError(`[FRIDAY] MISSING  manifest asset ${asset.name}`);
        failed++;
        continue;
      }
      // The size is checked before anything is read: a file at or above the GitHub asset limit is named, not hashed.
      const limit = require("./build-pipeline.cjs").GITHUB_ASSET_LIMIT;
      if (fs.statSync(file).size >= limit) {
        printError(
          `[FRIDAY] TOO LARGE ${asset.name} is ${formatBytes(fs.statSync(file).size)}, at or above the GitHub asset limit (${formatBytes(limit)})`,
        );
        failed++;
        continue;
      }
      // Streamed in 1 MiB pieces: an installer of over a gigabyte is never held in memory.
      const digest = require("./place-build.cjs").sha256OfFile(fs, file);
      if (digest !== asset.sha256) {
        printError(`[FRIDAY] CHECKSUM ${asset.name} does not match the published manifest`);
        failed++;
      } else {
        pass(`[FRIDAY] ok       Checksum: ${asset.name}`);
      }
    }
  }
}

printLine("");

if (failed) {
  printError(`[FRIDAY] verification failed (${failed} problem${failed === 1 ? "" : "s"}).`);
  process.exit(1);
}
printLine("[FRIDAY] all Windows artifacts verified.");
printLine("[FRIDAY] next: run the installer, then confirm these in the install folder:");
console.log(
  renderList([
    { name: "FRIDAY.exe", reason: "starts normally (no UAC prompt, FRIDAY icon)" },
    { name: "Uninstall FRIDAY.exe", reason: "removes the app, keeps your FRIDAY data folder" },
  ]),
);
