// FRIDAY · Commit & Secret Guard
//
// Reads the changed files of the FRIDAY folder just before FRIDAY commits or pushes them, and stops the commit when one
// holds a key, a private file or something far too big. It looks at files as they are saved, too, so the answer is ready
// when it is needed. It can only stop or warn. It keeps file names, line numbers and the kind of key, never the key.

const EMPTY = { hits: {}, allowed: {}, stops: [], scannedAt: 0 };
const DAY = 86_400_000;
const GIT = "tools/developer/git-code";
/** FRIDAY waits a second and a half for a guard; what is not read by then is named in the note. */
const READ_MS = 900;

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

const KEYS = [
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ["a cloud access key", /\bA(?:KIA|SIA)[A-Z0-9]{16}\b/],
  ["a Google key", /\bAIza[\w-]{35}/],
  ["a private key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ["a chat token", /\bxox[abpr]-[A-Za-z0-9-]{20,}/],
  ["an API key", /\b(?:sk|rk|pk)[-_](?:live[-_]|proj[-_]|test[-_])?[A-Za-z0-9_-]{24,}/],
  ["a GitLab token", /\bglpat-[\w-]{20,}/],
  ["a package token", /\bnpm_[A-Za-z0-9]{36}\b|\bpypi-[\w-]{50,}/],
  ["a payment key", /\brzp_(?:live|test)_[A-Za-z0-9]{14,}/],
  [
    "a login in an address",
    /\b[a-z][a-z0-9+.-]{1,12}:\/\/[^\s/@:"'`]{1,60}:[^\s/@"'`]{6,}@[\w.-]+/i,
  ],
  [
    "a password in the code",
    /\b(?:password|passwd|secret|api[_-]?key|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s${}<>]{8,}["']/i,
  ],
];
/** Words that say “this is a sample”: nobody's key looks like that. */
const SAMPLE =
  /example|sample|placeholder|dummy|decoy|changeme|your[-_ ]?|<[^>]+>|x{6,}|\*{4,}|\.{3}|test[-_]?only|process\.env|os\.environ|import\.meta/i;
const PRIVATE_FILE =
  /(?:^|\/)(?:\.env(?!\.(?:example|sample|template)$)(?:\.[\w-]+)?|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|pfx|p12|jks|keystore|kdbx)|credentials(?:\.json)?|\.(?:npmrc|netrc|pypirc|git-credentials)|service-?account.*\.json)$/i;
const BINARY =
  /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|7z|gz|exe|dll|mp[34]|wav|webm|woff2?|ttf|onnx|gguf|bin|db|sqlite)$/i;
const SKIP =
  /(?:^|\/)(?:node_modules|\.git|dist|build|coverage|\.venv|\.output)(?:\/|$)|(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.min\.js)$/;

/** The first key of a text: `{ kind, line }`, or null. */
function findKey(body) {
  const lines = String(body || "").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].slice(0, 2000);
    for (const [kind, rule] of KEYS) {
      const hit = rule.exec(line);
      if (hit && !SAMPLE.test(hit[0])) return { kind, line: i + 1 };
    }
  }
  return null;
}

/** What is wrong with one file of the FRIDAY folder, or null. */
function readFile(ctx, file, maxMb) {
  if (SKIP.test(file)) return null;
  if (PRIVATE_FILE.test(file)) return { file, kind: "a file that is private by its name", line: 0 };
  let info;
  try {
    info = ctx.workspace.stat(file);
  } catch {
    return null;
  }
  if (info.directory) return null;
  if (info.size > maxMb * 1024 * 1024)
    return {
      file,
      kind: `${Math.round(info.size / 1024 / 1024)} MB in one file`,
      line: 0,
      big: true,
    };
  if (BINARY.test(file) || !info.size) return null;
  try {
    const found = findKey(ctx.workspace.readFile(file, 262_144).text);
    return found && { file, ...found };
  } catch {
    return null;
  }
}

/** The files `git status --porcelain` names; a new folder is opened. */
function changedFiles(ctx, dirty) {
  const out = [];
  for (const row of dirty) {
    if (/^\s?D/.test(row)) continue;
    const name = row.slice(3).split(" -> ").pop().replace(/^"|"$/g, "");
    if (!name.endsWith("/")) out.push(name);
    else
      try {
        out.push(
          ...ctx.workspace
            .walk(name, { depth: 4, max: 200 })
            .filter((one) => !one.directory && !one.symlink)
            .map((one) => one.relative),
        );
      } catch {
        out.push(name);
      }
  }
  return [...new Set(out)].slice(0, 400);
}
const describe = (row) => `${row.kind} in ${row.file}${row.line ? ` line ${row.line}` : ""}`;
const within = (file, paths) => {
  const plain = paths.map((one) =>
    String(one).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, ""),
  );
  return (
    !plain.length ||
    plain.includes(".") ||
    plain.some((one) => file === one || file.startsWith(`${one}/`))
  );
};
const isAllowed = (state, file, at) => (state.allowed[file] || 0) > at;

/** Everything that should not go into a commit now. `paths` limits it to what is being committed. */
async function inspect(
  ctx,
  { paths = [], until = Infinity, at = Date.now(), pushed = false } = {},
) {
  const asked = ctx.friday.tool(
    pushed ? `${GIT}#show` : `${GIT}#status`,
    pushed ? { rev: "HEAD" } : {},
  );
  let timer = null;
  const late = new Promise((resolve) => {
    if (Number.isFinite(until)) timer = setTimeout(resolve, Math.max(0, until - Date.now()), null);
  });
  const answer = await Promise.race([asked, late]);
  clearTimeout(timer);
  if (!answer) {
    // Git is slower than the guard may be: what was seen when the files were saved still counts.
    const { hits, allowed } = await load(ctx);
    const known = Object.keys(hits).filter(
      (file) => within(file, paths) && !isAllowed({ allowed }, file, at),
    );
    return {
      ok: true,
      files: known.length,
      unread: 0,
      slow: true,
      findings: known.map((file) => ({ file, ...hits[file] })),
    };
  }
  if (!answer.ok) return { ...answer, findings: [] };
  const names = pushed
    ? String(answer.value.output || "")
        .split("\n")
        .map((row) => /^ (\S.*?)\s+\|\s/.exec(row)?.[1] || "")
        .filter(Boolean)
    : changedFiles(ctx, answer.value.dirty || []);
  const files = names.filter((file) => within(file, paths));
  const state = await load(ctx);
  const maxMb = ctx.settings.maxFileMb ?? 25;
  const findings = [];
  let unread = 0;
  for (const file of files) {
    if (isAllowed(state, file, at)) continue;
    if (Date.now() > until) {
      unread += 1;
      // Not read in time, but known from when it was saved.
      if (state.hits[file]) findings.push({ file, ...state.hits[file] });
      continue;
    }
    const found = readFile(ctx, file, maxMb);
    if (found) findings.push(found);
  }
  return { ok: true, files: files.length, findings, unread };
}

async function guard(call, ctx) {
  const id = String(call.id || "");
  const args = call.args || {};
  const command = String(args.command || "");
  const inShell = /\/shell$/.test(id);
  const commits = inShell ? /\bgit\b[^&|;]*\bcommit\b/.test(command) : call.action === "commit";
  const pushes = inShell ? /\bgit\b[^&|;]*\bpush\b/.test(command) : call.action === "push";
  if (!commits && !pushes) return null;
  const at = call.at || Date.now();
  const message = String(args.message || command);
  const seen = await inspect(ctx, {
    paths: commits && !inShell && Array.isArray(args.paths) ? args.paths : [],
    until: Date.now() + READ_MS,
    at,
    pushed: pushes && !commits,
  });
  const findings = [
    ...(message.includes("[redacted]")
      ? [{ file: "the commit message", kind: "a key or password", line: 0 }]
      : []),
    ...seen.findings,
  ];
  if (!findings.length) {
    if (seen.slow)
      await ctx.friday.card({
        level: "info",
        title: "This was not read",
        text: "Git was too slow to tell me what is in it. Ask me to check the changes before you push.",
        actions: [{ label: "Check now", command: "check_changes" }],
      });
    else if (seen.unread)
      await ctx.friday.card({
        level: "info",
        title: "Not every file was read",
        text: `${seen.unread} of ${seen.files} changed files were not read before the commit. Ask me to check the commit.`,
        actions: [{ label: "Check now", command: "check_changes" }],
      });
    return { block: false, checked: seen.files || 0 };
  }
  const stop = ctx.settings.mode !== "Only warn";
  await change(ctx, (state) => {
    state.stops = [
      ...state.stops,
      { at, stopped: stop, what: findings.slice(0, 5).map(describe) },
    ].slice(-100);
  });
  const first = findings[0];
  await ctx.friday.card({
    level: "warn",
    title: stop
      ? `I stopped a ${commits ? "commit" : "push"}`
      : `Look at this ${commits ? "commit" : "push"} again`,
    text: `${findings.slice(0, 3).map(describe).join("; ")}. Take it out, add the file to .gitignore, and make a new key if this one ever left the PC.`,
    actions: [
      { label: "Check again", command: "check_changes" },
      ...(first.file.includes(" ") && !/\//.test(first.file)
        ? []
        : [
            {
              label: "It is no secret, allow it",
              command: "allow_file",
              args: { file: first.file },
            },
          ]),
    ],
  });
  return stop
    ? { block: true, reason: describe(first) }
    : { warned: true, findings: findings.length };
}

/** Names of keys in .env that .env.example does not explain, and whether Git would take .env along. */
function envState(ctx) {
  const read = (file) => {
    try {
      return ctx.workspace.readFile(file).text;
    } catch {
      return null;
    }
  };
  const keys = (body) =>
    (body || "")
      .split("\n")
      .map((row) => /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(row)?.[1])
      .filter(Boolean);
  const env = read(".env");
  if (env === null) return { there: false, missing: [], ignored: true };
  const example = read(".env.example") ?? read(".env.sample");
  const ignore = read(".gitignore") || "";
  return {
    there: true,
    example: example !== null,
    missing: keys(env).filter((key) => !keys(example).includes(key)),
    ignored: /^\s*\/?(?:\*?\.env\*?|\.env\.?\*?|\*\.env)\s*$/m.test(ignore),
  };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("check_changes", async () => {
      const seen = await inspect(ctx);
      if (!seen.ok) return seen;
      if (!seen.findings.length) await ctx.friday.card(null);
      return {
        ok: true,
        clean: !seen.findings.length,
        files: seen.files,
        findings: seen.findings.slice(0, 40),
        answer: seen.findings.length
          ? `Do not commit yet:\n${seen.findings
              .slice(0, 10)
              .map((row) => `- ${describe(row)}`)
              .join("\n")}`
          : seen.files
            ? `${seen.files} changed file(s) read: no key, no private file, nothing too big.`
            : "Nothing has changed since the last commit.",
      };
    });
    ctx.tools.register("scan_folder", async () => {
      const files = ctx.workspace
        .walk(".", { depth: 4, max: 400 })
        .filter((row) => !row.directory && !row.symlink && !SKIP.test(row.relative));
      const state = await load(ctx);
      const maxMb = ctx.settings.maxFileMb ?? 25;
      const findings = files
        .filter((row) => !isAllowed(state, row.relative, Date.now()))
        .map((row) => readFile(ctx, row.relative, maxMb))
        .filter(Boolean);
      const env = envState(ctx);
      const notes = [
        env.there && !env.ignored && ".env is not in .gitignore",
        env.there && !env.example && "there is no .env.example that names the keys",
        env.example &&
          env.missing.length &&
          `.env.example does not name ${env.missing.slice(0, 6).join(", ")}`,
      ].filter(Boolean);
      return {
        ok: true,
        files: files.length,
        findings: findings.slice(0, 60),
        env: { missing: env.missing.slice(0, 20), ignored: env.ignored },
        answer: [
          findings.length
            ? `${findings.length} file(s) to look at:\n${findings
                .slice(0, 12)
                .map((row) => `- ${describe(row)}`)
                .join("\n")}`
            : `I read ${files.length} file(s) and found no key and no private file.`,
          notes.length ? `Also: ${notes.join("; ")}.` : "",
          files.length >= 400
            ? "This folder is large: only the first 400 files, four folders deep, were read."
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    });
    ctx.tools.register("guard_log", async () => {
      const { stops } = await load(ctx);
      return {
        ok: true,
        stops: stops.slice(-20).reverse(),
        answer: stops.length
          ? stops
              .slice(-8)
              .reverse()
              .map(
                (row) =>
                  `${new Date(row.at).toLocaleDateString("en-IN")}: ${row.stopped ? "stopped" : "warned"}, ${row.what[0]}`,
              )
              .join("\n")
          : "I have not stopped a commit yet.",
      };
    });
    ctx.ipc.register("allow_file", ({ file, days = 30 }) =>
      change(ctx, (state) => {
        const name = String(file).replace(/\\/g, "/").replace(/^\.\//, "");
        if (PRIVATE_FILE.test(name))
          return {
            ok: false,
            needsOwner: true,
            error: `${name} is private by its name, so it stays guarded. Commit a sample without the values instead.`,
          };
        state.allowed = Object.fromEntries(
          Object.entries({ ...state.allowed, [name]: Date.now() + days * DAY }).slice(-100),
        );
        delete state.hits[name];
        return {
          ok: true,
          answer: `${name} is let through for ${days} days. Everything else stays guarded.`,
        };
      }),
    );
    ownData(ctx);
  },
  "on-before-tool": guard,
  "on-file-change": async (payload, ctx) => {
    const files = [
      ...new Set(
        (payload.batch || [payload])
          .flatMap((row) => (row.changes?.length ? row.changes : [row.relative || row.path]))
          .filter(Boolean)
          .map((file) => String(file).replace(/\\/g, "/")),
      ),
    ].slice(0, 60);
    const maxMb = ctx.settings.maxFileMb ?? 25;
    const at = payload.at || Date.now();
    const read = files.map((file) => [file, readFile(ctx, file, maxMb)]);
    const fresh = await change(ctx, (state) => {
      const news = [];
      for (const [file, found] of read) {
        if (!found || isAllowed(state, file, at)) delete state.hits[file];
        else {
          if (!state.hits[file] && !found.big && found.line) news.push(found);
          state.hits[file] = { kind: found.kind, line: found.line };
        }
      }
      state.hits = Object.fromEntries(Object.entries(state.hits).slice(-200));
      return news;
    });
    if (!Array.isArray(fresh) || !fresh.length) return { ok: true, read: read.length, found: 0 };
    await ctx.friday.card({
      level: "warn",
      title: "A key was saved in a file",
      text: `${fresh.slice(0, 3).map(describe).join("; ")}. Keep it in the key store or in .env, and out of Git.`,
      actions: [{ label: "Check all changes", command: "check_changes" }],
    });
    await ctx.friday.notify({
      level: "warn",
      title: "A key was saved in a file",
      body: `${describe(fresh[0])}. I will stop a commit of it.`,
      key: fresh[0].file,
    });
    return { ok: true, read: read.length, found: fresh.length };
  },
  selfTest() {
    const key = `gh${"p_"}${"Ab3".repeat(12)}`;
    const found = findKey(`const a = 1;\nconst t = "${key}";`);
    const sample = findKey('password = "your-password-here"\napi_key: "example-key-123456"');
    return found?.line === 2 &&
      !sample &&
      PRIVATE_FILE.test("app/.env") &&
      !PRIVATE_FILE.test(".env.example")
      ? { ok: true }
      : { ok: false, error: "Keys are no longer told from samples." };
  },
};
