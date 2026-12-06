/**
 * FRIDAY — custom signing hook for electron-builder.
 *
 * Why this exists:
 * electron-builder's built-in Windows signing step downloads and unpacks the
 * "winCodeSign" toolchain, which contains macOS symlinks (libcrypto.dylib,
 * libssl.dylib). On Windows without Developer Mode / admin rights 7-Zip cannot
 * create those symlinks and the build dies with:
 *
 *   ERROR: Cannot create symbolic link : A required privilege is not held by
 *   the client. : ...winCodeSign\...\darwin\10.12\lib\libcrypto.dylib
 *
 * Providing a custom `win.sign` hook makes electron-builder skip that download
 * entirely. The exe is still built, icon-stamped and branded (the resource editor runs
 * separately). Signing is done afterwards with `npm run sign:win`, which uses
 * the Windows SDK signtool directly and never touches that cache.
 *
 * If a real certificate is configured (CSC_LINK / CSC_KEY_PASSWORD), this hook
 * signs inline with signtool so packaged builds come out signed.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** The dotted numbers of an SDK folder name (`10.0.22621.0`) as a list; a folder that is not a version is [0]. */
function sdkVersion(name) {
  return /^\d+(\.\d+)*$/.test(String(name)) ? String(name).split(".").map(Number) : [0];
}

/** Positive when SDK version `a` is newer than `b`: compared number by number, never as text (10.0.9600.0 < 10.0.22621.0). */
function compareSdk(a, b) {
  const x = sdkVersion(a);
  const y = sdkVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The signtool of the newest installed Windows SDK as `{ path, version }`, or null. `env` is for tests. */
function findSignTool(env = process.env) {
  const roots = [
    path.join(env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Windows Kits", "10", "bin"),
    path.join(env["ProgramFiles"] || "C:/Program Files", "Windows Kits", "10", "bin"),
  ];
  let best = null;
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const version of fs.readdirSync(root)) {
      const exe = path.join(root, version, "x64", "signtool.exe");
      if (!fs.existsSync(exe)) continue;
      if (!best || compareSdk(version, best.version) > 0) best = { path: exe, version };
    }
  }
  return best;
}

exports.default = async function sign(configuration) {
  const pfx = process.env.CSC_LINK || process.env.WIN_CSC_LINK;
  const target = configuration.path;

  if (!pfx) {
    console.log(
      `[FRIDAY] skipping inline signing for ${path.basename(target)} (run "npm run sign:win" afterwards)`,
    );
    return;
  }

  const found = findSignTool();
  const signtool = found && found.path;
  if (!signtool) {
    console.warn(
      "[FRIDAY] CSC_LINK set but signtool.exe was not found — install the Windows 10/11 SDK. Skipping.",
    );
    return;
  }

  const args = [
    "sign",
    "/f",
    pfx,
    ...(process.env.CSC_KEY_PASSWORD ? ["/p", process.env.CSC_KEY_PASSWORD] : []),
    "/fd",
    "SHA256",
    "/tr",
    "http://timestamp.digicert.com",
    "/td",
    "SHA256",
    target,
  ];
  console.log(`[FRIDAY] signing ${path.basename(target)}`);
  execFileSync(signtool, args, { stdio: "inherit" });
};

exports.findSignTool = findSignTool;
exports.compareSdk = compareSdk;
