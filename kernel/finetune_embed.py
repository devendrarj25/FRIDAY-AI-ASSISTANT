"""
FRIDAY · local embedding fine-tune (memory recall)

Tunes a small sentence-embedding model on the owner's OWN memory recall pairs, on this PC, from the memory training
environment (friday-train-memory: sentence-transformers). Nothing is uploaded and no weights are published.

Usage:
    python finetune_embed.py --config <path to job json>

The job JSON is written by electron/finetune.cjs (protocol 1, task "embed"):

    {
      "id": "em-...",
      "task": "embed",
      "base": "BAAI/bge-small-en-v1.5",        # local path or HF id of the embedding model to tune
      "dataset": ".../em-....jsonl",             # {"query", "positive", optional "negative"} per line
      "heldOut": ".../em-....heldout.jsonl",     # the same shape, never trained on
      "output": "<ROOT>/models/embedders/em-...",
      "epochs": 1, "learningRate": 2e-5, "batchSize": 16, "k": 3, "seed": 42
    }

Progress is one JSON object per line on stdout (the same stages the adapter trainer prints). The finished model is
kept only when it passes the held-out gate: recall@k on rows the model never saw must not drop against the base, and
the held-out set must be big enough to say so. A model that fails the gate is deleted (rollback: the base model, and
any earlier tuned embedder, stay as they were) and `embedder.json` records status "rejected". A model that passes is
recorded as "accepted"; kernel/embedder.py loads it only when the owner's setting `brain.learn.embedder` is on and the
recorded base equals the model it was asked for. sentence-transformers and torch are imported only inside the
backend, so this module imports cleanly where neither is installed.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

JOB_PROTOCOL = 1
RESULT_FILE = "result.json"
MANIFEST_FILE = "embedder.json"
MIN_HELD_OUT = 5
MIN_TRAIN = 8
DEFAULT_K = 3
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def emit(stage: str, **fields: Any) -> None:
    """One line of machine-readable progress."""
    print(json.dumps({"stage": stage, "at": time.time(), **fields}), flush=True)


def fail(message: str, code: int = 1) -> None:
    emit("failed", error=message)
    sys.exit(code)


def load_pairs(path: str | os.PathLike[str] | None) -> list[dict[str, str]]:
    """Read JSONL {"query", "positive", optional "negative"} rows; a row without a query or a positive is skipped."""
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
            query = str(row.get("query", "")).strip()
            positive = str(row.get("positive", "")).strip()
            if not query or not positive:
                continue
            item = {"query": query, "positive": positive}
            negative = str(row.get("negative", "") or "").strip()
            if negative:
                item["negative"] = negative
            rows.append(item)
    return rows


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def recall_at_k(encode: Any, rows: list[dict[str, str]], k: int) -> float:
    """Share of held-out queries whose own positive passage is in the top k of all held-out positives."""
    if not rows:
        return 0.0
    k = max(1, min(int(k), len(rows)))
    queries = [list(v) for v in encode([row["query"] for row in rows])]
    passages = [list(v) for v in encode([row["positive"] for row in rows])]
    hits = 0
    for index, query in enumerate(queries):
        scores = [_cosine(query, passage) for passage in passages]
        ranked = sorted(range(len(scores)), key=lambda i: (-scores[i], i))[:k]
        hits += 1 if index in ranked else 0
    return round(hits / len(rows), 6)


def gate(before: float, after: float, held_out: int, k: int) -> dict[str, Any]:
    """Accept only a measured model: enough held-out rows, a corpus bigger than k, and no drop in recall@k."""
    if held_out < MIN_HELD_OUT:
        return {"ok": False, "reason": f"only {held_out} held-out pairs, {MIN_HELD_OUT} are needed to judge a model"}
    if held_out <= k:
        return {"ok": False, "reason": "the held-out set is not bigger than k, so recall@k says nothing"}
    if after < before:
        return {"ok": False, "reason": f"recall@{k} dropped from {before} to {after}"}
    return {"ok": True, "reason": "recall@k did not drop"}


class SentenceTransformersBackend:
    """The one place sentence-transformers is touched. Tests hand `run` a stand-in with the same four methods."""

    def __init__(self) -> None:
        from sentence_transformers import SentenceTransformer

        self._factory = SentenceTransformer
        self.model: Any = None

    def load(self, base: str) -> None:
        self.model = self._factory(base)

    def encode(self, texts: list[str]) -> list[list[float]]:
        vectors = self.model.encode(texts, convert_to_numpy=True, show_progress_bar=False)
        return [[float(x) for x in vec] for vec in vectors]

    def fit(self, rows: list[dict[str, str]], cfg: Mapping[str, Any], progress: Any) -> float:
        from datasets import Dataset
        from sentence_transformers import (
            SentenceTransformerTrainer,
            SentenceTransformerTrainingArguments,
            losses,
        )
        from sentence_transformers.training_args import BatchSamplers
        from transformers import TrainerCallback

        use_negative = all("negative" in row for row in rows)
        columns = {"anchor": [r["query"] for r in rows], "positive": [r["positive"] for r in rows]}
        if use_negative:
            columns["negative"] = [r["negative"] for r in rows]
        data = Dataset.from_dict(columns)

        class Progress(TrainerCallback):
            def on_log(self, args, state, control, logs=None, **kwargs):  # noqa: ANN001
                loss = (logs or {}).get("loss")
                progress(int(state.global_step), int(state.max_steps), float(loss) if loss is not None else None)

        args = SentenceTransformerTrainingArguments(
            output_dir=str(cfg["scratch"]),
            num_train_epochs=float(cfg["epochs"]),
            per_device_train_batch_size=int(cfg["batchSize"]),
            learning_rate=float(cfg["learningRate"]),
            seed=int(cfg["seed"]),
            batch_sampler=BatchSamplers.NO_DUPLICATES,
            logging_steps=1,
            save_strategy="no",
            report_to=[],
        )
        trainer = SentenceTransformerTrainer(
            model=self.model,
            args=args,
            train_dataset=data,
            loss=losses.MultipleNegativesRankingLoss(self.model),
            callbacks=[Progress()],
        )
        result = trainer.train()
        return float(getattr(result, "training_loss", 0.0) or 0.0)

    def save(self, path: str) -> None:
        self.model.save(path)


def _inside(path: Path, folder: Path) -> bool:
    try:
        path.resolve().relative_to(folder.resolve())
    except (ValueError, OSError):
        return False
    return True


def run(job: Mapping[str, Any], backend: Any, out: Any = emit) -> dict[str, Any]:
    """Train, measure on held-out rows, keep or roll back. Returns the manifest that was written."""
    out_dir = Path(str(job.get("output", "")))
    base = str(job.get("base", "")).strip()
    job_id = str(job.get("id", ""))
    if not (base and job.get("dataset") and str(out_dir) and _SAFE_ID.match(job_id)):
        raise ValueError("the job is missing id / base / dataset / output")
    if out_dir.name != job_id or out_dir.parent.name != "embedders":
        raise ValueError("an embedder is written only to models/embedders/<id>")
    train = load_pairs(str(job["dataset"]))
    held = load_pairs(job.get("heldOut"))
    if len(train) < MIN_TRAIN:
        raise ValueError(f"only {len(train)} training pairs, {MIN_TRAIN} are needed")
    k = max(1, int(job.get("k", DEFAULT_K)))
    started = time.monotonic()

    out("preparing", detail="Loading the embedding model")
    backend.load(base)
    before = recall_at_k(backend.encode, held, k)
    out("evaluating", detail=f"Held-out recall@{k} before tuning: {before}")

    scratch = out_dir / ".train"
    scratch.mkdir(parents=True, exist_ok=True)
    cfg = {
        "epochs": float(job.get("epochs", 1)),
        "learningRate": float(job.get("learningRate", 2e-5)),
        "batchSize": int(job.get("batchSize", 16)),
        "seed": int(job.get("seed", 42)),
        "scratch": str(scratch),
    }
    out("training", step=0, total=0, loss=0.0)
    loss = backend.fit(train, cfg, lambda step, total, value: out("training", step=step, total=total, loss=value))
    after = recall_at_k(backend.encode, held, k)
    verdict = gate(before, after, len(held), k)
    shutil.rmtree(scratch, ignore_errors=True)

    manifest: dict[str, Any] = {
        "protocol": JOB_PROTOCOL,
        "id": job_id,
        "base": base,
        "status": "accepted" if verdict["ok"] else "rejected",
        "reason": verdict["reason"],
        "k": k,
        "recallBefore": before,
        "recallAfter": after,
        "pairs": len(train),
        "heldOut": len(held),
        "loss": loss,
        "seconds": round(time.monotonic() - started, 3),
        "finishedAt": time.time(),
    }
    if verdict["ok"]:
        backend.save(str(out_dir))
    else:
        # Rollback: the tuned weights are not kept; only the record stays so the owner can see why.
        for child in out_dir.iterdir():
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
            elif child.name not in (MANIFEST_FILE, RESULT_FILE):
                child.unlink(missing_ok=True)
    for name in (MANIFEST_FILE, RESULT_FILE):
        (out_dir / name).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None, backend: Any = None) -> None:
    parser = argparse.ArgumentParser(description="FRIDAY local embedding fine-tune")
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
            backend = SentenceTransformersBackend()
        except ImportError as error:
            fail(f"The memory training libraries are not installed ({error}). Run Setup & Doctor.")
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
        fail(f"The tuned embedder was rolled back: {manifest['reason']}", code=3)
        return
    emit("done", output=str(job["output"]), examples=manifest["pairs"], loss=manifest["loss"])


if __name__ == "__main__":
    main()
