"""kernel/finetune_embed.py with stand-in libraries: no torch, no sentence-transformers, no download."""

import json
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import finetune_embed as fe  # noqa: E402


def _rows(n, prefix="q"):
    return [{"query": f"{prefix}{i}", "positive": f"{prefix}{i} answer"} for i in range(n)]


def _write(path: Path, rows) -> str:
    path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    return str(path)


class Backend:
    """A stand-in embedder. Before tuning every text is the same vector; after `fit` a text maps to its own axis."""

    def __init__(self, good=True):
        self.good = good
        self.tuned = False
        self.saved = None
        self.loaded = None
        self.progress: tuple[int, dict] = (0, {})

    def load(self, base):
        self.loaded = base

    def encode(self, texts):
        out = []
        for text in texts:
            if not self.tuned:
                out.append([1.0, 0.0, 0.0])
                continue
            key = text.split()[0]
            index = int("".join(ch for ch in key if ch.isdigit()) or 0)
            vec = [0.0] * 16
            vec[index % 16] = 1.0
            out.append(vec if self.good else [0.0] * 16)
        return out

    def fit(self, rows, cfg, progress):
        self.progress = (len(rows), dict(cfg))
        progress(1, 2, 0.9)
        progress(2, 2, 0.4)
        self.tuned = True
        return 0.4

    def save(self, path):
        self.saved = path
        Path(path, "modules.json").write_text("[]", encoding="utf-8")


def _job(tmp_path, train=16, held=8, job_id="em-1"):
    out = tmp_path / "models" / "embedders" / job_id
    out.mkdir(parents=True)
    return {
        "id": job_id,
        "task": "embed",
        "base": "BAAI/bge-small-en-v1.5",
        "dataset": _write(tmp_path / "train.jsonl", _rows(train, "t")),
        "heldOut": _write(tmp_path / "held.jsonl", _rows(held, "h")),
        "output": str(out),
        "k": 3,
    }


def test_load_pairs_skips_rows_without_a_query_or_positive(tmp_path):
    path = tmp_path / "p.jsonl"
    path.write_text(
        '{"query":"a","positive":"b","negative":"c"}\nnot json\n{"query":"","positive":"x"}\n{"query":"q"}\n',
        encoding="utf-8",
    )
    assert fe.load_pairs(str(path)) == [{"query": "a", "positive": "b", "negative": "c"}]
    assert fe.load_pairs(None) == []
    assert fe.load_pairs(str(tmp_path / "missing.jsonl")) == []


def test_recall_at_k_counts_queries_whose_own_passage_ranks_in_the_top_k():
    rows = _rows(6, "h")
    perfect = lambda texts: [[1.0 if str(i) in t.split()[0] else 0.0 for i in range(6)] for t in texts]  # noqa: E731
    assert fe.recall_at_k(perfect, rows, 1) == 1.0
    same = lambda texts: [[1.0, 0.0] for _ in texts]  # noqa: E731
    # every passage ties, the stable order puts index 0..k-1 first: only the first k queries hit
    assert fe.recall_at_k(same, rows, 2) == round(2 / 6, 6)
    assert fe.recall_at_k(same, [], 3) == 0.0


def test_the_gate_needs_enough_unseen_rows_and_refuses_a_drop():
    assert fe.gate(0.2, 0.9, 3, 3)["ok"] is False
    assert fe.gate(0.2, 0.9, 5, 5)["ok"] is False
    drop = fe.gate(0.6, 0.5, 8, 3)
    assert drop["ok"] is False and "dropped" in drop["reason"]
    assert fe.gate(0.5, 0.5, 8, 3)["ok"] is True


def test_an_improved_model_is_saved_and_recorded_accepted(tmp_path):
    job = _job(tmp_path)
    events = []
    backend = Backend()
    manifest = fe.run(job, backend, out=lambda stage, **f: events.append((stage, f)))
    assert manifest["status"] == "accepted"
    assert manifest["recallAfter"] > manifest["recallBefore"]
    assert backend.loaded == "BAAI/bge-small-en-v1.5" and backend.saved == job["output"]
    assert backend.progress[0] == 16
    stages = [s for s, _ in events]
    assert stages[0] == "preparing" and "training" in stages
    record = json.loads((Path(job["output"]) / "embedder.json").read_text(encoding="utf-8"))
    assert record["status"] == "accepted" and record["base"] == job["base"] and record["id"] == "em-1"
    assert json.loads((Path(job["output"]) / "result.json").read_text(encoding="utf-8"))["pairs"] == 16
    assert not (Path(job["output"]) / ".train").exists()


def test_a_model_that_loses_recall_is_rolled_back_and_leaves_only_its_record(tmp_path):
    job = _job(tmp_path)
    backend = Backend(good=False)
    # the base answers well; tuning makes it worse
    backend.encode = lambda texts, _orig=backend.encode, _b=backend: (  # type: ignore[method-assign]
        [[1.0 if str(i) in t.split()[0] else 0.0 for i in range(16)] for t in texts] if not _b.tuned else _orig(texts)
    )
    manifest = fe.run(job, backend, out=lambda *a, **k: None)
    assert manifest["status"] == "rejected" and "dropped" in manifest["reason"]
    assert backend.saved is None
    assert sorted(p.name for p in Path(job["output"]).iterdir()) == ["embedder.json", "result.json"]


def test_too_few_held_out_pairs_cannot_be_accepted(tmp_path):
    job = _job(tmp_path, held=3)
    manifest = fe.run(job, Backend(), out=lambda *a, **k: None)
    assert manifest["status"] == "rejected" and "held-out" in manifest["reason"]


def test_a_bad_job_is_refused_before_anything_loads(tmp_path):
    backend = Backend()
    job = _job(tmp_path, train=3)
    with pytest.raises(ValueError, match="training pairs"):
        fe.run(job, backend, out=lambda *a, **k: None)
    assert backend.loaded is None
    elsewhere = dict(_job(tmp_path, job_id="em-2"), output=str(tmp_path / "somewhere" / "em-2"))
    with pytest.raises(ValueError, match="models/embedders"):
        fe.run(elsewhere, backend, out=lambda *a, **k: None)


def test_main_reports_a_rollback_as_a_failed_run(tmp_path, capsys):
    job = _job(tmp_path, held=2)
    config = tmp_path / "job.json"
    config.write_text(json.dumps(job), encoding="utf-8")
    with pytest.raises(SystemExit) as stop:
        fe.main(["--config", str(config)], backend=Backend())
    assert stop.value.code == 3
    last = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert last["stage"] == "failed" and "rolled back" in last["error"]


def test_main_done_line_for_an_accepted_model(tmp_path, capsys):
    job = _job(tmp_path)
    config = tmp_path / "job.json"
    config.write_text(json.dumps(job), encoding="utf-8")
    fe.main(["--config", str(config)], backend=Backend())
    last = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert last["stage"] == "done" and last["examples"] == 16


def test_the_sentence_transformers_adapter_uses_the_library_api_only(monkeypatch, tmp_path):
    saved = {}

    class Model:
        def __init__(self, base):
            self.base = base

        def encode(self, texts, convert_to_numpy=True, show_progress_bar=False):
            return [[float(len(t)), 1.0] for t in texts]

        def save(self, path):
            saved["path"] = path

    module = types.ModuleType("sentence_transformers")
    module.SentenceTransformer = Model  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "sentence_transformers", module)
    backend = fe.SentenceTransformersBackend()
    backend.load("m")
    assert backend.encode(["ab", "abc"]) == [[2.0, 1.0], [3.0, 1.0]]
    backend.save(str(tmp_path))
    assert saved["path"] == str(tmp_path)


def test_without_the_library_the_run_says_so(monkeypatch, tmp_path, capsys):
    monkeypatch.setitem(sys.modules, "sentence_transformers", None)
    config = tmp_path / "job.json"
    config.write_text("{}", encoding="utf-8")
    with pytest.raises(SystemExit):
        fe.main(["--config", str(config)])
    assert "not installed" in capsys.readouterr().out
