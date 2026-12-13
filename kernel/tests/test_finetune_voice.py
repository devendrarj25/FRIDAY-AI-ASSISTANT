"""kernel/finetune_voice.py with stand-in libraries: no torch, no peft, no audio model, no download."""

import json
import sys
import wave
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import finetune_voice as fv  # noqa: E402

WORSE = "worse words here and many more extra words added"


def _wav(path: Path) -> str:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(b"\x00\x00" * 1600)
    return str(path)


def _rows(tmp: Path, n: int, prefix: str):
    return [
        {"audio": _wav(tmp / f"{prefix}{i}.wav"), "text": f"turn on the {prefix} light number {i}"} for i in range(n)
    ]


def _write(path: Path, rows) -> str:
    path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    return str(path)


class Backend:
    """Hears every clip wrongly before tuning; after merge it hears the reference (or stays wrong when not good)."""

    def __init__(self, good=True):
        self.good = good
        self.calls = []
        self.truth = {}

    def load(self, base, language="en"):
        self.calls.append(("load", base, language))

    def transcribe(self, rows):
        return ["nothing" for _ in rows]

    def transcribe_checkpoint(self, folder, rows):
        self.calls.append(("check", folder))
        return [
            self.truth[r["audio"]] if self.good else "worse words here and many more extra words added" for r in rows
        ]

    def fit(self, rows, cfg, progress):
        progress(1, 2, 0.9)
        progress(2, 2, 0.5)
        return 0.5

    def save_adapter(self, path):
        Path(path).mkdir(parents=True, exist_ok=True)
        (Path(path) / "adapter_model.safetensors").write_bytes(b"a")

    def merge_adapter(self, folder):
        Path(folder).mkdir(parents=True, exist_ok=True)


def _job(tmp: Path, held_n=6, train_n=10):
    base = tmp / "base"
    base.mkdir()
    train, held = _rows(tmp, train_n, "t"), _rows(tmp, held_n, "h")
    out = tmp / "models" / "voice-tuned" / "vt-1"
    return {
        "id": "vt-1",
        "base": str(base),
        "baseLicence": "apache-2.0",
        "dataset": _write(tmp / "a.jsonl", train),
        "heldOut": _write(tmp / "h.jsonl", held),
        "output": str(out),
    }, held


def _fakes(recipes):
    def merge(recipe, folder):
        recipes.append(recipe)
        folder.mkdir(parents=True, exist_ok=True)
        return {"method": recipe["method"]}

    def convert(src, dst, quant):
        dst.mkdir(parents=True, exist_ok=True)
        (dst / "model.bin").write_bytes(b"m")
        return {"quantization": quant}

    return merge, convert


def test_wer_counts_words_across_punctuation_and_case():
    assert fv.wer(["Turn on, the light."], ["turn on the light"]) == 0.0
    assert fv.wer(["a b c d"], ["a x c"]) == 0.5
    assert fv.wer([""], [""]) == 0.0


def test_gate_needs_enough_clips_words_and_no_rise():
    assert not fv.gate(0.5, 0.4, 2, 100)["ok"]
    assert not fv.gate(0.5, 0.4, 6, 10)["ok"]
    assert not fv.gate(0.4, 0.5, 6, 100)["ok"]
    assert fv.gate(0.5, 0.5, 6, 100)["ok"]


def test_load_clips_skips_missing_audio_and_non_wav(tmp_path):
    good = _wav(tmp_path / "a.wav")
    rows = [
        {"audio": good, "text": "hi"},
        {"audio": str(tmp_path / "gone.wav"), "text": "x"},
        {"audio": good, "text": ""},
        {"audio": str(tmp_path / "a.mp3"), "text": "x"},
    ]
    assert fv.load_clips(_write(tmp_path / "r.jsonl", rows)) == [{"audio": good, "text": "hi"}]
    assert fv.load_clips(None) == []


def test_accepted_run_merges_converts_and_writes_result(tmp_path):
    job, held = _job(tmp_path)
    backend, recipes, events = Backend(), [], []
    backend.truth = {r["audio"]: r["text"] for r in held}
    merge, convert = _fakes(recipes)
    manifest = fv.run(job, backend, out=lambda stage, **kw: events.append(stage), merge=merge, convert=convert)
    assert manifest["status"] == "accepted"
    assert manifest["werBefore"] > manifest["werAfter"] == 0.0
    out = Path(job["output"])
    assert (out / "adapter" / "adapter_model.safetensors").is_file()
    assert (out / "ct2" / "model.bin").is_file()
    assert not (out / ".tuned").exists() and not (out / ".merged").exists()
    assert json.loads((out / "result.json").read_text())["status"] == "accepted"
    assert recipes[0]["method"] == "linear" and recipes[0]["base"]["licence"] == "apache-2.0"
    assert events[:2] == ["preparing", "evaluating"] and "converting" in events


def test_rejected_run_keeps_only_the_record(tmp_path):
    job, _ = _job(tmp_path)
    merge, convert = _fakes([])
    manifest = fv.run(job, Backend(good=False), out=lambda *a, **k: None, merge=merge, convert=convert)
    assert manifest["status"] == "rejected"
    out = Path(job["output"])
    assert sorted(p.name for p in out.iterdir()) == ["result.json", "voice-tune.json"]


def test_refuses_bad_jobs(tmp_path):
    job, _ = _job(tmp_path)
    merge, convert = _fakes([])
    with pytest.raises(ValueError, match="voice-tuned"):
        fv.run({**job, "output": str(tmp_path / "elsewhere" / "vt-1")}, Backend(), merge=merge, convert=convert)
    with pytest.raises(ValueError, match="training clips"):
        fv.run({**job, "dataset": _write(tmp_path / "e.jsonl", [])}, Backend(), merge=merge, convert=convert)
    with pytest.raises(ValueError, match="mergeWeight"):
        fv.run({**job, "mergeWeight": 0}, Backend(), merge=merge, convert=convert)


def test_real_merge_tool_refuses_a_restricted_licence(tmp_path):
    import voice_merge

    recipe = {
        "method": "linear",
        "base": {"path": "b", "licence": "cc-by-nc-4.0"},
        "models": [{"path": "t", "licence": "cc-by-nc-4.0"}],
    }
    with pytest.raises(voice_merge.MergeRefused):
        voice_merge.check_recipe(recipe)


def test_main_reports_missing_libraries_and_exit_codes(tmp_path, capsys):
    job, held = _job(tmp_path)
    cfg = tmp_path / "job.json"
    cfg.write_text(json.dumps(job))
    merge, convert = _fakes([])

    class Rejecting(Backend):
        def __init__(self):
            super().__init__(good=False)

    orig = fv.run
    fv.run = lambda j, b: orig(j, b, merge=merge, convert=convert)
    try:
        with pytest.raises(SystemExit) as stop:
            fv.main(["--config", str(cfg)], backend=Rejecting())
        assert stop.value.code == 3
    finally:
        fv.run = orig
    assert "rolled back" in capsys.readouterr().out


def test_load_clips_drops_a_corrupt_wrong_width_or_too_long_clip(tmp_path):
    good = _wav(tmp_path / "a.wav")
    corrupt = tmp_path / "bad.wav"
    corrupt.write_bytes(b"not a wav")
    wide = tmp_path / "wide.wav"
    with wave.open(str(wide), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(1)
        w.setframerate(16000)
        w.writeframes(b"\x00" * 1600)
    long = tmp_path / "long.wav"
    with wave.open(str(long), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(1000)
        w.writeframes(b"\x00\x00" * 1000 * (fv.MAX_CLIP_SECONDS + 1))
    rows = [{"audio": a, "text": "hi"} for a in (good, str(corrupt), str(wide), str(long))]
    assert fv.load_clips(_write(tmp_path / "r.jsonl", rows)) == [{"audio": good, "text": "hi"}]


def test_a_failure_mid_run_cleans_scratch_and_writes_a_failing_record(tmp_path):
    job, _ = _job(tmp_path)
    merge, convert = _fakes([])

    class Breaks(Backend):
        def merge_adapter(self, folder):
            super().merge_adapter(folder)
            raise RuntimeError("disk full")

    with pytest.raises(RuntimeError, match="disk full"):
        fv.run(job, Breaks(), out=lambda *a, **k: None, merge=merge, convert=convert)
    out = Path(job["output"])
    assert sorted(p.name for p in out.iterdir()) == ["result.json", "voice-tune.json"]
    record = json.loads((out / "result.json").read_text())
    assert record["status"] == "failed" and "disk full" in record["reason"]


def test_promotion_needs_a_strictly_lower_word_error_rate_and_stays_reversible():
    better = fv.promotion(0.5, 0.4, 6, 100)
    assert better["ok"] is True and better["reversible"] is True and "beats" in better["reason"]
    equal = fv.promotion(0.5, 0.5, 6, 100)
    assert not equal["ok"] and "does not beat" in equal["reason"]
    assert not fv.promotion(0.4, 0.5, 6, 100)["ok"]
    assert not fv.promotion(0.5, 0.1, 2, 100)["ok"]  # too few held-out clips
    assert not fv.promotion(0.5, 0.1, 6, 10)["ok"]  # too few held-out words
    assert fv.promotion(0.5, 0.5, 6, 100)["reversible"] is True
