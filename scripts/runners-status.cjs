#!/usr/bin/env node
// FRIDAY - where do the local runners (Ollama, llama.cpp, ...) stand against the newest official release?
//
// config/local-runners.json keeps the CHOICE of each runner and a `source` (where its newest release is read from).
// Nothing is pinned: every run asks the official source (electron/pin-resolver.cjs through electron/engine-install.cjs
// `resolveRunner`), reuses a copy that is already the newest without a download, and updates an older one with a health
// check and a rollback. An unreachable source is "unknown", never a failure.
//
//   node scripts/runners-status.cjs            -> print the table (exit 0)
//   node scripts/runners-status.cjs --strict   -> exit 1 when any runner is behind
//   node scripts/runners-status.cjs --json     -> rows { id, installed, latest, action, state }
//   node scripts/runners-status.cjs --line     -> one informational line (Doctor)
//   node scripts/runners-status.cjs --update   -> update each installed runner that is behind (rollback on a failed
//                                                 health check), states UPDATED / KEPT / FAILED, exit 0
"use strict";
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();

const path = require("node:path");
const { lineWidth } = require("./console-table.cjs");

const load = (name) => require("./electron-module.cjs").load(name);

/** "b12230" -> [12230], "v0.40.15" -> [0, 40, 15]. Anything else (an rc, a date) has no comparable number. */
function tagNumbers(tag) {
  const match = /^[vb]?(\d+(?:\.\d+)*)$/i.exec(String(tag || "").trim());
  return match ? match[1].split(".").map(Number) : null;
}

/** -1 older, 0 same, 1 newer, null when either tag cannot be compared. */
function compareTags(a, b) {
  const left = tagNumbers(a);
  const right = tagNumbers(b);
  if (!left || !right) return null;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** current, behind, unknown (offline or an uncomparable tag). */
function classify(installed, newest) {
  if (!newest) return "unknown";
  const order = compareTags(installed, newest);
  if (order === null) return "unknown";
  return order < 0 ? "behind" : "current";
}

/** A Response-like for the chain from a fetch answer that only offers `json()`. */
function chainResponse(response) {
  if (typeof response?.text === "function") return response;
  return {
    status: Number(response?.status) || (response?.ok ? 200 : 0),
    ok: response?.ok !== false && Boolean(response),
    headers: response?.headers || { get: () => null },
    text: async () => JSON.stringify(await response.json()),
  };
}

/**
 * The newest release tag of a repository, or null. It asks the one source chain (the API, then the public feed, then
 * the last stored answer under FRIDAY_ROOT), so a rate limit or a blocked host does not hide it.
 */
async function newestTag(repo, options = {}) {
  return (await newestRelease(repo, options)).tag;
}

/** The newest release as `{ tag, publishedAt }` (both null when unreadable); same source chain as `newestTag`. */
async function newestRelease(
  repo,
  { fetchImpl = fetch, timeoutMs = 8000, store = null, root } = {},
) {
  try {
    const vendor = require("./electron-module.cjs").load("vendor-sources.cjs");
    const dir = root || process.env.FRIDAY_ROOT;
    const got = await vendor.resolveLatest(
      `release:${repo}`,
      vendor.chainFor({ latest: { kind: "github", ref: repo } }),
      {
        fetchImpl: async (url, init) =>
          chainResponse(
            await fetchImpl(url, {
              ...init,
              headers: { ...init?.headers, "user-agent": "friday-runners-status" },
            }),
          ),
        store: store || (dir ? vendor.storeFor(dir) : null),
        timeoutMs,
      },
    );
    const tag = got.ok && typeof got.tag === "string" && got.tag ? got.tag : null;
    return { tag, publishedAt: tag && got.publishedAt ? String(got.publishedAt) : null };
  } catch {
    return { tag: null, publishedAt: null };
  }
}

/** The data folder of this PC, or "" (then nothing is read from or stored in it). */
function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return String(process.env.FRIDAY_ROOT || "");
  }
}

/**
 * The runner versions found on this PC, `{ ollama: "v0.40.19", llamacpp: "b13040" }`: Ollama through the one detection
 * the app uses (electron/local-library.cjs findInstalledOllama: PATH, then its standard folders, `ollama --version`), at
 * most 3 s per call, and the llama.cpp build of the engine folder under `root`. Best effort: a missing runner, a slow
 * answer or any error leaves the id out, and never raises a fault. `find` is injectable for tests.
 */
function detectInstalled({ env = process.env, find, timeoutMs = 3000, root } = {}) {
  const found = {};
  try {
    const library = load("local-library.cjs");
    const finder = find || library.findInstalledOllama;
    const hit = finder({
      env,
      version: (file) => {
        const { execFileSync } = require("node:child_process");
        try {
          return library.ollamaClientVersion(
            execFileSync(file, ["--version"], {
              encoding: "utf8",
              timeout: timeoutMs,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            }),
          );
        } catch (err) {
          return library.ollamaClientVersion(`${err?.stdout || ""}${err?.stderr || ""}`);
        }
      },
    });
    if (hit && hit.version) found.ollama = `v${hit.version}`;
  } catch {
    /* no Ollama found */
  }
  try {
    // FRIDAY's own engine folder (<root>\runtime\engines\llama.cpp\b13023-cuda-13.5\llama-server.exe): the root is the
    // caller's, FRIDAY_ROOT, or the data folder this PC uses (Doctor runs this without FRIDAY_ROOT in its environment).
    const base = root || env.FRIDAY_ROOT || defaultRoot();
    if (base) {
      const engines = load("engine-install.cjs");
      const cpp = engines.detectEngine(base, engines.ENGINES["llama.cpp"]);
      // The folder is named `<b-tag>-<backend>-<runtime>`; the release it holds is the b-tag alone.
      const named = cpp.installed ? /^b\d+/i.exec(String(cpp.tag || "")) : null;
      if (cpp.installed && cpp.tag) found.llamacpp = named ? named[0] : String(cpp.tag);
    }
  } catch {
    /* no llama.cpp found */
  }
  return found;
}

/** The runners that name a `source`: the ones that have a newest release to ask. */
function sourcedRunners(config) {
  return (config?.runners || [])
    .filter((row) => row?.id && row.source)
    .map((row) => ({ id: row.id, name: row.name || row.id }));
}

const plain = (v) => String(v ?? "").replace(/^[vb](?=\d)/i, "");

/**
 * One row per runner with a source: `{ id, name, installed, latest, action, state }` (+ `notice`, `digestSource`).
 * `options.installed` maps a runner id to the version found on this PC, `options.resolve(id, opts)` is injectable (the
 * default is `resolveRunner`), `options.fetchImpl` and `options.root` reach the resolver. Never throws.
 */
async function report(config, options = {}) {
  const engines = options.resolve ? null : load("engine-install.cjs");
  const resolve = options.resolve || engines.resolveRunner;
  const root = options.root !== undefined ? options.root : defaultRoot();
  const rows = [];
  for (const runner of sourcedRunners(config)) {
    const installed = options.installed?.[runner.id] ? String(options.installed[runner.id]) : null;
    let out;
    try {
      out = await resolve(runner.id, {
        root,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.offline !== undefined ? { offline: options.offline } : {}),
        installed: installed ? { version: plain(installed) } : null,
      });
    } catch (error) {
      out = { ok: false, reason: String(error?.message || error), action: "none" };
    }
    const latest = out.ok ? out.tag || out.version || null : null;
    rows.push({
      id: runner.id,
      name: runner.name,
      installed,
      latest,
      action: out.ok ? out.action : "none",
      state: installed ? classify(installed, latest) : latest ? "absent" : "unknown",
      ...(out.notice ? { notice: out.notice } : {}),
      ...(out.digestSource ? { digestSource: out.digestSource } : {}),
    });
  }
  return rows;
}

/**
 * `text` as lines of at most `width` columns (a continuation hangs `hang` columns in; the spacing inside a line stays).
 * No width: the text as it is, one line.
 */
function fitTo(text, width, hang) {
  if (!(Number(width) > 0)) return [text];
  return require("./setup-notices.cjs").wrap(text, Number(width), hang);
}

function format(rows, { width } = {}) {
  const lines = fitTo(
    "Local runners (config/local-runners.json choice, newest release read from the source)",
    width,
    2,
  );
  for (const row of rows) {
    const note =
      row.state === "behind"
        ? `${row.latest} is newer: node scripts/runners-status.cjs --update installs it with a health check`
        : row.state === "current"
          ? "the newest release"
          : row.state === "absent"
            ? `not installed (newest ${row.latest})`
            : "newest release could not be read (offline, rate limit or an uncomparable tag)";
    lines.push(
      ...fitTo(
        `  ${row.state.toUpperCase().padEnd(8)} ${String(row.name).padEnd(12)} ${String(row.installed || "-").padEnd(10)} ${note}`,
        width,
        11,
      ),
    );
    if (row.notice) lines.push(...fitTo(`           ${row.notice}`, width, 11));
  }
  return lines.join("\n");
}

/**
 * One informational line for `npm run doctor` (step 10): every runner with what is installed and the newest release.
 * A runner that is behind is never a fault; the detail rows are `format` (FRIDAY_VERBOSE=1 or this script on its own).
 */
function oneLine(rows, { width } = {}) {
  if (!rows.length) return "Local runners: none to compare (informational)";
  const parts = rows.map((row) => {
    const label = `${row.name} ${row.installed ? `${row.installed} installed` : "not installed"}`;
    if (row.state === "behind") return `${label} (newer ${row.latest})`;
    if (row.state === "current") return `${label} (current)`;
    if (row.state === "absent") return `${label} (newest ${row.latest})`;
    return `${label} (newest not read)`;
  });
  return fitTo(`Local runners (informational, never a fault): ${parts.join(", ")}`, width, 2).join(
    "\n",
  );
}

/* ------------------------------------------------------------------ --update */

/** Runners this script can replace by itself; the others are updated from their own app. */
const AUTO_UPDATE = new Set(["ollama", "llamacpp"]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What setup measured about this PC (its GPU and driver), or null when there is no record that still fits this PC. */
function pcFacts(root) {
  try {
    return require("./prefetch-models.cjs").readPcRecord(root, process.env)?.facts ?? null;
  } catch {
    return null;
  }
}

/** The cause inside the engine installer's long sentence, so the one line Doctor prints says what failed. */
function installCause(error) {
  const text = String(error || "the build did not install");
  const inner = text.match(
    /^llama\.cpp was not installed \((.*)\)(?:; the previous install is untouched)?$/s,
  );
  return inner ? inner[1] : text;
}

/**
 * Real steps (Windows only; unverified off it). Tests inject `apply`, `health` and `restore` (and `ready`, `readFacts`).
 * llama.cpp is replaced with the GPU build this PC already runs (the PC record setup measured, the installed backend as
 * the first step of the chain), by setup's own installer: a build that would step down (CUDA to CPU) is not accepted.
 */
function defaultSteps({
  root,
  fetchImpl,
  run = require("node:child_process").spawnSync,
  readFacts = pcFacts,
  platform = process.platform,
  detect = null,
  install = null,
} = {}) {
  const pins = load("pin-resolver.cjs");
  const engines = load("engine-install.cjs");
  const llama = load("llama-runtime.cjs");
  const base = engines.ENGINES["llama.cpp"];
  const before = new Map();
  const detectNow = () => (detect ? detect() : engines.detectEngine(root, base));
  const installNow = (ctx) =>
    install ? install(ctx) : require("./prefetch-models.cjs").installLlamaEngine(root, ctx);
  return {
    /** Whether the update can be tried at all: the llama.cpp build is chosen from the PC record, never guessed. */
    ready(id) {
      if (id !== "llamacpp" || platform !== "win32") return { ok: true };
      const facts = readFacts(root);
      if (!facts)
        return {
          ok: false,
          reason:
            "the update needs the measurement of this PC (its GPU) from setup; run npm run setup, nothing was changed",
        };
      // ROCm, SYCL, OpenVINO and the Adreno builds are optional builds of setup: they update from setup, not from here.
      const was = detectNow();
      let chain = [];
      try {
        chain = llama.backendChain(facts).chain.map((entry) => entry.backend);
      } catch {
        chain = [];
      }
      if (was.installed && was.backend && chain.length && !chain.includes(was.backend))
        return {
          ok: false,
          reason: `the ${was.backend} build is an optional build; it updates from setup (FRIDAY_SETUP_OPTIONAL_LLAMA=1 npm run setup), nothing was changed`,
        };
      return { ok: true };
    },
    async apply(id, resolved) {
      if (platform !== "win32") throw new Error("updating a runner needs Windows");
      if (id === "llamacpp") {
        const was = detectNow();
        before.set(id, was);
        const facts = readFacts(root);
        if (!facts) throw new Error("this PC has not been measured yet");
        const lines = [];
        // The same installer as setup, at the backend that is installed now; a working GPU build is never swapped for CPU.
        const put = await installNow({
          facts,
          ...(was.backend ? { backend: was.backend, only: was.backend } : {}),
          fetchModel: load("model-download.cjs").downloadModel,
          log: (line) => lines.push(String(line)),
          env: process.env,
          board: false,
          llama: {},
        });
        if (!put.ok)
          throw new Error(
            `the ${was.backend || "llama.cpp"} build did not install (${installCause(put.error)})`,
          );
        if (was.backend && put.backend !== was.backend)
          throw new Error(
            `the ${was.backend} build did not install (it fell back to ${put.backend})`,
          );
        // The installer reads the newest release by itself: if it still sees the build that is installed, the newer
        // one the updater resolved was not installed, and "updated" would be a false answer.
        const now = detectNow();
        if (resolved?.tag && now.tag && compareTags(now.tag, resolved.tag) === -1)
          throw new Error(
            `${resolved.tag} was not installed (the installer's own release read still gives ${now.tag})`,
          );
        return;
      }
      const dir = path.join(root, "runtime", "installers", "ollama", String(resolved.version));
      const got = await pins.download(resolved, {
        dest: path.join(dir, "OllamaSetup.exe"),
        root,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      if (!got.ok) throw new Error(String(got.reason || "the download was refused"));
      before.set(id, { path: got.path });
      // The running app must not hold its files: stop it, then run the signed installer silently.
      for (const name of ["ollama app.exe", "ollama.exe"])
        run("taskkill", ["/IM", name, "/F"], { windowsHide: true });
      const ran = run(got.path, ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], {
        windowsHide: true,
        timeout: 10 * 60_000,
      });
      if (ran.status !== 0) throw new Error(`the installer exited with ${ran.status}`);
    },
    async health(id, resolved) {
      if (id === "llamacpp") {
        const found = detectNow();
        if (!found.installed)
          return { ok: false, reason: "no llama-server was found after the update" };
        const checked = llama.healthCheck(found.path, ["--version"]);
        return checked.ok
          ? { ok: true }
          : { ok: false, reason: checked.reason || "llama-server --version failed" };
      }
      for (let i = 0; i < 20; i += 1) {
        try {
          const response = await (fetchImpl || fetch)("http://127.0.0.1:11434/api/version");
          const body = JSON.parse(await response.text());
          if (body?.version) {
            return plain(body.version) === plain(resolved.version)
              ? { ok: true }
              : { ok: false, reason: `Ollama answers ${body.version}, not ${resolved.version}` };
          }
        } catch {
          /* not up yet */
        }
        await sleep(1500);
      }
      return { ok: false, reason: "Ollama /api/version did not answer on 127.0.0.1:11434" };
    },
    async restore(id) {
      const stamp = pins.stampOf(id, { root });
      if (id === "llamacpp") {
        const now = detectNow();
        const was = before.get(id);
        if (!now.installed || (was?.installed && was.tag === now.tag)) return;
        const engineRoot = path.join(root, "runtime", "engines", base.dirName);
        const top = path.relative(engineRoot, now.path).split(path.sep)[0];
        if (top && top !== "..")
          require("node:fs").rmSync(path.join(engineRoot, top), { recursive: true, force: true });
        return;
      }
      const old = stamp?.previous?.path;
      if (!old) throw new Error("no earlier installer was kept");
      const ran = run(old, ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], { windowsHide: true });
      if (ran.status !== 0) throw new Error(`the earlier installer exited with ${ran.status}`);
    },
  };
}

/**
 * Update every installed runner that is behind: resolve it, then `pinResolver.withRollback` (apply, health check, restore
 * on failure). States: UPDATED, KEPT (current, not installed, unreadable, or rolled back; the reason says which) and
 * FAILED (the restore failed). Never throws. `options` as for `report`, plus `apply`, `health`, `restore`.
 */
async function runUpdate(config, options = {}) {
  const pins = load("pin-resolver.cjs");
  const root = options.root !== undefined ? options.root : defaultRoot();
  const steps =
    options.apply || options.health || options.restore
      ? options
      : defaultSteps({ root, fetchImpl: options.fetchImpl });
  const rows = await report(config, { ...options, root });
  const results = [];
  for (const row of rows) {
    const done = (state, reason) =>
      results.push({ id: row.id, installed: row.installed, latest: row.latest, state, reason });
    if (!row.installed) {
      done(
        "KEPT",
        "not installed here: the engine installer adds it, the updater only updates an installed runner",
      );
      continue;
    }
    if (row.state !== "behind" || row.action !== "update") {
      done(
        "KEPT",
        row.state === "current"
          ? `already the newest (${row.latest})`
          : "the newest release could not be read",
      );
      continue;
    }
    if (!options.apply && !AUTO_UPDATE.has(row.id)) {
      done("KEPT", `${row.name} updates from its own app`);
      continue;
    }
    // An update that cannot be tried honestly (no measurement of this PC) leaves the runner as it is and says why.
    const gate = typeof steps.ready === "function" ? await steps.ready(row.id) : null;
    if (gate && gate.ok === false) {
      done("KEPT", `${row.installed} stays: ${gate.reason}`);
      continue;
    }
    const resolve = options.resolve || load("engine-install.cjs").resolveRunner;
    const resolved = await resolve(row.id, {
      root,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      installed: { version: plain(row.installed) },
    });
    const out = await pins.withRollback(row.id, {
      root,
      version: resolved.tag || resolved.version,
      previous: row.installed,
      apply: () => steps.apply(row.id, resolved),
      health: () => steps.health(row.id, resolved),
      restore: () => steps.restore(row.id, resolved),
    });
    if (out.state === "UPDATED") {
      try {
        pins.recordInstall(
          row.id,
          {
            version: plain(resolved.version),
            sha256: resolved.sha256 || "",
            url: resolved.url || "",
            digestSource: resolved.digestSource || "",
          },
          { root },
        );
      } catch {
        /* the stamp is a convenience; the install itself is done */
      }
    }
    done(out.state, out.notice || out.reason || null);
  }
  return results;
}

/** The command line. `deps` (tests): config, root, fetchImpl, installed, out, apply, health, restore. Returns the exit code. */
async function main(argv, deps = {}) {
  const args = new Set(argv);
  const config =
    deps.config || require(path.resolve(__dirname, "..", "config", "local-runners.json"));
  const out = deps.out || ((text) => console.log(text));
  const installed = deps.installed || detectInstalled(deps.root ? { root: deps.root } : {});
  const options = { ...deps, installed };
  if (args.has("--update")) {
    const results = await runUpdate(config, options);
    if (args.has("--json")) out(JSON.stringify(results, null, 2));
    else
      for (const r of results)
        out(
          fitTo(
            `${r.state.padEnd(8)} ${r.id.padEnd(10)} ${r.reason || `${r.installed} -> ${r.latest}`}`,
            lineWidth(),
            19,
          ).join("\n"),
        );
    return 0;
  }
  const rows = await report(config, options);
  if (args.has("--json")) out(JSON.stringify(rows, null, 2));
  else if (args.has("--line")) out(oneLine(rows, { width: lineWidth() }));
  else out(format(rows, { width: lineWidth() }));
  return args.has("--strict") && rows.some((row) => row.state === "behind") ? 1 : 0;
}

module.exports = {
  tagNumbers,
  compareTags,
  classify,
  newestTag,
  newestRelease,
  sourcedRunners,
  detectInstalled,
  report,
  runUpdate,
  defaultSteps,
  main,
  format,
  oneLine,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
