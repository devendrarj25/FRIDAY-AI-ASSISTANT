/**
 * FRIDAY · the voice designer: a new voice for her, made from a description in words.
 *
 * An optional kit, never part of setup: VoxCPM2 (openbmb, Apache-2.0) in a Python environment of its own under
 * `runtime/FRIDAY_Voice_Designer` (it needs PyTorch, which FRIDAY's own speech must not depend on), with its weights in
 * `models/voice-designer`. The Install Manager builds and updates it (`installArgs`, on the shared script of
 * electron/hf-runner.cjs); the newest weights are read from the publisher at that moment and checked against the
 * publisher's own SHA-256.
 *
 * FRIDAY starts it for one job and it ends with the job, so nothing of it stays in memory. The job asks the resource
 * governor for room first and is refused in plain words on a PC that cannot carry it. Only words go in: no recording,
 * and a description that names a person is refused, because she never takes a real person's voice.
 *
 * The finished candidates wait in the cache until he keeps one (`save` hands it to electron/own-voices.cjs) or closes the
 * dialog (`drop`).
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { envScript } = require("./hf-runner.cjs");

const TOOL_ID = "FRIDAY Voice Designer";
const REPO = "openbmb/VoxCPM2";
const WIN = process.platform === "win32";
const GB = 1024 ** 3;

/** Measured 2026-12-26: 6.6 GB at its highest on the processor. The model card asks for about 8 GB on a card. */
const NEEDS = Object.freeze({
  ramTotalGb: 15,
  ramFreeGb: 7.5,
  vramGb: 8,
  diskFreeGb: 14,
  downloadGb: 7,
});
const CANDIDATES = 3;
const DESCRIPTION_MAX = 200;
const JOB_LIMIT_MS = 40 * 60_000;
const LEASE_TTL_MS = 3 * 60_000;

/** The line every candidate speaks: about eight seconds, Hindi and English mixed, with a question and a laugh in it. */
const SAMPLE_LINE =
  "अरे, आप आ गए! मैं कब से wait कर रही थी। चलो जल्दी बताओ, आज का क्या plan है? वैसे एक good news है, आपका project पूरा हो गया!";

const kitDir = (root) => path.join(root, "runtime", "FRIDAY_Voice_Designer");
const modelDir = (root) => path.join(root, "models", "voice-designer");
const kitPython = (root) =>
  path.join(kitDir(root), ".venv", ...(WIN ? ["Scripts", "python.exe"] : ["bin", "python"]));

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/**
 * Fetches the weights: the newest revision, only the files the model needs (no program code of the repository), each
 * checked against the SHA-256 the publisher lists. A file that is there and right is not fetched again.
 */
const FETCH_WEIGHTS = [
  "import hashlib, json, os, sys",
  "from huggingface_hub import HfApi, hf_hub_download",
  "repo, folder = sys.argv[1], sys.argv[2]",
  "os.makedirs(folder, exist_ok=True)",
  "def sha(file):\n    h = hashlib.sha256()\n    with open(file, 'rb') as f:\n        for part in iter(lambda: f.read(1 << 20), b''):\n            h.update(part)\n    return h.hexdigest()",
  "info = HfApi().model_info(repo, files_metadata=True)",
  "for row in info.siblings:",
  "    name = row.rfilename",
  "    if '/' in name or not name.endswith(('.json', '.safetensors', '.pth')):\n        continue",
  "    want = row.lfs.sha256 if row.lfs else ''",
  "    file = os.path.join(folder, name)",
  "    right = lambda: os.path.exists(file) and os.path.getsize(file) == row.size and (not want or sha(file) == want)",
  "    if right():\n        continue",
  "    print(f'Downloading {name} ({row.size / 1e9:.1f} GB)', flush=True)",
  "    hf_hub_download(repo, name, revision=info.sha, local_dir=folder)",
  "    if not right():\n        os.remove(file)\n        raise SystemExit(f'{name} did not arrive whole; run the install again')",
  "json.dump({'repo': repo, 'revision': info.sha}, open(os.path.join(folder, 'source.json'), 'w'))",
].join("\n");

const INSTALL_SCRIPT = envScript({
  id: TOOL_ID,
  version: "voxcpm",
  torch: ["torch", "torchaudio"],
  packages: ["voxcpm", "soundfile", "huggingface_hub"],
  after: [
    "print('Getting the voice model', flush=True)",
    `subprocess.check_call([python_in(live), '-c', ${JSON.stringify(FETCH_WEIGHTS)}, '${REPO}', sys.argv[3]])`,
  ],
});

/** `cudaIndex`: the PyTorch wheel index this PC's driver and card can use, "" without a card. */
function installArgs(root, cudaIndex = "") {
  return ["-c", INSTALL_SCRIPT, kitDir(root), String(cudaIndex || ""), modelDir(root)];
}

/** The kit on disk, from its environment, its marker and its weights. */
function detect(root) {
  if (!root) return { installed: false, status: "Missing" };
  const marker = readJson(path.join(kitDir(root), ".friday-install.json"));
  const exe = kitPython(root);
  const weights =
    fs.existsSync(path.join(modelDir(root), "config.json")) &&
    fs.existsSync(path.join(modelDir(root), "model.safetensors"));
  if (!marker || !weights || !fs.existsSync(exe)) return { installed: false, status: "Missing" };
  if (!require("./python-places.cjs").environmentStands(path.join(kitDir(root), ".venv")))
    return {
      installed: false,
      status: "Missing",
      note: "its Python is no longer there; Install builds the environment again",
    };
  return {
    installed: true,
    version: marker.voxcpm || "installed",
    path: exe,
    status: "Ready",
    detail: `PyTorch ${marker.torch || "installed"}${marker.cuda ? " (CUDA)" : ""}`,
    cuda: marker.cuda === true,
  };
}

/* ---------------------------------------------------------------------------------------------------- the description */

const CHIPS = Object.freeze({
  age: { "20s": "in her early twenties", "30s": "in her thirties" },
  sound: {
    soft: "soft honey sweet voice",
    clear: "crisp and clear voice",
    lively: "lively voice with a smile in it",
    husky: "warm slightly husky voice",
  },
  pitch: { high: "high pitch", medium: "medium pitch", low: "low pitch" },
  mood: { playful: "playful, quick witted and friendly", calm: "calm, gentle and caring" },
});

/** People whose voice is asked for most often. The list is a help; the rule below it catches "like <Name>". */
const KNOWN_PEOPLE =
  /\b(?:lata|mangeshkar|shreya\s+ghoshal|arijit|sonu\s+nigam|deepika|padukone|alia\s+bhatt|priyanka|chopra|katrina|kareena|aishwarya|anushka|shah\s*rukh|srk|salman|aamir|amitabh|bachchan|akshay\s+kumar|virat|kohli|dhoni|sachin|modi|rahul\s+gandhi|kejriwal|scarlett|johansson|taylor\s+swift|adele|beyonce|rihanna|emma\s+watson|morgan\s+freeman|obama|trump|elon|musk|siri|alexa|jarvis)\b/i;
const LIKE_SOMEBODY =
  /\b(?:like|as|of|similar to|imitat\w*|impersonat\w*|clone\w*)\s+(?:the\s+)?(?:actress|actor|singer|celebrity|politician|\p{Lu}\p{L}+)|\p{Lu}\p{L}+\s+(?:jais[aei]|ki\s+(?:aa?waa?z|tarah)|style)\b|(?:जैसी|जैसा|की\s+तरह|की\s+आवाज़|की\s+आवाज)/u;
/** Words that begin with a capital letter and are no name. */
const NO_NAME =
  /\b(?:like|as|of)\s+(?:an?\s+)?(?:Indian|Hindi|English|Hinglish|British|American|Punjabi|Bengali|Tamil|South|North)\b/gu;

const namesSomebody = (value) =>
  KNOWN_PEOPLE.test(value) || LIKE_SOMEBODY.test(value.replace(NO_NAME, " "));

/** The English description the model reads, or why there is none: `{ ok, description }` or `{ ok: false, code, reason }`. */
function describe(input) {
  const chips = input && typeof input === "object" ? input : {};
  const free = String(chips.text ?? "")
    .replace(/[()\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DESCRIPTION_MAX);
  if (namesSomebody(free))
    return {
      ok: false,
      code: "person",
      reason:
        "I make made-up voices only, never the voice of a real person. Describe how it should sound.",
    };
  const pick = (kind) => CHIPS[kind][chips[kind]] || "";
  const parts = [pick("sound"), pick("pitch"), pick("mood"), free].filter(Boolean);
  if (!parts.length)
    return { ok: false, code: "empty", reason: "Pick how she should sound, or describe it." };
  return {
    ok: true,
    description: [
      `A young Indian woman${pick("age") ? ` ${pick("age")}` : ""}`,
      ...parts,
      "natural conversational pace, clean studio recording",
    ].join(", "),
  };
}

/* ------------------------------------------------------------------------------------------------------------ the job */

const PLAIN = {
  memory: "The PC ran out of memory while the voice was made. Close other programs and try again.",
  load: "The voice designer could not start. Install it again in the Install Manager.",
  make: "This voice could not be made. Try another description.",
};

/**
 * @param {object} deps
 * @param {() => string} deps.root
 * @param {() => string} deps.temp  Where candidates wait (inside the FRIDAY cache).
 * @param {() => string} deps.script  kernel/voice_designer.py on this PC.
 * @param {{ acquire: Function }} deps.governor
 * @param {(event: object) => void} deps.emit  Progress for the page.
 * @param {(child: object) => void} deps.stopChild
 * @param {(payload: object) => Promise<object>} deps.keep  Makes the voice of a finished clip (own-voices `makeDesigned`).
 */
function createVoiceDesigner(deps) {
  const spawn = deps.spawn || require("node:child_process").spawn;
  const memory = deps.memory || (() => ({ total: os.totalmem(), free: os.freemem() }));
  const installed = deps.detect || detect;
  let job = null;

  const refuse = (code, reason) => ({ ok: false, code, reason });

  /** Can this PC make a voice now, and what is missing? Read by the page before the owner fills in anything. */
  function status() {
    const kit = installed(deps.root());
    const { total, free } = memory();
    const vramGb = Number(deps.vramGb?.() || 0);
    const onCard = kit.cuda === true && vramGb >= NEEDS.vramGb;
    const fits = total >= NEEDS.ramTotalGb * GB;
    return {
      installed: kit.installed === true,
      busy: job !== null,
      fits,
      roomNow: onCard || free >= NEEDS.ramFreeGb * GB,
      device: onCard ? "card" : "processor",
      downloadGb: NEEDS.downloadGb,
      diskGb: NEEDS.diskFreeGb,
      reason: fits
        ? ""
        : `Making a voice from words needs a PC with 16 GB of memory; this one has ${Math.round(total / GB)} GB. The ready voices and Upload a voice work here.`,
    };
  }

  function forget(done) {
    if (!done) return;
    fs.rmSync(done.dir, { recursive: true, force: true });
  }
  let last = null; // the finished job whose candidates still wait

  async function design(input) {
    if (job) return refuse("busy", "A voice is being made already.");
    const words = describe(input);
    if (!words.ok) return words;
    const now = status();
    if (!now.fits) return refuse("too-small", now.reason);
    if (!now.installed)
      return refuse("not-installed", "The voice designer is not installed on this PC yet.");
    if (deps.halted?.()) return refuse("halted", "Stop everything is on. Resume FRIDAY first.");
    forget(last);
    last = null;
    const mine = { id: crypto.randomBytes(6).toString("hex"), cancelled: false, child: null };
    job = mine;
    let lease = null;
    try {
      // The governor makes room (an idle chat model leaves) or says that there is none.
      const got = await deps.governor.acquire({
        owner: "voice-designer",
        kind: "voice-design",
        priority: "background",
        label: "Making a voice",
        ttlMs: LEASE_TTL_MS,
        queue: false,
        preempt: "cancel",
        onCancel: () => cancel(),
        options: [
          now.device === "card"
            ? { vramMb: NEEDS.vramGb * 1024, ramMb: 3 * 1024 }
            : { vramMb: 0, ramMb: Math.round(NEEDS.ramFreeGb * 1024) },
        ],
      });
      if (got?.state !== "granted" || !got.lease)
        return refuse(
          "no-room",
          "There is not enough free memory now. Close other programs, or wait until FRIDAY is idle, and try again.",
        );
      lease = got.lease;
      if (mine.cancelled) return refuse("cancelled", "Cancelled.");
      mine.dir = fs.mkdtempSync(path.join(deps.temp(), "voice-designer-"));
      mine.description = words.description;
      const out = await runJob(mine, now.device, lease);
      if (out.ok) last = { ...mine, candidates: out.candidates };
      else forget(mine);
      return out;
    } catch (error) {
      if (mine.dir) forget(mine);
      return refuse(
        "failed",
        `The voice was not made: ${String(error?.message || error).slice(0, 160)}`,
      );
    } finally {
      try {
        lease?.release?.();
      } catch {
        /* the governor drops a lease that is never beaten */
      }
      job = null;
    }
  }

  function runJob(mine, device, lease) {
    const seeds = Array.from({ length: CANDIDATES }, () => crypto.randomInt(1, 2 ** 31 - 1));
    return new Promise((resolve) => {
      const root = deps.root();
      const child = spawn(
        kitPython(root),
        [
          "-I",
          deps.script(),
          "--model",
          modelDir(root),
          "--out",
          mine.dir,
          "--device",
          device === "card" ? "cuda" : "cpu",
          "--threads",
          String(Math.max(1, Math.floor(Number(deps.threads?.()) || os.cpus().length / 2))),
        ],
        {
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...process.env,
            HF_HUB_OFFLINE: "1",
            TRANSFORMERS_OFFLINE: "1",
            PYTHONUNBUFFERED: "1",
            PYTHONIOENCODING: "utf-8",
          },
        },
      );
      mine.child = child;
      deps.started?.(child);
      const candidates = [];
      let fault = null;
      let held = "";
      const limit = setTimeout(() => {
        fault = { error: "slow" };
        deps.stopChild(child);
      }, JOB_LIMIT_MS);
      const beat = setInterval(() => lease.heartbeat?.(), LEASE_TTL_MS / 3);
      const read = (line) => {
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          return;
        }
        if (row.error) fault = row;
        else if (row.stage) deps.emit({ id: mine.id, stage: row.stage, candidate: row.candidate });
        else if (row.file && /^\d\.wav$/.test(row.file)) {
          const made = {
            index: Number(row.candidate),
            seed: Number(row.seed),
            seconds: Number(row.seconds) || 0,
            ms: Number(row.ms) || 0,
          };
          candidates.push(made);
          deps.emit({
            id: mine.id,
            stage: "made",
            candidate: made.index,
            of: CANDIDATES,
            ...sound(mine, made),
          });
        }
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (part) => {
        held += part;
        const lines = held.split("\n");
        held = lines.pop() || "";
        lines.forEach(read);
      });
      child.stderr.on("data", () => undefined); // a progress bar; the reason of a fault comes as a line on stdout
      child.stdin.on("error", () => undefined);
      child.stdin.end(JSON.stringify({ description: mine.description, text: SAMPLE_LINE, seeds }));
      let ended = false;
      const end = (error) => {
        if (ended) return;
        ended = true;
        clearTimeout(limit);
        clearInterval(beat);
        if (held.trim()) read(held);
        if (mine.cancelled) return resolve(refuse("cancelled", "Cancelled."));
        if (candidates.length)
          return resolve({
            ok: true,
            id: mine.id,
            description: mine.description,
            candidates: candidates.map((row) => ({ ...row, ...sound(mine, row) })),
          });
        // A process the system ended without a word ran out of memory nearly every time.
        const code = fault?.error === "slow" ? "slow" : fault?.error || (error ? "load" : "memory");
        deps.log?.(`voice designer: ${fault?.detail || error?.message || code}`);
        return resolve(
          refuse(
            code,
            code === "slow"
              ? "It took more than 40 minutes, so it was stopped. This PC is too slow for the voice designer."
              : PLAIN[code] || PLAIN.make,
          ),
        );
      };
      child.on("error", end);
      child.on("close", () => end(null));
    });
  }

  function sound(of, row) {
    try {
      const bytes = fs.readFileSync(path.join(of.dir, `${row.index}.wav`));
      return { mime: "audio/wav", audioBase64: bytes.toString("base64") };
    } catch {
      return {};
    }
  }

  function cancel() {
    if (!job) return { ok: false };
    job.cancelled = true;
    if (job.child) deps.stopChild(job.child);
    return { ok: true };
  }

  /** He keeps one: it becomes a voice of his like an uploaded one, marked as made here. */
  async function save({ id, index, label } = {}) {
    const row = last?.id === id ? last.candidates.find((one) => one.index === index) : null;
    if (!row) return refuse("gone", "This voice is not there any more. Make it again.");
    const made = await deps.keep({
      file: path.join(last.dir, `${row.index}.wav`),
      label,
      made: { description: last.description, seed: row.seed },
    });
    return made;
  }

  function drop() {
    forget(last);
    last = null;
    return { ok: true };
  }

  return { status, design, cancel, save, drop };
}

module.exports = {
  TOOL_ID,
  REPO,
  NEEDS,
  CHIPS,
  INSTALL_SCRIPT,
  FETCH_WEIGHTS,
  SAMPLE_LINE,
  kitDir,
  modelDir,
  kitPython,
  installArgs,
  detect,
  describe,
  createVoiceDesigner,
};
