/**
 * Voice weights FRIDAY downloads on demand. This file is the CHOICE: the repository, the file list, the licence and the
 * facts of every model, and a planning size hint per file. It holds no commit, no SHA-256 and no exact size: those come
 * from the resolver (`electron/pin-resolver.cjs`), which reads the Hugging Face model API at run time (`?blobs=true`: the
 * commit `main` points at, and for a large file its LFS digest). `pinSpec(id)` names what to resolve, `resolvedPin(id)`
 * reads the stored answer, and `PINS` rows show the same answer as `revision`, `sha256` and `bytes` (null while a file
 * is not resolved), so every reader keeps its shape. Nothing is bundled in the EXE. The downloader fetches the commit
 * the resolver found, refuses a file whose digest or size differs, and a repair deletes only the file that failed.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/**
 * The licence record of every pin, read from each repository's own tag and card (the Hugging Face API at the pinned
 * revision) and from the official licence page, all re-read on 2026-11-27. `license` (the plain id string) stays as it
 * was; `licenseRecord` is the structured form the bundle gate reads:
 *   · id             the licence id (SPDX-like); the allowlist below is the only set a bundled tier may carry;
 *   · url            the official licence page (HTTP 200 on 2026-11-27);
 *   · redistribution permissive (MIT, Apache-2.0: keep the notices), attribution (credit and a copy of the agreement),
 *                    use-restricted (OpenRAIL-M: the use limits travel with the copy) or refused (never bundled).
 * No licence text body is kept in the repository: whether FRIDAY redistributes weights at all is the owner's decision,
 * and until then every weight is downloaded from the official repository on the owner's PC and never bundled.
 */
const LICENCES = {
  MIT: { url: "https://opensource.org/license/mit", redistribution: "permissive" },
  "Apache-2.0": {
    url: "https://www.apache.org/licenses/LICENSE-2.0",
    redistribution: "permissive",
  },
  // Smart Turn (pipecat-ai/smart-turn-v3): the pinned revision f766f81d's README front matter reads `license: bsd-2-clause`
  // and the upstream LICENSE reads "BSD 2-Clause License"; both re-read on 2026-11-27.
  "BSD-2-Clause": {
    url: "https://opensource.org/license/bsd-2-clause",
    redistribution: "permissive",
  },
  "CC-BY-4.0": {
    url: "https://creativecommons.org/licenses/by/4.0/",
    redistribution: "attribution",
  },
  "OpenRAIL-M": {
    // The model card names the licence and links its text (the LICENSE file at the branch head, a moving address, so the card is the record).
    url: "https://huggingface.co/Supertone/supertonic-3",
    redistribution: "use-restricted",
  },
  "NVIDIA-Open-Model-License": {
    url: "https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/",
    redistribution: "attribution",
  },
  "OpenMDW-1.1": { url: "https://openmdw.ai/license/1-1/", redistribution: "attribution" },
  // eSpeak NG (the phonemiser data of the sherpa-onnx Kokoro path): GPL-3.0-or-later, so it is never bundled; it is an
  // optional download from the official upstream, read by the runner as data.
  "GPL-3.0-or-later": {
    url: "https://www.gnu.org/licenses/gpl-3.0.html",
    redistribution: "refused",
  },
};
const LICENCE_CHECKED_AT = "2026-11-27";
const REDISTRIBUTION_CLASSES = ["permissive", "attribution", "use-restricted", "refused"];

/** The licence the upstream NVIDIA card names for the streaming ear's base model (the pinned copy carries the older tag). */
const UPSTREAM_OPENMDW = {
  id: "OpenMDW-1.1",
  url: LICENCES["OpenMDW-1.1"].url,
  source: "https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b",
  checkedAt: "2026-11-28",
};

function licence(id) {
  const known = LICENCES[id];
  return {
    id,
    url: known.url,
    redistribution: known.redistribution,
    checkedAt: LICENCE_CHECKED_AT,
  };
}

/** True for a licence id that is copyleft (GPL, LGPL, AGPL), non-commercial (NC) or share-alike (SA), by its name. */
function isCopyleftOrRestricted(id) {
  const text = String(id || "").toUpperCase();
  return /(^|[^A-Z])[AL]?GPL/.test(text) || /(^|[^A-Z0-9])(NC|SA)([^A-Z0-9]|$)/.test(text);
}

/**
 * The bundle gate: may this pin ship inside the installer or a bundled tier? Pure. It refuses a pin with no record,
 * a licence id that is not on the allowlist (unknown), a copyleft, non-commercial or share-alike id, a class outside
 * the four, a `refused` class, and a record whose url is not https.
 */
function bundleAllowed(pin) {
  const rec = pin?.licenseRecord;
  if (!rec || typeof rec !== "object") return false;
  const id = String(rec.id || "");
  if (!id || isCopyleftOrRestricted(id)) return false;
  if (!Object.prototype.hasOwnProperty.call(LICENCES, id)) return false;
  if (!REDISTRIBUTION_CLASSES.includes(rec.redistribution) || rec.redistribution === "refused")
    return false;
  if (typeof rec.url !== "string" || !rec.url.startsWith("https://")) return false;
  return true;
}

/* ------------------------------------------------------------------ the resolver overlay
 * `revision`, `sha256` and `bytes` of every pin are read from the resolver's stored answer (`<root>/cache/resolved.json`,
 * one entry per file, id `hf:<repo>:<file>`), with no network, and are null for a file that is not resolved. The stored
 * answer is read at most once per OVERLAY_MS; `refreshResolved()` forgets it at once (voice-weights.cjs calls it after a
 * resolve).
 */
const OVERLAY_MS = 2000;
const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT_NAME = /^[0-9A-Za-z._-]{1,80}$/;
let resolverModule;
let overlayMemo = new Map();
let overlayAt = 0;

function resolver() {
  if (resolverModule === undefined) {
    try {
      resolverModule = require("./pin-resolver.cjs");
    } catch {
      resolverModule = null;
    }
  }
  return resolverModule;
}

/** Forget the stored answers read so far: the next read looks at the file again. */
function refreshResolved() {
  overlayMemo = new Map();
  overlayAt = 0;
}

function storedRecord(id, root) {
  try {
    return resolver()?.readResolved(id, root === undefined ? {} : { root }) || null;
  } catch {
    return null;
  }
}

function overlayRecord(id) {
  const now = Date.now();
  if (now - overlayAt > OVERLAY_MS) {
    overlayMemo = new Map();
    overlayAt = now;
  }
  if (!overlayMemo.has(id)) overlayMemo.set(id, storedRecord(id));
  return overlayMemo.get(id);
}

const HF_ID = (repo, file) => `hf:${repo}:${file}`;

/**
 * The resolved copy of a set of files: one commit for all of them, and each file's digest and exact size. Null when any
 * file is not resolved or the files sit at different commits (they were not read together: resolve again).
 */
function snapshotOf(ids, lookup) {
  let revision = "";
  const files = [];
  for (const { name, id } of ids) {
    const rec = lookup(id);
    const commit = String(rec?.version || rec?.tag || "");
    // The commit (or release tag) goes into a download address: only plain name characters, nothing else.
    if (!rec || !COMMIT_NAME.test(commit)) return null;
    if (revision && commit !== revision) return null;
    revision = commit;
    files.push({
      name,
      sha256: HEX64.test(String(rec.sha256 || "")) ? String(rec.sha256) : null,
      bytes: Number.isSafeInteger(rec.size) && rec.size > 0 ? rec.size : null,
    });
  }
  return files.length ? { revision, files } : null;
}

/**
 * One value of the overlay, read lazily: null while the file is not resolved. A value assigned to it (a test's own pin)
 * wins over the stored answer, so a copy of the table can still be edited.
 */
function defineLive(target, key, read) {
  let assigned;
  let isAssigned = false;
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get: () => (isAssigned ? assigned : read()),
    set: (value) => {
      assigned = value;
      isAssigned = true;
    },
  });
}

/** Give a pin's file rows `sha256` and `bytes`, and the pin its `revision`, from the stored answers of `idOf(name)`. */
function wirePin(pin, idOf) {
  const names = Object.keys(pin.files);
  for (const [name, row] of Object.entries(pin.files)) {
    const rec = () => overlayRecord(idOf(name));
    defineLive(row, "sha256", () => {
      const sha = String(rec()?.sha256 || "");
      return HEX64.test(sha) ? sha : null;
    });
    defineLive(row, "bytes", () => {
      const size = rec()?.size;
      return Number.isSafeInteger(size) && size > 0 ? size : null;
    });
  }
  defineLive(
    pin,
    "revision",
    () =>
      snapshotOf(
        names.map((name) => ({ name, id: idOf(name) })),
        overlayRecord,
      )?.revision ?? null,
  );
}

/** Add `repo` and the live fields to every row of a pin table (keyed by repository, or by catalog id with `repo` set). */
function wireTable(table, repoOf) {
  for (const [key, pin] of Object.entries(table)) {
    const repo = repoOf(key, pin);
    if (!Object.prototype.hasOwnProperty.call(pin, "repo")) pin.repo = repo;
    wirePin(pin, (name) => HF_ID(repo, name));
  }
}

const PINS = {
  "Systran/faster-whisper-base": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 2309 },
      "model.bin": { sizeHint: 145217532 },
      "tokenizer.json": { sizeHint: 2203239 },
      "vocabulary.txt": { sizeHint: 459861 },
    },
  },
  "Systran/faster-whisper-large-v3": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 2394 },
      "model.bin": { sizeHint: 3087284237 },
      "preprocessor_config.json": { sizeHint: 340 },
      "tokenizer.json": { sizeHint: 2480617 },
      "vocabulary.json": { sizeHint: 1068114 },
    },
  },
  "Systran/faster-whisper-medium": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 2257 },
      "model.bin": { sizeHint: 1527906378 },
      "tokenizer.json": { sizeHint: 2203239 },
      "vocabulary.txt": { sizeHint: 459861 },
    },
  },
  "Systran/faster-whisper-small": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 2370 },
      "model.bin": { sizeHint: 483546902 },
      "tokenizer.json": { sizeHint: 2203239 },
      "vocabulary.txt": { sizeHint: 459861 },
    },
  },
  "Systran/faster-whisper-tiny": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 2249 },
      "model.bin": { sizeHint: 75538270 },
      "tokenizer.json": { sizeHint: 2203239 },
      "vocabulary.txt": { sizeHint: 459861 },
    },
  },
  "dropbox-dash/faster-whisper-large-v3-turbo": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 2263 },
      "model.bin": { sizeHint: 1617884929 },
      "preprocessor_config.json": { sizeHint: 340 },
      "tokenizer.json": { sizeHint: 2710337 },
      "vocabulary.json": { sizeHint: 1068114 },
    },
  },
  "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "config.json": { sizeHint: 119 },
      "model.int8.onnx": { sizeHint: 137677313 },
      "vocab.txt": { sizeHint: 2700 },
    },
  },
  // The Hinglish ear: a Whisper-base fine-tune (Oriserve) converted to CTranslate2 int8, 78 MB, Apache-2.0.
  // It writes Hindi speech in Roman letters, so it is used only in the explicit Hinglish (Roman) listening mode.
  "MSpider3/whisper-hindi2hinglish-swift-ct2": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      "config.json": { sizeHint: 2789 },
      "model.bin": { sizeHint: 76396677 },
      "preprocessor_config.json": { sizeHint: 339 },
      "tokenizer.json": { sizeHint: 3930462 },
      "vocabulary.json": { sizeHint: 1068101 },
    },
  },
  // The Hindi fallback: Collabora's Whisper-small Hindi fine-tune, CTranslate2. CC-BY-4.0. Used instead of generic small only when Hindi is chosen and the Hindi ear is missing.
  "collabora/faster-whisper-small-hindi": {
    license: "CC-BY-4.0",
    licenseRecord: licence("CC-BY-4.0"),
    files: {
      "config.json": { sizeHint: 1512 },
      "model.bin": { sizeHint: 483546977 },
      "preprocessor_config.json": { sizeHint: 339 },
      "tokenizer.json": { sizeHint: 2480466 },
      "vocabulary.json": { sizeHint: 1068103 },
    },
  },
  // The optional Hindi punctuation model (kernel/hindi_punct.py): an ONNX graph and its SentencePiece model, 234 MB,
  // Apache-2.0. Run by onnxruntime and sentencepiece directly; the `punctuators` package needs torch and is not used.
  "1-800-BAD-CODE/punct_cap_seg_47_language": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      "config.yaml": { sizeHint: 516 },
      "punct_cap_seg_47lang.onnx": { sizeHint: 232986305 },
      "spe_unigram_64k_lowercase_47lang.model": { sizeHint: 1186519 },
    },
  },
  // The optional light Hindi voice (kernel/tts_hindi_light.py): three ONNX graphs, 91 MB. The model files are
  // CC-BY-4.0: the licence text is kept next to the weights. The package code in the repository is not downloaded; FRIDAY's own
  // thin Devanagari frontend replaces it.
  "sulabhkatiyar/indic-tiny-tts-hindi": {
    license: "CC-BY-4.0",
    licenseRecord: licence("CC-BY-4.0"),
    files: {
      "LICENSE.md": { sizeHint: 2976 },
      "config.json": { sizeHint: 3443 },
      "onnx/flow_decoder.onnx": { sizeHint: 19169253 },
      "onnx/onnx_manifest.json": { sizeHint: 3117 },
      "onnx/text_encoder.onnx": { sizeHint: 17695838 },
      "onnx/vocoder.onnx": { sizeHint: 54150036 },
    },
  },
  // FRIDAY Voice Live (kernel/tts_pocket.py): the multilingual Pocket TTS of Thanushttk, a fine-tune of Kyutai's Pocket TTS
  // (the Mimi codec included), as the int8 ONNX export of btxev3; only its Hindi and English folder is fetched. CC-BY-4.0:
  // the makers are named in docs/FRIDAY_VOICE_ENGINE.md. It is downloaded on the owner's PC and never packed. Kyutai's terms
  // go with it: no voice is copied without the person's consent, which is why making a voice asks for it.
  "btxev3/pocket-tts-onnx": {
    license: "CC-BY-4.0",
    licenseRecord: licence("CC-BY-4.0"),
    files: {
      "indic-thanushttk/bos_before_voice.npy": { sizeHint: 4224 },
      "indic-thanushttk/bundle.json": { sizeHint: 13121 },
      "indic-thanushttk/flow_lm_flow_int8.onnx": { sizeHint: 9963816 },
      "indic-thanushttk/flow_lm_main_int8.onnx": { sizeHint: 75833759 },
      "indic-thanushttk/mimi_decoder_int8.onnx": { sizeHint: 22693416 },
      "indic-thanushttk/mimi_encoder_int8.onnx": { sizeHint: 20351309 },
      "indic-thanushttk/text_conditioner_int8.onnx": { sizeHint: 16388372 },
      "indic-thanushttk/tokenizer.model": { sizeHint: 310300 },
    },
  },
  "Supertone/supertonic-3": {
    license: "OpenRAIL-M",
    licenseRecord: licence("OpenRAIL-M"),
    files: {
      "config.json": { sizeHint: 174 },
      "onnx/duration_predictor.onnx": { sizeHint: 3700147 },
      "onnx/text_encoder.onnx": { sizeHint: 36416150 },
      "onnx/tts.json": { sizeHint: 8253 },
      "onnx/unicode_indexer.json": { sizeHint: 277676 },
      "onnx/vector_estimator.onnx": { sizeHint: 256534781 },
      "onnx/vocoder.onnx": { sizeHint: 101424195 },
      "voice_styles/F1.json": { sizeHint: 292046 },
      "voice_styles/F2.json": { sizeHint: 292423 },
      "voice_styles/F3.json": { sizeHint: 290794 },
      "voice_styles/F4.json": { sizeHint: 291808 },
      "voice_styles/F5.json": { sizeHint: 291479 },
      "voice_styles/M1.json": { sizeHint: 291748 },
      "voice_styles/M2.json": { sizeHint: 292055 },
      "voice_styles/M3.json": { sizeHint: 290198 },
      "voice_styles/M4.json": { sizeHint: 291522 },
      "voice_styles/M5.json": { sizeHint: 291469 },
    },
  },
  // Optional, off by default, never fetched on its own. Read from the Hugging Face API (`?blobs=true`, lfs.sha256) on
  // 2026-11-26 and the pinned file downloaded and hashed here. Only the one 16 kHz ONNX graph, `dpdfnet2` (the smallest
  // of the 16 kHz family, 10.2 MB), is pinned: the repository also holds dpdfnet4 and dpdfnet8, 8 kHz and 48 kHz graphs,
  // TFLite and checkpoint files, none of which FRIDAY uses. A streaming speech-enhancement model (Apache-2.0, Ceva-IP):
  // one 10 ms spectrum frame in, one frame out, with a flat state vector. `kernel/denoise_onnx.py` runs it (A/B tool
  // only; no live path or setting connects it yet).
  "Ceva-IP/DPDFNet": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      "onnx/dpdfnet2.onnx": { sizeHint: 10178747 },
    },
  },
  // GTCRN, the small clean-up engine (planned by setup on every profile as `denoise-gtcrn`; the listening plan picks it per turn): an ultra-light 16 kHz streaming denoiser (MIT, upstream
  // Xiaobin-Rong/gtcrn). This copy (TigreGotico/audiosronnx-gtcrn, MIT) holds the same bytes as bitsydarel/gtcrn-onnx
  // (the sha256 is identical); the graph carries three cache tensors, so it is the streaming export (read with
  // onnxruntime 1.32 on 2026-11-26: `mix [1,257,1,2]` plus conv, tra and inter caches). Read from the Hugging Face API
  // on 2026-11-26 and the file downloaded and hashed here. `kernel/denoise_onnx.py` runs it.
  "TigreGotico/audiosronnx-gtcrn": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "gtcrn_simple.onnx": { sizeHint: 535638 },
    },
  },
  // The speaker model of the owner check (CC-BY-4.0): WeSpeaker ECAPA-TDNN512-LM from its own publisher, 80-bin Kaldi
  // filterbank in, one 192-number voice embedding out. It replaces the int8 ResNet34, which took 678 ms of processor time
  // for two seconds of speech where this one takes 22 ms (measured 2026-12-26, one thread) and lets fewer strangers pass.
  "Wespeaker/wespeaker-ecapa-tdnn512-LM": {
    license: "CC-BY-4.0",
    licenseRecord: licence("CC-BY-4.0"),
    files: {
      "voxceleb_ECAPA512_LM.onnx": { sizeHint: 24861931 },
    },
  },
  // A Hindi Whisper large-v3 fine-tune (ARTPARK-IISc Vaani, Apache-2.0) converted to CTranslate2 by a community account.
  // A CANDIDATE, never a default: the publisher's own WER table is in the registry, FRIDAY has not measured it. The
  // repository carries no `tokenizer.json`, and faster-whisper then asks the network for one, so it stays unusable until
  // the large-v3 `tokenizer.json` pinned under Systran/faster-whisper-large-v3 is put beside it (see voice-engine-registry.ts).
  "bjollans/whisper-large-v3-vaani-hindi-ct2": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      "config.json": { sizeHint: 2394 },
      "model.bin": { sizeHint: 3087284237 },
      "preprocessor_config.json": { sizeHint: 340 },
      "vocabulary.json": { sizeHint: 1068114 },
    },
  },
  // The Hinglish mixed-script ear: Trelis Research's Whisper large-v3 fine-tune (Apache-2.0, trained from ARTPARK-IISc
  // Vaani) converted to CTranslate2 int8 by a community account (`int8/` folder, weights unchanged). It answers Hindi in
  // Devanagari and English words in Latin letters in one line (the card's `<|mixedcode|>` marker, token 51866, put after
  // the language token). A CANDIDATE, never a default, on demand only: the publisher's WER table is a lead, FRIDAY's own
  // measurement is in the registry (voice-engine-table.ts). The parent is Trelis/whisper-hinglish-preview; every
  // file below is read at the commit the resolver finds (the digest comes from the Hugging Face API), and the 1,556,723,863-byte model.bin is the size the planner expects. The repository's own LICENSE (Apache-2.0
  // text) is pinned beside the weights so the licence travels with them. Its `tokenizer.json` stops at id 51865 (it does not hold the marker),
  // while `vocabulary.json` and the model hold id 51866: the marker is written as that id, never encoded from text.
  "nikh360pro/capsbro-hinglish-ct2": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      LICENSE: { sizeHint: 11358 },
      "int8/config.json": { sizeHint: 2634 },
      "int8/model.bin": { sizeHint: 1556723863 },
      "int8/preprocessor_config.json": { sizeHint: 357 },
      "int8/tokenizer.json": { sizeHint: 2480617 },
      "int8/vocabulary.json": { sizeHint: 1120001 },
    },
  },
  // Optional streaming ear candidate, never a default; setup fetches it only when the voice plan says this PC can carry
  // it (electron/voice-weights.cjs streamEarDecision), each file checked against the digest below. NVIDIA Nemotron 3.5 ASR
  // Streaming 0.6B (cache-aware FastConformer RNN-T, 128 language prompt slots incl. hi-IN and en-US), exported to ONNX
  // by soniqo with an INT8 encoder and FP32 decoder and joint: a fixed 320 ms chunk, 32 mel frames per pass. Read from the
  // Hugging Face tree API on 2026-11-26: each large file carries its LFS SHA-256, the three small files were fetched at the
  // pinned revision and hashed here, and every digest and size was re-checked against the downloaded bytes. The card names
  // an `encoder.onnx.data` that this revision does not hold: the 657,558,932-byte encoder.onnx carries its weights inline.
  // The weights are the NVIDIA Open Model License: the repository's own tag and card text, re-read on 2026-11-27 (the
  // API at the pinned revision gives license_name nvidia-open-model-license). The upstream model nvidia/nemotron-3.5-asr-
  // streaming-0.6b now says OpenMDW-1.1 ("Governing Terms: Use of the model is governed by the OpenMDW-1.1 license"),
  // kept as `licenseRecord.upstream`; the int4 repository of another publisher is tagged MIT. Both agreements ask for a
  // copy of the agreement with a redistributed copy; neither is NC, SA or copyleft. The conflict is also recorded in
  // docs/FRIDAY_VOICE_ENGINE.md. FRIDAY never bundles or redistributes the files: the owner's PC fetches them from the
  // official repository. Run by FRIDAY's own onnxruntime loop (kernel/transducer_loop.py), no torch.
  "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8": {
    license: "NVIDIA-Open-Model-License",
    licenseRecord: {
      ...licence("NVIDIA-Open-Model-License"),
      upstream: UPSTREAM_OPENMDW,
    },
    files: {
      "config.json": { sizeHint: 602 },
      "decoder.onnx": { sizeHint: 4345 },
      "decoder.onnx.data": { sizeHint: 59760640 },
      "encoder.onnx": { sizeHint: 657558932 },
      "joint.onnx": { sizeHint: 2023 },
      "joint.onnx.data": { sizeHint: 37822592 },
      "languages.json": { sizeHint: 2020 },
      "vocab.json": { sizeHint: 236127 },
    },
  },
  // Optional English final-pass ear (FRIDAY Ear English), a candidate that becomes a default only after its own evaluation.
  // Four files at one revision: the int8 encoder, the fused decoder and joint graph, the vocabulary and the config.
  // `kernel/nemo_ear.py` runs them unchanged (TDT greedy, onnxruntime and numpy, no torch). Each large file carries the
  // SHA-256 the Hugging Face API lists at this revision; the two small files were fetched at it and hashed (2026-11-27).
  "istupakov/parakeet-tdt-0.6b-v2-onnx": {
    license: "CC-BY-4.0",
    licenseRecord: licence("CC-BY-4.0"),
    files: {
      "config.json": { sizeHint: 97 },
      "decoder_joint-model.int8.onnx": { sizeHint: 8998286 },
      "encoder-model.int8.onnx": { sizeHint: 652184014 },
      "vocab.txt": { sizeHint: 9384 },
    },
  },
  // Optional small Hindi, Hinglish and Indian-English final-pass ear (FRIDAY Ear Swift), a candidate, never a default.
  // Only the Hindi folders are pinned: `hi/onnx` (4-bit weights) and `hi/onnx-int8` (the low-memory set), each with its
  // frontend, encoder, decoder and `shruti.json`, plus the licence and notice files that travel with the weights. The
  // other languages in the repository are not used. `kernel/shruti_ear.py` runs the graphs (onnxruntime and numpy).
  // Digests as for the other pins: LFS SHA-256 from the API at this revision, small files fetched and hashed (2026-11-27).
  "udgamlabs/Shruti-ONNX": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      LICENSE: { sizeHint: 11358 },
      NOTICE: { sizeHint: 1031 },
      "hi/onnx-int8/decoder.onnx": { sizeHint: 32293075 },
      "hi/onnx-int8/encoder.onnx": { sizeHint: 19633861 },
      "hi/onnx-int8/frontend.onnx": { sizeHint: 911143 },
      "hi/onnx-int8/shruti.json": { sizeHint: 94153 },
      "hi/onnx/decoder.onnx": { sizeHint: 20480122 },
      "hi/onnx/encoder.onnx": { sizeHint: 10604825 },
      "hi/onnx/frontend.onnx": { sizeHint: 911143 },
      "hi/onnx/shruti.json": { sizeHint: 94153 },
    },
  },
  // Optional fast English final-pass ear (FRIDAY Ear Quick), a candidate, never a default: the tiny merged-cache int8
  // encoder and decoder. The repository was renamed (the old organisation name answers with a redirect), so the new name
  // is pinned. Its vocabulary is a separate repository, pinned next. `kernel/ear_quick.py` runs it (onnxruntime and numpy).
  "moonshine-ai/moonshine": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "onnx/merged/tiny/quantized/decoder_model_merged.onnx": { sizeHint: 20243286 },
      "onnx/merged/tiny/quantized/encoder_model.onnx": { sizeHint: 7937661 },
    },
  },
  // The vocabulary of FRIDAY Ear Quick: one 2 MB file from its own repository, kept as a second pin because a pin holds
  // one repository. It is a helper row of the same ear, not a model of its own.
  "moonshine-ai/moonshine-tiny": {
    license: "MIT",
    licenseRecord: licence("MIT"),
    files: {
      "tokenizer.json": { sizeHint: 1985530 },
    },
  },
  // The Hinglish Pro ear (FRIDAY Ear Hinglish Pro): Oriserve's Whisper-Hindi2Hinglish-Apex, a fine-tune of Whisper
  // large-v3-turbo (4 decoder layers, 808,878,080 parameters, BF16), card licence apache-2.0. This pin is the SOURCE
  // checkpoint, not a runnable folder, and FRIDAY never fetches it: the ear runs from the community CTranslate2 int8
  // conversion pinned in COMMUNITY_PINS below. This pin supplies the facts and the licence. Revision and sizes read from the Hugging Face API (`?blobs=true`) on 2026-11-27; the LFS
  // SHA-256 of model.safetensors equals the digest of the downloaded bytes, and the seven small files (the API lists no
  // digest for them) were fetched at the pinned revision and hashed here. The repository holds no LICENSE file, so its
  // README (the card, with the licence front matter) is pinned beside the weights. Decode it with the language token
  // `en` for Hinglish, the card's own setting; it writes Hindi in Roman letters, so the Devanagari policy keeps it an
  // explicit mode, never the default. A CANDIDATE, on demand only.
  "Oriserve/Whisper-Hindi2Hinglish-Apex": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      "README.md": { sizeHint: 12439 },
      "added_tokens.json": { sizeHint: 34648 },
      "config.json": { sizeHint: 1194 },
      "generation_config.json": { sizeHint: 3584 },
      "model.safetensors": { sizeHint: 1617825448 },
      "preprocessor_config.json": { sizeHint: 357 },
      "tokenizer.json": { sizeHint: 3930645 },
      "vocab.json": { sizeHint: 835528 },
    },
  },
};

/**
 * A repository that was renamed answers on both names with the same revision and files. The key is the name the pin
 * is filed under, the value the other name it is also reached by: `AudioSRonnx/gtcrn` is the new home of
 * `TigreGotico/audiosronnx-gtcrn` (the old name redirects to it); the revision `eeba5e96...`, the file
 * `gtcrn_simple.onnx`, its 535,638 bytes and its SHA-256 were read from the Hugging Face API under the new name on
 * 2026-11-28 and equal this pin, and the pinned-revision file url answers 200 under it. On 2026-12-13 both
 * `AudioSRonnx/gtcrn` and `TigreGotico/audiosronnx-gtcrn` answered with a redirect on to
 * `OpenVoiceOS-Model-Exports/gtcrn` (same revision `eeba5e96...`, same file and 535,638 bytes, licence MIT), so that
 * name is listed too: one pin can have several other names (`otherNames`). The same org rename moved the Hindi ear:
 * `OpenVoiceOS/ai4bharat-indicconformer-hi-onnx` (the name its pin is filed under, so first-seen records stay valid)
 * redirects to `OpenVoiceOS-Model-Exports/ai4bharat-indicconformer-hi-onnx` (revision `8960b861...`, MIT; config.json
 * 119 bytes, model.int8.onnx 137,677,313 bytes, vocab.txt 2,700 bytes, all equal to the pinned size hints).
 * The list is explicit on purpose: no rule such as "the same repository name under any owner".
 */
const ALIASES = {
  "mobiuslabsgmbh/faster-whisper-large-v3-turbo": "dropbox-dash/faster-whisper-large-v3-turbo",
  "AudioSRonnx/gtcrn": "TigreGotico/audiosronnx-gtcrn",
  "OpenVoiceOS-Model-Exports/gtcrn": "TigreGotico/audiosronnx-gtcrn",
  "OpenVoiceOS-Model-Exports/ai4bharat-indicconformer-hi-onnx":
    "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx",
};

/**
 * A second official repository of a pinned model: the same files and SHA-256 at the revision of its own. It is a source,
 * not a model: it has no pin row, no facts and no registry entry of its own, and a folder fetched from it is certified
 * as the pinned model itself (see `canonicalRepo` and `canonicalRevision`).
 * `supertone-oss-archive/supertonic-3` is the publisher's one-commit duplicate of `Supertone/supertonic-3` (linked from
 * the Supertonic code repository); all 17 files were compared with the pin on 2026-11-24 (13 by SHA-256 of the bytes,
 * the 4 ONNX files by the SHA-256 Hugging Face lists).
 */
const MIRROR_REPOS = {
  "supertone-oss-archive/supertonic-3": {
    of: "Supertone/supertonic-3",
  },
};
// The mirror is its own repository with its own commit: the resolver reads its listing, so `revision` is its answer.
for (const [mirrorRepo, mirror] of Object.entries(MIRROR_REPOS)) {
  defineLive(
    mirror,
    "revision",
    () =>
      snapshotOf(
        Object.keys(PINS[mirror.of].files).map((name) => ({ name, id: HF_ID(mirrorRepo, name) })),
        overlayRecord,
      )?.revision ?? null,
  );
}

/** The pinned repository a name stands for: a rename and a second official repository both resolve to it. */
function canonicalRepo(repo) {
  return MIRROR_REPOS[repo]?.of || ALIASES[repo] || repo;
}

/** The revision a folder is certified at: the pinned model's own, whichever official repository supplied the bytes. */
function canonicalRevision(pin) {
  return pin?.canonicalRevision || pin?.revision;
}

/**
 * What each pinned model needs from the machine, for the hardware budget (`voice-weights.cjs` `budgetFor`) and the
 * Models page. Keyed by repository, merged with the pin by `manifestFor`; `diskBytes` is never typed here, it is the sum
 * of the pinned bytes. The numbers are the model's own working set while loaded, not the PC's RAM:
 *   · minRamGb          peak resident memory (RSS) the loaded model needs, rounded up to 0.1 GB;
 *   · recommendedRamGb  free memory to have before loading it (about 1.5 times the peak, for a long utterance);
 *   · minVramGb         video memory a GPU run needs, 0 when the CPU is enough;
 *   · cpuOk             keeps up with live speech on a typical CPU (an estimate, not a benchmark of one PC);
 *   · gpuOk             FRIDAY runs it on a GPU (CTranslate2 float16); the ONNX models ship the CPU provider only;
 *   · basis             "measured": peak RSS read on a Linux x86-64 box (4 cores, CPU int8, onnxruntime 1.32,
 *                       faster-whisper 1.2.1) while loading and decoding 8 s of audio, 2026-11-23; "estimated":
 *                       not run here, taken from the measured model of the same architecture or the publisher's size.
 * Windows adds its own overhead, so these are floors; a measured value is a floor too (real speech decodes a little more).
 */
const FACTS = {
  "Systran/faster-whisper-tiny": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: true,
    quantization: "int8 (CTranslate2, from float16)",
    fallbackPriority: "lightweight",
    basis: "measured",
    peakRssMb: 256,
  },
  "Systran/faster-whisper-base": {
    minRamGb: 0.4,
    recommendedRamGb: 0.6,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: true,
    quantization: "int8 (CTranslate2, from float16)",
    fallbackPriority: "lightweight",
    basis: "measured",
    peakRssMb: 347,
  },
  "Systran/faster-whisper-small": {
    minRamGb: 0.8,
    recommendedRamGb: 1.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: true,
    quantization: "int8 (CTranslate2, from float16)",
    fallbackPriority: "primary",
    basis: "measured",
    peakRssMb: 736,
  },
  "Systran/faster-whisper-medium": {
    minRamGb: 2,
    recommendedRamGb: 3,
    minVramGb: 3,
    cpuOk: false,
    gpuOk: true,
    quantization: "int8 on CPU, float16 on GPU (CTranslate2)",
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "dropbox-dash/faster-whisper-large-v3-turbo": {
    minRamGb: 2.2,
    recommendedRamGb: 3.3,
    minVramGb: 3,
    cpuOk: false,
    gpuOk: true,
    quantization: "int8 on CPU, float16 on GPU (CTranslate2)",
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "Systran/faster-whisper-large-v3": {
    minRamGb: 3.8,
    recommendedRamGb: 5.7,
    minVramGb: 5,
    cpuOk: false,
    gpuOk: true,
    quantization: "int8 on CPU, float16 on GPU (CTranslate2)",
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx": {
    minRamGb: 0.4,
    recommendedRamGb: 0.6,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "primary",
    basis: "measured",
    peakRssMb: 394,
  },
  "MSpider3/whisper-hindi2hinglish-swift-ct2": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: true,
    quantization: "int8 (CTranslate2, from float16)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  "collabora/faster-whisper-small-hindi": {
    minRamGb: 0.8,
    recommendedRamGb: 1.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: true,
    quantization: "int8 (CTranslate2, from float16)",
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "1-800-BAD-CODE/punct_cap_seg_47_language": {
    minRamGb: 0.5,
    recommendedRamGb: 0.7,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "accuracy",
    basis: "measured",
    peakRssMb: 416,
  },
  "sulabhkatiyar/indic-tiny-tts-hindi": {
    minRamGb: 0.2,
    recommendedRamGb: 0.4,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 196,
  },
  // Resident memory 451 MB while it speaks and 830 MB for the moment a new voice is made (Linux x86-64, 4 cores,
  // 2026-12-26), 2.3 to 4.3 times faster than speech there with other work beside it; Windows is unmeasured.
  "btxev3/pocket-tts-onnx": {
    minRamGb: 0.5,
    recommendedRamGb: 0.8,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "primary",
    basis: "measured",
    peakRssMb: 830,
  },
  "Supertone/supertonic-3": {
    minRamGb: 0.5,
    recommendedRamGb: 0.8,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "primary",
    basis: "measured",
    peakRssMb: 489,
  },
  // Peak resident memory 81 MB (dpdfnet2) and 64 MB (gtcrn) over a 15 s Python process that had already loaded numpy and
  // onnxruntime (45 MB of it), 8 s of speech through `kernel/denoise_onnx.py` on a Linux x86-64 CPU (2026-11-26); real-time
  // factor 0.16 and 0.06 there (one thread), so both keep up with live speech on that machine; Windows is unmeasured.
  "Ceva-IP/DPDFNet": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 81,
  },
  "TigreGotico/audiosronnx-gtcrn": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 64,
  },
  "Wespeaker/wespeaker-ecapa-tdnn512-LM": {
    minRamGb: 0.2,
    recommendedRamGb: 0.3,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 110,
  },
  "bjollans/whisper-large-v3-vaani-hindi-ct2": {
    minRamGb: 3.8,
    recommendedRamGb: 5.7,
    minVramGb: 5,
    cpuOk: false,
    gpuOk: true,
    quantization: "int8 on CPU, float16 on GPU (CTranslate2)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  // Peak resident memory 3,042 MB after loading the int8 folder with faster-whisper 1.2.1 and decoding one 15 s clip, on a
  // Linux x86-64 CPU (2026-11-26); a clip decodes in about 5 to 10 s on 4 threads, slower than speech, so `cpuOk` is false.
  "nikh360pro/capsbro-hinglish-ct2": {
    minRamGb: 3.2,
    recommendedRamGb: 4.5,
    minVramGb: 4,
    cpuOk: false,
    gpuOk: true,
    quantization:
      "int8 on CPU, int8 or float16 on GPU (CTranslate2, community conversion of the parent)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 3042,
  },
  "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8": {
    minRamGb: 1.2,
    recommendedRamGb: 1.8,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 encoder, fp32 decoder and joint (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 1161,
  },
  // Peak resident memory 1,163 MB (int8, 4 threads, 2026-11-27); a clip decodes at about 0.12 of its length on a Linux CPU.
  "istupakov/parakeet-tdt-0.6b-v2-onnx": {
    minRamGb: 1.2,
    recommendedRamGb: 1.8,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 1163,
  },
  // Peak resident memory 728 MB for the 4-bit set and 348 MB for the int8 set (5-beam search, 2026-11-27).
  "udgamlabs/Shruti-ONNX": {
    minRamGb: 0.8,
    recommendedRamGb: 1.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "4-bit weights (ONNX), int8 set optional",
    fallbackPriority: "experimental",
    basis: "measured",
    peakRssMb: 728,
  },
  // Not measured for memory: the pair is 28 MB on disk and the working set is estimated from its size.
  "moonshine-ai/moonshine": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  "moonshine-ai/moonshine-tiny": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "vocabulary (text)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  // The pin is the BF16 source (1.6 GB); the ear that runs is its CTranslate2 int8 conversion (820 MB, recipe `ct2-int8`
  // of the voice pack). Not measured for memory: estimated from the 4-layer turbo decoder at int8. A clip decoded at about
  // 1.2 to 1.6 of its length on a loaded 4-core Linux CPU (2026-11-27), slower than speech, so `cpuOk` is false.
  // `decodeLanguage` is the language token the ear is decoded with for Hinglish: `en`, the card's own setting.
  "Oriserve/Whisper-Hindi2Hinglish-Apex": {
    minRamGb: 2,
    recommendedRamGb: 3,
    minVramGb: 3,
    cpuOk: false,
    gpuOk: true,
    quantization:
      "int8 on CPU, int8 or float16 on GPU (CTranslate2, converted from the BF16 source)",
    fallbackPriority: "experimental",
    basis: "estimated",
    decodeLanguage: "en",
  },
};

/** The two helpers that are single files, not repositories (see `voice-weights.cjs` PINNED); they carry facts too. */
const FILE_FACTS = {
  "silero-vad": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "primary",
    basis: "estimated",
  },
  "smart-turn": {
    minRamGb: 0.2,
    recommendedRamGb: 0.3,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "primary",
    basis: "estimated",
  },
  "wake-embed": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "primary",
    basis: "estimated",
  },
};

/**
 * What each optional pin must do before it may be called usable: the engine's own self-test, run by
 * `kernel/voice_pin_selftest.py` on the owner's PC (Doctor row `selftest-<catalogId>`), keyed by repository.
 * `onnx-signature`: onnxruntime opens `file`, the graph declares exactly these inputs and outputs, and one pass over
 * zeros of `run` (or the declared shape) returns the declared output shape. Signatures were read from the pinned files
 * with onnxruntime 1.29 on 2026-11-23; a dimension written as a string ("B", "T") is dynamic. `ct2-folder`: the
 * CTranslate2 folder is whole and carries `needs`; a `companion` file that is absent (one this pin cannot hold) is
 * reported "blocked" with its reason, not as a failure. `speaks`: FRIDAY Voice Live opens and says one word. `wrapper` is the repository file that runs the engine in the live
 * path, or null when none does yet: while it is null the engine is downloadable and verifiable but never "usable"
 * (`voice-engine-registry.ts` reads it). A pin that is not listed here has no self-test and is never "usable".
 */
const SELF_TESTS = {
  "btxev3/pocket-tts-onnx": {
    kind: "speaks",
    wrapper: "kernel/tts_pocket.py",
    folder: "indic-thanushttk",
    minSeconds: 0.3,
  },
  "Ceva-IP/DPDFNet": {
    kind: "onnx-signature",
    wrapper: null,
    file: "onnx/dpdfnet2.onnx",
    inputs: [
      { name: "spec", shape: [1, 1, 161, 2], type: "float32" },
      { name: "state_in", shape: [45424], type: "float32" },
    ],
    outputs: [
      { name: "spec_e", shape: [1, 1, 161, 2] },
      { name: "state_out", shape: [45424] },
    ],
  },
  "TigreGotico/audiosronnx-gtcrn": {
    kind: "onnx-signature",
    wrapper: null,
    file: "gtcrn_simple.onnx",
    inputs: [
      { name: "mix", shape: [1, 257, 1, 2], type: "float32" },
      { name: "conv_cache", shape: [2, 1, 16, 16, 33], type: "float32" },
      { name: "tra_cache", shape: [2, 3, 1, 1, 16], type: "float32" },
      { name: "inter_cache", shape: [2, 1, 33, 16], type: "float32" },
    ],
    outputs: [
      { name: "enh", shape: [1, 257, 1, 2] },
      { name: "conv_cache_out", shape: [2, 1, 16, 16, 33] },
      { name: "tra_cache_out", shape: [2, 3, 1, 1, 16] },
      { name: "inter_cache_out", shape: [2, 1, 33, 16] },
    ],
  },
  "Wespeaker/wespeaker-ecapa-tdnn512-LM": {
    kind: "onnx-signature",
    wrapper: null,
    file: "voxceleb_ECAPA512_LM.onnx",
    inputs: [{ name: "feats", shape: ["B", "T", 80], type: "float32", run: [1, 200, 80] }],
    outputs: [{ name: "embs", shape: ["B", 192] }],
  },
  "bjollans/whisper-large-v3-vaani-hindi-ct2": {
    kind: "ct2-folder",
    wrapper: null,
    needs: ["config.json", "model.bin", "vocabulary.json"],
    // The repository holds no tokenizer.json and the installer fetches one repository per pin, so the file is named here
    // as a companion: the large-v3 tokenizer already pinned under Systran/faster-whisper-large-v3 (this repository's
    // vocabulary.json is byte-identical to that one). Until it sits beside the model the self-test says "blocked" with
    // this reason, not "failed", and the Doctor offers no repair that could not help.
    companion: {
      file: "tokenizer.json",
      sourceRepo: "Systran/faster-whisper-large-v3",
      reason:
        "needs the large-v3 tokenizer.json (pinned under Systran/faster-whisper-large-v3) beside the model; without it faster-whisper would fetch one from the network",
    },
  },
  "nikh360pro/capsbro-hinglish-ct2": {
    kind: "ct2-folder",
    wrapper: null,
    // The model folder is the pinned `int8/` subfolder. The repository's tokenizer.json is whole (no companion needed);
    // it lacks the `<|mixedcode|>` marker, which the decoder prompt writes as the id 51866 held by vocabulary.json.
    needs: [
      "int8/config.json",
      "int8/model.bin",
      "int8/tokenizer.json",
      "int8/vocabulary.json",
      "LICENSE",
    ],
  },
  "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8": {
    kind: "onnx-signature",
    wrapper: null,
    file: "encoder.onnx",
    inputs: [
      { name: "audio_signal", shape: [1, 128, 32], type: "float32" },
      { name: "audio_length", shape: [1], type: "int32" },
      { name: "language_mask", shape: [1, 128], type: "float32" },
      { name: "pre_cache", shape: [1, 128, 9], type: "float32" },
      { name: "cache_last_channel", shape: [24, 1, 56, 1024], type: "float32" },
      { name: "cache_last_time", shape: [24, 1, 1024, 8], type: "float32" },
      { name: "cache_last_channel_len", shape: [1], type: "int32" },
    ],
    outputs: [
      { name: "encoded_output", shape: [1, 4, 1024] },
      { name: "encoded_length", shape: [1] },
      { name: "new_pre_cache", shape: [1, 128, 9] },
      { name: "new_cache_last_channel", shape: [24, 1, 56, 1024] },
      { name: "new_cache_last_time", shape: [24, 1, 1024, 8] },
      { name: "new_cache_last_channel_len", shape: [1] },
    ],
  },
};

/** Pinned facts of one repository, with `diskBytes` summed from the pin; null for a repository that is not pinned. */
function manifestFor(repo) {
  const key = ALIASES[repo] || repo;
  if (!Object.prototype.hasOwnProperty.call(PINS, key) || !FACTS[key]) return null;
  const pin = PINS[key];
  return {
    repo: key,
    revision: pin.revision,
    license: pin.license,
    diskBytes: pinnedBytes(pin),
    ...FACTS[key],
  };
}

function pinForRepo(repo) {
  const mirror = Object.prototype.hasOwnProperty.call(MIRROR_REPOS, repo)
    ? MIRROR_REPOS[repo]
    : null;
  if (mirror) {
    const base = PINS[mirror.of];
    return { ...base, revision: mirror.revision, canonicalRevision: base.revision };
  }
  const key = ALIASES[repo] || repo;
  return Object.prototype.hasOwnProperty.call(PINS, key) ? PINS[key] : null;
}

function pinnedRepos() {
  return Object.keys(PINS);
}

/** The size to plan for: each file's exact size when it is resolved, else its size hint (never used as an integrity check). */
function pinnedBytes(pin) {
  return Object.values(pin.files).reduce(
    (sum, row) => sum + (Number(row.bytes) || Number(row.sizeHint) || 0),
    0,
  );
}

/**
 * Choose what to download from a repository listing, against a pin.
 * Every pinned file must be listed, and a digest the publisher lists must equal the resolved one: a different one
 * means the listing is not the resolved revision. Returns the pinned names and the digest and size to enforce.
 */
function selectPinned(listing, pin) {
  const listed = new Set(listing.files || []);
  const files = Object.keys(pin.files);
  const meta = {};
  for (const name of files) {
    if (!listed.has(name)) return { ok: false, error: `${name} is not in the pinned revision` };
    const row = pin.files[name];
    const seen = listing.meta?.[name]?.sha256 || "";
    // A file not resolved yet has no digest to hold the listing against: the resolver's answer decides at download time.
    if (seen && row.sha256 && seen !== row.sha256) {
      return { ok: false, error: `${name}: the listed SHA-256 differs from the pinned one` };
    }
    meta[name] = { sha256: row.sha256 || null, size: row.bytes || null };
  }
  return { ok: true, files, meta };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Check a folder against a pin. The size of every file is always checked (cheap); with `hash` the SHA-256
 * is too (a 3 GB file takes seconds). Reports missing, wrong-size and wrong-digest files separately so a
 * repair removes only the files that failed and downloads only those again.
 */
async function auditDir(dir, pin, options = {}) {
  recoverSwap(dir);
  const stat = options.stat || ((file) => fs.statSync(file, { throwIfNoEntry: false }));
  const hashOf = options.hashFile || sha256File;
  const missing = [];
  const wrongSize = [];
  const wrongDigest = [];
  // A file with neither an exact size nor a digest resolved yet cannot be called good: it is listed, never deleted.
  const unverified = [];
  for (const [name, row] of Object.entries(pin.files)) {
    const file = path.join(dir, ...name.split("/"));
    const info = stat(file);
    if (!info || !info.isFile()) {
      missing.push(name);
      continue;
    }
    const sized = Number.isSafeInteger(row.bytes);
    if (sized && info.size !== row.bytes) {
      wrongSize.push(name);
      continue;
    }
    if (!sized && !row.sha256) {
      unverified.push(name);
      continue;
    }
    if (options.hash && row.sha256) {
      let got = "";
      try {
        got = await hashOf(file);
      } catch {
        got = "";
      }
      if (got !== row.sha256) wrongDigest.push(name);
    }
  }
  return {
    ok: !missing.length && !wrongSize.length && !wrongDigest.length && !unverified.length,
    checked: Object.keys(pin.files).length,
    hashed: Boolean(options.hash),
    missing,
    wrongSize,
    wrongDigest,
    unverified,
  };
}

/** Delete the files an audit found wrong (never a missing or good one), so the next download fetches them. */
function removeBad(dir, audit, remove) {
  const rm = remove || ((file) => fs.rmSync(file, { force: true }));
  const bad = [...audit.wrongSize, ...audit.wrongDigest];
  for (const name of bad) rm(path.join(dir, ...name.split("/")));
  return bad;
}

/* ------------------------------------------------------------------ folder safety
 * What keeps a pinned model folder trustworthy on disk: derived states, the disk preflight, the unexpected-file
 * quarantine, the verified move, and the `<folder>.prev` revision swap with its rollback. Every function takes its
 * file-system calls through `deps`, so a test needs no weights and no second volume.
 */

/** FRIDAY's own record inside a verified model folder: which revision and which files were checked. */
const MARKER = ".friday-pin.json";
/** Free space needed before a download starts, as a multiple of its bytes (room for the part files and the swap). */
const DISK_FACTOR = 1.3;

/** Files FRIDAY and its downloaders write into a model folder themselves; never "unexpected". */
function isOwnFile(rel) {
  return (
    rel === MARKER ||
    rel === ".friday-complete" ||
    rel === ".cache" ||
    rel.startsWith(".cache/") ||
    /\.part(?:\.json)?$/.test(rel)
  );
}

function walkFiles(dir, base = "") {
  const found = [];
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(dir, ...(base ? base.split("/") : [])), {
      withFileTypes: true,
    });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...walkFiles(dir, rel));
    else found.push(rel);
  }
  return found;
}

/** Installed and verified state, derived from the folder every time: nothing about it is stored. */
async function stateOf(dir, pin, options = {}) {
  const audit = await auditDir(dir, pin, options);
  const total = Object.keys(pin.files).length;
  if (audit.missing.length === total) return { installState: "missing", verifyState: "unverified" };
  if (audit.missing.length) return { installState: "partial", verifyState: "unverified" };
  if (audit.ok) return { installState: "installed", verifyState: "ok" };
  // Present but nothing to check it against yet (the resolver has not read this pin): not called damaged.
  const onlyUnverified = !audit.wrongSize.length && !audit.wrongDigest.length;
  return { installState: "installed", verifyState: onlyUnverified ? "unverified" : "damaged" };
}

/** The room a download needs, measured on the nearest folder that exists. An unreadable volume is not called full. */
function diskPreflight(dir, needBytes, options = {}) {
  const need = Math.max(0, Math.floor(Number(needBytes) || 0));
  const requiredBytes = Math.ceil((need * 13) / 10);
  if (!need) return { ok: true, requiredBytes: 0, freeBytes: null, error: "" };
  const statfs = options.statfs || ((where) => fs.statfsSync(where));
  let where = path.resolve(dir);
  const exists = options.exists || ((file) => fs.existsSync(file));
  while (!exists(where) && path.dirname(where) !== where) where = path.dirname(where);
  let free = null;
  try {
    const stat = statfs(where);
    free = Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return { ok: true, requiredBytes, freeBytes: null, error: "" };
  }
  if (free >= requiredBytes) return { ok: true, requiredBytes, freeBytes: free, error: "" };
  return {
    ok: false,
    requiredBytes,
    freeBytes: free,
    error: `not enough disk space: ${requiredBytes} bytes are needed (1.3 times the ${need}-byte download), ${free} bytes are free`,
  };
}

/** Files in a pinned model folder that the pin does not list (README, a stray weight, a dropped program). */
function unexpectedFiles(dir, pin, options = {}) {
  const list = options.list || walkFiles;
  return list(dir)
    .filter((rel) => !isOwnFile(rel) && !Object.prototype.hasOwnProperty.call(pin.files, rel))
    .sort();
}

function sha256FileSync(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buffer = Buffer.alloc(1024 * 1024);
  try {
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * Move a file and never lose it: a rename inside one volume, and when the rename crosses volumes (EXDEV, a folder
 * junction on Windows) copy beside the target, compare size and SHA-256 with the source, rename the copy into place and
 * only then delete the source. A failed or unequal copy is removed and the source stays where it was.
 */
function moveVerified(src, dest, options = {}) {
  const rename = options.rename || fs.renameSync;
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    rename(src, dest);
    return { ok: true, via: "rename" };
  } catch (err) {
    if (err?.code !== "EXDEV")
      return { ok: false, via: "rename", error: String(err?.message || err) };
  }
  const copy = options.copy || fs.copyFileSync;
  const staged = `${dest}.moving`;
  try {
    copy(src, staged);
    if (fs.statSync(staged).size !== fs.statSync(src).size)
      throw new Error("the copy has a different size");
    if (sha256FileSync(staged) !== sha256FileSync(src))
      throw new Error("the copy fails its SHA-256");
    fs.renameSync(staged, dest);
    fs.rmSync(src, { force: true });
    return { ok: true, via: "copy" };
  } catch (err) {
    fs.rmSync(staged, { force: true });
    return { ok: false, via: "copy", error: String(err?.message || err) };
  }
}

/** A relative name that stays inside its folder (no `..`, no drive, no absolute path). */
function insideFolder(rel) {
  const text = String(rel || "");
  if (!text || path.isAbsolute(text) || /^[a-zA-Z]:/.test(text)) return false;
  return !text.split(/[\\/]+/).includes("..");
}

/**
 * Move the files a pin does not list out of the model folder into `to` (kept, reversible, nothing is deleted),
 * keeping their relative paths, then remove the folders that this left empty.
 */
function quarantineFiles(dir, names, to, options = {}) {
  const moved = [];
  const failed = [];
  for (const rel of names) {
    if (!insideFolder(rel)) {
      failed.push(rel);
      continue;
    }
    const parts = rel.split("/");
    const result = moveVerified(path.join(dir, ...parts), path.join(to, ...parts), options);
    (result.ok ? moved : failed).push(rel);
    if (!result.ok) continue;
    for (let depth = parts.length - 1; depth > 0; depth -= 1) {
      const folder = path.join(dir, ...parts.slice(0, depth));
      try {
        if (fs.readdirSync(folder).length) break;
        fs.rmdirSync(folder);
      } catch {
        break;
      }
    }
  }
  return { moved, failed, to };
}

/** Record that this folder was checked against this pin (written only after the size and SHA-256 checks pass). */
function writeMarker(dir, repo, pin, options = {}) {
  // A pin with no resolved commit certifies nothing: no marker is written for it.
  if (!canonicalRevision(pin)) return false;
  try {
    const record = {
      schema: 1,
      repo: canonicalRepo(repo),
      revision: canonicalRevision(pin),
      verifiedAt: (options.now ? options.now() : new Date()).toISOString(),
      files: Object.fromEntries(
        Object.entries(pin.files).map(([name, row]) => [
          name,
          { bytes: row.bytes, sha256: row.sha256 },
        ]),
      ),
    };
    const file = path.join(dir, MARKER);
    fs.writeFileSync(`${file}.part`, JSON.stringify(record, null, 2));
    fs.renameSync(`${file}.part`, file);
    return true;
  } catch {
    return false;
  }
}

function readMarker(dir) {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(dir, MARKER), "utf8"));
    if (
      typeof record?.repo === "string" &&
      typeof record?.revision === "string" &&
      record.files &&
      typeof record.files === "object"
    ) {
      return record;
    }
  } catch {
    /* no marker, or one that cannot be read: the folder is simply not certified */
  }
  return null;
}

const prevOf = (dir) => `${dir}.prev`;

/** The kept previous revision of a model folder, if any: its revision and the bytes it takes. */
function previousInfo(dir) {
  const marker = readMarker(prevOf(dir));
  if (!fs.existsSync(prevOf(dir))) return { exists: false, revision: "", bytes: 0 };
  const bytes = marker
    ? Object.values(marker.files).reduce((sum, row) => sum + (Number(row?.bytes) || 0), 0)
    : 0;
  return { exists: true, revision: marker?.revision || "", bytes };
}

function discardPrevious(dir) {
  if (!fs.existsSync(prevOf(dir))) return false;
  fs.rmSync(prevOf(dir), { recursive: true, force: true });
  return true;
}

/**
 * A kill between the steps of a swap leaves the verified copy only as `<folder>.swap`, with the folder itself gone.
 * Put it back (the folder missing and `.swap` present is the whole test); called at the start of every swap and audit,
 * so the copy is never left aside and never deleted while it is the only one.
 */
function recoverSwap(dir, rename = fs.renameSync) {
  const aside = `${dir}.swap`;
  try {
    if (fs.existsSync(dir) || !fs.existsSync(aside)) return { recovered: false };
    rename(aside, dir);
    return { recovered: true };
  } catch {
    return { recovered: false };
  }
}

/**
 * The pinned revision changed and the folder on disk is a complete, verified copy of an older one: keep it whole as
 * `<folder>.prev` (one generation; an older `.prev` is dropped) and start the new revision in a fresh folder, seeded with
 * the files whose pinned SHA-256 did not change (a hard link, or a copy where links are not allowed). A folder with no
 * marker, the same revision, or an incomplete old copy is left to the ordinary repair, which only replaces bad files.
 */
function beginRevisionSwap(dir, repo, pin, options = {}) {
  const rename = options.rename || fs.renameSync;
  const none = (reason) => ({ swapped: false, prev: prevOf(dir), seeded: [], reason });
  recoverSwap(dir);
  const marker = readMarker(dir);
  if (!marker) return none("the folder has no verification marker");
  if (marker.repo !== canonicalRepo(repo)) return none("the marker belongs to another repository");
  if (!canonicalRevision(pin)) return none("the newest revision is not resolved");
  if (marker.revision === canonicalRevision(pin)) return none("the pinned revision did not change");
  for (const [name, row] of Object.entries(marker.files)) {
    const info = fs.statSync(path.join(dir, ...name.split("/")), { throwIfNoEntry: false });
    if (!info || !info.isFile() || info.size !== row.bytes)
      return none("the old copy is not complete");
  }
  const prev = prevOf(dir);
  const aside = `${dir}.swap`;
  try {
    // The folder moves aside first: if that fails (a file is open on Windows) nothing has been lost, not even an older .prev.
    // A leftover `.swap` is only removed here because the folder beside it is certified and complete (checked above).
    fs.rmSync(aside, { recursive: true, force: true });
    rename(dir, aside);
  } catch (err) {
    return none(`the folder could not be moved (${String(err?.message || err)})`);
  }
  try {
    fs.rmSync(prev, { recursive: true, force: true });
    rename(aside, prev);
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    try {
      if (!fs.existsSync(dir)) rename(fs.existsSync(aside) ? aside : prev, dir);
    } catch {
      /* the error below says where the folder is */
    }
    return none(`the folder could not be kept (${String(err?.message || err)})`);
  }
  const seeded = [];
  for (const [name, row] of Object.entries(pin.files)) {
    const old = marker.files[name];
    if (!old || !row.sha256 || old.sha256 !== row.sha256 || old.bytes !== row.bytes) continue;
    const from = path.join(prev, ...name.split("/"));
    const to = path.join(dir, ...name.split("/"));
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      try {
        fs.linkSync(from, to);
      } catch {
        fs.copyFileSync(from, to);
      }
      seeded.push(name);
    } catch {
      /* a file that could not be seeded is simply downloaded again */
    }
  }
  return { swapped: true, prev, seeded, reason: "" };
}

/** Put the previous verified revision back in place of a new one that failed to verify or to load. */
function rollbackToPrevious(dir) {
  const prev = prevOf(dir);
  if (!fs.existsSync(prev)) {
    return { ok: false, revision: "", error: "no previous revision is kept for this model" };
  }
  const revision = readMarker(prev)?.revision || "";
  const failed = `${dir}.failed`;
  try {
    fs.rmSync(failed, { recursive: true, force: true });
    if (fs.existsSync(dir)) fs.renameSync(dir, failed);
    fs.renameSync(prev, dir);
    fs.rmSync(failed, { recursive: true, force: true });
  } catch (err) {
    if (!fs.existsSync(dir) && fs.existsSync(failed)) {
      try {
        fs.renameSync(failed, dir);
      } catch {
        /* the folder stays where it is; the error below says why */
      }
    }
    return { ok: false, revision, error: String(err?.message || err) };
  }
  return { ok: true, revision, error: "" };
}

// The community CTranslate2 int8 conversion of the Hinglish Pro source pin (FRIDAY Ear Hinglish Pro):
// `abhayhadez/anchor-hinglish-apex-ct2`, card licence apache-2.0 (LICENSE and NOTICE files in the repository name the
// Oriserve source), created 2026-10-31 (28 days before this pin), commit e41e8d4018b2... A ready-to-run folder: the five
// files the ear opens, no conversion on the PC. Read from the Hugging Face API (`?blobs=true`) on 2026-11-28: the LFS
// SHA-256 of model.bin (814,054,531 bytes) equals the X-Linked-ETag of its resolve URL; the four small files were
// fetched at the pinned commit and hashed here. It is a separate pin kept out of PINS (every PINS row is a registered
// voice engine), it is the only road of the derived ear, and its quality is unmeasured: a Hinglish
// A/B on the owner's PC decides whether it stays.
const COMMUNITY_PINS = {
  "abhayhadez/anchor-hinglish-apex-ct2": {
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    files: {
      "config.json": { sizeHint: 3660 },
      "model.bin": { sizeHint: 814054531 },
      "preprocessor_config.json": { sizeHint: 357 },
      "tokenizer.json": { sizeHint: 3930645 },
      "vocabulary.json": { sizeHint: 1119981 },
    },
  },
};

/** The pin of a community conversion road, or null. The same shape as a PINS row; never a source of its own model row. */
function communityPinForRepo(repo) {
  return Object.prototype.hasOwnProperty.call(COMMUNITY_PINS, String(repo))
    ? COMMUNITY_PINS[repo]
    : null;
}

/**
 * Pins the voice plan names that have no engine row in `PINS` yet: the Kokoro-82M ONNX fallback voice (run through
 * sherpa-onnx) and the Lekhani Hindi transliteration data (the Roman Hinglish front-end). Each is keyed by its catalog
 * id and carries the same file rows as a `PINS` entry (bytes and SHA-256 at a 40-hex revision, a licence record, no
 * `.py`, no pickle, no upstream script) plus `repo`, `kind`, `runner`, `wired` and the ordered `sources`:
 *   · Hugging Face first, at the pinned revision; then hf-mirror.com (it answered a redirect to Hugging Face only, so
 *     the SHA-256 alone decides); no ModelScope copy of either repository is verified, so none is listed;
 *   · `wired` follows the kernel: Lekhani is `wired: true` (kernel/voice_text_frontend.py reads it for Supertonic and
 *     Kokoro); Kokoro is `wired: false`, because sherpa-onnx (v2.0.3 and master) ends the process with `_Exit(-1)` on a
 *     graph without its `sample_rate`/`n_speakers`/`style_dim` metadata and these onnx-community graphs carry none, so
 *     kernel/tts_kokoro.py speaks only after an isolated child-process probe passed; nothing may call it usable before;
 *   · `onDemand: true` (Kokoro): setup does not download it (scripts/prefetch-models.cjs skips onDemand pins unless
 *     FRIDAY_PREFETCH_KOKORO=1); the Install Manager fetches it when the owner asks, until a Windows A/B proves it.
 * Read from the Hugging Face API (`?blobs=true`) on 2026-12-04: a large file carries its LFS digest; each small file was
 * fetched at the revision and hashed here.
 *   · onnx-community/Kokoro-82M-v1.0-ONNX @ 1939ad2a (Apache-2.0, last commit 2025-02-08): model_q8f16.onnx 86,033,585 B
 *     for a PC of 8 to 15 GB of RAM, model_fp16.onnx 163,234,740 B from 16 GB; the voices hf_alpha and hf_beta (Hindi,
 *     female) and af_heart (English, female) are 522,240-byte style tables (the sherpa-onnx voices.bin is built from them).
 *   · udgamlabs/Lekhani @ 9502919d (Apache-2.0, 2026-11-17, 17 days old; the later commit only changed the card): the
 *     Hindi files model.json.gz, model.q4.gz, words.bin.gz and rerank.json, 865,940 B, plus its LICENSE and NOTICE; the
 *     JavaScript runner (`translit.js`) is untrusted code and is not fetched.
 */
const PLAN_SOURCE_HOSTS = [
  { family: "huggingface", host: "huggingface.co", label: "Hugging Face" },
  { family: "hf-mirror", host: "hf-mirror.com", label: "hf-mirror (the SHA-256 decides)" },
];
function planSources(repo, revision) {
  // No resolved commit: no base (never the moving branch); the resolver names the commit before a download.
  return PLAN_SOURCE_HOSTS.map((hostRow) => ({
    ...hostRow,
    base: revision ? `https://${hostRow.host}/${repo}/resolve/${revision}/` : null,
  }));
}
const KOKORO_REPO = "onnx-community/Kokoro-82M-v1.0-ONNX";
const KOKORO_SHARED_FILES = {
  "config.json": { sizeHint: 44 },
  "tokenizer.json": { sizeHint: 3497 },
  "tokenizer_config.json": { sizeHint: 113 },
  "voices/af_heart.bin": { sizeHint: 522240 },
  "voices/hf_alpha.bin": { sizeHint: 522240 },
  "voices/hf_beta.bin": { sizeHint: 522240 },
};
const KOKORO_VOICES = ["hf_alpha", "hf_beta", "af_heart"];
function kokoroPin(precision, file, row, ram) {
  return {
    repo: KOKORO_REPO,
    kind: "tts",
    runner: "sherpa-onnx",
    wired: false,
    onDemand: true,
    precision,
    voices: KOKORO_VOICES,
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    facts: {
      minRamGb: ram,
      recommendedRamGb: round1Gb(ram * 1.5),
      minVramGb: 0,
      cpuOk: true,
      gpuOk: false,
      basis: "estimated",
    },
    files: { [file]: row, ...KOKORO_SHARED_FILES },
  };
}
function round1Gb(value) {
  return Math.round(value * 10) / 10;
}
const LEKHANI_REPO = "udgamlabs/Lekhani";
const PLAN_PINS = {
  "kokoro-82m-q8f16": kokoroPin("q8f16", "onnx/model_q8f16.onnx", { sizeHint: 86033585 }, 0.4),
  "kokoro-82m-fp16": kokoroPin("fp16", "onnx/model_fp16.onnx", { sizeHint: 163234740 }, 0.6),
  "lekhani-hi": {
    repo: LEKHANI_REPO,
    kind: "text",
    runner: "own-frontend",
    wired: true,
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    facts: {
      minRamGb: 0.1,
      recommendedRamGb: 0.2,
      minVramGb: 0,
      cpuOk: true,
      gpuOk: false,
      basis: "estimated",
    },
    files: {
      LICENSE: { sizeHint: 11357 },
      NOTICE: { sizeHint: 1395 },
      "model.json.gz": { sizeHint: 1170 },
      "model.q4.gz": { sizeHint: 432512 },
      "rerank.json": { sizeHint: 65 },
      "words.bin.gz": { sizeHint: 432193 },
    },
  },
};

/**
 * Data archives the voice plan reads but no model repository holds. `espeak-ng-data` is the phonemiser data folder of
 * the sherpa-onnx 1.x Kokoro runner (`<models>/<kokoro id>/espeak-ng-data`). sherpa-onnx >= 2.0.0 no longer uses
 * espeak-ng (`data_dir` is "Deprecated. Ignored since v2.0.0"), so with the `sherpa-onnx>=2.0.3` floor nothing reads it:
 * `wired: false`, `onDemand: true` (setup skips it like the Kokoro weights). Official source: the k2-fsa sherpa-onnx `tts-models` release asset
 * `espeak-ng-data.tar.bz2` (uploaded 2023-11-29, 7,252,012 B, 392 entries, top folder `espeak-ng-data/`); the bytes and
 * SHA-256 are those of a real download on 2026-12-04, and the SHA-256 alone decides, because a release tag can be moved.
 * Licence GPL-3.0-or-later (eSpeak NG): optional, on demand, never bundled into the EXE, read as data by the runner.
 * `unpack` names the archive kind and the folder it must create; the setup prefetch fetches the archive through the one
 * downloader and `scripts/unpack-data-archive.py` unpacks it (stdlib only, no link, no path outside the folder, size
 * caps, a temp folder then one rename) into `<models>/<kokoro id>/espeak-ng-data`. `needs` are the files that make the
 * folder whole (`kernel/tts_kokoro.py` ESPEAK_NEEDS lists the same names; a test keeps them equal).
 */
const DATA_PINS = {
  "espeak-ng-data": {
    kind: "data",
    runner: "sherpa-onnx",
    wired: false,
    onDemand: true,
    optional: true,
    bundled: false,
    usedBy: ["kokoro-82m-q8f16", "kokoro-82m-fp16"],
    license: "GPL-3.0-or-later",
    licenseRecord: licence("GPL-3.0-or-later"),
    upstream: "https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models",
    unpack: { archive: "tar.bz2", folder: "espeak-ng-data" },
    needs: ["phontab", "phonindex", "phondata", "intonations", "en_dict", "hi_dict"],
    sources: [
      {
        family: "github",
        host: "github.com",
        label: "k2-fsa sherpa-onnx release (the SHA-256 decides)",
        base: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/",
      },
    ],
    files: {
      "espeak-ng-data.tar.bz2": { sizeHint: 7252012 },
    },
  },
};

/** The data pin of an id (`espeak-ng-data`), or null. */
function dataPinFor(id) {
  return Object.prototype.hasOwnProperty.call(DATA_PINS, String(id)) ? DATA_PINS[id] : null;
}

/**
 * Is an unpacked data folder whole? Every `needs` file of the pin is there and not empty. A stat only, nothing is read;
 * `sizeOf(file)` answers the size in bytes or a falsy value for a missing file (the tests hand in a fake).
 */
function dataPinComplete(id, folder, sizeOf) {
  const pin = dataPinFor(id);
  if (!pin || !Array.isArray(pin.needs) || !pin.needs.length) return false;
  return pin.needs.every((name) => Number(sizeOf(`${folder}/${name}`)) > 0);
}

/** The plan pin of a catalog id (`kokoro-82m-q8f16`, `kokoro-82m-fp16`, `lekhani-hi`), or null. */
function planPinFor(catalogId) {
  return Object.prototype.hasOwnProperty.call(PLAN_PINS, String(catalogId))
    ? PLAN_PINS[catalogId]
    : null;
}

/** A candidate row for a model already pinned in `PINS`: same revision, licence and files, and its own folder. */
function existingCandidate(catalogId, repo, kind, runner) {
  const pin = PINS[repo];
  return {
    candidate: true,
    existing: true,
    kind,
    runner,
    repo,
    license: pin.license,
    licenseRecord: pin.licenseRecord,
    dir: `models/${catalogId}`,
    files: pin.files,
  };
}

/**
 * Candidate weights: models FRIDAY can fetch on demand to evaluate, never as a default and never fetched by setup unless
 * the owner opts in (`FRIDAY_SETUP_CANDIDATES=1`). This table is separate from `PINS` on purpose: nothing here reaches the
 * Install Manager, the Doctor, prefetch or the hardware budget until a model wins its own evaluation and moves to `PINS`.
 *   · candidate  always true;
 *   · kind       stt or tts (the brain and memory candidates live in `config/friday-core.json`);
 *   · runner     torch (community PyTorch weights, run by an optional separate process), ct2 or ort (already shipped);
 *   · dir        where the files go, relative to the FRIDAY root: `models/candidates/<kind>/<catalogId>` for a new row,
 *                the row's own `models/<catalogId>` for a model already pinned in `PINS` (`existing`, files read from it);
 *   · files      every file by name with its bytes and SHA-256 at `revision`: a large file carries the LFS digest the
 *                Hugging Face API lists (`?blobs=true`), a small file was fetched at the revision and hashed (2026-11-29).
 * No glob, no `.py` and no pickle (`.pt`, `.pth`, `.ckpt`, `.bin`) is ever listed: the weights are safetensors, and an
 * upstream script (`transcribe.py`, `speak.py`) is untrusted code that FRIDAY does not fetch. Rejected, with a reason:
 * the gated Indic voice (a login is needed) and the 10.7 GB pickle Hindi voice (size and pickle).
 */
const CANDIDATE_DIR_ROOT = "models/candidates";
const CANDIDATE_CHECKED_AT = "2026-11-29";
const CANDIDATES = {
  "qwen3-asr-0.6b": {
    candidate: true,
    kind: "stt",
    runner: "torch",
    repo: "Qwen/Qwen3-ASR-0.6B",
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    dir: `${CANDIDATE_DIR_ROOT}/stt/qwen3-asr-0.6b`,
    files: {
      "model.safetensors": { sizeHint: 1876091704 },
      "config.json": { sizeHint: 6193 },
      "generation_config.json": { sizeHint: 142 },
      "merges.txt": { sizeHint: 1671853 },
      "vocab.json": { sizeHint: 2776833 },
      "preprocessor_config.json": { sizeHint: 330 },
      "tokenizer_config.json": { sizeHint: 12487 },
      "chat_template.json": { sizeHint: 1161 },
    },
  },
  "qwen3-asr-hinglish": {
    candidate: true,
    kind: "stt",
    runner: "torch",
    repo: "moorlee/qwen3-asr-0.6b-hinglish",
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    dir: `${CANDIDATE_DIR_ROOT}/stt/qwen3-asr-hinglish`,
    files: {
      "model.safetensors": { sizeHint: 1564926456 },
      "tokenizer.json": { sizeHint: 11429377 },
      "config.json": { sizeHint: 5871 },
      "added_tokens.json": { sizeHint: 1566 },
      "chat_template.json": { sizeHint: 1161 },
      "generation_config.json": { sizeHint: 131 },
      "merges.txt": { sizeHint: 1671853 },
      "preprocessor_config.json": { sizeHint: 330 },
      "special_tokens_map.json": { sizeHint: 1008 },
      "tokenizer_config.json": { sizeHint: 12517 },
      "vocab.json": { sizeHint: 2776833 },
    },
  },
  "maya-transcribe": {
    candidate: true,
    kind: "stt",
    runner: "torch",
    repo: "maya-research/maya-transcribe",
    license: "Apache-2.0",
    licenseRecord: licence("Apache-2.0"),
    dir: `${CANDIDATE_DIR_ROOT}/stt/maya-transcribe`,
    files: {
      "model.safetensors": { sizeHint: 1564928088 },
      "tokenizer.json": { sizeHint: 11429653 },
      "config.json": { sizeHint: 2443 },
      "generation_config.json": { sizeHint: 160 },
      "processor_config.json": { sizeHint: 487 },
      "tokenizer_config.json": { sizeHint: 998 },
      "chat_template.jinja": { sizeHint: 1434 },
      LICENSE: { sizeHint: 11343 },
      NOTICE: { sizeHint: 676 },
    },
  },
  "indus-pocket-tts": {
    candidate: true,
    kind: "tts",
    runner: "torch",
    repo: "Indus-Labs/indus-pocket-tts",
    license: "CC-BY-4.0",
    licenseRecord: licence("CC-BY-4.0"),
    dir: `${CANDIDATE_DIR_ROOT}/tts/indus-pocket-tts`,
    files: {
      "model.safetensors": { sizeHint: 438033312 },
      "tokenizer.model": { sizeHint: 316130 },
      "voices/inaya.safetensors": { sizeHint: 3442480 },
      "config.yaml": { sizeHint: 1081 },
      "LICENSE.md": { sizeHint: 1715 },
    },
  },
  "hinglish-ear-trelis": existingCandidate(
    "hinglish-ear-trelis",
    "nikh360pro/capsbro-hinglish-ct2",
    "stt",
    "ct2",
  ),
  "parakeet-ear": existingCandidate(
    "parakeet-ear",
    "istupakov/parakeet-tdt-0.6b-v2-onnx",
    "stt",
    "ort",
  ),
  "stream-ear-nemotron": existingCandidate(
    "stream-ear-nemotron",
    "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8",
    "stt",
    "ort",
  ),
};

/* ------------------------------------------------------------------ resolve: what to ask, what was answered */

/** The data archive is a GitHub release asset, not a Hugging Face file: its release is named here (a rolling tag). */
const DATA_RELEASES = {
  "espeak-ng-data": { repo: "k2-fsa/sherpa-onnx", tagPattern: "^tts-models$" },
};
const GH_ID = (repo, file) => `gh:${repo}:${file}`;

const own = (table, key) => Object.prototype.hasOwnProperty.call(table, String(key));

/**
 * What an id stands for: the files to resolve and how each is named. The id is a `PINS` repository (or its other
 * name), the second repository of a mirrored model, a community pin, or the catalog id of a plan, data or candidate pin.
 * Null for an id nobody pinned.
 */
function entityOf(id) {
  const key = String(id);
  if (own(DATA_PINS, key) && own(DATA_RELEASES, key)) {
    const release = DATA_RELEASES[key];
    return {
      pin: DATA_PINS[key],
      idOf: (name) => GH_ID(release.repo, name),
      sourceOf: (name) => ({
        kind: "github-releases",
        repo: release.repo,
        tagPattern: release.tagPattern,
        allowPrerelease: true,
        asset: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
      }),
    };
  }
  let pin = null;
  let repo = "";
  if (own(PLAN_PINS, key)) pin = PLAN_PINS[key];
  else if (own(CANDIDATES, key)) pin = CANDIDATES[key];
  else if (own(COMMUNITY_PINS, key)) pin = COMMUNITY_PINS[key];
  if (pin) repo = pin.repo || key;
  else if (own(MIRROR_REPOS, key)) {
    pin = PINS[MIRROR_REPOS[key].of];
    repo = key;
  } else {
    const canonical = ALIASES[key] || key;
    if (own(PINS, canonical)) {
      pin = PINS[canonical];
      repo = canonical;
    }
  }
  if (!pin) return null;
  return {
    pin,
    idOf: (name) => HF_ID(repo, name),
    sourceOf: (name) => ({
      kind: "hf-file",
      repo,
      file: name,
      branch: "main",
      // A renamed repository: Hugging Face answers the old name with a redirect to the new one, which is the same project.
      // `alias` is the first other name (older readers); `aliases` lists every other name the repository answers on.
      ...(otherName(repo) ? { alias: otherName(repo), aliases: otherNames(repo) } : {}),
    }),
  };
}

/** The other name a renamed repository is reached by (the new name for the pinned one, or the pinned one for the new name), or "". */
function otherName(repo) {
  return otherNames(repo)[0] || "";
}

/** Every other name a repository is reached by: the name its pin is filed under first, then the listed aliases. */
function otherNames(repo) {
  const filed = Object.prototype.hasOwnProperty.call(ALIASES, repo) ? ALIASES[repo] : repo;
  return [filed, ...Object.keys(ALIASES).filter((name) => ALIASES[name] === filed)].filter(
    (name, i, all) => name !== repo && all.indexOf(name) === i,
  );
}

/**
 * The resolver specs of a pin, one per file: `{id, sources, compare: "commit"}` (see `pin-resolver.cjs`). The resolver
 * reads the commit `main` points at and the file's own digest, then the file is fetched at that commit. [] for an id
 * nobody pinned.
 */
function pinSpec(id) {
  const entity = entityOf(id);
  if (!entity) return [];
  return Object.keys(entity.pin.files).map((name) => ({
    id: entity.idOf(name),
    sources: [entity.sourceOf(name)],
    compare: "commit",
  }));
}

/**
 * The stored answer for a pin, with no network: `{revision, files: [{name, sha256, bytes}]}`, or null when a file is not
 * resolved or the files were read at different commits. `sha256` is null for a small file the API lists without an LFS
 * digest (its size and commit are still pinned); the resolver's first-seen record covers it.
 */
function resolvedPin(id, options = {}) {
  const entity = entityOf(id);
  if (!entity) return null;
  const lookup = (rid) => storedRecord(rid, options.root);
  return snapshotOf(
    Object.keys(entity.pin.files).map((name) => ({ name, id: entity.idOf(name) })),
    lookup,
  );
}

wireTable(PINS, (repo) => repo);
wireTable(COMMUNITY_PINS, (repo) => repo);
wireTable(PLAN_PINS, (id, pin) => pin.repo || id);
wireTable(CANDIDATES, (id, pin) => pin.repo || id);
for (const [id, pin] of Object.entries(DATA_PINS)) {
  const release = DATA_RELEASES[id];
  wirePin(pin, (name) => GH_ID(release.repo, name));
}
// A plan pin's download bases follow its resolved commit (null while it is not resolved).
for (const pin of Object.values(PLAN_PINS)) {
  defineLive(pin, "sources", () => planSources(pin.repo, pin.revision));
}

module.exports = {
  communityPinForRepo,
  PLAN_PINS,
  planPinFor,
  DATA_PINS,
  dataPinFor,
  dataPinComplete,
  PINS,
  ALIASES,
  MIRROR_REPOS,
  pinSpec,
  resolvedPin,
  refreshResolved,
  CANDIDATES,
  CANDIDATE_DIR_ROOT,
  CANDIDATE_CHECKED_AT,
  LICENCES,
  LICENCE_CHECKED_AT,
  bundleAllowed,
  FACTS,
  FILE_FACTS,
  SELF_TESTS,
  MARKER,
  DISK_FACTOR,
  manifestFor,
  stateOf,
  diskPreflight,
  unexpectedFiles,
  isOwnFile,
  quarantineFiles,
  moveVerified,
  insideFolder,
  writeMarker,
  readMarker,
  previousInfo,
  discardPrevious,
  beginRevisionSwap,
  recoverSwap,
  rollbackToPrevious,
  sha256FileSync,
  pinForRepo,
  pinnedRepos,
  pinnedBytes,
  selectPinned,
  auditDir,
  removeBad,
};
