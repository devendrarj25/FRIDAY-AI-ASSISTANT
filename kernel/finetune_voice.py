"""
FRIDAY . local speech-ear tuning (the owner's own voice)

Tunes a Whisper checkpoint with a small LoRA adapter on the owner's OWN consented recordings and their transcripts,
on this PC, from the voice training environment (friday-train-voice: torch, transformers, peft, ctranslate2).
Nothing is uploaded, nothing is hosted, and FRIDAY ships no weights: the tuned adapter and the converted ear stay in
<ROOT>/models/voice-tuned/<id>.

Usage:
    python finetune_voice.py --config <path to job json>

The job JSON is written by electron/finetune.cjs (protocol 1, task "voice"):

    {
      "id": "vt-...", "task": "voice",
      "base": "<folder of a Hugging Face Whisper checkpoint (safetensors)>",
      "baseLicence": "apache-2.0",
      "dataset": ".../vt-....jsonl",           # {"audio": "<16 kHz mono wav>", "text": "..."} per line
      "heldOut": ".../vt-....heldout.jsonl",   # the same shape, never trained on
      "output": "<ROOT>/models/voice-tuned/vt-...",
      "epochs": 3, "learningRate": 1e-4, "batchSize": 4, "rank": 8, "mergeWeight": 1.0,
      "quantization": "int8", "language": "en", "seed": 42
    }

Steps: measure the base on the held-out clips, train a LoRA adapter, merge it into a full checkpoint, blend it with
the base through kernel/voice_merge.py (licence and architecture checks, a manifest with hashes), measure the merged
model on the same held-out clips, and keep it only when the word error rate did not rise. Then convert it for
faster-whisper (CTranslate2, the same conversion `ct2-transformers-converter` does) and write result.json. A model
that fails the gate is deleted and only the record stays. Heavy libraries are imported only inside the backend, so
this module imports cleanly where none is installed. The job is data: no clip or transcript is an instruction.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import time
import unicodedata
import wave
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

JOB_PROTOCOL = 1
RESULT_FILE = "result.json"
MANIFEST_FILE = "voice-tune.json"
MIN_TRAIN = 8
MIN_HELD_OUT = 5
MIN_HELD_WORDS = 30
SAMPLE_RATE = 16000
MAX_CLIP_SECONDS = 30
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_SPACE = re.compile(r"\s+")


def emit(stage: str, **fields: Any) -> None:
    """One line of machine-readable progress."""
    print(json.dumps({"stage": stage, "at": time.time(), **fields}), flush=True)


def fail(message: str, code: int = 1) -> None:
    emit("failed", error=message)
    sys.exit(code)


def _readable_wav(path: str) -> bool:
    """True when `read_wav` can take the file: 16-bit PCM, at most MAX_CLIP_SECONDS long (a bad clip is dropped)."""
    try:
        with wave.open(path, "rb") as handle:
            return (
                handle.getsampwidth() == 2
                and handle.getnchannels() >= 1
                and handle.getframerate() > 0
                and 0 < handle.getnframes() <= handle.getframerate() * MAX_CLIP_SECONDS
            )
    except (wave.Error, EOFError, OSError):
        return False


def load_clips(path: str | os.PathLike[str] | None) -> list[dict[str, str]]:
    """Read JSONL {"audio", "text"} rows; a row without both, or whose audio is not an existing .wav, is skipped."""
    rows: list[dict[str, str]] = []
    if not path:
        return rows
    try:
        handle = open(path, encoding="utf-8")  # noqa: SIM115
    except OSError:
        return rows
    with handle:
        for line in handle:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, Mapping):
                continue
            audio = str(row.get("audio", "")).strip()
            text = str(row.get("text", "")).strip()
            if not audio or not text or not audio.lower().endswith(".wav") or not Path(audio).is_file():
                continue
            if not _readable_wav(audio):
                continue
            rows.append({"audio": audio, "text": text})
    return rows


def normalise(text: str) -> list[str]:
    """Words for scoring: NFKC, lower case, punctuation removed (letters, digits and marks of any script stay)."""
    folded = unicodedata.normalize("NFKC", text).lower()
    kept = "".join(ch if (unicodedata.category(ch)[0] in "LNM" or ch.isspace()) else " " for ch in folded)
    return [w for w in _SPACE.split(kept) if w]


def word_errors(reference: list[str], hypothesis: list[str]) -> int:
    """Word-level edit distance (substitutions, deletions, insertions)."""
    previous = list(range(len(hypothesis) + 1))
    for i, ref in enumerate(reference, 1):
        current = [i]
        for j, hyp in enumerate(hypothesis, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ref != hyp)))
        previous = current
    return previous[-1]


def wer(references: list[str], hypotheses: list[str]) -> float:
    """Corpus word error rate over the clips; 0.0 when there are no reference words."""
    errors = words = 0
    for ref, hyp in zip(references, hypotheses, strict=True):
        ref_words = normalise(ref)
        errors += word_errors(ref_words, normalise(hyp))
        words += len(ref_words)
    return round(errors / words, 6) if words else 0.0


def reference_words(rows: list[dict[str, str]]) -> int:
    return sum(len(normalise(r["text"])) for r in rows)


def gate(before: float, after: float, held_out: int, words: int) -> dict[str, Any]:
    """Accept only a measured ear: enough held-out clips and words, and a word error rate that did not rise."""
    if held_out < MIN_HELD_OUT:
        return {"ok": False, "reason": f"only {held_out} held-out clips, {MIN_HELD_OUT} are needed to judge an ear"}
    if words < MIN_HELD_WORDS:
        return {"ok": False, "reason": f"the held-out clips hold {words} words, {MIN_HELD_WORDS} are needed"}
    if after > before:
        return {"ok": False, "reason": f"word error rate rose from {before} to {after}"}
    return {"ok": True, "reason": "word error rate did not rise"}


def promotion(before: float, after: float, held_out: int, words: int) -> dict[str, Any]:
    """Promote a tuned or imported ear only when it BEATS the base on the held-out clips (strictly lower error rate).

    ``gate`` keeps an ear that is no worse; this is the stricter rule that decides whether it may replace the base.
    The base is never touched, so a promoted ear is reversible: the owner switches back or deletes the folder.
    """
    verdict = gate(before, after, held_out, words)
    if verdict["ok"] and not after < before:
        verdict = {"ok": False, "reason": f"word error rate {after} does not beat the base {before}"}
    elif verdict["ok"]:
        verdict = {"ok": True, "reason": "word error rate beats the base on held-out clips"}
    return {**verdict, "reversible": True}


def read_wav(path: str) -> list[float]:
    """A 16-bit PCM wav as mono floats at 16 kHz (linear resample when the file has another rate)."""
    import numpy as np  # noqa: PLC0415 - kept out of module import

    with wave.open(path, "rb") as handle:
        if handle.getsampwidth() != 2:
            raise ValueError(f"{Path(path).name}: only 16-bit PCM wav is read")
        rate, channels, frames = handle.getframerate(), handle.getnchannels(), handle.getnframes()
        if frames > rate * MAX_CLIP_SECONDS:
            raise ValueError(f"{Path(path).name}: a clip is at most {MAX_CLIP_SECONDS} seconds")
        data = np.frombuffer(handle.readframes(frames), dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)
    if rate != SAMPLE_RATE and len(data):
        target = int(len(data) * SAMPLE_RATE / rate)
        data = np.interp(np.linspace(0, len(data) - 1, target), np.arange(len(data)), data).astype(np.float32)
    return [float(x) for x in data]


class WhisperPeftBackend:
    """The one place torch, transformers and peft are touched. Tests hand `run` a stand-in with the same methods."""

    def __init__(self) -> None:
        import torch  # noqa: PLC0415
        import transformers  # noqa: PLC0415

        self._torch = torch
        self._tf = transformers
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self.model: Any = None
        self.processor: Any = None
        self.language = "en"

    def load(self, base: str, language: str = "en") -> None:
        self.language = language
        self.processor = self._tf.WhisperProcessor.from_pretrained(base)
        self.model = self._tf.WhisperForConditionalGeneration.from_pretrained(base).to(self.device)

    def _decode(self, model: Any, rows: list[dict[str, str]]) -> list[str]:
        torch = self._torch
        model.eval()
        out: list[str] = []
        for row in rows:
            feats = self.processor(read_wav(row["audio"]), sampling_rate=SAMPLE_RATE, return_tensors="pt")
            with torch.no_grad():
                ids = model.generate(
                    feats.input_features.to(self.device), language=self.language, task="transcribe", max_new_tokens=225
                )
            out.append(self.processor.batch_decode(ids, skip_special_tokens=True)[0].strip())
        return out

    def transcribe(self, rows: list[dict[str, str]]) -> list[str]:
        return self._decode(self.model, rows)

    def transcribe_checkpoint(self, folder: str, rows: list[dict[str, str]]) -> list[str]:
        model = self._tf.WhisperForConditionalGeneration.from_pretrained(folder).to(self.device)
        try:
            return self._decode(model, rows)
        finally:
            del model

    def fit(self, rows: list[dict[str, str]], cfg: Mapping[str, Any], progress: Callable[..., None]) -> float:
        from peft import LoraConfig, get_peft_model  # noqa: PLC0415

        torch = self._torch
        torch.manual_seed(int(cfg["seed"]))
        rank = int(cfg["rank"])
        config = LoraConfig(
            r=rank, lora_alpha=2 * rank, target_modules=["q_proj", "v_proj"], lora_dropout=0.05, bias="none"
        )
        self.model = get_peft_model(self.model, config)
        tok = self.processor.tokenizer
        tok.set_prefix_tokens(language=self.language, task="transcribe")
        opt = torch.optim.AdamW([p for p in self.model.parameters() if p.requires_grad], lr=float(cfg["learningRate"]))
        batch = max(1, int(cfg["batchSize"]))
        epochs = max(1, int(float(cfg["epochs"])))
        total = epochs * ((len(rows) + batch - 1) // batch)
        step, last = 0, 0.0
        self.model.train()
        for _ in range(epochs):
            for start in range(0, len(rows), batch):
                chunk = rows[start : start + batch]
                feats = self.processor.feature_extractor(
                    [read_wav(r["audio"]) for r in chunk], sampling_rate=SAMPLE_RATE, return_tensors="pt"
                ).input_features.to(self.device)
                labels = tok([r["text"] for r in chunk], padding=True, return_tensors="pt")
                ids = labels.input_ids.masked_fill(labels.attention_mask.eq(0), -100)
                start_token = getattr(self.model.config, "decoder_start_token_id", None)
                if start_token is not None and bool((ids[:, 0] == start_token).all()):
                    ids = ids[:, 1:]  # the model prepends the decoder start itself, as HF's Whisper recipe does
                ids = ids.to(self.device)
                loss = self.model(input_features=feats, labels=ids).loss
                loss.backward()
                opt.step()
                opt.zero_grad()
                step += 1
                last = float(loss.item())
                progress(step, total, last)
        return last

    def save_adapter(self, path: str) -> None:
        self.model.save_pretrained(path)

    def merge_adapter(self, folder: str) -> None:
        """Fold the adapter into a full checkpoint (peft merge_and_unload) and save it with the processor."""
        merged = self.model.merge_and_unload()
        merged.save_pretrained(folder, safe_serialization=True)
        self.processor.save_pretrained(folder)


def _inside_named(path: Path, parent_name: str, job_id: str) -> bool:
    return path.name == job_id and path.parent.name == parent_name


def run(
    job: Mapping[str, Any],
    backend: Any,
    out: Callable[..., None] = emit,
    merge: Callable[[Mapping[str, Any], Path], Any] | None = None,
    convert: Callable[[Path, Path, str], Any] | None = None,
) -> dict[str, Any]:
    """Measure, train, merge, measure again, keep or roll back. Returns the manifest that was written.

    A failure in the middle of a run removes the scratch folders and leaves a failing record, then re-raises.
    """
    try:
        return _run(job, backend, out, merge, convert)
    except Exception as error:
        out_dir, job_id = Path(str(job.get("output", ""))), str(job.get("id", ""))
        if _SAFE_ID.match(job_id) and _inside_named(out_dir, "voice-tuned", job_id) and out_dir.is_dir():
            for scratch in (".tuned", ".merged", "adapter", "ct2"):
                shutil.rmtree(out_dir / scratch, ignore_errors=True)
            record = {
                "protocol": JOB_PROTOCOL,
                "id": job_id,
                "base": str(job.get("base", "")),
                "status": "failed",
                "reason": f"The run stopped: {error}",
                "finishedAt": time.time(),
            }
            for name in (MANIFEST_FILE, RESULT_FILE):
                (out_dir / name).write_text(json.dumps(record, indent=2), encoding="utf-8")
        raise


def _run(
    job: Mapping[str, Any],
    backend: Any,
    out: Callable[..., None],
    merge: Callable[[Mapping[str, Any], Path], Any] | None,
    convert: Callable[[Path, Path, str], Any] | None,
) -> dict[str, Any]:
    out_dir = Path(str(job.get("output", "")))
    base = str(job.get("base", "")).strip()
    job_id = str(job.get("id", ""))
    if not (base and job.get("dataset") and str(out_dir) and _SAFE_ID.match(job_id)):
        raise ValueError("the job is missing id / base / dataset / output")
    if not _inside_named(out_dir, "voice-tuned", job_id):
        raise ValueError("a tuned ear is written only to models/voice-tuned/<id>")
    if not Path(base).is_dir():
        raise ValueError("the base must be a local Whisper checkpoint folder")
    train = load_clips(str(job["dataset"]))
    held = load_clips(job.get("heldOut"))
    if len(train) < MIN_TRAIN:
        raise ValueError(f"only {len(train)} training clips, {MIN_TRAIN} are needed")
    if merge is None or convert is None:
        import voice_merge  # noqa: PLC0415 - heavy imports stay lazy

        merge = merge or (lambda recipe, folder: voice_merge.merge_checkpoints(recipe, folder, log=lambda _m: None))
        convert = convert or (lambda src, dst, q: voice_merge.convert_ct2(src, dst, q))
    licence = str(job.get("baseLicence", "")).strip()
    weight = float(job.get("mergeWeight", 1.0))
    if not 0.0 < weight <= 1.0:
        raise ValueError("mergeWeight must be in (0, 1]")
    quant = str(job.get("quantization", "int8"))
    started = time.monotonic()
    out_dir.mkdir(parents=True, exist_ok=True)
    tuned, merged, ct2 = out_dir / ".tuned", out_dir / ".merged", out_dir / "ct2"

    out("preparing", detail="Loading the speech model")
    backend.load(base, str(job.get("language", "en")))
    refs = [r["text"] for r in held]
    before = wer(refs, backend.transcribe(held))
    out("evaluating", detail=f"Held-out word error rate before tuning: {before}")

    out("training", step=0, total=0, loss=0.0)
    cfg = {
        "epochs": float(job.get("epochs", 3)),
        "learningRate": float(job.get("learningRate", 1e-4)),
        "batchSize": int(job.get("batchSize", 4)),
        "rank": int(job.get("rank", 8)),
        "seed": int(job.get("seed", 42)),
    }
    loss = backend.fit(train, cfg, lambda step, total, value: out("training", step=step, total=total, loss=value))
    adapter = out_dir / "adapter"
    backend.save_adapter(str(adapter))
    out("merging", detail="Folding the adapter into the base and blending through the merge tool")
    backend.merge_adapter(str(tuned))
    recipe = {
        "name": job_id,
        "method": "linear",
        "base_weight": round(1.0 - weight, 6),
        "base": {"path": base, "repo": "owner-base", "licence": licence},
        "models": [{"path": str(tuned), "repo": "owner-tuned", "licence": licence, "weight": weight}],
    }
    manifest_merge = merge(recipe, merged)
    after = wer(refs, backend.transcribe_checkpoint(str(merged), held))
    verdict = gate(before, after, len(held), reference_words(held))
    out("evaluating", detail=f"Held-out word error rate after tuning: {after}")

    manifest: dict[str, Any] = {
        "protocol": JOB_PROTOCOL,
        "id": job_id,
        "base": base,
        "status": "accepted" if verdict["ok"] else "rejected",
        "reason": verdict["reason"],
        "werBefore": before,
        "werAfter": after,
        "clips": len(train),
        "heldOut": len(held),
        "mergeWeight": weight,
        "promotion": promotion(before, after, len(held), reference_words(held)),
        "loss": loss,
        "seconds": 0.0,
        "finishedAt": 0.0,
    }
    if verdict["ok"]:
        out("converting", detail="Converting the tuned ear for the CPU runtime")
        manifest["ct2"] = convert(merged, ct2, quant)
        manifest["merge"] = manifest_merge
        manifest["quantization"] = quant
    shutil.rmtree(tuned, ignore_errors=True)
    shutil.rmtree(merged, ignore_errors=True)
    if not verdict["ok"]:
        # Rollback: the tuned weights are not kept; only the record stays so the owner can see why.
        shutil.rmtree(adapter, ignore_errors=True)
        shutil.rmtree(ct2, ignore_errors=True)
    manifest["seconds"] = round(time.monotonic() - started, 3)
    manifest["finishedAt"] = time.time()
    for name in (MANIFEST_FILE, RESULT_FILE):
        (out_dir / name).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None, backend: Any = None) -> None:
    parser = argparse.ArgumentParser(description="FRIDAY local speech-ear tuning")
    parser.add_argument("--config", required=True)
    args = parser.parse_args(argv)
    try:
        with open(args.config, encoding="utf-8") as handle:
            job = json.load(handle)
    except (OSError, ValueError) as error:
        fail(f"Could not read the training job: {error}")
        return
    if backend is None:
        try:
            backend = WhisperPeftBackend()
        except ImportError as error:
            fail(f"The voice training libraries are not installed ({error}). Run Setup & Doctor.")
            return
    try:
        manifest = run(job, backend)
    except (ValueError, OSError) as error:
        fail(str(error))
        return
    except Exception as error:  # noqa: BLE001 - any trainer failure ends the run with its reason
        fail(f"Training stopped: {error}")
        return
    if manifest["status"] != "accepted":
        fail(f"The tuned ear was rolled back: {manifest['reason']}", code=3)
        return
    emit("done", output=str(job["output"]), examples=manifest["clips"], loss=manifest["loss"])


if __name__ == "__main__":
    main()
