// FRIDAY · Project Resume
//
// Brings the owner back into a project: the files he had open, the branch and what is not committed, the last run that
// failed and the next step he left for himself. Projects are told apart by the editor's window title; Git and the file
// facts are those of the FRIDAY folder. Nothing in it is ever run or changed.

const EMPTY = { current: "", projects: {}, awayAt: 0 };
const DAY = 86_400_000;
const GIT = "tools/developer/git-code";
const EDITOR =
  /visual studio|vs code|vscodium|sublime text|notepad\+\+|android studio|webstorm|pycharm|intellij|phpstorm|clion|rider|eclipse|netbeans/i;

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

/* which project */

const PLAIN = /^[\p{L}\p{M}\p{N} ._+()@#[\]-]{1,60}$/u;
/** `{ project, file }` of an editor's title: “● app.ts - shop - Visual Studio Code”, “shop – app.ts”. */
function readTitle(title, app = "") {
  const parts = String(title || "")
    .split(/\s[-–—|]\s/)
    .map((part) => part.replace(/^[●*•\s]+|[●*•\s]+$/g, ""));
  if (!EDITOR.test(app) && !EDITOR.test(parts.at(-1))) return null;
  const rest = parts.filter((part) => part && !EDITOR.test(part));
  const isFile = (part) => /\.[a-z0-9]{1,8}$/i.test(part) && !/\s{2}/.test(part);
  const file = rest.find(isFile) || "";
  const project = (rest.filter((part) => part !== file).pop() || "")
    .replace(/\s*(?:\[.*\]|\(workspace\))\s*$/i, "")
    .trim();
  return PLAIN.test(project) ? { project, file: PLAIN.test(file) ? file : "" } : null;
}

/** The project's own row; the oldest ones make room after thirty. */
function rowOf(state, name) {
  const key =
    Object.keys(state.projects).find((one) => one.toLowerCase() === name.toLowerCase()) || name;
  state.projects[key] ||= { files: [], next: "", at: 0, error: null };
  const old = Object.entries(state.projects)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(30);
  for (const [name_] of old) if (name_ !== key) delete state.projects[name_];
  return state.projects[key];
}
const pickName = (state, wanted) => {
  const text = String(wanted || "")
    .trim()
    .toLowerCase();
  if (!text) return state.current;
  const all = Object.keys(state.projects);
  return (
    all.find((one) => one.toLowerCase() === text) ||
    all.find((one) => one.toLowerCase().includes(text)) ||
    ""
  );
};

const ago = (at, now) => {
  const hours = (now - at) / 3_600_000;
  if (hours < 1) return "within the hour";
  if (hours < 24) return `${Math.round(hours)} h ago`;
  return `${Math.round(hours / 24)} day(s) ago`;
};

/* the FRIDAY folder */

const SKIP = /(?:^|\/)(?:node_modules|dist|build|coverage|vendor|\.git)(?:\/|$)/;
const CODE =
  /\.(?:[cm]?[jt]sx?|py|java|kt|go|rs|cs|cpp|c|h|php|rb|html|css|vue|svelte|sql|sh|ps1)$/i;
const text = (ctx, file, max = 262_144) => {
  try {
    return ctx.workspace.readFile(file, max).text;
  } catch {
    return "";
  }
};
const parse = (body) => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};

function folderFacts(ctx, now) {
  const top = ctx.workspace.list(".").map((entry) => entry.name);
  const has = (rule) => top.find((name) => rule.test(name)) || "";
  const files = ctx.workspace
    .walk(".", { depth: 4, max: 400 })
    .filter((row) => !row.directory && !row.symlink && !SKIP.test(row.relative));
  const pack = parse(text(ctx, "package.json"));
  const kinds = [
    pack && (has(/^tsconfig.*\.json$/) ? "Node.js with TypeScript" : "Node.js"),
    has(/^(?:pyproject\.toml|requirements.*\.txt|setup\.py)$/) && "Python",
    has(/^cargo\.toml$/i) && "Rust",
    has(/^go\.mod$/) && "Go",
    has(/\.(?:sln|csproj)$/i) && ".NET",
    has(/^(?:pom\.xml|build\.gradle.*)$/) && "Java",
    has(/^(?:docker-?compose.*\.ya?ml|dockerfile)$/i) && "Docker",
  ].filter(Boolean);
  const readme = has(/^readme(?:\.|$)/i);
  const readmeDays = readme ? Math.floor((now - ctx.workspace.stat(readme).mtimeMs) / DAY) : null;
  const changelog = has(/^changelog/i);
  const code = files.filter((row) => CODE.test(row.name));
  const isTest = (row) => /(?:^|[/._-])(?:tests?|specs?|__tests__)(?:[/._-]|$)/i.test(row.relative);
  const tests = code.filter(isTest).length;
  const recent = [...files]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 5)
    .map((row) => row.relative);
  const broken = files
    .filter(
      (row) =>
        /\.json$/i.test(row.name) &&
        !/^tsconfig|^\.?(?:eslintrc|devcontainer)/i.test(row.name) &&
        row.size > 0 &&
        row.size < 200_000,
    )
    .slice(0, 60)
    .filter((row) => {
      const body = text(ctx, row.relative);
      return body.trim() && parse(body.replace(/^\ufeff/, "")) === null;
    })
    .map((row) => row.relative);
  const mixed = code
    .slice(0, 80)
    .filter((row) => {
      const body = text(ctx, row.relative, 32_768);
      const windows = (body.match(/\r\n/g) || []).length;
      return windows > 0 && (body.match(/\n/g) || []).length > windows;
    })
    .map((row) => row.relative);
  const locks = top.filter((name) =>
    /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock)$/.test(
      name,
    ),
  );
  const workflows = ctx.workspace.exists(".github/workflows")
    ? ctx.workspace
        .list(".github/workflows")
        .map((entry) => entry.name)
        .filter((name) => /\.ya?ml$/i.test(name))
    : [];
  const advice = [
    !readme && "write a short README",
    readmeDays > 180 && `the README is ${readmeDays} days old`,
    !has(/^licen[cs]e/i) && "there is no licence file",
    !has(/^\.gitignore$/) && "there is no .gitignore",
    pack && !locks.length && "there is no lock file, so installs may differ",
    locks.filter((name) => !/uv|poetry/.test(name)).length > 1 &&
      `two lock files fight each other: ${locks.join(", ")}`,
    code.length > 5 && !tests && "there is no test yet",
    broken.length && `${broken[0]} is not valid JSON`,
    mixed.length && `${mixed[0]} mixes Windows and Unix line ends`,
  ].filter(Boolean);
  return {
    kinds,
    name: pack?.name || "",
    version: pack?.version || "",
    scripts: Object.keys(pack?.scripts || {}).slice(0, 20),
    locks,
    workflows,
    codeFiles: code.length,
    tests,
    recent,
    changelog: Boolean(changelog),
    installed: top.includes("node_modules") || top.includes(".venv"),
    advice,
  };
}

function openTodos(ctx) {
  const out = [];
  const files = ctx.workspace
    .walk(".", { depth: 4, max: 400 })
    .filter(
      (row) =>
        CODE.test(row.name) && !row.directory && row.size < 200_000 && !SKIP.test(row.relative),
    );
  for (const row of files) {
    const lines = text(ctx, row.relative).split("\n");
    for (let i = 0; i < lines.length && out.length < 60; i += 1) {
      const hit = /(?:\/\/|#|\/\*|\*|<!--)\s*(TODO|FIXME|HACK)\b[:\s-]*(.*)/.exec(lines[i]);
      if (hit)
        out.push({
          file: row.relative,
          line: i + 1,
          kind: hit[1],
          text: hit[2]
            .replace(/\*\/|-->/g, "")
            .trim()
            .slice(0, 140),
        });
    }
  }
  return { files: files.length, todos: out };
}

/* the way back in */

async function resume(ctx, wanted, now) {
  const state = await load(ctx);
  const name = pickName(state, wanted);
  if (wanted && !name)
    return {
      ok: true,
      found: false,
      answer: `I do not know a project called “${String(wanted).slice(0, 60)}”. Known: ${Object.keys(state.projects).slice(0, 8).join(", ") || "none yet"}.`,
    };
  const row = name ? state.projects[name] : null;
  const [status, log] = await Promise.all([
    ctx.friday.tool(`${GIT}#status`, {}),
    ctx.friday.tool(`${GIT}#log`, { limit: 3 }),
  ]);
  const branch = status.ok
    ? /^## ([^\s.]+(?:\.[^\s.]+)*?)(?:\.\.\.|$)/.exec(status.value.branchLine || "")?.[1] || ""
    : "";
  const dirty = status.ok ? (status.value.dirty || []).length : 0;
  const lastCommit =
    log.ok && log.value.commits?.[0]
      ? `${log.value.commits[0].subject} (${log.value.commits[0].date})`.slice(0, 160)
      : "";
  const lines = [
    row?.next ? `Your next step: ${row.next}.` : "",
    row?.files.length
      ? `You had open: ${row.files.slice(0, 4).join(", ")} (${ago(row.at, now)}).`
      : "",
    row?.error ? `Last failure: ${row.error.what} (${ago(row.error.at, now)}).` : "",
    branch
      ? `FRIDAY folder: branch ${branch}, ${dirty ? `${dirty} file(s) not committed` : "everything committed"}.`
      : "",
    lastCommit ? `Last commit: ${lastCommit}` : "",
  ].filter(Boolean);
  if (!lines.length)
    return {
      ok: true,
      found: false,
      answer:
        "I have nothing to resume yet. Open a project in your editor, or tell me your next step.",
    };
  return {
    ok: true,
    found: true,
    project: name,
    next: row?.next || "",
    files: row?.files || [],
    branch,
    uncommitted: dirty,
    lines,
    answer: `${name ? `${name}\n` : ""}${lines.join("\n")}`,
  };
}

async function showResume(ctx, wanted, now) {
  const back = await resume(ctx, wanted, now);
  if (!back.found) return back;
  await ctx.friday.card({
    level: "info",
    title: back.project ? `Back to ${back.project}` : "Where you stopped",
    text: back.lines.join(" "),
    actions: back.next
      ? [{ label: "That step is done", command: "step_done", args: { project: back.project } }]
      : [],
  });
  return back;
}

module.exports = {
  register(ctx) {
    ctx.tools.register("resume_project", ({ project }) => showResume(ctx, project, Date.now()));
    ctx.tools.register("next_step", ({ text: step, project }) =>
      change(ctx, (state) => {
        const name =
          pickName(state, project) ||
          String(project || state.current || "My work")
            .trim()
            .slice(0, 60);
        const row = rowOf(state, name);
        row.next = String(step).trim().slice(0, 300);
        row.at = Date.now();
        state.current ||= name;
        return {
          ok: true,
          project: name,
          answer: `Noted for ${name}. I will show it when you come back.`,
        };
      }),
    );
    ctx.tools.register("step_done", async ({ project }) => {
      const done = await change(ctx, (state) => {
        const name = pickName(state, project);
        const step = name ? state.projects[name].next : "";
        if (name) state.projects[name].next = "";
        return {
          ok: true,
          cleared: Boolean(step),
          answer: step ? `Done: ${step}. What comes next in ${name}?` : "No step was open.",
        };
      });
      if (done.cleared) await ctx.friday.card(null);
      return done;
    });
    ctx.tools.register("list_projects", async () => {
      const state = await load(ctx);
      const now = Date.now();
      const rows = Object.entries(state.projects).sort((a, b) => b[1].at - a[1].at);
      return {
        ok: true,
        projects: rows.map(([name, row]) => ({
          name,
          next: row.next,
          files: row.files.length,
          at: row.at,
        })),
        answer: rows.length
          ? rows
              .map(
                ([name, row]) =>
                  `- ${name} (${ago(row.at, now)})${row.next ? `: next, ${row.next}` : ""}`,
              )
              .join("\n")
          : "I have not seen a project yet.",
      };
    });
    ctx.tools.register("project_facts", () => {
      const facts = folderFacts(ctx, Date.now());
      return {
        ok: true,
        ...facts,
        answer: [
          `The FRIDAY folder ${facts.kinds.length ? `is a ${facts.kinds.join(", ")} project` : "is not a code project I recognise"}${facts.name ? ` called ${facts.name}` : ""}.`,
          facts.scripts.length ? `Scripts: ${facts.scripts.join(", ")}.` : "",
          `${facts.codeFiles} code files, ${facts.tests} of them tests${facts.workflows.length ? `, ${facts.workflows.length} GitHub workflow(s)` : ""}.`,
          // A folder that holds no project lacks no licence.
          !facts.kinds.length && !facts.codeFiles
            ? "Open a project as the FRIDAY folder to see its scripts, tests and gaps."
            : facts.advice.length
              ? `Worth doing: ${facts.advice.join("; ")}.`
              : "Nothing is missing that I know of.",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    });
    ctx.tools.register("open_todos", () => {
      const { files, todos } = openTodos(ctx);
      return {
        ok: true,
        count: todos.length,
        todos,
        answer: todos.length
          ? todos
              .slice(0, 15)
              .map((row) => `- ${row.file}:${row.line} ${row.kind} ${row.text}`)
              .join("\n")
          : `No TODO or FIXME in ${files} code file(s) of the FRIDAY folder.`,
      };
    });
    ctx.ipc.register("forget_project", ({ project }) =>
      change(ctx, (state) => {
        const name = pickName(state, project);
        const known = Boolean(name && project);
        if (known) {
          delete state.projects[name];
          if (state.current === name) state.current = "";
        }
        return {
          ok: true,
          removed: known,
          answer: known
            ? `I forgot ${name}. Its files are untouched.`
            : "I do not know that project.",
        };
      }),
    );
    ownData(ctx);
  },
  "on-project-switch": async (payload, ctx) => {
    const name = String(payload.name || payload.id || "")
      .trim()
      .slice(0, 60);
    if (!name) return { ok: true, switched: false };
    await change(ctx, (state) => {
      rowOf(state, name).at ||= payload.at || Date.now();
      state.current = name;
    });
    return showResume(ctx, name, payload.at || Date.now());
  },
  "on-window": (payload, ctx) => {
    const seen = (payload.batch || [payload])
      .map((row) => ({ ...readTitle(row.title, row.app), at: row.at }))
      .filter((row) => row.project);
    if (!seen.length) return { ok: true, noted: 0 };
    return change(ctx, (state) => {
      for (const { project, file, at } of seen) {
        const row = rowOf(state, project);
        row.at = at || Date.now();
        if (file) row.files = [file, ...row.files.filter((one) => one !== file)].slice(0, 8);
        state.current = Object.keys(state.projects).find(
          (one) => one.toLowerCase() === project.toLowerCase(),
        );
      }
      return { ok: true, noted: seen.length };
    });
  },
  "on-tool-run": (payload, ctx) => {
    const failed = (payload.batch || [payload])
      .filter((row) => row.ok === false && row.failure !== "denied")
      .pop();
    if (!failed) return { ok: true, noted: false };
    return change(ctx, (state) => {
      if (!state.current) return { ok: true, noted: false };
      rowOf(state, state.current).error = {
        what: `${String(failed.id).split("/").pop()} ${failed.action || ""}`.trim(),
        at: failed.at || Date.now(),
      };
      return { ok: true, noted: true };
    });
  },
  "on-return": async (payload, ctx) => {
    const now = payload.at || Date.now();
    const away = payload.awayMs || 0;
    if (away < (ctx.settings.afterHours ?? 3) * 3_600_000) return { ok: true, shown: false };
    const back = await showResume(ctx, "", now);
    if (back.found && back.next && ctx.settings.notice !== false)
      await ctx.friday.notify({
        level: "info",
        title: `Back to ${back.project}`,
        body: `Next: ${back.next}`,
        key: `back-${new Date(now).toDateString()}`,
      });
    return back;
  },
  selfTest() {
    const one = readTitle("● cart.ts - shop - Visual Studio Code", "Visual Studio Code");
    const two = readTitle("Inbox (3) - Mail", "Mail");
    return one?.project === "shop" && one.file === "cart.ts" && two === null
      ? { ok: true }
      : { ok: false, error: "Editor titles are no longer read right." };
  },
};
