// FRIDAY · agents/core/safety-checkup
//
// What on this PC could leak a secret or run by surprise, by name and place only: keys and password files lying around,
// .env files, programs and disguised files in Downloads, the .ssh folder, entries of the hosts file, programs that start
// with Windows and the extensions of the browsers. No key, password or file content is ever read out.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const {
  agentFiles,
  isFolder,
  named,
  notThere,
  plural,
  readText,
  reader,
  walk,
} = require("../shared/file-job.cjs");

const KEYS =
  /^id_(?:rsa|dsa|ecdsa|ed25519)$|\.(?:ppk|pfx|p12|jks|keystore)$|(?:^|[_.-])private[_.-]?key/i;
const SECRETS =
  /^(?:credentials|secrets?|service[_-]?account).*\.(?:json|ya?ml|txt|ini)$|^\.(?:netrc|pgpass|npmrc)$|passwords?.*\.(?:txt|docx?|xlsx?|csv)$/i;
const ENV = /^\.env(?:\.(?!example|sample).+)?$/i;
const DISGUISED =
  /\.(?:pdf|docx?|xlsx?|jpe?g|png|txt|mp4|zip)\s*\.(?:exe|scr|com|bat|cmd|js|vbs|hta|lnk|msi|ps1)$/i;
const SCRIPT = /\.(?:scr|vbs|vbe|jse?|wsf|hta|bat|cmd|ps1|reg|jar)$/i;
const PROGRAM = /\.(?:exe|msi|msix|appx|com)$/i;

function browserFolders(home) {
  const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  return process.platform === "win32"
    ? [
        ["Chrome", path.join(local, "Google", "Chrome", "User Data")],
        ["Edge", path.join(local, "Microsoft", "Edge", "User Data")],
        ["Brave", path.join(local, "BraveSoftware", "Brave-Browser", "User Data")],
      ]
    : [
        ["Chrome", path.join(home, ".config", "google-chrome")],
        ["Chromium", path.join(home, ".config", "chromium")],
        ["Edge", path.join(home, ".config", "microsoft-edge")],
      ];
}

const foldersIn = (dir) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

/** The extensions of each browser with their names; a name in another language stands in the extension's own list. */
async function extensions(home) {
  const out = [];
  for (const [browser, root] of browserFolders(home))
    for (const profile of foldersIn(root).filter((name) => /^(?:Default|Profile \d+)$/.test(name)))
      for (const id of foldersIn(path.join(root, profile, "Extensions"))) {
        const dir = path.join(root, profile, "Extensions", id);
        const version = foldersIn(dir).sort().pop();
        if (!version) continue;
        let name = id;
        try {
          const manifest = JSON.parse(await readText(path.join(dir, version, "manifest.json")));
          const key = /^__MSG_(.+)__$/.exec(manifest.name || "")?.[1];
          const words = key
            ? JSON.parse(
                await readText(
                  path.join(
                    dir,
                    version,
                    "_locales",
                    manifest.default_locale || "en",
                    "messages.json",
                  ),
                ),
              )
            : {};
          const said = Object.entries(words).find(
            ([word]) => word.toLowerCase() === key?.toLowerCase(),
          )?.[1]?.message;
          name = String((key ? said : manifest.name) || id).slice(0, 80);
        } catch {
          /* its id is its name then */
        }
        out.push({ browser, name, id, version });
      }
  return out;
}

/** The names in the Startup folder of the start menu. */
function startupFolder() {
  try {
    return fs
      .readdirSync(
        path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Startup"),
      )
      .filter((name) => name.toLowerCase() !== "desktop.ini");
  } catch {
    return [];
  }
}

const runKey = (hive) =>
  new Promise((resolve) => {
    if (process.platform !== "win32") return resolve([]);
    return execFile(
      "reg",
      ["query", `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`],
      { encoding: "utf8", timeout: 15_000, windowsHide: true },
      (error, stdout) =>
        resolve(
          error
            ? []
            : stdout
                .split(/\r?\n/)
                .map((line) => /^\s{4}(.+?)\s{4}REG_\w+\s{4}/.exec(line)?.[1])
                .filter(Boolean),
        ),
    );
  });

async function look({ folder, home = os.homedir() } = {}, ctx = {}) {
  if (folder && !isFolder(folder)) return notThere(folder);
  const places = folder
    ? [folder]
    : [
        ...new Set(
          ["Downloads", "Documents", "Desktop"].map((n) => agentFiles.defaultFolder(n, home)),
        ),
      ].filter((dir) => isFolder(dir) && dir !== home);
  const files = [];
  for (const place of places)
    files.push(...(await walk(place, { depth: 4, signal: ctx.signal })).files);
  const findings = [];
  const add = (level, title, own, advice) => {
    if (own.length)
      findings.push({
        level,
        title,
        count: own.length,
        files: own.slice(0, 40).map((file) => (typeof file === "string" ? file : file.path)),
        advice,
      });
  };
  const by = (form, not) =>
    files.filter((file) => form.test(file.name) && !(not && not.test(file.name)));
  add(
    "high",
    "Files that hide what they are",
    by(DISGUISED),
    "Do not open them. Delete them, or have them scanned.",
  );
  add(
    "high",
    "Private keys outside their folder",
    by(KEYS),
    "Move them to a safe place and make new ones if they were shared.",
  );
  add(
    "medium",
    "Files that sound like passwords or keys",
    by(SECRETS),
    "Keep these in a password manager.",
  );
  add(
    "medium",
    ".env files with settings",
    by(ENV),
    "Keep them out of shared folders and out of Git.",
  );
  add(
    "medium",
    "Scripts that run when opened",
    by(SCRIPT, DISGUISED),
    "Open them only when you know where they come from.",
  );
  if (process.platform !== "win32")
    add(
      "medium",
      "Files every user can change",
      files.filter((file) => file.mode & 0o002),
      "Take the write right away.",
    );

  const ssh = path.join(home, ".ssh");
  const sshFiles = isFolder(ssh) ? fs.readdirSync(ssh) : [];
  const publicKeys = [];
  for (const name of sshFiles.filter((item) => item.endsWith(".pub")))
    publicKeys.push({ name, kind: (await readText(path.join(ssh, name), 200)).split(/\s/)[0] });
  if (process.platform !== "win32" && sshFiles.length && fs.statSync(ssh).mode & 0o077)
    add(
      "high",
      "The .ssh folder is open to others",
      [ssh],
      "Only you should be able to read it (mode 700).",
    );

  const hostsFile =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "drivers", "etc", "hosts")
      : "/etc/hosts";
  const hosts = (await readText(hostsFile))
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/))
    .flatMap(([address, ...names]) => names.map((name) => ({ address, name })))
    .filter(
      ({ address, name }) =>
        !/^(?:127\.|::1$|0\.0\.0\.0$|fe00|ff0)/.test(address) || /\./.test(name),
    )
    .filter(({ name }) => !/^localhost/.test(name));
  const outside = hosts.filter(({ address }) => !/^(?:127\.|::1$|0\.0\.0\.0$)/.test(address));
  add(
    "medium",
    "Names the hosts file sends elsewhere",
    outside.map(({ name, address }) => `${name} → ${address}`),
    "Check that you or a program you know put them there.",
  );
  const startup = [
    ...(await runKey("HKCU")),
    ...(await runKey("HKLM")),
    ...(process.platform === "win32" ? startupFolder() : []),
  ];
  const browser = await extensions(home);
  const programs = by(PROGRAM, DISGUISED);
  const short = (item) =>
    `${item.title}: ${item.count} (${named(
      item.files.map((file) => (/→/.test(file) ? file : path.basename(file))),
      2,
    )}).`;
  return {
    ok: true,
    folder: places.join(", "),
    scanned: files.length,
    findings,
    programs: { count: programs.length, names: programs.slice(0, 40).map((file) => file.name) },
    startup,
    hosts,
    publicKeys,
    extensions: browser,
    actionable: false,
    summary: [
      `${plural(files.length, "file")} looked at by name in ${places.join(", ") || "no folder"}.`,
      findings.length ? findings.map(short).join(" ") : "Nothing risky by name.",
      `Programs waiting in these folders: ${programs.length}. Start with Windows: ${process.platform === "win32" ? startup.length : "only known on Windows"}. Browser extensions: ${browser.length}${browser.length ? ` (${named(browser)})` : ""}.`,
      "This goes by names and places; it is no virus scan.",
    ].join(" "),
  };
}

module.exports = reader(look);
