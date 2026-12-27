"""FRIDAY · make a new voice from a description (the optional voice designer kit).

Run by the kit's own Python (electron/voice-designer.cjs), never by the kernel: it needs PyTorch, which FRIDAY's own
speech must not depend on. One job, then the process ends and its memory is free again. Offline: the model is read from
its folder only.

    python voice_designer.py --model DIR --out DIR --device cpu --threads N   < job.json

The job is `{"description", "text", "seeds": [..]}`. Every finished candidate is one line `{"candidate", "file",
"seconds", "ms"}`; `{"stage": "loading" | "making", ...}` says what happens; the last line is `{"done": true}` or
`{"error": code, "detail"}`. The voice comes from the words of the description alone: no recording goes in.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

CFG = 2.0
STEPS = 10
MAX_SECONDS = 20


def say(**row: object) -> None:
    sys.stdout.write(json.dumps(row, ensure_ascii=False) + "\n")
    sys.stdout.flush()


@contextmanager
def only_the_file(torch: Any) -> Iterator[None]:
    """Build the model without filling its layers with random numbers first.

    Every weight comes from the file a moment later. Without this the load needs twice the memory (6 GB instead of more
    than 10) and minutes more on a processor. A weight the file does not hold would stay empty, so it ends the job."""
    layers = (torch.nn.Linear, torch.nn.Embedding)
    before = [layer.reset_parameters for layer in layers]
    load = torch.nn.Module.load_state_dict

    def checked(self: Any, *args: Any, **kwargs: Any) -> Any:
        result = load(self, *args, **kwargs)
        if result.missing_keys:
            raise RuntimeError(f"the model file is not complete ({result.missing_keys[0]})")
        return result

    for layer in layers:
        layer.reset_parameters = lambda _self: None
    torch.nn.Module.load_state_dict = checked
    try:
        yield
    finally:
        torch.nn.Module.load_state_dict = load
        for layer, reset in zip(layers, before, strict=True):
            layer.reset_parameters = reset


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--threads", type=int, default=0)
    args = parser.parse_args()
    job = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    say(stage="loading")
    try:
        import torch

        if args.threads > 0:
            torch.set_num_threads(args.threads)
        # The package decorates two small functions with torch.jit.script, which newer PyTorch builds no longer have.
        if not hasattr(torch.jit, "script"):
            torch.jit.script = lambda fn=None, *_a, **_k: fn if fn is not None else (lambda inner: inner)
        import soundfile
        from voxcpm import VoxCPM

        with only_the_file(torch):
            model = VoxCPM.from_pretrained(
                args.model, load_denoiser=False, optimize=False, local_files_only=True, device=args.device
            )
    except MemoryError as error:
        say(error="memory", detail=str(error)[:200])
        return 1
    except Exception as error:  # noqa: BLE001 - the page needs the reason, whatever failed
        code = "memory" if "out of memory" in str(error).lower() else "load"
        say(error=code, detail=f"{type(error).__name__}: {error}"[:300])
        return 1
    rate = int(model.tts_model.sample_rate)
    out = Path(args.out)
    made = 0
    for index, seed in enumerate(job["seeds"]):
        say(stage="making", candidate=index)
        started = time.perf_counter()
        try:
            torch.manual_seed(int(seed))
            sound = model.generate(
                text=f"({job['description']}){job['text']}", cfg_value=CFG, inference_timesteps=STEPS
            )
        except Exception as error:  # noqa: BLE001 - one failed candidate does not end the others
            code = "memory" if "out of memory" in str(error).lower() else "make"
            say(error=code, detail=f"{type(error).__name__}: {error}"[:300], candidate=index)
            if code == "memory":
                return 1
            continue
        seconds = len(sound) / rate
        file = out / f"{index}.wav"
        soundfile.write(str(file), sound[: rate * MAX_SECONDS], rate, subtype="PCM_16")
        made += 1
        say(
            candidate=index,
            file=file.name,
            seed=int(seed),
            seconds=round(seconds, 2),
            ms=round((time.perf_counter() - started) * 1000),
        )
    if not made:
        return 1
    say(done=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
