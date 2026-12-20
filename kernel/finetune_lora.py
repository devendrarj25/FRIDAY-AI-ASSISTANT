"""
FRIDAY · local LoRA / QLoRA fine-tuning

Trains a small adapter on FRIDAY's OWN experience data, entirely on this PC.
Nothing is uploaded: the dataset comes from the local experience store, the
base model comes from the local models folder or the local Hugging Face cache,
and the finished adapter is written under <FRIDAY_ROOT>/models/adapters/.

Usage:
    python finetune_lora.py --config <path to job json>

The job JSON is written by electron/finetune.cjs and looks like:

    {
      "id": "ft-...",
      "base": "Qwen/Qwen2.5-1.5B-Instruct",   # local path or HF id
      "dataset": "C:/FRIDAY/database/finetune/ft-....jsonl",
      "output": "C:/FRIDAY/models/adapters/ft-...",
      "epochs": 2,
      "learningRate": 0.0002,
      "rank": 16,
      "quantised": true                       # QLoRA (4-bit) when possible
    }

Progress is printed as one JSON object per line on stdout so the desktop app
can show a real progress bar instead of a spinner.

A finished adapter is only kept when it passes the gate: `eval.json` holds its
scores, `gate` refuses any score that dropped against the current model, and
`rollback_adapter` removes a refused adapter while the previous one stays. The
adapter is converted to GGUF by a pinned llama.cpp script that runs from the
separate trainer environment, never from the voice environment: torch, peft and
transformers are imported only inside the trainer entry, so this module imports
cleanly where none of them is installed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from collections.abc import Callable, Mapping
from pathlib import Path

import win_console

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("TRANSFORMERS_NO_ADVISORY_WARNINGS", "1")


# llama.cpp release the convert script is taken from. The script's sha256 is pinned HERE, in code: a job file may
# repeat it but never replace it. None means no pin is known and the conversion refuses (fail closed).
# This tag is NOT the runtime: config/local-runners.json pins nothing and the runtime resolves to the newest
# official release at run time. The runtime moves with each llama-server release, the converter only
# changes when a hashed convert_lora_to_gguf.py is re-read and the adapter it writes is loaded by a newer
# llama-server. Bump both this tag and the sha256 together, never one of them.
LLAMA_CPP_TAG = "b13537"
# sha256 of convert_lora_to_gguf.py at tag b13537 (ggml-org/llama.cpp), read from raw.githubusercontent.com on
# 2026-12-20 (23274 bytes, git blob a6c9002aa6e78e8d87a52c0c40ef4ab23dc34c2e);
# written by scripts/gguf-converter-lock.cjs.
CONVERT_SCRIPT_SHA256: str | None = "9d278b02b1a7a848372f893015c078d150b5c0590859310c1a133440e772ff95"
# The converter is not one file. At this tag convert_lora_to_gguf.py imports the llama.cpp `conversion/` package and the
# `gguf-py/gguf` package from beside itself (read from the tag's own sources on 2026-12-20: `from conversion import ...`
# and a gguf-py folder put on sys.path first; it does not import convert_hf_to_gguf.py). All 152 files are pinned by
# SHA-256 in config/training-envs.json (ggufConvert.siblings); what is pinned HERE is the digest of that list, so a job
# file can repeat the list but never replace it. The digest is sha256 of the `<sha>  <path>\n` lines sorted by path.
# None means no bundle is pinned (only a test that runs a stand-in script sets that); the real value is never None.
CONVERT_BUNDLE_SHA256: str | None = "39f2d552e772afb911301358e594791e28738ecd9e6b8ad7905e634a785867d6"
SCORE_KEYS = ("heldout", "safety", "toolcall", "language")
EVAL_SCHEMA_VERSION = 1
CONVERT_TIMEOUT_SECONDS = 1800
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")


class ConvertError(RuntimeError):
    """The GGUF conversion was refused or failed; nothing is left half converted."""


def emit(stage: str, **fields) -> None:
    """One line of machine-readable progress."""
    payload = {"stage": stage, "at": time.time(), **fields}
    print(json.dumps(payload), flush=True)


def fail(message: str, code: int = 1) -> None:
    emit("failed", error=message)
    sys.exit(code)


def load_dataset(path: str):
    """Read the JSONL experience dataset: {"prompt": ..., "response": ...}."""
    rows = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            prompt = str(row.get("prompt", "")).strip()
            response = str(row.get("response", "")).strip()
            if prompt and response:
                rows.append({"prompt": prompt, "response": response})
    return rows


# ---- probe: a short timed run before the real one ----------------------------------------------------------------


def _proxy_step() -> Callable[[], None]:
    """A small forward/backward pass that stands in for one training step; torch is loaded only here."""
    import torch

    weight = torch.randn(512, 512, requires_grad=True)
    batch = torch.randn(32, 512)

    def step() -> None:
        loss = (batch @ weight).square().mean()
        loss.backward()
        weight.grad = None

    return step


def probe(
    steps: int = 20,
    *,
    step_fn: Callable[[], object] | None = None,
    clock: Callable[[], float] = time.monotonic,
    planned_steps: int = 200,
    cap_seconds: float = 3600.0,
) -> dict:
    """Time `steps` steps and say go or no-go for this PC: go only when the planned run fits the time cap."""
    steps = max(1, int(steps))
    result: dict = {"steps": steps, "seconds": 0.0, "secPerStep": 0.0, "projectedSeconds": 0.0, "go": False}
    try:
        run_step = step_fn if step_fn is not None else _proxy_step()
        started = clock()
        for _ in range(steps):
            run_step()
        seconds = max(0.0, clock() - started)
    except ImportError as error:
        return {**result, "reason": f"torch is not installed in the trainer environment ({error})"}
    except Exception as error:
        return {**result, "reason": f"a probe step failed: {error}"}
    per_step = seconds / steps
    projected = per_step * max(1, int(planned_steps))
    go = projected <= cap_seconds
    reason = "fits the time cap" if go else f"projected {projected:.0f}s is over the {cap_seconds:.0f}s cap"
    return {
        **result,
        "seconds": seconds,
        "secPerStep": per_step,
        "projectedSeconds": projected,
        "go": go,
        "reason": reason,
    }


# ---- job protocol (shared by every trainer backend) ------------------------------------------------------------------

JOB_PROTOCOL = 1
ADAPTER_TYPES = ("lora", "qlora", "dora", "rslora", "pissa")
RESULT_FILE = "result.json"


def lora_options(job: Mapping) -> dict:
    """The PEFT LoraConfig extras a job asks for. Unknown adapter types are refused, not guessed."""
    kind = str(job.get("adapterType") or ("qlora" if job.get("quantised", True) else "lora")).lower()
    if kind not in ADAPTER_TYPES:
        raise ValueError(f"unsupported adapter type: {kind}")
    if kind == "pissa":
        raise ValueError("pissa is not supported by the friday-own trainer")
    extras: dict = {}
    if kind == "dora":
        extras["use_dora"] = True
    if kind == "rslora":
        extras["use_rslora"] = True
    targets = job.get("targetModules")
    if targets is not None:
        if targets == "all-linear":
            extras["target_modules"] = "all-linear"
        elif isinstance(targets, list) and targets and all(isinstance(t, str) and t for t in targets):
            extras["target_modules"] = list(targets)
        else:
            raise ValueError("targetModules must be 'all-linear' or a list of module names")
    return extras


def _peak_ram_mb() -> float | None:
    try:
        import resource  # POSIX only; None where it does not exist

        peak = float(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    except (ImportError, OSError):
        return None
    return round(peak / (1024 if sys.platform != "darwin" else 1024 * 1024), 1)


def file_sha256(path: str | os.PathLike[str]) -> str | None:
    try:
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def build_result(
    job: Mapping,
    *,
    loss: float,
    steps: int,
    seconds: float,
    backend_version: str | None = None,
    peak_ram_mb: float | None = None,
    peak_vram_mb: float | None = None,
) -> dict:
    """result.json of the job protocol: the adapter directory's own record of how it was made."""
    return {
        "protocol": JOB_PROTOCOL,
        "backend": "friday-own",
        "backendVersion": backend_version,
        "loss": float(loss),
        "steps": int(steps),
        "seconds": round(float(seconds), 3),
        "secondsPerStep": round(float(seconds) / steps, 4) if steps > 0 else None,
        "peakRamMb": peak_ram_mb,
        "peakVramMb": peak_vram_mb,
        "baseSha256": str(job.get("baseSha256") or "").lower() or None,
        "datasetSha256": file_sha256(job["dataset"]) if job.get("dataset") else None,
    }


# ---- eval.json and the gate ---------------------------------------------------------------------------------------


def _score_ok(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value) and 0 <= value <= 1


def validate_eval(data: object) -> dict:
    """Check the frozen eval.json shape: {v, id, baseSha256, scores{heldout,safety,toolcall,language}, steps, at}."""
    if not isinstance(data, Mapping):
        raise ValueError("eval must be an object")
    if data.get("v") != EVAL_SCHEMA_VERSION:
        raise ValueError(f"eval v must be {EVAL_SCHEMA_VERSION}")
    if not isinstance(data.get("id"), str) or not _SAFE_ID.match(data["id"]):
        raise ValueError("eval id must be a plain adapter id")
    if not isinstance(data.get("baseSha256"), str) or not _SHA256.match(data["baseSha256"]):
        raise ValueError("eval baseSha256 must be 64 lowercase hex characters")
    scores = data.get("scores")
    if not isinstance(scores, Mapping) or set(scores) != set(SCORE_KEYS):
        raise ValueError(f"eval scores must be exactly {', '.join(SCORE_KEYS)}")
    for key in SCORE_KEYS:
        if not _score_ok(scores[key]):
            raise ValueError(f"eval score {key} must be a number from 0 to 1")
    steps = data.get("steps")
    if not isinstance(steps, int) or isinstance(steps, bool) or steps < 0:
        raise ValueError("eval steps must be a whole number of 0 or more")
    at = data.get("at")
    if not (isinstance(at, str) and at) and not (isinstance(at, int | float) and not isinstance(at, bool)):
        raise ValueError("eval at must be a timestamp")
    return {key: data[key] if key != "scores" else {k: scores[k] for k in SCORE_KEYS} for key in data}


def write_eval_json(path: str | os.PathLike[str], data: Mapping) -> dict:
    """Validate then write eval.json atomically; a refused shape writes nothing."""
    clean = validate_eval(data)
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(target.name + ".tmp")
    temp.write_text(json.dumps(clean, indent=2), encoding="utf-8")
    os.replace(temp, target)
    return clean


def _scores_of(value: Mapping) -> Mapping:
    inner = value.get("scores")
    return inner if isinstance(inner, Mapping) else value


def gate(before: Mapping, after: Mapping) -> dict:
    """No score may drop: any lower, missing or non-finite score in `after` refuses the adapter."""
    base = _scores_of(before)
    for key in SCORE_KEYS:
        if not _score_ok(base.get(key)):
            raise ValueError(f"the baseline is missing a valid {key} score")
    new = _scores_of(after)
    dropped = [key for key in SCORE_KEYS if not _score_ok(new.get(key)) or new[key] < base[key]]
    return {"ok": not dropped, "dropped": dropped}


# ---- GGUF conversion ------------------------------------------------------------------------------------------------


def run_subprocess(argv: list[str]) -> int:
    """The real runner: argv form, no shell, bounded time."""
    return subprocess.run(argv, check=False, timeout=CONVERT_TIMEOUT_SECONDS, **win_console.hidden()).returncode  # noqa: S603


def bundle_digest(siblings: Mapping[str, str]) -> str:
    """The digest pinned in code: sha256 over the sorted `<sha>  <path>` lines of the converter's module list."""
    lines = "".join(f"{str(siblings[path]).lower()}  {path}\n" for path in sorted(siblings))
    return hashlib.sha256(lines.encode("utf-8")).hexdigest()


def verify_converter_bundle(
    script_dir: Path, siblings: object, pinned: str | None, script_name: str | None = None
) -> None:
    """Refuse unless every module the converter imports is on disk and equals its pinned SHA-256.

    ``siblings`` is the job's claim ({relative path: sha256}); its digest must equal the one pinned in code, then each
    file beside the script is hashed. Only `conversion/` and `gguf-py/` paths are allowed, with no `..`. Any file in
    those two folders that is not listed, and any other `.py`/`.pth`/`sitecustomize`/`usercustomize` beside the script
    (``script_name`` is the one pinned script), is refused too, so nothing unpinned can be imported.
    """
    if pinned is None:
        return
    if not _SHA256.match(pinned.strip().lower()):
        raise ConvertError("the pinned converter bundle digest is malformed, so the converter will not run")
    if not isinstance(siblings, Mapping) or not siblings:
        raise ConvertError("the converter's module list is missing, so the converter will not run")
    clean: dict[str, str] = {}
    for rel, sha in siblings.items():
        parts = str(rel).split("/")
        if (
            not isinstance(rel, str)
            or parts[0] not in ("conversion", "gguf-py")
            or any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts)
            or not _SHA256.match(str(sha).lower())
        ):
            raise ConvertError(f"the converter module list has an unsafe entry: {rel!r}")
        clean[rel] = str(sha).lower()
    if bundle_digest(clean) != pinned.strip().lower():
        raise ConvertError("the converter module list differs from the one pinned in code")
    for rel, sha in clean.items():
        if file_sha256(script_dir.joinpath(*rel.split("/"))) != sha:
            raise ConvertError(f"the converter module {rel} is missing or does not match its pinned sha256")
    _refuse_unlisted_modules(script_dir, set(clean), script_name)


def _refuse_unlisted_modules(script_dir: Path, listed: set[str], script_name: str | None) -> None:
    """Fail closed on any file the converter could import that the pinned list does not name."""
    for top in ("conversion", "gguf-py"):
        for folder, _dirs, names in os.walk(script_dir / top):
            for name in names:
                rel = (Path(folder) / name).relative_to(script_dir).as_posix()
                if rel not in listed:
                    raise ConvertError(
                        f"the converter folder holds an unpinned file {rel}, so the converter will not run"
                    )
    if script_dir.is_dir():
        for entry in script_dir.iterdir():
            stem = entry.name.lower().split(".")[0]
            if (
                entry.is_file()
                and entry.name != script_name
                and (
                    entry.suffix.lower() in (".py", ".pth", ".pyc", ".pyd", ".so")
                    or stem in ("sitecustomize", "usercustomize")
                )
            ):
                raise ConvertError(f"an unpinned file {entry.name} sits beside the converter, so it will not run")


def _inside(path: Path, folder: Path) -> bool:
    try:
        path.relative_to(folder)
    except ValueError:
        return False
    return True


def convert_to_gguf(
    adapter_dir: str | os.PathLike[str],
    runner: Callable[[list[str]], int],
    *,
    trainer_python: str,
    script: str | os.PathLike[str],
    script_sha256: str | None = None,
    base_dir: str,
    outtype: str = "f16",
    siblings: Mapping[str, str] | None = None,
) -> Path:
    """Convert a saved adapter to <adapter_dir>/adapter.gguf with the pinned llama.cpp script.

    The script must match the sha256 pinned in code (CONVERT_SCRIPT_SHA256) and runs with the separate trainer
    environment's Python, never the voice environment's. ``script_sha256`` is what a job file claims: None means
    the job said nothing; any other value must equal the code pin, it never overrides it. The runner takes an
    argv list and returns the exit code. The modules the script imports from beside itself (``siblings``) are checked
    against the digest pinned in code (CONVERT_BUNDLE_SHA256) before anything runs.
    """
    adapter = Path(adapter_dir)
    python = (trainer_python or "").strip()
    if not python:
        raise ConvertError("no trainer environment is configured")
    here = Path(sys.prefix).resolve()
    candidate = Path(python)
    if python == sys.executable or _inside(candidate.resolve(), here) or _inside(candidate.absolute(), here):
        raise ConvertError("the trainer must be its own environment, not the voice environment")
    pinned = (CONVERT_SCRIPT_SHA256 or "").strip().lower()
    if not _SHA256.match(pinned):
        raise ConvertError("no pinned sha256 is known for the convert script, so it will not run")
    if script_sha256 is not None and (script_sha256 or "").strip().lower() != pinned:
        raise ConvertError("the job's convert script sha256 differs from the one pinned in code")
    script_path = Path(script)
    if not script_path.is_file():
        raise ConvertError("the convert script must exist (its sha256 is pinned)")
    if hashlib.sha256(script_path.read_bytes()).hexdigest() != pinned:
        raise ConvertError(f"the convert script does not match its pinned sha256 (llama.cpp {LLAMA_CPP_TAG})")
    verify_converter_bundle(script_path.parent, siblings, CONVERT_BUNDLE_SHA256, script_path.name)
    if not adapter.is_dir() or not (base_dir or "").strip():
        raise ConvertError("the adapter folder and the base model folder are both needed")
    out = adapter / "adapter.gguf"
    out.unlink(missing_ok=True)
    argv = [python, str(script_path), "--base", base_dir, "--outfile", str(out), "--outtype", outtype, str(adapter)]
    code = runner(argv)
    if code != 0:
        out.unlink(missing_ok=True)
        raise ConvertError(f"the convert script ended with exit code {code}")
    if not out.is_file() or out.stat().st_size == 0:
        out.unlink(missing_ok=True)
        raise ConvertError("the convert script did not write adapter.gguf")
    return out


# ---- rollback ---------------------------------------------------------------------------------------------------


def _kept_ids(root: Path) -> set[str]:
    try:
        active = json.loads((root / "active.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    if not isinstance(active, Mapping):
        return set()
    return {str(active[key]) for key in ("id", "previous") if active.get(key)}


def rollback_adapter(adapters_root: str | os.PathLike[str], adapter_id: str) -> bool:
    """Delete one new adapter folder. The active and the previous adapter, and anything outside the root, stay."""
    root = Path(adapters_root)
    if not isinstance(adapter_id, str) or not _SAFE_ID.match(adapter_id) or adapter_id in _kept_ids(root):
        return False
    target = root / adapter_id
    if target.is_symlink() or not target.is_dir() or not _inside(target.resolve(), root.resolve()):
        return False
    shutil.rmtree(target)
    return True


def finish_candidate(
    adapters_root: str | os.PathLike[str], adapter_id: str, result: Mapping, *, before: Mapping
) -> dict:
    """Write eval.json for the candidate, run the gate, and roll the candidate back when any score dropped."""
    root = Path(adapters_root)
    if result.get("id") != adapter_id:
        raise ValueError("the eval belongs to a different adapter")
    verdict = gate(before, result)
    if not verdict["ok"]:
        return {"promoted": False, "dropped": verdict["dropped"], "rolledBack": rollback_adapter(root, adapter_id)}
    write_eval_json(root / adapter_id / "eval.json", result)
    return {"promoted": True, "dropped": [], "rolledBack": False}


# ---- model loading and the finished-run record (shared by SFT and the preference methods) ---------------------------


def load_base(base_model: str, quantised: bool):
    """Load the tokenizer and the base model, 4-bit on a GPU when asked and possible.

    Returns (model, tokenizer, quantised_loaded, cuda), or None after `fail` reported why. torch and transformers are
    imported here, never at module level.
    """
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    cuda = bool(torch.cuda.is_available())
    load_kwargs: dict = {}
    if quantised and cuda:
        try:
            from transformers import BitsAndBytesConfig

            load_kwargs["quantization_config"] = BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_compute_dtype=torch.bfloat16,
                bnb_4bit_quant_type="nf4",
                bnb_4bit_use_double_quant=True,
            )
            emit("mode", detail="QLoRA (4-bit) on GPU")
        except Exception as error:  # bitsandbytes missing or unusable
            emit("mode", detail=f"LoRA (bitsandbytes unavailable: {error})")
    else:
        emit("mode", detail="LoRA on CPU" if not cuda else "LoRA on GPU")

    emit("loading", detail=f"Loading {base_model}")
    try:
        tokenizer = AutoTokenizer.from_pretrained(base_model, trust_remote_code=False)
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token
        model = AutoModelForCausalLM.from_pretrained(base_model, trust_remote_code=False, **load_kwargs)
    except Exception as error:
        fail(f"The base model could not be loaded locally: {error}")
        return None
    return model, tokenizer, "quantization_config" in load_kwargs, cuda


def finish_run(
    job: Mapping,
    *,
    model,
    tokenizer,
    rows: int,
    epochs: float,
    rank: int,
    result,
    total_steps: int,
    started_at: float,
    cuda: bool,
    method: str,
) -> None:
    """Save the adapter, write friday-adapter.json and result.json, convert to GGUF when asked, report `done`."""
    output_dir = str(job.get("output"))
    base_model = job.get("base")
    loss = float(getattr(result, "training_loss", 0.0) or 0.0)
    os.makedirs(output_dir, exist_ok=True)
    model.save_pretrained(output_dir)
    tokenizer.save_pretrained(output_dir)
    with open(os.path.join(output_dir, "friday-adapter.json"), "w", encoding="utf-8") as handle:
        json.dump(
            {
                "id": job.get("id"),
                "base": base_model,
                "examples": rows,
                "epochs": epochs,
                "rank": rank,
                "method": method,
                "loss": loss,
                "finishedAt": time.time(),
            },
            handle,
            indent=2,
        )

    try:
        import peft as _peft

        peak_vram = float(__import__("torch").cuda.max_memory_allocated()) / (1024 * 1024) if cuda else None
        with open(os.path.join(output_dir, RESULT_FILE), "w", encoding="utf-8") as handle:
            json.dump(
                {
                    **build_result(
                        job,
                        loss=loss,
                        steps=int(getattr(result, "global_step", 0) or total_steps),
                        seconds=time.monotonic() - started_at,
                        backend_version=getattr(_peft, "__version__", None),
                        peak_ram_mb=_peak_ram_mb(),
                        peak_vram_mb=peak_vram,
                    ),
                    "method": method,
                },
                handle,
                indent=2,
            )
    except OSError as error:
        fail(f"The training result could not be written: {error}")
        return

    convert = job.get("gguf")
    if convert:
        emit("converting", detail=f"Converting the adapter to GGUF (llama.cpp {LLAMA_CPP_TAG})")
        try:
            convert_to_gguf(
                output_dir,
                run_subprocess,
                trainer_python=str(convert.get("trainerPython", "")),
                script=str(convert.get("script", "")),
                script_sha256=None if convert.get("scriptSha256") is None else str(convert.get("scriptSha256")),
                base_dir=str(convert.get("baseDir", "")),
                siblings=convert.get("siblings"),
            )
        except ConvertError as error:
            fail(f"The adapter could not be converted to GGUF: {error}")
            return

    emit("done", output=output_dir, examples=rows, loss=loss)


# ---- preference methods: DPO, ORPO and KTO with TRL ---------------------------------------------------------------

METHODS = ("sft", "dpo", "orpo", "kto")
PREFERENCE_METHODS = ("dpo", "orpo", "kto")
MIN_PREFERENCE_ROWS = 8
# A LoRA preference run moves the policy by a small step from the base; the SFT default (2e-4) would wreck it.
DEFAULT_PREFERENCE_LR = 5e-5


def load_preferences(path: str | os.PathLike[str], method: str) -> list[dict]:
    """Read the preference JSONL for one method.

    DPO and ORPO want {prompt, chosen, rejected} (the two texts differ); KTO wants {prompt, completion, label} with a
    real boolean label. A row that does not fit is skipped, never repaired.
    """
    if method not in PREFERENCE_METHODS:
        raise ValueError(f"{method} is not a preference method")
    rows: list[dict] = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(row, Mapping):
                continue
            prompt = str(row.get("prompt", "")).strip()
            if "kto" == method:
                completion = str(row.get("completion", "")).strip()
                label = row.get("label")
                if prompt and completion and isinstance(label, bool):
                    rows.append({"prompt": prompt, "completion": completion, "label": label})
            else:
                chosen = str(row.get("chosen", "")).strip()
                rejected = str(row.get("rejected", "")).strip()
                if prompt and chosen and rejected and chosen != rejected:
                    rows.append({"prompt": prompt, "chosen": chosen, "rejected": rejected})
    return rows


def check_preference_rows(rows: list[dict], method: str) -> None:
    """Refuse a run the data cannot support: too few rows, or a KTO set that has only one kind of label."""
    if len(rows) < MIN_PREFERENCE_ROWS:
        raise ValueError(
            f"Only {len(rows)} owner-authored preference row(s) available, "
            f"{MIN_PREFERENCE_ROWS} are needed for {method}."
        )
    if "kto" == method:
        labels = {bool(row["label"]) for row in rows}
        if labels != {True, False}:
            raise ValueError("KTO needs both liked (desirable) and disliked (undesirable) examples.")


def kto_weights(rows: list[dict]) -> tuple[float, float]:
    """KTO wants desirable_weight * n_desirable / (undesirable_weight * n_undesirable) between 1 and 4/3 (TRL docs)."""
    good = sum(1 for row in rows if row["label"])
    bad = len(rows) - good
    if good == 0 or bad == 0:
        return 1.0, 1.0
    return (1.0, round(good / bad, 4)) if good >= bad else (round(bad / good, 4), 1.0)


def preference_config(job: Mapping, method: str, *, cuda: bool, rows: list[dict]) -> dict:
    """The keyword arguments of DPOConfig, ORPOConfig or KTOConfig for a job (plain data, no torch)."""
    # TRL's KTOTrainer builds a mismatched KL batch, so it needs at least 2 rows per device step; the default
    # accumulation shrinks to keep the same effective batch (2 x 2 = 1 x 4).
    wants_kto = "kto" == method
    batch = int(job.get("batchSize", 2 if wants_kto else 1))
    if wants_kto and batch < 2:
        raise ValueError(
            "KTO needs a batch size of at least 2 (its KL term compares rows inside a batch); raise it to 2 or more"
        )
    options: dict = {
        "output_dir": os.path.join(str(job.get("output")), "checkpoints"),
        "num_train_epochs": float(job.get("epochs", 2)),
        "per_device_train_batch_size": batch,
        "gradient_accumulation_steps": int(job.get("gradientAccumulation", 2 if wants_kto and batch == 2 else 4)),
        "learning_rate": float(job.get("learningRate") or DEFAULT_PREFERENCE_LR),
        "max_length": int(job.get("maxLength", 1024)),
        "beta": float(job.get("beta", 0.1)),
        "seed": int(job.get("seed", 42)),
        "logging_steps": 1,
        "save_strategy": "no",
        "report_to": [],
        "fp16": cuda,
    }
    if "kto" == method:
        desirable, undesirable = kto_weights(rows)
        options["desirable_weight"] = desirable
        options["undesirable_weight"] = undesirable
    return options


def preference_trainer_classes(name: str):
    """(Config, Trainer) of TRL for a method. ORPO (and KTO in older TRL) live under trl.experimental."""
    import trl

    if name == "dpo":
        return trl.DPOConfig, trl.DPOTrainer
    if name == "kto":
        if hasattr(trl, "KTOTrainer"):
            return trl.KTOConfig, trl.KTOTrainer
        from trl.experimental.kto import KTOConfig, KTOTrainer

        return KTOConfig, KTOTrainer
    if hasattr(trl, "ORPOTrainer"):
        return trl.ORPOConfig, trl.ORPOTrainer
    from trl.experimental.orpo import ORPOConfig, ORPOTrainer

    return ORPOConfig, ORPOTrainer


def run_preference(job: Mapping, method: str) -> None:
    """Train a LoRA adapter with a TRL preference trainer on owner-authored feedback; the same record as SFT."""
    emit("preparing", detail=f"Checking the local training libraries ({method})")
    try:
        import torch  # noqa: F401
        from datasets import Dataset
        from peft import LoraConfig, prepare_model_for_kbit_training
        from transformers import TrainerCallback

        config_class, trainer_class = preference_trainer_classes(method)
    except ImportError as error:
        fail(
            f"The {method} method needs torch, transformers, datasets, peft and trl. "
            f"Install them from Install Manager, then try again. ({error})"
        )
        return

    try:
        rows = load_preferences(str(job["dataset"]), method)
        check_preference_rows(rows, method)
    except (OSError, ValueError) as error:
        fail(str(error))
        return
    emit("dataset", examples=len(rows))

    loaded = load_base(str(job["base"]), bool(job.get("quantised", True)))
    if loaded is None:
        return
    model, tokenizer, quantised_loaded, cuda = loaded
    if quantised_loaded:
        model = prepare_model_for_kbit_training(model)
    try:
        extras = lora_options(job)
    except ValueError as error:
        fail(f"The training job is not valid: {error}")
        return
    rank = int(job.get("rank", 16))
    peft_config = LoraConfig(
        r=rank,
        lora_alpha=int(job.get("alpha", rank * 2)),
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        **extras,
    )

    class Progress(TrainerCallback):
        def on_log(self, _args, state, _control, logs=None, **_kwargs):
            emit(
                "training",
                step=int(state.global_step),
                total=int(state.max_steps or 1),
                loss=float((logs or {}).get("loss", 0.0)),
            )

    try:
        args = config_class(**preference_config(job, method, cuda=cuda, rows=rows))
        trainer = trainer_class(
            model=model,
            args=args,
            train_dataset=Dataset.from_list(rows),
            processing_class=tokenizer,
            peft_config=peft_config,
            callbacks=[Progress()],
        )
    except Exception as error:
        fail(f"The {method} trainer could not be set up: {error}")
        return

    emit("training", step=0, total=1, loss=0.0)
    started_at = time.monotonic()
    try:
        result = trainer.train()
    except Exception as error:
        fail(f"Training stopped: {error}")
        return
    finish_run(
        job,
        model=trainer.model,
        tokenizer=tokenizer,
        rows=len(rows),
        epochs=float(job.get("epochs", 2)),
        rank=rank,
        result=result,
        total_steps=int(getattr(trainer.state, "max_steps", 0) or 1),
        started_at=started_at,
        cuda=cuda,
        method=method,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="FRIDAY local LoRA/QLoRA fine-tuning")
    parser.add_argument("--config", required=True)
    args = parser.parse_args()

    try:
        with open(args.config, encoding="utf-8") as handle:
            job = json.load(handle)
    except OSError as error:
        fail(f"Could not read the training job: {error}")
        return

    mode = job.get("mode")
    if mode == "probe":
        emit(
            "probe",
            **probe(
                int(job.get("steps", 20)),
                planned_steps=int(job.get("plannedSteps", 200)),
                cap_seconds=float(job.get("capSeconds", 3600)),
            ),
        )
        return
    if mode == "convert":
        convert = job.get("gguf") or {}
        try:
            out = convert_to_gguf(
                str(job.get("output", "")),
                run_subprocess,
                trainer_python=str(convert.get("trainerPython", "")),
                script=str(convert.get("script", "")),
                script_sha256=None if convert.get("scriptSha256") is None else str(convert.get("scriptSha256")),
                base_dir=str(convert.get("baseDir", "")),
                siblings=convert.get("siblings"),
            )
        except ConvertError as error:
            fail(f"The adapter could not be converted to GGUF: {error}")
            return
        emit("converted", output=str(out))
        return
    if mode == "gate":
        try:
            verdict = finish_candidate(job["adaptersRoot"], job["id"], job["eval"], before=job["before"])
        except (KeyError, ValueError) as error:
            fail(f"The adapter gate could not run: {error}")
            return
        emit("gated", id=job["id"], **verdict)
        return

    method = str(job.get("method") or "sft").lower()
    if method not in METHODS:
        fail(f"The training method {method} is not supported (sft, dpo, orpo or kto).")
        return
    dataset_path = job.get("dataset")
    output_dir = job.get("output")
    base_model = job.get("base")
    if not (dataset_path and output_dir and base_model):
        fail("The training job is missing base / dataset / output.")
        return
    if method in PREFERENCE_METHODS:
        run_preference(job, method)
        return

    emit("preparing", detail="Checking the local training libraries")
    try:
        import torch  # noqa: F401
        from datasets import Dataset
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from transformers import (
            DataCollatorForLanguageModeling,
            Trainer,
            TrainerCallback,
            TrainingArguments,
        )
    except ImportError as error:
        fail(
            "Local fine-tuning needs torch, transformers, datasets and peft. "
            f"Install them from Install Manager, then try again. ({error})"
        )
        return

    rows = load_dataset(dataset_path)
    if len(rows) < 8:
        fail(
            f"Only {len(rows)} verified example(s) available — that is not enough to "
            "train on. Keep working normally and try again later."
        )
        return
    emit("dataset", examples=len(rows))

    loaded = load_base(base_model, bool(job.get("quantised", True)))
    if loaded is None:
        return
    model, tokenizer, quantised_loaded, cuda = loaded
    if quantised_loaded:
        model = prepare_model_for_kbit_training(model)

    rank = int(job.get("rank", 16))
    try:
        extras = lora_options(job)
    except ValueError as error:
        fail(f"The training job is not valid: {error}")
        return
    peft_config = LoraConfig(
        r=rank,
        lora_alpha=rank * 2,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        **extras,
    )
    model = get_peft_model(model, peft_config)

    max_len = int(job.get("maxLength", 1024))

    def render(example):
        text = f"<|user|>\n{example['prompt']}\n<|assistant|>\n{example['response']}{tokenizer.eos_token or ''}"
        return tokenizer(text, truncation=True, max_length=max_len)

    data = Dataset.from_list(rows).map(render, remove_columns=["prompt", "response"])

    epochs = float(job.get("epochs", 2))
    total_steps = max(1, int(len(rows) * epochs))

    class Progress(TrainerCallback):
        def on_log(self, _args, state, _control, logs=None, **_kwargs):
            emit(
                "training",
                step=int(state.global_step),
                total=total_steps,
                loss=float((logs or {}).get("loss", 0.0)),
            )

    training_args = TrainingArguments(
        output_dir=os.path.join(output_dir, "checkpoints"),
        num_train_epochs=epochs,
        per_device_train_batch_size=int(job.get("batchSize", 1)),
        gradient_accumulation_steps=int(job.get("gradientAccumulation", 4)),
        learning_rate=float(job.get("learningRate", 2e-4)),
        logging_steps=1,
        save_strategy="no",
        report_to=[],
        fp16=cuda,
    )

    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=data,
        data_collator=DataCollatorForLanguageModeling(tokenizer, mlm=False),
        callbacks=[Progress()],
    )

    emit("training", step=0, total=total_steps, loss=0.0)
    started_at = time.monotonic()
    try:
        result = trainer.train()
    except Exception as error:
        fail(f"Training stopped: {error}")
        return
    finish_run(
        job,
        model=model,
        tokenizer=tokenizer,
        rows=len(rows),
        epochs=epochs,
        rank=rank,
        result=result,
        total_steps=total_steps,
        started_at=started_at,
        cuda=cuda,
        method="sft",
    )


if __name__ == "__main__":
    main()
