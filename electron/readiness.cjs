/**
 * FRIDAY — in-app readiness test (real subsystems, no simulation).
 *
 * Runs inside the actual FRIDAY process — development binary, packaged
 * FRIDAY.exe or an installed copy — and exercises the same code paths the user
 * does:
 *
 *   START → BOOT → KERNEL → DATABASE → CHAT → VOICE → MODEL → BASIC TASK
 *
 * The shutdown/restart stages are owned by scripts/readiness-test.cjs, which
 * launches this twice. Every result comes from a live call; a stage can only
 * pass when the subsystem actually answered.
 */
const fs = require("node:fs");
const path = require("node:path");
const paths = require("./friday-paths.cjs");
const { boundedInit } = require("./net-fetch.cjs");

const KERNEL_TIMEOUT = 60000;

/** The last lines the kernel process itself printed (its own log under the FRIDAY folder), for a kernel that never answered. */
function kernelOutputNote(ctx) {
  try {
    const lines = typeof ctx.kernelOutput === "function" ? ctx.kernelOutput() : [];
    const text = (Array.isArray(lines) ? lines : [])
      .map((line) => String(line).trim())
      .filter(Boolean)
      .join(" | ")
      .slice(-600);
    return text ? ` [kernel output: ${text}]` : "";
  } catch {
    return "";
  }
}
/** How long the interface may take to mount before BOOT is declared failed. */
const MOUNT_TIMEOUT = 30000;

const stage = (name, ok, detail) => ({ name, ok: Boolean(ok), detail: detail || "" });

/**
 * Chat reached a local engine that is up but has no loaded weights (LM Studio
 * empty, Ollama id missing, connection attempts to a registered local route).
 * The pipeline is wired; Chat is not READY until a model answers.
 */
function isUnloadedLocalChat(error) {
  return /All connection attempts failed|No models loaded|does not expose this model id|model ['"][^'"]+['"] not found|Please load a model|lms load|no local \(offline\) model|no model available|no installed local model|unavailable after scan|model not loaded in LM Studio|flagged embedding-only|engine not running|id mismatch/i.test(
    String(error || ""),
  );
}

// ---------------------------------------------------------------- scripted chat (hosted CI only)
// A hosted Windows runner has no local model, so CHAT could only ever be tolerated there. For the pack gate of a hosted
// run the harness (scripts/readiness-test.cjs) starts a loopback OpenAI-compatible server that answers by script and
// writes its address into a throwaway config inside the temp readiness root. The app registers it through the same
// `model.add` the desktop uses for any local engine, so the reply travels the real router and provider path. This is
// never a shipped default and never reachable from the UI or a stored setting: it needs hosted Actions (CI or
// GITHUB_ACTIONS), the pack gate, the explicit flag and a readiness root under the temp folder, and the endpoint must
// be plain http on 127.0.0.1. The two model firewalls are not touched: the model is a loopback engine,
// treated like any local one.
const FAKE_CONFIG = "readiness-fake-model.json";
const FAKE_ENDPOINT = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;
const FAKE_MODEL = /^[A-Za-z0-9._-]{1,64}$/;
const SCRIPTED_FOLDER = "readiness-scripted-listing";
const HINDI_PROMPT =
  "FRIDAY, \u0915\u094d\u092f\u093e \u0924\u0941\u092e \u0924\u0948\u092f\u093e\u0930 \u0939\u094b? kya tum theek ho? Reply with OK.";

/** True only on a hosted run's pack gate with the flag set; the flag and the pack gate also arrive as arguments. */
function fakeModelGate(env = process.env, argv = process.argv) {
  const hosted = Boolean(env.CI || env.GITHUB_ACTIONS);
  const pack = env.FRIDAY_READINESS_PACK === "1" || argv.includes("--friday-readiness-pack");
  const flag =
    env.FRIDAY_READINESS_FAKE_MODEL === "1" || argv.includes("--friday-readiness-fake-model");
  return hosted && pack && flag && env.FRIDAY_READINESS === "1";
}

/** The scripted model's config, or { active: false } on any doubt. Never throws. */
function scriptedModelConfig({ env = process.env, argv = process.argv, root, tmp } = {}) {
  const off = (reason) => ({ active: false, reason });
  try {
    if (!fakeModelGate(env, argv)) return off("gate closed");
    const base = path.resolve(String(root || ""));
    const temp = path.resolve(String(tmp || require("node:os").tmpdir()));
    const runner = env.RUNNER_TEMP ? path.resolve(String(env.RUNNER_TEMP)) : "";
    const underTemp = inside(temp, base) || (runner && inside(runner, base));
    if (!root || !underTemp || !/^friday-readiness-/.test(path.basename(path.dirname(base)))) {
      return off("not a temp readiness root");
    }
    const config = JSON.parse(fs.readFileSync(path.join(base, "runtime", FAKE_CONFIG), "utf8"));
    if (
      !FAKE_ENDPOINT.test(String(config.endpoint || "")) ||
      !FAKE_MODEL.test(String(config.model || ""))
    ) {
      return off("config is not a loopback endpoint");
    }
    return { active: true, endpoint: config.endpoint, model: config.model };
  } catch (error) {
    return off(String((error && error.message) || error));
  }
}

function scriptedModelSpec(config) {
  return {
    id: `llamacpp:${config.model}`,
    label: "Scripted readiness model",
    provider: "llamacpp",
    endpoint: `${config.endpoint}/v1`,
    role: "brain",
    params: "scripted",
    contextK: 8,
    status: "ready",
    options: { model: config.model },
  };
}

/** One chat turn through the kernel; the answer is read back from the stored thread, never from the request. */
async function scriptedTurn(call, sessionId, prompt) {
  const sent = await call("chat.stream", { sessionId, prompt }, 90000);
  if (!sent.ok) return { ok: false, error: sent.error || "chat produced no answer" };
  if (!sent.result || sent.result.done !== true || !(sent.result.answers >= 1)) {
    return {
      ok: false,
      error: (sent.result && sent.result.error) || "the model produced no answer",
    };
  }
  const history = await call("chat.history", { sessionId, limit: 20 });
  const rows = history.ok && Array.isArray(history.result?.messages) ? history.result.messages : [];
  const reply = rows.filter((row) => row && row.role !== "user").pop();
  return reply && reply.text
    ? { ok: true, text: String(reply.text) }
    : { ok: false, error: "the answer was not stored in the thread" };
}

async function scriptedSeen(config) {
  try {
    const bounded = boundedInit({}, 5_000);
    try {
      return (await (await fetch(`${config.endpoint}/__seen`, bounded.init)).json()).requests || [];
    } finally {
      bounded.clear();
    }
  } catch {
    return [];
  }
}

/** CHAT in scripted mode: the scripted 'OK' must come back through the router, in English and in Hindi/Hinglish. */
async function scriptedChat(call, config) {
  const prompt = "FRIDAY readiness check: reply with OK.";
  const english = await scriptedTurn(call, "readiness-scripted-en", prompt);
  if (!english.ok) return { ok: false, detail: `scripted chat turn failed: ${english.error}` };
  if (!/\bOK\b/.test(english.text)) {
    return {
      ok: false,
      detail: `scripted reply 'OK' did not come back (got: ${english.text.slice(0, 120)})`,
    };
  }
  const hindi = await scriptedTurn(call, "readiness-scripted-hi", HINDI_PROMPT);
  if (!hindi.ok)
    return { ok: false, detail: `scripted Hindi/Hinglish turn failed: ${hindi.error}` };
  if (!/\bOK\b/.test(hindi.text)) {
    return {
      ok: false,
      detail: `scripted Hindi/Hinglish reply did not come back (got: ${hindi.text.slice(0, 120)})`,
    };
  }
  const seen = await scriptedSeen(config);
  const routed = seen.some(
    (row) => row && row.model === config.model && String(row.user).includes(prompt),
  );
  const hindiSeen = seen.some(
    (row) => row && String(row.user).includes("\u0924\u0948\u092f\u093e\u0930"),
  );
  if (!routed || !hindiSeen) {
    return { ok: false, detail: "the scripted model never received the turn through the router" };
  }
  return {
    ok: true,
    detail:
      "scripted reply came back through the router and provider path (English and Hindi/Hinglish)",
  };
}

/** BASIC TASK in scripted mode: the model asks for fs.list, the kernel runs it, the listing comes back in the answer. */
async function scriptedToolTurn(call, workspaceRoot) {
  if (!workspaceRoot) return { ok: false, error: "no workspace root to list" };
  // The kernel resolves a relative fs.list path against its tool workspace, <root>/workspace (kernel/main.py builds
  // ToolRegistry with workspace=DATA_DIR.parent / "workspace"), not against the root that workspace.get reports.
  const dir = path.join(workspaceRoot, "workspace", SCRIPTED_FOLDER);
  const marker = `readiness-marker-${Date.now()}.txt`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, marker), "listed by the scripted tool turn\n");
    const turn = await scriptedTurn(
      call,
      "readiness-scripted-tool",
      `FRIDAY readiness task: list the folder ${SCRIPTED_FOLDER}`,
    );
    if (!turn.ok) return { ok: false, error: turn.error };
    if (!turn.text.includes(marker)) {
      return {
        ok: false,
        error: `the tool listing did not reach the answer (got: ${turn.text.slice(0, 120)})`,
      };
    }
    return { ok: true, marker };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A /health answer is this launch only when the instance id matches the spawn. */
function kernelIdentityOk(health, expectedId) {
  const want = String(expectedId || "");
  const got = String(health && health.instance_id ? health.instance_id : "");
  return Boolean(want) && want === got;
}

/** Is `child` inside `parent`? Used to prove nothing escapes the FRIDAY root. */
function inside(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * The canonical-root contract every other stage depends on: a selected root,
 * a reachable and writable folder, the canonical subfolders, the settings
 * pointer and a database that lives inside that folder.
 */
function verifyRootContract() {
  const root = paths.root();
  if (!root) return { ok: false, detail: "no FRIDAY folder is selected (first run must pick one)" };
  const verified = paths.verifyRoot(root);
  if (!verified.ok) return { ok: false, detail: verified.error };
  const required = [
    "config",
    "database",
    "memory",
    "state",
    "models",
    "logs",
    "cache",
    "runtime",
    "backups",
  ];
  const missing = required.filter((name) => !fs.existsSync(paths.dir(name)));
  if (missing.length)
    return { ok: false, detail: `canonical folders missing: ${missing.join(", ")}` };
  const db = paths.databaseFile();
  if (!inside(root, db)) return { ok: false, detail: `database is outside the root: ${db}` };
  return { ok: true, root, detail: `root ${root} · database ${db}` };
}

/**
 * @param ctx.win               the live BrowserWindow
 * @param ctx.waitForKernel     main-process kernel wait helper
 * @param ctx.kernelUrl         http://host:port
 * @param ctx.bridgeUrl         ws://host:port/bridge
 * @param ctx.getWebSocket      WebSocket implementation resolver used by chat
 * @param ctx.getWorkspaceRoot  workspace root accessor
 */
async function runReadiness(ctx) {
  const stages = [];
  const { win, waitForKernel, kernelUrl, kernelRequest, getWorkspaceRoot } = ctx;
  const note = (name) => {
    if (typeof ctx.trace === "function") ctx.trace(`stage:${name}`);
  };

  // ---------------------------------------------------------------- START
  note("START");
  const alive = Boolean(win && !win.isDestroyed());
  stages.push(stage("START", alive, alive ? "main window created" : "no window"));

  // ----------------------------------------------------------------- ROOT
  // Everything below depends on one selected FRIDAY folder. It is checked
  // first so a failure blocks the rest instead of letting a fallback pass.
  note("ROOT");
  const rootContract = verifyRootContract();
  stages.push(stage("ROOT", rootContract.ok, rootContract.detail));

  // ----------------------------------------------------------------- BOOT
  note("BOOT");
  let mounted = { mounted: false, reason: "window unavailable" };
  if (alive) {
    // React mounts a frame or two after the window reports "loaded", and the
    // boot screen itself renders progressively. A single snapshot therefore
    // used to fail with "app root is empty" even though the interface came up
    // milliseconds later — so poll until it mounts or the budget runs out.
    const deadline = Date.now() + MOUNT_TIMEOUT;
    for (;;) {
      try {
        if (win.webContents.isLoading()) {
          await new Promise((resolve) => {
            const done = () => resolve();
            win.webContents.once("did-finish-load", done);
            setTimeout(done, 2_000);
          });
        }
        mounted = await win.webContents.executeJavaScript(`(() => {
        const root = document.querySelector('#root');
        if (!root || !root.childElementCount) return { mounted: false, reason: 'app root is empty' };
        const painted = root.querySelectorAll('*').length;
        const chars = (document.body.innerText || '').trim().length;
        if (painted < 5 || chars < 3) return { mounted: false, reason: 'interface rendered no content' };
        return { mounted: true, painted, chars };
      })()`);
      } catch (error) {
        mounted = { mounted: false, reason: String(error.message || error) };
      }
      if (mounted.mounted) {
        if (typeof ctx.trace === "function") ctx.trace("renderer-mounted");
      }
      if (mounted.mounted || Date.now() >= deadline || win.isDestroyed()) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!mounted.mounted && mounted.reason) {
      mounted.reason = `${mounted.reason} after ${Math.round(MOUNT_TIMEOUT / 1000)}s`;
    }
  }
  // BOOT is only true when the interface mounted AND the single-root contract
  // holds. A ready-looking window on top of a missing root is not a boot.
  const bootOk = mounted.mounted && rootContract.ok;
  stages.push(
    stage(
      "BOOT",
      bootOk,
      mounted.mounted
        ? rootContract.ok
          ? `interface mounted (${mounted.painted} nodes) · ${rootContract.detail}`
          : `interface mounted but the FRIDAY root is not usable: ${rootContract.detail}`
        : mounted.reason,
    ),
  );

  // Without a usable root every downstream subsystem is blocked, not passing:
  // reporting them from a fallback folder would hide a second data store.
  if (!rootContract.ok) {
    for (const name of ["KERNEL", "DATABASE", "MODEL", "CHAT", "VOICE", "BASIC TASK"]) {
      stages.push(stage(name, false, `BLOCKED — ${rootContract.detail}`));
    }
    return { ok: false, stages, at: Date.now() };
  }
  // --------------------------------------------------------------- KERNEL
  // Without a verified root the kernel must not be running at all; reporting
  // PASS here would hide a second data store outside the FRIDAY folder.
  note("KERNEL");
  const kernelOk = rootContract.ok ? await waitForKernel(KERNEL_TIMEOUT) : false;
  let kernelDetail = rootContract.ok
    ? kernelOk
      ? "kernel responding"
      : `kernel did not answer /health${
          typeof ctx.kernelFailure === "function" && ctx.kernelFailure()
            ? ` (${String(ctx.kernelFailure()).slice(0, 240)})`
            : ""
        }${kernelOutputNote(ctx)}`
    : "kernel not started — no usable FRIDAY root";
  let models = [];
  let kernelRooted = kernelOk;
  if (kernelOk) {
    try {
      const bounded = boundedInit({}, 8_000);
      let health;
      try {
        health = await (await fetch(`${kernelUrl}/health`, bounded.init)).json();
      } finally {
        bounded.clear();
      }
      models = health.models || [];
      const expectedId =
        typeof ctx.kernelInstanceId === "function" ? ctx.kernelInstanceId() : ctx.kernelInstanceId;
      const identityOk = expectedId ? kernelIdentityOk(health, expectedId) : true;
      kernelRooted = inside(rootContract.root, health.data_dir || "") && identityOk;
      kernelDetail = !identityOk
        ? "kernel identity did not match this launch"
        : kernelRooted
          ? `kernel ${health.version || "?"} · data ${health.data_dir || "?"}`
          : `kernel stores data outside the FRIDAY root: ${health.data_dir || "?"}`;
    } catch (error) {
      kernelRooted = false;
      kernelDetail = `health payload unreadable: ${error.message}`;
    }
  }
  stages.push(stage("KERNEL", kernelOk && kernelRooted, kernelDetail));

  // Every subsystem below is exercised through the same bridge the UI uses.
  const call = async (method, params = {}, timeout) => {
    if (!kernelOk) return { ok: false, error: "kernel is not running" };
    try {
      return { ok: true, result: await kernelRequest(method, params, timeout) };
    } catch (error) {
      return { ok: false, error: String(error.message || error) };
    }
  };

  // ------------------------------------------------------------- DATABASE
  // A real write/read round-trip through the kernel's SQLite storage.
  note("DATABASE");
  const token = `readiness-${Date.now()}`;
  const wrote = await call("settings.set", { key: "friday.readiness", value: token });
  const readBack = wrote.ok ? await call("settings.get", {}) : { ok: false };
  const settings = readBack.ok ? readBack.result?.settings || readBack.result || {} : {};
  const dbOk = wrote.ok && settings["friday.readiness"] === token;
  stages.push(
    stage(
      "DATABASE",
      dbOk,
      dbOk ? "settings write/read verified" : wrote.error || "round-trip failed",
    ),
  );

  // ------------------------------------------------------ scripted model
  const scripted = scriptedModelConfig({ root: rootContract.root });
  let scriptedReady = { ok: false, error: "scripted chat is off" };
  if (scripted.active) {
    const added = await call("model.add", scriptedModelSpec(scripted));
    scriptedReady = added.ok ? { ok: true } : { ok: false, error: added.error };
  }

  // ---------------------------------------------------------------- MODEL
  note("MODEL");
  const modelList = await call("model.list", {});
  const available = modelList.ok ? modelList.result?.models || [] : models;
  // A registry that answers with an empty catalogue is NOT a usable model
  // route — MODEL only passes when at least one model is actually registered.
  stages.push(
    stage(
      "MODEL",
      modelList.ok && available.length > 0,
      modelList.ok
        ? `${available.length} model(s) registered${available.length ? "" : " — add one in Models"}`
        : modelList.error,
    ),
  );

  // ----------------------------------------------------------------- CHAT
  // Chat is verified as a real pipeline call and nothing else. A pipeline that
  // replies "no model available" is a reachable pipeline with no usable
  // inference route, which is DEGRADED — never READY.
  //
  // The readiness test does NOT require the internet. It only requires ONE
  // working route. A local model (Ollama/llama.cpp) passes this stage with the
  // network cable unplugged; the internet is only involved when the sole ready
  // model is a cloud provider. So the failure must say which of the two it is:
  // a DNS/transport problem is an environment issue, an inference failure is a
  // model/pipeline issue, and they need opposite fixes.
  note("CHAT");
  if (scripted.active) {
    // No tolerance here: without the scripted 'OK' through the router, CHAT fails.
    const scriptedResult = scriptedReady.ok
      ? await scriptedChat(call, scripted)
      : { ok: false, detail: `scripted model was not registered: ${scriptedReady.error}` };
    stages.push(stage("CHAT", scriptedResult.ok, scriptedResult.detail));
  } else {
    const chat = await call(
      "chat.stream",
      { sessionId: "readiness", prompt: "FRIDAY readiness check: reply with OK." },
      90000,
    );
    const chatError = String(chat.error || "chat produced no answer");
    const networkFailure =
      /getaddrinfo|name resolution|nodename nor servname|dns|connection refused|connection reset|network is unreachable|no route to host|proxy|certificate|ssl|timed out|timeout/i.test(
        chatError,
      );
    const noLocalRoute = /no local \(offline\) model/i.test(chatError);
    const unloadedLocal = isUnloadedLocalChat(chatError);
    stages.push(
      stage(
        "CHAT",
        chat.ok,
        chat.ok
          ? "chat pipeline answered"
          : unloadedLocal
            ? `no loaded answering model — Chat is wired; load a local model or add a free-tier key: ${chatError}`
            : networkFailure
              ? `network problem reaching the model provider${
                  noLocalRoute ? " and no local model to fall back to" : ""
                } — chat itself is wired correctly. Check the connection, or install a local model in Models so chat works offline: ${chatError}`
              : `inference failed on a reachable route — the request got to a model and it did not answer: ${chatError}`,
      ),
    );
  }

  // ---------------------------------------------------------------- VOICE
  note("VOICE");
  function plannedVoiceDetail() {
    return "planned edge-tts hi-IN-SwaraNeural when online and privacy is off; offline Supertonic F2 for hi or na; else SAPI female Indian if Windows has one";
  }
  let voice = { ok: false, detail: "renderer unavailable" };
  if (alive) {
    try {
      voice = await win.webContents.executeJavaScript(`(() => {
        const synth = typeof window.speechSynthesis !== 'undefined';
        const recog = typeof window.SpeechRecognition !== 'undefined' || typeof window.webkitSpeechRecognition !== 'undefined';
        return { ok: synth, detail: 'speech synthesis ' + (synth ? 'available' : 'missing') + ', recognition ' + (recog ? 'available' : 'missing') };
      })()`);
      if (voice && voice.detail) voice.detail = `${voice.detail}. ${plannedVoiceDetail()}`;
    } catch (error) {
      voice = { ok: false, detail: String(error.message || error) };
    }
  }
  let speech = { ok: true, detail: "speech self-test skipped" };
  try {
    const verify = require("./voice-verify.cjs");
    speech = await verify.speechSelfTest(
      verify.stagedSttEnv({ roots: [require("./friday-paths.cjs").root()] }),
    );
  } catch (error) {
    speech = { ok: false, detail: String(error.message || error) };
  }
  const voiceOk = Boolean(voice.ok) && speech.ok !== false;
  const voiceDetail = `${voice.detail || "renderer unavailable"}. ${speech.detail || ""}`.trim();
  stages.push(stage("VOICE", voiceOk, voiceDetail));

  // ----------------------------------------------------------- BASIC TASK
  // The smallest real end-to-end unit of work: list the kernel's tools and run
  // a workspace read through the same tool path the assistant uses.
  note("BASIC TASK");
  const tools = await call("tool.list", {});
  const workspace = await call("workspace.get", {});
  let taskOk = tools.ok && workspace.ok;
  let taskDetail = taskOk
    ? `${(tools.result?.tools || []).length} tool(s) · workspace ${workspace.result?.root || getWorkspaceRoot() || "unset"}`
    : tools.error || workspace.error;
  if (taskOk && scripted.active) {
    // The scripted model asks for fs.list and the kernel's tool loop runs it: BASIC TASK crosses the real loop.
    const listed = scriptedReady.ok
      ? await scriptedToolTurn(call, workspace.result?.root || getWorkspaceRoot())
      : { ok: false, error: "scripted model was not registered" };
    taskOk = listed.ok;
    taskDetail = listed.ok
      ? `${taskDetail} · scripted tool turn listed ${listed.marker} through fs.list`
      : `scripted tool turn failed: ${listed.error}`;
  }
  stages.push(stage("BASIC TASK", taskOk, taskDetail));

  const facts = typeof ctx.kernelFacts === "function" ? ctx.kernelFacts() : ctx.kernelFacts || null;
  return { ok: stages.every((s) => s.ok), stages, at: Date.now(), kernel: facts };
}

module.exports = {
  runReadiness,
  isUnloadedLocalChat,
  kernelIdentityOk,
  fakeModelGate,
  scriptedModelConfig,
  scriptedModelSpec,
  scriptedChat,
  scriptedToolTurn,
  FAKE_CONFIG,
  SCRIPTED_FOLDER,
};
