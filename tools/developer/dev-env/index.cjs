// FRIDAY · tools/developer/dev-env · Developer Environment
//
// "Command not found", solved: the PATH doctor, safe edits of your own PATH and variables with undo, saved sets of
// variables (profiles), a .env check that never shows a value, a new project from a template, and hosts entries.
// Only this Windows user's variables are written (HKCU\Environment through ./ps/env.ps1), never the machine's and
// never with setx, which cuts long values. What a change replaced is kept first, encrypted by Windows where FRIDAY can,
// so undo_last works. Values whose name looks like a secret are shown masked. The hosts file changes only inside
// FRIDAY's own marked block, after the owner approves the Windows prompt.

const fs = require("node:fs");
const net = require("node:net");
const crypto = require("node:crypto");
const path = require("node:path");
const P = require("./lib/path-tools.cjs");
const E = require("./lib/env-file.cjs");
const T = require("./lib/templates.cjs");
const long = require("../../system/windows-repair/lib/long-job.cjs");

const TITLE = "Developer Environment";
const TOOLKIT_ID = "tools/developer/dev-env";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const UNDO_MAX = 20;
const VALUE_MAX = 8000;
/** cmd.exe stops reading a PATH past this many characters. */
const PATH_LIMIT = 8191;

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const envOf = (ctx) => (ctx && ctx.deps && ctx.deps.env) || process.env;
const rootOf = (input, ctx) => String((ctx && ctx.root) || input.root || "");
const scoped = (input, ctx) => ({ ...ctx, root: rootOf(input, ctx) || undefined });

const exists = (ctx) => (ctx && ctx.deps && ctx.deps.exists) || ((folder) => fs.existsSync(folder));
const names = (ctx) => (folder) => {
  if (ctx && ctx.deps && ctx.deps.names) return ctx.deps.names(folder);
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
};

const ps = (ctx, params) =>
  runtime(ctx).runPowerShell(path.join(__dirname, "ps", "env.ps1"), params, { timeoutMs: 45_000 });

/* ----------------------------------------------------------------- secrets */

const SECRET_NAME =
  /(?:^|[_.-])(?:api|key|pwd|auth|private|dsn|cookie|session)(?:s|$|[_.-])|token|secret|passw(?:or)?d|passphrase|credential|(?:api|access|private|auth)key|connectionstring/i;
const SECRET_VALUE =
  /^(?:sk-|ghp_|github_pat_|gho_|xox[abp]-|AKIA|AIza|eyJ)[\w.-]{8,}|:\/\/[^/\s:]+:[^@\s]+@/;
const shown = (name, value) =>
  value == null
    ? null
    : SECRET_NAME.test(name) || SECRET_VALUE.test(value)
      ? "•••••• (hidden)"
      : value;

/* ------------------------------------------------------------------- store */

/** Undo steps and profiles: `<FRIDAY folder>/state/dev-env.json`, each entry encrypted by Windows in the app. */
function store(input, ctx) {
  const root = rootOf(input, ctx);
  if (!root) return null;
  const file = path.join(root, "state", "dev-env.json");
  const box = require(path.join(ELECTRON, "secret-box.cjs"));
  const plain = !require(path.join(ELECTRON, "credentials.cjs")).productionMode();
  return {
    async read(prefix) {
      await box.prime(file);
      const { values, missing } = box.readEntries(file);
      const rows = {};
      for (const [id, text] of Object.entries(values)) {
        if (!id.startsWith(prefix)) continue;
        try {
          rows[id.slice(prefix.length)] = JSON.parse(text);
        } catch {
          /* an entry that cannot be read is left alone */
        }
      }
      return { rows, missing };
    },
    write: (id, value) =>
      box.setEntry(file, id, value == null ? "" : JSON.stringify(value), { allowPlain: plain }),
  };
}
const NO_FOLDER = Object.freeze({
  ok: false,
  error:
    "Choose the FRIDAY folder first; what a change replaces is kept there, so it can be undone.",
});

async function undoSteps(kept) {
  const { rows } = await kept.read("undo:");
  return Object.entries(rows).sort(([a], [b]) => a.localeCompare(b));
}

/* --------------------------------------------------------- the environment */

async function readAll(ctx) {
  const out = await ps(ctx, { op: "read" });
  if (!out.ok) return out;
  const table = (rows) =>
    new Map(
      [rows]
        .flat()
        .filter(Boolean)
        .map((row) => [row.name.toLowerCase(), row]),
    );
  const user = table(out.user);
  const machine = table(out.machine);
  const plain = (map) => Object.fromEntries([...map.values()].map((row) => [row.name, row.value]));
  return {
    ok: true,
    user,
    machine,
    env: { ...envOf(ctx), ...plain(machine), ...plain(user) },
    pathOf: (map) => (map.get("path") ? map.get("path").value : ""),
  };
}

/**
 * What a write that ended without a clear answer (it was cut off, or failed half way) really left behind: "after" when
 * every value is the wanted one, "before" when none moved, else "mixed". `rows` is `[{ name, before, after }]`.
 */
async function landed(ctx, rows) {
  const now = await readAll(ctx);
  if (!now.ok) return "mixed";
  const all = (key) =>
    rows.every(
      (row) => (now.user.get(row.name.toLowerCase())?.value ?? null) === (row[key] ?? null),
    );
  return all("after") ? "after" : all("before") ? "before" : "mixed";
}
const NOT_TOLD =
  "The change is in place, but Windows did not finish telling running programs. Sign out and in again.";

/**
 * Writes this user's variables: `changes` is `[{ name, value|null, kind? }]`. The old values are kept first; without
 * that record nothing is written. The helper refuses when a value moved since it was read.
 */
async function write(input, ctx, state, what, changes) {
  const kept = store(input, ctx);
  if (!kept) return NO_FOLDER;
  const rows = changes.map(({ name, value, kind }) => {
    const old = state.user.get(name.toLowerCase()) || null;
    return {
      name: old ? old.name : name,
      value,
      kind:
        value == null
          ? null
          : kind || (/%[^%]+%/.test(value) ? "ExpandString" : old ? old.kind : "String"),
      before: old ? { value: old.value, kind: old.kind } : null,
    };
  });
  const odd = rows.find((row) => row.before && !/^(String|ExpandString)$/.test(row.before.kind));
  if (odd)
    return { ok: false, error: `${odd.name} is not a text variable, so FRIDAY leaves it alone.` };
  // Windows passes the helper at most 32,767 characters; a longer change is refused, never cut.
  const payload = {
    op: "write",
    changes: rows.map(({ before, ...row }) => ({ ...row, expect: before ? before.value : null })),
  };
  if (Buffer.byteLength(JSON.stringify(payload)) > 22_000)
    return {
      ok: false,
      error: "That change is too long for Windows to pass in one step. Nothing was changed.",
    };
  const stepId = `undo:${String(Date.now()).padStart(15, "0")}-${crypto.randomBytes(3).toString("hex")}`;
  const saved = await kept.write(stepId, { at: new Date().toISOString(), what, rows });
  if (!saved.ok)
    return {
      ok: false,
      error: `Nothing was changed: the old value could not be kept for undo. ${saved.error}`,
    };
  const out = await ps(ctx, payload);
  const wrong = [out.wrong || []].flat();
  const left =
    out.ok || out.moved || wrong.length
      ? null
      : await landed(
          ctx,
          rows.map((row) => ({
            name: row.name,
            before: row.before ? row.before.value : null,
            after: row.value,
          })),
        );
  if (!out.ok && left !== "after") {
    // The old values are forgotten only when it is sure that nothing changed.
    if (out.moved || left === "before") await kept.write(stepId, null);
    return {
      ok: false,
      error: out.moved
        ? `${out.moved} was changed by another program just now, so FRIDAY changed nothing. Try again.`
        : wrong.length
          ? `Windows did not keep ${wrong.join(", ")}. undo_last puts the old values back.`
          : left === "mixed"
            ? `The change may be half done: ${out.error || "Windows gave no answer."} The old values are kept; undo_last can put them back.`
            : out.error || "Windows did not take the change.",
    };
  }
  const steps = await undoSteps(kept);
  for (const [id] of steps.slice(0, Math.max(0, steps.length - UNDO_MAX)))
    await kept.write(`undo:${id}`, null);
  return {
    ok: true,
    undo: "undo_last",
    note: left
      ? NOT_TOLD
      : out.told
        ? "Open a new terminal; the ones already open keep the old values."
        : "Sign out and in again; Windows did not pass the change on to running programs.",
  };
}

const PATH_KEY = "Path";
/** Variables Windows itself lives on, or that load code into every program. */
const LOCKED_NAME =
  /^(?:pathext|comspec|systemroot|windir|systemdrive|os|number_of_processors|processor_.*|username|userprofile|userdomain|homedrive|homepath|appdata|localappdata|programdata|programfiles.*|commonprogram.*|public|allusersprofile|psmodulepath|(?:cor|coreclr)_(?:enable_profiling|profiler.*)|friday_.*|tessdata_prefix)$/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_.()-]{0,127}$/;

function checkName(name) {
  if (!NAME.test(name))
    return "A variable name has letters, digits and _ only, and starts with a letter.";
  if (/^path$/i.test(name))
    return "PATH is changed with path_add, path_remove and path_dedupe, one folder at a time.";
  if (LOCKED_NAME.test(name))
    return `${name} belongs to Windows or to FRIDAY's own setup, so it is left alone.`;
  return null;
}
function checkValue(value) {
  if (/[\0\r\n]/.test(value)) return "A variable holds one line of text.";
  if (value.length > VALUE_MAX) return `That value is longer than ${VALUE_MAX} characters.`;
  return null;
}

async function setMany(input, ctx, what, pairs, probe) {
  for (const { name, value } of pairs) {
    const bad = checkName(name) || (value == null ? null : checkValue(value));
    if (bad) return { ok: false, refused: true, name, error: bad };
  }
  const state = await readAll(ctx);
  if (!state.ok) return state;
  const changes = pairs.filter(({ name, value }) => {
    const old = state.user.get(name.toLowerCase());
    return value == null ? Boolean(old) : !old || old.value !== value;
  });
  const view = changes.map(({ name, value }) => ({
    name,
    before: shown(name, state.user.get(name.toLowerCase())?.value ?? null),
    now: shown(name, value),
    ...(state.machine.has(name.toLowerCase())
      ? {
          note:
            value == null
              ? "The machine-wide value applies again."
              : "It wins over the machine-wide value for you.",
        }
      : {}),
  }));
  if (!changes.length)
    return { ok: true, changed: false, meaning: "Nothing to change; it is already so." };
  if (probe) return { ok: true, probe: true, would: what, changes: view };
  const done = await write(input, ctx, state, what, changes);
  return done.ok ? { ...done, changed: true, changes: view } : done;
}

/* -------------------------------------------------------------------- PATH */

async function pathDoctor(input, ctx) {
  const state = await readAll(ctx);
  if (!state.ok) return state;
  const command = input.command ? String(input.command).trim() : "";
  if (command && !/^[\w.+-]{1,64}$/.test(command))
    return { ok: false, error: "Name one command, such as npm." };
  const machine = state.pathOf(state.machine);
  const user = state.pathOf(state.user);
  const found = P.examine({
    machine,
    user,
    env: state.env,
    exists: exists(ctx),
    names: names(ctx),
    command,
  });
  const root = rootOf(input, ctx);
  const row = (entry) => ({
    entry: entry.raw,
    in: entry.scope === "user" ? "your PATH" : "machine PATH",
    ...(entry.problem ? { problem: entry.problem } : {}),
    ...(P.isManaged(entry.raw, state.env, root) ? { keptBySetup: true } : {}),
  });
  const broken = found.entries.filter((entry) => entry.problem && !entry.duplicateOf);
  const doubled = found.entries.filter((entry) => entry.duplicateOf);
  const own = P.split(envOf(ctx).PATH || envOf(ctx).Path || "").map((entry) =>
    P.keyOf(entry, state.env),
  );
  const stale = found.entries.some((entry) => !entry.problem && !own.includes(entry.key));
  const length = machine.length + user.length + 1;
  const fixes = [];
  const say = found.command;
  if (say && !say.found) fixes.push(say.meaning);
  if (doubled.some((entry) => entry.scope === "user"))
    fixes.push("path_dedupe removes the doubled entries of your PATH.");
  if (broken.some((entry) => entry.scope === "user"))
    fixes.push("path_remove takes out an entry that leads nowhere.");
  if (say && say.found && stale)
    fixes.push(
      "Open a new terminal: programs opened before the last PATH change still use the old one.",
    );
  return {
    ok: true,
    healthy: !broken.length && !doubled.length && length < PATH_LIMIT && !(say && !say.found),
    counts: {
      entries: found.entries.length,
      missing: broken.length,
      duplicates: doubled.length,
      shadowed: found.shadowed.length,
    },
    ...(say ? { command: say } : {}),
    missing: broken.map(row),
    duplicates: doubled.map((entry) => ({
      ...row(entry),
      alreadyIn: entry.duplicateOf === "user" ? "your PATH" : "machine PATH",
    })),
    shadowed: found.shadowed,
    ...(length >= PATH_LIMIT
      ? { tooLong: `PATH has ${length} characters; the command prompt reads ${PATH_LIMIT}.` }
      : {}),
    fixes,
    yourPath: P.split(user),
  };
}

/** A folder a PATH entry may name: full, existing, no `;` or quote. */
function folderFor(raw, state, ctx) {
  const text = String(raw || "")
    .trim()
    .replace(/^"(.*)"$/, "$1");
  if (!text || /["<>|?*;\0\r\n]/.test(text))
    return { error: "Give one folder, without ; or quotes." };
  const folder = P.folderOf(text, state.env);
  if (!path.win32.isAbsolute(folder) || /^[\\/][^\\/]/.test(folder))
    return { error: "Give the full folder, such as C:\\Tools\\bin." };
  if (/^\\\\/.test(folder))
    return {
      error:
        "A network folder on PATH slows every command and is not safe; use a folder on this PC.",
    };
  if (!exists(ctx)(folder)) return { error: `The folder ${folder} does not exist.` };
  return { text: text.replace(/(?<=[^:])\\+$/, ""), key: P.keyOf(text, state.env) };
}

async function changePath(input, ctx, make) {
  const state = await readAll(ctx);
  if (!state.ok) return state;
  const user = state.pathOf(state.user);
  const plan = make(state, user);
  if (plan.answer) return plan.answer;
  if (input.probe) return { ok: true, probe: true, would: plan.what, ...plan.view };
  const old = state.user.get("path");
  const done = await write(input, ctx, state, plan.what, [
    { name: PATH_KEY, value: plan.value, kind: old ? old.kind : "ExpandString" },
  ]);
  return done.ok
    ? { ...done, changed: true, ...plan.view, entries: P.split(plan.value).length }
    : done;
}

/* ---------------------------------------------------------------- projects */

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

async function newProject(input, ctx) {
  const name = String(input.name || "").trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) || RESERVED.test(name))
    return {
      ok: false,
      error: "A project name starts with a letter and has letters, digits, - and _ only.",
    };
  const kind = String(input.template || "node");
  if (!Object.hasOwn(T.TEMPLATES, kind))
    return { ok: false, error: `Templates: ${Object.keys(T.TEMPLATES).join(", ")}.` };
  const at = runtime(ctx).resolveWrite(
    scoped(input, ctx),
    path.join(String(input.folder || "projects"), name),
  );
  if (!at.ok) return at;
  if (
    fs.existsSync(at.path) &&
    (!fs.statSync(at.path).isDirectory() || fs.readdirSync(at.path).length)
  )
    return {
      ok: false,
      exists: true,
      error: `${name} already exists there and is not empty. Pick another name.`,
    };
  const { files, run } = T.build(kind, name);
  const list = Object.keys(files).sort();
  if (input.probe)
    return { ok: true, probe: true, would: "make a project", folder: at.path, files: list };
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(at.path, ...file.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, { flag: "wx" });
  }
  let git = null;
  if (input.git === true) {
    const made = await runtime(ctx).runBin("git", ["init", "--quiet"], {
      cwd: at.path,
      timeoutMs: 20_000,
      catalogId: "git",
    });
    git = made.ok ? "started" : `not started: ${made.error}`;
  }
  return {
    ok: true,
    folder: at.path,
    template: kind,
    files: list,
    ...(git ? { git } : {}),
    next: run,
    meaning: `The ${kind} project ${name} is ready with ${list.length} files.`,
  };
}

/** A .env or its example, read inside the folder the owner named; a link that leads out of it is not followed. */
function readEnvFile(folder, name) {
  const file = path.join(folder, name);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > 1024 * 1024) return null;
  return E.parse(E.decode(fs.readFileSync(file)));
}

async function envFileCheck(input, ctx) {
  const at = runtime(ctx).resolveRead(scoped(input, ctx), input.folder || ".");
  if (!at.ok) return at;
  if (!fs.existsSync(at.path) || !fs.statSync(at.path).isDirectory())
    return { ok: false, error: "Give the project's folder." };
  const live = readEnvFile(at.path, ".env");
  const exampleName = [".env.example", ".env.sample", ".env.template"].find((name) =>
    readEnvFile(at.path, name),
  );
  const example = exampleName ? readEnvFile(at.path, exampleName) : null;
  if (!live && !example)
    return {
      ok: true,
      found: false,
      note: "That folder has no .env and no .env.example, so there is nothing to compare.",
    };
  const diff = live && example ? E.compare(live, example) : null;
  const git = await runtime(ctx).which("git");
  let tracked = null;
  let ignored = null;
  if (live && git.present) {
    const ask = (args) =>
      runtime(ctx).runBin("git", ["-c", "core.fsmonitor=false", ...args], {
        cwd: at.path,
        timeoutMs: 15_000,
      });
    const [known, ignore] = [
      await ask(["ls-files", "--", ".env"]),
      await ask(["check-ignore", "-q", "--", ".env"]),
    ];
    if (known.ok) {
      tracked = Boolean(String(known.stdout).trim());
      ignored = ignore.code === 0;
    }
  }
  const problems = [];
  if (!live)
    problems.push(
      `There is no .env. Copy ${exampleName} to .env and fill in its ${example.keys.length} keys.`,
    );
  if (!example)
    problems.push("There is no .env.example, so FRIDAY cannot tell which keys the project needs.");
  if (diff && diff.missing.length) problems.push(`Missing in .env: ${diff.missing.join(", ")}.`);
  if (live && live.empty.length) problems.push(`Empty in .env: ${live.empty.join(", ")}.`);
  if (live && live.placeholders.length)
    problems.push(`Still a placeholder: ${live.placeholders.join(", ")}.`);
  if (live && live.duplicates.length)
    problems.push(`Listed twice (the last one counts): ${live.duplicates.join(", ")}.`);
  if (live && E.isUtf16(fs.readFileSync(path.join(at.path, ".env"))))
    problems.push(
      ".env is saved as UTF-16 (older PowerShell does that with >), which most programs cannot read. Save it again as UTF-8.",
    );
  if (live && live.badLines.length)
    problems.push(`Lines that are not KEY=value: ${live.badLines.join(", ")}.`);
  if (tracked)
    problems.push(
      "Git tracks .env, so its secrets go into every push. Remove it from Git and change those secrets.",
    );
  else if (ignored === false)
    problems.push("Git does not ignore .env. Add .env to .gitignore before the next commit.");
  return {
    ok: true,
    folder: at.path,
    good: problems.length === 0,
    problems,
    env: live ? { keys: live.keys.length } : null,
    example: example ? { file: exampleName, keys: example.keys.length } : null,
    ...(diff ? { missing: diff.missing, extra: diff.extra } : {}),
    tracked,
    ignored,
    note: "Only key names were read out; no value was shown.",
    untrusted: true,
  };
}

/* ------------------------------------------------------------------- hosts */

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))*$/i;
/** Names a hosts entry must never cut off: Windows Update and the antivirus depend on them. */
const VITAL =
  /(?:^|\.)(?:windowsupdate\.com|update\.microsoft\.com|delivery\.mp\.microsoft\.com|wdcp\.microsoft\.com|wd\.microsoft\.com|smartscreen\.microsoft\.com|login\.microsoftonline\.com|digicert\.com)$/i;

async function hostsEdit(input, ctx) {
  const change = String(input.change || "add");
  const host = String(input.host || "")
    .trim()
    .toLowerCase();
  const ip = String(input.ip || "127.0.0.1").trim();
  if (change !== "clear") {
    if (!HOST.test(host) || /^\d+(\.\d+)*$/.test(host))
      return { ok: false, error: "Give a host name, such as myapp.test." };
    if (host === "localhost")
      return {
        ok: false,
        refused: true,
        error: "localhost is Windows' own name and stays as it is.",
      };
  }
  if (change === "add") {
    if (!net.isIP(ip)) return { ok: false, error: "ip is an address, such as 127.0.0.1." };
    if (VITAL.test(host))
      return {
        ok: false,
        refused: true,
        error: `${host} keeps Windows updates and protection working, so FRIDAY does not redirect it.`,
      };
  }
  if (input.probe) return { ok: true, probe: true, would: `hosts ${change}`, host: host || null };
  return long.runLong(ctx, {
    toolkitId: TOOLKIT_ID,
    key: "hosts",
    lane: "hosts",
    label: "Changing the hosts file",
    tell: (result) => result.meaning,
    work: async (files) => {
      const out = await long.runAdmin(ctx, { op: "hosts", change, host, ip }, files);
      if (!out.ok)
        return { ok: false, ...(out.declined ? { declined: true } : {}), error: String(out.error) };
      const entries = [out.entries]
        .flat()
        .filter(Boolean)
        .map((line) => {
          const [address, name] = String(line).split(/\s+/);
          return { host: name, ip: address };
        });
      return {
        ok: true,
        entries,
        backup: out.backup,
        meaning:
          change === "add"
            ? `${host} now leads to ${ip} on this PC.`
            : change === "remove"
              ? `${host} is no longer redirected.`
              : "Every entry FRIDAY wrote is gone from the hosts file.",
      };
    },
  });
}

/* ----------------------------------------------------------------- actions */

const profileName = (raw) => {
  const name = String(raw || "").trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u.test(name) ? name : null;
};
const BAD_PROFILE = Object.freeze({
  ok: false,
  error: "A profile name is up to 40 letters, digits and spaces.",
});
async function findProfile(kept, name) {
  const { rows, missing } = await kept.read("profile:");
  const id = Object.keys(rows).find(
    (key) =>
      key.toLowerCase() ===
      String(name || "")
        .trim()
        .toLowerCase(),
  );
  return { rows, missing, id: id ?? null, profile: id == null ? null : rows[id] };
}

const ACTIONS = {
  path_doctor: pathDoctor,
  path_add: (input, ctx) =>
    changePath(input, ctx, (state, user) => {
      const folder = folderFor(input.folder, state, ctx);
      if (folder.error) return { answer: { ok: false, error: folder.error } };
      const where = [
        [state.pathOf(state.machine), "the machine PATH"],
        [user, "your PATH"],
      ].find(([value]) => P.split(value).some((entry) => P.keyOf(entry, state.env) === folder.key));
      if (where)
        return {
          answer: {
            ok: true,
            changed: false,
            meaning: `${folder.text} is already in ${where[1]}. Open a new terminal if the command is not found.`,
          },
        };
      const entries = P.split(user);
      const first = input.first === true;
      return {
        what: `add ${folder.text} to PATH`,
        value: (first ? [folder.text, ...entries] : [...entries, folder.text]).join(";"),
        view: { added: folder.text, position: first ? "first of your entries" : "last" },
      };
    }),
  path_remove: (input, ctx) =>
    changePath(input, ctx, (state, user) => {
      const want = P.keyOf(String(input.folder || ""), state.env);
      const entries = P.split(user);
      const gone = entries.filter((entry) => P.keyOf(entry, state.env) === want);
      if (!gone.length) {
        const machine = P.split(state.pathOf(state.machine)).some(
          (entry) => P.keyOf(entry, state.env) === want,
        );
        return {
          answer: {
            ok: false,
            error: machine
              ? "That folder is in the machine PATH, which FRIDAY never changes."
              : "That folder is not in your PATH. path_doctor lists what is.",
          },
        };
      }
      if (P.isManaged(gone[0], state.env, rootOf(input, ctx)))
        return {
          answer: {
            ok: false,
            refused: true,
            error: "FRIDAY's own setup keeps that folder on PATH, so it stays.",
          },
        };
      return {
        what: `remove ${gone[0]} from PATH`,
        value: entries.filter((entry) => !gone.includes(entry)).join(";"),
        view: { removed: gone },
      };
    }),
  path_dedupe: (input, ctx) =>
    changePath(input, ctx, (state, user) => {
      const out = P.dedupe({
        machine: state.pathOf(state.machine),
        user,
        env: state.env,
        root: rootOf(input, ctx),
        exists: exists(ctx),
        dropMissing: input.dropMissing === true,
      });
      if (!out.removed.length)
        return {
          answer: { ok: true, changed: false, meaning: "Your PATH has nothing to clean up." },
        };
      return { what: "clean up PATH", value: out.value, view: { removed: out.removed } };
    }),
  set_var: (input, ctx) =>
    setMany(
      input,
      ctx,
      `set ${input.name}`,
      [{ name: String(input.name || "").trim(), value: String(input.value ?? "") }],
      input.probe,
    ),
  unset_var: async (input, ctx) => {
    const out = await setMany(
      input,
      ctx,
      `remove ${input.name}`,
      [{ name: String(input.name || "").trim(), value: null }],
      input.probe,
    );
    return out.ok && out.changed === false
      ? { ok: false, error: `You have no variable named ${input.name}.` }
      : out;
  },
  profiles: async (input, ctx) => {
    const kept = store(input, ctx);
    if (!kept) return NO_FOLDER;
    const { rows, missing } = await kept.read("profile:");
    const state = platformOf(ctx) === "win32" ? await readAll(ctx) : { ok: false };
    const list = Object.entries(rows).map(([name, profile]) => ({
      name,
      variables: profile.variables.map(({ name: key, value }) => ({
        name: key,
        value: shown(key, value),
      })),
      active: state.ok
        ? profile.variables.every(
            ({ name: key, value }) => state.user.get(key.toLowerCase())?.value === value,
          )
        : null,
    }));
    return {
      ok: true,
      count: list.length,
      profiles: list,
      ...(missing
        ? { warning: `${missing} saved entries could not be opened on this Windows account.` }
        : {}),
      ...(list.length ? {} : { meaning: "No profile is saved yet. save_profile makes one." }),
    };
  },
  save_profile: async (input, ctx) => {
    const kept = store(input, ctx);
    if (!kept) return NO_FOLDER;
    const name = profileName(input.name);
    if (!name) return BAD_PROFILE;
    const old = await findProfile(kept, name);
    const id = `profile:${old.id ?? name}`;
    if (input.remove === true) {
      if (!old.profile) return { ok: false, error: `No profile is named “${name}”.` };
      if (input.probe) return { ok: true, probe: true, would: "delete profile", name };
      const done = await kept.write(id, null);
      return done.ok
        ? {
            ok: true,
            removed: old.id,
            meaning: `The profile “${old.id}” is deleted. Your variables did not change.`,
          }
        : done;
    }
    const variables = [];
    for (const line of input.variables || []) {
      const at = String(line).indexOf("=");
      if (at < 1) return { ok: false, error: "Each variable is NAME=value." };
      const pair = {
        name: String(line).slice(0, at).trim(),
        value: String(line)
          .slice(at + 1)
          .trim(),
      };
      const bad = checkName(pair.name) || checkValue(pair.value);
      if (bad) return { ok: false, refused: true, name: pair.name, error: bad };
      if (variables.some((row) => row.name.toLowerCase() === pair.name.toLowerCase()))
        return { ok: false, error: `${pair.name} is listed twice.` };
      variables.push(pair);
    }
    if (!variables.length) return { ok: false, error: "Give at least one NAME=value." };
    if (input.probe) return { ok: true, probe: true, would: "save profile", name };
    const done = await kept.write(id, { at: new Date().toISOString(), variables });
    if (!done.ok) return done;
    return {
      ok: true,
      name: old.id ?? name,
      replaced: Boolean(old.profile),
      variables: variables.map((row) => row.name),
      meaning: `The profile “${old.id ?? name}” is saved with ${variables.length} variable${variables.length === 1 ? "" : "s"}. apply_profile switches it on.`,
    };
  },
  apply_profile: async (input, ctx) => {
    const kept = store(input, ctx);
    if (!kept) return NO_FOLDER;
    const { rows, id, profile } = await findProfile(kept, input.name);
    if (!profile)
      return {
        ok: false,
        error: `No profile is named “${input.name}”.${Object.keys(rows).length ? ` Saved: ${Object.keys(rows).join(", ")}.` : " None is saved yet."}`,
      };
    const out = await setMany(
      input,
      ctx,
      `apply the profile ${id}`,
      profile.variables,
      input.probe,
    );
    return { ...out, profile: id };
  },
  undo_last: async (input, ctx) => {
    const kept = store(input, ctx);
    if (!kept) return NO_FOLDER;
    const steps = await undoSteps(kept);
    if (!steps.length) return { ok: false, error: "There is no change to undo." };
    const [id, step] = steps[steps.length - 1];
    if (input.probe) return { ok: true, probe: true, would: `undo: ${step.what}`, at: step.at };
    const out = await ps(ctx, {
      op: "write",
      changes: step.rows.map((row) => ({
        name: row.name,
        value: row.before ? row.before.value : null,
        kind: row.before ? row.before.kind : null,
        expect: row.value,
      })),
    });
    // An undo that was cut off may have done its work, and one that did is not refused the next time.
    const back =
      !out.ok &&
      (await landed(
        ctx,
        step.rows.map((row) => ({
          name: row.name,
          before: row.value,
          after: row.before ? row.before.value : null,
        })),
      )) === "after";
    if (!out.ok && !back)
      return {
        ok: false,
        error: out.moved
          ? `${out.moved} was changed again after FRIDAY's change (${step.what}), so undoing it would lose that. Nothing was changed.`
          : out.error || "Windows did not take the old values back.",
      };
    const cleared = await kept.write(`undo:${id}`, null);
    return {
      ok: true,
      undone: step.what,
      from: step.at,
      left: steps.length - (cleared.ok ? 1 : 0),
      restored: step.rows.map((row) => ({
        name: row.name,
        now: shown(row.name, row.before ? row.before.value : null),
      })),
      note: back ? NOT_TOLD : "Open a new terminal to use the old values.",
    };
  },
  env_file_check: envFileCheck,
  new_project: newProject,
  hosts_edit: hostsEdit,
};

/** These work with files only; the others need the Windows registry. */
const ANY_OS = new Set(["env_file_check", "new_project", "profiles", "save_profile"]);

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  if (!ANY_OS.has(name) && platformOf(ctx) !== "win32")
    return { ok: false, unsupported: true, action: name, error: "Windows only." };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
