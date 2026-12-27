/**
 * Voice weights are fetched here, then the worker opens the folder.
 * The worker does not download. Every speech size and the neural voice are pinned by revision and
 * SHA-256 in `voice-pins.cjs`; the downloader enforces the pin and a repair removes only a bad file.
 */
const fs = require("fs");
const path = require("path");
const pins = require("./voice-pins.cjs");
const pinResolver = require("./pin-resolver.cjs");
const { clipWords, githubRelease } = require("./vendor-sources.cjs");
const localSources = require("./local-sources.cjs");
const thresholds = require("./setup-thresholds.cjs");

const STT_REPOS = {
  tiny: "Systran/faster-whisper-tiny",
  base: "Systran/faster-whisper-base",
  small: "Systran/faster-whisper-small",
  medium: "Systran/faster-whisper-medium",
  "large-v3": "Systran/faster-whisper-large-v3",
  // The turbo size, named `large-v3-turbo` by the speech engine. Close to large-v3 in size of vocabulary with far less decoding work.
  "large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
};

/**
 * Where a size is fetched from if its first repository stops answering. The turbo repository was renamed
 * from `mobiuslabsgmbh` to `dropbox-dash` (Hugging Face redirects the old name today, checked 2026-11-09), so the
 * new name is the second source: the same files, used only when the first fails.
 */
const STT_FALLBACK_REPOS = {
  "large-v3-turbo": ["dropbox-dash/faster-whisper-large-v3-turbo"],
};

/** FRIDAY Voice Live, her voice while it is being made (kernel/tts_pocket.py); its folder is `<root>/models/friday-live-voice`. */
const LIVE_VOICE_REPO = "btxev3/pocket-tts-onnx";

/** The neural voice repository; its folder is `<root>/models/supertonic-3`. */
const TTS_REPO = "Supertone/supertonic-3";

/**
 * The publisher's own archive of the same model (a one-commit duplicate on Hugging Face, linked from the voice
 * code repository): the second source for the neural voice. Same files, same SHA-256 (`voice-pins.cjs` MIRROR_REPOS).
 */
const TTS_ARCHIVE_REPO = "supertone-oss-archive/supertonic-3";

/** FRIDAY's Hindi ear: the Hindi int8 ONNX, in `<root>/models/hindi-ear` (see kernel/hindi_ear.py). */
const HINDI_EAR_REPO = "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx";

/** The optional Hinglish ear (Roman letters, faster-whisper CT2) in `<root>/models/hinglish-ear` (see kernel/whisper_ears.py). */
const HINGLISH_EAR_REPO = "MSpider3/whisper-hindi2hinglish-swift-ct2";

/** The optional Hindi fallback (CT2) in `<root>/models/hindi-fallback-ear`. */
const HINDI_FALLBACK_REPO = "collabora/faster-whisper-small-hindi";

/** The optional Hindi punctuation model in `<root>/models/hindi-punct` (see kernel/hindi_punct.py). */
const HINDI_PUNCT_REPO = "1-800-BAD-CODE/punct_cap_seg_47_language";

/** The optional light Hindi voice in `<root>/models/hindi-light-tts`. */
const HINDI_LIGHT_REPO = "sulabhkatiyar/indic-tiny-tts-hindi";

/** The streaming denoiser (FRIDAY Denoise) in `<root>/models/denoise-dpdfnet`; setup fetches it on the balanced and quality profiles, and it is used only when the listening plan or `ears.denoise` names it. */
const DENOISE_REPO = "Ceva-IP/DPDFNet";

/** The tiny streaming denoiser (FRIDAY Denoise Lite) in `<root>/models/denoise-gtcrn`; setup fetches it on every profile, and it is used only when the listening plan or `ears.denoise` names it. */
const GTCRN_REPO = "TigreGotico/audiosronnx-gtcrn";

/** The speaker model of the owner check in `<root>/models/speaker-wespeaker` (the folder keeps its name from the file before). */
const SPEAKER_REPO = "Wespeaker/wespeaker-ecapa-tdnn512-LM";

/** The optional Hindi large-v3 fine-tune (a candidate, never a default) in `<root>/models/hindi-vaani-ear`. */
const HINDI_VAANI_REPO = "bjollans/whisper-large-v3-vaani-hindi-ct2";

/**
 * The optional Hinglish mixed-script ear (a large-v3 fine-tune, int8; a candidate, never a default, on demand only) in `<root>/models/hinglish-ear-trelis`. The model folder
 * is its `int8/` subfolder; it writes Hindi in Devanagari and English words in Latin letters, unlike `hinglish-ear`
 * (Roman letters only), which stays as it is.
 */
const HINGLISH_TRELIS_REPO = "nikh360pro/capsbro-hinglish-ct2";

/**
 * The optional streaming ear (FRIDAY Ear Live, ONNX int8, a candidate, never a default) in
 * `<root>/models/stream-ear-nemotron`. Setup and prefetch fetch it only when this PC's voice plan says so
 * (`streamEarDecision`: not the lite profile, not a low-end processor, its RAM inside the speech budget, the disk with
 * headroom, and never on a metered line, on battery or under heavy load); an installed verified copy is reused. The
 * Models page and the Install Manager fetch it on demand on any PC. FRIDAY's own onnxruntime loop
 * (kernel/transducer_loop.py) runs it.
 */
const STREAM_EAR_REPO = "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8";

/**
 * The three optional final-pass ears (candidates, never defaults, on demand only; setup never fetches them) in
 * `<root>/models/<catalogId>`. FRIDAY Ear English (`parakeet-ear`, int8 ONNX, English) is run by `kernel/nemo_ear.py`;
 * FRIDAY Ear Swift (`shruti-ear`, ONNX, Hindi, Hinglish and Indian English; the model folder is its pinned `hi/onnx`
 * or `hi/onnx-int8` subfolder) by `kernel/shruti_ear.py`; FRIDAY Ear Quick (`moonshine-ear`, int8 ONNX, English) by
 * `kernel/ear_quick.py`. The Quick vocabulary is a second repository, so it is a second row (`moonshine-ear-vocab`)
 * that the Quick ear reads beside its graphs. Each falls back to the ear that works today when it is absent.
 */
const ENGLISH_EAR_REPO = "istupakov/parakeet-tdt-0.6b-v2-onnx";
const SWIFT_EAR_REPO = "udgamlabs/Shruti-ONNX";
const QUICK_EAR_REPO = "moonshine-ai/moonshine";
const QUICK_VOCAB_REPO = "moonshine-ai/moonshine-tiny";
/** The catalog id of the streaming ear (FRIDAY Ears' own streaming recogniser). */
const STREAM_EAR_ID = "stream-ear-nemotron";

/** What FRIDAY listens with while the streaming ear is absent: the ears it already has, turn by turn. */
const STREAM_EAR_FALLBACK = "the turn-by-turn ears (the speech model and the Hindi ear)";

/**
 * The language and sound models a fresh setup plans besides the essentials and the Hindi ear (`budgetFor` decides which
 * ones this PC gets, `voiceInstallPlan` the disk): each one is optional, so a failed fetch is a note that names what
 * stays in use, and the Doctor shows an absent one as missing but not required. Script policy stays as it is:
 *   · hinglish-ear writes Roman letters and is used only for the explicit Hindi-in-Roman mode (`hi-Latn`) today, never
 *     for Devanagari Hindi or English; it is small (78 MB) and goes on every profile, the lite one too;
 *   · hindi-fallback-ear is the Hindi Whisper copy kernel/whisper_ears.py falls back to when the Hindi ear is absent;
 *   · hindi-light-tts is the light Hindi voice (a second speaker, never the default);
 *   · denoise-gtcrn (FRIDAY Denoise Lite, 0.5 MB, MIT) goes on every profile: it is the one clean-up copy a light PC can run,
 *     the listening plan picks it for a loud room, and the batch reader and the streaming ear read it when `ears.denoise` names it;
 *   · denoise-dpdfnet (FRIDAY Denoise, 10 MB) goes on the balanced and quality profiles (a strong PC picks it first); the
 *     lite profile leaves it on demand;
 *   · speaker-wespeaker (FRIDAY Speaker, 25 MB) is the speaker model kernel/ear_scene.py and the owner check (kernel/voice_enroll.py) read;
 */
const OPTIONAL_PLAN_FALLBACKS = {
  "friday-live-voice": "FRIDAY Voice (Supertonic)",
  "hinglish-ear": "the Hindi ear and the speech model of today (Roman Hinglish is read by them)",
  "hindi-fallback-ear": "the Hindi ear and the speech model of today",
  "hindi-light-tts": "FRIDAY Voice (Supertonic) in Hindi",
  "denoise-gtcrn": "FRIDAY Denoise when it is installed, else the browser's own noise filter",
  "denoise-dpdfnet":
    "FRIDAY Denoise Lite, else the browser's own noise filter, until it is installed",
  "speaker-wespeaker": "the basic owner check (weaker, no download) until it is installed",
  "faster-whisper-large-v3-turbo": "the live speech model of this PC (small) for the final pass",
  "parakeet-ear": "the speech model of today for English",
  "hinglish-ear-pro": "the Hinglish ear (Swift) and the speech model of today",
  "hinglish-ear-trelis": "the Hindi Whisper backup and the speech model of today",
  "hindi-vaani-ear": "the Hindi ear and the Hindi Whisper backup of today",
};

/** The lighter ear of the same job, planned in place of a best ear that cannot be fetched on this PC (voiceInstallPlan). */
const OPTIONAL_JOB_STAND_INS = { "hinglish-ear-pro": "hinglish-ear" };

/**
 * Catalog ids a setup plan carries that stay optional: a failed fetch is a NOTE that names the fallback, never a FAIL,
 * and the Doctor shows the absent model as missing but not required: the streaming ear (off by default) and the models of OPTIONAL_PLAN_FALLBACKS.
 */
function isPlanOptional(catalogId) {
  return catalogId === STREAM_EAR_ID || Object.hasOwn(OPTIONAL_PLAN_FALLBACKS, String(catalogId));
}

/** The fallback named for an optional plan model, or "". */
function planFallback(catalogId) {
  if (catalogId === STREAM_EAR_ID) return STREAM_EAR_FALLBACK;
  return Object.hasOwn(OPTIONAL_PLAN_FALLBACKS, String(catalogId))
    ? OPTIONAL_PLAN_FALLBACKS[catalogId]
    : "";
}

/**
 * The optional ears that live in `<root>/models/<catalogId>`. Each is installed only when every pinned file is on
 * disk, and each gets one Doctor pin row. The Hindi ear is run by onnx-asr; the other two are faster-whisper folders.
 */
const EAR_MODELS = [
  {
    catalogId: "hindi-ear",
    repo: HINDI_EAR_REPO,
    rowId: "hindi-ear-pin",
    label: "FRIDAY Ear Hindi",
  },
  {
    catalogId: "hinglish-ear",
    repo: HINGLISH_EAR_REPO,
    rowId: "hinglish-ear-pin",
    label: "FRIDAY Ear Hinglish",
  },
  {
    catalogId: "hindi-fallback-ear",
    repo: HINDI_FALLBACK_REPO,
    rowId: "hindi-fallback-ear-pin",
    label: "FRIDAY Ear Hindi Backup",
  },
];

/**
 * The two optional ONNX models that are not ears: the Hindi punctuation model (text, run on the Hindi ear's output)
 * and the light Hindi voice (a speaker, never the default). Kept apart from EAR_MODELS, which lists the speech
 * recognisers. Same rules: installed only when every pinned file is on disk, one Doctor pin row each.
 */
const EXTRA_MODELS = [
  {
    catalogId: "hindi-punct",
    repo: HINDI_PUNCT_REPO,
    rowId: "hindi-punct-pin",
    label: "FRIDAY Punctuate Hindi",
    kind: "stt",
  },
  {
    catalogId: "friday-live-voice",
    repo: LIVE_VOICE_REPO,
    rowId: "friday-live-voice-pin",
    label: "FRIDAY Voice Live",
    kind: "tts",
  },
  {
    catalogId: "hindi-light-tts",
    repo: HINDI_LIGHT_REPO,
    rowId: "hindi-light-tts-pin",
    label: "FRIDAY Voice Lite",
    kind: "tts",
  },
  // The clean-up pins below (`denoise-dpdfnet` on the balanced and quality profiles, `denoise-gtcrn` on every profile) are planned by
  // setup and run by kernel/denoise_onnx.py when the listening plan names them; each has a self-test (`voice-pins.cjs` SELF_TESTS). Pins of other kinds that follow keep the
  // registry (`voice-engine-registry.ts`) at "not usable" until a wrapper lands.
  {
    catalogId: "denoise-dpdfnet",
    repo: DENOISE_REPO,
    rowId: "denoise-dpdfnet-pin",
    label: "FRIDAY Denoise",
    kind: "voice",
  },
  {
    catalogId: "denoise-gtcrn",
    repo: GTCRN_REPO,
    rowId: "denoise-gtcrn-pin",
    label: "FRIDAY Denoise Lite",
    kind: "voice",
  },
  {
    catalogId: "speaker-wespeaker",
    repo: SPEAKER_REPO,
    rowId: "speaker-wespeaker-pin",
    label: "FRIDAY Speaker",
    kind: "voice",
  },
  {
    catalogId: "hindi-vaani-ear",
    repo: HINDI_VAANI_REPO,
    rowId: "hindi-vaani-ear-pin",
    label: "FRIDAY Ear Hindi Large (candidate)",
    kind: "stt",
  },
  {
    catalogId: "stream-ear-nemotron",
    repo: STREAM_EAR_REPO,
    rowId: "stream-ear-nemotron-pin",
    label: "FRIDAY Ear Live (candidate)",
    kind: "stt",
  },
  {
    catalogId: "hinglish-ear-trelis",
    repo: HINGLISH_TRELIS_REPO,
    rowId: "hinglish-ear-trelis-pin",
    label: "FRIDAY Ear Hinglish Large (candidate)",
    kind: "stt",
  },
  {
    catalogId: "parakeet-ear",
    repo: ENGLISH_EAR_REPO,
    rowId: "parakeet-ear-pin",
    label: "FRIDAY Ear English",
    kind: "stt",
  },
  {
    catalogId: "shruti-ear",
    repo: SWIFT_EAR_REPO,
    rowId: "shruti-ear-pin",
    label: "FRIDAY Ear Swift",
    kind: "stt",
  },
  {
    catalogId: "moonshine-ear",
    repo: QUICK_EAR_REPO,
    rowId: "moonshine-ear-pin",
    label: "FRIDAY Ear Quick",
    kind: "stt",
  },
  {
    catalogId: "moonshine-ear-vocab",
    repo: QUICK_VOCAB_REPO,
    rowId: "moonshine-ear-vocab-pin",
    label: "FRIDAY Ear Quick Vocabulary",
    kind: "stt",
  },
];

/**
 * FRIDAY Ear Hinglish Pro (`hinglish-ear-pro`): Oriserve's BF16 checkpoint (`repo`) is a 1.6 GB source, not a runnable
 * folder, so FRIDAY never fetches it. The folder that runs (`<root>/models/hinglish-ear-pro`) is a community
 * CTranslate2 int8 conversion of it, pinned in voice-pins.cjs and downloaded from its own upstream on Hugging Face
 * (`communityEarPlan`). This ear is NOT in EXTRA_MODELS (every row there is a pinned repository installed as it is):
 * its registry row has `repo: null`, so nothing that fetches by `repo` can reach the source checkpoint.
 * `needs` is what faster-whisper opens; `kernel/stt.py` HINGLISH_PRO routes it for Roman Hinglish turns.
 */
const HINGLISH_PRO_REPO = "Oriserve/Whisper-Hindi2Hinglish-Apex";
const DERIVED_EARS = [
  {
    catalogId: "hinglish-ear-pro",
    fridayId: "friday-ear-hinglish-pro",
    repo: HINGLISH_PRO_REPO,
    rowId: "hinglish-ear-pro-pin",
    label: "FRIDAY Ear Hinglish Pro",
    kind: "stt",
    needs: [
      "model.bin",
      "config.json",
      "tokenizer.json",
      "vocabulary.json",
      "preprocessor_config.json",
    ],
    fallback: "the Hinglish ear and the speech model of today",
    // The community CTranslate2 int8 conversion of the same checkpoint, pinned in voice-pins.cjs. Its quality is unmeasured.
    community: "abhayhadez/anchor-hinglish-apex-ct2",
  },
];
/** What a download from the community conversion is called in a status line and in the served-from note. */
const COMMUNITY_LABEL = "community conversion, unmeasured";

/** True when every file the pin lists is in the ear's folder. */
function earOnDisk(root, ear, exists, sizeOf) {
  const dir = path.join(root, "models", ear.catalogId);
  const pin = pins.pinForRepo(ear.repo);
  return (
    Boolean(pin) &&
    Object.keys(pin.files).every((name) => exists(path.join(dir, name))) &&
    pinFitsSizes(dir, pin, sizeOf)
  );
}

/** Size of a file in bytes, or -1 when it cannot be read: the reader a real run hands to the size-aware checks. */
function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return -1;
  }
}

/**
 * Size-aware "already there": false only when a file of the pin that IS on disk has another size than the pin lists (a
 * cut-off download). Never hashes: the SHA-256 audit stays in Verify and in the model download. True without a reader
 * (`sizeOf`), without a pin, for a file the pin lists with no usable size (0, missing, not a whole number), for a file
 * that is absent (the existence rule of the caller judges that) and for a folder whose `.friday-pin.json` certifies
 * this pin's revision (it is written only after the size and SHA-256 checks passed).
 */
function pinFitsSizes(dir, pin, sizeOf) {
  if (typeof sizeOf !== "function" || !pin || typeof pin.files !== "object" || !pin.files)
    return true;
  const marker = pins.readMarker(dir);
  if (marker && marker.revision === (pin.canonicalRevision || pin.revision)) return true;
  for (const [name, row] of Object.entries(pin.files)) {
    if (!Number.isSafeInteger(row?.bytes) || row.bytes <= 0) continue;
    const size = sizeOf(path.join(dir, ...name.split("/")));
    if (Number.isSafeInteger(size) && size >= 0 && size !== row.bytes) return false;
  }
  return true;
}

const STT_FILES = ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"];

/**
 * The single-file helpers (Smart Turn, Silero VAD, the wake embedding). FRIDAY writes down only WHICH file it wants
 * (`spec`: repository and file name); the commit, the size and the SHA-256 are asked from the official source at run
 * time (`pin-resolver.cjs`): the Hugging Face tree lists the commit `main` points at and the file's `lfs.oid`, and the
 * bytes are fetched at `/resolve/<commit>/<file>`, never from a branch. A source that carries `resolveId` is settled
 * by `model-download.cjs` before a byte moves (`installResolvedHelper`); a source that carries `sha256From` is another
 * road to the same file (ModelScope, a release tag) and inherits that official digest, or is left out when there is none.
 * `sizeHint` is for planning and disk checks only, never integrity. Both helpers are `optional`: FRIDAY listens and
 * ends a turn without them (`fallback`).
 */
const SMART_TURN_SIZE_HINT = 8_679_182;
const SILERO_SIZE_HINT = 2_327_524;
const WAKE_EMBED_FILE = "wake-embed.onnx";
const WAKE_EMBED_SIZE_HINT = 1_326_578;

/** The `knownGood` pin of a data row (config/tool-sources), or null when the row or the data folder cannot be read. */
function dataKnownGood(id) {
  try {
    return require("./vendor-sources.cjs").loadToolSources().rows?.[id]?.knownGood ?? null;
  } catch {
    return null;
  }
}

/** What each helper asks the resolver for. The wake head's embedding stays on the 0.5 line its kernel code was written for. */
const HELPER_SPECS = {
  "smart-turn": {
    id: "voice:smart-turn",
    compare: "commit",
    sources: [
      { kind: "hf-file", repo: "pipecat-ai/smart-turn-v3", file: "smart-turn-v3.2-cpu.onnx" },
    ],
  },
  "silero-vad": {
    id: "voice:silero-vad",
    compare: "commit",
    sources: [{ kind: "hf-file", repo: "istupakov/silero-vad-onnx", file: "silero_vad.onnx" }],
  },
  "wake-embed": {
    id: "voice:wake-embed",
    compare: "semver",
    // The v0.5.1 release file carries no published digest and no other official home holds the bytes (the Hugging Face
    // repository of the author lists no model files; the git tree holds LFS pointers), so its SHA-256 and size were read
    // from the immutable release address and are kept as DATA (`knownGood` of the row "voice:wake-embed" in
    // config/tool-sources): a release with no digest is held to them, never to a first-seen hash, and the pin table holds
    // no typed digest. The resolver checks the pin again (https, allow-listed host, a commit or tag in the address).
    // Optional: the bundled scorer stands in.
    get knownGood() {
      return dataKnownGood("voice:wake-embed");
    },
    sources: [
      {
        kind: "github-releases",
        repo: "dscripka/openWakeWord",
        tagPattern: "^v0\\.5\\.",
        asset: "^embedding_model\\.onnx$",
      },
    ],
  },
};

const PINNED = [
  {
    id: "smart-turn",
    file: "smart-turn-v3.2-cpu.onnx",
    sizeHint: SMART_TURN_SIZE_HINT,
    bytes: SMART_TURN_SIZE_HINT,
    dir: ["models", "smart-turn"],
    license: "BSD-2-Clause",
    firewallClass: "local",
    optional: true,
    fallback: "the pause timer alone (Smart Turn can only lengthen a pause)",
    sources: [
      {
        kind: "url",
        // pipecat-ai/smart-turn-v3 (BSD-2-Clause): the url below only names the file; the bytes come from the commit the resolver found.
        url: "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
        resolveId: "smart-turn",
        label: "Hugging Face (pipecat-ai, newest commit)",
      },
      {
        // The same file on ModelScope; `Revision=master` moves, so it is used only with the official digest of the resolved file.
        kind: "url",
        url: "https://modelscope.cn/api/v1/models/pipecat-ai/smart-turn-v3/repo?Revision=master&FilePath=smart-turn-v3.2-cpu.onnx",
        sha256From: "smart-turn",
        label: "ModelScope (same SHA-256)",
      },
    ],
  },
  {
    id: "silero-vad",
    file: "silero_vad.onnx",
    sizeHint: SILERO_SIZE_HINT,
    bytes: SILERO_SIZE_HINT,
    dir: ["models", "silero-vad"],
    license: "MIT",
    firewallClass: "local",
    optional: true,
    fallback: "the energy VAD",
    sources: [
      {
        kind: "url",
        // istupakov/silero-vad-onnx (MIT); the same bytes as snakers4/silero-vad.
        url: "https://huggingface.co/istupakov/silero-vad-onnx/resolve/main/silero_vad.onnx",
        resolveId: "silero-vad",
        label: "Hugging Face (istupakov, newest commit)",
      },
      {
        kind: "url",
        // Secondary only: the upstream release file at the newest release tag, read when the download runs (no tag is typed
        // here). It is checked against the official digest of the resolved file, so a different file is refused.
        url: "https://raw.githubusercontent.com/snakers4/silero-vad/{tag}/src/silero_vad/data/silero_vad.onnx",
        tagFrom: "snakers4/silero-vad",
        sha256From: "silero-vad",
        label: "GitHub snakers4/silero-vad newest release (secondary)",
      },
    ],
  },
  {
    id: "wake-embed",
    file: WAKE_EMBED_FILE,
    sizeHint: WAKE_EMBED_SIZE_HINT,
    bytes: WAKE_EMBED_SIZE_HINT,
    dir: ["models", "wake"],
    license: "Apache-2.0",
    firewallClass: "local",
    optional: true,
    fallback: "the bundled wake scorer",
    sources: [
      {
        kind: "url",
        // The speech embedding model of the wake head, a release asset; `fileName` is the name FRIDAY's wake engine
        // opens it by (`kernel/wake_word.py` EMBED_MODEL_NAME), not the release's own.
        url: "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/embedding_model.onnx",
        fileName: WAKE_EMBED_FILE,
        resolveId: "wake-embed",
        label: "GitHub release (openWakeWord 0.5 line)",
      },
    ],
  },
].map((row) => ({ ...row, url: row.sources[0].url, spec: HELPER_SPECS[row.id] }));

/** Models-page label of each single-file helper. */
const HELPER_LABELS = {
  "silero-vad": "FRIDAY Listen Gate",
  "smart-turn": "FRIDAY Turn",
  "wake-embed": "Wake word embedding",
};

/**
 * Internal catalog metadata on every registered voice model (`modelRegistry`, `manifestOf`, the installer catalog):
 * `license` is the pinned source's licence id and `firewallClass` says where the weights run. "local" means the model
 * runs inside the kernel on this PC, so microphone audio never leaves it. The manifest test fails on an empty value.
 */
const FIREWALL_CLASSES = ["local"];

/**
 * What the Smart Turn helper must do before the Doctor may call it loaded: the same onnx-signature self-test the other
 * optional pins use (`kernel/voice_pin_selftest.py`). Read from the pinned file with onnxruntime 1.29 on 2026-11-26: one
 * float input `input_features` [B, 80, 800] (eight seconds of 80 mel bins) and one output `logits` [B, 1].
 */
const SMART_TURN_SELF_TEST = {
  kind: "onnx-signature",
  file: "smart-turn-v3.2-cpu.onnx",
  inputs: [{ name: "input_features", shape: ["B", 80, 800], type: "float32", run: [1, 80, 800] }],
  outputs: [{ name: "logits", shape: ["B", 1] }],
};

/** True for a helper FRIDAY can run without (its `fallback` engine takes over); a failed fetch is then a note, not a failure. */
function isOptionalHelper(id) {
  return PINNED.some((row) => row.id === String(id || "") && row.optional === true);
}

function helperFallback(id) {
  return PINNED.find((row) => row.id === String(id || ""))?.fallback || "";
}

/**
 * The opt-in mirror (`config/download-hosts.json` `optInHosts`). It is only another road to the same bytes: the file
 * is checked against the same SHA-256 and size, so a wrong mirror is refused and the next source is tried. The
 * downloader refuses the host unless `FRIDAY_HF_MIRROR=1`, so it is added to a plan only when the owner allows it.
 */
const HF_MIRROR_HOST = "hf-mirror.com";
const HF_RESOLVE = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/([0-9a-f]{40})\/(.+)$/;

/**
 * `sources` plus, last, the mirror copy of every immutable Hugging Face url (a commit in the path, never a branch)
 * when `env.FRIDAY_HF_MIRROR` is "1". Any other source, and every source without the switch, is returned as it was.
 */
function withOptInMirrors(sources, env) {
  const list = Array.isArray(sources) ? sources : [];
  if (String(env?.FRIDAY_HF_MIRROR || "") !== "1") return list;
  const mirrors = [];
  for (const source of list) {
    const found = source?.kind === "url" ? HF_RESOLVE.exec(String(source.url || "")) : null;
    if (!found) continue;
    mirrors.push({
      ...source,
      url: `https://${HF_MIRROR_HOST}/${found[1]}/resolve/${found[2]}/${found[3]}`,
      label: `${HF_MIRROR_HOST} (opt-in mirror, same SHA-256)`,
    });
  }
  return [...list, ...mirrors];
}

/** A model copied from a build this PC made (a `friday-bundle.json` folder), tried before the official source. */
const LOCAL_LABEL = localSources.LOCAL_LABEL;
const OFFICIAL_LABEL = "official source";
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SOURCE_NOTE = ".source.json";

/** The derived ear of a catalog id, or undefined. */
function derivedEar(catalogId) {
  return DERIVED_EARS.find((row) => row.catalogId === catalogId);
}

/**
 * The community plan of a derived ear (decision E-5), or null: the pinned files of its community conversion as one
 * single-part download each, from the pinned commit (never a branch). Every file is held to the pinned SHA-256 and
 * size, then the folder is certified. `repo` stays the ear's own repository name because the kernel reads that name
 * from the folder marker; the files are the community pin's.
 */
function communityEarPlan(catalogId, deps = {}) {
  const ear = derivedEar(catalogId);
  if (!ear?.community) return null;
  const pin = (deps.communityPinForRepo || pins.communityPinForRepo)(ear.community);
  if (!pin?.files || !/^[0-9a-f]{40}$/.test(String(pin.revision || ""))) return null;
  if (!ear.needs.every((name) => Object.prototype.hasOwnProperty.call(pin.files, name)))
    return null;
  const files = ear.needs.map((name) => {
    const row = pin.files[name];
    const url = `https://huggingface.co/${ear.community}/resolve/${pin.revision}/${name}`;
    return {
      name,
      file: name,
      sha256: row.sha256,
      bytes: row.bytes,
      parts: [{ file: name, url, bytes: row.bytes }],
    };
  });
  const bytes = files.reduce((total, file) => total + file.bytes, 0);
  return {
    catalogId,
    repo: ear.repo,
    communityRepo: ear.community,
    revision: pin.revision,
    bytes,
    files,
  };
}

/** A pin-shaped record of the community folder: what the audit and the folder marker read for that road. */
function communityEarPin(catalogId, deps = {}) {
  const plan = communityEarPlan(catalogId, deps);
  if (!plan) return null;
  const source = (deps.communityPinForRepo || pins.communityPinForRepo)(plan.communityRepo);
  return {
    revision: plan.revision,
    license: source?.license || "",
    files: Object.fromEntries(
      plan.files.map((file) => [file.name, { sha256: file.sha256, bytes: file.bytes }]),
    ),
  };
}

/**
 * The ordered download sources of a derived ear: its community conversion from Hugging Face, one source. None when the
 * ear has no community pin; the 1.6 GB source checkpoint is never a road.
 */
function derivedEarSources(catalogId, deps = {}) {
  const plan = communityEarPlan(catalogId, deps);
  if (!plan) return [];
  return [
    {
      kind: "community-conversion",
      repo: plan.repo,
      label: COMMUNITY_LABEL,
      derived: true,
      catalogId,
      plan,
    },
  ];
}

/** True when every file of the derived ear's community plan is in its folder (a cheap look; the audit checks sizes and hashes). */
function derivedOnDisk(root, ear, exists, deps = {}) {
  const dir = path.join(root, "models", ear.catalogId);
  const plan = communityEarPlan(ear.catalogId, deps);
  return Boolean(plan) && plan.files.every((file) => exists(path.join(dir, file.name)));
}

/**
 * The install state of a derived ear, for the Install Manager and the Doctor: `installed` (every file on disk),
 * `community` (not on disk; the community conversion is the only source) or `unavailable` (no community pin: nothing
 * is fetched, and the text says so instead of reaching for the source checkpoint).
 */
function derivedEarState(root, catalogId, deps = {}) {
  const ear = derivedEar(catalogId);
  if (!ear) return null;
  const plan = communityEarPlan(catalogId, deps);
  if (!plan)
    return {
      catalogId,
      state: "unavailable",
      plan: null,
      sources: [],
      text: "no pinned conversion is known for it",
    };
  const installed = Boolean(root) && derivedOnDisk(root, ear, deps.exists || (() => false), deps);
  return {
    catalogId,
    state: installed ? "installed" : "community",
    plan,
    sources: installed ? [] : derivedEarSources(catalogId, deps),
    text: installed
      ? "installed from the community conversion"
      : "installs from the community conversion only; the 1.6 GB source checkpoint is never fetched",
  };
}

/**
 * The local-bundle source of one pinned repository, or null. It exists only when `deps.localBundles` (from
 * `local-sources.discoverLocalBundles`) holds a bundle that serves `deps.modelId` with exactly the pinned files
 * (`planLocalModel`: the config pin wins, so a bundle hash that differs means no source).
 */
function localBundleSource(repo, deps = {}) {
  if (!Array.isArray(deps.localBundles) || !deps.localBundles.length || !deps.modelId) return null;
  const pin = (deps.pinForRepo || pins.pinForRepo)(repo);
  if (!pin?.files) return null;
  const local = localSources.planLocalModel({
    bundles: deps.localBundles,
    installRoot: deps.installRoot,
    modelId: deps.modelId,
    pinFiles: Object.entries(pin.files).map(([name, row]) => ({
      path: name,
      bytes: row.bytes,
      sha256: row.sha256,
    })),
    // The copy holds every file to the pinned SHA-256 while it streams (model-download), so no multi-GB hash blocks here.
    deep: deps.localDeep === true,
    ...(deps.localFs ? { fs: deps.localFs } : {}),
  });
  return local ? { kind: "local-bundle", repo, label: LOCAL_LABEL, plan: local } : null;
}

/**
 * `sources` with, before every pinned Hugging Face repository a build on this PC holds in full, the local-bundle source.
 * Any other source, and a repository no build holds, is returned as it was, in the same order. The source checkpoint
 * of a derived ear is never a road.
 */
function withLocalBundle(sources, deps = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const out = [];
  for (const source of list) {
    if (source?.kind === "hf-repo" && DERIVED_EARS.some((ear) => ear.repo === source.repo))
      continue;
    if (
      source?.kind === "hf-repo" &&
      source.repo &&
      !list.some((s) => s?.kind === "local-bundle" && s.repo === source.repo)
    ) {
      const local = localBundleSource(source.repo, deps);
      if (local) out.push(local);
    }
    out.push(source);
  }
  return out;
}

/**
 * `sources` with, last, the ModelScope copy (`modelscopeSource`) of every pinned Hugging Face repository it holds, once
 * per repository and never when the list already carries that url-set. The copy is checked against the same pinned
 * SHA-256 and size, so it is only another road to the same bytes. Any other source and any other repository is
 * returned as it was.
 */
function withModelscopeRoad(sources) {
  const list = Array.isArray(sources) ? sources : [];
  const mirrors = [];
  for (const source of list) {
    if (source?.kind !== "hf-repo" || !source.repo) continue;
    if (list.some((s) => s?.kind === "url-set" && s.repo === source.repo)) continue;
    if (mirrors.some((s) => s.repo === source.repo)) continue;
    const held = modelscopeSource(source.repo);
    if (held) mirrors.push(held);
  }
  return mirrors.length ? [...list, ...mirrors] : list;
}

/** The file that says which source served a model folder (`<folder>.source.json`, beside the folder, so the pin never sees it). */
function sourceNotePath(dir) {
  return `${dir}${SOURCE_NOTE}`;
}

/** "local build", "official source" or the community label for the pinned revision on disk; "" when unknown (an older install, another revision). */
function servedSource(dir, pin, deps = {}) {
  try {
    const note = JSON.parse(fs.readFileSync(sourceNotePath(dir), "utf8"));
    // The community label counts only for a folder served at a community pin's revision, never for another pin.
    const community =
      note?.source === COMMUNITY_LABEL &&
      Boolean(pin) &&
      DERIVED_EARS.some((ear) => communityEarPin(ear.catalogId, deps)?.revision === pin.revision);
    const known = community || note?.source === OFFICIAL_LABEL || note?.source === LOCAL_LABEL;
    return known && (!pin || note.pinRevision === pin.revision) ? note.source : "";
  } catch {
    return "";
  }
}

/** ", installed from <source>" for a Doctor detail, or "" when the source is not known. */
function servedNote(dir, pin) {
  const source = servedSource(dir, pin);
  return source ? `; installed from ${source}` : "";
}

/**
 * One line for a failed helper download: every source that was tried and why it failed, so a moved file on the first
 * source and a second failure are both visible. `result` is what `model-download.cjs` `downloadModel` returned.
 */
function pinnedFailureLine(id, result = {}) {
  const attempts = Array.isArray(result?.attempts) ? result.attempts : [];
  const tried = attempts.map((a) => `${a.source}: ${a.error}`).join("; ");
  const why = tried || String(result?.error || "no source answered");
  const tail = isOptionalHelper(id)
    ? `; optional, ${helperFallback(id) || "a built-in engine"} stays in use`
    : isPlanOptional(id)
      ? `; optional, setup goes on and ${planFallback(id)} stay in use`
      : "";
  return `${id} did not download (${why})${tail}`;
}

function sttSize(model) {
  return STT_REPOS[model] ? model : "base";
}

function sttPlan(model, root) {
  const size = sttSize(model);
  const base = root || "";
  const dir = path.join(base, "cache", "stt", size);
  return {
    id: `stt-${size}`,
    size,
    repo: STT_REPOS[size],
    dir,
    files: STT_FILES,
    sha256: null,
    pin: pins.pinForRepo(STT_REPOS[size]),
    sources: [
      { kind: "hf-repo", repo: STT_REPOS[size], label: "Hugging Face" },
      ...(STT_FALLBACK_REPOS[size] || []).map((repo) => ({
        kind: "hf-repo",
        repo,
        label: "Hugging Face (renamed repository)",
      })),
    ],
  };
}

/**
 * A second road to the same pinned weights: ModelScope holds copies of the five Systran faster-whisper repositories under
 * the same names (tiny, base, small, medium, large-v3). All 21 pinned files were compared on 2026-11-28 against the
 * pins: the SHA-256 and byte count ModelScope lists for each equal the pin, and a download of three files was hashed
 * here and matched. The same day every file of Supertone/supertonic-3 (17)
 * and the turbo speech model (5, under its old publisher name) was downloaded from ModelScope and hashed: all equal the pin. The mirror is NOT part of `sttPlan().sources` (the first road stays Hugging Face, exactly as it
 * was); `sttSourcesWithMirror` is the one place that adds it, behind Hugging Face, and moves it first only when the
 * Doctor reach probe says Hugging Face is down. A file is accepted only when it matches the pinned SHA-256 and size,
 * so a wrong or moved mirror file is refused like any other source. `Revision=master` is a moving name on purpose:
 * the pin, not the name, decides.
 */
const MODELSCOPE_HOST = "modelscope.cn";
const MODELSCOPE_FAMILY = "modelscope";
const MODELSCOPE_LABEL = "ModelScope (same SHA-256)";
const HUGGING_FACE_HOST = "huggingface.co";
const MODELSCOPE_REPOS = new Set([
  ...["tiny", "base", "small", "medium", "large-v3"].map((size) => STT_REPOS[size]),
  "Supertone/supertonic-3",
  // The turbo pin is the renamed repository; ModelScope still holds it under the first publisher name.
  "dropbox-dash/faster-whisper-large-v3-turbo",
]);
/**
 * A pinned repository whose ModelScope copy has another name. Only the url is built from the mapped name: the files,
 * hashes and sizes are always the pin's own. The turbo plan's first repository is the old name itself, which is not
 * in `MODELSCOPE_REPOS`, so the speech plan keeps its two Hugging Face sources and only a source that carries the
 * renamed repository (the Install Manager's turbo row) gets this road. Silero VAD has no entry on purpose: the file
 * ModelScope holds has the pinned size and other bytes.
 */
const MODELSCOPE_REPO_MAP = {
  "dropbox-dash/faster-whisper-large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
};

/**
 * The ModelScope copy of a pinned repository as one source: `{ kind: "url-set", host, family, label, repo, files }`,
 * each file a `kind: "url"` source (`url`, `sha256`, `bytes`, `relPath`) taken from the pin. Null for a repository
 * ModelScope does not hold in a verified copy.
 */
function modelscopeSource(repo) {
  const pin = pins.pinForRepo(repo);
  if (!pin || !MODELSCOPE_REPOS.has(repo)) return null;
  return {
    kind: "url-set",
    host: MODELSCOPE_HOST,
    family: MODELSCOPE_FAMILY,
    label: MODELSCOPE_LABEL,
    repo,
    files: Object.entries(pin.files).map(([file, row]) => ({
      kind: "url",
      url: `https://${MODELSCOPE_HOST}/api/v1/models/${MODELSCOPE_REPO_MAP[repo] || repo}/repo?Revision=master&FilePath=${encodeURIComponent(file)}`,
      sha256: row.sha256,
      bytes: row.bytes,
      relPath: file,
      label: MODELSCOPE_LABEL,
    })),
  };
}

/**
 * The ordered sources of one speech size with the mirror: Hugging Face (`sttPlan().sources`) first, ModelScope behind it.
 * `reach` is the Doctor reach map (`{ "<host>": { state: "up" | "down" | "unchecked" } }`, scripts/doctor-probes.cjs):
 * a host reported down goes last and everything else keeps its order, nothing is dropped, an unchecked host counts as up.
 * A size with no verified mirror returns the plan's own sources.
 */
function sttSourcesWithMirror(model, reach = {}) {
  const own = sttPlan(model, "").sources;
  const mirror = modelscopeSource(STT_REPOS[sttSize(model)]);
  const list = mirror ? [...own, mirror] : own;
  const hostOf = (source) => source.host || HUGGING_FACE_HOST;
  const down = (source) => reach?.[hostOf(source)]?.state === "down";
  return [...list.filter((source) => !down(source)), ...list.filter(down)];
}

/**
 * Fetches a `url-set` source into `dir`: every file missing or of the wrong size, one by one through the downloader
 * (which checks the pinned SHA-256 and size), then the whole folder is hashed against the pin and the pin record is
 * written, so the folder is the pinned model like any other. A failure leaves the files that passed and returns
 * `{ ok: false, error }`; it never throws. `deps.downloadUrl`, `deps.sizeOf` and `deps.pinForRepo` stand in for the network, the disk and the pin table in a test.
 */
async function downloadMirrorSet(source, dir, deps = {}) {
  const pin = (deps.pinForRepo || pins.pinForRepo)(source?.repo);
  if (!pin || source?.kind !== "url-set" || !Array.isArray(source.files))
    return { ok: false, error: "not a known mirror set" };
  const fetchOne = deps.downloadUrl || require("./model-download.cjs").downloadUrl;
  const statSize = deps.sizeOf || ((file) => (fs.existsSync(file) ? fs.statSync(file).size : -1));
  try {
    for (const file of source.files) {
      const pinned = pin.files[file.relPath];
      if (!pinned || pinned.sha256 !== file.sha256 || pinned.bytes !== file.bytes)
        throw new Error(`${file.relPath} does not match the pin`);
      const dest = path.join(dir, file.relPath);
      if (statSize(dest) === file.bytes) continue;
      await fetchOne(file.url, dest, {
        sha256: file.sha256,
        needBytes: file.bytes,
        label: source.label,
        ...(deps.onEvent ? { onEvent: deps.onEvent } : {}),
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
    }
    const audit = await pins.auditDir(dir, pin, { hash: true });
    if (!audit.ok) {
      pins.removeBad(dir, audit);
      throw new Error(
        `checksum mismatch: ${[...audit.missing, ...audit.wrongSize, ...audit.wrongDigest].join(", ")}`,
      );
    }
    pins.writeMarker(dir, source.repo, pin);
    return { ok: true, via: "url-set", source: source.label, path: dir };
  } catch (error) {
    return { ok: false, source: source.label, error: String(error?.message || error) };
  }
}

function weightsReady(dir, exists, { pin, sizeOf } = {}) {
  const check = exists || (() => false);
  return (
    STT_FILES.filter((name) => name === "config.json" || name === "model.bin").every((name) =>
      check(path.join(dir, name)),
    ) && pinFitsSizes(dir, pin, sizeOf)
  );
}

/** Smallest to largest, the order a size is traded for another. */
const SIZE_ORDER = ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"];

/** Speech sizes whose weights are really on disk, smallest first. */
function installedSizes(root, exists) {
  const check = exists || (() => false);
  if (!root) return [];
  return SIZE_ORDER.filter((size) => weightsReady(path.join(root, "cache", "stt", size), check));
}

/**
 * The size to listen with right now when `wanted` is not on disk: the nearest installed size at or
 * below it first (it is never slower than what was asked for), then the nearest larger one.
 * Returns "" when nothing is installed, and `wanted` itself when it is.
 */
function nearestInstalled(wanted, installed) {
  const have = SIZE_ORDER.filter((size) => (installed || []).includes(size));
  if (!have.length) return "";
  if (have.includes(wanted)) return wanted;
  const at = SIZE_ORDER.indexOf(wanted);
  const below = have.filter((size) => SIZE_ORDER.indexOf(size) < at);
  if (below.length) return below[below.length - 1];
  return have[0];
}

/**
 * The record the resolver stored for a single-file helper (`readResolved`, no network), or null: the official size
 * and SHA-256 of the file FRIDAY last resolved. `sizeHint` is never an integrity value.
 */
function helperRecord(row, root) {
  try {
    const record = pinResolver.readResolved(row.spec.id, root ? { root } : {});
    return record && record.ok ? record : null;
  } catch {
    return null;
  }
}

/** A single-file helper (smart-turn, silero) is the resolved length, or no record lists a usable size. */
function helperFits(file, row, sizeOf, record = null) {
  const want = Number(record?.size);
  if (typeof sizeOf !== "function" || !Number.isSafeInteger(want) || want <= 0) return true;
  const size = sizeOf(file);
  return !(Number.isSafeInteger(size) && size >= 0) || size === want;
}

// ------------------------------------------------------------ resolved pins (D4: model choice in config, facts from the source)
const OFFLINE_NOTE = "version not re-checked (offline)";
const COMMIT_SHA = /^[0-9a-f]{40}$/;

/**
 * Engine-compat guard: every file name the engine opens must exist in the resolved commit with a size above zero.
 * `files` is `{ name: { bytes } }`. Returns `{ ok, lacks }`; `lacks` is the first expected name that is missing or empty.
 */
function engineCompat(expected, files) {
  for (const name of expected) {
    const row = files && Object.prototype.hasOwnProperty.call(files, name) ? files[name] : null;
    if (!row || !(Number(row.bytes) > 0)) return { ok: false, lacks: name };
  }
  return { ok: true, lacks: null };
}

const resolveOptions = (opts) => ({
  ...(opts.root !== undefined ? { root: opts.root } : {}),
  ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  ...(opts.offline !== undefined ? { offline: opts.offline } : {}),
  ...(opts.now ? { now: opts.now } : {}),
  ...(opts.env ? { env: opts.env } : {}),
  ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
  ...(opts.refresh !== undefined ? { refresh: opts.refresh } : {}),
  ...(opts.installed !== undefined ? { installed: opts.installed } : {}),
});

/** The official record of one single-file helper (commit URL, size, lfs.oid or first-seen digest). Never throws. */
async function resolveHelper(id, opts = {}) {
  const row = PINNED.find((item) => item.id === String(id || ""));
  if (!row) return { ok: false, reason: `unknown helper ${String(id).slice(0, 40)}` };
  try {
    return await (opts.resolver || pinResolver).resolve(row.spec, resolveOptions(opts));
  } finally {
    // The resolver may have written a fresh record: the pins' read memo forgets the old one at once.
    pins.refreshResolved();
  }
}

/** The newest release tag of a GitHub repo (`vX.Y.Z`), or null. `opts.latestTag(repo)` replaces the network in tests. */
async function newestReleaseTag(repo, opts = {}) {
  try {
    const tag =
      typeof opts.latestTag === "function"
        ? await opts.latestTag(repo)
        : (await githubRelease(repo, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}))?.tag;
    return /^v\d+\.\d+(?:\.\d+)?$/.test(String(tag || "")) ? String(tag) : null;
  } catch {
    return null;
  }
}

/**
 * Settle the sources of a single-file helper job. The source that names `resolveId` gets the resolver's record
 * (`record`; the downloader fetches the commit URL of it). A road that names `sha256From` (ModelScope, a release file)
 * inherits the official SHA-256 of that record; with no official digest it is left out, so a copy from another host
 * is never taken on trust. With `opts.mirror` (or `FRIDAY_HF_MIRROR=1`) the opt-in mirror road of each resolved file
 * is added last (`helperMirrorRoads`). Returns `{ sources, records }`.
 */
async function settleHelperSources(sources, opts = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const records = {};
  for (const source of list) {
    const id = source?.resolveId || source?.sha256From;
    if (id && !(id in records)) records[id] = await resolveHelper(id, opts);
  }
  const settled = [];
  for (const source of list) {
    if (source?.resolveId) {
      settled.push({ ...source, record: records[source.resolveId] });
    } else if (source?.sha256From) {
      const record = records[source.sha256From];
      // A road with `tagFrom` names its release tag as {tag}: the newest tag is read now, never typed. A tag that cannot
      // be read (or does not look like one) leaves the road out; the Hugging Face road is the primary one.
      let url = source.url;
      if (source.tagFrom) {
        const tag = await newestReleaseTag(source.tagFrom, opts);
        url = tag ? String(source.url).replace("{tag}", tag) : null;
      }
      if (
        url &&
        record?.ok &&
        record.digestSource === "official" &&
        SHA256_HEX.test(String(record.sha256))
      ) {
        const { sha256From: _from, tagFrom: _tag, ...rest } = source;
        settled.push({
          ...rest,
          url,
          sha256: record.sha256,
          ...(Number(record.size) > 0 ? { bytes: Number(record.size) } : {}),
        });
      }
    } else settled.push(source);
  }
  const mirrored =
    typeof opts.mirror === "boolean"
      ? opts.mirror
      : String(process.env.FRIDAY_HF_MIRROR || "") === "1";
  return { sources: mirrored ? [...settled, ...helperMirrorRoads(settled)] : settled, records };
}

/**
 * The opt-in mirror road of every settled helper source: the same file at the commit the resolver read, on the mirror
 * host (`HF_MIRROR_HOST`). It keeps the resolver id and carries a copy of the record with the mirror address, so the
 * downloader holds the bytes to the official digest and size exactly as for the official road. A record with no
 * official SHA-256, or an address that is not a Hugging Face file at a commit, gets no mirror.
 */
function helperMirrorRoads(settled) {
  const roads = [];
  for (const source of settled) {
    const record = source?.resolveId ? source.record : null;
    if (!record?.ok || !SHA256_HEX.test(String(record.sha256 || "")) || !(Number(record.size) > 0))
      continue;
    const found = HF_RESOLVE.exec(String(record.url || ""));
    if (!found) continue;
    const url = `https://${HF_MIRROR_HOST}/${found[1]}/resolve/${found[2]}/${found[3]}`;
    roads.push({
      ...source,
      url,
      record: { ...record, url },
      label: `${HF_MIRROR_HOST} (opt-in mirror, same SHA-256)`,
    });
  }
  return roads;
}

function oldRevisionOf(folder) {
  try {
    const marker = folder ? pins.readMarker(folder) : null;
    return marker && marker.revision ? String(marker.revision) : "";
  } catch {
    return "";
  }
}

/**
 * The pin of one pinned repository from the OFFICIAL source: `pinSpec(repo)` names the files, the resolver reads the
 * commit `main` points at and each file's size and lfs.oid, and the returned pin has the same shape the downloader
 * and the audit always read (`{ revision, files: { name: { sha256, bytes } } }`) with the resolved facts in it. Files
 * the source lists without a digest (small git files) carry `gitBlob` and are sealed after the fetch (`sealFirstSeen`).
 *
 * `state`: "resolved", "legacy" (no resolver contract: the pin as the caller knows it), "kept" (the engine-compat
 * guard failed or the source is unreachable, and an installed copy exists: keep it, `notice` says why), "unresolved"
 * (nothing installed and nothing known: `error`). Never throws. `opts`: `folder` (the installed folder), `root` (the
 * resolver's data root), `modelId`, `pinForRepo`, `pinSpec`, `resolver`, `fetchImpl`, `offline`, `now`.
 */
async function resolvePinnedRepo(repo, opts = {}) {
  const base = (opts.pinForRepo || pins.pinForRepo)(repo);
  if (!base) return { pin: null, state: "none", notice: null };
  const specOf = opts.pinSpec || (opts.pinForRepo ? null : pins.pinSpec);
  if (typeof specOf !== "function") return { pin: base, state: "legacy", notice: null };
  let specs = null;
  try {
    specs = specOf(repo);
  } catch {
    specs = null;
  }
  if (!Array.isArray(specs) || !specs.length) return { pin: base, state: "legacy", notice: null };
  const label = String(opts.modelId || repo);
  const resolver = opts.resolver || pinResolver;
  const wanted = specs.map((spec) => String(spec?.sources?.[0]?.file || ""));
  const old = oldRevisionOf(opts.folder);
  const keep = (why) => {
    const at = old ? ` ${old.slice(0, 8)}` : "";
    return old
      ? { pin: null, state: "kept", notice: `${label}: ${why}; kept${at}` }
      : { pin: null, state: "unresolved", notice: null, error: `${label}: ${why}` };
  };
  const results = [];
  try {
    for (const spec of specs) results.push(await resolver.resolve(spec, resolveOptions(opts)));
  } finally {
    // The resolver may have written fresh records: the pins' read memo forgets the old ones at once.
    pins.refreshResolved();
  }
  const failed = results.findIndex((record) => !record?.ok);
  if (failed >= 0) {
    const reason = String(results[failed]?.reason || "no answer");
    if (/has no file|no such file|lists no file/i.test(reason))
      return keep(`newest commit lacks ${wanted[failed]}`);
    // "offline" only when the resolver found no answer at all; an HTTP status or a refused redirect is named as it is.
    const said = clipWords(reason, 220);
    const out = keep(
      results[failed]?.offline === true && results[failed]?.down !== false
        ? `${OFFLINE_NOTE}: ${said}`
        : `the source could not be re-checked: ${said}`,
    );
    // The whole reason (every source and its answer) stays in the debug line, the short one in the setup log.
    if (reason.length > 220) console.warn(`[voice-weights] ${label}: ${reason}`);
    return out;
  }
  const commits = new Set(results.map((record) => String(record.version || "")));
  if (commits.size !== 1 || !COMMIT_SHA.test([...commits][0] || ""))
    return keep("the source moved while it was being read");
  const files = {};
  results.forEach((record, index) => {
    files[wanted[index]] = {
      sha256: SHA256_HEX.test(String(record.sha256)) ? String(record.sha256).toLowerCase() : "",
      bytes: Number(record.size) || 0,
      ...(record.gitBlob ? { gitBlob: String(record.gitBlob) } : {}),
    };
  });
  const guard = engineCompat(wanted, files);
  if (!guard.ok) return keep(`newest commit lacks ${guard.lacks}`);
  // A file the source lists without a digest keeps the first-seen hash the folder's own record holds for this commit.
  try {
    const marker = opts.folder ? pins.readMarker(opts.folder) : null;
    if (marker && marker.revision === [...commits][0]) {
      for (const [name, row] of Object.entries(files)) {
        const seen = marker.files?.[name]?.sha256;
        if (!row.sha256 && SHA256_HEX.test(String(seen))) row.sha256 = String(seen);
      }
    }
  } catch {
    /* the record is a convenience; a file without a digest is sealed after its fetch */
  }
  const { canonicalRevision: _canonical, ...rest } = base;
  const offline = results.some((record) => record.offline);
  return {
    pin: { ...rest, revision: [...commits][0], files },
    state: "resolved",
    notice: offline ? `${label}: ${OFFLINE_NOTE}` : null,
    offline,
  };
}

/**
 * Give every file of `pin` its SHA-256 once the bytes are on disk: a file the source listed without a digest is
 * checked against its git blob id first (a wrong file is removed and refused), then its hash is taken as the
 * first-seen digest the folder record keeps. Returns a new pin; one that needs nothing comes back as it was.
 */
function sealFirstSeen(pin, dest) {
  const open = Object.entries(pin?.files || {}).filter(([, row]) => row && !row.sha256);
  if (!open.length) return pin;
  const files = { ...pin.files };
  for (const [name, row] of open) {
    const file = path.join(dest, ...name.split("/"));
    if (!fs.existsSync(file)) continue;
    if (row.gitBlob) {
      const body = fs.readFileSync(file);
      const blob = require("crypto")
        .createHash("sha1")
        .update(`blob ${body.length}\0`)
        .update(body)
        .digest("hex");
      if (blob !== String(row.gitBlob).toLowerCase()) {
        fs.rmSync(file, { force: true });
        throw new Error(`checksum mismatch: ${name} does not match its git blob id`);
      }
    }
    files[name] = { ...row, sha256: pins.sha256FileSync(file) };
  }
  return { ...pin, files };
}

function pinnedJobs() {
  return PINNED.map((row) => ({
    ...row,
    dir: [...row.dir],
    sources: row.sources.map((source) => ({ ...source })),
    // What the prefetch or a repair prints when `downloadModel` fails for this helper: every source and why.
    failureLine: (result) => pinnedFailureLine(row.id, result),
  }));
}

/**
 * Voices that the speech worker does not download. Supertonic is fetched by the Install Manager at its
 * pinned revision (`voice-pins.cjs`), not by the worker, so `url` stays null. The speaker file is not
 * downloaded, and the wake audio ships with the app.
 */
function otherVoiceJobs() {
  const tts = pins.pinForRepo(TTS_REPO);
  return [
    {
      id: "supertonic-3",
      sha256: null,
      url: null,
      repo: TTS_REPO,
      revision: tts.revision,
      pinned: true,
      reason: "the Install Manager fetches it at a pinned revision; the worker does not download",
    },
    {
      id: "speaker",
      sha256: null,
      url: null,
      reason: "the speaker file is not downloaded",
    },
    {
      id: "wake",
      sha256: null,
      url: null,
      bundled: true,
      reason: "the wake model ships with the app",
    },
  ];
}

/** Models-page catalog id for each speech size FRIDAY can load. */
const STT_CATALOG = {
  tiny: "faster-whisper-tiny",
  base: "faster-whisper-base",
  small: "faster-whisper-small",
  medium: "faster-whisper-medium",
  "large-v3": "faster-whisper",
  "large-v3-turbo": "faster-whisper-large-v3-turbo",
};

/**
 * Voice models that are really on disk, by the same paths the speech worker
 * and the kernel open. The Models page marks exactly these as installed.
 */
function voiceModelsOnDisk(root, exists, { sizeOf } = {}) {
  const check = exists || (() => false);
  if (!root) return [];
  const found = [];
  for (const [size, catalogId] of Object.entries(STT_CATALOG)) {
    const dir = path.join(root, "cache", "stt", size);
    if (weightsReady(dir, check, { pin: pins.pinForRepo(STT_REPOS[size]), sizeOf }))
      found.push({ catalogId, path: dir, kind: "stt" });
  }
  for (const row of PINNED) {
    const file = path.join(root, ...row.dir, row.file);
    if (check(file) && helperFits(file, row, sizeOf, helperRecord(row, root)))
      found.push({ catalogId: row.id, path: file, kind: "voice" });
  }
  for (const dir of [
    path.join(root, "models", "supertonic-3"),
    path.join(root, "models", "voice", "supertonic-3"),
  ]) {
    if (
      check(path.join(dir, "onnx", "vocoder.onnx")) &&
      pinFitsSizes(dir, pins.pinForRepo(TTS_REPO), sizeOf)
    ) {
      found.push({ catalogId: "supertonic-3", path: dir, kind: "tts" });
      break;
    }
  }
  for (const ear of [...EAR_MODELS, ...EXTRA_MODELS]) {
    if (earOnDisk(root, ear, check, sizeOf)) {
      found.push({
        catalogId: ear.catalogId,
        path: path.join(root, "models", ear.catalogId),
        kind: ear.kind || "stt",
      });
    }
  }
  for (const ear of DERIVED_EARS) {
    if (derivedOnDisk(root, ear, check)) {
      found.push({
        catalogId: ear.catalogId,
        path: path.join(root, "models", ear.catalogId),
        kind: ear.kind,
      });
    }
  }
  return found;
}

/**
 * What one model `voiceModelsOnDisk` found really takes on disk, in the one measure the download board prints for its KEPT
 * row: a helper is its file; a folder is the sum of its pin's own files (never the `.friday-*` markers beside them). 0 when
 * it cannot be measured (no `sizeOf`, no pin, or a pinned file that cannot be read): the manifest size stays then.
 */
function onDiskBytes(found, sizeOf) {
  if (typeof sizeOf !== "function" || !found?.path) return 0;
  // A single-file helper is found as its file; every other model as its folder.
  if (PINNED.some((row) => row.id === found.catalogId)) {
    const size = Number(sizeOf(found.path));
    return Number.isSafeInteger(size) && size > 0 ? size : 0;
  }
  const repo =
    found.kind === "tts"
      ? TTS_REPO
      : modelRegistry().find((row) => row.catalogId === found.catalogId)?.repo;
  const pin = repo ? pins.pinForRepo(repo) : null;
  if (!pin || typeof pin.files !== "object" || !pin.files) return 0;
  let total = 0;
  for (const name of Object.keys(pin.files)) {
    const size = Number(sizeOf(path.join(found.path, ...name.split("/"))));
    if (!Number.isSafeInteger(size) || size < 0) return 0;
    total += size;
  }
  return total;
}

/** Where the Models page should download a speech size so the worker finds it. */
function downloadTarget(catalogId, root) {
  if (!root) return null;
  const size = Object.keys(STT_CATALOG).find((key) => STT_CATALOG[key] === catalogId);
  return size ? { dir: path.join(root, "cache", "stt"), folderId: size } : null;
}

/** Audit a speech size against its pin. Size always; the SHA-256 too with `hash`. */
function auditStt(model, root, deps = {}) {
  const size = sttSize(model);
  const pin = pins.pinForRepo(STT_REPOS[size]);
  return pins.auditDir(path.join(root, "cache", "stt", size), pin, deps);
}

/** Audit the installed neural voice against its pin; null when it is not installed. */
async function auditTts(root, deps = {}) {
  const exists = deps.exists || (() => false);
  const pin = pins.pinForRepo(TTS_REPO);
  for (const dir of [
    path.join(root, "models", "supertonic-3"),
    path.join(root, "models", "voice", "supertonic-3"),
  ]) {
    if (exists(path.join(dir, "onnx", "vocoder.onnx"))) {
      return { dir, ...(await pins.auditDir(dir, pin, deps)) };
    }
  }
  return null;
}

/**
 * One row per installed voice model for the voice check: does it match its pin?
 * A speech size is listed only when it is on disk. `hash` also verifies every SHA-256.
 */
/** The pin a derived ear's audit row passed, so adopting it certifies exactly what was checked. */
const earPassedPin = new WeakMap();

async function pinChecks(root, deps = {}) {
  const exists = deps.exists || (() => false);
  const rows = [];
  const describe = (audit) =>
    audit.ok
      ? `${audit.checked} files match the pinned revision${audit.hashed ? " and SHA-256" : " and size"}`
      : [
          ...audit.missing.map((name) => `${name} missing`),
          ...audit.wrongSize.map((name) => `${name} wrong size`),
          ...audit.wrongDigest.map((name) => `${name} fails SHA-256`),
        ].join(", ");
  for (const size of installedSizes(root, exists)) {
    const audit = await auditStt(size, root, deps);
    rows.push({
      id: `stt-pin-${size}`,
      label: `FRIDAY Ear ${size} matches its pin`,
      ok: audit.ok,
      detail:
        describe(audit) +
        (audit.ok
          ? servedNote(path.join(root, "cache", "stt", size), pins.pinForRepo(STT_REPOS[size]))
          : ""),
    });
  }
  for (const ear of [...EAR_MODELS, ...EXTRA_MODELS]) {
    // A row appears only when the ear is installed (every pinned file present). A short or tampered file is red.
    if (!earOnDisk(root, ear, exists)) continue;
    const earDir = path.join(root, "models", ear.catalogId);
    const earPin = pins.pinForRepo(ear.repo);
    const audit = await pins.auditDir(earDir, earPin, deps);
    rows.push({
      id: ear.rowId,
      label: `${ear.label} matches its pin`,
      ok: audit.ok,
      // Files that are on disk but fail the pin are a fault of an installed tier: Fix now repairs this model's files.
      ...(audit.ok ? {} : { installed: true, installId: ear.catalogId }),
      detail: describe(audit) + (audit.ok ? servedNote(earDir, earPin) : ""),
    });
  }
  for (const ear of DERIVED_EARS) {
    // The derived ear is checked against its community conversion's pin, never against the source pin it was converted from.
    if (!derivedOnDisk(root, ear, exists, deps)) continue;
    const earDir = path.join(root, "models", ear.catalogId);
    const earPin = communityEarPin(ear.catalogId, deps);
    const audit = await pins.auditDir(earDir, earPin, deps);
    const passedPin = audit.ok ? earPin : null;
    const earRow = {
      id: ear.rowId,
      label: `${ear.label} matches its pin`,
      ok: audit.ok,
      detail: describe(audit),
    };
    if (passedPin) earPassedPin.set(earRow, passedPin);
    rows.push(earRow);
  }
  const tts = await auditTts(root, { ...deps, exists });
  if (tts) {
    rows.push({
      id: "tts-pin",
      label: "FRIDAY Voice matches its pin",
      ok: tts.ok,
      ...(tts.ok ? {} : { installed: true, installId: "supertonic-3" }),
      detail: describe(tts) + (tts.ok ? servedNote(tts.dir, pins.pinForRepo(TTS_REPO)) : ""),
    });
  }
  rows.push(...helperPinChecks(root, { ...deps, exists }));
  return rows;
}

/**
 * One `<id>-pin` row per installed single-file helper (Silero VAD, Smart Turn, the wake embedding): the file is the
 * pinned size, and with `hash` its SHA-256 matches too. The helpers are optional, so a row is never required and a
 * red one carries the helper's own install id, which fetches the pinned file again. `fileSize` and `hashFile` are
 * injectable for a test.
 */
function helperPinChecks(root, deps = {}) {
  const exists = deps.exists || (() => false);
  const sizeOf = deps.fileSize || ((file) => fs.statSync(file).size);
  const hashOf = deps.hashFile || pins.sha256FileSync;
  const rows = [];
  for (const row of PINNED) {
    const file = path.join(root || "", ...row.dir, row.file);
    if (!root || !exists(file)) continue;
    let problem = "";
    const record = helperRecord(row, root);
    try {
      if (record && Number(record.size) > 0 && sizeOf(file) !== Number(record.size))
        problem = `${row.file} wrong size`;
      else if (deps.hash && record?.sha256 && hashOf(file) !== record.sha256)
        problem = `${row.file} fails SHA-256`;
      else if (!record && sizeOf(file) <= 0) problem = `${row.file} is empty`;
    } catch (error) {
      problem = `${row.file} cannot be read (${String(error?.message || error).slice(0, 80)})`;
    }
    const label = HELPER_LABELS[row.id] || row.id;
    rows.push({
      id: `${row.id}-pin`,
      label: `${label} matches its pin`,
      ok: !problem,
      optional: true,
      required: false,
      ...(problem ? { installId: row.id, installed: true } : {}),
      detail: problem || `${row.file} matches the pinned size${deps.hash ? " and SHA-256" : ""}`,
    });
  }
  return rows;
}

/**
 * The Smart Turn Doctor row that opens the file. The kernel check only says "file present"; this runs the pinned
 * signature self-test (`runSelfTest({ dir, spec })`, the same runner the optional pins use) so a truncated, wrong or
 * unreadable file is red. Null when the file is not in its registered folder (the kernel's own row stays). A thrown
 * or missing runner is red, never a silent pass.
 */
async function smartTurnLoadCheck(root, deps = {}) {
  const exists = deps.exists || (() => false);
  const row = PINNED.find((item) => item.id === "smart-turn");
  const dir = path.join(root || "", ...row.dir);
  if (!root || !exists(path.join(dir, row.file))) return null;
  let result;
  try {
    result = deps.runSelfTest
      ? await deps.runSelfTest({ catalogId: row.id, dir, spec: SMART_TURN_SELF_TEST })
      : { ok: false, reason: "no-runner", detail: "the self-test runner is not available" };
  } catch (error) {
    result = { ok: false, reason: "run-failed", detail: String(error?.message || error) };
  }
  const ok = Boolean(result?.ok);
  return {
    id: row.id,
    label: ok ? "FRIDAY Turn loads and runs" : "FRIDAY Turn does not load",
    ok,
    optional: true,
    required: false,
    ...(ok ? {} : { installId: row.id, installed: true }),
    detail: ok
      ? String(result.detail || "opens and ran one pass")
      : [result?.reason, result?.detail].filter(Boolean).join(": ") || "the file did not open",
  };
}

/**
 * Doctor rows for the optional pins that have a self-test (`voice-pins.cjs` SELF_TESTS): one "optional, not installed"
 * row with the install button when the folder is not whole, and one `selftest-<id>` row when it is. `runSelfTest`
 * ({ catalogId, dir, spec }) returns { ok, reason, detail }; the Doctor passes the kernel runner, a test passes a fake.
 * The rows are never required: the voice works without every one of these engines. An engine with no live wrapper
 * says so in its green row, so a pass never reads as "in use".
 */
async function pinSelfTests(root, deps = {}) {
  const exists = deps.exists || (() => false);
  const rows = [];
  for (const row of EXTRA_MODELS) {
    const spec = pins.SELF_TESTS[row.repo];
    if (!spec) continue;
    if (!root || !earOnDisk(root, row, exists)) {
      rows.push({
        id: `optional-${row.catalogId}`,
        label: `${row.label} (optional, not installed)`,
        ok: true,
        optional: true,
        required: false,
        installId: row.catalogId,
        detail: "not installed; optional, voice works without it",
      });
      continue;
    }
    let result;
    try {
      result = deps.runSelfTest
        ? await deps.runSelfTest({
            catalogId: row.catalogId,
            dir: path.join(root, "models", row.catalogId),
            spec,
          })
        : { ok: false, reason: "no-runner", detail: "the self-test runner is not available" };
    } catch (error) {
      result = { ok: false, reason: "run-failed", detail: String(error?.message || error) };
    }
    const ok = Boolean(result?.ok);
    if (ok && result.blocked) {
      // Nothing is wrong with the files, and a repair would fetch the same files again: say what is missing, offer no button.
      rows.push({
        id: `selftest-${row.catalogId}`,
        label: `${row.label} self-test (blocked)`,
        ok: true,
        blocked: true,
        required: false,
        installId: "",
        detail: `blocked: ${String(result.detail || result.reason || "a companion file is missing").slice(0, 200)}; no repair applies`,
      });
      continue;
    }
    rows.push({
      id: `selftest-${row.catalogId}`,
      label: `${row.label} self-test`,
      ok,
      required: false,
      ...(ok ? {} : { installed: true }),
      installId: ok ? "" : row.catalogId,
      detail: ok
        ? `${String(result.detail || "passed")}${spec.wrapper ? "" : "; no live wrapper runs it yet, so it is not used"}`
        : `${String(result?.reason || "failed")}: ${String(result?.detail || "").slice(0, 200)}`,
    });
  }
  for (const ear of DERIVED_EARS) {
    const state = derivedEarState(root, ear.catalogId, { ...deps, exists });
    if (state.state !== "installed") {
      // No button: the Install Manager reaches a model through its pinned repository, and this ear's only source is
      // its community conversion; the text says whether that conversion is pinned.
      const waiting = state.state === "unavailable";
      rows.push({
        id: `optional-${ear.catalogId}`,
        label: `${ear.label} (optional, not installed)`,
        ok: true,
        optional: true,
        required: false,
        installId: "",
        detail: waiting
          ? `${state.text}; optional, ${ear.fallback} keep hearing Roman Hinglish`
          : `not installed; optional, voice works without it (${state.text})`,
      });
      continue;
    }
    let result;
    try {
      result = deps.runSelfTest
        ? await deps.runSelfTest({
            catalogId: ear.catalogId,
            dir: path.join(root, "models", ear.catalogId),
            spec: { kind: "ct2-folder", wrapper: "kernel/stt.py", needs: [...ear.needs] },
          })
        : { ok: false, reason: "no-runner", detail: "the self-test runner is not available" };
    } catch (error) {
      result = { ok: false, reason: "run-failed", detail: String(error?.message || error) };
    }
    const ok = Boolean(result?.ok);
    rows.push({
      id: `selftest-${ear.catalogId}`,
      label: `${ear.label} self-test`,
      ok,
      required: false,
      ...(ok ? {} : { installed: true }),
      installId: "",
      detail: ok
        ? String(result.detail || "passed")
        : `${String(result?.reason || "failed")}: ${String(result?.detail || "").slice(0, 200)}`,
    });
  }
  return rows;
}

/**
 * The voice language packs: named bundles of models that are already pinned above. Each pack installs in one action
 * from the Models page (`src/lib/friday/model-catalog.ts` `voicePacks` holds the labels, and sizes; a test
 * keeps the two member lists equal). The English ear is the one swappable member: `faster-whisper-small` on Auto,
 * the owner's locked size otherwise. Members are listed in the order they install.
 */
const VOICE_PACKS = [
  {
    id: "voice-pack-english",
    label: "English pack",
    members: [
      { id: "silero-vad" },
      { id: "smart-turn" },
      { id: "faster-whisper-small", swap: "english-ear" },
      { id: "friday-live-voice" },
      { id: "supertonic-3" },
    ],
  },
  {
    id: "voice-pack-hindi",
    label: "Hindi pack",
    members: [
      { id: "hindi-ear" },
      { id: "hindi-punct" },
      { id: "hindi-light-tts" },
      { id: "friday-live-voice" },
      { id: "supertonic-3" },
      { id: "hindi-fallback-ear" },
    ],
  },
  {
    id: "voice-pack-hinglish",
    label: "Hinglish pack",
    members: [
      { id: "hinglish-ear" },
      { id: "hindi-ear" },
      { id: "hindi-punct" },
      { id: "silero-vad" },
      { id: "smart-turn" },
      { id: "faster-whisper-small", swap: "english-ear" },
      { id: "friday-live-voice" },
      { id: "supertonic-3" },
    ],
  },
];

/** The catalog ids of a pack, with the English ear resolved to `sttSize` (Auto or an unknown size means small). */
function packMemberIds(pack, sttSize) {
  const size = Object.prototype.hasOwnProperty.call(STT_CATALOG, String(sttSize))
    ? String(sttSize)
    : "small";
  return pack.members.map((member) =>
    member.swap === "english-ear" ? STT_CATALOG[size] : member.id,
  );
}

/** The catalog id a failed pin row belongs to, or "" for a row that is not a pack member. */
function catalogIdOfPinRow(rowId) {
  if (rowId === "tts-pin") return "supertonic-3";
  const ear = [...EAR_MODELS, ...EXTRA_MODELS, ...DERIVED_EARS].find((row) => row.rowId === rowId);
  if (ear) return ear.catalogId;
  const size = String(rowId).startsWith("stt-pin-") ? String(rowId).slice("stt-pin-".length) : "";
  return STT_CATALOG[size] || "";
}

/**
 * One Doctor row per voice language pack. A pack is optional, so a row is never required: it is green when every member
 * is on disk and matches its pin, and otherwise offers the pack's install button (the Models page installs what is
 * missing and fetches only the damaged files again). `pinRows` are the rows of `pinChecks`, passed in so a large file
 * is not hashed twice; without them the pins are checked here.
 */
async function packChecks(root, deps = {}) {
  const exists = deps.exists || (() => false);
  const onDisk = new Set(voiceModelsOnDisk(root, exists).map((row) => row.catalogId));
  const pinRows = deps.pinRows || (await pinChecks(root, { ...deps, exists }));
  const damaged = new Set(pinRows.filter((row) => !row.ok).map((row) => catalogIdOfPinRow(row.id)));
  return VOICE_PACKS.map((pack) => {
    const members = packMemberIds(pack, deps.sttSize);
    const missing = members.filter((id) => !onDisk.has(id));
    const bad = members.filter((id) => onDisk.has(id) && damaged.has(id));
    const none = missing.length === members.length;
    const ok = !missing.length && !bad.length;
    let detail;
    if (ok) detail = `all ${members.length} models are on disk and match their pins`;
    else if (none) detail = "not installed; optional, voice works without it";
    else {
      detail = [
        missing.length ? `partly installed, missing ${missing.join(", ")}` : "",
        bad.length
          ? `damaged: ${bad.join(", ")} (installing again fetches only the files that fail)`
          : "",
      ]
        .filter(Boolean)
        .join("; ");
    }
    return {
      id: pack.id,
      label: ok ? `${pack.label} is complete` : `${pack.label} (optional, not complete)`,
      ok,
      optional: true,
      required: false,
      installId: ok ? "" : pack.id,
      detail,
    };
  });
}

/* ---------------------------------------------------------------- registry and manifest
 * One list of every pinned voice model with the folder it lives in, so the manifest, the Doctor rows, the rollback and
 * the install plan all read the same table. `kind` is the Models-page kind: stt, tts or voice (a helper).
 */
function licenceOf(repo) {
  return String(pins.pinForRepo(repo)?.license || "");
}

/**
 * The FRIDAY name of every registered voice model (decision E-4). The folders keep their upstream-style names
 * (`cache/stt/<size>`, `models/<catalogId>`): renaming one would orphan an installed model, so this table is the one
 * place that says which FRIDAY id lives in which folder. The ids and names are test-pinned
 * (`core/__tests__/voice-fridayid-registry.test.ts`).
 */
const FRIDAY_IDENTITY = {
  "faster-whisper-tiny": ["friday-ear-tiny", "FRIDAY Ear Tiny"],
  "faster-whisper-base": ["friday-ear-base", "FRIDAY Ear Base"],
  "faster-whisper-small": ["friday-ear-small", "FRIDAY Ear Small"],
  "faster-whisper-medium": ["friday-ear-medium", "FRIDAY Ear Medium"],
  "faster-whisper-large-v3-turbo": ["friday-ear-large-v3-turbo", "FRIDAY Ear Large v3 Turbo"],
  "faster-whisper": ["friday-ear-large-v3", "FRIDAY Ear Large v3"],
  "hindi-ear": ["friday-ear-hindi", "FRIDAY Ear Hindi"],
  "hinglish-ear": ["friday-ear-hinglish", "FRIDAY Ear Hinglish"],
  "hindi-fallback-ear": ["friday-ear-hindi-backup", "FRIDAY Ear Hindi Backup"],
  "hindi-punct": ["friday-punctuate-hindi", "FRIDAY Punctuate Hindi"],
  "hindi-light-tts": ["friday-voice-lite", "FRIDAY Voice Lite"],
  "denoise-dpdfnet": ["friday-denoise", "FRIDAY Denoise"],
  "denoise-gtcrn": ["friday-denoise-lite", "FRIDAY Denoise Lite"],
  "speaker-wespeaker": ["friday-speaker", "FRIDAY Speaker"],
  "hindi-vaani-ear": ["friday-ear-hindi-large", "FRIDAY Ear Hindi Large"],
  "stream-ear-nemotron": ["friday-ear-live", "FRIDAY Ear Live"],
  "hinglish-ear-trelis": ["friday-ear-hinglish-large", "FRIDAY Ear Hinglish Large"],
  "parakeet-ear": ["friday-ear-english", "FRIDAY Ear English"],
  "shruti-ear": ["friday-ear-swift", "FRIDAY Ear Swift"],
  "moonshine-ear": ["friday-ear-quick", "FRIDAY Ear Quick"],
  "moonshine-ear-vocab": ["friday-ear-quick-vocab", "FRIDAY Ear Quick Vocabulary"],
  "hinglish-ear-pro": ["friday-ear-hinglish-pro", "FRIDAY Ear Hinglish Pro"],
  "friday-live-voice": ["friday-voice-live", "FRIDAY Voice Live"],
  "supertonic-3": ["friday-voice", "FRIDAY Voice"],
  "silero-vad": ["friday-listen-gate", "FRIDAY Listen Gate"],
  "smart-turn": ["friday-turn", "FRIDAY Turn"],
  "wake-embed": ["friday-wake", "FRIDAY Wake"],
};

function fridayIdOf(catalogId) {
  return FRIDAY_IDENTITY[String(catalogId || "")]?.[0] || "";
}

function fridayNameOf(catalogId) {
  return FRIDAY_IDENTITY[String(catalogId || "")]?.[1] || "";
}

function modelRegistry() {
  const rows = [];
  for (const size of SIZE_ORDER) {
    rows.push({
      catalogId: STT_CATALOG[size],
      kind: "stt",
      repo: STT_REPOS[size],
      dir: ["cache", "stt", size],
      label: `FRIDAY Ear ${size}`,
      license: licenceOf(STT_REPOS[size]),
      firewallClass: "local",
    });
  }
  for (const ear of [...EAR_MODELS, ...EXTRA_MODELS]) {
    rows.push({
      catalogId: ear.catalogId,
      kind: ear.kind || "stt",
      repo: ear.repo,
      dir: ["models", ear.catalogId],
      label: ear.label,
      license: licenceOf(ear.repo),
      firewallClass: "local",
    });
  }
  for (const ear of DERIVED_EARS) {
    // `repo` stays null on purpose: every consumer that fetches by `repo` (the prefetch, the Install Manager chain)
    // would otherwise reach for the 1.6 GB source checkpoint. `derivedFrom` names it for the facts.
    rows.push({
      catalogId: ear.catalogId,
      kind: ear.kind,
      repo: null,
      derivedFrom: ear.repo,
      dir: ["models", ear.catalogId],
      label: ear.label,
      license: licenceOf(ear.repo),
      firewallClass: "local",
    });
  }
  rows.push({
    catalogId: "supertonic-3",
    kind: "tts",
    repo: TTS_REPO,
    dir: ["models", "supertonic-3"],
    label: "FRIDAY Voice",
    license: licenceOf(TTS_REPO),
    firewallClass: "local",
  });
  for (const row of PINNED) {
    rows.push({
      catalogId: row.id,
      kind: "voice",
      repo: null,
      file: row.file,
      bytes: row.bytes,
      dir: [...row.dir],
      label: HELPER_LABELS[row.id] || row.id,
      optional: row.optional === true,
      license: row.license,
      firewallClass: row.firewallClass,
    });
  }
  return rows.map((row) => ({
    ...row,
    fridayId: fridayIdOf(row.catalogId),
    fridayName: fridayNameOf(row.catalogId),
  }));
}

/**
 * FRIDAY id to real folder: `{ [fridayId]: { catalogId, kind, dir, fridayName } }`. The Doctor and the inventory show
 * `fridayName` for the folder `dir` (relative to the data root) instead of its upstream-style name.
 */
function fridayRegistry() {
  return Object.fromEntries(
    modelRegistry().map((row) => [
      row.fridayId,
      { catalogId: row.catalogId, kind: row.kind, dir: [...row.dir], fridayName: row.fridayName },
    ]),
  );
}

/**
 * The pinned files of every registered model as `[{ fridayId, path, bytes, sha256 }]`: what a build's
 * `friday-bundle.json` is held to (`build-bundle.cjs` `pinFromAssets` / `pinWins`) before its model folder is adopted
 * or offered as a local source. The pins win over what a bundle says; a model whose pin is not resolved yet (a file
 * with no digest or size) contributes no row, so it is never adopted on a bundle's word alone. Pure: no network.
 */
function bundlePinRows(deps = {}) {
  const rows = [];
  for (const entry of modelRegistry()) {
    const pin = entry.derivedFrom
      ? communityEarPin(entry.catalogId, deps)
      : entry.repo
        ? (deps.pinForRepo || pins.pinForRepo)(entry.repo)
        : null;
    const files = Object.entries(pin?.files || {});
    if (
      !files.length ||
      !files.every(([, row]) => SHA256_HEX.test(String(row?.sha256 || "")) && row.bytes > 0)
    )
      continue;
    for (const [name, row] of files)
      rows.push({
        fridayId: entry.fridayId,
        path: name,
        bytes: row.bytes,
        sha256: String(row.sha256).toLowerCase(),
      });
  }
  return rows;
}

/** The catalog id (the folder key) of a FRIDAY id, or "" when no model has it. */
function catalogIdOfFridayId(fridayId) {
  return fridayRegistry()[String(fridayId || "")]?.catalogId || "";
}

/** The manifest of one model by catalog id: the pinned facts with `diskBytes` from the pinned bytes; null if unknown. */
function manifestOf(wanted) {
  // A FRIDAY id (`friday-ear-swift`) is accepted as well as the folder's catalog id (`shruti-ear`).
  const catalogId = catalogIdOfFridayId(wanted) || wanted;
  const row = modelRegistry().find((item) => item.catalogId === catalogId);
  if (!row) return null;
  if (row.derivedFrom) {
    // The memory and speed facts are the source pin's; the disk is what the community conversion's files weigh.
    const facts = pins.manifestFor(row.derivedFrom);
    const plan = communityEarPlan(catalogId);
    return facts
      ? {
          catalogId,
          kind: row.kind,
          fridayId: row.fridayId,
          fridayName: row.fridayName,
          ...facts,
          repo: null,
          sourceRepo: row.derivedFrom,
          diskBytes: plan ? plan.bytes : facts.diskBytes,
          license: row.license,
          firewallClass: row.firewallClass,
        }
      : null;
  }
  if (row.repo) {
    const facts = pins.manifestFor(row.repo);
    return facts
      ? {
          catalogId,
          kind: row.kind,
          fridayId: row.fridayId,
          fridayName: row.fridayName,
          ...facts,
          license: row.license,
          firewallClass: row.firewallClass,
        }
      : null;
  }
  const facts = pins.FILE_FACTS[catalogId];
  return facts
    ? {
        catalogId,
        kind: row.kind,
        fridayId: row.fridayId,
        fridayName: row.fridayName,
        repo: null,
        diskBytes: row.bytes,
        ...facts,
        license: row.license,
        firewallClass: row.firewallClass,
      }
    : null;
}

/** Where a model lives under a FRIDAY root (the folder, or the single file for a helper). */
function modelPath(root, catalogId) {
  const row = modelRegistry().find((item) => item.catalogId === catalogId);
  if (!row || !root) return "";
  const dir = path.join(root, ...row.dir);
  return row.file ? path.join(dir, row.file) : dir;
}

/** The pinned models that are folders (not the two single-file helpers), with their pin. */
function folderModels() {
  return modelRegistry().filter((row) => row.repo && pins.pinForRepo(row.repo));
}

/** Put the previous verified revision of a model back (the Doctor repair for a revision that fails to verify or load). */
function restoreModel(root, catalogId) {
  const row = modelRegistry().find((item) => item.catalogId === catalogId);
  if (!row) return { ok: false, revision: "", error: `unknown voice model: ${catalogId}` };
  if (!row.repo || !root) {
    return {
      ok: false,
      revision: "",
      error: "this model is a single file; there is no previous revision to restore",
    };
  }
  return pins.rollbackToPrevious(modelPath(root, catalogId));
}

/**
 * Doctor rows about the model folders themselves, from the same registry as the pin rows:
 *   · `extras-<id>`: the folder holds files the pin does not list; installing again moves them to quarantine;
 *   · `rollback-<id>`: a previous verified revision is kept as `<folder>.prev`. Green while the current revision is
 *     healthy, red (with `rollbackId`) when its pin row fails or the caller reports it did not load (`loadFailed`).
 * With `adopt`, a folder whose hashed pin row passed gets the verification marker, which is what lets the next pinned
 * revision keep this one as `.prev`. `pinRows` are the rows of `pinChecks`; a clean folder yields no row.
 */
async function folderChecks(root, deps = {}) {
  const exists = deps.exists || (() => false);
  if (!root) return [];
  const pinRows = deps.pinRows || (await pinChecks(root, { ...deps, exists }));
  const failing = new Set([
    ...pinRows.filter((row) => !row.ok).map((row) => catalogIdOfPinRow(row.id)),
    ...(deps.loadFailed || []),
  ]);
  const passing = new Set(pinRows.filter((row) => row.ok).map((row) => catalogIdOfPinRow(row.id)));
  const rows = [];
  for (const row of folderModels()) {
    const dir = path.join(root, ...row.dir);
    const pin = pins.pinForRepo(row.repo);
    if (!exists(dir)) continue;
    const onDisk = voiceModelsOnDisk(root, exists).some(
      (found) => found.catalogId === row.catalogId,
    );
    if (onDisk && deps.adopt && passing.has(row.catalogId) && !pins.readMarker(dir)) {
      pins.writeMarker(dir, row.repo, pin);
    }
    if (onDisk) {
      const extras = pins.unexpectedFiles(dir, pin, deps.list ? { list: deps.list } : {});
      if (extras.length) {
        rows.push({
          id: `extras-${row.catalogId}`,
          label: `${row.label} holds only its pinned files`,
          ok: false,
          optional: true,
          required: false,
          installId: row.catalogId,
          detail: `${extras.length} unexpected file(s): ${extras.slice(0, 5).join(", ")}${extras.length > 5 ? ", ..." : ""} (installing again moves them to quarantine)`,
        });
      }
    }
    const prev = pins.previousInfo(dir);
    if (prev.exists) {
      const bad = failing.has(row.catalogId);
      const at = prev.revision ? prev.revision.slice(0, 8) : "unknown";
      rows.push({
        id: `rollback-${row.catalogId}`,
        label: bad
          ? `${row.label}: restore the previous verified revision`
          : `${row.label} keeps its previous verified revision`,
        ok: !bad,
        optional: true,
        required: false,
        rollbackId: row.catalogId,
        detail: bad
          ? `the pinned revision fails verification or load; restore revision ${at} (${Math.round(prev.bytes / 1024 ** 2)} MB kept)`
          : `revision ${at} (${Math.round(prev.bytes / 1024 ** 2)} MB) is kept beside the current one; it can be discarded to free disk`,
      });
    }
  }
  for (const ear of DERIVED_EARS) {
    // A derived ear whose hashed pin row passed gets the marker the kernel reads; without it the ear stays unused.
    const dir = path.join(root, "models", ear.catalogId);
    if (deps.adopt && passing.has(ear.catalogId) && !pins.readMarker(dir)) {
      const audited = pinRows.find((row) => row.id === ear.rowId);
      pins.writeMarker(
        dir,
        ear.repo,
        (audited && earPassedPin.get(audited)) || communityEarPin(ear.catalogId, deps),
      );
    }
  }
  return rows;
}

/* ---------------------------------------------------------------- the speech budget
 * The owner's memory policy: Windows, Electron and FRIDAY keep about 4 to 6 GB, active speech uses 3 to 12 GB by PC size
 * (`speechCapGb`: 4, 5, 8 and 12 GB for an 8, 16, 32 and 64 GB PC, the floor being 8 GB) and 1 to 2 GB stay free. Only one recogniser and one voice are resident
 * (`maxResidentModels`); `residents` names them. A GPU counts when the kernel's own runtime check (kernel/stt.py
 * cuda_runtime_ready: cuBLAS 12 and cuDNN 9 found) has passed, or when the NVIDIA driver can run CUDA 12 and setup is
 * installing those libraries (pip, from PyPI, SHA-256 checked): that row is planned and marked deferred.
 * `src/lib/friday/voice-engine/hardware-profile.ts` `budgetFor` is the same table for the Models page;
 * core/__tests__/voice-hardware-budget.test.ts keeps them equal.
 */
const SPEECH_CAP_GB = 4;
/**
 * The card's TOTAL video memory from which large-v3-turbo runs on the GPU beside the brain, at int8_float16. Only the card's
 * total decides, never what is free or loaded right now. Up to here the brain, its window and the display fill the card, so
 * the ears run on the processor (config/chat-tiers.json `rules.voiceBrain.earVramGb` has the same lines); turbo stays the
 * owner's own pick there.
 */
const GPU_SPEECH_MIN_VRAM_GB = 11;
/** From this much video memory a card carries a brain (config/chat-tiers.json `gpuMinTotalGb`), so no ear is planned on it below the line above. */
const GPU_BRAIN_MIN_VRAM_GB = 3.5;
/** The video memory from which the small ear runs at float16. */
const GPU_SMALL_FP16_MIN_VRAM_GB = 3;
/**
 * The TOTAL video memory from which the SMALL ear runs on the GPU at int8_float16 (about 1 GB of weights and buffers).
 * Below it speech stays on the CPU.
 */
const GPU_SPEECH_SMALL_MIN_VRAM_GB = 1.2;
/** The total video memory from which large-v3-turbo runs at float16; below it int8_float16 leaves the room to the brain's window. */
const GPU_TURBO_FP16_MIN_VRAM_GB = 30;
/** Total RAM from which a PC counts as a 16 GB PC (Windows reports 15.8 GB, an integrated GPU may keep a little). */
const SIXTEEN_GB_TIER = 15;
/**
 * The speech RAM cap by PC size: 4 GB below 15 GB (8 GB is the floor), 5 GB from 15 GB (a 16 GB PC), 8 GB from 30 GB and 12 GB from 60 GB. kernel/stt.py and hardware-profile.ts carry the same steps.
 */
const SPEECH_CAP_STEPS = [
  [60, 12],
  [30, 8],
  [15, 5],
];
function speechCapGb(total) {
  for (const [from, cap] of SPEECH_CAP_STEPS) if (total >= from) return cap;
  return SPEECH_CAP_GB;
}
/** The turbo size a measured CPU promotion may give the live ear, and the line a PC must clear (kernel/stt.py `cpu_promotion_ok`). */
const CPU_PROMOTION_SIZE = "large-v3-turbo";
const CPU_PROMOTION = Object.freeze({ minRamGb: 24, minCores: 8, maxRtf: 0.5 });
/** Total RAM a GPU PC needs for the turbo ear on the card (the weights live in video memory; the load needs a little RAM). */
const GPU_TURBO_MIN_RAM_GB = 8;
/** Windows reports a little under the nominal memory (an 8 GB PC about 7.7 GB): every `8 GB` line below is drawn with the one slack of config/setup-thresholds.json. */
const nominalGb = (gb) => gb * thresholds.load().ramSlack;
/** The lowest compute capability CTranslate2 runs int8 on (dp4a), and the one from which it runs float16 and int8_float16. */
const CC_INT8_MIN = 6.1;
const CC_FP16_MIN = 7.0;
/** The lowest compute capability the CUDA 12 libraries are installed for (electron/setup-plan.cjs `cudaLibs`). */
const CC_LIBS_MIN = 7.5;
/** Threads of the final reader: the same share as kernel/voice_budget.py `steady("asr_final")` (cap 6, one core for the audio group). */
function asrFinalThreads(cores) {
  return Math.max(1, Math.min(6, Math.floor(cores) - 1));
}
/** The TOTAL video memory large-v3 asks before it is even offered on the GPU (loaded only when the owner picks it). */
const LARGE_V3_MIN_VRAM_GB = 8;
/** The resident memory a speech size needs with the voice and the two helpers loaded beside it (from the manifest). */
function residentNeedGb(size) {
  const gbOf = (id) => manifestOf(id)?.minRamGb || 0;
  return round1(
    gbOf(STT_CATALOG[size]) + gbOf("friday-live-voice") + gbOf("silero-vad") + gbOf("smart-turn"),
  );
}
const LANGUAGE_PACKS = ["voice-pack-english", "voice-pack-hindi", "voice-pack-hinglish"];
const IDLE_UNLOAD_MS = { lite: 180_000, balanced: 600_000, quality: 900_000 };

const round1 = (value) => Math.round(value * 10) / 10;

/**
 * The PC class the listening plan reads (src/lib/friday/voice-engine/audio-plan.ts `classifyPc`, the same lines): weak
 * (a low-class processor, 4 threads or fewer, or under 8 GB nominal), strong (a high-class processor or a GPU, 8 threads
 * or more and 16 GB nominal, each unknown reading allowed), standard otherwise, unknown when nothing was read. One rule
 * for what setup fetches and what the plan runs, so the planned cleaner is the one the listening plan picks first.
 */
function listeningPcClass({ cpuClass = null, threads = null, ramGb = null, gpu = null } = {}) {
  if (cpuClass === null && threads === null && ramGb === null) return "unknown";
  if (
    cpuClass === "low" ||
    (threads !== null && threads <= 4) ||
    (ramGb !== null && ramGb < nominalGb(8))
  )
    return "weak";
  const strong =
    (cpuClass === "high" || gpu === true) &&
    (threads === null || threads >= 8) &&
    (ramGb === null || ramGb >= nominalGb(16));
  return strong ? "strong" : "standard";
}

/**
 * The voice extras a fresh setup plans on this PC (see OPTIONAL_PLAN_FALLBACKS): exactly ONE item per job, the best this
 * PC carries, and nothing that has no consumer by default.
 *   Roman Hinglish ear   hinglish-ear-pro when the tier plans it and the speech budget carries it, else hinglish-ear (Swift)
 *   noise clean-up       the cleaner the listening plan picks first for this PC class (audio-plan.ts): DPDFNet2 on a strong
 *                        PC, GTCRN (0.5 MB) on every other
 *   speaker check        speaker-wespeaker (owner versus another voice, kernel/voice_enroll.py and kernel/ear_scene.py)
 *   English final        the tier's English ear (parakeet on the CPU tiers; the live Whisper ear on G6), never on the lite
 *                        profile, where the tiny English ear of voiceInstallPlan serves instead
 *   CPU promotion        the large-v3-turbo weights the bench opens, only while the bench is pending
 * Not planned (on demand from the Models page or their setting, each a duplicate job or off by default): the Hindi Whisper
 * backup (the Hindi ear is essential, the backup reads only when it is missing), the light Hindi voice (Supertonic 3 speaks
 * Hindi; voice.hindiLightVoice is off by default), and the mixed-script Trelis ear (voice.hinglishEar is off by default).
 * RNNoise is not planned: nothing ships or runs it. `hardware-profile.ts` `optionalPlanFor` is the same table.
 */
function optionalPlanFor(
  _total,
  speechBudgetGb,
  benchCandidate = false,
  tierIds = [],
  profile = "balanced",
  pcClass = "standard",
) {
  const fits = (id) => (manifestOf(id)?.minRamGb ?? Infinity) <= speechBudgetGb;
  const tier = tierIds.filter(
    (id, at) =>
      tierIds.indexOf(id) === at && fits(id) && !(profile === "lite" && id === "parakeet-ear"),
  );
  const ids = [];
  if (!tier.includes("hinglish-ear-pro")) ids.push("hinglish-ear");
  ids.push(pcClass === "strong" ? "denoise-dpdfnet" : "denoise-gtcrn");
  ids.push("speaker-wespeaker");
  if (benchCandidate) ids.push(STT_CATALOG[CPU_PROMOTION_SIZE]);
  for (const id of tier) if (!ids.includes(id)) ids.push(id);
  return ids;
}

/* ---------------------------------------------------------------- the speech plan per language and tier
 * One table, decided by TOTAL RAM and TOTAL video memory only (never a free reading, never what the chat models hold):
 *   T8   CPU, 8 to 15 GB (the floor)      T16  CPU, 15 to 30 GB      T32  CPU, 30 GB and up
 *   G6   a verified NVIDIA card (CUDA 12 libraries found) with 11 GB or more of video memory (the ear beside the brain)
 *   AMD and Intel cards, a card below 11 GB and an NVIDIA card without the verified runtime follow the CPU tier of their RAM
 *   (whisper.cpp with Vulkan has no runner yet), and a failed CUDA load still retries on the CPU (kernel/stt.py).
 * Every cell is `{ id, device, compute }`: `id` is the catalog id of the pinned model (`STT_CATALOG` for the Whisper sizes).
 * `hardware-profile.ts` `speechTierPlan` is the same table; core/__tests__/voice-tier-plan.test.ts keeps them equal.
 */
const T16_MIN_RAM_GB = SIXTEEN_GB_TIER;
const T32_MIN_RAM_GB = 30;
const G6_MIN_VRAM_GB = GPU_SPEECH_MIN_VRAM_GB;
const NO_GPU_TEXT = "no GPU available";

const cell = (id, device = "cpu", compute = "int8") => ({ id, device, compute });
const ccOf = (gpuInfo) => (Number(gpuInfo?.computeCap) > 0 ? Number(gpuInfo.computeCap) : null);
/** The compute type on the card from its compute capability (CTranslate2 quantization table): float16 and int8_float16 from 7.0, int8_float32 on 6.1 to 6.9. */
function gpuComputeFor(vram, fp16From, cc) {
  if (cc !== null && cc !== undefined && cc < CC_FP16_MIN) return "int8_float32";
  return vram >= fp16From ? "float16" : "int8_float16";
}
const gpuCell = (id, vram, fp16From, cc = null) =>
  cell(id, "cuda", gpuComputeFor(vram, fp16From, cc));

/** Why a GPU-only item is skipped on this PC: `no GPU available` when there is no adapter at all. */
function gpuSkipReason(vram, gpuInfo) {
  const hasGpu = vram > 0 || !!gpuInfo?.name;
  if (!hasGpu) return NO_GPU_TEXT;
  if (gpuInfo?.cudaRuntimeReady !== true)
    return `${NO_GPU_TEXT} for this model (it needs an NVIDIA card with the CUDA 12 libraries verified; ${gpuInfo?.name || "the card found"} is not used for it)`;
  return `${NO_GPU_TEXT} for this model (it needs an NVIDIA card with ${G6_MIN_VRAM_GB} GB of video memory or more, this one has ${vram} GB)`;
}

/** The tier code in the words of the PC it stands for (the code itself is plan data, never printed). */
const SPEECH_TIER_WORDS = {
  G6: `an NVIDIA card with ${G6_MIN_VRAM_GB} GB of video memory or more`,
  T32: "30 GB of memory or more",
  T16: "15 to 30 GB of memory",
  T8: "8 to 15 GB of memory",
};

/**
 * One plain sentence for the voice this PC speaks with: the first voice, what takes over when it cannot speak, and what in
 * this PC set the listening models. No internal tier code.
 */
function speakingVoiceLine(speechTier) {
  const chain = Array.isArray(speechTier?.tts?.chain) ? speechTier.tts.chain : [];
  const [first, ...rest] = chain;
  const name = (link) =>
    link.id === "windows-sapi"
      ? `${link.id} (the Windows voice)`
      : `${link.id} (${fridayNameOf(link.id) || "FRIDAY Voice"})`;
  const why = SPEECH_TIER_WORDS[speechTier?.tier];
  return `speaking voice: ${first ? name(first) : "none"}${
    rest.length ? `; ${rest.map(name).join(", then ")} takes over only if it cannot speak` : ""
  }${why ? `. This PC has ${why}, which sets the listening models, not the voice` : ""}`;
}

function speechTierPlan(total, vram, gpuInfo, choice) {
  const ramTier = total >= T32_MIN_RAM_GB ? "T32" : total >= T16_MIN_RAM_GB ? "T16" : "T8";
  const big = ramTier !== "T8";
  const cc = ccOf(gpuInfo);
  const g6 = choice.gpuUsable === true && vram >= G6_MIN_VRAM_GB;
  const swift = cell("hinglish-ear");
  const collabora = cell("hindi-fallback-ear");
  const fastEnglish = cell(STT_CATALOG.base);
  // The CPU tiers carry the ears by the speech budget: from 15 GB the full set; an 8 to 15 GB PC (speech budget 2.7 to 4 GB, one
  // recogniser resident beside the voice (0.5 GB) and the helpers (0.3 GB)) keeps parakeet (1.2 GB) and the streaming ear (1.8 GB)
  // but takes the light Roman Hinglish and mixed ears, because the 2 GB and 3.2 GB ones would take the whole budget.
  // A card only changes the device.
  const stt = {
    english: {
      fast: fastEnglish,
      best: g6
        ? cell(STT_CATALOG[choice.size], choice.device, choice.compute)
        : cell("parakeet-ear"),
      ...(ramTier === "T32" && !g6 ? { alt: cell(STT_CATALOG["large-v3-turbo"]) } : {}),
    },
    hindi: {
      fast: collabora,
      // hindi-vaani-ear stays a registered candidate: no kernel loader reads it (whisper_ears.choose has no branch, the repo
      // has no tokenizer.json), so the plan never schedules its download. The GPU tier keeps the Hindi ear already installed.
      best: cell("hindi-ear"),
    },
    romanHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-pro", vram, GPU_TURBO_FP16_MIN_VRAM_GB, cc)
        : big
          ? cell("hinglish-ear-pro")
          : swift,
      ...(big || g6 ? { gate: { kind: "rtf", maxRtf: 1.0, fallback: "hinglish-ear" } } : {}),
    },
    mixedHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-trelis", vram, GPU_TURBO_FP16_MIN_VRAM_GB, cc)
        : big
          ? cell("hinglish-ear-trelis")
          : collabora,
    },
    streaming: cell(STREAM_EAR_ID),
    languageAuto: { id: "script-ratio-lid", streamingLid: STREAM_EAR_ID },
  };
  // The voice chain this PC plans: FRIDAY Voice Live, then FRIDAY Voice (Supertonic 3), then Windows SAPI. Kokoro and its eSpeak NG data are not
  // planned (no working runner: `budgetFor` records that in `decisions`); their pins and the product code stay.
  const tts = {
    chain: [
      { id: "friday-live-voice", role: "first", label: "Hinglish and English, live" },
      { id: "supertonic-3", role: "second", label: "Roman Hinglish" },
      { id: "windows-sapi", role: "last resort" },
    ],
    fastVoice: "hindi-light-tts",
    frontend: {
      id: "roman-hinglish-frontend",
      state: pins.planPinFor("lekhani-hi")?.wired ? "wired" : "planned",
      pin: "lekhani-hi",
      steps: [
        "roman-vs-english word id",
        "roman Hindi words to Devanagari",
        "numbers and dates read out",
      ],
      note: "kernel/voice_text_frontend.py converts Roman Hinglish text before a voice speaks it",
    },
  };
  // Slow or heavy voices are never fetched by setup: the owner installs them from the Models page.
  const onDemand = [
    { id: "inaya", runner: "torch", reason: "torch voice, never fetched by setup" },
    {
      id: "piper-hi-in",
      runner: "onnx",
      reason: "non-commercial licence, the owner accepts it first",
    },
  ];
  const gpuOnly = [
    { id: "indic-parler-tts", runner: "torch", reason: "torch voice, never fetched by setup" },
    { id: "indicf5", runner: "torch", reason: "torch voice, never fetched by setup" },
  ];
  const skipped = [];
  if (g6) onDemand.push(...gpuOnly);
  else {
    const reason = gpuSkipReason(vram, gpuInfo);
    for (const id of ["gpu-speech-large", "indic-parler-tts", "indicf5"])
      skipped.push({ id, reason });
  }
  return {
    tier: g6 ? "G6" : ramTier,
    ramTier,
    gpuClass: g6 ? "nvidia-ear-and-brain" : vram > 0 || gpuInfo?.name ? "other-gpu" : "none",
    stt,
    tts,
    onDemand,
    skipped,
  };
}

/**
 * The pinned catalog ids a tier adds to the optional install list (RAM-checked and disk-checked by the caller). The
 * mixed-script cell stays plan data and is not fetched: no route uses it unless the owner turns voice.hinglishEar on,
 * and that setting installs it on demand.
 */
function tierOptionalIds(plan) {
  const ids = [];
  for (const cellRow of [plan.stt.english.best, plan.stt.hindi.best, plan.stt.romanHinglish.best]) {
    if (cellRow && !Object.values(STT_CATALOG).includes(cellRow.id) && !ids.includes(cellRow.id))
      ids.push(cellRow.id);
  }
  return ids;
}

/**
 * Why each thing this PC could have been offered is not in its plan, kept as a quiet record for the Doctor (never printed
 * as a row): `{ id, role, reason }`. The plan itself says only what this PC gets and why.
 */
function planDecisions({ device, size, promotion, speechTier, total }) {
  const rows = [
    {
      id: "kokoro-82m",
      role: "not-planned",
      reason:
        "no working runner: sherpa-onnx ends the process on these graphs, so FRIDAY Voice (Supertonic 3) then Windows SAPI speak",
    },
    {
      id: "espeak-ng-data",
      role: "not-planned",
      reason:
        "GPL data that sherpa-onnx 2.0.3 and newer no longer reads; it would be a separate downloaded process only when no neural voice can be placed",
    },
  ];
  if (promotion?.state === "stayed-small")
    rows.push({
      id: STT_CATALOG[CPU_PROMOTION_SIZE],
      role: "not-planned",
      reason: `the bench on this PC measured ${promotion.rtf} of real time, above the ${CPU_PROMOTION.maxRtf} line, so small stays the live ear`,
    });
  else if (!promotion && device === "cpu" && size !== CPU_PROMOTION_SIZE)
    rows.push({
      id: STT_CATALOG[CPU_PROMOTION_SIZE],
      role: "not-planned",
      reason: `a CPU PC needs ${CPU_PROMOTION.minRamGb} GB of RAM and ${CPU_PROMOTION.minCores} cores to bench large-v3-turbo; this PC has ${total} GB`,
    });
  for (const row of speechTier.skipped)
    rows.push({ id: row.id, role: "not-planned", reason: row.reason });
  return rows;
}

function budgetFor(totalRamGb, _freeRamGb, vramGb, gpuInfo = {}, options = {}) {
  // TOTAL memory decides (the owner's rule): the free figure is accepted for the old call shape and never changes the
  // plan; the kernel's load-time guards (kernel/stt.py) are where free memory is read, at run time.
  const notes = [];
  let total = Number(totalRamGb);
  if (!(total > 0)) {
    total = thresholds.load().ramFloorGb;
    notes.push(`the memory of this PC is unknown, so it is planned as the ${total} GB floor`);
  }
  const cpuThreads = Math.max(1, Math.floor(Number(options.cpuThreads) || 4));
  // 8 GB uses the low end of the owner's ranges, 16 GB and up the high end.
  const t = Math.min(1, Math.max(0, (total - 8) / 8));
  const baselineGb = 4 + 2 * t;
  const headroomGb = 1 + t;
  const byTotal = Math.max(0, total - baselineGb - headroomGb);
  const capGb = speechCapGb(total);
  const speechBudgetGb = round1(Math.min(capGb, byTotal));
  const need = residentNeedGb;
  notes.push(
    `memory policy: about ${round1(baselineGb)} GB for Windows, Electron and FRIDAY, up to ${capGb} GB for speech (${speechBudgetGb} GB here), ${round1(headroomGb)} GB kept free`,
  );

  // The card's TOTAL video memory decides, never a free reading: from 11 GB turbo beside the brain (int8_float16, float16
  // from 30 GB) on a PC with 8 GB of RAM or more; from 3.5 to 11 GB the brain needs the card and the ears run on the
  // processor; from 1.2 to 3.5 GB the small ear at int8_float16, below that the CPU table. The compute type follows the card's compute capability (CTranslate2:
  // float16 and int8_float16 need 7.0; 6.1 to 6.9 run int8_float32; below 6.1 the card is not used).
  const vram =
    Number(vramGb) > 0 ? Number(vramGb) : Number(gpuInfo?.vramGb) > 0 ? Number(gpuInfo.vramGb) : 0;
  const cc = ccOf(gpuInfo);
  const ccOk = cc === null || cc >= CC_INT8_MIN;
  // `cudaRuntimeReady` is the KERNEL's verdict (cuBLAS 12 and cuDNN 9 found, or installed by this same setup). When the
  // NVIDIA driver can run CUDA 12 and the libraries are on their way (setup installs them from PyPI with SHA-256 checks),
  // the GPU row is planned and marked deferred: it applies as soon as they load. A proof that failed never defers.
  const verified = gpuInfo?.cudaRuntimeReady === true;
  // A card that carries the brain and has no room for an ear beside it: the ears run on the processor.
  const brainsCard = vram >= GPU_BRAIN_MIN_VRAM_GB && vram < GPU_SPEECH_MIN_VRAM_GB;
  const deferred =
    !verified &&
    !brainsCard &&
    !gpuInfo?.proofFailed &&
    gpuInfo?.cudaDriverReady === true &&
    vram >= GPU_SPEECH_SMALL_MIN_VRAM_GB &&
    (cc === null || cc >= CC_LIBS_MIN);
  const usable = verified || deferred;
  const gpuFits = usable && ccOk && vram >= GPU_SPEECH_SMALL_MIN_VRAM_GB && !brainsCard;
  const turboFits = usable && ccOk && vram >= GPU_SPEECH_MIN_VRAM_GB;
  const weakCpu = options.cpuClass === "low";
  let device = "cpu";
  let size;
  let compute = "int8";
  if (turboFits && total >= nominalGb(GPU_TURBO_MIN_RAM_GB)) {
    device = "cuda";
    size = "large-v3-turbo";
    compute = gpuComputeFor(vram, GPU_TURBO_FP16_MIN_VRAM_GB, cc);
  } else {
    // Every supported PC (8 GB floor) listens with small on the CPU: its resident need (0.8 GB) fits the 3 GB speech budget of an 8 GB PC.
    size = "small";
    if (gpuFits) {
      device = "cuda";
      compute = gpuComputeFor(vram, GPU_SMALL_FP16_MIN_VRAM_GB, cc);
    }
    if (device === "cpu" && weakCpu && size === "small") {
      size = "base";
      notes.push(
        "a low-end processor listens with base, which keeps the reply inside the latency budget",
      );
    }
  }
  // A proof that ran a smaller size on the card because the planned one failed there puts that size on the GPU.
  const standIn = gpuInfo?.proofStandIn;
  if (
    device === "cuda" &&
    standIn &&
    standIn.planned === size &&
    standIn.model !== size &&
    ["tiny", "base", "small", "medium"].includes(standIn.model)
  ) {
    notes.push(`${size} did not run on the card, so ${standIn.model} listens on the GPU`);
    size = standIn.model;
    if (standIn.compute) compute = standIn.compute;
  }
  // A CPU PC with the RAM and the cores is promoted to large-v3-turbo int8 only by a MEASURED bench (kernel/cpu_bench.py:
  // a short clip, real-time factor at or below the line). Without a result the weights are planned for the bench and
  // small listens; a result above the line keeps small. The numbers are never assumed.
  let promotion = null;
  if (device === "cpu" && !weakCpu && size === "small") {
    const cores = Math.floor(Number(options.physicalCores)) || 0;
    if (total >= CPU_PROMOTION.minRamGb && cores >= CPU_PROMOTION.minCores) {
      const rtf = Number(options.cpuBench?.rtf);
      const base = {
        candidate: STT_CATALOG[CPU_PROMOTION_SIZE],
        minRamGb: CPU_PROMOTION.minRamGb,
        minCores: CPU_PROMOTION.minCores,
        maxRtf: CPU_PROMOTION.maxRtf,
      };
      if (Number.isFinite(rtf) && rtf > 0) {
        promotion = {
          state: rtf <= CPU_PROMOTION.maxRtf ? "promoted" : "stayed-small",
          rtf,
          ...base,
        };
        if (promotion.state === "promoted") size = CPU_PROMOTION_SIZE;
      } else promotion = { state: "pending-bench", ...base };
    }
  }
  if (!verified && gpuInfo?.proofFailed) {
    notes.push(
      `${gpuInfo?.name || "a GPU"} was found but ${gpuInfo.proofFailed}, so speech stays on the CPU in int8`,
    );
  } else if (brainsCard && ccOk && (verified || gpuInfo?.cudaDriverReady === true)) {
    notes.push(
      `the card's ${vram} GB of video memory go to the brain, so the ears run on the processor`,
    );
  } else if (deferred) {
    notes.push(
      `${gpuInfo?.name || "the GPU"} carries speech (${size} ${compute}) as soon as the CUDA 12 libraries (cuBLAS 12, cuDNN 9) are installed; setup installs them from PyPI with SHA-256 checks and this plan applies when they load; until then speech runs on the CPU`,
    );
  } else if (!verified && (vram > 0 || gpuInfo?.name)) {
    notes.push(
      `${gpuInfo?.name || "a GPU"} has no CTranslate2 speech runner on this PC, so speech runs on the CPU in int8 (the CUDA 12 libraries are installed by setup for NVIDIA cards with compute capability ${CC_LIBS_MIN} or higher)`,
    );
  } else if (device === "cuda") {
    notes.push(
      `GPU speech: the CUDA 12 libraries are verified and the card has ${vram} GB of video memory in total${compute === "int8_float16" ? `; ${size} runs at int8_float16 to fit` : ""}${compute === "int8_float32" ? `; compute capability ${cc} runs int8_float32` : ""}`,
    );
  } else if (verified) {
    notes.push(
      `the GPU has ${vram} GB of video memory in total, below the ${GPU_SPEECH_SMALL_MIN_VRAM_GB} GB GPU speech needs, so it stays on the CPU`,
    );
  }
  if (device === "cpu") {
    notes.push(
      promotion?.state === "promoted"
        ? `CPU only: large-v3-turbo int8 is the live ear (measured ${promotion.rtf} of real time on this PC, the line is ${CPU_PROMOTION.maxRtf})`
        : promotion?.state === "pending-bench"
          ? `CPU only: small int8 is the live ear; large-v3-turbo is fetched and measured once on this PC and becomes the live ear when it runs at ${CPU_PROMOTION.maxRtf} of real time or faster`
          : promotion?.state === "stayed-small"
            ? `CPU only: small int8 is the live ear (large-v3-turbo measured ${promotion.rtf} of real time here, above the ${CPU_PROMOTION.maxRtf} line)`
            : `CPU only: ${size} int8 is the live ear`,
    );
  }

  const ladder = ["tiny", "base", "small", "medium", "large-v3-turbo"];
  const allowedSizes = ladder.slice(0, ladder.indexOf(size) + 1);
  const profile =
    size === "small"
      ? "balanced"
      : device === "cuda" || size === CPU_PROMOTION_SIZE
        ? "quality"
        : "lite";
  const ear = STT_CATALOG[size];
  const hindiPunct = size !== "tiny" && profile !== "lite";
  // What a fresh setup fetches: the helpers, the primary ear, the voice, and the Hindi ear (with its punctuation model
  // when the budget is not the lite one).
  const wanted = [
    "silero-vad",
    "smart-turn",
    ear,
    "friday-live-voice",
    "supertonic-3",
    "hindi-ear",
    ...(hindiPunct ? ["hindi-punct"] : []),
  ];
  const install = wanted.filter((id, at) => wanted.indexOf(id) === at);
  const speechTier = speechTierPlan(total, vram, gpuInfo, {
    size,
    device,
    compute,
    gpuUsable: gpuFits,
  });
  const tierIds = tierOptionalIds(speechTier).filter((id) => !install.includes(id));
  const optionalInstall = optionalPlanFor(
    total,
    speechBudgetGb,
    promotion?.state === "pending-bench",
    tierIds,
    profile,
    listeningPcClass({
      cpuClass: options.cpuClass ?? null,
      threads: Number(options.cpuThreads) > 0 ? Math.floor(Number(options.cpuThreads)) : null,
      ramGb: Number(totalRamGb) > 0 ? Number(totalRamGb) : null,
      gpu:
        gpuInfo?.cudaDriverReady === true || gpuInfo?.cudaRuntimeReady === true || vram >= 4
          ? true
          : vram > 0 || gpuInfo?.name
            ? false
            : null,
    }),
  );
  const packs = VOICE_PACKS.filter((pack) => LANGUAGE_PACKS.includes(pack.id)).map((pack) => {
    const members = packMemberIds(pack, size);
    return {
      id: pack.id,
      install: members.filter((id) => install.includes(id)),
      // What the pack adds beyond the primary models: planned (`optionalInstall`) or kept for the Models page.
      optional: members.filter((id) => !install.includes(id)),
      skipped: [],
    };
  });
  const residents = [
    { role: "live-ear", id: ear, gb: manifestOf(ear)?.minRamGb ?? 0 },
    // One voice is held at a time: Supertonic is loaded only when it has to speak.
    { role: "voice", id: "friday-live-voice", gb: manifestOf("friday-live-voice")?.minRamGb ?? 0 },
    {
      role: "helpers",
      id: "silero-vad+smart-turn",
      gb: round1(
        (manifestOf("silero-vad")?.minRamGb ?? 0) + (manifestOf("smart-turn")?.minRamGb ?? 0),
      ),
    },
    ...(device === "cuda"
      ? []
      : [
          {
            role: "on-demand-ear",
            id: ear === STT_CATALOG.small ? "hinglish-ear" : STT_CATALOG.small,
            gb:
              manifestOf(ear === STT_CATALOG.small ? "hinglish-ear" : STT_CATALOG.small)
                ?.minRamGb ?? 0,
          },
        ]),
  ];
  return {
    profile,
    sttSize: size,
    sttDevice: device,
    sttCompute: compute,
    // The brain has this card, but a large size the owner picks himself still opens on it when there is room.
    ...(brainsCard && ccOk && verified ? { ownPickOnCard: true } : {}),
    ttsEngine: "supertonic",
    packs,
    install,
    optionalInstall,
    allowedSizes,
    maxResidentModels: 2,
    idleUnloadMs: IDLE_UNLOAD_MS[profile],
    // One thread source: the final reader's share of kernel/voice_budget.py (`steady("asr_final")`), which kernel/stt.py `cpu_threads` also uses.
    threads: asrFinalThreads(cpuThreads),
    speechBudgetGb,
    residents,
    speechTier,
    decisions: planDecisions({ device, size, promotion, speechTier, total }),
    notes,
    ...(promotion ? { cpuPromotion: promotion } : {}),
    // The libraries are on their way: the GPU row above is the plan; it applies when they load (`deferred`).
    ...(deferred
      ? (() => {
          const row = {
            needs: "cuda-runtime",
            vramGb: round1(vram),
            detail: `${gpuInfo?.name || "GPU"} found; installing the CUDA runtime libraries (cuBLAS 12, cuDNN 9); ${size} ${compute} on the GPU applies when they load`,
          };
          // `gpuUpgrade` is the older name the Models page and Doctor read.
          return { gpuDeferred: row, gpuUpgrade: row };
        })()
      : {}),
  };
}

function defaultNvidiaSmi() {
  return require("child_process").execFileSync(
    "nvidia-smi",
    ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
    { timeout: 4000, windowsHide: true, encoding: "utf8" },
  );
}

let smiCache = null;
const SMI_CACHE_MS = 60_000;

/**
 * The driver's card list without blocking the message loop. The first call (and one after 60 s) starts nvidia-smi
 * through an asynchronous execFile (on a laptop whose NVIDIA chip is asleep, the start can take seconds); the answer,
 * or its absence, is remembered. `cachedNvidiaSmi` is then the synchronous reader `probeHardware` takes in the main
 * process. `run(cmd, args, options, done)` is injectable for tests.
 */
function refreshNvidiaSmi({ run, now = Date.now } = {}) {
  if (smiCache && now() - smiCache.at < SMI_CACHE_MS) return Promise.resolve(smiCache.text);
  const exec = run || require("child_process").execFile;
  return new Promise((resolve) => {
    const done = (text) => {
      smiCache = { at: now(), text };
      resolve(text);
    };
    try {
      exec(
        "nvidia-smi",
        ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
        { timeout: 4000, windowsHide: true, encoding: "utf8" },
        (error, stdout) => done(error ? "" : String(stdout || "")),
      );
    } catch {
      done("");
    }
  });
}

/** The last answer of `refreshNvidiaSmi`; throws (no NVIDIA driver, as far as is known) when there is none. */
function cachedNvidiaSmi() {
  if (!smiCache || !smiCache.text) throw new Error("nvidia-smi has no answer");
  return smiCache.text;
}

/** Test hook: forget the remembered answer. */
function resetNvidiaSmiCache() {
  smiCache = null;
}

/** The most video memory a card may claim when its reading came only from `AdapterRAM`: a 32-bit number that wraps or clips. */
const ADAPTER_RAM_CAP_GB = 4;

/**
 * What the shared hardware reader (`deps.hardwareFacts`, see electron/hardware.cjs) found, or null when it is absent,
 * throws or answers asynchronously: the probe then keeps today's nvidia-smi-only read, so nothing breaks.
 */
function readFacts(deps) {
  if (typeof deps.hardwareFacts !== "function") return null;
  try {
    const facts = deps.hardwareFacts();
    return facts && typeof facts === "object" && typeof facts.then !== "function" ? facts : null;
  } catch {
    return null;
  }
}

const positive = (value) => (Number(value) > 0 ? Number(value) : 0);

/** A JSON record under `<root>/runtime` (the root, FRIDAY_ROOT or the paths module, in that order); null when unreadable. */
function readRuntimeRecord(root, name) {
  try {
    let file = "";
    if (root) file = path.join(root, "runtime", name);
    else if (process.env.FRIDAY_ROOT) file = path.join(process.env.FRIDAY_ROOT, "runtime", name);
    else {
      const paths = require("./friday-paths.cjs");
      if (paths.hasRoot()) file = path.join(paths.dir("runtime"), name);
    }
    if (!file) return null;
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

/** The GPU speech record setup writes (`<root>/runtime/gpu-smoke.json`, scripts/setup-python.cjs); null when unreadable. */
const readGpuSmoke = (root) => readRuntimeRecord(root, "gpu-smoke.json");

/**
 * The CPU bench of large-v3-turbo (`<root>/runtime/stt-cpu-bench.json`, written by kernel/cpu_bench.py): `{ rtf, at }` when
 * a record for the large-v3-turbo int8 ear measured on THIS PC (same physical cores, RAM within 2 GB) exists, else null.
 * `deps.cpuBench` (a record) is injectable for tests.
 */
function cpuBenchFor(deps, { cores, totalRamGb }) {
  const rec =
    deps.cpuBench !== undefined
      ? deps.cpuBench
      : readRuntimeRecord(deps.fridayRoot, "stt-cpu-bench.json");
  if (!rec || rec.model !== CPU_PROMOTION_SIZE || rec.compute !== "int8") return null;
  const rtf = Number(rec.rtf);
  if (!(rtf > 0) || !Number.isFinite(rtf)) return null;
  if (Number(rec.cores) !== cores || Math.abs(Number(rec.ramGb) - totalRamGb) > 2) return null;
  return { rtf, at: String(rec.at || "") };
}

const GPU_PROOF_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * Why the recorded GPU speech proof forbids promising GPU speech, or "" when it does not. Only a FRESH record that says
 * the libraries did not load, or that the speech model did not run on the card, blocks; no record, an old one, a proof
 * that stopped at the device, and a pass all leave the kernel's own verdict in charge.
 * `deps.gpuSmoke` (a record) and `deps.now` are injectable for tests.
 */
function gpuProofBlock(deps = {}) {
  const rec = deps.gpuSmoke !== undefined ? deps.gpuSmoke : readGpuSmoke(deps.fridayRoot);
  if (!rec) return "";
  const now = deps.now ?? Date.now();
  const fresh = (at) => {
    const age = now - Date.parse(at);
    return Number.isFinite(age) && age <= GPU_PROOF_MAX_AGE_MS && age >= -3600 * 1000;
  };
  if (rec.proof && rec.proof.ran !== false && rec.proof.ok === false && fresh(rec.proof.at)) {
    return `the GPU speech proof failed (${String(rec.proof.reason || "the speech model did not run on the card").slice(0, 120)})`;
  }
  if (rec.ok === false && fresh(rec.at))
    return `the GPU speech check failed (${String(rec.reason || "CUDA 12 libraries").slice(0, 120)})`;
  return "";
}

/**
 * True when setup proved GPU speech on this PC and the proof is fresh (GPU_PROOF_MAX_AGE_MS): the speech model ran on
 * the card (`gpu-smoke.json` proof ok at the model level), or setup's own kernel verdict said the CUDA 12 libraries are
 * there (`pc-measure.json` cudaVerdict ready). Read only when the live kernel verdict is unknown; a live "false" wins.
 * `deps.gpuSmoke`, `deps.pcMeasure` (records) and `deps.now` are injectable for tests.
 */
function recordedCudaPass(deps = {}) {
  const now = deps.now ?? Date.now();
  const fresh = (at) => {
    const age = now - Date.parse(at);
    return Number.isFinite(age) && age <= GPU_PROOF_MAX_AGE_MS && age >= -3600 * 1000;
  };
  const smoke = deps.gpuSmoke !== undefined ? deps.gpuSmoke : readGpuSmoke(deps.fridayRoot);
  const proof = smoke?.proof;
  if (proof && proof.ok === true && proof.level === "model" && fresh(proof.at)) return true;
  const pc =
    deps.pcMeasure !== undefined
      ? deps.pcMeasure
      : readRuntimeRecord(deps.fridayRoot, "pc-measure.json");
  const record = pc?.cudaVerdict;
  return Boolean(record && record.ready === true && fresh(record.at));
}

/**
 * The size that DID run on the card when the planned one did not: a fresh proof that passed with `plannedFailed` set
 * (kernel/gpu_proof.py: the planned weights were on disk and failed, a smaller size on disk ran). `{ planned, model,
 * compute }` or null; a stand-in that only means "the planned weights are not on disk yet" is not one.
 */
function gpuProofStandIn(deps = {}) {
  const rec = deps.gpuSmoke !== undefined ? deps.gpuSmoke : readGpuSmoke(deps.fridayRoot);
  const proof = rec?.proof;
  if (!proof || proof.ok !== true || proof.level !== "model" || !proof.plannedFailed) return null;
  const age = (deps.now ?? Date.now()) - Date.parse(proof.at);
  if (!(age <= GPU_PROOF_MAX_AGE_MS && age >= -3600 * 1000)) return null;
  const compute = ["float16", "int8_float16", "int8_float32"].includes(proof.compute)
    ? proof.compute
    : "";
  return proof.model && proof.plannedSize && proof.model !== proof.plannedSize
    ? { planned: String(proof.plannedSize), model: String(proof.model), compute }
    : null;
}

/**
 * What this PC has, from Node's own `os` (memory, processors), the answer Electron's `app.getGPUInfo("basic")` already
 * gave (pass it as `gpuInfo`), `nvidia-smi` for the video memory, and the shared detected facts (`deps.hardwareFacts`)
 * when given. Video memory is the largest trusted reading of the probes; when the chosen GPU row says its reading was
 * clipped (`gpus[].vramCapped === true`) it is never trusted above 4 GB. `cudaRuntimeReady` is true only when the caller
 * passes the kernel's own verdict (`deps.cudaRuntimeReady`: cuBLAS 12 and cuDNN 9 found). The facts' `cudaReady` is the
 * NVIDIA driver only and becomes `cudaDriverReady`, which never picks a GPU size. No GPU-name guess. No new package.
 */
function probeHardware(deps = {}) {
  const host = deps.os || require("os");
  const gb = (bytes) => round1(Number(bytes) / 1024 ** 3);
  const facts = readFacts(deps);
  // A recorded GPU proof that failed overrides the kernel's verdict: the plan never promises GPU speech it could not run.
  // A CUDA load that ended the app's own speech worker (`deps.cudaBlocked`, electron/stt.cjs) counts the same way.
  // `deps.ignoreGpuProof` is for the proof itself (it asks what the plan WOULD pick before any proof exists).
  const blockedByApp = deps.ignoreGpuProof === true ? "" : String(deps.cudaBlocked || "");
  const proofBlock =
    deps.ignoreGpuProof === true
      ? ""
      : blockedByApp
        ? `the GPU speech load ended the speech worker (${blockedByApp.slice(0, 120)})`
        : gpuProofBlock(deps);
  // `deps.cudaRuntimeReady === null` means the kernel was asked and could not answer in time: setup's fresh proof that
  // the speech model ran on this card (or setup's own kernel verdict) stands in, so the plan is the one setup proved.
  const verdict =
    deps.cudaRuntimeReady === true ||
    (deps.cudaRuntimeReady === null && deps.ignoreGpuProof !== true && recordedCudaPass(deps));
  const gpu = {
    name: "",
    vramGb: 0,
    vramFreeGb: undefined,
    source: "none",
    cudaRuntimeReady: verdict && !proofBlock,
    ...(proofBlock && (verdict || blockedByApp) ? { proofFailed: proofBlock } : {}),
    cudaDriverReady: facts?.cudaReady === true,
  };
  const standIn = deps.ignoreGpuProof === true ? null : gpuProofStandIn(deps);
  if (standIn && gpu.cudaRuntimeReady) gpu.proofStandIn = standIn;
  const devices = Array.isArray(deps.gpuInfo?.gpuDevice) ? deps.gpuInfo.gpuDevice : [];
  const device = devices.find((row) => row?.active) || devices[0];
  if (device?.deviceString) {
    gpu.name = String(device.deviceString);
    gpu.source = "electron";
  }
  if (facts) {
    const sources = Array.isArray(facts.sources) ? facts.sources.map(String) : [];
    const rows = Array.isArray(facts.gpus)
      ? facts.gpus.filter((row) => row && typeof row === "object")
      : [];
    const chosen = rows.find((row) => facts.gpuName && row.name === facts.gpuName) || rows[0];
    if (positive(chosen?.computeCap) > 0) gpu.computeCap = Number(chosen.computeCap);
    let factsVram = positive(facts.vramGb);
    if (chosen?.vramCapped === true) factsVram = Math.min(factsVram, ADAPTER_RAM_CAP_GB);
    if (factsVram > 0) {
      gpu.vramGb = round1(factsVram);
      gpu.source = sources.length ? sources.join("+") : "facts";
    }
    if (
      facts.vramFreeGb !== undefined &&
      facts.vramFreeGb !== null &&
      Number(facts.vramFreeGb) >= 0
    ) {
      gpu.vramFreeGb = round1(Number(facts.vramFreeGb));
    }
    if (!gpu.name && facts.gpuName) gpu.name = String(facts.gpuName);
  }
  // The shared facts already carry the card's memory when nvidia-smi was the source: asking the driver again would be
  // a second spawn of the same answer inside one measurement.
  const factsHaveSmi =
    Array.isArray(facts?.gpus) &&
    facts.gpus.some((row) => row?.vramSource === "nvidia-smi" && positive(row.vramGb) > 0);
  try {
    if (factsHaveSmi) throw new Error("measured already");
    const first = String((deps.nvidiaSmi || defaultNvidiaSmi)() || "")
      .split(/\r?\n/)
      .find((line) => line.trim());
    if (first) {
      const at = first.lastIndexOf(",");
      const mib = Number(first.slice(at + 1));
      if (at > 0 && mib > 0) {
        gpu.name = first.slice(0, at).trim();
        const smiGb = Math.round(mib / 1024);
        if (smiGb >= gpu.vramGb) {
          gpu.vramGb = smiGb;
          gpu.source = "nvidia-smi";
        }
      }
    }
  } catch {
    /* no NVIDIA driver on this PC: the GPU stays unused */
  }
  if (gpu.vramFreeGb === undefined) delete gpu.vramFreeGb;
  else gpu.vramFreeGb = Math.min(gpu.vramFreeGb, gpu.vramGb || gpu.vramFreeGb);
  const totalRamGb = positive(gb(host.totalmem())) || positive(facts?.ramGb);
  const freeRamGb = positive(gb(host.freemem())) || positive(facts?.ramFreeGb);
  const physicalCores =
    Math.floor(positive(facts?.cpu?.physicalCores) || positive(facts?.physicalCores)) || 0;
  const cpuBench = physicalCores ? cpuBenchFor(deps, { cores: physicalCores, totalRamGb }) : null;
  return {
    totalRamGb,
    freeRamGb,
    cpuThreads: host.cpus().length,
    ...(physicalCores ? { physicalCores } : {}),
    ...(cpuBench ? { cpuBench } : {}),
    platform: host.platform(),
    ...(typeof facts?.cpuClass === "string" && facts.cpuClass ? { cpuClass: facts.cpuClass } : {}),
    gpu,
  };
}

/** The budget of this PC, in one call for setup, Doctor and the Models page. */
function budgetForProbe(probe, options = {}) {
  return budgetFor(probe.totalRamGb, probe.freeRamGb, probe.gpu.vramGb, probe.gpu, {
    cpuThreads: probe.cpuThreads,
    ...(probe.cpuClass ? { cpuClass: probe.cpuClass } : {}),
    ...(probe.physicalCores ? { physicalCores: probe.physicalCores } : {}),
    ...(probe.cpuBench ? { cpuBench: probe.cpuBench } : {}),
    ...options,
  });
}

/**
 * The live streaming ear under `voice.streamEngine` "auto" (the shipped default): on only when this PC has at least
 * 4 cores AND a self-bench of the ear (10 synthetic chunks of 320 ms, kernel/stream_ear.py
 * `self_bench`) computes a chunk in 160 ms or less at the 95th percentile, half of real time. A named engine is the
 * owner's choice and is never gated; "off" is always off. electron/stt.cjs stores the bench and re-runs it when the
 * hardware facts change.
 */
const STREAM_AUTO = Object.freeze({
  minCores: 4,
  benchChunks: 10,
  chunkMs: 320,
  p95LimitMs: 160,
});

/**
 * The hardware half of the "auto" rule: `{ eligible, reason, detail }`, reason `ok` or `few-cores`. Memory is not a gate: every
 * supported PC has the 8 GB floor (a smaller one stops at setup) and the load manager guards the memory at run time, so only the cores and the measured speed decide.
 */
function streamAutoHardware(facts = {}) {
  const cores = Math.floor(Number(facts.cores));
  if (!(cores >= STREAM_AUTO.minCores)) {
    const known = cores > 0 ? String(cores) : "an unknown number of";
    return {
      eligible: false,
      reason: "few-cores",
      detail: `the live streaming ear stays off: this PC has ${known} processor cores, it needs ${STREAM_AUTO.minCores}`,
    };
  }
  return { eligible: true, reason: "ok", detail: "" };
}

/** The bench half: a measured 95th-percentile chunk time within the limit. Anything unmeasured is not a pass. */
function streamAutoBenchPassed(p95Ms) {
  return (
    typeof p95Ms === "number" &&
    Number.isFinite(p95Ms) &&
    p95Ms >= 0 &&
    p95Ms <= STREAM_AUTO.p95LimitMs
  );
}

/** One size text: decimal, one decimal (`234.2 MB`), the same as scripts/console-table.cjs `formatBytes` (electron never imports scripts/). */
const mb = (bytes) => {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1000) return `${Math.round(value)} B`;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 1;
  let scaled = value / 1000;
  while (unit < units.length - 1 && Math.round(scaled * 10) / 10 >= 1000) {
    scaled /= 1000;
    unit += 1;
  }
  return `${scaled.toFixed(1)} ${units[unit]}`;
};

/** An upper bound for the English streaming speech download, used only when the file set is unknown (its real size is the set's). */
const MOONSHINE_DISK_BYTES = 100 * 1024 ** 2;

/**
 * File sets: a model that is several single files from the publisher's own host (no Hugging Face repository to pin by
 * revision), each file pinned by url, SHA-256 and bytes and fetched through the same downloader. `moonshine-en` is
 * English streaming speech (Moonshine tiny streaming, MIT; the publisher's README says the English speech models are
 * MIT, the exceptions are the non-English ones) in `<root>/models/moonshine-en`, the folder `kernel/stt.py`
 * `moonshine_model_dir` reads. The nine files are the list the moonshine-voice 0.1.6 package itself downloads for
 * `get_model_for_language("en", TINY_STREAMING)`: read from that Windows wheel's native library and from the CDN on
 * 2026-11-28, every file fetched and hashed here. The folder name `quantized_26_11_02` belongs to that package version,
 * so the pin moves with `moonshine-voice` in kernel/requirements-capabilities.txt. The publisher's Hugging Face copy
 * of the CDN (`moonshine-ai/moonshine-voice-assets`) holds `quantized_26_11_07` only, a newer set a newer package
 * would ask for, so it is NOT a second source of these bytes and none is listed.
 * Not in `modelRegistry` yet: the Models page catalog and the Install Manager rows read the registry, and
 * `src/lib/friday/model-catalog.ts` must grow the same row first.
 */
const MOONSHINE_BASE = "https://download.moonshine.ai/model/tiny-streaming-en/quantized_26_11_02";
const FILE_SETS = [
  {
    id: "moonshine-en",
    label: "FRIDAY Ear Live English",
    // The model folder the pinned package asks for (the last part of MOONSHINE_BASE): the version the install record keeps.
    version: path.basename(MOONSHINE_BASE),
    package: "moonshine-voice 0.1.6",
    kind: "stt",
    dir: ["models", "moonshine-en"],
    license: "MIT",
    firewallClass: "local",
    optional: true,
    fallback: "faster-whisper (the speech model of today)",
    files: [
      ["adapter.ort", 1319616, "c5f9f7cc98c27a965d8e200816f7e5c07b892712bb30cf07444bbde4ffd38199"],
      ["cross_kv.ort", 1287504, "5f68900da4ea20f40fbe67bbec36399f0d47faedbd7198b29abd9dc5f472ef9f"],
      [
        "decoder_kv.ort",
        32748720,
        "6564f2c9a19de44195a53e336e07d05108f14babab57105d623bb68b79572d75",
      ],
      [
        "decoder_kv_with_attention.ort",
        32676624,
        "24181780a1cec49516390213fd3cb10261d8dbc0efd52f36bd51b2ae001e761c",
      ],
      ["encoder.ort", 7675392, "617e403b2aae48f2474e0b148bf835deb9510bc8692efeabfe27203959a3256e"],
      [
        "frontend.model.ort",
        23392,
        "5662679f0e5758646d8eade3bc4b5d9ebda875feb6e696c0cc5f1a08fea2219e",
      ],
      [
        "frontend.weights.ort",
        2093416,
        "55c91d7efab9f7506d7d753131cba72145ff016be3447319fe414a31e13f25b4",
      ],
      [
        "streaming_config.json",
        509,
        "74fe5ddebd63b17caf59e8a3b18c17547ff7bce1642050edbb1c3962674f8950",
      ],
      ["tokenizer.bin", 249974, "6884b35fd6377d4c4d32336a0bc152f36b64d1e45b6503683cdc238250a8472d"],
    ].map(([file, bytes, sha256]) => ({
      file,
      sha256,
      bytes,
      url: `${MOONSHINE_BASE}/${file}`,
    })),
  },
];

/** The file sets, with the bytes and the licence: `[{ id, label, kind, dir, license, optional, fallback, files, diskBytes }]`. */
function fileSets() {
  return FILE_SETS.map((set) => ({
    ...set,
    dir: [...set.dir],
    files: set.files.map((file) => ({ ...file })),
    diskBytes: set.files.reduce((sum, file) => sum + file.bytes, 0),
  }));
}

/** True when every file of a set is on disk at its pinned size (`deps.sizeOf` stands in for the disk). */
function fileSetReady(root, id, deps = {}) {
  const set = FILE_SETS.find((row) => row.id === id);
  if (!root || !set) return false;
  const at = (file) => path.join(root, ...set.dir, file.file);
  // `deps.sizeOf` checks the pinned size; `deps.exists` alone (a plan's stand-in for the disk) checks presence.
  if (!deps.sizeOf && typeof deps.exists === "function")
    return set.files.every((file) => deps.exists(at(file)));
  const sizeOf = deps.sizeOf || ((file) => (fs.existsSync(file) ? fs.statSync(file).size : -1));
  return set.files.every((file) => sizeOf(at(file)) === file.bytes);
}

/**
 * One download job per file of a set, in the shape of the other pinned helper jobs: `job.modelId` is the set id and
 * `job.dir` the models folder, so the downloader's url source writes `<root>/models/<id>/<file>`. Each source carries the
 * pinned SHA-256 and size, so a wrong file is refused. A failure is a note that names the fallback (`optional`).
 */
function fileSetJobs(root, id) {
  const set = FILE_SETS.find((row) => row.id === id);
  if (!root || !set) return [];
  return set.files.map((file) => ({
    id: `${set.id}/${file.file}`,
    kind: "voice-model",
    optional: set.optional === true,
    fallback: set.fallback,
    approxBytes: file.bytes,
    ready: path.join(root, ...set.dir, file.file),
    job: {
      modelId: set.id,
      dir: path.join(root, "models"),
      sources: [
        {
          kind: "url",
          url: file.url,
          sha256: file.sha256,
          bytes: file.bytes,
          label: "Moonshine (publisher's own download host, pinned SHA-256)",
        },
      ],
    },
  }));
}

/**
 * Why a big speech size (medium, large-v3-turbo, large-v3) is not loaded on its own here, in words that are true for
 * this PC: no usable GPU, CUDA libraries not verified, too little TOTAL video memory or RAM, or the owner's own pick.
 */
function bigSizeReason(size, probe, budget) {
  const gpu = isRecordish(probe?.gpu) ? probe.gpu : {};
  const card = Number(gpu.vramGb) > 0 ? Number(gpu.vramGb) : 0;
  // The card's TOTAL video memory is what speech may use (the chat models are never subtracted).
  const vram = card;
  const total = Number(probe?.totalRamGb) || 0;
  const tail = "install it from the Models page";
  if (budget.sttDevice === "cuda" && size === "large-v3")
    return vram >= LARGE_V3_MIN_VRAM_GB
      ? `large-v3 is loaded only when chosen in Settings (large-v3-turbo is the GPU ear here); ${tail}`
      : `large-v3 needs ${LARGE_V3_MIN_VRAM_GB} GB of video memory, this GPU has ${vram} GB; ${tail}`;
  if (!(vram > 0) && !gpu.name)
    return `not loaded automatically on a CPU-only PC (no usable GPU); ${tail}`;
  if (gpu.cudaRuntimeReady !== true)
    return `not loaded automatically: the CUDA 12 libraries (cuBLAS 12, cuDNN 9) are not verified on ${gpu.name || "this GPU"}; ${tail}`;
  if (size === "large-v3" && vram < LARGE_V3_MIN_VRAM_GB)
    return `large-v3 needs ${LARGE_V3_MIN_VRAM_GB} GB of video memory, this GPU has ${vram} GB; ${tail}`;
  if (vram >= GPU_BRAIN_MIN_VRAM_GB && vram < GPU_SPEECH_MIN_VRAM_GB)
    return `not loaded automatically: the brain needs the ${vram} GB of this card (from ${GPU_SPEECH_MIN_VRAM_GB} GB both fit); ${tail}`;
  if (vram < GPU_SPEECH_MIN_VRAM_GB)
    return `not loaded automatically: it needs ${GPU_SPEECH_MIN_VRAM_GB} GB of video memory, this GPU has ${vram} GB; ${tail}`;
  if (total < SIXTEEN_GB_TIER)
    return `not loaded automatically: it needs a 16 GB PC, this one has ${total} GB of RAM; ${tail}`;
  return `not loaded automatically on this PC; ${tail}`;
}

const isRecordish = (value) => Boolean(value) && typeof value === "object";

/** The speech sizes besides the planned ear that a setup keeps: the lite fallback, and small beside a GPU-sized ear. */
function extraSizesFor(primary) {
  const above = SIZE_ORDER.indexOf(primary) > SIZE_ORDER.indexOf("small");
  return [...(primary === "tiny" ? [] : ["tiny"]), ...(above ? ["small"] : [])];
}

/** True when the tiny English ear is this PC's English final: the lite profile or a low-end processor (no parakeet planned). */
function englishTinyEarPlanned(budget, probe) {
  return (
    (budget?.profile === "lite" || probe?.cpuClass === "low") &&
    !(budget?.optionalInstall || []).includes("parakeet-ear")
  );
}

/**
 * Whether a setup on this PC fetches the streaming ear, from the same budget: `{ state, reason }` with state `on-disk`
 * (a verified copy is reused, never fetched again), `download`, or `skipped` with the reason. Never on the lite profile,
 * a low-end processor or a speech budget (from TOTAL RAM, never free RAM) below the ear's recommended RAM, and never
 * while the line waits (`waitReason`: metered, on battery, heavy load, from electron/setup-plan.cjs). The disk is checked by the caller.
 */
function streamEarDecision(budget, probe, options = {}) {
  const facts = manifestOf(STREAM_EAR_ID);
  if (!facts) return null;
  if (options.onDisk === true) return { state: "on-disk", reason: "" };
  const skip = (reason) => ({ state: "skipped", reason });
  if (budget.profile === "lite")
    return skip(
      "the lite voice profile keeps the streaming ear off; install it from the Models page if you want it",
    );
  if (probe?.cpuClass === "low")
    return skip(
      "a low-end processor keeps the streaming ear off; install it from the Models page if you want it",
    );
  if (facts.recommendedRamGb > budget.speechBudgetGb)
    return skip(
      `not enough RAM: the streaming ear wants ${facts.recommendedRamGb} GB, the speech budget here is ${budget.speechBudgetGb} GB`,
    );
  const wait = typeof options.waitReason === "string" ? options.waitReason.trim() : "";
  if (wait)
    return skip(
      `a ${mb(facts.diskBytes)} download waits: ${wait}; install it from the Models page later`,
    );
  return { state: "download", reason: "" };
}

/**
 * Why a derived ear is not planned as a download: it installs only from its pinned community conversion, so with none pinned
 * nothing can be fetched and it is offered on the Models page (a skipped row, no job, no failed board row, no notice) instead
 * of a download that fails on every PC. "" for every other model. One rule for the essential and the optional plan loops.
 */
function unpinnedEarReason(catalogId, deps = {}) {
  return derivedEar(catalogId) && !communityEarPlan(catalogId, deps)
    ? "no pinned conversion is known for it; FRIDAY > Install Manager / Models installs it once one is pinned"
    : "";
}

/**
 * What a fresh setup does about the voice on THIS PC, from the probe: which pinned models are fetched, which are already
 * on disk, which are skipped and why, and what stays optional on demand. Pure: `deps.exists` and `deps.statfs` stand in
 * for the disk, so a test needs no hardware. The essentials (the two helpers, the primary ear, the voice) are always
 * planned; the optional ones (the Hindi ear and punctuation) are skipped, with the reason, when the RAM budget or the
 * disk (1.3 times the bytes) cannot carry them. The streaming ear is decided apart (`streamEarDecision`, `streamEar`);
 * `deps.waitReason` says why a big download must wait here. `lines` is the text setup and `--dry-run` print.
 */
function voiceInstallPlan(root, probe, deps = {}) {
  const exists = deps.exists || (() => false);
  // `deps.llmResidentVramGb` (the old chat-share input) is accepted and ignored: the card's total decides.
  const budget = budgetForProbe(probe);
  const found = voiceModelsOnDisk(root, exists);
  const onDisk = new Set(found.map((row) => row.catalogId));
  // A model already here is named with the bytes it really holds (`deps.sizeOf`: the resolved helper file, the pinned files
  // of a folder), the size its KEPT board row prints; without `sizeOf`, or when it cannot be measured, the manifest's.
  const measured = (item) => {
    if (item.state !== "on-disk") return;
    const bytes = onDiskBytes(
      found.find((row) => row.catalogId === item.id),
      deps.sizeOf,
    );
    if (bytes > 0) item.bytes = bytes;
  };
  const essential = new Set([
    "silero-vad",
    "smart-turn",
    STT_CATALOG[budget.sttSize],
    "supertonic-3",
  ]);
  const items = [];
  let planned = 0;
  for (const id of budget.install) {
    const facts = manifestOf(id);
    const item = { id, kind: facts.kind, bytes: facts.diskBytes, state: "download", reason: "" };
    if (isOptionalHelper(id)) {
      item.optional = true;
      item.fallback = helperFallback(id);
    }
    if (onDisk.has(id)) item.state = "on-disk";
    else if (unpinnedEarReason(id, deps)) {
      item.state = "skipped";
      item.reason = unpinnedEarReason(id, deps);
    } else if (!essential.has(id) && facts.minRamGb > budget.speechBudgetGb) {
      item.state = "skipped";
      item.reason = `not enough RAM: needs ${facts.minRamGb} GB, the speech budget here is ${budget.speechBudgetGb} GB`;
    } else if (!essential.has(id)) {
      const room = pins.diskPreflight(
        root,
        planned + facts.diskBytes,
        deps.statfs ? { statfs: deps.statfs } : {},
      );
      if (!room.ok) {
        item.state = "skipped";
        item.reason = room.error;
      }
    }
    if (item.state === "download") planned += item.bytes;
    measured(item);
    items.push(item);
  }
  // The essentials get the same 1.3 times rule as the downloads. A disk that cannot carry them, or a volume that cannot be
  // read, is a NOTICE here and never a stop: they stay planned, the downloader refuses honestly, and an unreadable volume
  // is "unknown", never counted as room.
  const essentialBytes = items
    .filter((item) => item.state === "download" && essential.has(item.id))
    .reduce((sum, item) => sum + item.bytes, 0);
  let diskNotice = null;
  if (essentialBytes > 0) {
    const room = pins.diskPreflight(
      root,
      essentialBytes,
      deps.statfs ? { statfs: deps.statfs } : {},
    );
    if (!room.ok)
      diskNotice = {
        state: "low",
        needBytes: room.requiredBytes,
        freeBytes: room.freeBytes,
        text: `the essential voice models need ${mb(room.requiredBytes)} of free disk (1.3 times their ${mb(essentialBytes)}) and ${mb(room.freeBytes)} are free; free some space and run setup again`,
      };
    else if (room.freeBytes === null)
      diskNotice = {
        state: "unknown",
        needBytes: room.requiredBytes,
        freeBytes: null,
        text: `the free disk space could not be read, so the ${mb(room.requiredBytes)} the essential voice models need is not confirmed; they are tried anyway`,
      };
  }
  // The extras: what a setup fetches besides the planned models, decided here and nowhere else. The lite size is the
  // fallback for a busy PC; small is the CPU companion of a PC whose ear runs on the GPU; English streaming speech is a
  // small download of its own. Any other size (base, medium, the big ones) is not fetched here: the Models page has it.
  const extras = [];
  let extraBytes = 0;
  const extraItem = (id, kind, bytes, here) => {
    const item = { id, kind, bytes, state: "download", reason: "", optional: true };
    if (here) item.state = "on-disk";
    else {
      const room = pins.diskPreflight(
        root,
        planned + extraBytes + bytes,
        deps.statfs ? { statfs: deps.statfs } : {},
      );
      if (room.ok) extraBytes += bytes;
      else {
        item.state = "skipped";
        item.reason = room.error;
      }
    }
    return item;
  };
  for (const size of extraSizesFor(budget.sttSize)) {
    const dir = path.join(root, "cache", "stt", size);
    extras.push(
      extraItem(
        `stt-${size}`,
        "stt",
        manifestOf(STT_CATALOG[size]).diskBytes,
        weightsReady(dir, exists),
      ),
    );
  }
  // The tiny English ear (Moonshine, 78 MB): the English final of a lite or low-end PC only, where neither the English ear
  // (parakeet) nor the streaming ear is planned. Every other tier has a better ear for that job (parakeet on the CPU tiers,
  // the live large-v3-turbo on a card), so it is not fetched there; a copy already on disk is kept and reported. The
  // pinned file set carries the per-file jobs (url, SHA-256, bytes), so the fetcher needs no second list.
  const moonshineHere = fileSetReady(root, "moonshine-en", { exists });
  if (moonshineHere || englishTinyEarPlanned(budget, probe)) {
    const moonshine = fileSets().find((set) => set.id === "moonshine-en");
    const moonshineItem = extraItem(
      "moonshine-en",
      "engine",
      moonshine?.diskBytes ?? MOONSHINE_DISK_BYTES,
      moonshineHere,
    );
    if (moonshineItem.state === "download") moonshineItem.jobs = fileSetJobs(root, "moonshine-en");
    extras.push(moonshineItem);
  }
  // The streaming ear: planned only on a PC that can carry it (see streamEarDecision), reused when already verified on
  // disk. Planned, it stays optional: a failed fetch is a note naming the fallback, and the Doctor shows it missing but
  // not required; a plan that skips it says why, and the Doctor shows that as skipped, never missing.
  const stream = streamEarDecision(budget, probe, {
    onDisk: onDisk.has(STREAM_EAR_ID),
    waitReason: deps.waitReason,
  });
  // It is kept apart from `items` (the models every voice plan lists) as `streamEar`, and its bytes stay out of
  // `downloadBytes` (`streamEarBytes`): prefetch and setup-plan read both. It goes last, after the extras, on the disk.
  let streamEar = null;
  if (stream) {
    const facts = manifestOf(STREAM_EAR_ID);
    const item = {
      id: STREAM_EAR_ID,
      kind: facts.kind,
      bytes: facts.diskBytes,
      state: stream.state,
      reason: stream.reason,
      optional: true,
      fallback: STREAM_EAR_FALLBACK,
    };
    measured(item);
    if (item.state === "download") {
      const room = pins.diskPreflight(
        root,
        planned + extraBytes + facts.diskBytes,
        deps.statfs ? { statfs: deps.statfs } : {},
      );
      if (!room.ok) {
        item.state = "skipped";
        item.reason = room.error;
      }
    }
    streamEar = item;
  }
  // The optional language and sound models of this PC (`budget.optionalInstall`): planned last, after the extras and the
  // streaming ear, on the disk that is left (1.3 times the bytes). Each is optional with its fallback, so a failed fetch
  // is a note and the Doctor shows an absent one as missing, not required. They are kept apart from `items` (the models
  // every voice plan must list) as `optionalItems`; their bytes stay out of `downloadBytes` (`optionalBytes`).
  const optionalItems = [];
  let optionalBytes = 0;
  // One item per job: when the best ear of a job cannot be fetched here (no pinned conversion, no room), the lighter ear
  // of the same job takes its place in this plan, so the job is never left without an ear.
  const queue = [...budget.optionalInstall];
  for (let at = 0; at < queue.length; at += 1) {
    const id = queue[at];
    const facts = manifestOf(id);
    if (!facts) continue;
    const item = {
      id,
      kind: facts.kind,
      bytes: facts.diskBytes,
      state: "download",
      reason: "",
      optional: true,
      fallback: planFallback(id),
    };
    if (onDisk.has(id)) item.state = "on-disk";
    else if (unpinnedEarReason(id, deps)) {
      item.state = "skipped";
      item.reason = unpinnedEarReason(id, deps);
    } else {
      const room = pins.diskPreflight(
        root,
        planned +
          extraBytes +
          (streamEar?.state === "download" ? streamEar.bytes : 0) +
          optionalBytes +
          facts.diskBytes,
        deps.statfs ? { statfs: deps.statfs } : {},
      );
      if (room.ok) optionalBytes += facts.diskBytes;
      else {
        item.state = "skipped";
        item.reason = room.error;
      }
    }
    measured(item);
    optionalItems.push(item);
    const standIn = OPTIONAL_JOB_STAND_INS[id];
    if (item.state === "skipped" && standIn && !queue.includes(standIn)) queue.push(standIn);
  }
  // A size the plan carries as a voice-extras row (the turbo bench candidate) is a normal row, never a blocked one.
  const kept = new Set(budget.optionalInstall);
  const blocked = SIZE_ORDER.filter(
    (size) => !budget.allowedSizes.includes(size) && !kept.has(STT_CATALOG[size]),
  ).map((size) => ({
    id: size,
    size,
    reason:
      size === "small" || size === "base"
        ? size === "small" &&
          budget.sttSize === "base" &&
          Number(manifestOf(STT_CATALOG[size]).minRamGb) <= Number(budget.speechBudgetGb)
          ? // The RAM fits: the budget itself kept this size off (a weak processor), so RAM is not the reason.
            "a low-end processor listens with base, which keeps the reply inside the latency budget"
          : `needs about ${manifestOf(STT_CATALOG[size]).minRamGb} GB of RAM for the ear alone, the speech budget here is ${budget.speechBudgetGb} GB`
        : bigSizeReason(size, probe, budget),
  }));
  // Pack members this PC does not get: not planned, not downloaded. What it does get (`budget.install`, the voice extras
  // of `budget.optionalInstall`) is subtracted, so nothing that setup fetches is listed here.
  const placed = new Set([
    ...budget.install,
    ...budget.optionalInstall,
    ...optionalItems.map((item) => item.id),
    STREAM_EAR_ID,
  ]);
  const optional = [
    ...new Set(budget.packs.flatMap((pack) => pack.optional).filter((id) => !placed.has(id))),
  ];
  const gpu = probe.gpu?.name
    ? `${probe.gpu.name}${probe.gpu.vramGb ? `, ${probe.gpu.vramGb} GB` : ""}${budget.sttDevice === "cuda" ? "" : ", not used"}`
    : "no usable GPU";
  const lines = [
    `[FRIDAY] INFO     voice profile: ${budget.profile} (${probe.totalRamGb} GB RAM, ${gpu}): ${budget.sttSize} ${budget.sttCompute} on the ${budget.sttDevice === "cuda" ? "GPU" : "CPU"}, up to ${budget.speechBudgetGb} GB of RAM for speech`,
    ...budget.notes.map((note) => `[FRIDAY] INFO     ${note}`),
    ...(budget.gpuUpgrade ? [`[FRIDAY] INFO     ${budget.gpuUpgrade.detail}`] : []),
  ];
  // One row per model this PC gets. A model the RAM or the disk cannot carry is named once with its reason ("not placed"),
  // never as an offer; sizes this PC cannot run and the tier's GPU-only voices are in `decisions`, not in the log.
  const decisionLines = [];
  const rowLine = (item, tail = "") => {
    if (item.state === "on-disk")
      return `[FRIDAY] ok       ${item.id} already on disk (${mb(item.bytes)})${tail}`;
    if (item.state === "download")
      return `[FRIDAY] INFO     ${item.id} will be fetched (${mb(item.bytes)})`;
    const line = `[FRIDAY] INFO     ${item.id} not placed on this PC: ${item.reason}`;
    decisionLines.push(line);
    return line;
  };
  for (const item of items) lines.push(rowLine(item));
  if (diskNotice) lines.push(`[FRIDAY] NOTICE: ${diskNotice.text}`);
  if (streamEar) lines.push(rowLine(streamEar, ", reused"));
  for (const item of optionalItems) lines.push(rowLine(item));
  for (const row of blocked) row.line = `[FRIDAY] INFO     ${row.id} not planned: ${row.reason}`;
  const speechTier = budget.speechTier;
  lines.push(`[FRIDAY] INFO     ${speakingVoiceLine(speechTier)}`);
  for (const row of speechTier.skipped)
    row.line = `[FRIDAY] INFO     ${row.id} not planned: ${row.reason}`;
  // The quiet record for the Doctor: what this PC does not get and why (never printed as rows).
  const decisions = [
    ...budget.decisions,
    ...blocked.map((row) => ({ id: row.id, role: "not-planned", reason: row.reason })),
    ...[...items, ...(streamEar ? [streamEar] : []), ...optionalItems]
      .filter((item) => item.state === "skipped")
      .map((item) => ({ id: item.id, role: "not-placed", reason: item.reason })),
  ].filter(
    (row, at, all) =>
      all.findIndex((other) => other.id === row.id && other.role === row.role) === at,
  );
  // What this PC gets, in the order the owner reads it: the role, the pick, where it runs, its size.
  const where = (id) => {
    if (id === STT_CATALOG[budget.sttSize] || id === budget.speechTier.stt.english.best?.id)
      return budget.sttDevice === "cuda" ? `GPU (${budget.sttCompute})` : "CPU (int8)";
    return "CPU";
  };
  const ROLE = {
    "silero-vad": "voice activity",
    "smart-turn": "turn detection",
    "friday-live-voice": "live voice",
    "supertonic-3": "voice",
    "hindi-ear": "Hindi ear",
    "hindi-punct": "Hindi punctuation",
    "hinglish-ear": "Hinglish ear",
    "hindi-fallback-ear": "Hindi backup ear",
    "hindi-light-tts": "light Hindi voice",
    "parakeet-ear": "English ear",
    "hinglish-ear-pro": "Hinglish ear (large)",
    "hinglish-ear-trelis": "mixed Hinglish ear",
    [STREAM_EAR_ID]: "streaming ear",
  };
  const chosen = [...items, ...(streamEar ? [streamEar] : []), ...optionalItems]
    .filter((item) => item.state === "download" || item.state === "on-disk")
    .map((item) => ({
      role: item.id === STT_CATALOG[budget.sttSize] ? "live ear" : ROLE[item.id] || item.id,
      pick: item.id,
      where: where(item.id),
      sizeBytes: item.bytes,
      note:
        item.id === STT_CATALOG[budget.sttSize]
          ? budget.cpuPromotion?.state === "pending-bench"
            ? "small listens until the bench on this PC passes"
            : ""
          : item.id === STREAM_EAR_ID
            ? "switched on after a short measured check on this PC"
            : item.id === STT_CATALOG[CPU_PROMOTION_SIZE]
              ? "measured once on this PC; becomes the live ear when it is fast enough"
              : "",
    }));
  return {
    probe,
    budget,
    items,
    extras,
    blocked,
    optional,
    streamEar,
    streamEarBytes: streamEar?.state === "download" ? streamEar.bytes : 0,
    optionalItems,
    optionalBytes,
    speechTier,
    skippedByPlan: speechTier.skipped,
    decisionLines,
    decisions,
    chosen,
    downloadBytes: planned,
    // Every byte this plan fetches: the models, the streaming ear and the voice extras.
    totalBytes: planned + (streamEar?.state === "download" ? streamEar.bytes : 0) + optionalBytes,
    diskNotice,
    lines,
  };
}

/**
 * The pin of a speech folder with the sizes and digests the downloader recorded in the folder's own marker
 * (`.friday-pin.json`). The static plan pin lists the files without them (they are read from the publisher at run time), so
 * a folder that was fetched and certified would otherwise read as "unverified" and be fetched again, or refused.
 */
function pinFromMarker(dir, pin, repo) {
  if (!pin) return pin;
  const marker = pins.readMarker(dir);
  if (!marker || String(marker.repo).toLowerCase() !== String(repo || "").toLowerCase()) return pin;
  const files = { ...pin.files };
  for (const [name, row] of Object.entries(marker.files || {})) {
    if (!files[name] || !row) continue;
    files[name] = {
      ...files[name],
      ...(Number.isSafeInteger(row.bytes) ? { bytes: row.bytes } : {}),
      ...(row.sha256 ? { sha256: String(row.sha256).toLowerCase() } : {}),
    };
  }
  return { ...pin, revision: marker.revision || pin.revision, files };
}

/** An audit whose only finding is "nothing to check these files against yet": not damaged, not missing. */
const onlyUnverified = (audit) =>
  !audit.ok &&
  !audit.missing.length &&
  !audit.wrongSize.length &&
  !audit.wrongDigest.length &&
  audit.unverified.length > 0;

async function ensureSttWeights(model, root, deps = {}) {
  const plan = sttPlan(model, root);
  plan.skipped = otherVoiceJobs().map((row) => row.id);
  plan.pinned = pinnedJobs().map((row) => row.id);
  const exists = deps.exists || (() => false);
  if (!root)
    return { ok: false, cause: "path", error: "no FRIDAY folder is selected", dir: plan.dir };
  // `verify: "size"` or `"hash"` checks the folder against its pin; a damaged or missing file is removed
  // (only that file) and fetched again, so a half-written or tampered weight never reaches the worker.
  const verify = deps.verify === "hash" ? "hash" : deps.verify === "size" ? "size" : "";
  let repaired = [];
  if (weightsReady(plan.dir, exists)) {
    if (!verify || !plan.pin) return { ok: true, dir: plan.dir, downloaded: false, plan };
    const audit = await pins.auditDir(plan.dir, pinFromMarker(plan.dir, plan.pin, plan.repo), {
      ...deps,
      hash: verify === "hash",
    });
    if (audit.ok) return { ok: true, dir: plan.dir, downloaded: false, plan, verified: verify };
    // Every file is there and none is wrong, but the pin has no size or digest for them yet (the publisher's listing was not
    // read, or this folder has no record): it is used as it is and never fetched again.
    if (onlyUnverified(audit))
      return { ok: true, dir: plan.dir, downloaded: false, plan, unverified: true };
    // Per file: only the files that fail the pin are removed, and each is named (index of count) so a repair shows
    // which file it is on. Good files stay on disk; whether the downloader skips them is its own rule (unverified here).
    const listed = [...audit.missing, ...audit.wrongSize, ...audit.wrongDigest];
    repaired = pins.removeBad(plan.dir, audit, deps.remove);
    listed.forEach((name, index) =>
      deps.onEvent?.({
        status: `Repairing ${name} (${index + 1} of ${listed.length})`,
        file: name,
        index: index + 1,
        total: listed.length,
      }),
    );
  }
  if (typeof deps.downloadModel !== "function") {
    return {
      ok: false,
      cause: repaired.length ? "checksum" : "downloading",
      error: repaired.length
        ? `speech weights failed their pin (${repaired.join(", ")}) and the downloader is unavailable`
        : "speech weights are not on disk and the downloader is unavailable",
      dir: plan.dir,
      plan,
    };
  }
  let result = await deps.downloadModel(
    {
      modelId: plan.size,
      sources: plan.sources,
      dir: path.join(root, "cache", "stt"),
    },
    deps.onEvent,
    deps.signal,
  );
  // Every Hugging Face road failed (not for want of a network): the ModelScope copy of the same pinned files is tried,
  // each file held to the pinned SHA-256 and size. Only with the real downloader (or an injected `downloadUrl`), so a
  // stand-in `downloadModel` in a test never reaches the network.
  const mirror = modelscopeSource(plan.repo);
  const realDownloader =
    typeof deps.downloadUrl === "function" ||
    deps.downloadModel === require("./model-download.cjs").downloadModel;
  if (
    !result?.ok &&
    mirror &&
    plan.pin &&
    realDownloader &&
    !/^offline/i.test(String(result?.error || ""))
  ) {
    deps.onEvent?.({ status: `source: ${mirror.label}` });
    const got = await downloadMirrorSet(mirror, plan.dir, deps);
    result = got.ok
      ? { ok: true, via: got.via, source: got.source }
      : {
          ...result,
          ok: false,
          error: `${result?.error || "no source answered"}; ${mirror.label}: ${got.error}`,
        };
  }
  if (!result?.ok && !repaired.length && weightsReady(plan.dir, exists)) {
    // Nothing was damaged: a pinned file was only missing (a vocabulary or preprocessor file) and the
    // network is not there. The weights that opened before still open; this is not a reason to go silent.
    return { ok: true, dir: plan.dir, downloaded: false, plan, unverified: true };
  }
  if (!result?.ok) {
    return {
      ok: false,
      cause: result?.cause || "downloading",
      error: result?.error || "the speech weights did not download",
      dir: plan.dir,
      plan,
    };
  }
  if (!weightsReady(plan.dir, exists)) {
    return {
      ok: false,
      cause: "model-failed",
      error: "the speech weights download finished without a model file",
      dir: plan.dir,
      plan,
    };
  }
  if (verify && plan.pin) {
    const after = await pins.auditDir(plan.dir, pinFromMarker(plan.dir, plan.pin, plan.repo), {
      ...deps,
      hash: verify === "hash",
    });
    if (onlyUnverified(after))
      return { ok: true, dir: plan.dir, downloaded: true, plan, repaired, unverified: true };
    if (!after.ok) {
      return {
        ok: false,
        cause: "checksum",
        error: `the speech weights do not match their pin (${[...after.missing, ...after.wrongSize, ...after.wrongDigest, ...after.unverified].join(", ") || "no file was named"})`,
        dir: plan.dir,
        plan,
      };
    }
  }
  return { ok: true, dir: plan.dir, downloaded: true, plan, repaired };
}

module.exports = {
  HELPER_SPECS,
  engineCompat,
  resolveHelper,
  settleHelperSources,
  resolvePinnedRepo,
  sealFirstSeen,
  helperRecord,
  helperFits,
  speakingVoiceLine,
  STT_REPOS,
  STT_FALLBACK_REPOS,
  STT_CATALOG,
  sttPlan,
  voiceModelsOnDisk,
  onDiskBytes,
  pinFitsSizes,
  fileSize,
  downloadTarget,
  weightsReady,
  installedSizes,
  nearestInstalled,
  SIZE_ORDER,
  pinnedJobs,
  isOptionalHelper,
  otherVoiceJobs,
  ensureSttWeights,
  auditStt,
  auditTts,
  pinChecks,
  helperPinChecks,
  smartTurnLoadCheck,
  FIREWALL_CLASSES,
  pinSelfTests,
  packChecks,
  VOICE_PACKS,
  modelRegistry,
  fridayRegistry,
  bundlePinRows,
  fridayIdOf,
  fridayNameOf,
  catalogIdOfFridayId,
  folderChecks,
  restoreModel,
  manifestOf,
  modelPath,
  budgetFor,
  speechTierPlan,
  budgetForProbe,
  speechCapGb,
  SPEECH_CAP_STEPS,
  asrFinalThreads,
  CPU_PROMOTION,
  cpuBenchFor,
  gpuProofStandIn,
  voiceInstallPlan,
  probeHardware,
  defaultNvidiaSmi,
  refreshNvidiaSmi,
  cachedNvidiaSmi,
  resetNvidiaSmiCache,
  gpuProofBlock,
  recordedCudaPass,
  listeningPcClass,
  englishTinyEarPlanned,
  readGpuSmoke,
  TTS_REPO,
  TTS_ARCHIVE_REPO,
  HF_MIRROR_HOST,
  withOptInMirrors,
  LOCAL_LABEL,
  OFFICIAL_LABEL,
  localBundleSource,
  withLocalBundle,
  sourceNotePath,
  servedSource,
  servedNote,
  HINDI_EAR_REPO,
  HINGLISH_EAR_REPO,
  HINDI_FALLBACK_REPO,
  HINDI_PUNCT_REPO,
  HINDI_LIGHT_REPO,
  DENOISE_REPO,
  GTCRN_REPO,
  SPEAKER_REPO,
  HINDI_VAANI_REPO,
  HINGLISH_TRELIS_REPO,
  STREAM_EAR_REPO,
  ENGLISH_EAR_REPO,
  SWIFT_EAR_REPO,
  QUICK_EAR_REPO,
  QUICK_VOCAB_REPO,
  STREAM_EAR_ID,
  STREAM_EAR_FALLBACK,
  isPlanOptional,
  planFallback,
  optionalPlanFor,
  OPTIONAL_PLAN_FALLBACKS,
  modelscopeSource,
  withModelscopeRoad,
  MODELSCOPE_REPO_MAP,
  sttSourcesWithMirror,
  downloadMirrorSet,
  MODELSCOPE_HOST,
  fileSets,
  fileSetReady,
  fileSetJobs,
  pinnedFailureLine,
  streamEarDecision,
  STREAM_AUTO,
  streamAutoHardware,
  streamAutoBenchPassed,
  EAR_MODELS,
  EXTRA_MODELS,
  HINGLISH_PRO_REPO,
  DERIVED_EARS,
  derivedEarState,
  derivedEarSources,
  communityEarPlan,
  unpinnedEarReason,
  communityEarPin,
  COMMUNITY_LABEL,
};
