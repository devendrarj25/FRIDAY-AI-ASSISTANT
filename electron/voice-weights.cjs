/**
 * Voice weights are fetched here, then the worker opens the folder.
 * The worker does not download. Every speech size and the neural voice are pinned by revision and
 * SHA-256 in `voice-pins.cjs`; the downloader enforces the pin and a repair removes only a bad file.
 */
const fs = require("fs");
const path = require("path");
const pins = require("./voice-pins.cjs");
const pinResolver = require("./pin-resolver.cjs");
const { clipWords } = require("./vendor-sources.cjs");
const localSources = require("./local-sources.cjs");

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

/** The optional streaming denoiser (FRIDAY Denoise) in `<root>/models/denoise-dpdfnet`; off by default, never fetched on its own. */
const DENOISE_REPO = "Ceva-IP/DPDFNet";

/** The optional tiny streaming denoiser (FRIDAY Denoise Lite) in `<root>/models/denoise-gtcrn`; off by default, never fetched on its own. */
const GTCRN_REPO = "TigreGotico/audiosronnx-gtcrn";

/** The optional speaker-verification candidate in `<root>/models/speaker-wespeaker`. */
const SPEAKER_REPO = "onnx-community/wespeaker-voxceleb-resnet34-LM";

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
 *   · denoise-gtcrn and denoise-dpdfnet are small streaming denoisers; they download and verify, and they are NOT wired
 *     to the live stream yet (kernel/denoise_onnx.py is an A/B tool only), so planning them claims no noise cleanup.
 */
const OPTIONAL_PLAN_FALLBACKS = {
  "hinglish-ear": "the Hindi ear and the speech model of today (Roman Hinglish is read by them)",
  "hindi-fallback-ear": "the Hindi ear and the speech model of today",
  "hindi-light-tts": "FRIDAY Voice (Supertonic) in Hindi",
  "denoise-gtcrn":
    "the noise handling that is built in (this denoiser is not wired to the live stream)",
  "denoise-dpdfnet":
    "the noise handling that is built in (this denoiser is not wired to the live stream)",
  "faster-whisper-large-v3-turbo": "the live speech model of this PC (small) for the final pass",
  "parakeet-ear": "the speech model of today for English",
  "hinglish-ear-pro": "the Hinglish ear (Swift) and the speech model of today",
  "hinglish-ear-trelis": "the Hindi Whisper backup and the speech model of today",
  "hindi-vaani-ear": "the Hindi ear and the Hindi Whisper backup of today",
};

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
    catalogId: "hindi-light-tts",
    repo: HINDI_LIGHT_REPO,
    rowId: "hindi-light-tts-pin",
    label: "FRIDAY Voice Lite",
    kind: "tts",
  },
  // The optional pins below with no live wrapper yet download and verify, and each has a self-test (`voice-pins.cjs`
  // SELF_TESTS), but the registry (`voice-engine-registry.ts`) keeps them "not usable" until a wrapper lands.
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
 * FRIDAY Ear Hinglish Pro (`hinglish-ear-pro`): the pin is Oriserve's BF16 SOURCE checkpoint (1.6 GB), not a runnable
 * folder. The folder that runs (`<root>/models/hinglish-ear-pro`) is FRIDAY's own CTranslate2 int8 conversion of it
 * (820 MB; `scripts/build-friday-models.cjs`, recipe `ct2-int8`), held in the FRIDAY release as the assets of
 * `config/friday-models.json` with their hashes pinned. So this ear is NOT in EXTRA_MODELS (every row there is installed
 * from its pinned Hugging Face files): its registry row has `repo: null`, nothing in the setup, the prefetch or the
 * Install Manager can fetch the source, and its install state, plan and pin check below all read the release assets.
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
    // Second road, used only after the FRIDAY release has no files (decision E-5): a community CTranslate2 int8
    // conversion of the same checkpoint, pinned in voice-pins.cjs. Its quality is unmeasured.
    community: "abhayhadez/anchor-hinglish-apex-ct2",
  },
];
/** What a download from the community conversion is called in a status line and in the served-from note. */
const COMMUNITY_LABEL = "community conversion, unmeasured";
const NEEDS_RELEASE = "needs the FRIDAY release (not published yet)";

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
        // Secondary only: the upstream release file. It is checked against the official digest of the resolved file, so a different file is refused.
        url: "https://raw.githubusercontent.com/snakers4/silero-vad/v6.2.1/src/silero_vad/data/silero_vad.onnx",
        sha256From: "silero-vad",
        label: "GitHub snakers4/silero-vad v6.2.1 (secondary)",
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

/**
 * The FRIDAY Models release (`config/friday-models.json`, built by `scripts/build-friday-models.cjs`): the same pinned
 * files, hosted as release assets of the official repository. A pinned model that the manifest holds in full is fetched
 * from there FIRST (a file over `partBytes` as several parts that are joined), every file is checked against the
 * manifest SHA-256 and size, and the official upstream pin source is the fallback on a 404, a network error or a wrong
 * hash. A model with no complete manifest entry has no release source, so its chain is exactly what it was.
 */
const RELEASE_LABEL = "FRIDAY release";
/** A model copied from a build this PC made (a `friday-bundle.json` folder), tried before the release. */
const LOCAL_LABEL = localSources.LOCAL_LABEL;
const OFFICIAL_LABEL = "official source";
const RELEASE_REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const RELEASE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RELEASE_TAG = /^friday-(?:voice-weights|models)-\d{4}\.\d{1,2}\.\d{1,3}$/;
const DEFAULT_PART_BYTES = 1_900_000_000;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SOURCE_NOTE = ".source.json";

/** The parsed pack manifest, or null when it is missing or not a friday-models pack. `deps.fridayModels` is injected by tests. */
function readFridayModels(deps = {}) {
  let pack = deps.fridayModels;
  if (pack === undefined) {
    try {
      pack = require("./resource-paths.cjs").readConfigJson("friday-models.json", null).value;
    } catch {
      pack = null;
    }
  }
  const sound =
    pack &&
    pack.pack === "friday-models" &&
    RELEASE_REPOSITORY.test(String(pack.repository || "")) &&
    Array.isArray(pack.assets);
  if (!sound) return null;
  // The voice pack (`packs[]` id voice-weights) names the tag and revision this reader uses; the top-level fields
  // (the old friday-models-<rev> tag) are the fallback, so an older manifest keeps working.
  const voice = (Array.isArray(pack.packs) ? pack.packs : []).find(
    (item) => item?.id === "voice-weights",
  );
  const own = voice && RELEASE_TAG.test(String(voice.tag || ""));
  const tag = own ? voice.tag : pack.tag;
  if (!RELEASE_TAG.test(String(tag || ""))) return null;
  return own ? { ...pack, tag, revision: voice.revision || pack.revision } : pack;
}

/** `<file>.part001` when a file is split, the plain name when it is not (the same names the builder writes). */
function releasePartName(file, index, count) {
  return count <= 1 ? file : `${file}.part${String(index + 1).padStart(3, "0")}`;
}

/**
 * The release plan of one pinned repository, or null. It exists only when the manifest holds EVERY pinned file of the
 * repository as a `copy` asset with the pin's own SHA-256 and size and a part count that follows from its bytes; one
 * missing or different file means no release source at all. `FRIDAY_MODELS_RELEASE=0` switches the release road off.
 * Returns `{ repo, tag, revision, files: [{ name, file, sha256, bytes, parts: [{ file, url, bytes }] }] }`.
 */
function fridayReleasePlan(repo, deps = {}) {
  const env = deps.env || process.env;
  if (String(env?.FRIDAY_MODELS_RELEASE || "") === "0") return null;
  const pack = readFridayModels(deps);
  const pin = (deps.pinForRepo || pins.pinForRepo)(repo);
  if (!pack || !pin) return null;
  const partBytes =
    Number.isInteger(pack.partBytes) && pack.partBytes > 0 ? pack.partBytes : DEFAULT_PART_BYTES;
  const base = `https://github.com/${pack.repository}/releases/download/${pack.tag}/`;
  const sameModel = (asset) =>
    asset?.from?.pin === repo || (deps.pinForRepo || pins.pinForRepo)(asset?.from?.pin) === pin;
  const files = [];
  for (const [name, row] of Object.entries(pin.files)) {
    const asset = (pack.assets || []).find(
      (item) => sameModel(item) && item.path === name && item.from?.recipe === "copy",
    );
    if (
      !asset ||
      !RELEASE_FILE.test(String(asset.file || "")) ||
      !SHA256_HEX.test(String(asset.sha256 || "")) ||
      asset.sha256 !== String(row.sha256 || "").toLowerCase() ||
      asset.bytes !== row.bytes ||
      !Number.isInteger(asset.bytes) ||
      asset.bytes < 0
    ) {
      return null;
    }
    const count = Math.max(1, Math.ceil(asset.bytes / partBytes));
    if (asset.parts !== count) return null;
    const parts = [];
    for (let index = 0; index < count; index += 1) {
      const file = releasePartName(asset.file, index, count);
      parts.push({
        file,
        url: base + encodeURIComponent(file),
        bytes: Math.min(partBytes, asset.bytes - index * partBytes),
      });
    }
    files.push({ name, file: asset.file, sha256: asset.sha256, bytes: asset.bytes, parts });
  }
  return files.length ? { repo, tag: pack.tag, revision: pack.revision, files } : null;
}

/** The derived ear of a catalog id, or undefined. */
function derivedEar(catalogId) {
  return DERIVED_EARS.find((row) => row.catalogId === catalogId);
}

/**
 * The release plan of a derived ear (see DERIVED_EARS): every asset of the pack that FRIDAY built from the ear's source
 * pin, under the file name the folder holds, with the hash and size the manifest pins. A copied file must equal the
 * source pin's own SHA-256 and size; a converted file must carry its derived hash as its own. One missing, malformed or
 * different file, or a folder without a file the runtime opens, means no plan at all (the source is never the road).
 * Returns `{ catalogId, repo, tag, revision, bytes, files: [{ name, file, sha256, bytes, parts: [...] }] }` or null.
 */
function derivedEarPlan(catalogId, deps = {}) {
  const ear = derivedEar(catalogId);
  if (!ear) return null;
  const env = deps.env || process.env;
  if (String(env?.FRIDAY_MODELS_RELEASE || "") === "0") return null;
  const pack = readFridayModels(deps);
  const pin = (deps.pinForRepo || pins.pinForRepo)(ear.repo);
  if (!pack || !pin) return null;
  const partBytes =
    Number.isInteger(pack.partBytes) && pack.partBytes > 0 ? pack.partBytes : DEFAULT_PART_BYTES;
  const base = `https://github.com/${pack.repository}/releases/download/${pack.tag}/`;
  const files = [];
  const seen = new Set();
  for (const asset of pack.assets) {
    if (asset?.fridayId !== ear.fridayId || asset?.from?.pin !== ear.repo) continue;
    const name = String(asset.path || "");
    const source = Object.prototype.hasOwnProperty.call(pin.files, String(asset.from.file || ""))
      ? pin.files[asset.from.file]
      : null;
    const sound =
      RELEASE_FILE.test(name) &&
      !seen.has(name) &&
      RELEASE_FILE.test(String(asset.file || "")) &&
      SHA256_HEX.test(String(asset.sha256 || "")) &&
      Number.isInteger(asset.bytes) &&
      asset.bytes > 0 &&
      Boolean(source) &&
      (asset.from.recipe === "copy"
        ? asset.sha256 === String(source.sha256 || "").toLowerCase() && asset.bytes === source.bytes
        : asset.from.recipe === "ct2-int8" && asset.from.derivedSha256 === asset.sha256);
    if (!sound) return null;
    const count = Math.max(1, Math.ceil(asset.bytes / partBytes));
    if (asset.parts !== count) return null;
    seen.add(name);
    const parts = [];
    for (let index = 0; index < count; index += 1) {
      const file = releasePartName(asset.file, index, count);
      parts.push({
        file,
        url: base + encodeURIComponent(file),
        bytes: Math.min(partBytes, asset.bytes - index * partBytes),
      });
    }
    files.push({ name, file: asset.file, sha256: asset.sha256, bytes: asset.bytes, parts });
  }
  if (!ear.needs.every((name) => seen.has(name))) return null;
  const bytes = files.reduce((total, file) => total + file.bytes, 0);
  return { catalogId, repo: ear.repo, tag: pack.tag, revision: pin.revision, bytes, files };
}

/** A pin-shaped record of the folder a derived ear installs (its files, not the source's): what the audit and the marker read. */
function derivedEarPin(catalogId, deps = {}) {
  const plan = derivedEarPlan(catalogId, deps);
  if (!plan) return null;
  const source = (deps.pinForRepo || pins.pinForRepo)(plan.repo);
  return {
    revision: plan.revision,
    license: source?.license || "",
    files: Object.fromEntries(
      plan.files.map((file) => [file.name, { sha256: file.sha256, bytes: file.bytes }]),
    ),
  };
}

/**
 * The community plan of a derived ear (decision E-5), or null: the pinned files of its community conversion as one
 * single-part download each, from the pinned commit (never a branch). It has the shape of a release plan, so the same
 * downloader fetches, hashes and certifies it. `repo` stays the ear's own repository name because the kernel reads
 * that name from the folder marker; the files are the community pin's, not the release conversion's.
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
 * `sources` of a derived ear plus, last, its community conversion. The FRIDAY release stays first: this road is tried
 * only when the release answered 404, was unreachable or failed a hash. An id that is not a derived ear, or has no
 * community pin, gets its sources back unchanged.
 */
function withCommunityRoad(sources, catalogId, deps = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const plan = communityEarPlan(catalogId, deps);
  if (!plan) return list;
  return [
    ...list,
    {
      kind: "friday-release",
      repo: plan.repo,
      label: COMMUNITY_LABEL,
      derived: true,
      community: true,
      catalogId,
      plan,
    },
  ];
}

/** True when every file of the derived ear's plan is in its folder (a cheap look; the audit checks sizes and hashes). */
function derivedOnDisk(root, ear, exists, deps = {}) {
  const dir = path.join(root, "models", ear.catalogId);
  // The FRIDAY release holds eight files; the community conversion only the five the ear opens. Either set is a whole copy.
  return [derivedEarPlan(ear.catalogId, deps), communityEarPlan(ear.catalogId, deps)].some(
    (plan) => Boolean(plan) && plan.files.every((file) => exists(path.join(dir, file.name))),
  );
}

/**
 * The install state of a derived ear, for the Install Manager and the Doctor: `installed` (every file on disk),
 * `release` (not on disk; the FRIDAY release holds the converted files, so that is the only source) or `needs-release`
 * (the pack does not hold them yet: nothing is fetched, and the text says so instead of reaching for the source).
 */
function derivedEarState(root, catalogId, deps = {}) {
  const ear = derivedEar(catalogId);
  if (!ear) return null;
  const plan = derivedEarPlan(catalogId, deps);
  if (!plan)
    return { catalogId, state: "needs-release", plan: null, sources: [], text: NEEDS_RELEASE };
  const installed = Boolean(root) && derivedOnDisk(root, ear, deps.exists || (() => false), deps);
  return {
    catalogId,
    state: installed ? "installed" : "release",
    plan,
    sources: installed ? [] : derivedEarSources(catalogId, deps),
    text: installed
      ? "installed from the FRIDAY release files"
      : "installs from the FRIDAY release only; the 1.6 GB source checkpoint is never fetched",
  };
}

/**
 * The ordered download sources of a derived ear: a build on this PC that holds exactly the converted files of the release
 * plan (`deps.localBundles`, from `local-sources.discoverLocalBundles`; the plan's hashes and sizes decide), then the
 * FRIDAY release. None while the release has no files: a local build alone never invents a road.
 */
function derivedEarSources(catalogId, deps = {}) {
  const plan = derivedEarPlan(catalogId, deps);
  if (!plan) return [];
  const local =
    Array.isArray(deps.localBundles) && deps.localBundles.length
      ? localSources.planLocalModel({
          bundles: deps.localBundles,
          installRoot: deps.installRoot,
          modelId: catalogId,
          pinFiles: plan.files.map((file) => ({
            path: file.name,
            bytes: file.bytes,
            sha256: file.sha256,
          })),
          releasePlan: plan,
          deep: deps.localDeep === true,
          ...(deps.localFs ? { fs: deps.localFs } : {}),
        })
      : null;
  return [
    ...(local
      ? [
          {
            kind: "local-bundle",
            repo: plan.repo,
            label: LOCAL_LABEL,
            derived: true,
            catalogId,
            plan: local,
          },
        ]
      : []),
    {
      kind: "friday-release",
      repo: plan.repo,
      label: RELEASE_LABEL,
      derived: true,
      catalogId,
      plan,
    },
  ];
}

/**
 * The local-bundle source of one pinned repository, or null. It exists only when `deps.localBundles` (from
 * `local-sources.discoverLocalBundles`) holds a bundle that serves `deps.modelId` with exactly the pinned files
 * (`planLocalModel`: the config pin wins, so a bundle hash that differs means no source). `plan` is the release plan of
 * the same repository when there is one, so a local pack can serve its part files too.
 */
function localBundleSource(repo, plan, deps = {}) {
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
    releasePlan: plan,
    // The copy holds every file to the pinned SHA-256 while it streams (model-download), so no multi-GB hash blocks here.
    deep: deps.localDeep === true,
    ...(deps.localFs ? { fs: deps.localFs } : {}),
  });
  return local ? { kind: "local-bundle", repo, label: LOCAL_LABEL, plan: local } : null;
}

/**
 * `sources` with, before every pinned Hugging Face repository the pack holds in full, the FRIDAY release source, and
 * before that the local-bundle source when a build on this PC holds the same pinned files. Any other source, and a
 * repository neither holds, is returned as it was, in the same order.
 */
function withFridayRelease(sources, deps = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const out = [];
  for (const source of list) {
    // The source checkpoint of a derived ear is 1.6 GB of BF16 weights FRIDAY never installs: its release files are the road.
    if (source?.kind === "hf-repo" && DERIVED_EARS.some((ear) => ear.repo === source.repo))
      continue;
    if (
      source?.kind === "hf-repo" &&
      source.repo &&
      !list.some((s) => s?.kind === "friday-release" && s.repo === source.repo)
    ) {
      const plan = fridayReleasePlan(source.repo, deps);
      if (!list.some((s) => s?.kind === "local-bundle" && s.repo === source.repo)) {
        const local = localBundleSource(source.repo, plan, deps);
        if (local) out.push(local);
      }
      if (plan) out.push({ kind: "friday-release", repo: source.repo, label: RELEASE_LABEL, plan });
    }
    out.push(source);
  }
  return out;
}

/**
 * `sources` with, last, the ModelScope copy (`modelscopeSource`) of every pinned Hugging Face repository it holds, once
 * per repository and never when the list already carries that url-set. The copy is checked against the same pinned
 * SHA-256 and size, so it is only another road to the same bytes. Any other source and any other repository is
 * returned as it was. It is separate from `withFridayRelease` on purpose: that chain ends with the official source.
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

/** "local build", "FRIDAY release", "official source" or the community label for the pinned revision on disk; "" when unknown (an older install, another revision). */
function servedSource(dir, pin) {
  try {
    const note = JSON.parse(fs.readFileSync(sourceNotePath(dir), "utf8"));
    // The community label counts only for a folder served at a community pin's revision, never for another pin.
    const community =
      note?.source === COMMUNITY_LABEL &&
      Boolean(pin) &&
      DERIVED_EARS.some((ear) => communityEarPin(ear.catalogId)?.revision === pin.revision);
    const known =
      community ||
      note?.source === RELEASE_LABEL ||
      note?.source === OFFICIAL_LABEL ||
      note?.source === LOCAL_LABEL;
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
 * here and matched. The same day every file of Supertone/supertonic-3 (17), onnx-community/wespeaker-voxceleb-resnet34-LM
 * (3) and the turbo speech model (5, under its old publisher name) was downloaded from ModelScope and hashed: all equal the pin. The mirror is NOT part of `sttPlan().sources` (the first road stays Hugging Face, exactly as it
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
  "onnx-community/wespeaker-voxceleb-resnet34-LM",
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
      if (
        record?.ok &&
        record.digestSource === "official" &&
        SHA256_HEX.test(String(record.sha256))
      ) {
        const { sha256From: _from, ...rest } = source;
        settled.push({
          ...rest,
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
/** The pin a derived ear's audit row passed (release or community), so adopting it certifies exactly what was checked. */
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
      detail: describe(audit) + (audit.ok ? servedNote(earDir, earPin) : ""),
    });
  }
  for (const ear of DERIVED_EARS) {
    // The derived ear is checked against its release files, never against the source pin it was converted from.
    if (!derivedOnDisk(root, ear, exists, deps)) continue;
    const earDir = path.join(root, "models", ear.catalogId);
    let audit = await pins.auditDir(earDir, derivedEarPin(ear.catalogId, deps), deps);
    // A folder that came from the community road is held to the community pin instead.
    const community = audit.ok ? null : communityEarPin(ear.catalogId, deps);
    let passedPin = audit.ok ? derivedEarPin(ear.catalogId, deps) : null;
    if (community) {
      const second = await pins.auditDir(earDir, community, deps);
      if (second.ok) {
        audit = second;
        passedPin = community;
      }
    }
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
      ...(problem ? { installId: row.id } : {}),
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
    ...(ok ? {} : { installId: row.id }),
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
      // the converted files of the FRIDAY release; the text says which of the two is missing.
      const waiting = state.state === "needs-release";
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
 * place that says which FRIDAY id lives in which folder. The ids and names are the release manifest's
 * (`config/friday-models.json`, test-pinned); the three helpers carry the names the release builder gives them.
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
    // The memory and speed facts are the source pin's; the disk is what the release files weigh (the converted copy).
    const facts = pins.manifestFor(row.derivedFrom);
    const plan = derivedEarPlan(catalogId);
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
        (audited && earPassedPin.get(audited)) || derivedEarPin(ear.catalogId, deps),
      );
    }
  }
  return rows;
}

/* ---------------------------------------------------------------- the 16 GB budget
 * The owner's memory policy for a 16 GB PC: Windows, Electron and FRIDAY keep about 4 to 6 GB, active speech uses 2 to
 * 4 GB, and 1 to 2 GB stay free. The low end of each range applies to an 8 GB PC and the high end from 16 GB. Speech
 * never gets more than 4 GB of RAM, and only one recogniser and one voice are resident (`maxResidentModels`).
 * A GPU counts only when the kernel's own runtime check (kernel/stt.py cuda_runtime_ready: cuBLAS 12 and cuDNN 9 found)
 * has passed, and FRIDAY never downloads CUDA libraries from anyone else. `src/lib/friday/voice-engine/hardware-profile.ts`
 * `budgetFor` is the same table for the Models page; core/__tests__/voice-hardware-budget.test.ts keeps them equal.
 */
const SPEECH_CAP_GB = 4;
/**
 * The card's TOTAL video memory from which large-v3-turbo runs on the GPU at int8_float16 (small 1.2 GB, see below). Only
 * the model's own need and the card's total decide: the chat models of this PC are never subtracted (owner rule).
 */
const GPU_SPEECH_MIN_VRAM_GB = 3;
/**
 * The TOTAL video memory from which the SMALL ear runs on the GPU at int8_float16 (about 1 GB of weights and buffers).
 * Below it speech stays on the CPU.
 */
const GPU_SPEECH_SMALL_MIN_VRAM_GB = 1.2;
/** The total video memory from which large-v3-turbo runs at float16; from 3 GB up to here it runs at int8_float16. */
const GPU_TURBO_FP16_MIN_VRAM_GB = 7;
/** Total RAM from which a PC counts as a 16 GB PC (Windows reports 15.8 GB, an integrated GPU may keep a little). */
const SIXTEEN_GB_TIER = 15;
/**
 * Total RAM from which a CPU-only PC listens with small: an 8 GB PC reports 7.4 to 7.9 GB and counts as 8 GB, a PC
 * reporting less than 8 listens with base. The same figure as `select_model` in kernel/stt.py and `applySttTier` in
 * voice-session.ts, read by core/__tests__/voice-tier-band.test.ts across the band.
 */
const SMALL_MIN_RAM_GB = 8;
/** The size a CPU-only 16 GB PC keeps on disk as its optional final decoder (never the live ear). */
const FINAL_DECODER_SIZE = "large-v3-turbo";
/** The TOTAL video memory large-v3 asks before it is even offered on the GPU (loaded only when the owner picks it). */
const LARGE_V3_MIN_VRAM_GB = 8;
/** The resident memory a speech size needs with the voice and the two helpers loaded beside it (from the manifest). */
function residentNeedGb(size) {
  const gbOf = (id) => manifestOf(id)?.minRamGb || 0;
  return round1(
    gbOf(STT_CATALOG[size]) + gbOf("supertonic-3") + gbOf("silero-vad") + gbOf("smart-turn"),
  );
}
const LANGUAGE_PACKS = ["voice-pack-english", "voice-pack-hindi", "voice-pack-hinglish"];
const IDLE_UNLOAD_MS = { lite: 180_000, balanced: 600_000, quality: 900_000 };

const round1 = (value) => Math.round(value * 10) / 10;

/**
 * The optional models a fresh setup plans on this PC (see OPTIONAL_PLAN_FALLBACKS), smallest need first: the Roman
 * Hinglish ear on every profile, the Hindi Whisper backup when the speech budget carries it (the disk is checked by
 * `voiceInstallPlan`), the light Hindi voice from 8 GB of RAM, the two small denoisers on every profile but lite, and
 * on a CPU-only 16 GB PC large-v3-turbo as the optional final decoder (on disk, never the live ear, off until measured).
 * `hardware-profile.ts` `optionalPlanFor` is the same table.
 */
function optionalPlanFor(total, speechBudgetGb, profile, finalDecoder = false, tierIds = []) {
  const ids = ["hinglish-ear"];
  if (speechBudgetGb >= (manifestOf("hindi-fallback-ear")?.minRamGb ?? Infinity))
    ids.push("hindi-fallback-ear");
  if (total >= 8) ids.push("hindi-light-tts");
  if (profile !== "lite") ids.push("denoise-gtcrn", "denoise-dpdfnet");
  if (finalDecoder) ids.push(STT_CATALOG[FINAL_DECODER_SIZE]);
  // The best ears of the tier (speechTierPlan), each only when the speech budget carries its resident memory.
  for (const id of tierIds) {
    if (!ids.includes(id) && (manifestOf(id)?.minRamGb ?? Infinity) <= speechBudgetGb) ids.push(id);
  }
  return ids;
}

/* ---------------------------------------------------------------- the speech plan per language and tier
 * One table, decided by TOTAL RAM and TOTAL video memory only (never a free reading, never what the chat models hold):
 *   T8   CPU, 8 to 15 GB      T16  CPU, 15 to 30 GB      T32  CPU, 30 GB and up
 *   G6   a verified NVIDIA card (CUDA 12 libraries found) with 6 GB or more of video memory
 *   AMD and Intel cards, a card below 6 GB and an NVIDIA card without the verified runtime follow the CPU tier of their RAM
 *   (whisper.cpp with Vulkan has no runner yet), and a failed CUDA load still retries on the CPU (kernel/stt.py).
 * Every cell is `{ id, device, compute }`: `id` is the catalog id of the pinned model (`STT_CATALOG` for the Whisper sizes).
 * `hardware-profile.ts` `speechTierPlan` is the same table; core/__tests__/voice-tier-plan.test.ts keeps them equal.
 */
const T16_MIN_RAM_GB = SIXTEEN_GB_TIER;
const T32_MIN_RAM_GB = 30;
const G6_MIN_VRAM_GB = 6;
/** The float16 line of a CT2 large model (large-v3 shaped, 3.09 GB of weights): below it int8_float16 keeps it on the card. */
const LARGE_FP16_MIN_VRAM_GB = 8;
const NO_GPU_TEXT = "no GPU available";

const cell = (id, device = "cpu", compute = "int8") => ({ id, device, compute });
const gpuCell = (id, vram, fp16From) =>
  cell(id, "cuda", vram >= fp16From ? "float16" : "int8_float16");

/** Why a GPU-only item is skipped on this PC: `no GPU available` when there is no adapter at all. */
function gpuSkipReason(vram, gpuInfo) {
  const hasGpu = vram > 0 || !!gpuInfo?.name;
  if (!hasGpu) return NO_GPU_TEXT;
  if (gpuInfo?.cudaRuntimeReady !== true)
    return `${NO_GPU_TEXT} for this model (it needs an NVIDIA card with the CUDA 12 libraries verified; ${gpuInfo?.name || "the card found"} is not used for it)`;
  return `${NO_GPU_TEXT} for this model (it needs an NVIDIA card with ${G6_MIN_VRAM_GB} GB of video memory or more, this one has ${vram} GB)`;
}

function speechTierPlan(total, vram, gpuInfo, choice) {
  const ramTier = total >= T32_MIN_RAM_GB ? "T32" : total >= T16_MIN_RAM_GB ? "T16" : "T8";
  const g6 = gpuInfo?.cudaRuntimeReady === true && vram >= G6_MIN_VRAM_GB;
  const big = ramTier !== "T8";
  const swift = cell("hinglish-ear");
  const collabora = cell("hindi-fallback-ear");
  const fastEnglish = cell(STT_CATALOG.base);
  const stt = {
    english: {
      fast: fastEnglish,
      best: g6
        ? cell(STT_CATALOG[choice.size], choice.device, choice.compute)
        : big
          ? cell("parakeet-ear")
          : cell(STT_CATALOG.small),
      ...(ramTier === "T32" && !g6 ? { alt: cell(STT_CATALOG["large-v3-turbo"]) } : {}),
    },
    hindi: {
      fast: collabora,
      best: g6
        ? gpuCell("hindi-vaani-ear", vram, LARGE_FP16_MIN_VRAM_GB)
        : big
          ? cell("hindi-ear")
          : collabora,
    },
    romanHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-pro", vram, GPU_TURBO_FP16_MIN_VRAM_GB)
        : big
          ? cell("hinglish-ear-pro")
          : swift,
      ...(big || g6 ? { gate: { kind: "rtf", maxRtf: 1.0, fallback: "hinglish-ear" } } : {}),
    },
    mixedHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-trelis", vram, LARGE_FP16_MIN_VRAM_GB)
        : big
          ? cell("hinglish-ear-trelis")
          : collabora,
    },
    streaming: big || g6 ? cell(STREAM_EAR_ID) : null,
    languageAuto: { id: "script-ratio-lid", streamingLid: big || g6 ? STREAM_EAR_ID : null },
  };
  const kokoro = total >= T16_MIN_RAM_GB ? "kokoro-82m-fp16" : "kokoro-82m-q8f16";
  const tts = {
    chain: [
      { id: "supertonic-3", role: "first", label: "Roman Hinglish default" },
      {
        id: kokoro,
        role: "fallback",
        runner: "sherpa-onnx",
        voices: pins.planPinFor(kokoro).voices,
        wired: false,
      },
      { id: "windows-sapi", role: "last resort" },
    ],
    fastVoice: "hindi-light-tts",
    frontend: {
      id: "roman-hinglish-frontend",
      state: "planned",
      pin: "lekhani-hi",
      steps: [
        "roman-vs-english word id",
        "roman Hindi words to Devanagari",
        "numbers and dates read out",
      ],
      note: "the kernel part lands in a later change",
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
    for (const id of ["gpu-speech-large", "hindi-vaani-ear", "indic-parler-tts", "indicf5"])
      skipped.push({ id, reason });
  }
  return {
    tier: g6 ? "G6" : ramTier,
    ramTier,
    gpuClass: g6 ? "nvidia-6gb-plus" : vram > 0 || gpuInfo?.name ? "other-gpu" : "none",
    stt,
    tts,
    onDemand,
    skipped,
  };
}

/** The pinned catalog ids a tier adds to the optional install list (RAM-checked and disk-checked by the caller). */
function tierOptionalIds(plan) {
  const ids = [];
  for (const cellRow of [
    plan.stt.english.best,
    plan.stt.hindi.best,
    plan.stt.romanHinglish.best,
    plan.stt.mixedHinglish.best,
  ]) {
    if (cellRow && !Object.values(STT_CATALOG).includes(cellRow.id) && !ids.includes(cellRow.id))
      ids.push(cellRow.id);
  }
  return ids;
}

function budgetFor(totalRamGb, _freeRamGb, vramGb, gpuInfo = {}, options = {}) {
  // TOTAL memory decides (the owner's rule): the free figure is accepted for the old call shape and never changes the
  // plan; the kernel's load-time guards (kernel/stt.py) are where free memory is read, at run time.
  const notes = [];
  let total = Number(totalRamGb);
  if (!(total > 0)) {
    total = 8;
    notes.push("the memory of this PC is unknown, so it is treated as an 8 GB PC");
  }
  const cpuThreads = Math.max(1, Math.floor(Number(options.cpuThreads) || 4));
  // 8 GB uses the low end of the owner's ranges, 16 GB and up the high end.
  const t = Math.min(1, Math.max(0, (total - 8) / 8));
  const baselineGb = 4 + 2 * t;
  const headroomGb = 1 + t;
  const byTotal = Math.max(0, total - baselineGb - headroomGb);
  const speechBudgetGb = round1(Math.min(SPEECH_CAP_GB, byTotal));
  const need = residentNeedGb;
  const sixteen = total >= SIXTEEN_GB_TIER;
  notes.push(
    `memory policy: about ${round1(baselineGb)} GB for Windows, Electron and FRIDAY, up to ${SPEECH_CAP_GB} GB for speech (${speechBudgetGb} GB here), ${round1(headroomGb)} GB kept free`,
  );

  // The card's TOTAL video memory decides, never a free reading and never what the chat models hold (owner rule): from
  // 7 GB turbo at float16, from 3 GB turbo at int8_float16, from 1.2 GB the small ear on the GPU at int8_float16, below
  // that the CPU table. `options.llmResidentVramGb` is accepted for the old call shape and ignored; a CUDA load that
  // fails still retries on the CPU in the kernel (kernel/stt.py open_whisper).
  const vram =
    Number(vramGb) > 0 ? Number(vramGb) : Number(gpuInfo?.vramGb) > 0 ? Number(gpuInfo.vramGb) : 0;
  // `cudaRuntimeReady` is the KERNEL's verdict (cuBLAS 12 and cuDNN 9 found, or installed by this same setup) and is
  // the only thing that picks a GPU size. `cudaDriverReady` alone only offers an upgrade the installer and Doctor show.
  const verified = gpuInfo?.cudaRuntimeReady === true;
  const driverOnly =
    !verified && gpuInfo?.cudaDriverReady === true && (vram > 0 || !!gpuInfo?.name);
  const gpuFits = verified && vram >= GPU_SPEECH_SMALL_MIN_VRAM_GB;
  const turboFits = verified && vram >= GPU_SPEECH_MIN_VRAM_GB;
  const weakCpu = options.cpuClass === "low";
  let device = "cpu";
  let size;
  let compute = "int8";
  if (turboFits && sixteen) {
    device = "cuda";
    size = "large-v3-turbo";
    compute = vram >= GPU_TURBO_FP16_MIN_VRAM_GB ? "float16" : "int8_float16";
  } else {
    if (total >= SMALL_MIN_RAM_GB && speechBudgetGb >= need("small")) size = "small";
    else if (total >= 4) size = "base";
    else size = "tiny";
    if (gpuFits) {
      device = "cuda";
      compute = turboFits ? "float16" : "int8_float16";
    }
    if (device === "cpu" && weakCpu && size === "small") {
      size = "base";
      notes.push(
        "a low-end processor listens with base, which keeps the reply inside the latency budget",
      );
    }
  }
  if (!verified && (vram > 0 || gpuInfo?.name)) {
    notes.push(
      `${gpuInfo?.name || "a GPU"} was found but the CUDA 12 libraries (cuBLAS 12, cuDNN 9) are not verified, so speech stays on the CPU in int8; FRIDAY never downloads CUDA libraries from third parties`,
    );
    if (driverOnly) {
      notes.push(
        "the NVIDIA driver can run CUDA 12 programs, so installing the CUDA runtime libraries would let the GPU carry speech",
      );
    }
  } else if (device === "cuda") {
    notes.push(
      `GPU speech: the CUDA 12 libraries are verified and the card has ${vram} GB of video memory in total${compute === "int8_float16" ? `; ${size} runs at int8_float16 to fit` : ""}`,
    );
  } else if (verified) {
    notes.push(
      `the GPU has ${vram} GB of video memory in total, below the ${GPU_SPEECH_SMALL_MIN_VRAM_GB} GB GPU speech needs, so it stays on the CPU`,
    );
  }
  if (device === "cpu") {
    notes.push(
      sixteen && !weakCpu
        ? `CPU only: ${size} int8 is the live ear; large-v3-turbo is kept on disk as the optional final decoder and is off until it is measured on this PC; medium and large-v3 are never loaded automatically on the CPU; choose one in Settings to load it yourself`
        : `CPU only: ${size} int8 is the live ear; medium, large-v3-turbo and large-v3 are never loaded automatically on the CPU; choose one in Settings to load it yourself`,
    );
  }

  const ladder = ["tiny", "base", "small", "medium", "large-v3-turbo"];
  const allowedSizes = ladder.slice(0, ladder.indexOf(size) + 1);
  const profile =
    device === "cuda" && size !== "small" ? "quality" : size === "small" ? "balanced" : "lite";
  const ear = STT_CATALOG[size];
  const hindiPunct = size !== "tiny" && profile !== "lite";
  // What a fresh setup fetches (the rest of each pack stays optional, on demand): the helpers, the primary ear, the
  // voice, and the Hindi ear (with its punctuation model when the budget is not the lite one).
  const wanted = [
    "silero-vad",
    "smart-turn",
    ear,
    "supertonic-3",
    "hindi-ear",
    ...(hindiPunct ? ["hindi-punct"] : []),
  ];
  const install = wanted.filter((id, at) => wanted.indexOf(id) === at);
  // A CPU-only 16 GB PC keeps large-v3-turbo on disk as the final decoder of a turn (never the live ear). It stays off
  // until a benchmark on this PC shows it fast enough (the pin's `cpuOk` is false and its RAM figure is estimated).
  const cpuFinal = device === "cpu" && sixteen && !weakCpu;
  const speechTier = speechTierPlan(total, vram, gpuInfo, { size, device, compute });
  const tierIds = tierOptionalIds(speechTier).filter((id) => !install.includes(id));
  const optionalInstall = optionalPlanFor(total, speechBudgetGb, profile, cpuFinal, tierIds);
  const packs = VOICE_PACKS.filter((pack) => LANGUAGE_PACKS.includes(pack.id)).map((pack) => {
    const members = packMemberIds(pack, size);
    return {
      id: pack.id,
      install: members.filter((id) => install.includes(id)),
      optional: members.filter((id) => !install.includes(id)),
      skipped: [],
    };
  });
  return {
    profile,
    sttSize: size,
    sttDevice: device,
    sttCompute: compute,
    ttsEngine: "supertonic",
    packs,
    install,
    optionalInstall,
    allowedSizes,
    maxResidentModels: 2,
    idleUnloadMs: IDLE_UNLOAD_MS[profile],
    threads: Math.min(cpuThreads, Math.max(4, Math.min(8, Math.floor(cpuThreads / 2)))),
    speechBudgetGb,
    speechTier,
    notes,
    ...(cpuFinal
      ? {
          finalDecoder: {
            size: FINAL_DECODER_SIZE,
            catalogId: STT_CATALOG[FINAL_DECODER_SIZE],
            auto: false,
            reason: "kept on disk as the final decoder; off until it is measured on this PC",
          },
        }
      : {}),
    // The driver is ready but the runtime libraries are not verified: the CPU default above stays, and this is what the
    // installer and Doctor show. It never says CUDA works.
    ...(driverOnly
      ? {
          gpuUpgrade: {
            needs: "cuda-runtime",
            vramGb: round1(vram),
            detail: `${gpuInfo?.name || "GPU"} found; install the CUDA runtime libraries (cuBLAS 12, cuDNN 9) to use it for speech`,
          },
        }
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
  const gpu = {
    name: "",
    vramGb: 0,
    vramFreeGb: undefined,
    source: "none",
    cudaRuntimeReady: deps.cudaRuntimeReady === true,
    cudaDriverReady: facts?.cudaReady === true,
  };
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
  try {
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
  return {
    totalRamGb,
    freeRamGb,
    cpuThreads: host.cpus().length,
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
    ...options,
  });
}

/**
 * The live streaming ear under `voice.streamEngine` "auto" (the shipped default): on only when this PC has at least
 * 12 GB of RAM and 4 cores AND a first-run self-bench of the ear (10 synthetic chunks of 320 ms, kernel/stream_ear.py
 * `self_bench`) computes a chunk in 160 ms or less at the 95th percentile, half of real time. A named engine is the
 * owner's choice and is never gated; "off" is always off. electron/stt.cjs stores the bench and re-runs it when the
 * hardware facts change.
 */
const STREAM_AUTO = Object.freeze({
  minRamGb: 12,
  minCores: 4,
  benchChunks: 10,
  chunkMs: 320,
  p95LimitMs: 160,
});

/** The hardware half of the "auto" rule: `{ eligible, reason, detail }`, reason `ok`, `low-ram` or `few-cores`. */
function streamAutoHardware(facts = {}) {
  const ram = Number(facts.totalRamGb);
  const cores = Math.floor(Number(facts.cores));
  if (!(ram >= STREAM_AUTO.minRamGb)) {
    const known = ram > 0 ? `${round1(ram)} GB` : "an unknown amount of";
    return {
      eligible: false,
      reason: "low-ram",
      detail: `the live streaming ear stays off: this PC has ${known} RAM, it needs ${STREAM_AUTO.minRamGb} GB`,
    };
  }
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

const mb = (bytes) => `${Math.round(bytes / 1024 ** 2)} MB`;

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
  const onDisk = new Set(voiceModelsOnDisk(root, exists).map((row) => row.catalogId));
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
    else if (!essential.has(id) && facts.minRamGb > budget.speechBudgetGb) {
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
  // English streaming speech: the pinned file set (real bytes, real presence). When it must be fetched the plan carries
  // the per-file jobs (url, SHA-256, bytes), so the fetcher needs no second list.
  const moonshine = fileSets().find((set) => set.id === "moonshine-en");
  const moonshineHere = fileSetReady(root, "moonshine-en", { exists });
  const moonshineItem = extraItem(
    "moonshine-en",
    "engine",
    moonshine?.diskBytes ?? MOONSHINE_DISK_BYTES,
    moonshineHere,
  );
  if (moonshineItem.state === "download") moonshineItem.jobs = fileSetJobs(root, "moonshine-en");
  extras.push(moonshineItem);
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
  for (const id of budget.optionalInstall) {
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
    else {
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
    optionalItems.push(item);
  }
  // A size the plan keeps as an optional row (the final decoder) is a normal row, never a blocked one.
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
  const packed = new Set(budget.install);
  const optional = [
    ...new Set(budget.packs.flatMap((pack) => pack.optional).filter((id) => !packed.has(id))),
  ];
  const gpu = probe.gpu?.name
    ? `${probe.gpu.name}${probe.gpu.vramGb ? `, ${probe.gpu.vramGb} GB` : ""}${budget.sttDevice === "cuda" ? "" : ", not used"}`
    : "no usable GPU";
  const lines = [
    `[FRIDAY] INFO     voice profile: ${budget.profile} (${probe.totalRamGb} GB RAM, ${gpu}): ${budget.sttSize} ${budget.sttCompute} on the ${budget.sttDevice === "cuda" ? "GPU" : "CPU"}, up to ${budget.speechBudgetGb} GB of RAM for speech`,
    ...budget.notes.map((note) => `[FRIDAY] INFO     ${note}`),
    ...(budget.gpuUpgrade ? [`[FRIDAY] INFO     ${budget.gpuUpgrade.detail}`] : []),
  ];
  for (const item of items) {
    if (item.state === "on-disk")
      lines.push(`[FRIDAY] ok       ${item.id} already on disk (${mb(item.bytes)})`);
    else if (item.state === "download")
      lines.push(`[FRIDAY] INFO     ${item.id} will be fetched (${mb(item.bytes)})`);
    else lines.push(`[FRIDAY] INFO     ${item.id} skipped: ${item.reason}`);
  }
  if (diskNotice) lines.push(`[FRIDAY] NOTICE: ${diskNotice.text}`);
  for (const item of streamEar ? [streamEar] : []) {
    if (item.state === "on-disk")
      lines.push(`[FRIDAY] ok       ${item.id} already on disk (${mb(item.bytes)}), reused`);
    else if (item.state === "download")
      lines.push(`[FRIDAY] INFO     ${item.id} will be fetched (${mb(item.bytes)})`);
    else lines.push(`[FRIDAY] INFO     ${item.id} skipped: ${item.reason}`);
  }
  for (const item of optionalItems) {
    if (item.state === "on-disk")
      lines.push(`[FRIDAY] ok       ${item.id} (optional) already on disk (${mb(item.bytes)})`);
    else if (item.state === "download")
      lines.push(`[FRIDAY] INFO     ${item.id} (optional) will be fetched (${mb(item.bytes)})`);
    else lines.push(`[FRIDAY] INFO     ${item.id} (optional) skipped: ${item.reason}`);
  }
  for (const row of blocked) {
    row.line = `[FRIDAY] INFO     ${row.id} skipped: ${row.reason}`;
    lines.push(row.line);
  }
  // The plan's own skips (a GPU-only item on a PC without a usable card): rows with their reason, never a failure.
  const speechTier = budget.speechTier;
  lines.push(
    `[FRIDAY] INFO     speech tier ${speechTier.tier}: ${speechTier.tts.chain.map((link) => link.id).join(" -> ")}`,
  );
  for (const row of speechTier.skipped) {
    row.line = `[FRIDAY] INFO     ${row.id} skipped: ${row.reason}`;
    lines.push(row.line);
  }
  if (optional.length) {
    lines.push(
      `[FRIDAY] INFO     optional, on demand from the Models page: ${optional.join(", ")}`,
    );
  }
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
    downloadBytes: planned,
    diskNotice,
    lines,
  };
}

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
    const audit = await pins.auditDir(plan.dir, plan.pin, { ...deps, hash: verify === "hash" });
    if (audit.ok) return { ok: true, dir: plan.dir, downloaded: false, plan, verified: verify };
    repaired = pins.removeBad(plan.dir, audit, deps.remove);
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
    const after = await pins.auditDir(plan.dir, plan.pin, { ...deps, hash: verify === "hash" });
    if (!after.ok) {
      return {
        ok: false,
        cause: "checksum",
        error: `the speech weights do not match their pin (${[...after.missing, ...after.wrongSize, ...after.wrongDigest].join(", ")})`,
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
  STT_REPOS,
  STT_FALLBACK_REPOS,
  STT_CATALOG,
  sttPlan,
  voiceModelsOnDisk,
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
  voiceInstallPlan,
  probeHardware,
  TTS_REPO,
  TTS_ARCHIVE_REPO,
  HF_MIRROR_HOST,
  withOptInMirrors,
  RELEASE_LABEL,
  LOCAL_LABEL,
  OFFICIAL_LABEL,
  readFridayModels,
  fridayReleasePlan,
  localBundleSource,
  withFridayRelease,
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
  NEEDS_RELEASE,
  derivedEarPlan,
  derivedEarPin,
  derivedEarState,
  derivedEarSources,
  communityEarPlan,
  communityEarPin,
  withCommunityRoad,
  COMMUNITY_LABEL,
};
